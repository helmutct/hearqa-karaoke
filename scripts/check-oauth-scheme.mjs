/**
 * OAuth redirect-scheme parity guard.
 *
 * The Android sign-in redirect is declared in TWO places that must agree:
 *
 *   src/lib/webAuth.ts               NATIVE_REDIRECT_URI  (what we ASK Cognito for)
 *   android/.../AndroidManifest.xml  <data android:scheme=…>  (what we CAN receive)
 *
 * Nothing connects them. One is a TypeScript string, the other is XML, and no
 * compiler, linter or test reads both.
 *
 * WHAT THIS EXISTS TO CATCH (found on a real device 2026-08-04):
 *   This app was forked from a sibling HearQA app. The manifest was updated to
 *   `com.hearqa.karaoke://oauthredirect` but the constant still carried the
 *   SOURCE app's scheme. The app compiled, launched, and rendered its sign-in
 *   screen perfectly. Then Google sign-in completed and Android handed the
 *   session to that other app, because it is the one that owns the scheme.
 *   Karaoke could not sign in at all.
 *
 *   The failure is invisible on a phone that has only ONE of the apps: the
 *   redirect just fails. It only misroutes when both are installed — which is
 *   the normal case for a user with more than one HearQA app, and the hardest
 *   case to test. Every future fork inherits the same trap, which is why this
 *   check outlives the app it was written for.
 *
 * Also checks the appId in capacitor.config.ts, since the scheme convention is
 * `<appId>://oauthredirect` and a rename that misses one of the three is the
 * same bug wearing a different hat.
 *
 * Mirrors `check-i18n.mjs` / `check-party-protocol.mjs`: pure Node, no deps,
 * exits 1 naming the offending file.
 */
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');

function read(rel) {
  try {
    return readFileSync(join(app, rel), 'utf8');
  } catch {
    console.error(`[check-oauth-scheme] cannot read ${rel}`);
    process.exit(1);
  }
}

// `const NATIVE_REDIRECT_URI = 'scheme://host';`
const ts = read('src/lib/webAuth.ts');
const tsMatch = ts.match(/const NATIVE_REDIRECT_URI\s*=\s*['"]([^'"]+)['"]/);
if (!tsMatch) {
  console.error('[check-oauth-scheme] no NATIVE_REDIRECT_URI in src/lib/webAuth.ts');
  process.exit(1);
}
const [, redirectUri] = tsMatch;
const uriMatch = redirectUri.match(/^([^:]+):\/\/(.+)$/);
if (!uriMatch) {
  console.error(`[check-oauth-scheme] NATIVE_REDIRECT_URI is not scheme://host: ${redirectUri}`);
  process.exit(1);
}
const [, tsScheme, tsHost] = uriMatch;

// `<data android:scheme="…" android:host="…" />`
const manifest = read('android/app/src/main/AndroidManifest.xml');
const schemes = [...manifest.matchAll(/<data\s+android:scheme="([^"]+)"\s+android:host="([^"]+)"/g)]
  .map(([, scheme, host]) => ({ scheme, host }));

const matched = schemes.some((s) => s.scheme === tsScheme && s.host === tsHost);
if (!matched) {
  console.error('\n[check-oauth-scheme] the redirect we REQUEST cannot be RECEIVED.\n');
  console.error(`  src/lib/webAuth.ts asks Cognito for : ${tsScheme}://${tsHost}`);
  console.error(
    `  AndroidManifest.xml registers       : ${
      schemes.length ? schemes.map((s) => `${s.scheme}://${s.host}`).join(', ') : '(none)'
    }`,
  );
  console.error(
    '\n  Android routes a custom scheme to whichever installed app claims it,',
  );
  console.error('  so a mismatch hands the completed sign-in to a DIFFERENT app.');
  console.error('  Update both files together, then re-run.\n');
  process.exit(1);
}

// The scheme convention is `<appId>://oauthredirect` — a rename that updates
// only two of the three leaves the same misrouting bug.
const cap = read('capacitor.config.ts');
const appIdMatch = cap.match(/appId:\s*['"]([^'"]+)['"]/);
if (appIdMatch && appIdMatch[1] !== tsScheme) {
  console.error('\n[check-oauth-scheme] scheme does not match the Capacitor appId.\n');
  console.error(`  capacitor.config.ts appId : ${appIdMatch[1]}`);
  console.error(`  redirect scheme           : ${tsScheme}`);
  console.error('\n  Convention is `<appId>://oauthredirect`. If this divergence is');
  console.error('  deliberate, update this check to record why.\n');
  process.exit(1);
}

console.log(`[check-oauth-scheme] OK — ${tsScheme}://${tsHost} requested, registered, matches appId`);
