/**
 * PairScreen — the TV sign-in / device-activation screen, in the pattern the big
 * TV apps use (YouTube "link with a code", Netflix/Spotify activation). The two
 * ways to connect are shown as two equal cards with a clear "or" between them:
 *
 *     [ Enter a code ]      or      [ Scan to connect ]
 *      go to URL + code               QR (deep-links the
 *                                     phone with code filled)
 *
 * A shared "waiting for approval" line sits below — the screen auto-advances the
 * moment the phone approves, so nothing here needs the remote. Back exits via the
 * global escape hatch.
 *
 * On the WEB build (this same screen also runs in a plain browser on a phone,
 * tablet, or desktop — not just a real Tizen TV with no keyboard/camera), the
 * two methods above still make sense as a *fallback* — but scanning a QR code
 * with the very device that's already showing it is a UX dead end. So the web
 * build leads with a third, primary option: open the approval page directly in
 * a new tab of THIS browser. `pair.qr` is already a plain, loggable-in URL
 * (`/portal/link-tv?code=…`) — no camera needed, and `pairPollUntilApproved`
 * doesn't care whether the code got approved by a second device or a second tab
 * on the same one.
 */

import { useState } from 'react';
import type { PairStart } from '../lib/auth';
import { QrCode } from '../ui/QrCode';
import { Wordmark } from '../ui/Mark';
import { fontFluid, gap } from '../ui/tokens';
import { useT } from '../lib/i18n';
import { hasPrecisePointer, isBrowserWeb, isRealTv, isTouchMobile } from '../webShell/deviceClass';

// This screen is built TV/desktop-first (two 460px side-by-side cards + a
// vertical "or" divider) — genuinely broken on a phone: root padding alone
// (56/80px) plus two fixed-460px cards side by side is 1000px+, nowhere near
// a ~375px viewport. FLUID stacks the cards, widens them to fill, and
// switches the divider to a horizontal line (matches the app's other
// touch-first layouts).
const FLUID = isTouchMobile();

