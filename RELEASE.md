# Releasing hearqa-karaoke (Android)

The karaoke stage ships as a sideloaded APK, not a Play Store listing. It runs
on Android TV / Google TV (leanback launcher) and on phones/tablets.

---

## The keystore IS the app's identity

Android refuses to install an update signed by a different key. So:

- **Leaking it** lets someone ship a malicious update to every install.
- **Losing it** strands every install with no upgrade path — the only recovery
  is a new package name, which means everyone reinstalls from scratch.

| | |
|---|---|
| Keystore | `android/app/hearqa-karaoke-release.jks` (gitignored, mode `0600`) |
| Password | `android/keystore.properties` (gitignored, mode `0600`) |
| Alias | `hearqa-karaoke` |
| Key | 4096-bit RSA, `SHA384withRSA`, 10,000 days |
| DN | `CN=HearQA Karaoke, OU=HearQA, O=HearQA, L=Lisboa, C=PT` |
| Backup | AWS Secrets Manager — `hearqa/android-karaoke-keystore` |

This is a **different key from `hearqa-tv`'s and `hearqa-music`'s**. Three apps,
three identities; never reuse one across apps.

The secret's *container* is declared in Terraform
(`hearqa-terraform/main.tf`, `aws_secretsmanager_secret.android_karaoke_keystore`)
so the resource is IaC-managed, but the *value* is seeded by CLI and
deliberately never enters Terraform state.

> `hearqa/android-tv-keystore` and `hearqa/android-music-keystore` have **no**
> Terraform representation — they were created purely by CLI. That is history,
> not the pattern to copy.

### Restore on a new machine

```bash
cd hearqa-karaoke/android
AWS_PROFILE=techrocks aws secretsmanager get-secret-value --region us-east-1 \
  --secret-id hearqa/android-karaoke-keystore --query SecretString --output text \
| python3 -c "
import base64, json, sys
d = json.load(sys.stdin)
open('app/hearqa-karaoke-release.jks','wb').write(base64.b64decode(d['keystoreBase64']))
open('keystore.properties','w').write('HEARQA_KARAOKE_KEYSTORE_PASSWORD=' + d['password'] + '\n')
"
chmod 600 app/hearqa-karaoke-release.jks keystore.properties
```

**Restore, never regenerate.** A new key is a new app to Android.

---

## Build

```bash
cd hearqa-karaoke
bash scripts/deploy-android.sh --release              # build, verify, install
bash scripts/deploy-android.sh --release --no-install # build + verify only
```

The script runs the whole chain — `build:web` → `cap sync` → `assembleRelease` —
and refuses to continue if:

- `keystore.properties` is missing (otherwise Gradle silently emits
  `app-release-unsigned.apk`, which Android will not install);
- the synced web assets are older than `src/` (a stale bundle once shipped an
  APK that rendered raw i18n keys on every screen);
- the APK is not signed with `CN=HearQA Karaoke`.

Manual equivalent:

```bash
npm run build:web && npx cap sync android
cd android
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools \
ANDROID_SDK_ROOT=/opt/homebrew/share/android-commandlinetools \
  ./gradlew :app:clean :app:assembleRelease
# -> app/build/outputs/apk/release/app-release.apk
```

`clean` matters: a previous keyless build leaves `app-release-unsigned.apk` in
the same directory, and verifying the wrong file is an easy mistake.

**Toolchain:** Gradle 9.6.1 / AGP 9.3.0, aligned with `hearqa-tv` and
`hearqa-music`. Builds on **JDK 21 or 25** — the "cannot parse class-file major
version 69" problem that pins other builds to 21 comes from the Kotlin plugin,
and this app has no Kotlin sources.

---

## Verify before publishing

```bash
cd hearqa-karaoke/android
APK=app/build/outputs/apk/release/app-release.apk
BT=/opt/homebrew/share/android-commandlinetools/build-tools/36.0.0

# 1. Signed with the RELEASE key
"$BT"/apksigner verify --print-certs "$APK"
#    expect CN=HearQA Karaoke …    NOT CN=Android Debug

# 2. Installable on a TV, not just phones
"$BT"/aapt2 dump badging "$APK" | grep -E "^package:|leanback-launchable|not-required"
#    expect com.hearqa.karaoke, leanback-launchable-activity,
#           and BOTH touchscreen + leanback as uses-feature-not-required

# 3. The OAuth redirect scheme survived release packaging
"$BT"/aapt2 dump xmltree "$APK" --file AndroidManifest.xml | grep -A2 'scheme'
#    expect com.hearqa.karaoke — a mismatch here silently hands sign-in to
#    whichever app owns the scheme, which broke karaoke login entirely once
```

**On v2-only signing:** `apksigner` reports `v2: true`, `v1/v3: false`. That is
correct and matches tv and music. v1 (JAR signing) is only needed below API 24
and `minSdk` is 24; v3 exists for key rotation, which a single-key app has no
use for.

Then on a device: boot it (there must be **no white flash** — see below), sign
in with Google, and run one full party: enqueue from a phone, autoplay, synced
lyrics, skip.

---

## Publish

`download/` is currently **empty** — neither tv nor music has ever published, so
karaoke would be the first.

```bash
VER=$(grep -E "^\s+versionName" android/app/build.gradle | head -1 | sed 's/.*"\(.*\)".*/\1/')
APK=android/app/build/outputs/apk/release/app-release.apk

AWS_PROFILE=techrocks aws s3 cp "$APK" "s3://hearqa-website/download/karaoke-${VER}.apk" \
  --content-type application/vnd.android.package-archive \
  --cache-control "public, max-age=31536000, immutable" --region us-east-1

AWS_PROFILE=techrocks aws cloudfront create-invalidation \
  --distribution-id ES2KT7UKJ2CDQ --paths "/download/*"
```

**Verify at the edge — a 200 proves nothing.** CloudFront maps `NoSuchKey` to
`/index.html`, so a missing APK returns 200 with an HTML body:

```bash
curl -sI "https://hearqa.com/download/karaoke-${VER}.apk" | grep -iE "content-type|content-length"
# expect application/vnd.android.package-archive and ~3.4 MB
# NOT     text/html and ~4 KB
```

---

## Versioning

Bump **both** `versionCode` and `versionName` in `android/app/build.gradle`
before every release. A duplicate `versionCode` is rejected by any store, and a
sideloader cannot tell two builds apart without a changed `versionName`.

> `package.json` says `0.1.0` while the APK says `1.0`. `hearqa-tv` and
> `hearqa-music` drift the same way — the npm version is not the app version.
> Do not "fix" one to match the other.

---

## The splash screen

Capacitor's stock splash bitmap is **pure `#ffffff`** and was byte-identical
across all three apps — none was ever branded. Against the web app's `#09090b`
background, every cold start flashed white. That was reported as "the TV app
opening before karaoke"; it was never another app.

Now: `AppTheme.NoActionBarLaunch` uses the androidx `Theme.SplashScreen`
attributes with `@color/splashBackground` (`#09090b`, matching
`capacitor.config.ts`) and a single vector mark, so one asset covers every
density and there is no visible transition into the first paint. The 11 stock
PNGs are deleted.

`MainActivity` calls `SplashScreen.installSplashScreen(this)` **before**
`super.onCreate()`. Without it those attributes apply only on API 31+; the
core-splashscreen backport that covers API 24–30 never runs.

Regenerate icons (not splash — that is a vector now) with `npm run build:icons`.
It is deliberately NOT part of `build:web`: it writes into `res/` and
`public-web/`, which would produce spurious diffs on every build.
