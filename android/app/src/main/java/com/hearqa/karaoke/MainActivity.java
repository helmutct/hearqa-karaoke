package com.hearqa.karaoke;

import android.os.Bundle;
import android.view.WindowManager;

import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.BridgeActivity;

import com.hearqa.karaoke.device.AndroidTvInfoPlugin;

/**
 * The karaoke stage must never let the screen sleep.
 *
 * WHY THIS EXISTS
 * ===============
 * Measured on a real device 2026-08-04: a song was queued and playing, and
 * ~50s later the display had gone to `mWakefulness=Dozing` with
 * `mHoldingDisplaySuspendBlocker=false` and NO wake lock held by this app. The
 * audio stopped with it — `dumpsys audio` showed no `state:started` track.
 *
 * The party just dies mid-song. Nobody touches this device: it is a STAGE, and
 * the whole product is that guests drive it from their phones. The system's
 * idle timer has no way to know a room full of people is watching, because
 * from Android's point of view nothing has been touched for a minute.
 *
 * `FLAG_KEEP_SCREEN_ON` is the right mechanism rather than a `WakeLock`:
 *   · it is scoped to this window, so it lifts automatically when the app is
 *     backgrounded or closed — a PARTIAL_WAKE_LOCK leaks if a crash skips the
 *     release, and drains the battery of a phone left in a pocket;
 *   · it needs no permission (`WAKE_LOCK` would);
 *   · it is what Android documents for exactly this case (video playback).
 *
 * Set unconditionally rather than only while a song plays. The waiting screen
 * shows the QR code guests scan to JOIN — letting that time out is the same
 * failure one step earlier, and it is the screen most likely to sit idle.
 */
public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    // MUST come before super.onCreate(), and must come before the theme is
    // otherwise touched — androidx requires it, and it is what swaps the launch
    // theme for `postSplashScreenTheme` once the first frame is ready.
    //
    // Without this call the `windowSplashScreen*` attributes in
    // AppTheme.NoActionBarLaunch apply ONLY on API 31+, where the platform
    // reads them directly. On API 24-30 the core-splashscreen BACKPORT is what
    // reads them, and it never runs unless installed here — those devices would
    // show no splash background at all, which is a worse regression than the
    // white flash this change exists to remove.
    //
    // hearqa-tv documents deliberately NOT calling this; that app works around
    // the same area differently (it forces a window background colour instead).
    // This app takes the supported path.
    SplashScreen.installSplashScreen(this);

    // MUST be registered BEFORE super.onCreate(): that is where the Capacitor
    // bridge is built and the WebView starts loading, and a plugin registered
    // after it is not visible to the JS that runs at boot. `detectAndroidTv()`
    // is called during startup, so a late registration would leave it timing
    // out exactly as it did when this plugin was missing entirely.
    registerPlugin(AndroidTvInfoPlugin.class);

    super.onCreate(savedInstanceState);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
  }
}