function prettyUrl(u: string): string {
  return u.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function PairScreen({ pair, error }: { pair: PairStart | null; error: string | null }) {
  const t = useT();
  const step1 = pair ? t('pair.step1').split('{url}') : [];
  // A real TV (Tizen always, or a genuine Android TV/Google TV box — see
  // `isBrowserWeb()`'s doc comment for why a bare build-time `IS_WEB` check
  // can't tell these apart from a phone/desktop browser) has no browser tab
  // to "continue in" at all — offering that button there is not just noise,
  // it's a nonsensical, broken-looking extra affordance a remote can't
  // meaningfully act on (found 2026-07-22: a friend's real Android TV showed
  // exactly this "Connect this TV… " screen with a stray button instead of
  // going straight to the QR/code cards Tizen shows). Real TVs always go
  // straight to the QR+code methods, uncollapsed, matching Tizen.
  const isTv = isRealTv();
  // A mouse/trackpad device (real desktop/laptop) already has the single best
  // option — "Continue on this device" — so the code+QR fallback is pure
  // noise for that pointer type (it will never actually need "another
  // device": it IS the primary device). Computed once; pointer capability
  // doesn't change mid-session. Collapsed by default, but still one click
  // away — some desktop users DO want to approve from their phone instead.
  const [showOtherDevice, setShowOtherDevice] = useState(() => isTv || !(isBrowserWeb() && hasPrecisePointer()));
  return (
    <div style={root}>
      <style>{KEYFRAMES}</style>

      {/* Brand */}
      <div className="hq-gx" style={brandRow}>
        <Wordmark size={32} withMark markSize={46} />
      </div>

      <div style={center}>
        <h1 style={heading}>{t('pair.title')}</h1>
        <p style={subhead}>{t('pair.subtitle')}</p>

        {pair ? (
          <>
            {isBrowserWeb() && (
              <div style={continueWrap}>
                <button
                  type="button"
                  style={continueButton}
                  // Same-window navigation, NOT `window.open(..., '_blank')` — on
                  // the Android app, `_blank`/a new tab is thrown to the OS's
                  // system browser, which has a separate cookie jar from this
                  // WebView: the user arrives on hearqa.com logged OUT, even
                  // though the app they just left is logged in, and the pairing
                  // they came to finish cannot complete. Today's
                  // routing never actually reaches this branch on Android (see
                  // `isBrowserWeb()`'s doc — PairScreen only mounts when
                  // `isRealTv()` is true, where `isBrowserWeb()` is always
                  // false), but fixed anyway so this doesn't silently become a
                  // live regression if that routing ever changes.
                  onClick={() => window.location.assign(pair.qr)}
                >
                  {t('pair.continueHere')}
                </button>
                {showOtherDevice ? (
                  <div style={orOtherDeviceText}>{t('pair.orOtherDevice')}</div>
                ) : (
                  <button
                    type="button"
                    style={orOtherDeviceButton}
                    onClick={() => setShowOtherDevice(true)}
                  >
                    {t('pair.orOtherDevice')}
                  </button>
                )}
              </div>
            )}

            {showOtherDevice && (
            <div style={methodsRow}>
              {/* Method 1 — type the code */}
              <div style={card}>
                <div style={cardTitle}>{t('pair.enterTitle')}</div>
                <p style={instr}>
                  {step1[0]}
                  <b style={{ color: '#60a5fa' }}>{prettyUrl(pair.verification_uri)}</b>
                  {step1[1] ?? ''}
                </p>
                <div style={codeLabel}>{t('pair.codeLabel')}</div>
                <div style={codePill}>{pair.user_code}</div>
                <p style={hint}>{t('pair.step2')}</p>
              </div>

              {/* OR divider */}
              <div style={orWrap}>
                <div style={vline} />
                <div style={orChip}>{t('pair.or')}</div>
                <div style={vline} />
              </div>

              {/* Method 2 — scan the QR */}
              <div style={card}>
                <div style={cardTitle}>{t('pair.scanTitle')}</div>
                <div style={qrCard}>
                  <QrCode value={pair.qr} size={300} />
                </div>
                <p style={hint}>{t('pair.scan')}</p>
              </div>
            </div>
            )}

            <div style={waiting}>
              <span style={dot} />
              <span style={{ ...dot, animationDelay: '0.2s' }} />
              <span style={{ ...dot, animationDelay: '0.4s' }} />
              <span style={{ marginLeft: 12 }}>{t('pair.waiting')}</span>
            </div>
          </>
        ) : (
          <p style={{ ...subhead, marginTop: 40 }}>{t('pair.starting')}</p>
        )}

        {error && <p style={errorText}>{error}</p>}
      </div>

      <div style={footer}>{t('pair.footer')}</div>
    </div>
  );
}

/* ---- styles ---- */
const root: React.CSSProperties = {
  position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
  padding: FLUID ? '32px 20px' : '56px 80px', overflowY: FLUID ? 'auto' : undefined,
  background: 'radial-gradient(1200px 760px at 50% 4%, rgba(59,130,246,0.14), #09090b 58%)',
  color: '#fff', display: 'flex', flexDirection: 'column',
  fontFamily: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};
const brandRow: React.CSSProperties = { ...gap(14), display: 'flex', alignItems: 'center' };
const center: React.CSSProperties = {
  flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', textAlign: 'center', width: '100%',
};
const heading: React.CSSProperties = { fontSize: FLUID ? fontFluid.h1 : 56, fontWeight: 800, margin: '0 0 10px', lineHeight: 1.05 };
const subhead: React.CSSProperties = { fontSize: FLUID ? fontFluid.body : 25, lineHeight: 1.4, color: '#aab2c5', margin: '0 0 44px' };
// Two 460px cards side-by-side (900px+) never fits a phone — stack them and
// let each fill the available width instead.
const methodsRow: React.CSSProperties = {
  display: 'flex', alignItems: FLUID ? 'stretch' : 'stretch', justifyContent: 'center',
  flexDirection: FLUID ? 'column' : 'row', width: '100%', maxWidth: FLUID ? 420 : undefined,
};
const continueWrap: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 36, width: '100%',
};
const continueButton: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.title : 24, fontWeight: 700, color: '#fff', background: '#3b82f6', border: 'none',
  borderRadius: 16, padding: FLUID ? '18px 32px' : '20px 48px', cursor: 'pointer', fontFamily: 'inherit',
  width: FLUID ? '100%' : undefined, maxWidth: FLUID ? 340 : undefined,
};
const orOtherDeviceText: React.CSSProperties = {
  fontSize: 18, color: '#6b7488', marginTop: 16,
};
const orOtherDeviceButton: React.CSSProperties = {
  fontSize: 18, color: '#8b93a8', marginTop: 16, background: 'none', border: 'none',
  cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline',
  textUnderlineOffset: 4,
};
const card: React.CSSProperties = {
  width: FLUID ? '100%' : 460, display: 'flex', flexDirection: 'column', alignItems: 'center',
  padding: FLUID ? '24px 20px' : '32px 36px', background: 'rgba(255,255,255,0.03)',
  border: '1px solid #20283c', borderRadius: 24, boxSizing: 'border-box',
};
const cardTitle: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.label : 22, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 2,
  color: '#8b93a7', marginBottom: 22,
};
const instr: React.CSSProperties = { fontSize: FLUID ? fontFluid.body : 26, color: '#e7ebf5', margin: '0 0 22px', lineHeight: 1.35 };
const codeLabel: React.CSSProperties = { fontSize: 17, textTransform: 'uppercase', letterSpacing: 3, color: '#8b93a7', marginBottom: 8 };
const codePill: React.CSSProperties = {
  fontSize: FLUID ? fontFluid.h1 : 64, fontWeight: 800, letterSpacing: FLUID ? 6 : 12,
  padding: '12px 28px', borderRadius: 16, background: '#11151f',
  border: '2px solid #2b3550', color: '#fff', fontVariantNumeric: 'tabular-nums',
};
const hint: React.CSSProperties = { fontSize: FLUID ? fontFluid.label : 20, color: '#9aa3b8', margin: '18px 0 0' };
// A vertical "or" line only makes sense between side-by-side cards — once
// stacked (FLUID), it flips to a horizontal divider running the card's width.
const orWrap: React.CSSProperties = {
  display: 'flex', flexDirection: FLUID ? 'row' : 'column', alignItems: 'center', justifyContent: 'center',
  padding: FLUID ? '20px 0' : '0 28px', alignSelf: 'stretch',
};
const vline: React.CSSProperties = FLUID
  ? { height: 2, flex: 1, background: 'linear-gradient(to right, #20283c, #2b3550)' }
  : { width: 2, flex: 1, background: 'linear-gradient(#20283c, #2b3550)' };
