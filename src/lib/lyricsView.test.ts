/**
 * Which lyric view a song gets — every case here has been wrong on a stage.
 *
 * The two failures are opposites, and each was introduced by fixing the other:
 *
 *   a wall of text   over the QR code, over the video, full size, at the start
 *                    of EVERY track — because `positionSeconds` resets to null
 *                    on each song change and the condition treated "clock not
 *                    started" the same as "no timings".
 *   a blank stage    the fix for the above returned null unconditionally, so a
 *                    clock that never came left nothing on screen at all —
 *                    strictly worse than the text it replaced.
 *
 * A test covering one direction lets the other ship. Both are pinned.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { lyricView, type LyricViewInput } from './lyricsView';

const input = (over: Partial<LyricViewInput> = {}): LyricViewInput => ({
  found: true,
  syncedCues: 40,
  hasPlainText: true,
  positionSeconds: 12,
  clockLate: false,
  ...over,
});

describe('the lyric degradation ladder', () => {
  it('shows the synced window when cues and a clock are both present', () => {
    assert.equal(lyricView(input()), 'synced');
  });

  it('WAITS while the clock is still starting', () => {
    // The room is looking at the screen at exactly this moment — the gap
    // between "song loaded" and "first position tick" is ~1.6s measured. This
    // must NOT be a wall of text that then vanishes.
    assert.equal(lyricView(input({ positionSeconds: null })), 'waiting');
  });

  it('gives up waiting once the clock is provably late', () => {
    // Bounded, because an unconditional wait left a permanently blank stage
    // when the clock never arrived at all.
    assert.equal(
      lyricView(input({ positionSeconds: null, clockLate: true })),
      'unsynced',
    );
  });

  it('shows unsynced text when there are no timings at all', () => {
    // Nothing to wait for: no clock will make cues appear.
    assert.equal(lyricView(input({ syncedCues: 0 })), 'unsynced');
  });

  it('never waits when there are no cues to wait for', () => {
    // The distinction the first version missed. "No timings" and "timings not
    // ready" look identical in `positionSeconds === null` and need opposite
    // treatment.
    assert.equal(
      lyricView(input({ syncedCues: 0, positionSeconds: null })),
      'unsynced',
    );
  });

  it('renders nothing when the provider found no lyrics', () => {
    assert.equal(lyricView(input({ found: false })), 'nothing');
  });

  it('renders nothing rather than an empty box', () => {
    // Lyrics "found" but with no cues and no text is a provider quirk; a bare
    // empty panel over the video is worse than no panel.
    assert.equal(
      lyricView(input({ syncedCues: 0, hasPlainText: false })),
      'nothing',
    );
  });

  it('falls back to the cue text when there is no plain text', () => {
    // Cues exist but the clock never came. Joining the cue lines is still
    // words on a screen, which is the whole product.
    assert.equal(
      lyricView(input({ positionSeconds: null, clockLate: true, hasPlainText: false })),
      'unsynced',
    );
  });
});

describe('the invariants both bugs violated', () => {
  it('a song WITH cues never dumps a wall of text before the clock starts', () => {
    for (const cues of [1, 10, 200]) {
      assert.notEqual(
        lyricView(input({ syncedCues: cues, positionSeconds: null })),
        'unsynced',
        `${cues} cues flashed the full text while waiting for the clock`,
      );
    }
  });

  it('a stage is never left blank when there are words to show', () => {
    // The second bug. Every combination that HAS text must render something.
    const withWords = [
      input({ syncedCues: 0 }),
      input({ positionSeconds: null, clockLate: true }),
      input({ syncedCues: 0, positionSeconds: null }),
    ];
    for (const i of withWords) {
      assert.notEqual(lyricView(i), 'nothing', `blank stage for ${JSON.stringify(i)}`);
    }
  });
});
