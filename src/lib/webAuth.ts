/**
 * Direct Cognito sign-in for the Web TV build (browser sessions with a
 * keyboard — desktop/laptop/tablet/phone), as an ALTERNATIVE to the
 * device-pairing flow in `auth.ts`. Real TVs (Tizen native, or a genuine
 * TV-hardware browser) never use this — see `webShell/deviceClass.ts`'s
 * `isRealTv()`, the single switch that decides which screen `App.tsx` shows.
 *
 * ARCHITECTURE (2026-07-17 — BFF migration): this no longer talks to Cognito
 * directly from the browser. Every token operation (login, Google OAuth
 * code exchange, refresh, logout) is a POST to hearqa-ai's `/v1/auth/*` BFF
 * (see `hearqa_ai/auth_bff/router.py`) — the SAME endpoints hearqa-website
 * uses. That router does the actual Cognito calls server-side and returns
 * only a short-lived id/access token in the JSON body, which we keep in a
 * plain in-memory module variable (NEVER localStorage, NEVER a JS-readable
 * cookie). The 30-day refresh token lives ONLY in an httpOnly,
 * `Domain=.hearqa.com` cookie the browser can't read at all — so an XSS bug
 * here can steal at most a few hours of access, never a month-long
 * credential. This is also what keeps the SSO with hearqa-website: because
 * `ai.hearqa.com` is covered by the same `Domain=.hearqa.com` cookie scope,
 * signing in on hearqa.com already leaves this app signed in too (its next
 * `/v1/auth/refresh` call carries the same cookie), and vice versa. Two
 * logins for what's the same product would be bad UX (no real app does
 * that); this is the fix — with zero new AWS infrastructure (same Lambda
 * that already serves `ai.hearqa.com`).
 *
 * This is intentionally a lean subset of `hearqa-website/src/lib/auth/cognito.ts`
 * (same BFF endpoints, same token shape) — just sign-in + Google + refresh.
 * Sign-up / forgot-password are deliberately NOT reimplemented here: those
 * flows involve typing a fresh password twice, verification codes, etc. — a
 * genuinely worse experience on some of these devices than "go to hearqa.com
 * once to create the account, then come back here to sign in" (the sign-in
 * screen links out for exactly that case).
 */

import { Capacitor } from '@capacitor/core';

const AI_BASE = 'https://ai.hearqa.com';

function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

// Non-sensitive "there might be a session" marker set/cleared BY THE BACKEND
// alongside the real httpOnly refresh cookie (same Set-Cookie response) — see
// `_set_refresh_cookie` / `_clear_refresh_cookie` in the BFF router. Never a
// credential itself; just lets us skip a wasted `/v1/auth/refresh` round
// trip for a definitely-anonymous browser.
const SESSION_HINT_COOKIE = 'hearqa_session_hint';

function hasSessionHint(): boolean {
  return document.cookie.split('; ').some((c) => c.startsWith(`${SESSION_HINT_COOKIE}=`));
}

export interface WebUser { sub: string; email: string; name: string }

export type WebAuthErrorCode = 'invalid_credentials' | 'user_not_confirmed' | 'network_error' | 'unknown';
export interface WebAuthError { code: WebAuthErrorCode; message: string }

function parseJwt(token: string): Record<string, unknown> {
  const base64Url = token.split('.')[1];
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const json = decodeURIComponent(
    atob(base64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''),
  );
  return JSON.parse(json);
}

function toWebUser(idJwt: string): WebUser {
  const payload = parseJwt(idJwt);
  return {
    sub: payload.sub as string,
    email: payload.email as string,
    name: (payload.name as string) ?? (payload.email as string),
  };
}

interface TokenResult { id_token: string; access_token: string; expires_in: number }

// The ONLY place these live client-side: a plain module variable, wiped on
// tab close / reload, never written to any storage API an XSS payload could
// read after the fact.
let _idToken: string | null = null;
let _expiresAtMs = 0;

function applyTokenResult(t: TokenResult): WebUser {
  _idToken = t.id_token;
  _expiresAtMs = Date.now() + t.expires_in * 1000;
  return toWebUser(t.id_token);
}

