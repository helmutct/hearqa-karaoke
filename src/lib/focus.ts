/**
 * Spatial-navigation focus helpers that paper over Norigin timing on the TV.
 */
import { setFocus, getCurrentFocusKey, doesFocusableExist } from '@noriginmedia/norigin-spatial-navigation';

/**
 * setFocus, retried across frames until focus actually LANDS on `key`.
 *
 * Norigin registers a node's `focusable` flag in a passive `useEffect` (which
 * React runs AFTER paint), but a `requestAnimationFrame` callback runs BEFORE
 * paint. So right after a node flips non-focusable → focusable (e.g. opening the
 * nav drawer), a single setFocus in the next rAF no-ops. Retrying until
 * `getCurrentFocusKey()` confirms the focus took bridges that one-paint gap.
 */
export function focusWhenReady(key: string, tries = 14): void {
  const tick = (n: number) => {
    if (doesFocusableExist(key)) void setFocus(key);
    if (getCurrentFocusKey() === key || n <= 0) return;
    requestAnimationFrame(() => tick(n - 1));
  };
  requestAnimationFrame(() => tick(tries));
}
