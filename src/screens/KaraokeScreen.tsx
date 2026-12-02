/**
 * KaraokeScreen — the party stage.
 *
 * The TV plays; the phones in the room queue. Most guests have no account, so
 * they join by scanning the QR that stays on screen the whole time (a party is
 * a stream of arrivals — someone walking in twenty minutes late must be able to
 * join without asking anyone).
 *
 * PLAYBACK: the Tizen webview cannot embed YouTube from its `file://` origin,
 * so — exactly like TrailerOverlay — this frames `hearqa.com/tv-karaoke.html`,
 * which loads at a real https origin and embeds the player from there. That
 * page is served without X-Frame-Options via a dedicated CloudFront behavior.
 *
 * Unlike a trailer, a party has to ADVANCE on its own. tv-karaoke.html reports
 * `karaoke-ended` (from a real player event when the IFrame API initialises, or
 * from a duration timer when it doesn't — old panels), and this screen turns
 * that into `tv_ended` for the Durable Object, which promotes the next song.
 *
 * Chromium 69: explicit top/left/right/bottom (no `inset`), no flexbox `gap`.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { clearTokens, startPresencePings } from '../lib/auth';
import { getLocale, useT } from '../lib/i18n';
import { autoOffset, correctedPosition } from '../lib/autoAlign';
import { readyAction } from '../lib/stageHandshake';
import { fetchLyrics } from '../lib/lyrics';
import type { QueueItem } from '../lib/party';
import { resumeOrStartParty, usePartyRoom, type PartyStart, reportDeadKaraokeVideo, fetchSyncOffset, reportSyncOffset } from '../lib/party';
import { KEY, useRemoteKey } from '../lib/remote';
import { diffRoom, snapshotOf, JUKEBOX_GUEST_ID, type RoomEvent } from '../lib/roomEvents';
import { LyricsStage } from '../ui/LyricsStage';
import { QrCode } from '../ui/QrCode';
import { color, font, fontFluid, radius, space } from '../ui/tokens';
import { isTouchMobile } from '../webShell/deviceClass';

// Phone/tablet vs the 10-foot TV canvas. Read once at module scope, exactly as
// PairScreen does — `isTouchMobile()` is resolved before render (see
// `lib/androidTv.ts`), and a native Android TV build is NOT touch-mobile.
const FLUID = isTouchMobile();

const KARAOKE_HOST = 'https://hearqa.com/tv-karaoke.html';

/** The one origin the stage speaks from. Derived from the URL above so the two
 *  can never drift apart. Empty (and therefore not enforced) only if that URL
 *  is ever made relative, which would mean same-origin anyway. */
const KARAOKE_ORIGIN = (() => {
  try {
    return new URL(KARAOKE_HOST).origin;
  } catch {
    return '';
  }
})();

/** How long a nudge must sit still before it counts as the singer's verdict.
 *  Longer than a held key's repeat interval, shorter than a person deciding
 *  they are finished. Only the settled value is shared platform-wide. */
const SYNC_REPORT_SETTLE_MS = 900;

/** Timestamped ring buffer of the TV<->stage handshake, readable from DevTools
 *  as `window.__karaokeTrace`.
 *
 *  Kept deliberately dumb: an array on `window`, no logging library, no
 *  network. The stage is cross-origin so its own console is unreachable from
 *  here, and on Android the WebView console does not reach logcat — this is
 *  the only place both directions of the conversation can be seen together.
 *
 *  Bounded at 80 entries so a long party cannot grow it without limit. */
function karaokeTrace(dir: '->' | '<-' | '!!', msg: unknown): void {
  try {
    const w = window as unknown as { __karaokeTrace?: string[] };
    if (!w.__karaokeTrace) w.__karaokeTrace = [];
    const m = msg as { type?: string } | null;
    const label = m && typeof m === 'object' && m.type ? m.type : JSON.stringify(msg)?.slice(0, 60);
    w.__karaokeTrace.push(`${new Date().toISOString().slice(11, 23)} ${dir} ${label}`);
    if (w.__karaokeTrace.length > 80) w.__karaokeTrace.shift();
  } catch {
    /* never let a diagnostic break the stage */
  }
}

