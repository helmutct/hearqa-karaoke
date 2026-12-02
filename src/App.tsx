/**
 * HearQA Karaoke — the TV app.
 *
 * The television is the STAGE: it shows the join QR, the song, and the words.
 * Every control lives on the phones in the room, relayed through the party
 * Durable Object (`hearqa-asr-cf`). That asymmetry is the product, not a
 * limitation — at a party the remote is on a table across the room and
 * everyone is already holding a phone.
 *
 * WHY THIS IS ITS OWN APP
 * =======================
 * It began as a tab inside a larger TV app whose other destinations were
 * capability-gated — they checked what the signed-in account could serve and
 * disappeared when it could not — while Karaoke had no such gate and was
 * therefore always on screen. A tab that is always visible inside a product
 * it does not belong to is a second product in the wrong store listing.
 * Different product, different store listing, different app.
 *
 * Shipping the same three targets as its siblings, from one `src/`:
 *   Tizen        `vite.config.ts`      → dist/      (inlined, chrome69)
 *   web / PWA    `vite.web.config.ts`  → dist-web/  (es2020, service worker)
 *   Android TV   Capacitor, wrapping that SAME dist-web/ bundle
 *
 * So `__HEARQA_PLATFORM__ === 'web'` is TRUE ON ANDROID TV. For "is this a
 * plain browser rather than a television?" use `isBrowserWeb()`. That
 * distinction is enforced by `scripts/check-platform.mjs`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';

import { KaraokeScreen } from './screens/KaraokeScreen';
import { PairScreen } from './screens/PairScreen';
import { SignInScreen } from './screens/SignInScreen';
import { Spinner } from './ui/Spinner';
import { color } from './ui/tokens';
import {
  clearPendingPair, loadPendingPair, loadTokens, pairPollUntilApproved, pairStart,
  savePendingPair, saveTokens, type PairCancel, type PairStart,
} from './lib/auth';
import {
  handleNativeOAuthRedirect, handlePendingOAuthCallback, hasWebSession, type WebAuthError,
} from './lib/webAuth';
import { isBrowserWeb } from './webShell/deviceClass';
import { registerRemoteKeys } from './lib/remote';

type Mode = 'loading' | 'pair' | 'signin' | 'stage';

function Center({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: color.bg,
    }}>
      {children}
    </div>
  );
}

export function App() {
  const [mode, setMode] = useState<Mode>('loading');
  const [pair, setPair] = useState<PairStart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signinError, setSigninError] = useState<WebAuthError | null>(null);
  const booted = useRef(false);
  const pairCancel = useRef<PairCancel>({ cancelled: false });

  const beginPairing = useCallback(async (cancel: PairCancel) => {
    try {
      // Resume a code already on screen rather than minting a fresh one: a
      // remount would otherwise replace the digits the user is halfway
      // through typing on their phone.
      const saved = loadPendingPair();
      const start = saved ?? (await pairStart());
      if (!saved) savePendingPair(start);
      setPair(start);
      setError(null);
      setMode('pair');

      const tokens = await pairPollUntilApproved(start, cancel);
      clearPendingPair();
      saveTokens(tokens);
      setMode('stage');
    } catch (e) {
      // A cancelled loop is a superseded mount, not a failure — staying quiet
      // is what stops a stale poll from re-showing an expired code.
      if (cancel.cancelled) return;
      clearPendingPair();
      setError(e instanceof Error ? e.message : 'pairing failed');
    }
  }, []);

  useEffect(() => {
    // StrictMode double-invokes effects in dev; pairing must start once.
    if (booted.current) return;
    booted.current = true;

    registerRemoteKeys();

    // Android only: Google refuses OAuth inside an embedded WebView, so
    // sign-in bounces to the system browser and returns via a custom-scheme
    // deep link rather than a location change. `handlePendingOAuthCallback`
    // reads `window.location` and can never see that, hence this listener.
    let removeAppUrlListener: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('appUrlOpen', ({ url }) => {
        void handleNativeOAuthRedirect(url).then((result) => {
          if (!result) return;
          if (result.success) { setSigninError(null); setMode('stage'); }
          else setSigninError(result.error);
        });
      }).then((handle) => { removeAppUrlListener = () => handle.remove(); });
    }

    void (async () => {
      // A paired television already has tokens.
      if (loadTokens()) { setMode('stage'); return; }

      if (isBrowserWeb()) {
        // A plain browser signs in directly against Cognito, sharing the
        // session with hearqa.com through a `.hearqa.com` cookie — so a host
        // already signed in on the website lands here authenticated.
        await handlePendingOAuthCallback();
        setMode(hasWebSession() ? 'stage' : 'signin');
        return;
      }

      // A real television (Tizen, or Android TV) pairs with a phone.
      await beginPairing(pairCancel.current);
    })();

    const cancel = pairCancel.current;
    return () => {
      cancel.cancelled = true;
      removeAppUrlListener?.();
    };
  }, [beginPairing]);

  if (mode === 'loading') return <Center><Spinner /></Center>;
  if (mode === 'pair') return <PairScreen pair={pair} error={error} />;
  if (mode === 'signin') {
    return (
      <SignInScreen
        initialError={signinError}
        onSignedIn={() => { setSigninError(null); setMode('stage'); }}
      />
    );
  }
  return <KaraokeScreen />;
}
