/**
 * What just changed in the room — derived, not received.
 *
 * WHY DERIVE IT
 * =============
 * The Durable Object broadcasts a FULL `party_state` snapshot on every
 * mutation, with no event frame, no actor and no diff. That is a deliberate
 * decision (a snapshot cannot go out of sync the way a stream of deltas can),
 * and adding an event type would mean touching the room, both vendored copies
 * of the protocol types, and the parity check — for information the TV can work
 * out locally from two consecutive snapshots.
 *
 * WHAT IT IS FOR
 * ==============
 * Somebody taps "add" on their phone, looks up, and sees their name on the
 * television a moment later. That is the whole feel of controlling a screen
 * across the room, and without it the phone and the TV are two disconnected
 * surfaces that happen to agree.
 *
 * `addedByName` is already on every queue item, so the actor comes for free on
 * exactly the events where it matters.
 *
 * Pure and total: no React, no timers, no I/O. The screen decides what to do
 * with the result.
 */

import type { QueueItem } from './party';

/** The reserved id the room uses for songs it started itself while idle.
 *  Mirrors `PartySession.ts`'s constant — a sentinel rather than a new
 *  `QueueItem` field, which would mean a coordinated deploy across three
 *  vendored copies of the type. */
export const JUKEBOX_GUEST_ID = 'jukebox';

export type RoomEventKind = 'queued' | 'removed' | 'reordered' | 'joined';

export interface RoomEvent {
  kind: RoomEventKind;
  /** Who did it, when the snapshot lets us say. Empty when it does not. */
  name: string;
  /** The song, for `queued`. Empty otherwise. */
  title: string;
}

export interface RoomSnapshot {
  queue: QueueItem[];
  guests: Record<string, { name: string }>;
  nowPlayingId: string | null;
}

/**
 * Diff two snapshots into at most ONE event.
 *
 * One, not a list, on purpose: a burst of changes at a party would otherwise
 * stack toasts over the lyrics, which is the one thing on this screen that
 * must never be obscured. When several things change at once the most
 * interesting is the one worth announcing, in this order:
 *
 *   queued  — someone added a song; the most common and the most social
 *   joined  — someone new is in the room
 *   removed — a song went away
 *   reorder — the order changed without the set changing
 *
 * Returns null when nothing announceable happened, which includes every
 * TV-driven change: a song ENDING removes it from the queue and promotes the
 * next, and reporting that as "a song was removed" would blame a guest for the
 * television's own bookkeeping.
 */
export function diffRoom(prev: RoomSnapshot | null, next: RoomSnapshot): RoomEvent | null {
  // Nothing to compare against — the first snapshot after connecting is the
  // whole room, not a change to it.
  if (!prev) return null;

  const prevIds = new Set(prev.queue.map((q) => q.id));
  const nextIds = new Set(next.queue.map((q) => q.id));

  const added = next.queue.filter((q) => !prevIds.has(q.id));
  if (added.length) {
    const item = added[added.length - 1];
    // The jukebox is not a person. Announcing "«» queued a song" for music the
    // room did not choose reads as a stranger in the party — the same reason
    // the host socket is filtered out of the join toast below.
    if (item.addedByGuestId === JUKEBOX_GUEST_ID) return null;
    return { kind: 'queued', name: item.addedByName || '', title: item.title || '' };
  }

  const joined = Object.keys(next.guests).filter((id) => !(id in prev.guests));
  if (joined.length) {
    const name = next.guests[joined[joined.length - 1]]?.name || '';
    // The host socket is in this map and it is the television, not a person.
    // Announcing "Host joined" tells a room somebody called Host walked in.
    if (name && name !== 'Host') return { kind: 'joined', name, title: '' };
  }

  const removed = prev.queue.filter((q) => !nextIds.has(q.id));
  if (removed.length) {
    // A song that FINISHED also disappears from the queue. The TV promoted it
    // to now-playing itself, so attributing that to a guest would be a lie —
    // and it would fire on every single song change.
    const byTv = removed.every((q) => q.id === prev.nowPlayingId || q.id === next.nowPlayingId);
    if (byTv) return null;
    const item = removed[removed.length - 1];
    return { kind: 'removed', name: item.addedByName || '', title: item.title || '' };
  }

  // Same set of songs, different order — only reachable once somebody drags.
  const prevOrder = prev.queue.map((q) => q.id).join('|');
  const nextOrder = next.queue.map((q) => q.id).join('|');
  if (prevOrder !== nextOrder) return { kind: 'reordered', name: '', title: '' };

  return null;
}

/** The snapshot shape this module compares, from a raw `party_state`. */
export function snapshotOf(
  queue: QueueItem[] | undefined,
  guests: Record<string, { name: string }> | undefined,
  nowPlayingId: string | null,
): RoomSnapshot {
  return { queue: queue ?? [], guests: guests ?? {}, nowPlayingId };
}
