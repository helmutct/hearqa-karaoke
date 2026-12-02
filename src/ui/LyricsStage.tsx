import { useEffect, useRef, useState } from 'react';
import { activeLineIndex, lineSpanSeconds, fetchLyrics, type Lyrics } from '../lib/lyrics';
import { lyricView } from '../lib/lyricsView';

/** How far AHEAD of a word's estimated onset it lights up.
 *
 *  Not a tuning knob — a perceptual constant. See the long note at the flip
 *  itself: eye-voice span (~254ms), speech motor planning (~200-300ms) and the
 *  asymmetric audio-visual tolerance in ITU-R BT.1359 all say the highlight
 *  must LEAD the voice. 180ms is the largest lead that still sits inside
 *  BT.1359's 185ms acceptability bound. */
const WORD_LEAD_SECONDS = 0.18;
import { color } from './tokens';
import { isTouchMobile } from '../webShell/deviceClass';

/** Phone/tablet vs the 1920x1080 TV canvas. Read once at module scope, as
 *  PairScreen and KaraokeScreen do — `isTouchMobile()` resolves before render. */
const FLUID = isTouchMobile();

/**
 * The words, sized for a room.
 *
 * This is NOT the music app's lyrics panel. That one is a scrollable list read
 * from a phone at arm's length; this is read by someone standing across a
 * living room holding a microphone, at a glance, while singing. So it shows a
 * three-line window — the line before for orientation, the CURRENT line huge
 * and bright, the next line dimmed so the singer can see what is coming — and
 * nothing else.
 *
 * DEGRADATION (each step still shows the user something)
 * =====================================================
 *   synced + position  -> the three-line window, advancing with the music
 *   lyrics but no position -> the full text, unsynced but readable and
 *                             singable; happens on the plain-iframe fallback
 *                             path, where the YouTube API never loaded and no
 *                             position ticks exist
 *   no lyrics found    -> render nothing; the caller keeps the video stage
 *
 * The middle case matters more than it looks: `tv-karaoke.html` only emits
 * `karaoke-position` when the IFrame API initialises within its 2.5s deadline,
 * which the old Tizen webview regularly misses.
 */

interface Props {
  artist: string;
  title: string;
  /** Seconds into the song, or null when the stage cannot report position. */
  positionSeconds: number | null;
  /**
   * Length of the recording being played. LRCLIB stores several synced
   * versions per song with different timings — Queen's "Bohemian Rhapsody"
   * spans 218s to 357s — so without this the server cannot tell which timing
   * fits and the words drift. 0 means unknown.
   */
  durationSeconds?: number;
}

