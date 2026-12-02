/**
 * The TV side of a karaoke party.
 *
 * The TV is the PLAYER and the source of truth for playback; the Durable
 * Object is the source of truth for the QUEUE. Everyone else in the room holds
 * a phone that is a remote — most of them with no HearQA account at all.
 *
 * Mirrors `tvControl.ts` (same Worker, same 25s ping / 3s reconnect), but the
 * room is `party-{partyId}` and this side additionally reports playback state
 * back so every phone shows what is actually on screen.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AI_BASE, getAccessToken, loadTokens } from './auth';

/**
 * The room's WebSocket.
 *
 * Overridable, matching what the phone remote already had
 * (`NEXT_PUBLIC_ASR_WS_URL` in `hearqa-website/src/features/party/usePartySocket.ts`).
 * Without it this was the one piece of the party that could not be pointed at a
 * local `wrangler dev` room — so the TV stage could only ever be exercised
 * against production, and the whole guest→TV→next-song cycle had no automated
 * coverage at all. Every integration failure the comments in this file record
 * (the `karaoke-ready` race, a lost `tv_ended`, a stalled song jamming the
 * queue) is reachable only with all three processes running together.
 *
 * Vite inlines `import.meta.env` at build time, so production builds are
 * byte-identical unless the variable is set.
 */
const WS_URL =
  (import.meta.env?.VITE_ASR_WS_URL as string | undefined) ??
  (AI_BASE.startsWith('https') ? 'wss://asr.hearqa.com/' : 'ws://asr.hearqa.com/');

const PING_INTERVAL_MS = 25_000;
const RECONNECT_DELAY_MS = 3_000;

/**
 * Why the room refused a guest's action — the complete set of reason codes on
 * the wire.
 *
 * Vendored, matching how the rest of this contract is duplicated across three
 * independently-shipping surfaces (see `hearqa-asr-cf/src/PartySession.ts` and
 * `hearqa-website/src/features/party/types.ts`).
 * `scripts/check-party-protocol.mjs` fails the build if the copies drift —
 * which they had: `code_rotated` was on the wire while the DO's own `reject()`
 * signature admitted only two reasons and neither client typed the frame.
 */
export type PartyRejectReason = 'queue_full' | 'guest_limit' | 'code_rotated';

export interface QueueItem {
  id: string;
  /** A YouTube video id, or a full https media URL when `srcKind` is
   *  `'direct'`. Karaoke is no longer YouTube-only: that made a tripped daily
   *  quota an outage for the whole feature. */
  videoId: string;
  /** Absent on items queued before direct sources existed — treat as
   *  `'youtube'`, which is what they were. */
  srcKind?: 'youtube' | 'direct';
  title: string;
  artist: string;
  durationSeconds: number | null;
  addedByGuestId: string;
  addedByName: string;
  addedAt: number;
  round: number;
  /** Explicit display position, present only once somebody in this room has
   *  reordered. Absent in a room that never does — that is what keeps
   *  round-robin exact there. The room owns ordering; clients render it. */
  sort?: number;
}

export interface NowPlaying {
  item: QueueItem;
  startedAtMs: number;
  phase: 'loading' | 'playing' | 'paused';
}

export interface PartyState {
  type: 'party_state';
  queue: QueueItem[];
  nowPlaying: NowPlaying | null;
  guests: Record<string, { name: string; joinedAt: number; enqueued: number }>;
  /** Songs already sung, newest first, capped by the room.
   *
   *  New in 2026-08. The room used to discard a song the moment it finished, so
   *  "play that again" was impossible and any suggestion seed died with the
   *  next phone lock. Every item keeps `addedByGuestId`, so a client can filter
   *  this to "songs YOU sang" without the room storing anything per guest.
   *
   *  Optional because an older room does not send it. */
  history?: QueueItem[];

  peers: number;
  serverTimeMs: number;
}

export interface PartyStart {
  party_id: string;
  code: string;
  join_url: string;
  expires_in: number;
  host_token: string;
}

/**
 * The room for THIS television.
 *
 * NO LOCAL GUARD. This used to consult a localStorage key before calling the
 * backend, because `/v1/party/start` minted a new room on every call and a
 * reload would otherwise orphan the running party — three live rooms for one
 * account, measured on production 2026-08-04.
 *
 * The server now owns that invariant: a room is keyed to this device, so asking
 * again returns the same code. A client-side guard could never have held it
 * anyway — it misses a reinstall, cleared data, and a second screen, which is
 * precisely how the duplicates were being made.
 */
export async function resumeOrStartParty(): Promise<PartyStart> {
  return startParty();
}

/** Create a party. The ONE authenticated call — the TV is already signed in. */
export async function startParty(): Promise<PartyStart> {
  const token = await getAccessToken();
  // WHICH television is asking. The account alone is not enough: one person can
  // own several TVs, and without this the second one resumes the first one's
  // room, so two screens advertise the same code to two different rooms of
  // people. `device_id` is minted at pairing and stored with the tokens.
  const deviceId = loadTokens()?.device_id ?? '';
  if (!deviceId) throw new Error('party start failed: this TV is not paired');
  const res = await fetch(`${AI_BASE}/v1/party/start`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ device_id: deviceId }),
  });
  if (!res.ok) throw new Error(`party start failed: ${res.status}`);
  return (await res.json()) as PartyStart;
}

export interface PartyHandle {
  state: PartyState | null;
  connected: boolean;
  /** Report what the TV is actually doing, so every phone stays in step. */
  send: (msg: unknown) => void;
}