const orChip: React.CSSProperties = {
  margin: FLUID ? '0 14px' : '14px 0', width: 56, height: 56, borderRadius: 999, flexShrink: 0,
  background: '#161b2e', border: '1px solid #2b3550', color: '#aab2c5',
  fontSize: 22, fontWeight: 700, display: 'grid', placeItems: 'center', textTransform: 'lowercase',
};
const qrCard: React.CSSProperties = {
  background: '#fff', padding: FLUID ? 16 : 22, borderRadius: 20, boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
};
const waiting: React.CSSProperties = { display: 'flex', alignItems: 'center', fontSize: FLUID ? fontFluid.label : 22, color: '#9aa3b8', marginTop: 40 };
const dot: React.CSSProperties = {
  width: 10, height: 10, borderRadius: 999, background: '#3b82f6', marginRight: 6,
  display: 'inline-block', animation: 'hq-pulse 1.2s ease-in-out infinite',
};
const errorText: React.CSSProperties = { color: '#ff8a8a', fontSize: FLUID ? fontFluid.label : 22, marginTop: 24 };
const footer: React.CSSProperties = { fontSize: 18, color: '#6b7488', textAlign: 'center', marginTop: 8 };

const KEYFRAMES = `@keyframes hq-pulse { 0%, 100% { opacity: 0.25; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1); } }`;