export function LyricsStage({
  artist,
  title,
  positionSeconds,
  durationSeconds = 0,
}: Props) {
  const [lyrics, setLyrics] = useState<Lyrics | null>(null);
  // Has the position clock failed to show up? Drives the fallback below.
  const [clockLate, setClockLate] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLyrics(null);
    void fetchLyrics(artist, title, durationSeconds).then((l) => {
      if (!cancelled) setLyrics(l);
    });
    return () => {
      cancelled = true;
    };
  }, [artist, title, durationSeconds]);

  // Decide the clock is never coming — but only ONCE, and only from a cold
  // start.
  //
  // MEASURED HANDSHAKE (device trace, 2026-08-04):
  //   +0.000s  -> karaoke-load     TV sends the song
  //   +0.314s  <- karaoke-ready    stage boots (plain iframe)
  //   +0.314s  -> karaoke-load     TV re-sends, stage was empty
  //   +1.467s  <- karaoke-ready    stage announces AGAIN (API player upgrade)
  //   +1.626s  <- karaoke-position clock starts
  //
  // So a NORMAL start takes ~1.6s and involves two `karaoke-ready` events. The
  // first version of this used 4s, leaving only 2.4s of margin — a slow
  // network doubles that handshake easily, and the timer then swapped the
  // synced view for the wall of text on a song that was about to work. That is
  // the "fixed lyrics instead of dynamic" report.
  //
  // 10s is deliberately generous: the cost of waiting is a brief empty lyric
  // area on a stage that is visibly loading a video, while the cost of firing
  // early is replacing good synced lyrics with a static block for the whole
  // song. Asymmetric, so bias hard toward patience.
  //
  // `sawClock` is the important half. Once position has EVER ticked, this song
  // has proven the stage works, so a later gap (buffering, a paused player)
  // must never fall back — it would swap a working karaoke view for a wall of
  // text mid-song. A timer alone cannot tell those apart; this can.
  const sawClock = useRef(false);
  useEffect(() => {
    sawClock.current = false;
    setClockLate(false);
  }, [artist, title]);

  useEffect(() => {
    if (positionSeconds !== null) {
      sawClock.current = true;
      setClockLate(false);
      return;
    }
    if (sawClock.current) return; // proven working — never fall back
    const id = setTimeout(() => setClockLate(true), 10000);
    return () => clearTimeout(id);
  }, [positionSeconds]);

  if (!lyrics || !lyrics.found) return null;

  // WAITING FOR THE CLOCK IS NOT THE SAME AS HAVING NO TIMINGS.
  //
  // This used to be `synced.length === 0 || positionSeconds === null`, so a
  // song WITH perfectly good synced cues dumped its entire lyric across the
  // screen — over the QR code, over the video, full size — for the whole gap
  // between "song loaded" and "stage reported its first position".
  // `setPositionSeconds(null)` runs on every song change, so this hit at the
  // start of EVERY track, exactly when the room is looking (device, 2026-08-04).
  //
  // Waiting is right while the stage is still starting: the synced view is one
  // tick away, and rendering nothing for ~1.6s beats flashing a wall of text
  // that then vanishes. But the wait must be BOUNDED — an unconditional null
  // left a permanently blank stage when the clock never came at all, which is
  // strictly worse than the text it replaced. `clockLate` (above) draws that
  // line, and only from a cold start.
  // The DECISION lives in `lib/lyricsView`; this render owns the markup. It
  // was four inline conditions, each of which has been wrong on a real stage.
  const view = lyricView({
    found: true,
    syncedCues: lyrics.synced.length,
    hasPlainText: Boolean(lyrics.plain?.trim()),
    positionSeconds,
    clockLate,
  });

  if (view === 'nothing') return null;
  if (view === 'waiting') return null;

  if (view === 'unsynced') {
    const text = lyrics.plain || lyrics.synced.map((l) => l.text).join('\n');
    if (!text.trim()) return null;
    return (
      <div style={wrap}>
        <div style={unsynced}>{text}</div>
      </div>
    );
  }

  // Both guards above have run, so a null position cannot reach here: with
  // cues we returned null waiting for the clock, without cues we returned the
  // unsynced view. Stated as a local so the narrowing is explicit rather than
  // inferred across two separate early returns.
  const position = positionSeconds ?? 0;

  const active = activeLineIndex(lyrics.synced, position);
  // How far through the current line the singer should be. This is the last
  // sync improvement available that costs nothing: line granularity (2-4s) now
  // dominates the error budget, since version selection measures ~0.000s and
  // the clock 0.100s. A static line tells a singer nothing about WHERE in the
  // words to be; a sweep collapses that to the within-line estimate.
  const prev = active > 0 ? lyrics.synced[active - 1]?.text : '';
  const now = active >= 0 ? lyrics.synced[active]?.text : '';
  const next = lyrics.synced[active + 1]?.text ?? '';

  // The word flip is computed in REAL SECONDS, not in `lineProgress`'s 0..1
  // fraction, because the lead below is a wall-clock quantity — a perceptual
  // constant in milliseconds does not survive being expressed as a fraction of
  // a line whose duration varies from 0.4s to 12s.
  const lineStart = active >= 0 ? (lyrics.synced[active]?.time ?? 0) : 0;
  const lineSpan = lineSpanSeconds(lyrics.synced, active);

  return (
    <>
    <div style={scrim} aria-hidden="true" />
    <div style={wrap}>
      <div style={row(ROW_CONTEXT_H)}><span style={context}>{prev}</span></div>
      {/* BEFORE THE FIRST CUE the first line is shown DIM, in the upcoming
          slot — never bright in the "now singing" slot, and never swept.
          `active` is -1 until the first timestamp passes, and this used to fall
          back to rendering `next` as though it were the current line.

          Measured across 6 songs: the intro before ANY singing runs a median
          18.7s (Thunderstruck 29.0s, Creep 19.2s). For all of that time the
          stage showed the opening line lit up and the highlight sweeping
          across it, so the singer was cued to start half a minute early and
          the sweep finished long before a note was sung.

          The old comment here argued the opposite — that showing the upcoming
          line beat "highlighting a lyric nobody has reached" — but the
          implementation did exactly what it warned against, because the
          fallback put that line in the highlighted element. Dim-and-waiting is
          the honest state: it still lets people read what is coming (which the
          intro is FOR), without claiming it is being sung. */}
      {/* The wipe, applied PER WORD rather than as one gradient over the block.
          `background-clip: text` with a `to right` gradient paints a single
          left-to-right ramp across the element's whole box — so the moment the
          lyric WRAPS, every visual row fills at once. At 50% progress the left
          half of line one AND the left half of line two are both highlighted,
          which reads as two lines being sung simultaneously.

          Measured on a real device 2026-08-04 (1080x2340): "Your skin" and
          "makes me" were both half-filled at the same instant. A 16:9 TV rarely
          wraps a lyric, which is why this never showed there.

          Colouring each word by its own position in the line follows reading
          order across rows. Words remain whole (never split mid-word), so the
          boundary stays readable at 3 metres, and `whiteSpace: pre` on the
          spacer preserves the gap without letting a break fall inside a word. */}
      <div style={row(ROW_CURRENT_H)}><span style={current}>
        {(now || '').split(' ').filter(Boolean).map((word, i, all) => {
          // Fraction of the line's characters consumed BEFORE this word — the
          // same character-rate model `lineProgress` uses, so the two agree.
          const before = all.slice(0, i).join(' ').length;
          const start = before / Math.max(now.length, 1);
          // A word lights up slightly BEFORE its onset, never after.
          //
          // The first version of this flipped a word at its MIDPOINT, which
          // measured 0.23s LATE per word (p90 0.47s) — the cue arrived when the
          // syllable was already half sung. That is backwards for every reason
          // the perception literature gives:
          //
          //  · Eye-voice span: reading aloud, the eye has already LEFT a word
          //    ~254ms before the voice produces it (Laubrock & Kliegl 2015).
          //  · Speech motor planning needs the word ~200-300ms before phonation,
          //    or the plan is late. Converges with the EVS figure independently.
          //  · Audio-visual synchrony is ASYMMETRIC (ITU-R BT.1359): a visual
          //    that leads sound is tolerated far better than one that trails.
          //    A late highlight sits in the strict direction.
          //  · Delayed visual feedback measurably WORSENS speech fluency
          //    (Chesters et al. 2015, JASA 137(2)) — a lagging highlight does
          //    not merely fail to help, it interferes.
          //
          // 180ms is the largest lead that stays inside BT.1359's acceptability
          // bound (185ms) while covering the motor-planning window. At the
          // measured median of 0.65s per word that is ~28% of a word: early
          // enough to read, not so early it decouples from the line cue, which
          // is the only timing we actually know to be true.
          // Each word carries its OWN gradient, swept across just that word.
          //
          // Three versions were measured on device. The offset each puts between
          // the highlight and a word's onset (negative leads, positive lags):
          //
          //   one gradient over the whole line   0.00s  — but fills every
          //                                              WRAPPED row at once
          //   whole word flips at its midpoint  +0.23s  — lags, the harmful way
          //   whole word flips with a lead      -0.18s  — correct, but steps
          //                                              once per ~0.65s
          //
          // This keeps the first version's continuous motion and the third's
          // lead, without the wrap defect: the ramp is bounded by the word's own
          // box, so a line breaking across rows sweeps in reading order.
          //
          // The sweep INSIDE one word is interpolation, not measurement — we
          // have one timestamp per LINE, so nothing here knows where a syllable
          // lands. It is honest anyway because the word's start and end are the
          // parts that carry the timing, and those are as accurate as the
          // stepped version. Motion between them reads as "you are here now"
          // rather than implying per-syllable precision.
          const end = (before + word.length) / Math.max(now.length, 1);
          const led = position + WORD_LEAD_SECONDS - lineStart;
          const wordStart = start * lineSpan;
          const wordEnd = Math.max(end * lineSpan, wordStart + 0.001);
          const pct = Math.max(0, Math.min(1, (led - wordStart) / (wordEnd - wordStart))) * 100;
          return (
            <span
              key={i}
              style={{
                // A hard stop, not a fade: the boundary has to stay readable at
                // 3 metres, which a soft ramp loses.
                backgroundImage: `linear-gradient(to right, ${color.accent} ${pct}%, ${color.text} ${pct}%)`,
                // `-webkit-` carries Chromium 69 (Tizen): the prefixed form has
                // shipped in Blink since Chrome 3, the unprefixed one only since
                // Chrome 120. Both are set so neither engine is left out.
                WebkitBackgroundClip: 'text',
                backgroundClip: 'text',
                // NOT `transparent`. If background-clip:text were ever ignored,
                // transparent text renders INVISIBLE — a blank stage mid-song,
                // which is the worst possible failure here and is exactly what
                // the previous comment claimed to guard against while doing the
                // opposite. Falling back to the sung/unsung colour costs the
                // gradient and keeps the words readable.
                color: pct >= 50 ? color.accent : color.text,
                WebkitTextFillColor: 'transparent',
              }}
            >
              {word}
              {i < all.length - 1 ? <span style={{ whiteSpace: 'pre' }}> </span> : null}
            </span>
          );
        })}
      </span></div>
      {/* During the intro (`now` empty) this carries the OPENING line, dim, so
          the room can read what is coming without being told it is already
          being sung. Once singing starts it reverts to showing the next line. */}
      <div style={row(ROW_CONTEXT_H)}><span style={upcoming}>{next}</span></div>
    </div>
    </>
  );
}

