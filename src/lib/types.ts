/**
 * Shared data contracts for the karaoke stage.
 *
 * WHAT THIS USED TO BE
 * ====================
 * 288 lines of IPTV and VOD vocabulary — `MediaEnvelope`, `UserSource`,
 * `VodItem`, `SeriesDetail`, `Channel`, `Programme` and a dozen more —
 * inherited wholesale when Karaoke was still a tab inside `hearqa-tv`. Its own
 * header said "only what the TV consumes", which stopped being true the moment
 * this became its own app (see `App.tsx`: *"Different product, different store
 * listing, different app"*).
 *
 * Measured before deleting: **18 of the 20 exported types had ZERO uses**, and
 * the two that grepped as used were `Channel` (matched only inside prose
 * comments) and `TvTokens` (genuinely used, 9 times). None of the five IPTV
 * playback fields on `MediaEnvelope` — `proxiedUrl`, `streamFormat`,
 * `altUrls`, `sourceId`, `headers` — was read anywhere in this app.
 *
 * WHY IT MATTERS RATHER THAN BEING HARMLESS DEAD CODE
 * ===================================================
 * A vendored copy of `MediaEnvelope` that nothing reads still LOOKS like a
 * contract this app honours, so a drift guard would police it, a reader would
 * trust it, and the next person adding playback here would extend the wrong
 * type. The karaoke stage plays YouTube through the party queue; it has no
 * IPTV source, no HLS, and no envelope. Saying so in seven lines is more
 * accurate than saying nothing in 288.
 *
 * `hearqa-tv` keeps the full set — it is the app that actually plays IPTV
 * (40 uses of those fields), and its copy is the one the envelope drift guard
 * checks.
 */

/** Cognito tokens for a paired television, persisted between launches. */
export interface TvTokens {
  access_token: string;
  refresh_token: string;
  device_id: string;
  expires_at: number; // epoch seconds
  user_sub: string;
}
