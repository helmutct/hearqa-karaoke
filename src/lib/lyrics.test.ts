/**
 * The within-line timing model.
 *
 * These pin the two properties a singer actually feels, both of which were
 * wrong at some point and neither of which is visible in a screenshot:
 *
 *   1. The sweep never runs past the next cue (instrumental breaks).
 *   2. `lineSpanSeconds` and `lineProgress` agree — they were one function,
 *      and the word highlight now needs the span in wall-clock seconds while
 *      the sweep needs a 0..1 fraction. Two copies of the cap rule would be
 *      two chances to disagree.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { activeLineIndex, lineProgress, lineSpanSeconds, type LyricLine } from './lyrics';

const line = (time: number, text: string) => ({ time, text });

describe('lineSpanSeconds', () => {
  it('caps the span at the next cue rather than the character estimate', () => {
    // 22 chars * 0.159 = ~3.5s of words, but the next cue is 1s away. The
    // singer is already on the next line by then, so 1s is the truth.
    const synced = [line(10, 'You know I love you so'), line(11, 'next')];
    assert.ok(lineSpanSeconds(synced, 0) <= 1.001);
  });

  it('caps at the character estimate when the gap is an instrumental break', () => {
    // Measured in the real corpus: this exact line spans 25s between cues.
    // Sweeping across all of it would crawl a highlight over silence.
    const synced = [line(0, 'You know I love you so'), line(25, 'next')];
    const span = lineSpanSeconds(synced, 0);
    assert.ok(span < 5, `expected the words' own duration, got ${span}s`);
  });

  it('never returns zero, which would make progress divide by zero', () => {
    assert.ok(lineSpanSeconds([line(0, '')], 0) > 0);
    assert.ok(lineSpanSeconds([], 0) > 0);
    assert.ok(lineSpanSeconds([line(0, 'x')], -1) > 0);
  });
});

describe('lineProgress agrees with lineSpanSeconds', () => {
  it('reaches exactly 1.0 after one span has elapsed', () => {
    const synced = [line(10, 'Something worth singing'), line(30, 'next')];
    const span = lineSpanSeconds(synced, 0);
    // The contract the word highlight depends on: at t = start + span the
    // sweep is complete. If these two drift, the last word lights up at a
    // different moment than the sweep finishes.
    assert.equal(lineProgress(synced, 0, 10 + span), 1);
    assert.ok(lineProgress(synced, 0, 10 + span / 2) > 0.49);
    assert.ok(lineProgress(synced, 0, 10 + span / 2) < 0.51);
  });

  it('is 0 before the line starts — never highlights a lyric nobody reached', () => {
    const synced = [line(10, 'Not yet'), line(20, 'next')];
    assert.equal(lineProgress(synced, 0, 9.9), 0);
  });
});

describe('activeLineIndex', () => {
  it('selects the line whose cue has passed', () => {
    const synced = [line(0, 'a'), line(5, 'b'), line(10, 'c')];
    assert.equal(activeLineIndex(synced, 5.1), 1);
    assert.equal(activeLineIndex(synced, 9.9), 1);
    assert.equal(activeLineIndex(synced, 10), 2);
  });

  it('reports NO active line during the intro', () => {
    // The contract LyricsStage depends on: -1 means "nobody is singing yet",
    // so the bright now-singing slot stays EMPTY and the opening line shows
    // dim in the upcoming slot instead.
    //
    // This matters far more than it looks. Measured across 6 songs, the intro
    // before any singing runs a median 18.7s — Thunderstruck is 29.0s. The
    // stage used to render the opening line lit and sweeping for all of it,
    // cueing the singer half a minute early.
    const synced = [line(19.2, 'When you were here before'), line(23, 'next')];
    assert.equal(activeLineIndex(synced, 0), -1);
    assert.equal(activeLineIndex(synced, 19.1), -1);
    assert.equal(activeLineIndex(synced, 19.2), 0, 'the first cue must activate exactly on time');
  });

  it('leaves the sweep at zero while no line is active', () => {
    // A sweep running during the intro is the same lie in motion: the
    // highlight would finish crossing a line before a note is sung.
    const synced = [line(19.2, 'When you were here before'), line(23, 'next')];
    assert.equal(lineProgress(synced, -1, 5), 0);
  });
});

/**
 * A malformed cue must never produce NaN.
 *
 * NaN progress reaches CSS as `width: NaN%`, which browsers DROP: the
 * highlight stops sweeping mid-song and the singer loses their place, with no
 * error anywhere to explain it. Three of five malformed shapes did this before
 * the guard — `started <= 0` does not catch NaN, because every comparison
 * against NaN is false.
 */
describe('malformed cues never yield NaN', () => {
  const MALFORMED: Array<[string, LyricLine[], number]> = [
    ['a NaN cue time', [{ time: NaN, text: 'hello' }, { time: 5, text: 'x' }], 2],
    ['a missing cue time', [{ time: undefined as unknown as number, text: 'hello' }], 2],
    ['a NaN player position', [{ time: 0, text: 'hello' }], NaN],
    ['a -Infinity cue time', [{ time: -Infinity, text: 'hi' }], 2],
    ['a NaN on the NEXT cue', [{ time: 0, text: 'hi' }, { time: NaN, text: 'x' }], 1],
  ];

  for (const [what, synced, position] of MALFORMED) {
    it(`survives ${what}`, () => {
      const progress = lineProgress(synced, 0, position);
      const span = lineSpanSeconds(synced, 0);
      assert.ok(Number.isFinite(progress), `progress was ${progress}`);
      assert.ok(progress >= 0 && progress <= 1, `progress out of range: ${progress}`);
      assert.ok(Number.isFinite(span) && span > 0, `span was ${span}`);
    });
  }

  it('still sweeps a well-formed line', () => {
    const synced: LyricLine[] = [{ time: 10, text: 'hello there' }, { time: 14, text: 'x' }];
    assert.equal(lineProgress(synced, 0, 9), 0);
    assert.ok(lineProgress(synced, 0, 10.5) > 0);
    assert.equal(lineProgress(synced, 0, 99), 1);
  });
});