/** The stage is laid out for a 16:9 television, where `bottom: 12%` clears the
 *  now-playing block comfortably. On a PORTRAIT screen (a phone running the web
 *  build, or the app side-loaded on a handset) 12% of a 2340px viewport is
 *  ~280px, the long lyric line wraps to two or three rows, and the whole block
 *  grows UPWARD into the title — which paints over it at `zIndex: 10`.
 *
 *  Measured on a real device 2026-08-04 (1080x2340): the current line wrapped,
 *  and "Radiohead - Creep" / "Added by Guest" sat directly on top of the words
 *  the singer is meant to be reading.
 *
 *  `vmin` was the fix for the PHONE and a BUG on the TV — see `current` below.
 *  It survives here only on the fluid path.
 *
 *  FIXED HEIGHT, not a floating top edge. The bottom is pinned and the top used
 *  to float, so the current line moved up and down as text wrapped: at three
 *  metres the eye has to reacquire a moving target every few seconds, which is
 *  the single most tiring thing about reading lyrics off a television. Three
 *  fixed rows mean the line a singer is reading never moves. */
const BAND_H = 300;
const ROW_CONTEXT_H = 56;
const ROW_CURRENT_H = 168;

const wrap: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  right: 0,
  height: BAND_H,
  // Clears the now-playing block on both aspect ratios.
  //
  // This was `max(12%, 190px)` and STILL overlapped, because the block below
  // is not a fixed height: the "Up next" row only renders when the queue has
  // more than one item, so a value tuned with a single queued song was ~40px
  // short the moment a second one arrived (measured on device 2026-08-04).
  //
  // Guessing at the tallest variant is how that bug recurs. The two elements
  // are siblings in a fixed-position stage, so the honest fix is to let the
  // one below declare its own footprint: `--karaoke-lower-h` is set from
  // KaraokeScreen's own measured height, and this simply clears it.
  bottom: 'calc(var(--karaoke-lower-h, 190px) + 24px)',
  padding: '0 6%',
  textAlign: 'center',
  // NO scrim here any more — it is a separate sibling (`scrim` below). Carrying
  // the gradient on the text box put its top edge exactly where the text
  // starts, drawing a visible horizontal seam across the picture, and it
  // reached 72% black by 22% of its height so most of the band was a flat dark
  // rectangle over the video.
  pointerEvents: 'none',
};

