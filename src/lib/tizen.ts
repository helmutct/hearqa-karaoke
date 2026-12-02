/**
 * Tizen capability probe.
 *
 * This probe is ONLY a probe. It answers "is this a Samsung television?" and
 * nothing else — in particular it does not pick a playback engine, because
 * this app has no player of its own: the song plays inside the
 * `tv-karaoke.html` iframe, which owns its own YouTube/`<video>` element.
 * Keep it that way. The moment a capability probe starts returning an engine,
 * every caller that only wanted to know what device it is on drags a whole
 * player layer into its bundle.
 *
 * What remains is the part `webShell/deviceClass.ts` actually needs: is this a
 * real Samsung television? `webapis.avplay` exists only on a Tizen TV, so its
 * presence is the most reliable "this is a TV, not a browser" signal available
 * — more reliable than any pointer/touch heuristic, which is why
 * `deviceClass.ts` checks it before falling back to those.
 */
export function hasTizenAvplay(): boolean {
  try {
    return !!(window as unknown as { webapis?: { avplay?: unknown } }).webapis?.avplay;
  } catch {
    return false;
  }
}