export function KaraokeScreen() {
  const t = useT();
  const [party, setParty] = useState<PartyStart | null>(null);
  // Sign-out is destructive and a remote is easy to sit on, so it asks first.
  const [signOutAsking, setSignOutAsking] = useState(false);
  // Read inside the memoised key handler, which is not rebound on this state.
  const signOutAskingRef = useRef(false);
  signOutAskingRef.current = signOutAsking;
  const [error, setError] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // Measured height of the now-playing block, published to CSS so the lyrics
  // above can clear it exactly. See `--karaoke-lower-h` in LyricsStage.
  const lowerRef = useRef<HTMLDivElement>(null);
  // The song the stage was last told to load, so a repeated party_state
  // broadcast doesn't restart the song someone is mid-way through singing.
  const loadedRef = useRef<string | null>(null);
  // Whether this song has been reported as actually PLAYING. Reset per song, so
  // one stalled track cannot leave the room believing the next one started.
  const announcedPlayingRef = useRef(false);
  // Traced once per song: has the position clock EVER ticked? Distinguishes
  // "stage never started" from "stage started then stopped".
  const sawPositionRef = useRef(false);
  // What the stage SHOULD be playing, kept so a stage that reboots can be told
  // again. `loadedRef` records that a load was sent; this records what it was.
  const pendingLoadRef = useRef<QueueItem | null>(null);
  // The videoId of what is playing. Distinct from `loadedRef` (a queue-item
  // id): the sync offset is a property of the RECORDING, so it must key on
  // something stable across parties.
  const loadedVideoRef = useRef<string | null>(null);
  // Title + artist of what the stage is playing, for a dead-video report. A
  // REF because the postMessage listener below is bound once and would
  // otherwise close over a stale render's `upNext`.
  const loadedTrackRef = useRef<{ videoId: string; title: string; artist: string } | null>(null);
  // Pending debounced share of the sync offset. Held so a rapid ramp collapses
  // to one report, and so leaving mid-ramp can flush rather than lose it.
  const reportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // What that pending timer would report, so unmount can flush the real value.
  const pendingReportRef = useRef<{ videoId: string; offset: number } | null>(null);

  // Skip the song on screen and let the DO promote the next one. Called from
  // the TV remote AND from a relayed `skip` sent by a phone.
  //
  // A party with no skip is a party held hostage by one bad ten-minute
  // upload — and until now nobody could skip at all: the button existed on
  // the phone, the DO relayed the message, and tv-karaoke.html handled an
  // inbound `karaoke-skip`, but this screen never sent one.
  //
  // Routed through a ref because the socket hook must not be re-created every
  // time this callback's identity changes — that would drop the connection
  // mid-party.
  const skipRef = useRef<() => void>(() => {});
  // Relaying to the stage rather than acting here: the stage owns the player,
  // and it is the thing that has to stop the lyric clock with the music.
  const postRef = useRef<(msg: Record<string, unknown>) => void>(() => {});
  const nudgeRef = useRef<(delta: number) => void>(() => {});
  const onControl = useCallback((type: string, payload?: Record<string, unknown>) => {
    if (type === 'skip') skipRef.current();
    // A phone fixing the sync. The person who notices the words are early is
    // whoever is singing, and they are holding a phone — not the TV remote,
    // which at a party is on a table across the room.
    else if (type === 'nudge_sync') {
      const d = Number(payload?.delta);
      if (Number.isFinite(d) && Math.abs(d) <= 1) nudgeRef.current(d);
    }
    // The DO has relayed pause/resume since it was written and NOTHING acted
    // on them — the message arrived here and fell through, so a host control
    // existed end to end and did nothing.
    else if (type === 'pause') postRef.current({ type: 'karaoke-pause' });
    else if (type === 'resume') postRef.current({ type: 'karaoke-resume' });
  }, []);

  const { state, send } = usePartyRoom(
    party?.party_id ?? null,
    party?.host_token ?? null,
    onControl,
  );

  useEffect(() => {
    let cancelled = false;
    // RESUME, don't restart: minting a new room on every mount orphaned the
    // running party — the TV showed a fresh code while every phone stayed
    // connected to the old one, queueing into a room nobody was watching.
    resumeOrStartParty()
      .then((p) => {
        if (!cancelled) setParty(p);
      })
      .catch(() => {
        // Nothing local to clear: the server owns which room this TV has, so a
        // retry asks again rather than trying to repair a stale copy.
        if (!cancelled) setError(t('karaoke.startFailed'));
      });
    // Tell the backend this TV is awake, so the owner's device list can show
    // which television is actually on. Nothing wrote `onlineUntil` before, so
    // every TV read as off — including the one playing in front of them.
    const stopPresence = startPresencePings();
    return () => {
      cancelled = true;
      stopPresence();
    };
  }, [t]);

  // Null until the stage reports a position. Since the stage now runs a
  // wall-clock estimate on the fallback path, this is null only briefly at the
  // very start of a song rather than for its entire duration.
  const [positionSeconds, setPositionSeconds] = useState<number | null>(null);

  // MANUAL SYNC NUDGE, in seconds, in the PLATFORM'S sign convention.
  //
  // ⚠️ O SINAL É O DO SERVIDOR, e já esteve invertido aqui. `sync_store.py`
  // define: *"if a particular upload's audio starts 4.5s LATER than its lyric
  // set says"* → **offset positivo atrasa as palavras**. Este ecrã aplicava
  // `position + syncOffset`, o oposto, enquanto gravava na MESMA linha
  // (`HOME#SYNCOFF`) que `hearqa-music` e `hearqa-website` leem com
  // `position - offset`.
  //
  // A consequência era silenciosa e cumulativa: uma sala que consertava letra
  // atrasada gravava um valor que fazia o app de música mostrar a letra ainda
  // MAIS atrasada — movia na direção errada e DOBRAVA a deriva, que é
  // exactamente o que o cabeçalho de `syncOffset.test.ts` chama de pior
  // resultado possível. Ficou latente só porque ninguém tinha cantado ainda:
  // a tabela estava vazia.
  //
  // Consertado aqui, num lado só, porque o servidor documenta o sinal e os
  // outros dois apps já concordam com ele — mexer em `correctedPosition`
  // quebraria três apps para consertar um.
  //
  // WHY THIS EXISTS AND CANNOT BE AUTOMATED AWAY: one song has several synced
  // lyric versions whose timings genuinely differ. Measured on LRCLIB,
  // AC/DC's "Thunderstruck" has two sets whose first cues are 29 SECONDS apart
  // but whose last cues land within 2s of each other — so neither the duration
  // label nor the cue span can tell them apart. No amount of metadata fixes
  // that case; only hearing the song does. Every commercial karaoke system has
  // had this control for the same reason.
  //
  // Persisted per videoId, so a room fixes a song once and it stays fixed.
  const [syncOffset, setSyncOffset] = useState(0);

  // localStorage, not the party room: the offset is a property of the
  // RECORDING, so it should survive this party and help the next one. Wrapped
  // because Tizen's storage can throw in private/quota states, and a failed
  // read must never take the stage down.
  const offsetKey = (videoId: string) => `hearqa.karaoke.sync.${videoId}`;
  const readOffset = useCallback((videoId: string): number => {
    try {
      const raw = window.localStorage.getItem(offsetKey(videoId));
      const n = raw === null ? 0 : Number(raw);
      return Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  }, []);
  const writeOffset = useCallback((videoId: string, seconds: number) => {
    try {
      if (seconds === 0) window.localStorage.removeItem(offsetKey(videoId));
      else window.localStorage.setItem(offsetKey(videoId), String(seconds));
    } catch {
      /* storage unavailable — the offset still applies for this song */
    }
  }, []);

  const post = useCallback((msg: unknown) => {
    // Diagnostic ring buffer for the load handshake.
    //
    // The stage is a CROSS-ORIGIN iframe: its console is not in this page's
    // console, and on Android its logs do not reach logcat either. When it
    // goes silent — no position, no ended, no reply to a ping — there is no
    // way to tell "the load was never sent" from "the load was sent and the
    // stage did not act on it" without recording both sides here.
    //
    // Both failures look identical on screen (fixed lyrics, song repeating
    // forever, seen live 2026-08-04) and have opposite fixes, so guessing
    // between them is how a wrong fix gets shipped.
    karaokeTrace('->', msg);
    const win = frameRef.current?.contentWindow;
    if (!win) {
      // The single most likely cause of a silent stage: `post` called while
      // the iframe is unmounted (it renders only when `!waiting`), so the
      // message goes nowhere and nothing retries.
      karaokeTrace('!!', { dropped: 'no contentWindow' });
      return;
    }
    try {
      win.postMessage(JSON.stringify(msg), '*');
    } catch (err) {
      karaokeTrace('!!', { threw: String(err) });
    }
  }, []);

  // Tell the stage to stop, and the DO to promote the next song. Assigned into
  // the ref above so a relayed `skip` reaches it without the socket hook
  // depending on this callback's identity.
  const skipCurrent = useCallback(() => {
    const current = loadedRef.current;
    loadedRef.current = null;
    post({ type: 'karaoke-skip' });
    if (current) send({ type: 'tv_ended', itemId: current });
  }, [post, send]);
  skipRef.current = skipCurrent;
  postRef.current = post;

  // Right / Blue on the remote skips. Both are "next" gestures on a TV, and
  // the host is simply whoever is holding it — no extra role to grant, which
  // matches the fact that the TV IS the stage.
  // UP / DOWN nudge the lyrics earlier / later by a quarter second. A quarter
  // second is roughly the smallest drift a singer notices, so one press is
  // always a perceptible correction and never an overshoot.
  // Consecutive presses in the same direction accelerate.
  //
  // A step was a flat 0.25s, which is right for trimming a fraction of a second
  // and useless for the failure that actually happens: an upload that pads
  // several seconds of silence before the music, against cues anchored to a
  // master that does not. Elvis "Can't Help Falling in Love" ran ~5s late —
  // TWENTY presses to correct. Nobody does that, so the offset never gets
  // reported, and the shared learning that would spare the next party never
  // gets its first data point.
  //
  // Ramping means the first press is still 0.25s (precise when you are close)
  // and a held direction reaches seconds quickly. Reversing resets, because
  // changing your mind means you have overshot and want fine control again.
  const rampRef = useRef<{ dir: number; count: number }>({ dir: 0, count: 0 });

  /**
   * Seed the offset from a PROVABLE mismatch. Never a guess.
   *
   * Applies only when the cue set runs past the end of the audio, which is
   * impossible for a correct pairing. Deliberately does NOT report the value
   * upward: it is derived from data every client can see, so sharing it would
   * pollute the learned average with something that is not a human judgement.
   */
  const autoAlign = useCallback(
    (videoId: string, artist: string, title: string, videoDuration: number) => {
      if (!videoId || videoDuration <= 0) return;
      void fetchLyrics(artist, title, videoDuration).then((l) => {
        const cues = l.synced;
        if (!cues.length || loadedVideoRef.current !== videoId) return;
        // The RULE lives in `lib/autoAlign`; this callback owns only the
        // effects around it (fetch, stale-video guard, state write). It used
        // to inline the arithmetic, which meant its test could only assert
        // against a copy-pasted reimplementation.
        const offset = autoOffset(cues[cues.length - 1].time, videoDuration);
        if (offset === 0) return;
        setSyncOffset((prev) => (prev === 0 ? offset : prev));
      });
    },
    [],
  );

  // FLUSH, never drop. A debounce that discards its pending value on unmount
  // would lose precisely the settled judgement this exists to capture — the
  // singer nudges, the song ends, the stage unmounts, and the platform learns
  // nothing. Sends immediately instead.
  useEffect(
    () => () => {
      if (!reportTimerRef.current) return;
      clearTimeout(reportTimerRef.current);
      const pending = pendingReportRef.current;
      if (pending) void reportSyncOffset(pending.videoId, pending.offset);
    },
    [],
  );

  const nudge = useCallback(
    (delta: number) => {
      const videoId = loadedVideoRef.current;
      const dir = Math.sign(delta);
      const ramp = rampRef.current;
      ramp.count = dir === ramp.dir ? ramp.count + 1 : 0;
      ramp.dir = dir;
      // 0.25 → 0.25 → 0.5 → 1 → 2 → 2 … capped so a stuck key cannot fling the
      // lyrics minutes away.
      const step = Math.min(2, 0.25 * Math.pow(2, Math.max(0, ramp.count - 1)));
      delta = dir * step;
      setSyncOffset((prev) => {
        const next = Math.round((prev + delta) * 100) / 100;
        if (videoId) {
          // LOCAL is immediate — this phone/TV should feel the correction now.
          writeOffset(videoId, next);

          // SHARED is debounced to the SETTLED value only.
          //
          // The offset is a property of the RECORDING, so a fix here spares
          // every later party from rediscovering the same drift. But this used
          // to report on EVERY keystroke, including the ramp's intermediate
          // steps. Holding the key to settle on -9.75s reported:
          //
          //   -0.25, -0.75, -1.75, -3.75, -5.75, -7.75, -9.75
          //
          // Seven writes, six of them transit noise — and the bias is
          // systematic, not random: every intermediate value is closer to zero
          // than the answer, so the shared average is dragged toward "no
          // correction", and the WORSE a song's drift the more it is dragged.
          // The learned value got worse the more people fixed it.
          //
          // Only a value the singer stopped on is a judgement. 900ms is longer
          // than the gap between held-key repeats and shorter than a person
          // deciding they are done.
          if (reportTimerRef.current) clearTimeout(reportTimerRef.current);
          pendingReportRef.current = { videoId, offset: next };
          reportTimerRef.current = setTimeout(() => {
            reportTimerRef.current = null;
            pendingReportRef.current = null;
            void reportSyncOffset(videoId, next);
          }, SYNC_REPORT_SETTLE_MS);
        }
        return next;
      });
    },
    [writeOffset],
  );
  nudgeRef.current = nudge;

  useRemoteKey(
    useCallback(
      (code: number) => {
        // RIGHT only — NOT BLUE. `App.tsx` binds BLUE to "go to Settings" for
        // the whole app, and both handlers listen on `window` without
        // stopPropagation, so binding it here meant one press skipped the song
        // AND left the party mid-song. RIGHT is what the on-screen hint has
        // always advertised, so nothing documented is lost.
        // While the sign-out prompt is up it owns every key: OK confirms,
        // anything else cancels. A remote press must never fall through to
        // skipping a song from behind a dialog.
        if (signOutAskingRef.current) {
          if (code === KEY.ENTER) {
            clearTokens();
            window.location.reload();
          } else {
            setSignOutAsking(false);
          }
          return;
        }
        if (code === KEY.RIGHT) skipRef.current();
        // OK/ENTER STARTS A STALLED SONG.
        //
        // A browser refuses unmuted autoplay, so the stage shows a tap-to-start
        // gate. That gate is reachable from a PHONE (the guest remote sends
        // `resume`, and the room lets any guest do it precisely because a TV has
        // no mouse) — but the remote in the room could not reach it at all:
        // this handler bound RIGHT, UP and DOWN and nothing else.
        //
        // So a room whose phones were in pockets had a loaded song, a visible
        // "tap to start" they could not tap, and no way forward. OK is the one
        // key every remote has and the one a person presses at a prompt.
        //
        // Sends the same message the phone does, rather than reaching into the
        // stage directly, so both routes converge on one code path.
        else if (code === KEY.ENTER) postRef.current({ type: 'karaoke-resume' });
        // CIMA adianta as palavras, que é o que "a letra está atrasada" pede —
        // a queixa comum. Na convenção da plataforma (`position - offset`) é o
        // offset NEGATIVO que adianta, derivado mecanicamente em `autoAlign`.
        //
        // ⚠️ O VALOR NÃO MUDOU, O SENTIDO MUDOU. Com o `position + offset` que
        // havia antes, este mesmo −0,25 atrasava as palavras — a tecla CIMA
        // piorava a queixa que ela existia para consertar, e o comentário aqui
        // afirmava o contrário do que o código fazia.
        else if (code === KEY.UP) nudge(-0.25);
        else if (code === KEY.DOWN) nudge(0.25);
        // RED = unlink this television.
        //
        // The ONLY way to sign a TV out from the room it is standing in. Until
        // now the sole escape was the owner's phone, which is no help when the
        // television is being sold, returned, or handed on — and none when the
        // owner cannot reach that account any more.
        //
        // A colour key rather than a menu: this app has no navigable UI on the
        // stage by design (it is driven from phones), and RED is unbound
        // app-wide, unlike BLUE which already means Settings.
        else if (code === KEY.RED) setSignOutAsking(true);
      },
      [nudge],
    ),
  );

  // Drive the stage from the room's queue. The DO decides WHAT plays (it owns
  // round-robin ordering across guests); the TV only renders it.
  const upNext = state?.queue?.[0] ?? null;
  useEffect(() => {
    if (!upNext) return;
    if (loadedRef.current === upNext.id) return;
    pendingLoadRef.current = upNext;
    loadedRef.current = upNext.id;
    loadedVideoRef.current = upNext.videoId;
    // A new song starts from a fine step: the ramp is about correcting ONE
    // recording, and carrying its momentum into the next would make the first
    // press on a song that needs 0.25s jump two seconds instead.
    rampRef.current = { dir: 0, count: 0 };
    loadedTrackRef.current = {
      videoId: upNext.videoId,
      title: upNext.title,
      artist: upNext.artist,
    };
    // Restore this recording's saved nudge, so a song fixed once stays fixed.
    // Local first (instant, and this TV's own correction is the most likely to
    // be right for it), then the SHARED value every other party has learned —
    // which is what stops each room re-discovering the same drift by hand.
    const localOffset = readOffset(upNext.videoId);
    setSyncOffset(localOffset);
    if (localOffset === 0) {
      const vid = upNext.videoId;
      void fetchSyncOffset(vid).then((shared) => {
        // Only if the song has not moved on, and only if nobody has nudged in
        // the meantime — a live correction always beats a stored average.
        if (shared !== 0 && loadedVideoRef.current === vid) setSyncOffset(shared);
      });
    }
    // Nothing learned yet? Fall back to the ONE offset that can be proven from
    // the data, rather than guessed.
    //
    // THE GENERAL PROBLEM. Cues are anchored to one master recording; YouTube
    // uploads of that same recording pad or trim the lead-in differently — for
    // "Can't Help Falling in Love" the uploads run 170/181/183s against cues
    // ending at 172.1s. Every song is exposed: measured spreads of 40s to 198s
    // across uploads of one title. Nothing can detect the usual case, because
    // when the cues end BEFORE the video the extra seconds might be an outro
    // (correct, leave alone) or front padding (wrong, shift) and neither
    // YouTube's API nor LRCLIB says which.
    //
    // But the OVERRUN case is not ambiguous. If the last cue lands after the
    // video ends, the words provably outlast the audio, and the only fix is to
    // move them earlier by at least that much. That is arithmetic, not a
    // heuristic, and it cannot fire on a correctly-paired song.
    autoAlign(upNext.videoId, upNext.artist ?? '', upNext.title ?? '', upNext.durationSeconds ?? 0);
    setPositionSeconds(null);
    sawPositionRef.current = false;
    post({
      type: 'karaoke-load',
      v: upNext.videoId,
      d: upNext.durationSeconds ?? 0,
      // Tells the stage whether to embed YouTube or play a media URL directly.
      // Older queued items have no `srcKind`; they were YouTube by definition.
      k: upNext.srcKind ?? 'youtube',
    });
    announcedPlayingRef.current = false;
    // `loading`, NOT `playing`: at this point the stage has only been TOLD to
    // load. Claiming `playing` here made the room assert a song was under way
    // while the browser was still refusing autoplay — the phone showed
    // "tocando na TV" over a stage that never started. The upgrade to
    // `playing` happens below, when position actually advances.
    send({ type: 'tv_state', itemId: upNext.id, startedAtMs: Date.now(), phase: 'loading' });
  }, [upNext, post, send, readOffset]);

  // The stage reports back. `karaoke-ended` is the one that matters — it is
  // what makes the party continue without anyone touching the TV.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // ONLY THE STAGE MAY SPEAK.
      //
      // This listener accepted a `message` from ANY window. The stage is the
      // only intended sender, but `window.postMessage` can also arrive from an
      // opener, a parent frame, or any other iframe on the page — and the
      // messages here are not cosmetic:
      //
      //   karaoke-dead  -> `reportDeadKaraokeVideo`, which writes to the
      //                    SHARED, PERMANENT, cross-user song store. A forged
      //                    one poisons the catalogue for every future party.
      //   karaoke-ended -> advances the room, cutting off whoever is singing.
      //
      // Production currently blocks the practical routes
      // (`X-Frame-Options: SAMEORIGIN` on karaoke.hearqa.com, and this page
      // opens no other frames) — so this is defence in depth rather than a
      // patch for a live hole. It is one comparison, and it removes the whole
      // class rather than relying on a header staying correct forever.
      if (KARAOKE_ORIGIN && event.origin !== KARAOKE_ORIGIN) return;

      let data: { type?: string } | null = null;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (!data || typeof data.type !== 'string') return;
      // Position ticks at 10 Hz would drown the buffer, so record only the
      // FIRST one — which is the fact that matters: did the clock ever start?
      if (data.type !== 'karaoke-position' || !sawPositionRef.current) {
        karaokeTrace('<-', data);
        if (data.type === 'karaoke-position') sawPositionRef.current = true;
      }
      // A dead upload, as opposed to a song that simply finished. The stage
      // fires BOTH (the party still has to move on), but only this one is
      // evidence that the menu index holds a broken entry.
      if (data.type === 'karaoke-dead') {
        const playing = loadedTrackRef.current;
        if (playing) {
          void reportDeadKaraokeVideo({
            videoId: playing.videoId,
            title: playing.title,
            artist: playing.artist,
            reason:
              (data as { reason?: string }).reason === 'embed_blocked'
                ? 'embed_blocked'
                : 'unavailable',
          });
        }
        return;
      }
      // The stage just (re)loaded and is listening.
      //
      // THE BUG THIS FIXES: the iframe is conditionally rendered, so it
      // unmounts and remounts whenever `waiting` flips — and a remounted
      // iframe is a blank page with no video. But `loadedRef` still held the
      // item id, so the load effect's `if (loadedRef.current === upNext.id)
      // return;` refused to tell it again. Measured on production: the stage
      // reported `api=false direct=false plain=false v=-` while the TV showed
      // lyrics and the room said the song was loading. Nothing could start a
      // song the stage had never been given.
      //
      // `karaoke-ready` is the stage announcing itself, so treat it as "I have
      // nothing loaded" and let the effect re-send.
      if (data.type === 'karaoke-ready') {
        // The stage announced itself. Re-send whatever should be playing —
        // do NOT merely clear `loadedRef` and hope the effect re-runs.
        //
        // Clearing was a RACE, and the logs caught it in one millisecond:
        //   load effect: sending karaoke-load Kc9OO1VVGyU
        //   karaoke-ready -> re-arming load (was <id>)
        // The stage boots and announces AFTER the TV has already sent the
        // load, so clearing the ref threw away the record of a load that had
        // just happened — and nothing re-triggered the effect, because
        // `upNext` had not changed. The stage sat empty holding a song the TV
        // believed it had delivered.
        //
        // Re-sending is idempotent (the stage just loads the same video) and
        // it cannot deadlock: `karaoke-ready` only fires on a genuine stage
        // (re)boot.
        // ONLY re-send if the stage is actually empty. `karaoke-ready` also
        // fires from the API player's own `onReady` — which happens AFTER a
        // successful load — so re-sending unconditionally restarted the video
        // from zero every time, and the position clock never advanced past 0.
        // Measured: api=true holding the right video, and zero position ticks
        // in 2.5s. The stage now reports what it holds so the two cases can be
        // told apart.
        // The DECISION lives in `lib/stageHandshake`; this branch owns the
        // effects. It was inline, closed over four refs inside a 1,000-line
        // component — untestable, and the rule that broke production twice.
        const want = pendingLoadRef.current;
        const action = readyAction((data as { loaded?: unknown }).loaded, want?.videoId);
        if (action.kind === 'idle') {
          loadedRef.current = null;
          return;
        }
        loadedRef.current = want!.id;
        if (action.kind === 'resend') {
          post({
            type: 'karaoke-load',
            v: want!.videoId,
            d: want!.durationSeconds ?? 0,
            k: want!.srcKind ?? 'youtube',
          });
        }
        return;
      }
      if (data.type === 'karaoke-ended') {
        // Fall back to `pendingLoadRef` when `loadedRef` has been cleared.
        //
        // `karaoke-ready` clears `loadedRef`, and it fires from the API
        // player's own onReady — AFTER a load. So a song that ended after such
        // a ready reported `finished === null`, no `tv_ended` was sent, and the
        // room never removed it. Measured on production: three songs stuck in
        // the queue with one playing that had already finished, which then hit
        // the per-guest cap and blocked every further add.
        const finished = loadedRef.current ?? pendingLoadRef.current?.id ?? null;
        loadedRef.current = null;
        pendingLoadRef.current = null;
        if (finished) send({ type: 'tv_ended', itemId: finished });
      }
      // Position drives the lyrics, now at 4 Hz (was 1 Hz — a 1 Hz tick meant
      // the line could be a full second late, which was worse than LRCLIB's own
      // cue accuracy, so the CLOCK was setting the quality ceiling).
      //
      // It now arrives on every path. The plain-iframe fallback cannot read a
      // cross-origin embed, so the stage runs a wall-clock estimate there and
      // flags it `estimated` — previously that path reported nothing for the
      // whole song and the words never moved.
      if (data.type === 'karaoke-position') {
        const pos = (data as { positionSeconds?: unknown }).positionSeconds;
        if (typeof pos === 'number' && Number.isFinite(pos)) {
          setPositionSeconds(pos);
          // Position MOVING is the only proof the song is really playing —
          // `autoplay` is a request the browser may refuse, and the stage
          // reports a stalled player by simply never advancing. Announce
          // `playing` once, on the first tick past zero.
          if (pos > 0 && !announcedPlayingRef.current) {
            announcedPlayingRef.current = true;
            send({ type: 'tv_state', itemId: loadedRef.current, startedAtMs: Date.now(), phase: 'playing' });
          }
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [send]);


  // Publish the now-playing block's real height so the lyrics clear it exactly.
  //
  // Its height is NOT constant: the "Up next" row appears only with 2+ songs
  // queued, and the sync-offset readout only after a nudge. Every attempt to
  // hard-code a clearance was tuned against whichever variant happened to be on
  // screen, and broke as soon as another row appeared — the title landed on top
  // of the lyric the singer was reading (measured on device 2026-08-04, twice).
  //
  // ResizeObserver is the mechanism that cannot go stale: it fires on every
  // variant, on font loading, and on a TV/phone resize, so the two elements
  // stay in step without either knowing the other's layout.
  useEffect(() => {
    const el = lowerRef.current;
    const root = document.documentElement;
    if (!el) {
      // Nothing playing: the stage is the QR screen, so no clearance is owed.
      root.style.removeProperty('--karaoke-lower-h');
      return;
    }
    const publish = () => {
      // `bottom: 56` in `lower` is part of the space the lyrics must clear.
      root.style.setProperty('--karaoke-lower-h', `${Math.ceil(el.getBoundingClientRect().height) + 56}px`);
    };
    publish();
    if (typeof ResizeObserver === 'undefined') return; // Tizen Chromium 69 fallback
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state?.nowPlaying?.item?.id, state?.queue?.length, syncOffset]);

  // WHAT JUST HAPPENED, so a phone action lands visibly on the big screen.
  //
  // The room broadcasts a full snapshot with no event and no actor, so this
  // diffs consecutive ones (see `lib/roomEvents.ts`). Kept to ONE toast at a
  // time and placed top-LEFT, opposite the QR: the lyrics are the one thing on
  // this screen that must never be covered.
  const [toast, setToast] = useState<RoomEvent | null>(null);
  const prevSnapRef = useRef<ReturnType<typeof snapshotOf> | null>(null);
  useEffect(() => {
    if (!state) return;
    const snap = snapshotOf(state.queue, state.guests, state.nowPlaying?.item?.id ?? null);
    const event = diffRoom(prevSnapRef.current, snap);
    prevSnapRef.current = snap;
    if (!event) return;
    setToast(event);
    const id = setTimeout(() => setToast(null), 3600);
    return () => clearTimeout(id);
  }, [state]);

  // BEFORE every other branch, so it is reachable mid-song too — the moment
  // someone most wants to stop a television is not always while it idles.
  if (signOutAsking) {
    return (
      <div style={centered}>
        <div style={heading}>{t('signout.confirm')}</div>
        <div style={subhead}>{t('signout.hint')}</div>
      </div>
    );
  }

  if (error) {
    return (
      <div style={centered}>
        <div style={{ ...heading, color: color.error }}>{error}</div>
      </div>
    );
  }

  if (!party) {
    return (
      <div style={centered}>
        <div style={heading}>{t('karaoke.starting')}</div>
      </div>
    );
  }

  const nowPlaying = state?.nowPlaying?.item ?? upNext;
  const queue = state?.queue ?? [];
  // Belt-and-braces: `nowPlaying` already falls back to `upNext` above, so an
  // empty queue implies nothing playing and this is equivalent to
  // `queue.length === 0` today. Stated explicitly because the thing that must
  // stay true is "show the QR when there is nothing to sing", not "show the QR
  // when the array is empty" — the two diverge the moment now-playing stops
  // being derived from the queue.
  // The host socket is in `guests` too, but it is the television itself —
  // listing it would tell a room of phones that someone called "Host" is
  // present, which is nobody.
  const guestNames = Object.values(state?.guests ?? {})
    .map((g) => g.name)
    .filter((n) => n && n !== 'Host');
  const waiting = queue.length === 0 && !nowPlaying;
  // Music the room did not choose, played to break a silence.
  const isJukebox = nowPlaying?.addedByGuestId === JUKEBOX_GUEST_ID;

  // The two after the one on screen. `queue[0]` IS the playing song until the
  // TV reports it finished, so slice from 1.
  const upNextTwo = queue.slice(1, 3);
  // How far through the current song, 0..1, or null when unknowable (no
  // duration, or the clock has not started). Null rather than 0: an empty bar
  // and a bar at the very start look identical and mean opposite things.
  const songDuration = nowPlaying?.durationSeconds ?? 0;
  const progress =
    positionSeconds !== null && songDuration > 0
      ? Math.min(1, Math.max(0, positionSeconds / songDuration))
      : null;


  return (
    <div style={stage}>
      {/* The player fills the screen once there is something to play. */}
      {!waiting && (
        <iframe
          ref={frameRef}
          src={`${KARAOKE_HOST}?hl=${encodeURIComponent(getLocale())}&gate=${encodeURIComponent(t('karaoke.tapToStart'))}`}
          title={t('karaoke.title')}
          // Keeps the iframe out of the tab order so it can never take focus
          // and swallow remote keys — same reason as TrailerOverlay.
          tabIndex={-1}
          allow="autoplay; encrypted-media; fullscreen"
          allowFullScreen
          style={frame}
        />
      )}

      {/* SOMEONE ON A PHONE DID SOMETHING. Top-left, opposite the corner QR,
          so the two can never collide — and well clear of the lyric band,
          which is the one region on this screen that must stay unobscured. */}
      {toast && (
        <div style={toastStyle} className="hq-nav-in" role="status">
          {toast.kind === 'queued'
            ? t('karaoke.toastQueued', { name: toast.name, title: toast.title })
            : toast.kind === 'joined'
              ? t('karaoke.toastJoined', { name: toast.name })
              : toast.kind === 'removed'
                ? t('karaoke.toastRemoved', { name: toast.name })
                : t('karaoke.toastReordered')}
        </div>
      )}

      {/* Empty state: the QR IS the screen, because there is nothing else to
          look at and joining is the only useful action. */}
      {waiting && (
        // TWO COLUMNS, because a 16:9 canvas is wide and a centred stack wastes
        // it. This is the first thing a room sees and it had the least design:
        // everything was the same size, and the JOIN CODE — the one thing people
        // read from across the room and type into a phone — was `font.h3` (34px),
        // SMALLER than the heading above it.
        <div style={waitRow}>
          <div style={waitLeft}>
            <div style={heading}>{t('karaoke.scanToJoin')}</div>
            {/* The biggest text in the entire app, deliberately. Someone on the
                far side of a lit room has to read this without walking closer. */}
            <div style={codeHero}>{party.code}</div>
            {/* A code with nowhere to type it is not a fallback. Scanning fails
                often enough at a party — an older phone, no camera app, a QR
                that won't focus across a lit room — and the code alone left
                those people stuck. */}
            <div style={subhead}>{t('karaoke.orVisit')}</div>
          </div>

          <div style={waitRight}>
            <div style={qrCard}>
              <QrCode value={party.join_url} size={320} />
            </div>
            {/* Who is already in the room. The `guests` map has always been in
                every broadcast and the waiting screen never rendered it, so a
                guest who had just joined saw an unchanged QR and no way to tell
                whether it had worked — the first thing anyone checks.
                PILLS, not a `·`-joined run: at eight guests that string became
                one unreadable line. Names only: confirmation, not a
                leaderboard. */}
            {guestNames.length > 0 && (
              <div style={rosterWrap}>
                {guestNames.map((n) => (
                  <span key={n} style={rosterPill} className="hq-nav-in">
                    {n}
                  </span>
                ))}
              </div>
            )}
            <div style={subhead}>{t('karaoke.queueEmpty')}</div>
          </div>
        </div>
      )}

      {/* Persistent corner QR while singing — new arrivals join without
          interrupting anyone. */}
      {!waiting && (
        <div style={cornerQr}>
          <div style={cornerQrInner}>
            <QrCode value={party.join_url} size={140} />
          </div>
          <div style={cornerCode}>{party.code}</div>
        </div>
      )}

      {/* THE WORDS. Karaoke is real-time lyrics — the video is context, the
          lyrics are the product. Renders nothing when we have none, so a
          track with words burned into the video is unaffected. */}
      {!waiting && nowPlaying && (
        <LyricsStage
          artist={nowPlaying.artist ?? ''}
          title={nowPlaying.title}
          // The nudge is applied HERE, at the one place position feeds the
          // lyrics — so the stage's own clock, the end-timer and `tv_state`
          // all keep using true playback time.
          //
          // ⚠️ VIA `correctedPosition`, e não um `+` solto: era um `+` aqui que
          // invertia o sinal contra o resto da plataforma (ver o módulo).
          positionSeconds={
            positionSeconds === null ? null : correctedPosition(positionSeconds, syncOffset)
          }
          durationSeconds={nowPlaying.durationSeconds ?? 0}
        />
      )}

      {/* Now playing + who queued it. The attribution is the anti-troll
          mechanism: nobody queues something awful with their name on screen. */}
      {!waiting && nowPlaying && (
        <div style={lower} ref={lowerRef}>
          {/* WHO IS SINGING, first and largest.
              It was 24px on the second line, under the title. At a party the
              social unit is the person, not the track — a room reads "MARIA",
              then what she picked. It is also the anti-troll mechanism the
              queue relies on, so burying it worked against its own purpose. */}
          <div style={nowRow}>
            <div style={nowMain}>
              {/* A jukebox song has no singer, so attributing it would be a
                  lie — and the biggest text on the strip is exactly where a
                  room looks to see whose turn it is. Invite instead: the whole
                  point of playing during a lull is that somebody picks up a
                  microphone. */}
              <div style={nowBy}>
                {isJukebox ? t('karaoke.jukeboxInvite') : nowPlaying.addedByName}
              </div>
              <div style={nowTitle}>
                {isJukebox && nowPlaying.artist
                  ? `${nowPlaying.artist} — ${nowPlaying.title}`
                  : nowPlaying.title}
              </div>
            </div>
            {/* UP NEXT: two, not one and not five.
                One is what the room had and it answers "am I next?" only for
                the person immediately after. Three or more is past the point
                anybody plans at a party — the fourth song is eight minutes
                away — and every row costs picture.

                NO NAME HERE. The now-playing block bottom-LEFT already carries
                whose song it is, and repeating it on the right put the same
                person on screen twice. The title is what the room needs from
                this column; who queued it matters when it starts, not before. */}
            {upNextTwo.length > 0 && (
              <div style={upNextCol}>
                <div style={upNextHead}>{t('karaoke.upNextHead')}</div>
                {upNextTwo.map((q) => (
                  <div key={q.id} style={upNextLine}>
                    {t('karaoke.upNext', { title: q.title })}
                  </div>
                ))}
              </div>
            )}
          </div>
          {/* HOW FAR THROUGH THE SONG — 4px at the very bottom edge.
              It answers "how long until my turn" without anybody asking, which
              is otherwise a question the room asks out loud every ninety
              seconds. No digits: a bar is glanceable from three metres and a
              clock is not, and digits would force a per-second re-render.
              `scaleX` rather than `width` so it animates on the compositor —
              Chromium 69 on a weak TV GPU janks on animated layout. */}
          {progress !== null && (
            <div style={progressTrack} aria-hidden="true">
              <div
                style={{
                  ...progressFill,
                  transform: `scaleX(${progress})`,
                }}
              />
            </div>
          )}
          {/* PROMPT ONLY WHEN STALLED, never as permanent furniture.
              The stage is loaded but silent — the browser refused unmuted
              autoplay — and the tap-to-start overlay it shows cannot be tapped
              on a television. A room with no phone to hand had no way forward
              and nothing telling them one existed. Shown exactly when the key
              does something, so it reads as an instruction rather than noise. */}
          {positionSeconds === null && (
            <div style={startHint}>{t('karaoke.startHint')}</div>
          )}
          {/* Shown ONLY once nudged. An always-visible sync readout would be
              clutter on a stage whose whole job is to show words, but a room
              that has adjusted the timing needs to see that it stuck — and
              that it can be put back. */}
          {syncOffset !== 0 && (
            <div style={upNextLine}>
              {t('karaoke.syncOffset', {
                offset: `${syncOffset > 0 ? '+' : ''}${syncOffset.toFixed(2)}`,
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const stage: React.CSSProperties = {
  position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: '#000',
};
const frame: React.CSSProperties = {
  position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 0,
};
const centered: React.CSSProperties = {
  position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
  textAlign: 'center',
};
const heading: React.CSSProperties = {
  fontSize: font.h2, fontWeight: font.wBold, color: color.text, marginBottom: space.xl,
};
const subhead: React.CSSProperties = {
  fontSize: font.body, color: color.textSec, marginTop: space.lg,
};
/** The waiting screen: two columns on a 16:9 canvas. Chromium 69 — no `gap`,
 *  so spacing is margins on the children. */
const waitRow: React.CSSProperties = {
  position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  padding: FLUID ? space.lg : '0 8%',
  // A phone is narrow: stack there rather than squeezing two columns.
  flexDirection: FLUID ? 'column' : 'row',
  textAlign: FLUID ? 'center' : 'left',
};
const waitLeft: React.CSSProperties = {
  flex: 1, minWidth: 0, paddingRight: FLUID ? 0 : space.xl,
};
const waitRight: React.CSSProperties = {
  flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
};
/** The join code — the largest text in the app. See the render site. */
const codeHero: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.h1 : font.display,
  fontWeight: font.wBold,
  letterSpacing: FLUID ? 6 : 14,
  color: color.text,
  margin: `${space.md}px 0`,
  whiteSpace: 'nowrap',
};
const rosterWrap: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', justifyContent: 'center',
  maxWidth: 380, marginTop: space.lg,
};
const rosterPill: React.CSSProperties = {
  background: color.surfaceElevated, color: color.accentBright,
  borderRadius: radius.pill,
  padding: FLUID ? '4px 10px' : '6px 16px',
  margin: 4,
  fontSize: FLUID ? fontFluid.caption : font.label,
  fontWeight: font.wSemi,
};
const toastStyle: React.CSSProperties = {
  position: 'absolute', top: 40, left: 48, zIndex: 10,
  maxWidth: '46%',
  background: 'rgba(0,0,0,0.72)', color: color.text,
  borderRadius: radius.pill,
  padding: FLUID ? '8px 14px' : '12px 24px',
  fontSize: FLUID ? fontFluid.caption : font.body,
  fontWeight: font.wSemi,
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
};
const qrCard: React.CSSProperties = {
  background: '#fff', padding: space.lg, borderRadius: radius.lg,
};
const cornerQr: React.CSSProperties = {
  position: 'absolute', top: 40, right: 48, textAlign: 'center', zIndex: 10,
};
const cornerQrInner: React.CSSProperties = {
  background: '#fff', padding: 10, borderRadius: radius.md,
};
const cornerCode: React.CSSProperties = {
  marginTop: 8, fontSize: font.caption, fontWeight: font.wBold,
  letterSpacing: 4, color: '#fff', textShadow: '0 2px 8px rgba(0,0,0,0.9)',
};
/** Sits BELOW the lyrics, never over them.
 *
 *  `LyricsStage`'s wrap ends at `max(12%, 190px)` from the bottom; this block
 *  is capped so it cannot grow past that line and paint over the words. On a
 *  1080x2340 phone the old fixed `bottom: 56` + unbounded height put the title
 *  and "Added by" directly on top of the lyric the singer was reading
 *  (measured on a real device 2026-08-04).
 *
 *  The title is clamped to one line for the same reason: a long YouTube title
 *  ("Radiohead - Creep (Official Video) [HD Remaster]") wraps to three rows on
 *  a narrow screen and pushes the block up through the lyrics. */
/** The now-playing block was sized for a LIVING ROOM and rendered at literal
 *  pixels on a phone.
 *
 *  `font.*` is the fixed 10-foot scale — title 32px, label 24px, caption 20px —
 *  correct on a television across a room, and correct inside `ScaledCanvas`
 *  where `vw` would double-apply the transform. But the karaoke stage also runs
 *  on a handset, where those same literal pixels turn four stacked rows into a
 *  slab that crowds out the lyrics (reported on device 2026-08-04: "too big,
 *  occupying too much useful space... even in desktops").
 *
 *  `fontFluid.*` exists for exactly this and is already used by PairScreen.
 *  On a phone this roughly halves the block; on a TV nothing changes.
 *
 *  The rows themselves were also redundant. "Added by X" and "Up next: T — N"
 *  repeated the attribution, and the skip hint is permanent furniture for a
 *  control most rooms use once. Attribution now rides on the title line, and
 *  the two secondary rows are merged into one. */
const lower: React.CSSProperties = {
  position: 'absolute',
  left: FLUID ? 20 : 64, right: FLUID ? 20 : 64, bottom: FLUID ? 24 : 56, zIndex: 10,
  background: 'rgba(0,0,0,0.55)', borderRadius: radius.lg,
  padding: FLUID ? '10px 14px' : space.lg,
};
/** The lower strip is ONE ROW: who + what on the left, what's coming on the
 *  right. Stacked, it grew every time something was added and ate the picture;
 *  side by side it has a fixed shape. Chromium 69: no flexbox `gap`. */
const nowRow: React.CSSProperties = {
  display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between',
};
const nowMain: React.CSSProperties = { minWidth: 0, flex: 1, paddingRight: space.lg };
const upNextCol: React.CSSProperties = {
  textAlign: 'right', maxWidth: '38%', flexShrink: 0,
};
const progressTrack: React.CSSProperties = {
  position: 'absolute', left: 0, right: 0, bottom: 0, height: 4,
  background: 'rgba(255,255,255,0.15)', borderRadius: radius.pill,
  overflow: 'hidden',
};
const progressFill: React.CSSProperties = {
  height: '100%', background: color.accent,
  transformOrigin: 'left center',
  // 250ms bridges the ~4Hz position ticks, so the bar reads as continuous
  // motion rather than stepping.
  transition: 'transform 250ms linear',
};
const upNextHead: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.caption : font.caption,
  color: color.textSec, textTransform: 'uppercase', letterSpacing: 2,
  marginBottom: 4,
};
const nowTitle: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.body : font.title, fontWeight: font.wBold, color: '#fff',
  // TWO lines, then ellipsis — not one.
  //
  // `whiteSpace: nowrap` clamped this to a single line, which on a phone turned
  // "Radiohead - Creep" into "Radiohead …" — the ellipsis ate the song name,
  // which is the one thing a room actually needs to read. Two lines fit a
  // normal "Artist - Title" comfortably while still cutting off the
  // "(Official Video) [4K Remaster] HD" tails that would otherwise push the
  // block up through the lyrics.
  //
  // `-webkit-line-clamp` is the only thing that does this in CSS and is
  // supported everywhere here (Chromium 69 on Tizen included).
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  lineHeight: 1.2,
};
/** The singer's name — now the LARGEST thing in the strip, and above the
 *  title rather than beneath it. See the note at the render site. */
const nowBy: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.body : font.h3,
  fontWeight: font.wBold, color: color.accentBright,
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
};
/** The stalled-song prompt. Deliberately brighter than `upNextLine`: it is an
 *  instruction the room must act on, not context they can ignore. */
const startHint: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.caption : font.label,
  color: color.accentBright, marginTop: FLUID ? 2 : 8, fontWeight: font.wSemi,
};
const upNextLine: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.caption : font.caption,
  color: color.textSec, marginTop: FLUID ? 2 : 10,
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
};