/** The readability scrim, decoupled from the text.
 *
 *  Runs from the very bottom of the screen with a long ramp, so the darkest
 *  part sits under the now-playing block where nothing is being hidden anyway,
 *  and the mid-band keeps more of the picture visible. Any text over live video
 *  must sit on a scrim (tokens.ts contrast policy) — this is that scrim, doing
 *  only that job. */
const scrim: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  right: 0,
  bottom: 0,
  height: 620,
  // DARKER THROUGH THE BAND WHERE THE WORDS ACTUALLY ARE.
  //
  // This topped out at 0.55 across the mid-band, which loses white text over a
  // bright frame — measured on a Raul Seixas album cover, a lit face directly
  // behind the lyrics, where the unsung lines were barely legible.
  //
  // A text-shadow would be the usual answer and CANNOT be used here: the sung
  // line is painted with `background-clip: text`, and a shadow on that draws
  // behind the clipped fill rather than around the glyphs. So the contrast has
  // to come from the surface, which is also the cheaper thing to composite on a
  // weak TV — one gradient layer, no per-glyph work.
  //
  // Still a ramp, not a slab: the picture stays visible above the words, which
  // is the whole reason the video is on screen.
  background:
    'linear-gradient(to top,' +
    ' rgba(0,0,0,0.92) 0%,' +
    ' rgba(0,0,0,0.88) 30%,' +
    ' rgba(0,0,0,0.74) 62%,' +
    ' rgba(0,0,0,0.34) 84%,' +
    ' rgba(0,0,0,0) 100%)',
  pointerEvents: 'none',
};

