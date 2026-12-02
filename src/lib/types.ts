/**
 * Shared data contracts for the karaoke stage.
 *
 * WHY THIS FILE IS ONE INTERFACE LONG
 * ===================================
 * It used to be 288 lines. When karaoke was forked out of a larger TV app it
 * inherited that app's whole vocabulary of media/catalogue/programme types,
 * and its own header still claimed to hold "only what this app consumes" —
 * which stopped being true the moment this became its own app (see `App.tsx`:
 * *"Different product, different store listing, different app"*).
 *
 * Measured before deleting: **18 of the 20 exported types had ZERO uses**. One
 * of the two that grepped as used matched only inside prose comments. Just
 * `TvTokens` was genuinely read, 9 times — and it is all that is left here.
 *
 * WHY THAT MATTERED RATHER THAN BEING HARMLESS DEAD CODE
 * ======================================================
 * A vendored type that nothing reads still LOOKS like a contract this app
 * honours: a drift guard would police it, a reader would trust it, and the
 * next person adding playback here would extend it instead of writing what
 * they actually need. The karaoke stage plays YouTube through the party queue
 * and nothing else — no catalogue, no stream envelope, no adaptive manifest.
 * Saying that in a few lines is more accurate than implying otherwise in 288.
 *
 * So the rule for this file: a type lands here when a second module reads it,
 * not in advance of one.
 */

/** Cognito tokens for a paired television, persisted between launches. */
export interface TvTokens {
  access_token: string;
  refresh_token: string;
  device_id: string;
  expires_at: number; // epoch seconds
  user_sub: string;
}
