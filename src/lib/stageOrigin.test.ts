/**
 * Only the stage may drive the stage.
 *
 * The `message` listener in `KaraokeScreen` accepted a frame from ANY window.
 * `window.postMessage` can arrive from an opener, a parent frame, or any other
 * iframe on the page — and these messages are not cosmetic:
 *
 *   karaoke-dead  -> `reportDeadKaraokeVideo`, which writes to the SHARED,
 *                    PERMANENT, cross-user song store. A forged one poisons
 *                    the catalogue for every future party, everywhere.
 *   karaoke-ended -> advances the room, cutting off whoever is singing.
 *
 * Production blocks the practical routes today (`X-Frame-Options: SAMEORIGIN`
 * on karaoke.hearqa.com, verified live; this page opens no other frames), so
 * the origin check is defence in depth rather than a patch for a live hole.
 * It is pinned because the protection currently rests on a CDN header staying
 * correct, and a header is easier to lose than a line of code.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'screens', 'KaraokeScreen.tsx'), 'utf8');

describe('the stage postMessage listener', () => {
  it('checks the sender origin', () => {
    assert.ok(
      /event\.origin !== KARAOKE_ORIGIN/.test(src),
      'the listener accepts messages from any window',
    );
  });

  it('derives that origin from the iframe URL rather than hardcoding it', () => {
    // Two hardcoded strings drift; one derived constant cannot.
    assert.ok(/new URL\(KARAOKE_HOST\)\.origin/.test(src));
  });

  it('drops the message BEFORE parsing or acting on it', () => {
    // The check must precede the JSON.parse and every handler — a check made
    // after `karaoke-dead` has already been dispatched protects nothing.
    const originAt = src.indexOf('event.origin !== KARAOKE_ORIGIN');
    const parseAt = src.indexOf('JSON.parse(event.data)');
    const deadAt = src.indexOf("data.type === 'karaoke-dead'");
    assert.ok(originAt > 0 && originAt < parseAt, 'origin check must precede parsing');
    assert.ok(originAt < deadAt, 'origin check must precede the dead-video report');
  });
});