async function bffErrorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return typeof body?.detail === 'string' ? body.detail : 'Sign-in failed';
  } catch {
    return 'Sign-in failed';
  }
}

function mapBffStatus(status: number): WebAuthErrorCode {
  if (status === 401) return 'invalid_credentials';
  if (status === 403) return 'user_not_confirmed';
  return 'unknown';
}

export async function signInWithEmail(
  email: string,
  password: string,
): Promise<{ success: true; user: WebUser } | { success: false; error: WebAuthError }> {
  try {
    const res = await fetch(`${AI_BASE}/v1/auth/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.toLowerCase().trim(), password }),
    });
    if (!res.ok) {
      return { success: false, error: { code: mapBffStatus(res.status), message: await bffErrorMessage(res) } };
    }
    const tokens: TokenResult = await res.json();
    return { success: true, user: applyTokenResult(tokens) };
  } catch {
    return { success: false, error: { code: 'network_error', message: 'Network error' } };
  }
}

function generateRandomString(length: number): string {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => b.toString(16).padStart(2, '0')).join('').slice(0, length);
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const COGNITO_DOMAIN = 'auth.hearqa.com';
const CLIENT_ID = '5favk2fv8i20nrvsk9dq3l275l';
// PKCE verifier / state nonce are single-flow, single-origin values — only
// needed for the few seconds of THIS app's own OAuth round trip, never
// shared across apps, so plain localStorage is fine (unlike the tokens).
// Namespaced to KARAOKE. These said `hearqa-tv-web-*` — inherited verbatim
// when this app was forked out of hearqa-tv, exactly like the redirect scheme
// documented below. Harmless in practice because karaoke and tv are separate
// origins and therefore have separate localStorage, but it is the same
// fork-copied-constant trap that DID cause a real outage on Android, and a
// reader comparing the two files cannot tell "safe copy" from "live bug"
// without checking origin rules.
const PKCE_VERIFIER_KEY = 'hearqa-karaoke-web-pkce-verifier';
const STATE_NONCE_KEY = 'hearqa-karaoke-web-oauth-nonce';

/** The Web TV app is a single-page app with NO client-side router — the OAuth
 *  redirect URI is just the app's own root (registered in Cognito alongside
 *  hearqa-website's per-host callbacks; see hearqa-terraform/auth/variables.tf).
 *  `handlePendingOAuthCallback` (below) detects `?code=&state=` on the root URL
 *  at boot and completes the exchange before the app renders anything else.
 *
 *  The Android app (Capacitor) is different: Google refuses to run its OAuth
 *  flow inside ANY embedded WebView (this app's own included), so sign-in
 *  always bounces out to the SYSTEM browser. That browser can't navigate
 *  "back into" a native app via a plain https URL unless the app is a
 *  verified Android App Link — not set up here — so instead we use a custom
 *  URL scheme (`com.hearqa.karaoke://oauthredirect`, registered as an
 *  intent-filter in AndroidManifest.xml AND as a Cognito callback URL
 *  alongside the web ones) as the redirect_uri. Android routes that scheme
 *  straight back to this app's `MainActivity` (`singleTask`, so the same
 *  instance is reused), and `@capacitor/app`'s `appUrlOpen` event (listened
 *  for in App.tsx) delivers the URL to `handleNativeOAuthRedirect` below.
 *
 *  THIS SCHEME MUST MATCH THE MANIFEST, AND IT IS NOT TYPE-CHECKED.
 *  When karaoke was forked out of a sibling HearQA app this constant kept
 *  saying the SOURCE app's scheme while the manifest correctly registered
 *  `com.hearqa.karaoke`. Nothing failed to compile and nothing failed to run —
 *  Android simply routed the completed sign-in to whichever app owns the
 *  scheme. With both apps installed (the normal case for a user with more than
 *  one HearQA app) that other app came to the foreground holding the session,
 *  and karaoke could never sign in at all. Measured on a real device
 *  2026-08-04; `scripts/check-oauth-scheme.mjs` now makes it a red build.
 *
 *  A clean phone would merely have failed the redirect, so this is invisible
 *  unless both apps are present. If this app is ever renamed again, change it
 *  in BOTH places: here and `android/app/src/main/AndroidManifest.xml`. */
