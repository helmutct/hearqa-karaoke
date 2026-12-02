import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { init as initSpatial } from '@noriginmedia/norigin-spatial-navigation';
import { registerRemoteKeys } from './lib/remote';
import { detectAndroidTv } from './lib/androidTv';
import { setAndroidTvOverride } from './webShell/deviceClass';
import './global.css';

// Boot-stage breadcrumbs: on a locked retail TV we have no console, so each
// step paints a badge (see index.html). If the screen freezes, the last badge
// tells us exactly which step hung. Everything is wrapped so a throw is shown.
declare global {
  interface Window { __hearqaBootLog?: (m: string) => void; __hearqaAppReady?: boolean }
}
const log = (m: string) => { try { window.__hearqaBootLog?.(m); } catch { /* noop */ } };

/** Async so the native Android-TV-vs-phone check (`detectAndroidTv` +
 *  `setAndroidTvOverride`, see webShell/deviceClass.ts) can resolve BEFORE
 *  `App`/`WebShellGate` are ever imported. Both modules — and a bunch of
 *  their descendants (Tv.tsx, SearchScreen.tsx, PosterRail.tsx, etc.) — read
 *  deviceClass.ts's `isTouchMobile()`/`isRealTv()`/etc. as module-scope
 *  `const`s evaluated exactly once at first import, so the override has to
 *  land before that first `import()` call, not merely before render.
 *  Tizen and plain web/PWA builds see zero added latency: `detectAndroidTv()`
 *  resolves to `null` synchronously-fast (no native bridge call is made) on
 *  every platform except a native Android build. */
async function bootstrap() {
  try {
    log('module exec');

    // Spatial navigation: D-pad drives focus across the UI. shouldFocusDOMNode is
    // OFF: calling native .focus() on every move forces a reflow + a second
    // (browser) scroll on a weak TV — Norigin tracks focus in state and we scroll
    // via FocusButton's scrollIntoView, so native focus only added latency.
    initSpatial({ debug: false, visualDebug: false, shouldFocusDOMNode: false });
    log('spatial init');

    registerRemoteKeys();
    log('keys registered');


    const androidTv = await detectAndroidTv();
    setAndroidTvOverride(androidTv);
    log(`android tv detect: ${androidTv}`);

    // Tizen never imports WebShellGate at all (WebShellGate itself renders
    // <App/> internally for the web build), so this stays a single
    // conditional import instead of always pulling both branches.
    const Root = __HEARQA_PLATFORM__ === 'web'
      ? (await import('./webShell/WebShellGate')).WebShellGate
      : (await import('./App')).App;

    const rootEl = document.getElementById('root');
    if (!rootEl) throw new Error('#root missing');
    createRoot(rootEl).render(
      <StrictMode>
        <Root />
      </StrictMode>,
    );
    log('render called');
  } catch (e) {
    // Surface to the on-screen error panel via the global error handler.
    setTimeout(() => { throw e; }, 0);
  }
}

void bootstrap();
