/**
 * When must the TV (re)send a song to the stage?
 *
 * WHY THIS IS A MODULE
 * ====================
 * The rule lived inside a `postMessage` listener in `KaraokeScreen.tsx`,
 * closed over four refs and a 1,000-line component — so it could not be
 * imported, and it had no test. It is also the rule that broke production
 * TWICE, in opposite directions:
 *
 *   1. NOT re-sending. The iframe is conditionally rendered, so it unmounts
 *      and remounts whenever `waiting` flips — and a remounted iframe is a
 *      blank page. But `loadedRef` still held the item id, so the load effect
 *      refused to tell it again. Measured: the stage reported
 *      `api=false direct=false plain=false v=-` while the TV showed lyrics and
 *      the room said "loading". Nothing could start a song the stage had never
 *      been given.
 *
 *   2. ALWAYS re-sending. `karaoke-ready` ALSO fires from the API player's own
 *      `onReady`, which happens AFTER a successful load — so re-sending
 *      unconditionally restarted the video from zero, forever. Measured:
 *      `api=true` holding the right video, and zero position ticks in 2.5s.
 *
 * Both bugs are one question — "is the stage actually empty?" — and the answer
 * turns entirely on what the stage says it is holding. That is arithmetic on
 * two strings, and belongs somewhere it can be tested.
 */

/** What the TV should do when the stage announces itself. */
export type ReadyAction =
  /** The stage already holds the right video. Leave it playing. */
  | { kind: 'already-loaded' }
  /** The stage is empty or holds the wrong thing. Send the load again. */
  | { kind: 'resend' }
  /** Nothing is supposed to be playing. */
  | { kind: 'idle' };

/**
 * @param stageHolds  the videoId the stage reports having, if it reports one.
 *                    Older stage builds send nothing — treated as "unknown",
 *                    which must resolve to `resend` rather than to
 *                    `already-loaded`: an empty stage that is left alone is a
 *                    dead party, while a redundant re-send merely reloads the
 *                    same video.
 * @param wantVideoId the video the TV believes should be playing, if any.
 */
export function readyAction(
  stageHolds: unknown,
  wantVideoId: string | null | undefined,
): ReadyAction {
  if (!wantVideoId) return { kind: 'idle' };
  if (typeof stageHolds === 'string' && stageHolds && stageHolds === wantVideoId) {
    return { kind: 'already-loaded' };
  }
  return { kind: 'resend' };
}
