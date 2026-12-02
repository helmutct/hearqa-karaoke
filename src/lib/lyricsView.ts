/**
 * Which lyric view a song gets, and when.
 *
 * There are four outcomes and every one of them has been wrong on a real
 * stage, which is why this is a function rather than a chain of `if`s inside
 * a render:
 *
 *   nothing   no lyrics at all
 *   waiting   synced cues exist, the clock has not started yet
 *   unsynced  no usable timings — show the whole text
 *   synced    the three-line window with the word sweep
 *
 * WHAT WENT WRONG, TWICE, IN OPPOSITE DIRECTIONS
 * ==============================================
 * 1. The condition was `synced.length === 0 || positionSeconds === null`, so a
 *    song WITH perfectly good cues dumped its entire lyric across the screen —
 *    over the QR code, over the video, full size — for the whole gap between
 *    "song loaded" and "stage reported its first position". Because
 *    `positionSeconds` resets to null on every song change, this fired at the
 *    start of EVERY track, exactly when the room is looking (measured on
 *    device, 2026-08-04).
 *
 * 2. Fixing it with an unconditional `return null` left a permanently BLANK
 *    stage when the clock never arrived at all — strictly worse than the wall
 *    of text it replaced.
 *
 * So the wait is real but BOUNDED, and the bound only applies from a cold
 * start: once position has ever ticked for this song, a mid-song buffering gap
 * must never swap a working view for static text.
 */

export type LyricView = 'nothing' | 'waiting' | 'unsynced' | 'synced';

export interface LyricViewInput {
  /** Did the lyrics provider return anything for this song? */
  found: boolean;
  /** How many synced cues we hold. */
  syncedCues: number;
  /** Is there plain text to fall back to? */
  hasPlainText: boolean;
  /** The stage's clock, or null when it has not reported yet. */
  positionSeconds: number | null;
  /**
   * Has the cold-start grace period expired without a single tick?
   *
   * Only ever true from a COLD start — see `sawClock` in `LyricsStage`. A song
   * whose clock has ticked once is proven working, and a later gap is
   * buffering, not a missing clock.
   */
  clockLate: boolean;
}

export function lyricView(input: LyricViewInput): LyricView {
  if (!input.found) return 'nothing';

  // Cues exist and the clock is still starting: the synced view is one tick
  // away. Rendering nothing for ~1.6s beats flashing a wall of text that then
  // vanishes.
  if (input.syncedCues > 0 && input.positionSeconds === null && !input.clockLate) {
    return 'waiting';
  }

  // No timings at all, OR timings we cannot use because the clock never came.
  // Either way: unsynced words beat no words.
  if (input.syncedCues === 0 || input.positionSeconds === null) {
    return input.hasPlainText || input.syncedCues > 0 ? 'unsynced' : 'nothing';
  }

  return 'synced';
}