const NATIVE_REDIRECT_URI = 'com.hearqa.karaoke://oauthredirect';

function getRedirectUri(): string {
  return isNativePlatform() ? NATIVE_REDIRECT_URI : `${window.location.origin}/`;
}

export async function initiateGoogleLogin(): Promise<void> {
  const verifier = generateRandomString(64);
  localStorage.setItem(PKCE_VERIFIER_KEY, verifier);
  const stateNonce = generateRandomString(32);
  localStorage.setItem(STATE_NONCE_KEY, stateNonce);
  const challenge = await generateCodeChallenge(verifier);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: getRedirectUri(),
    scope: 'openid email profile',
    code_challenge_method: 'S256',
    code_challenge: challenge,
    identity_provider: 'Google',
    state: stateNonce,
  });
  // This ONE redirect to Cognito's Hosted UI is unavoidable — Google
  // federation requires a real top-level navigation. Everything after the
  // bounce back (the code→token exchange) happens server-side via the BFF.
  window.location.href = `https://${COGNITO_DOMAIN}/oauth2/authorize?${params}`;
}

/** Shared code→token exchange, used by both return paths (web query-string
 *  reload, and the Android native deep link) — everything after the
 *  provider-specific "how did we get the code+state" part is identical: same
 *  PKCE verifier check, same BFF call, same token result. `redirectUri` must
 *  be the EXACT string sent in the original `/oauth2/authorize` request
 *  (Cognito/OAuth requires it match on both legs); each caller passes what
 *  `getRedirectUri()` returned for its own platform. Returns a discriminated
 *  result (not just `null` on failure) so callers can surface SOMETHING to
 *  the user instead of silently dropping back to a blank sign-in screen —
 *  and so `console.error` breadcrumbs exist for whichever failure mode hit
 *  (missing/mismatched PKCE state vs. a real BFF/network error) instead of
 *  every failure looking identical from the outside. */
async function exchangeOAuthCode(
  code: string, state: string | null, redirectUri: string,
): Promise<{ success: true; user: WebUser } | { success: false; error: WebAuthError }> {
  const verifier = localStorage.getItem(PKCE_VERIFIER_KEY);
  const expectedNonce = localStorage.getItem(STATE_NONCE_KEY);
  localStorage.removeItem(PKCE_VERIFIER_KEY);
  localStorage.removeItem(STATE_NONCE_KEY);
  if (!verifier || !state || state !== expectedNonce) {
    // On Android this fires when the app's process (and its in-memory/
    // localStorage-backed PKCE verifier) got reclaimed by the OS while
    // backgrounded for the full Google sign-in round trip (a real risk —
    // unlike the web path, this bounces to a WHOLE SEPARATE app (Chrome),
    // not just another tab, for however long the user takes to authenticate).
    console.error('[oauth] missing/mismatched PKCE verifier or state nonce — sign-in session did not survive the round trip', { hasVerifier: !!verifier, hasState: !!state, stateMatches: state === expectedNonce });
    return { success: false, error: { code: 'unknown', message: 'OAuth session lost (verifier/state missing)' } };
  }

  try {
    const res = await fetch(`${AI_BASE}/v1/auth/oauth/callback`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: redirectUri }),
    });
    if (!res.ok) {
      const message = await bffErrorMessage(res);
      console.error('[oauth] BFF /v1/auth/oauth/callback rejected the code exchange', res.status, message);
      return { success: false, error: { code: mapBffStatus(res.status), message } };
    }
    const tokens: TokenResult = await res.json();
    return { success: true, user: applyTokenResult(tokens) };
  } catch (err) {
    console.error('[oauth] network error exchanging the OAuth code with the BFF', err);
    return { success: false, error: { code: 'network_error', message: 'Network error' } };
  }
}

/** Call once at boot, before rendering. If the URL carries a pending OAuth
 *  callback (`?code=&state=`), completes the token exchange via the BFF,
 *  strips the query string (so a reload never re-submits a spent auth
 *  code), and returns the signed-in user. Returns null when there's
 *  nothing to do (no `?code=` at all — not a failure, just nothing pending).
 *  Web-only path (reads `window.location`) — the Android native equivalent
 *  is `handleNativeOAuthRedirect`, below. */
