#!/usr/bin/env bash
#
# Build the web bundle, sync it into the Android project, build the APK and
# install it on a connected device — in that order, every time.
#
# WHY THIS EXISTS
# ===============
# The chain has four links, and skipping any one installs a build that does not
# match the source:
#
#     src/  ->  dist-web/  ->  android/app/src/main/assets/public/  ->  APK
#
# Measured 2026-08-04: an APK built at 14:05 was installed while `dist-web` had
# been rebuilt at 20:28 and `src/lib/i18n.ts` edited at 18:38. The app rendered
# RAW I18N KEYS ("signin.title", "signin.submitting") on the sign-in screen —
# every string missing. That reads exactly like a missing-translation bug, and
# the first two hypotheses chased were a broken dictionary and a broken `t()`.
# Both were fine. The only fault was that the APK predated the strings.
#
# This is the same failure the website hit the same day (`deploy-website.sh`
# grew a source-newer-than-build guard for it), so the guard is repeated here
# rather than trusted to memory.
#
# A stale native build is worse than a stale web deploy: there is no cache to
# clear and no reload to try, so the wrong bytes stay on the device until
# something forces a rebuild.
#
# USAGE
#   bash scripts/deploy-android.sh              # build + install on the only device
#   ANDROID_SERIAL=<ip>:<porta> bash scripts/deploy-android.sh   # device específico
#   bash scripts/deploy-android.sh --no-install # build only
#   bash scripts/deploy-android.sh --release    # SIGNED release APK (see RELEASE.md)
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

# --- mode ---------------------------------------------------------------------
MODE="debug"
INSTALL=1
for arg in "$@"; do
  case "$arg" in
    --release)    MODE="release" ;;
    --no-install) INSTALL=0 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

if [ "$MODE" = "release" ]; then
  # REFUSE rather than silently produce an unsigned APK.
  #
  # Without keystore.properties, Gradle's release build succeeds and emits
  # `app-release-unsigned.apk` — a different filename, which any script
  # globbing for the APK will miss, and which Android will not install. The
  # failure is silent at build time and confusing at install time, so it is
  # caught here instead.
  if [ ! -f android/keystore.properties ]; then
    echo "ERROR: android/keystore.properties is missing — refusing to build an unsigned release." >&2
    echo "       Restore it from AWS Secrets Manager: see RELEASE.md." >&2
    exit 1
  fi
fi

# mise pins ANDROID_HOME/JAVA_HOME per project, but only when the shell has
# mise's env loaded. A plain `bash script.sh` from elsewhere in the monorepo
# does not, so resolve them explicitly rather than assuming.
if command -v mise >/dev/null 2>&1; then
  export ANDROID_HOME="${ANDROID_HOME:-$(mise where android-sdk 2>/dev/null || echo /opt/homebrew/share/android-commandlinetools)}"
  export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$ANDROID_HOME}"
  # Either JDK works. The "Gradle cannot parse class-file major version 69"
  # problem that forced JDK 21 elsewhere in this monorepo comes from the KOTLIN
  # plugin, and this app has no Kotlin sources — verified on Gradle 9.6.1 /
  # AGP 9.3.0 with both 21 and 25. 21 is preferred only for parity with the
  # other Android builds here, not out of necessity.
  JAVA_HOME="$(mise where java@21.0.2 2>/dev/null || mise where java@25.0.2 2>/dev/null || echo "${JAVA_HOME:-}")"
  export JAVA_HOME
fi
export PATH="$ANDROID_HOME/platform-tools:$PATH"

echo "==> 1/4  building web bundle"
npm run build:web

echo "==> 2/4  syncing into the Android project"
npx cap sync android

# --- the guard -------------------------------------------------------------
# Compare the newest source file against the newest file Capacitor copied. If
# the copy is older, the sync silently did not take and the APK would ship
# yesterday's UI.
newest() { find "$1" -type f -newer /dev/null -print0 2>/dev/null | xargs -0 stat -f '%m %N' 2>/dev/null | sort -rn | head -1; }
SRC_T="$(find src -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' \) -exec stat -f '%m' {} + | sort -rn | head -1)"
ASSET_T="$(find android/app/src/main/assets/public -type f -name '*.js' -exec stat -f '%m' {} + | sort -rn | head -1)"
if [ -z "$ASSET_T" ] || [ "$SRC_T" -gt "$ASSET_T" ]; then
  echo "ERROR: android assets ($(date -r "${ASSET_T:-0}" '+%H:%M:%S')) are older than src ($(date -r "$SRC_T" '+%H:%M:%S'))." >&2
  echo "       The sync did not take. Refusing to build an APK that does not match the source." >&2
  exit 1
fi
echo "         ok — assets $(date -r "$ASSET_T" '+%H:%M:%S') >= src $(date -r "$SRC_T" '+%H:%M:%S')"

if [ "$MODE" = "release" ]; then
  echo "==> 3/4  assembling SIGNED release APK"
  # `clean` first: a previous keyless build leaves `app-release-unsigned.apk`
  # in the same directory, and verifying the wrong file is the exact mistake
  # this script exists to prevent.
  ( cd android && ./gradlew :app:clean :app:assembleRelease -q )
  APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
else
  echo "==> 3/4  assembling debug APK"
  ( cd android && ./gradlew :app:assembleDebug -q )
  APK="$ROOT/android/app/build/outputs/apk/debug/app-debug.apk"
fi
[ -f "$APK" ] || { echo "ERROR: no APK produced at $APK" >&2; exit 1; }

# The APK must be newer than the assets it is supposed to contain. Gradle's
# up-to-date checks are reliable, but this costs nothing and catches the case
# where the build was skipped entirely.
APK_T="$(stat -f '%m' "$APK")"
if [ "$ASSET_T" -gt "$APK_T" ]; then
  echo "ERROR: APK ($(date -r "$APK_T" '+%H:%M:%S')) is older than the assets ($(date -r "$ASSET_T" '+%H:%M:%S'))." >&2
  exit 1
fi

# A release APK is only shippable if it is signed with the RELEASE key. Checking
# it here rather than trusting the build means the mistake cannot reach a device
# or an S3 bucket: `apksigner` reads the actual certificate out of the APK, so a
# debug-signed or unsigned file fails loudly instead of installing fine locally
# and being rejected everywhere else.
if [ "$MODE" = "release" ]; then
  BT="$(ls -d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -1)"
  if [ -x "$BT/apksigner" ]; then
    CERTS="$("$BT"/apksigner verify --print-certs "$APK" 2>&1 || true)"
    case "$CERTS" in
      *"CN=HearQA Karaoke"*) echo "         signed: CN=HearQA Karaoke ✓" ;;
      *"CN=Android Debug"*)  echo "ERROR: signed with the DEBUG key, not the release key." >&2; exit 1 ;;
      *) echo "ERROR: could not confirm the release certificate:" >&2; echo "$CERTS" >&2; exit 1 ;;
    esac
  else
    echo "WARNING: apksigner not found — signature NOT verified" >&2
  fi
fi

if [ "$INSTALL" -eq 0 ]; then
  echo "==> 4/4  skipped (--no-install).  APK: $APK"
  exit 0
fi

echo "==> 4/4  installing"
# `-r` cannot replace an app signed with a different key, so a debug->release
# swap on the same device needs an uninstall first. Expected, not an error.
adb install -r "$APK"
adb shell am force-stop com.hearqa.karaoke
adb shell am start -n com.hearqa.karaoke/.MainActivity >/dev/null
echo "         installed and launched"
