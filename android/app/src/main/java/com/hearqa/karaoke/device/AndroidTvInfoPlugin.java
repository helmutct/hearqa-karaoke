package com.hearqa.karaoke.device;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Authoritative Android-TV-vs-phone signal, bridged to JS.
 *
 * WHY THIS EXISTS
 * ===============
 * The web bundle this app ships (`build:web`, the same one as the PWA) decides
 * "is this a TV?" from browser touch/pointer heuristics
 * (`webShell/deviceClass.ts`). Those work in an arbitrary browser tab and are
 * unreliable inside Android's own WebView: Chromium on Android reports touch
 * capability (`navigator.maxTouchPoints` / `pointer: coarse`) even on TV boxes
 * with no touchscreen, driven entirely by a D-pad remote.
 *
 * `UiModeManager.getCurrentModeType()` is the OS's own answer — Android sets
 * `UI_MODE_TYPE_TELEVISION` on real TV hardware regardless of what the WebView
 * claims. `src/lib/androidTv.ts` reads it once at boot and feeds it into
 * `deviceClass.ts` as an override that short-circuits the heuristics, exactly
 * as `hasTizenAvplay()` already does for Tizen.
 *
 * PORTED FROM hearqa-tv, WHERE IT ALREADY EXISTED
 * ===============================================
 * This app was extracted out of hearqa-tv (commit c58e0214) and this native
 * half was left behind, so `AndroidTvInfo.isTv()` had no implementation
 * registered. The JS call never resolved, `detectAndroidTv()` hit its 3s
 * timeout and returned null, and the app fell back to guessing from viewport
 * width — concluding "celular/tablet" on a Xiaomi MiTV (Android 11,
 * `leanback_only`, 1920x1080). Confirmed on real hardware 2026-08-05: the
 * device-class banner asked a television whether it was a television, and the
 * app offered a keyboard sign-in form that a D-pad cannot reasonably complete.
 *
 * Written in Java, not Kotlin like hearqa-tv's copy: this module has no Kotlin
 * plugin in its Gradle build (hearqa-tv needs one for ExoPlayerPlugin), and
 * adding a Kotlin toolchain for one 15-line class would be a disproportionate
 * amount of build surface for zero behavioural difference.
 */
@CapacitorPlugin(name = "AndroidTvInfo")
public class AndroidTvInfoPlugin extends Plugin {
  /**
   * What to call this television in the owner's device list.
   *
   * Every paired device was labelled "Smart TV", which is useless the moment
   * an account holds more than one row — and accounts collect rows, because a
   * device_id is minted fresh on every pairing. Five identical "Smart TV"
   * entries for one physical television, observed 2026-08-05.
   *
   * `Build.MODEL` is what the owner would recognise ("MiTV-MOOR2"), prefixed
   * with the manufacturer when it is not already part of it.
   */
  @PluginMethod
  public void deviceName(PluginCall call) {
    String model = android.os.Build.MODEL == null ? "" : android.os.Build.MODEL.trim();
    String brand =
        android.os.Build.MANUFACTURER == null ? "" : android.os.Build.MANUFACTURER.trim();
    String name = model;
    if (!brand.isEmpty() && !model.toLowerCase().startsWith(brand.toLowerCase())) {
      name = (brand + " " + model).trim();
    }
    JSObject ret = new JSObject();
    ret.put("name", name);
    call.resolve(ret);
  }

  @PluginMethod
  public void isTv(PluginCall call) {
    UiModeManager uiModeManager =
        (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
    boolean isTv =
        uiModeManager != null
            && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    JSObject ret = new JSObject();
    ret.put("isTv", isTv);
    call.resolve(ret);
  }
}
