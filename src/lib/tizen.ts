/**
 * Tizen capability probe.
 *
 * In `hearqa-tv` this lives in `player/createPlayer.ts`, because there it also
 * SELECTS a playback engine (AVPlay vs ExoPlayer vs hls.js). This app has no
 * player of its own — the song plays inside the `tv-karaoke.html` iframe, which
 * owns its own YouTube/`<video>` element — so there is no engine to choose and
 * nothing here should pull in the IPTV player layer.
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