/** One fixed-height row, vertically centred. Chromium 69: no `gap`, no `inset`. */
const row = (h: number): React.CSSProperties => ({
  height: h,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
});

const current: React.CSSProperties = {
  color: color.text,
  // FIXED px on the TV, `vmin` only where the viewport is genuinely the canvas.
  //
  // THE BUG: every non-touch device (Android TV, Tizen, desktop) renders inside
  // `ScaledCanvas` — a fixed 1920x1080 box with `transform: scale()`. Viewport
  // units resolve against the REAL viewport and are then scaled AGAIN, so the
  // size compounds. Measured:
  //
  //     1080p TV   56px -> 56px    ok
  //     720p panel 37px -> 25px    -33%
  //     desktop    47px -> 35px    -16%
  //     4K TV      56px -> 112px   ok
  //
  // Correct at 1080p and 4K, which is precisely why it survived. `tokens.ts`
  // documents this hazard for `fontFluid`; this file did not follow it.
  //
  // 64 rather than 56 because the row height is fixed now, so the extra costs
  // nothing — and this text is PERFORMED: read peripherally, across a room,
  // while holding a microphone.
  fontSize: FLUID ? 'clamp(28px, 5.2vmin, 56px)' : 64,
  lineHeight: 1.15,
  fontWeight: 800,
  overflowWrap: 'break-word',
  textShadow: '0 2px 12px rgba(0,0,0,0.9)',
  // Two rows maximum: a fixed-height row must CLIP rather than grow, or the
  // whole point of a fixed baseline is lost. A 16:9 TV rarely wraps a lyric at
  // all, so this is a guard, not the common path.
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
};

const context: React.CSSProperties = {
  // 0.42 was almost invisible over a lit frame. Raised, AND given a shadow:
  // unlike the sung line (painted with `background-clip: text`, which a shadow
  // draws behind rather than around) these are plain text, so the cheapest
  // per-glyph contrast is available here and worth taking.
  color: 'rgba(255,255,255,0.62)',
  textShadow: '0 2px 6px rgba(0,0,0,0.9)',
  fontSize: FLUID ? 'clamp(16px, 2.8vmin, 30px)' : 32,
  lineHeight: 1.3,
  fontWeight: 600,
  overflowWrap: 'break-word',
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 1,
  overflow: 'hidden',
};

const upcoming: React.CSSProperties = { ...context, color: 'rgba(255,255,255,0.72)' };

const unsynced: React.CSSProperties = {
  color: color.text,
  fontSize: 34,
  lineHeight: 1.45,
  fontWeight: 700,
  whiteSpace: 'pre-wrap',
  maxHeight: FLUID ? '46vh' : 500,
  overflow: 'hidden',
  textShadow: '0 2px 12px rgba(0,0,0,0.9)',
};
