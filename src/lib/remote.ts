/**
 * TV remote handling. Registers the non-default keys we need with Tizen's
 * `tvinputdevice` (volume/power stay platform-handled) and exposes a tiny
 * keyCode → action map + a React hook so screens can handle Back / colour /
 * media / number keys consistently. The whole app is fully operable on the
 * D-pad alone; voice + phone companion are optional layers on top.
 */

import { useEffect } from 'react';

interface TvInputDevice {
  registerKey(name: string): void;
  registerKeys?(names: string[]): void;
}
interface TizenApplication { exit(): void }
declare global {
  interface Window {
    tizen?: {
      tvinputdevice?: TvInputDevice;
      application?: { getCurrentApplication?: () => TizenApplication };
    };
  }
}

// Tizen TV remote key codes (the ones not delivered by default need registering).
export const KEY = {
  LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, SPACE: 32,
  BACK: 10009, // Tizen RETURN
  RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406,
  PLAY: 415, PAUSE: 19, STOP: 413, PLAYPAUSE: 10252,
  CH_UP: 427, CH_DOWN: 428,
  N0: 48, N9: 57,
} as const;

// Registering a key CLAIMS it from the platform: Tizen then delivers it to
// this app instead of handling it itself. So registering a key nothing handles
// is strictly worse than not registering it — the press is swallowed rather
// than falling through to the TV's own behaviour.
//
// That is what digits '0'-'9' did here until 2026-08-04. They were registered
// and there was a complete, correct `makeChannelNumberBuffer()` to consume
// them — with ZERO call sites in the entire repo. Direct channel-number entry
// therefore did nothing at all on a real remote, while still taking the keys.
//
// Re-adding them requires the FEATURE, not just the registration, and that is
// blocked on data neither IPTV path currently keeps: `m3u_parser.py` reads
// `tvg-chno-id` as an alias for `tvg_id` but never `tvg-chno` itself, and
// `xtream.py` drops the panel's `num`. Both discard the channel number at
// parse time, so there is nothing for a typed number to select. Wire that
// through first (parser → model → API → `Channel` → a number index), then an
// on-screen digit overlay, then register these again.
const REGISTER = [
  'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
  'MediaPlay', 'MediaPause', 'MediaStop', 'MediaPlayPause',
  'ChannelUp', 'ChannelDown',
];

let registered = false;

/** Call once at app start. No-op off-device. */
export function registerRemoteKeys(): void {
  if (registered) return;
  registered = true;
  const dev = window.tizen?.tvinputdevice;
  if (!dev) return;
  try {
    if (dev.registerKeys) dev.registerKeys(REGISTER);
    else REGISTER.forEach((k) => dev.registerKey(k));
  } catch { /* some keys unsupported on older models — ignore */ }
}

/** Subscribe to keydown for the lifetime of a component. Return true from the
 *  handler to mark the key handled (we always preventDefault for known keys). */
export function useRemoteKey(handler: (keyCode: number, e: KeyboardEvent) => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape → the same BACK action everywhere: every browser/desktop/laptop
      // convention (close a modal, back out of a view) uses Escape, but there's
      // no physical key that sends Tizen's BACK/RETURN code (10009) on a real
      // keyboard — so without this translation, every Back-driven affordance
      // (closing the Guide, a menu, a detail page, the exit-confirm dialog...)
      // was silently unreachable off a TV remote. Tizen's own remote already
      // sends 10009 directly and never fires `Escape`, so this is purely
      // additive for keyboard users, never double-fires on a real remote.
      const code = e.key === 'Escape' ? KEY.BACK : e.keyCode;
      handler(code, e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handler]);
}

/** True when the nav-rail drawer currently holds focus. Screens use this to
 *  avoid stealing focus back to their content on a data refresh while the user
 *  is navigating the open menu. */
export function railHasFocus(): boolean {
  return !!document.querySelector('[data-nav][data-focused]');
}

// `makeChannelNumberBuffer()` lived here and was deleted 2026-08-04: complete,
// correct, and called from nowhere. See the REGISTER comment above for what
// direct channel-number entry actually needs before it can come back — it is a
// backend/data change, not a UI one. Recover it from git if that work starts.