export function usePartyRoom(
  partyId: string | null,
  hostToken: string | null,
  /** Relayed control frames from a phone ('skip', 'pause', 'resume'). Held in
   *  a ref so a new callback identity cannot tear down the socket. */
  onControl?: (type: string, payload?: Record<string, unknown>) => void,
): PartyHandle {
  const [state, setState] = useState<PartyState | null>(null);
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const controlRef = useRef(onControl);
  controlRef.current = onControl;

  useEffect(() => {
    if (!partyId || !hostToken) return;
    let closed = false;
    let ping: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      if (closed) return;
      const url =
        `${WS_URL}?token=${encodeURIComponent(hostToken)}` +
        `&session_id=${encodeURIComponent('party-' + partyId)}`;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        retry = setTimeout(connect, RECONNECT_DELAY_MS);
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed) return;
        setConnected(true);
        ping = setInterval(() => {
          try {
            ws.send('{"type":"ping"}');
          } catch {
            /* closing */
          }
        }, PING_INTERVAL_MS);
      };

      ws.onmessage = (event) => {
        if (closed) return;
        let data: unknown;
        try {
          data = JSON.parse(typeof event.data === 'string' ? event.data : '');
        } catch {
          return;
        }
        const type = (data as { type?: string })?.type;
        if (type === 'party_state') {
          setState(data as PartyState);
          return;
        }
        // `rejected` is a SERVER frame, not a relayed control, and must be
        // taken out here before the relay branch below. It used to fall
        // through into `controlRef` — so `code_rotated`, which means this TV's
        // guests were just evicted by a code rotation, arrived at
        // KaraokeScreen as a "control" named `rejected` and was dropped on the
        // floor. The room closes the socket right after sending it, so the
        // reconnect path handles the visible behaviour; log it rather than
        // pretending it is a control.
        if (type === 'rejected') {
          const reason = (data as { reason?: PartyRejectReason }).reason;
          console.warn('[party] rejected:', reason ?? 'unknown');
          return;
        }
        // Control frames are RELAYED by the Durable Object, not handled by it —
        // `skip` from a phone arrives here verbatim. This branch used to be
        // absent, so every relayed control was silently dropped and the skip
        // button on the remote did nothing at all: the chain was built on the
        // phone, in the DO, and in tv-karaoke.html, and terminated here.
        // The whole frame is forwarded, not just its type: `nudge_sync`
        // carries a `delta`, and dropping the payload would relay a control
        // that arrives with nothing to act on.
        if (type) controlRef.current?.(type, data as Record<string, unknown>);
      };

      ws.onclose = () => {
        setConnected(false);
        if (ping) clearInterval(ping);
        ping = undefined;
        if (!closed) retry = setTimeout(connect, RECONNECT_DELAY_MS);
      };
    };

    connect();
    return () => {
      closed = true;
      if (ping) clearInterval(ping);
      if (retry) clearTimeout(retry);
      try {
        wsRef.current?.close();
      } catch {
        /* gone */
      }
      wsRef.current = null;
    };
  }, [partyId, hostToken]);

  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* dropped; the next state broadcast re-syncs */
    }
  }, []);

  return { state, connected, send };
}

/**
 * Report that an upload is permanently broken, so the karaoke menu index drops
 * it.
 *
 * WHY THIS EXISTS
 * ===============
 * The menu index has NO TTL by design — a video id is a stable fact, not a
 * cache entry — so a playback failure is the only honest signal that a stored
 * entry has gone bad. Without this call the index would be a permanent wrong
 * answer: a deleted upload sits in the menu forever and every future party is
 * handed the same broken card.
 *
 * The stage used to make this unknowable, treating a dead video exactly like a
 * finished song (`onError → fireEnded`), so the room saw a silent skip and
 * nothing was learned.
 *
 * Fire-and-forget: the report is about global catalogue data, not about this
 * room, and the party must never wait on it. Both keys the menu was written
 * under are covered by sending the title/artist alongside the query.
 */
export async function reportDeadKaraokeVideo(item: {
  videoId: string;
  title: string;
  artist: string;
  reason: 'unavailable' | 'embed_blocked';
}): Promise<void> {
  try {
    await fetch(`${AI_BASE}/v1/party/playback-failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // The query a guest would have typed to find this. The stage does not
        // keep the original search text, and the song key is what actually
        // matters — this is the alias fallback.
        query: `${item.artist} ${item.title}`.trim() || item.title,
        videoId: item.videoId,
        artist: item.artist,
        title: item.title,
        reason: item.reason,
      }),
    });
  } catch {
    /* Losing a report only costs a future re-resolve. Never surface it. */
  }
}

/** The lyric offset the platform has learned for a recording, or 0. */
export async function fetchSyncOffset(videoId: string): Promise<number> {
  try {
    const res = await fetch(
      `${AI_BASE}/v1/party/sync-offset?videoId=${encodeURIComponent(videoId)}`,
    );
    if (!res.ok) return 0;
    const body = (await res.json()) as { offsetSeconds?: number };
    return typeof body.offsetSeconds === 'number' ? body.offsetSeconds : 0;
  } catch {
    return 0; // no correction known — exactly today's behaviour
  }
}

/**
 * Share a correction so every later party inherits it.
 *
 * An offset is a property of the RECORDING, not of this room: if an upload's
 * audio starts 4.5s after its lyric set claims, that is true for everyone.
 * This used to live in the TV's localStorage, so a fix helped one television
 * and the next party re-discovered the same drift by hand.
 */
export async function reportSyncOffset(videoId: string, offsetSeconds: number): Promise<void> {
  try {
    await fetch(`${AI_BASE}/v1/party/sync-offset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId, offsetSeconds }),
    });
  } catch {
    /* the offset still applies locally for this song */
  }
}
