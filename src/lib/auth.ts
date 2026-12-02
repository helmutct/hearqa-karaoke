/**
 * TV device-flow pairing + minted-bearer lifecycle.
 *
 * The TV calls /v1/tv/pair/start → shows the user_code + a QR deep-link to the
 * phone → polls /v1/tv/pair/poll until the phone approves → stores the minted
 * bearer (+ refresh token) and renews it via /v1/tv/token/refresh. The TV never
 * runs the Cognito hosted-UI flow (no keyboard); it acts AS the approving user.
 */

import type { TvTokens } from './types';
import { getWebAccessToken, hasWebSession } from './webAuth';
import { getLocale } from './i18n';
import { androidDeviceName } from './androidTv';

export const AI_BASE = 'https://ai.hearqa.com';
const STORE_KEY = 'hearqa-tv-tokens';
const REFRESH_SKEW_SECONDS = 5 * 60;

export interface PairStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  qr: string;
  interval: number;
  expires_in: number;
}

export function loadTokens(): TvTokens | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as TvTokens) : null;
  } catch {
    return null;
  }
}

export function saveTokens(t: TvTokens): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(t)); } catch { /* quota */ }
}

export function clearTokens(): void {
  try { localStorage.removeItem(STORE_KEY); } catch { /* noop */ }
}

// --- in-flight pairing persistence ------------------------------------------
// A pairing the user is approving on their phone must SURVIVE a TV app restart
// (a reload, an update, a flaky relaunch). Without this, every restart calls
// pair/start → a NEW code, silently abandoning a code the user just approved on
// their phone ("phone says connected, TV still on the pairing screen"). We keep
// the active PairStart until it's claimed or its short TTL lapses, and resume
// polling the SAME code on the next launch.
const PENDING_KEY = 'hearqa-tv-pending-pair';
interface PendingPair extends PairStart { deadline: number }

export function savePendingPair(s: PairStart): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ ...s, deadline: Date.now() + s.expires_in * 1000 }));
  } catch { /* quota */ }
}

/** A still-valid pending pairing to RESUME (expires_in adjusted to the time left),
 *  or null when none/expired. */
export function loadPendingPair(): PairStart | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingPair;
    const remaining = Math.floor((p.deadline - Date.now()) / 1000);
    if (remaining <= Math.max(2, p.interval || 4)) return null; // too little time left → start fresh
    return { ...p, expires_in: remaining };
  } catch { return null; }
}

export function clearPendingPair(): void {
  try { localStorage.removeItem(PENDING_KEY); } catch { /* noop */ }
}

