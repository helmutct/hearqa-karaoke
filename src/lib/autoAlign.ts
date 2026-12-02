/**
 * The one lyric offset that can be PROVEN rather than guessed.
 *
 * THE GENERAL PROBLEM
 * ===================
 * Cues are anchored to one master recording. YouTube uploads of that same
 * recording pad or trim the lead-in differently — measured across uploads of a
 * single title, lengths spread by 40s to 198s. Every song is exposed, so a fix
 * for one song is worthless; the rule has to be general or it is overfitting.
 *
 * WHAT CANNOT BE DETECTED, AND MUST NOT BE GUESSED
 * ================================================
 * When the cues end BEFORE the video, the spare seconds are either an outro
 * (correct — leave it alone) or front padding (wrong — shift it). Neither
 * YouTube's API nor LRCLIB says which, and duration alone cannot: padding at
 * the front and padding at the end look identical in the total. Any formula
 * here would be a guess that risks the songs that already work.
 *
 * WHAT CAN
 * ========
 * If the last cue lands AFTER the audio ends, the words provably outlast the
 * recording holding them. The only correction is to move them earlier by at
 * least the overrun. That is arithmetic, and it cannot fire on a correct pair.
 *
 * WHY THIS IS A MODULE AND NOT A CLOSURE
 * ======================================
 * The rule used to live inside `KaraokeScreen.autoAlign`, wrapped in a
 * `useCallback` around a `fetchLyrics` promise and a `setState` — so it could
 * not be imported. Its test therefore re-implemented it as a local
 * `autoOffset()` and asserted against the COPY: the test passed whatever the
 * shipped component did, and the two could drift apart silently forever.
 *
 * Splitting the arithmetic out is what makes the test real. The component
 * keeps the effects (fetch, guard against a stale video, write state); this
 * file owns the decision.
 */

/** A small overrun is ordinary rounding on the duration we were handed. */
const ROUNDING_TOLERANCE_SECONDS = 1;

/**
 * The position to compare cue timestamps against, given a learned offset.
 *
 * ⚠️ ISTO EXISTE PORQUE O SINAL ESTAVA INVERTIDO AQUI, e o `+` vivia solto no
 * JSX. `sync_store.py` define a convenção da plataforma — *"if a particular
 * upload's audio starts 4.5s LATER than its lyric set says"* → **offset
 * positivo atrasa as palavras** — e `hearqa-music` e `hearqa-website` já a
 * implementam como `position - offset`. Este ecrã fazia `position + offset`,
 * o oposto, gravando na MESMA linha (`HOME#SYNCOFF`) que os outros dois leem.
 *
 * Derivado mecanicamente, não presumido (cue em 6,0s, offset −0,25):
 *
 *     position + offset  ->  a linha acende em 6,26s  (mais TARDE)
 *     position - offset  ->  a linha acende em 5,76s  (mais CEDO)
 *
 * Ou seja, a tecla CIMA do karaokê — comentada como *"shows each line EARLIER,
 * which is what 'the words are late' needs"* — mostrava a linha mais TARDE e
 * **piorava** a queixa que ela existia para consertar. O comentário e a
 * interoperabilidade estavam ambos errados.
 *
 * Mesma assinatura e mesmo corpo de `hearqa-music/src/lib/syncOffset.ts`, por
 * escolha deliberada registada em `check-shared-drift.mjs` (três pacotes npm
 * independentes, sem workspace). As cópias são permitidas; um SINAL divergente
 * não é — foi exactamente o que esta função conserta.
 */
export function correctedPosition(positionSeconds: number, offsetSeconds: number): number {
  if (!Number.isFinite(positionSeconds)) return 0;
  const off = Number.isFinite(offsetSeconds) ? offsetSeconds : 0;
  return positionSeconds - off;
}

/**
 * The offset to apply, in seconds, in the PLATFORM'S sign convention:
 * **positive delays the words, negative pulls them earlier** — the sign
 * `sync_store.py` defines and `correctedPosition` implements.
 *
 * Always ≤ 0 here (this rule can only pull cues EARLIER, never delay them) and
 * exactly 0 when nothing is provable.
 *
 * ⚠️ ESTE MÓDULO JÁ ESTAVA CERTO, e conferi em vez de presumir: na convenção
 * da plataforma (`position - offset`, provada por `syncOffset.test.ts`:
 * `correctedPosition(10, -3) === 13`, *"an early upload pulls the words
 * earlier"*), um offset NEGATIVO adianta as palavras — o mesmo sentido que
 * tinha sob o `position + offset` do karaokê. O valor não muda.
 *
 * Quem estava invertido era a aplicação em `KaraokeScreen`, não isto.
 *
 * @param lastCueSeconds  timestamp of the final synced cue
 * @param videoDurationSeconds  length of the upload actually playing
 */
export function autoOffset(lastCueSeconds: number, videoDurationSeconds: number): number {
  if (!(videoDurationSeconds > 0)) return 0;
  const overrun = lastCueSeconds - videoDurationSeconds;
  if (overrun <= ROUNDING_TOLERANCE_SECONDS) return 0;
  // Two decimals: the position clock ticks at 100ms, so finer is noise.
  return -Math.round(overrun * 100) / 100;
}
