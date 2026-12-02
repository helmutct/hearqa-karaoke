/**
 * Deriving "what just happened" from two snapshots.
 *
 * The rule worth protecting is the negative one: a song ENDING looks exactly
 * like a song being removed, and announcing "Ana removed a song" every time a
 * track finishes would be both wrong and constant.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { diffRoom, snapshotOf } from './roomEvents';
import type { QueueItem } from './party';

const song = (id: string, name = 'Ana', title = 'Creep'): QueueItem =>
  ({ id, videoId: 'v' + id, title, artist: '', durationSeconds: 200,
     addedByGuestId: 'g:' + name, addedByName: name, addedAt: 1, round: 0 } as QueueItem);

const snap = (
  queue: QueueItem[],
  guests: Record<string, { name: string }> = {},
  nowId: string | null = null,
) => snapshotOf(queue, guests, nowId);

describe('diffRoom', () => {
  it('says nothing about the very first snapshot', () => {
    // Connecting delivers the whole room. That is not a change to it, and
    // announcing every song already queued would spam a guest who just walked
    // in.
    assert.equal(diffRoom(null, snap([song('a'), song('b')])), null);
  });

  it('names who queued a song', () => {
    const e = diffRoom(snap([song('a')]), snap([song('a'), song('b', 'Bea', 'Halo')]));
    assert.deepEqual(e, { kind: 'queued', name: 'Bea', title: 'Halo' });
  });

  it('does NOT blame a guest when a song simply finished', () => {
    // THE RULE THIS FILE EXISTS FOR. The TV reports a song ended, the room
    // drops it from the queue and promotes the next — structurally identical
    // to a removal. Without this the TV would announce "Ana removed a song"
    // at the end of every single track.
    const before = snap([song('a'), song('b')], {}, 'a');
    const after = snap([song('b')], {}, 'b');
    assert.equal(diffRoom(before, after), null);
  });

  it('does announce a real removal', () => {
    const before = snap([song('a'), song('b', 'Bea', 'Halo')], {}, 'a');
    const after = snap([song('a')], {}, 'a');
    const e = diffRoom(before, after);
    assert.equal(e?.kind, 'removed');
    assert.equal(e?.name, 'Bea');
  });

  it('announces a guest joining, but never the television', () => {
    // The host socket sits in the guests map. "Host joined" tells a room that
    // somebody called Host walked in; nobody is called Host.
    const before = snap([], { 'g:1': { name: 'Ana' } });
    assert.equal(diffRoom(before, snap([], { 'g:1': { name: 'Ana' }, 'g:h': { name: 'Host' } })), null);
    const e = diffRoom(before, snap([], { 'g:1': { name: 'Ana' }, 'g:2': { name: 'Bea' } }));
    assert.deepEqual(e, { kind: 'joined', name: 'Bea', title: '' });
  });

  it('notices a reorder — same songs, different order', () => {
    const e = diffRoom(snap([song('a'), song('b')]), snap([song('b'), song('a')]));
    assert.equal(e?.kind, 'reordered');
  });

  it('says nothing when nothing changed', () => {
    // Every mutation broadcasts a full snapshot, including ones this screen
    // caused itself — so an unchanged queue must be silent, or the TV talks to
    // itself.
    const s = snap([song('a')], { 'g:1': { name: 'Ana' } }, 'a');
    assert.equal(diffRoom(s, snap([song('a')], { 'g:1': { name: 'Ana' } }, 'a')), null);
  });

  it('prefers the most interesting change when several land at once', () => {
    // A burst must produce ONE event, not a stack of toasts over the lyrics.
    const before = snap([song('a')], { 'g:1': { name: 'Ana' } });
    const after = snap(
      [song('a'), song('b', 'Bea', 'Halo')],
      { 'g:1': { name: 'Ana' }, 'g:2': { name: 'Bea' } },
    );
    assert.equal(diffRoom(before, after)?.kind, 'queued');
  });
});