export async function pairStart(): Promise<PairStart> {
  // Tell the backend which language this TV is showing, so the URL the user is
  // asked to type on their phone is in that language too. It was hardcoded to
  // `/en/`, which printed an English link under Spanish instructions.
  const r = await fetch(`${AI_BASE}/v1/tv/pair/start?app=karaoke&locale=${encodeURIComponent(getLocale())}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  if (!r.ok) throw new Error(`pair/start ${r.status}`);
  return r.json() as Promise<PairStart>;
}

/** Poll once. Returns the tokens when approved, or null while pending. */
export async function pairPollOnce(deviceCode: string): Promise<TvTokens | null> {
  // Name this television so the owner can tell it apart from the others in
  // their list. Every device was called "Smart TV", and a `device_id` is minted
  // fresh on each pairing, so one physical TV became five identical rows.
  const label = await androidDeviceName();
  const r = await fetch(`${AI_BASE}/v1/tv/pair/poll`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_code: deviceCode, ...(label ? { label } : null) }),
  });
  if (!r.ok) throw new Error(`pair/poll ${r.status}`);
  const body = await r.json();
  if (body.status !== 'ok' || !body.access_token) return null;
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    device_id: body.device_id,
    expires_at: Math.floor(Date.now() / 1000) + (body.expires_in ?? 86400),
    user_sub: body.user_sub,
  };
}

/** A cancel handle for a poll loop — flip `cancelled` to make the loop stop cleanly
 *  (it throws PAIRING_CANCELLED, which callers treat as a no-op, not a failure). */
export type PairCancel = { cancelled: boolean };
export const PAIRING_CANCELLED = 'pairing cancelled';

/** Poll on the server-supplied interval until approved or the code expires. CANCELLABLE:
 *  a superseded loop (a remount, an unpair re-entry, a second mount) must be able to
 *  stop so it never polls a now-claimed code to expiry and spuriously re-shows a fresh
 *  pairing code — the "approve this TV twice" bug. */
export async function pairPollUntilApproved(start: PairStart, cancel?: PairCancel): Promise<TvTokens> {
  const deadline = Date.now() + start.expires_in * 1000;
  const intervalMs = Math.max(2, start.interval) * 1000;
  while (Date.now() < deadline) {
    if (cancel?.cancelled) throw new Error(PAIRING_CANCELLED);
    const t = await pairPollOnce(start.device_code).catch(() => null);
    if (t) return t;
    if (cancel?.cancelled) throw new Error(PAIRING_CANCELLED);
    await new Promise((res) => setTimeout(res, intervalMs));
  }
  throw new Error('pairing expired');
}

async function refresh(tokens: TvTokens): Promise<TvTokens> {
  const r = await fetch(`${AI_BASE}/v1/tv/token/refresh`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: tokens.device_id, refresh_token: tokens.refresh_token }),
  });
  if (!r.ok) throw new Error(`token/refresh ${r.status}`);
  const body = await r.json();
  const next: TvTokens = {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    device_id: tokens.device_id,
    expires_at: Math.floor(Date.now() / 1000) + (body.expires_in ?? 86400),
    user_sub: body.user_sub ?? tokens.user_sub,
  };
  saveTokens(next);
  return next;
}

// SINGLE-FLIGHT refresh. On app open ~6 authed calls fire in parallel (sources,
// channels, favorites, mylist, reminders, locale); when the access token has
// expired they would ALL call refresh() at once with the same refresh token. If
// the server rotates/one-shots refresh tokens, only the first succeeds and the
// rest 401 → clearTokens() → the TV spuriously UNPAIRS mid-load (and channels come
// back empty). Sharing one in-flight refresh across concurrent callers fixes it.
let _refreshing: Promise<TvTokens> | null = null;

/**
 * Return a valid access token, transparently refreshing if it's within the skew
 * window of expiry. Concurrent callers share ONE refresh. Throws if there are no
 * tokens (caller routes to pairing) or the refresh fails (re-pair needed).
 *
 * TWO independent session sources feed this SINGLE choke point (every API
 * call in `api.ts`/`favorites.ts`/etc. goes through here, so this is the
 * only place that needs to know both exist): the TV device-pairing tokens
 * above (real Tizen, or a browser explicitly declared "this is a TV"), and
 * the direct Cognito web session (`webAuth.ts`, everything else). A given
 * device only ever has ONE of the two in practice — `App.tsx` decides which
 * flow to start at boot via `isRealTv()` — but checking TV tokens first is
 * a harmless, deliberate priority order in case both were ever present.
 */
export async function getAccessToken(): Promise<string> {
  const tokens = loadTokens();
  if (!tokens) {
    if (hasWebSession()) return getWebAccessToken();
    throw new Error('not paired');
  }
  const now = Math.floor(Date.now() / 1000);
  if (tokens.expires_at - now > REFRESH_SKEW_SECONDS) return tokens.access_token;
  if (!_refreshing) {
    _refreshing = refresh(tokens).finally(() => { _refreshing = null; });
  }
  try {
    const next = await _refreshing;
    return next.access_token;
  } catch (e) {
    clearTokens();
    throw e;
  }
}


/** How often the TV tells the backend it is awake. The row's own TTL is longer,
 *  so one missed ping never flips a running television to "off". */
const PRESENCE_INTERVAL_MS = 60_000;

/**
 * Tell the backend this television is on.
 *
 * WHY IT WAS MISSING: `/v1/tv/presence` was built for hearqa-tv, and the
 * karaoke app was extracted without it. Nothing ever wrote `onlineUntil`, so
 * the owner's device list showed EVERY television as off — including the one
 * playing in front of them. Reported 2026-08-05: "5 tvs, all desligadas".
 *
 * Fire-and-forget: presence is a nicety, and a party must never fail because a
 * status ping did.
 */
export function startPresencePings(): () => void {
  let stopped = false;
  const ping = async () => {
    const tokens = loadTokens();
    if (stopped || !tokens?.device_id) return;
    try {
      const r = await fetch(`${AI_BASE}/v1/tv/presence`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await getAccessToken()}`,
        },
        body: JSON.stringify({ device_id: tokens.device_id }),
      });
      // 403 means the owner FORGOT this television. Its access token is
      // self-contained and lives 24h, so without acting on this the TV would
      // keep showing a room, and guests would keep queueing into it, for a day
      // after being unbound. This ping is the only thing that checks the device
      // row on a schedule, so it is where the sign-out has to happen.
      if (r.status === 403) {
        clearTokens();
        stopped = true;
        window.location.reload();
      }
    } catch {
      /* offline, or the backend is unhappy — the next tick tries again */
    }
  };
  void ping();
  const timer = setInterval(() => void ping(), PRESENCE_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
