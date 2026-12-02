import { Capacitor, registerPlugin } from '@capacitor/core';

import { withTimeout } from './withTimeout';

interface AndroidTvInfoPlugin {
  isTv(): Promise<{ isTv: boolean }>;
  deviceName(): Promise<{ name: string }>;
}

const AndroidTvInfo = registerPlugin<AndroidTvInfoPlugin>('AndroidTvInfo');

/**
 * Resolves whether THIS native Android process is running on real Android TV
 * / Google TV hardware (backed by `UiModeManager.UI_MODE_TYPE_TELEVISION` on
 * the native side — see `android/.../device/AndroidTvInfoPlugin.kt`), as
 * opposed to a phone/tablet.
 *
 * Returns `null` immediately (no native call at all) on every platform that
 * isn't a native Android build — Tizen and the plain web/PWA browser build
 * keep using the existing touch/pointer heuristics in `webShell/deviceClass.ts`
 * completely unchanged, since those are the ONLY signal available there and
 * they work fine for arbitrary desktop/phone/tablet browsers.
 *
 * ALWAYS SETTLES, and that is load-bearing. A native bridge failure (e.g. an
 * old installed build without this plugin) falls back to `null` so boot still
 * proceeds via the browser heuristics rather than crashing.
 *
 * The `try/catch` alone did NOT deliver that promise, and the gap was fatal.
 * `catch` fires on a REJECTION; a Capacitor bridge whose native side is
 * missing or wedged returns a promise that never settles at all. Since
 * `main.tsx` awaits this BEFORE `createRoot`, a hang meant the app never
 * rendered — a permanent black screen on a TV, with no error, no crash, and a
 * `catch` sitting right there that could never run. Hence the hard timeout:
 * it converts "never" into the same `null` the catch already handled.
 *
 * Must be awaited BEFORE `deviceClass.ts`'s consumers are first evaluated —
 * see `main.tsx`'s bootstrap, which dynamically imports `App`/`WebShellGate`
 * only after this resolves, so every module-scope `const FLUID = ...`-style
 * read across the app sees the corrected value. That ordering is why a hang
 * here is fatal rather than merely slow, and why the ceiling is deliberately
 * short: a real `UiModeManager` lookup is a fast synchronous JNI call, so
 * anything approaching this bound is already a broken bridge, not a slow one.
 */
const DETECT_TIMEOUT_MS = 1500;

export async function detectAndroidTv(): Promise<boolean | null> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return null;
  return withTimeout(
    AndroidTvInfo.isTv().then(({ isTv }) => isTv),
    DETECT_TIMEOUT_MS,
    null,
  );
}


/**
 * What this television calls itself, e.g. "Xiaomi MiTV-MOOR2".
 *
 * Sent once at pairing so the owner's device list shows something they can
 * tell apart. Empty string on any platform that cannot answer (Tizen, browser)
 * or on any failure — the backend then falls back to a generic name, which is
 * exactly the old behaviour.
 */
export async function androidDeviceName(): Promise<string> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return '';
  try {
    return await withTimeout(
      AndroidTvInfo.deviceName().then(({ name }) => name || ''),
      DETECT_TIMEOUT_MS,
      '',
    );
  } catch {
    return '';
  }
}
