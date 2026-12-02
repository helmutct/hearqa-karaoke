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
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

// THE REAL FUNCTION, imported.
//
// This file used to declare its own `autoOffset()` under the comment "Mirrors
// the rule in `KaraokeScreen.autoAlign`" — so it asserted against a COPY. The
// shipped rule lived inside a `useCallback` wrapped around a fetch and a
// setState and could not be imported, which meant these tests would stay green
// no matter what the component actually did, and the two could drift forever.
//
// The arithmetic now lives in `lib/autoAlign`; the component keeps only the
// effects. That extraction is what makes every assertion below real.
import { autoOffset, correctedPosition } from './autoAlign';

// ── O SINAL, que estava invertido neste app ───────────────────────────────────
//
// `sync_store.py` define a convenção da plataforma: *"if a particular upload's
// audio starts 4.5s LATER than its lyric set says"* → **offset positivo atrasa
// as palavras**. `hearqa-music` e `hearqa-website` implementam-na como
// `position - offset`; este ecrã fazia `position + offset`, o oposto, enquanto
// gravava na MESMA linha (`HOME#SYNCOFF`) que os outros dois leem.
//
// A consequência era cumulativa e silenciosa: uma sala que consertava letra
// atrasada gravava um valor que fazia o app de música mostrar a letra ainda
// MAIS atrasada — DOBRAVA a deriva em vez de a remover. Ficou latente apenas
// porque `HOME#SYNCOFF` estava vazio: ninguém tinha cantado ainda.
//
// Estas asserções são a cópia exacta das de `hearqa-music/src/lib/
// syncOffset.test.ts`, de propósito. As cópias de código são permitidas
// (`check-shared-drift.mjs`, três pacotes npm independentes); um SINAL
// divergente não é, e é só isso que isto prende.

describe('o sinal do offset, igual nos três apps', () => {
  it('um upload que começa TARDE atrasa as palavras, não as adianta', () => {
    // O exemplo do próprio store: o áudio começa 4,5s DEPOIS do que os cues
    // dizem. Então a 10s de reprodução a música está realmente em 5,5s, e uma
    // linha marcada para 6,0s NÃO pode ter acendido.
    const corrigida = correctedPosition(10, 4.5);
    assert.equal(corrigida, 5.5);
    assert.ok(corrigida < 6.0, 'um cue de 6,0s não pode disparar num upload atrasado');
  });

  it('um upload adiantado ADIANTA as palavras', () => {
    assert.equal(correctedPosition(10, -3), 13);
  });

  it('sem offset aprendido, o tempo fica exactamente como estava', () => {
    // O caso comum: qualquer deriva aqui regride TODA música sem correção
    // guardada, que hoje é praticamente todas.
    assert.equal(correctedPosition(42.5, 0), 42.5);
  });

  it('⚠️ a tecla CIMA adianta a letra, que é o que "está atrasada" pede', () => {
    // A GUARDA CONTRA A REGRESSÃO EXACTA QUE EXISTIA: com `position + offset`,
    // este mesmo −0,25 ATRASAVA as palavras, e o comentário no ecrã afirmava o
    // contrário do que o código fazia. Um cue de 6,0s tem de acender ANTES de
    // a posição real chegar a 6,0s.
    const cue = 6.0;
    const comCima = correctedPosition(5.8, -0.25); // CIMA = nudge(-0.25)
    assert.ok(
      comCima >= cue,
      `CIMA devia adiantar a letra: a 5,8s de reprodução o cue de ${cue}s já ` +
        `tinha de ter acendido, e a posição corrigida deu ${comCima}`,
    );
  });

  it('um valor absurdo degrada para "sem correção", não para o limite', () => {
    assert.equal(correctedPosition(10, Number.NaN), 10);
    assert.equal(correctedPosition(Number.NaN, 2), 0);
  });
});

describe('provable lyric alignment', () => {
  it('shifts back when the words outlast the audio', () => {
    // Elvis: cues end 172.1s against a 170s upload.
    assert.ok(Math.abs(autoOffset(172.1, 170) - -2.1) < 0.01);
  });

  it('does NOTHING when the video is longer — that gap is unknowable', () => {
    // An outro and front-padding are indistinguishable from length alone.
    assert.equal(autoOffset(172.1, 181), 0);
    assert.equal(autoOffset(349, 355), 0);
    assert.equal(autoOffset(171, 187), 0);
  });

  it('ignores sub-second overrun as rounding, not a real mismatch', () => {
    assert.equal(autoOffset(180.4, 180), 0);
  });

  it('never returns a POSITIVE offset — it can only pull cues earlier', () => {
    for (const [cue, dur] of [[172, 170], [300, 250], [100, 99.5]] as const) {
      assert.ok(autoOffset(cue, dur) <= 0);
    }
  });

  it('is inert without a duration, rather than assuming one', () => {
    assert.equal(autoOffset(172, 0), 0);
  });

  it('⚠️ o offset que devolve CABE o último verso dentro do vídeo', () => {
    // A propriedade que importa, e que nenhuma asserção acima cobria: as cinco
    // anteriores verificam o NÚMERO, não o EFEITO. Medido no banco real:
    // "Biquini Cavadão - Me chama" tem vídeo de 135s com cues até 185s, e
    // "Romeo and Juliet | Radio 2 Piano Room" 215s contra 288s.
    //
    // É esta asserção que liga `autoOffset` à convenção de sinal: se alguém
    // trocar o `-` de `correctedPosition` por `+`, ou o sinal do retorno de
    // `autoOffset`, o último verso passa a cair FORA do vídeo e isto fica
    // vermelho — enquanto as cinco de cima continuariam verdes.
    for (const [ultimoCue, duracao] of [[185, 135], [288, 215], [172.1, 170]] as const) {
      const off = autoOffset(ultimoCue, duracao);
      // ⚠️ PERGUNTA À FUNÇÃO REAL, não à aritmética. Calcular `ultimoCue + off`
      // aqui mediria uma cópia da regra: medido, essa versão ficava VERDE com
      // o sinal de `correctedPosition` invertido — exactamente o defeito que
      // este teste existe para pegar.
      //
      // Procura a última posição do vídeo em que o verso final ainda não
      // acendeu; se acende em algum ponto dentro do vídeo, a correção cabe.
      const acendeDentro = correctedPosition(duracao, off) >= ultimoCue;
      assert.ok(
        acendeDentro,
        `no fim do vídeo (${duracao}s) a posição corrigida é ` +
          `${correctedPosition(duracao, off)} e o último verso é ${ultimoCue}s — ` +
          'ele nunca acenderia, então o sinal está invertido',
      );
    }
  });
});
