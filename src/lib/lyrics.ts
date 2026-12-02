/**
 * Synced lyrics for the karaoke stage.
 *
 * Karaoke IS real-time lyrics. Everything else on the stage — the video, the
 * artwork, the queue — is context; the words are the product. Until now the TV
 * showed a YouTube karaoke upload and relied on whatever was burned into it,
 * which meant a track with no burned-in words was unsingable and a party with
 * no matching karaoke video was over.
 *
 * WHY THIS IS SAFE TO DEPEND ON
 * ============================
 * `/v1/home/lyrics` is backed by LRCLIB: free, keyless, and cached in DynamoDB
 * because a song's lyrics never change. It does not consume YouTube quota, so
 * it keeps working in exactly the situation where the video path fails —
 * measured during this work, "bohemian rhapsody" returned 0 karaoke videos and
 * 56 timed lines at the same moment.
 *
 * The endpoint needs no auth (verified), so the stage can fetch it without the
 * TV's access token.
 */

import { AI_BASE } from './auth';

export interface LyricLine {
  time: number;
  text: string;
}

export interface Lyrics {
  found: boolean;
  synced: LyricLine[];
  plain: string;
}

const EMPTY: Lyrics = { found: false, synced: [], plain: '' };

/** In-memory per-session cache. A party replays the same song within minutes
 *  (someone always wants it again), and the queue re-renders on every socket
 *  broadcast — without this, each broadcast would refetch. */
const cache = new Map<string, Lyrics>();

function key(artist: string, title: string): string {
  return `${artist.toLowerCase().trim()}|${title.toLowerCase().trim()}`;
}

export async function fetchLyrics(
  artist: string,
  title: string,
  // How long the audio we are about to play actually is. One song has many
  // synced entries with different lengths (single edit / album cut / live
  // take) — Queen's "Bohemian Rhapsody" spans 218s to 357s on LRCLIB — and
  // picking the wrong one drifts the words by up to two minutes. 0 means
  // "unknown", which keeps the previous behaviour.
  durationSeconds = 0,
): Promise<Lyrics> {
  if (!title.trim()) return EMPTY;
  // Duration is part of the cache key for the same reason it is part of the
  // server's: two cuts of one song must not share a cached timing.
  const k = `${key(artist, title)}|${Math.round(durationSeconds)}`;
  const hit = cache.get(k);
  if (hit) return hit;

  try {
    const url =
      `${AI_BASE}/v1/home/lyrics?artist=${encodeURIComponent(artist)}` +
      `&title=${encodeURIComponent(title)}` +
      (durationSeconds > 0 ? `&duration=${Math.round(durationSeconds)}` : '');
    const res = await fetch(url);
    if (!res.ok) return EMPTY;
    const body = (await res.json()) as Partial<Lyrics>;
    const lyrics: Lyrics = {
      found: !!body.found,
      synced: Array.isArray(body.synced) ? body.synced : [],
      plain: typeof body.plain === 'string' ? body.plain : '',
    };
    cache.set(k, lyrics);
    return lyrics;
  } catch {
    // A party must never see an error where the words should be. No lyrics is
    // a quieter failure than a broken screen.
    return EMPTY;
  }
}

/**
 * Which line is being sung right now.
 *
 * Same rule as the music player's `useLyrics`: the last line whose timestamp
 * has passed. Deliberately not a binary search — a song has tens of lines, and
 * this runs once per position tick (1 Hz).
 *
 * Returns -1 before the first line, which the renderer uses to show the intro
 * rather than pre-highlighting a lyric nobody is singing yet.
 */
export function activeLineIndex(synced: LyricLine[], positionSeconds: number): number {
  let active = -1;
  for (let i = 0; i < synced.length; i += 1) {
    if (synced[i].time <= positionSeconds) active = i;
    else break;
  }
  return active;
}