export async function handlePendingOAuthCallback(): Promise<
  { success: true; user: WebUser } | { success: false; error: WebAuthError } | null
> {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const idpError = url.searchParams.get('error');

  // Always strip the query string, even on failure — a stale/replayed
  // `?code=`/`?error=` must never linger and get resubmitted/re-read on the
  // next reload.
  const clean = () => window.history.replaceState(null, '', window.location.pathname);

  if (idpError) {
    console.error('[oauth] Cognito/Google returned an error redirect', idpError, url.searchParams.get('error_description'));
    clean();
    return { success: false, error: { code: 'unknown', message: idpError } };
  }
  if (!code) return null;

  const result = await exchangeOAuthCode(code, state, getRedirectUri());
  clean();
  return result;
}

/** Android native equivalent of `handlePendingOAuthCallback` — called from
 *  App.tsx's `@capacitor/app` `appUrlOpen` listener with the FULL deep-link
 *  URL Android handed back to the app (`com.hearqa.karaoke://oauthredirect?code=
 *  ...&state=...`). Unlike the web path, there's no `window.location` to
 *  read (this app instance's WebView never navigated anywhere — Android
 *  routed the link straight to the activity) or to clean up afterwards. */
export async function handleNativeOAuthRedirect(
  url: string,
): Promise<{ success: true; user: WebUser } | { success: false; error: WebAuthError } | null> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  const code = parsed.searchParams.get('code');
  const state = parsed.searchParams.get('state');
  const idpError = parsed.searchParams.get('error');
  if (idpError) {
    console.error('[oauth] Cognito/Google returned an error deep link', idpError, parsed.searchParams.get('error_description'));
    return { success: false, error: { code: 'unknown', message: idpError } };
  }
  if (!code) return null;
  return exchangeOAuthCode(code, state, getRedirectUri());
}

let _refreshing: Promise<boolean> | null = null;

async function refreshFromBff(): Promise<boolean> {
  try {
    const res = await fetch(`${AI_BASE}/v1/auth/refresh`, { method: 'POST', credentials: 'include' });
    if (!res.ok) return false;
    const tokens: TokenResult = await res.json();
    applyTokenResult(tokens);
    return true;
  } catch {
    return false;
  }
}

function isNearExpiry(): boolean {
  if (!_idToken) return true;
  return Date.now() >= _expiresAtMs - 5 * 60 * 1000;
}

/** True when a web-login session MIGHT exist (idToken already in memory, or
 *  the non-sensitive hint cookie says a refresh is worth trying) — used at
 *  boot to decide "skip the sign-in screen, go straight to browse" vs "show
 *  the sign-in screen". Doesn't guarantee the refresh will succeed (the
 *  cookie could be stale/revoked); callers still go through
 *  `getWebAccessToken()` to get a validated token. */
export function hasWebSession(): boolean {
  return !!_idToken || hasSessionHint();
}

export function getWebUser(): WebUser | null {
  if (!_idToken || isNearExpiry()) return null; // stale; async path refreshes
  return toWebUser(_idToken);
}

/** Return a valid ID token for the direct-login session, refreshing first if
 *  it's within 5 minutes of expiry (or not yet loaded this tab). Throws if
 *  there's no web session at all (caller — `auth.ts`'s `getAccessToken()` —
 *  falls back to TV pairing, or the app routes to the sign-in screen). */
export async function getWebAccessToken(): Promise<string> {
  if (!hasWebSession()) throw new Error('no web session');
  if (_idToken && !isNearExpiry()) return _idToken;
  if (!_refreshing) _refreshing = refreshFromBff().finally(() => { _refreshing = null; });
  const ok = await _refreshing;
  if (!ok || !_idToken) { clearWebSession(); throw new Error('web session refresh failed'); }
  return _idToken;
}

export function clearWebSession(): void {
  _idToken = null;
  _expiresAtMs = 0;
  // Best-effort — the backend clears the real httpOnly + hint cookies; this
  // fire-and-forget call just makes sure the server-side session (and the
  // Cognito refresh token behind it) is invalidated too, not just our local
  // in-memory copy.
  void fetch(`${AI_BASE}/v1/auth/logout`, { method: 'POST', credentials: 'include' }).catch(() => {});
}
