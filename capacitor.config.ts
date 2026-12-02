import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor config for the Android/Google TV build of HearQA Karaoke.
 *
 * The web app (`dist-web`, same bundle as the PWA) ships INSIDE the WebView —
 * zero UI/route/i18n divergence from `karaoke.hearqa.com`.
 *
 * This wrapper carries NO native player, and must not grow one. The song plays
 * inside the `tv-karaoke.html` iframe against YouTube or a plain https URL —
 * ordinary web playback the WebView handles natively. A native engine only
 * earns its place when the thing being played is something a WebView CANNOT
 * fetch, and nothing karaoke plays is. So the wrapper exists for reach (a Play
 * Store / Google TV listing, a launcher icon) and for `AndroidTvInfo`, which
 * tells `deviceClass.ts` this is a television rather than a phone. Nothing
 * here needs to escape the browser engine.
 *
 * `server.hostname` below is NOT a network config — assets still load from
 * the bundled `webDir` (Capacitor intercepts the request), this only changes
 * what `window.location.origin` REPORTS. Two things silently break without
 * it, both because Capacitor's undeclared default origin is `https://localhost`:
 *  1. Google sign-in (`webAuth.ts`'s `getRedirectUri()` = `location.origin+'/'`)
 *     sends `https://localhost/` as the OAuth `redirect_uri`, which isn't in
 *     Cognito's allowed callback list (only `https://karaoke.hearqa.com/` and
 *     the other real app hosts are) — Cognito's Hosted UI rejects it with a
 *     generic "An error was encountered with the requested page."
 *  2. The BFF's session cookies (`hearqa_ai/auth_bff/router.py`) are
 *     `Domain=.hearqa.com; SameSite=Lax` — from a `https://localhost` origin,
 *     any fetch to `ai.hearqa.com` is CROSS-SITE (localhost shares no
 *     registrable domain with hearqa.com), so `SameSite=Lax` silently drops
 *     the cookie; from `https://karaoke.hearqa.com`, it's same-SITE (same
 *     registrable domain, different subdomain), so it's sent normally.
 * Declaring the real hostname fixes both for free, using the EXACT callback
 * URL Cognito already has registered — no backend/Cognito changes needed.
 */
const config: CapacitorConfig = {
  appId: 'com.hearqa.karaoke',
  appName: 'HearQA Karaoke',
  webDir: 'dist-web',
  server: {
    hostname: 'karaoke.hearqa.com',
    androidScheme: 'https',
    // Without this, any in-app navigation to a DIFFERENT host (e.g.
    // `window.location.assign('https://hearqa.com/...')` from `PairScreen`'s
    // "continue here" or `SignInScreen`'s terms / privacy / forgot-password
    // links) is intercepted by Capacitor's native WebViewClient and thrown
    // out to the OS's system browser instead of staying in this WebView — the
    // exact same broken hand-off `_blank` caused (separate cookie jar, user
    // appears logged out), just via a different code path the `.assign()` fix
    // didn't account for. Found 2026-07-22: `hostname` above only covers
    // karaoke's own host; every in-app link to the main site targets the apex
    // `hearqa.com`, a different host, so it needs its own entry here.
    //
    // ONLY the bare apex — do NOT add `*.hearqa.com` (regressed 2026-07-22,
    // fixed same day): that wildcard also matches `auth.hearqa.com`, which is
    // exactly the ONE host that must NEVER stay inside this embedded WebView.
    // `webAuth.ts`'s `initiateGoogleLogin()` navigates here
    // (`window.location.href = 'https://auth.hearqa.com/oauth2/authorize?...'`)
    // specifically so Capacitor's WebViewClient does NOT recognize the host
    // and bounces it out to the OS system browser (see webAuth.ts's own doc
    // comment: "Google refuses to run its OAuth flow inside ANY embedded
    // WebView"). With the wildcard in place, that navigation stayed inside
    // this WebView instead — Google detected the embedded user-agent and
    // rejected the sign-in with a generic "Something went wrong. Please try
    // again." No other in-app CTA needs a `*.hearqa.com` subdomain to stay
    // in-webview (`ai.hearqa.com`/`asr.hearqa.com` are fetch/WS calls, not
    // navigations) — only the literal apex, listed below.
    allowNavigation: ['hearqa.com'],
  },
  android: {
    // Matches the stage's own background, so there is no white flash between
    // the native splash and the first paint.
    backgroundColor: '#09090b',
  },
};

export default config;