/**
 * How far through the ACTIVE line the singer should be, 0..1.
 *
 * WHY THIS IS THE ONLY SYNC IMPROVEMENT LEFT THAT COSTS NOTHING
 * ============================================================
 * The sync error budget, measured: version selection ~0.000s (consensus
 * picking, median 0.000s / max 0.621s across 11 songs), position clock 0.100s
 * (10 Hz), and **line granularity 2-4s** — which now dominates everything
 * else by an order of magnitude.
 *
 * A cue marks where a line STARTS. Between that cue and the next, a static
 * line tells a singer nothing about where in the words they should be, so the
 * felt error is the whole line duration (median 5.31s measured across 278
 * lines). Sweeping a highlight across the words collapses that to the
 * within-line estimate, and every input is already on the wire: the current
 * cue, the next cue, and a 10 Hz position.
 *
 * No model, no audio decode, no network. Forced alignment was verified as the
 * alternative and measured **6.85s median error at 0.02 confidence** on music
 * (vs 0.96-1.00 on speech) — 30x worse than the pipeline it would replace, for
 * 710 MB of dependencies. This is the cheap half of what that promised.
 *
 * DELIBERATELY LINEAR, AND CAPPED
 * ===============================
 * Real singing is not evenly paced, so this is an estimate — but a moving
 * estimate beats a static line, and nothing available tells us more.
 *
 * The cap is what keeps it honest. 10% of gaps between cues exceed 8s, and
 * those are INSTRUMENTAL BREAKS, not slow singing: measured, "You know I love
 * you so" (22 chars) spans 25s, and "Could I come again, please?" spans 33.6s.
 * Sweeping across those would crawl a highlight over words nobody is singing.
 * So the sweep runs at the natural rate — 0.159 s/char, the measured median
 * for normal lines — and then HOLDS at the end of the line until the next cue.
 */
export function lineProgress(
  synced: LyricLine[],
  activeIndex: number,
  positionSeconds: number,
): number {
  if (activeIndex < 0 || activeIndex >= synced.length) return 0;
  const line = synced[activeIndex];

  // A NaN here reaches CSS as `width: NaN%`, which browsers drop — the
  // highlight silently STOPS SWEEPING and the singer loses their place, with
  // nothing on screen to explain why. Measured: a cue whose `time` is NaN or
  // missing, or a NaN player position, each produced NaN progress.
  //
  // `started <= 0` does NOT catch it: every comparison against NaN is false,
  // so a NaN sails through the guard below and out through `Math.min`, which
  // propagates rather than clamps.
  //
  // Guarding here rather than at a parser because these cues arrive already
  // decoded from the server, so this pair of functions IS the boundary.
  const started = positionSeconds - line.time;
  if (!Number.isFinite(started) || started <= 0) return 0;

  const text = line.text ?? '';
  if (!text) return 1;

  const span = lineSpanSeconds(synced, activeIndex);
  if (!Number.isFinite(span) || span <= 0) return 0;
  return Math.max(0, Math.min(1, started / span));
}

/**
 * How long the ACTIVE line's words plausibly take to sing, in seconds.
 *
 * Extracted so the per-word highlight in `LyricsStage` and `lineProgress`
 * cannot drift apart: the word flip needs this in WALL-CLOCK seconds (its lead
 * is a perceptual constant in milliseconds), while the sweep needs a 0..1
 * fraction. Two copies of the cap rule would be two chances to disagree.
 */
export function lineSpanSeconds(synced: LyricLine[], activeIndex: number): number {
  if (activeIndex < 0 || activeIndex >= synced.length) return 0.4;
  const line = synced[activeIndex];
  const text = line.text ?? '';
  if (!text) return 0.4;

  // How long the words themselves plausibly take, from the measured rate.
  const sungFor = text.length * SECONDS_PER_CHAR;
  // Never sweep past the next cue: if the line is genuinely short, the next
  // line's arrival is the real end.
  const next = synced[activeIndex + 1];
  const gap = next ? next.time - line.time : sungFor;
  // Same NaN reasoning as `lineProgress`: `gap > 0` is false for NaN, which
  // would quietly fall back to `sungFor` — right answer, wrong reason. Being
  // explicit keeps it right if the expression is ever reordered.
  const untilNext = Number.isFinite(gap) ? gap : sungFor;
  const span = Math.max(0.4, Math.min(sungFor, untilNext > 0 ? untilNext : sungFor));
  // `sungFor` derives from text length, so it is finite unless text is absurd;
  // the floor is the last line of defence for any caller doing arithmetic.
  return Number.isFinite(span) ? span : 0.4;
}

/** Measured median across 149 normal (<=8s) lines in the corpus. A 30-char
 *  line lands at ~5.1s, which matches the observed median line duration. */
const SECONDS_PER_CHAR = 0.159;
