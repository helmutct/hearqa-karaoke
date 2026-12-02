/**
 * The handshake that decides whether a room hears anything.
 *
 * These two cases broke production in OPPOSITE directions, which is why the
 * rule needs a test rather than a comment:
 *
 *   - not re-sending  -> the stage sits empty holding nothing, while the TV
 *                        shows lyrics and the room says "loading". Measured:
 *                        `api=false direct=false plain=false v=-`.
 *   - always re-sending -> `karaoke-ready` also fires from the player's own
 *                        `onReady` AFTER a load, so every one restarted the
 *                        video from zero. Measured: `api=true` holding the
 *                        right video, zero position ticks in 2.5s.
 *
 * A test that only covered one direction would have let the other ship — and
 * historically, each fix for one caused the other.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readyAction } from './stageHandshake';

describe('what to do when the stage announces itself', () => {
  it('leaves a correctly-loaded stage alone', () => {
    // `karaoke-ready` fires from the API player's own onReady, AFTER a
    // successful load. Re-sending here is what restarted every video from
    // zero, forever.
    assert.deepEqual(readyAction('vid123', 'vid123'), { kind: 'already-loaded' });
  });

  it('RE-SENDS to a stage that reports holding nothing', () => {
    // The remounted-iframe case: a conditionally-rendered iframe comes back as
    // a blank page, but the TV still believed it had delivered the song.
    assert.deepEqual(readyAction('', 'vid123'), { kind: 'resend' });
    assert.deepEqual(readyAction(null, 'vid123'), { kind: 'resend' });
    assert.deepEqual(readyAction(undefined, 'vid123'), { kind: 'resend' });
  });

  it('re-sends when the stage holds the WRONG video', () => {
    // A stale stage from the previous song. Leaving it would play the last
    // singer's track over this singer's lyrics.
    assert.deepEqual(readyAction('old-video', 'vid123'), { kind: 'resend' });
  });

  it('treats an unknown report as EMPTY, not as loaded', () => {
    // Older stage builds send no `loaded` field at all. The safe reading is
    // "empty": a redundant re-send merely reloads the same video, while
    // wrongly assuming loaded leaves a silent stage in front of a room.
    assert.deepEqual(readyAction(42, 'vid123'), { kind: 'resend' });
    assert.deepEqual(readyAction({}, 'vid123'), { kind: 'resend' });
  });

  it('does nothing when no song is pending', () => {
    assert.deepEqual(readyAction('anything', null), { kind: 'idle' });
    assert.deepEqual(readyAction(null, undefined), { kind: 'idle' });
  });

  it('never reports already-loaded on an empty stage', () => {
    // The single assertion that both production bugs violate. Stated
    // separately from the cases above because it is the INVARIANT: a stage
    // that is not demonstrably holding the right video must be re-sent to.
    for (const held of ['', null, undefined, 0, false, 'other']) {
      assert.notEqual(
        readyAction(held, 'want').kind,
        'already-loaded',
        `stage reporting ${JSON.stringify(held)} was left alone`,
      );
    }
  });
});
