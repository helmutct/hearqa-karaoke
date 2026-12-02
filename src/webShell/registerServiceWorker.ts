import { Capacitor } from '@capacitor/core';

let registered = false;

/** Register the offline service worker — BROWSERS ONLY.
 *
 *  `__HEARQA_PLATFORM__ === 'web'` is TRUE inside the Android app: the APK
 *  wraps the very same `dist-web` bundle. So this guard alone let the SW
 *  register inside Capacitor, where it immediately tried to precache
 *  `/.vite/manifest.json` and logged, three times per launch:
 *
 *      E Capacitor: Unable to open asset URL:
 *        https://karaoke.hearqa.com/.vite/manifest.json
 *
 *  Capacitor's asset handler will not serve a DOT-directory, so the file is
 *  present in the APK and still unreachable. Harmless today — the SW is
 *  pointless in a native shell anyway, since the assets are already local —
 *  but it is a real error on every cold start and it hides genuine ones.
 *
 *  `Capacitor.isNativePlatform()` is the correct discriminator here, not the
 *  build-time platform flag: one bundle, two hosts. */
export function registerWebServiceWorker() {
  if (Capacitor.isNativePlatform()) return;
  if (registered || __HEARQA_PLATFORM__ !== 'web' || !('serviceWorker' in navigator)) return;
  registered = true;
  const register = () => {
    void navigator.serviceWorker.register('/sw.js').catch((error) => {
      console.warn('service worker registration failed', error);
    });
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
