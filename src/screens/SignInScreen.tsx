/**
 * SignInScreen — direct Cognito (via BFF) sign-in for the Web TV build, shown
 * to any browser session that ISN'T a real TV (see `webShell/deviceClass.ts`'s
 * `isRealTv()`): desktop, laptop, tablet, phone. These devices have a real
 * keyboard (even touch ones — a software keyboard is fine for a password,
 * unlike a D-pad), so there's no reason to force the QR/code dance built
 * for remote-control-only Tizen. Same Cognito account as hearqa-website —
 * signing in here and there are interchangeable, not separate accounts, and
 * (since both apps share the `.hearqa.com`-scoped BFF refresh cookie) a
 * session started on one app is already live on the other — see
 * `lib/webAuth.ts`.
 *
 * Pixel-matched to hearqa-website's `UserLoginPage` (same card, copy, colors,
 * spacing, and two-step "choose method → email form" flow) so a user moving
 * between hearqa.com and tv.hearqa.com sees the exact same screen, not two
 * different-looking login experiences for "the same app". Sign-up /
 * forgot-password intentionally link OUT to hearqa.com rather than being
 * reimplemented here — this build has no signup/reset flow of its own.
 */

import { useEffect, useState } from 'react';
import { signInWithEmail, initiateGoogleLogin, type WebAuthError } from '../lib/webAuth';
import { isDeviceClassAmbiguous, setStoredDeviceClass } from '../webShell/deviceClass';
import { Mark } from '../ui/Mark';
import { getLocale, useT } from '../lib/i18n';
import { LOCALES, LOCALE_NAMES, setLocaleManual, type Locale } from '../lib/i18n';

type View = 'choose' | 'email-login';

export function SignInScreen({ onSignedIn, initialError = null }: { onSignedIn: () => void; initialError?: WebAuthError | null }) {
  const t = useT();
  const locale = getLocale();
  const [view, setView] = useState<View>('choose');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  // Seeded from App.tsx when a Google/native OAuth attempt just failed (e.g. the
  // Android app's PKCE session didn't survive the round trip to the system
  // browser and back — see webAuth.ts). Local email/password errors below
  // still overwrite it via `setError` as normal.
  const [error, setError] = useState<WebAuthError | null>(initialError);
  const showPairInstead = isDeviceClassAmbiguous();

  // The Android system-browser round trip for Google login can take a while
  // (typing credentials, 2FA…) without ever unmounting this screen — the
  // WebView is only backgrounded, not destroyed. So a failure delivered via
  // App.tsx's `appUrlOpen` listener arrives as a PROP CHANGE on an already-
  // mounted instance, not a fresh mount — `useState(initialError)` alone
  // would miss it (initial value is only read once). Sync it explicitly, and
  // clear the stuck "Signing in…" state the click handler set below.
  useEffect(() => {
    if (initialError) { setError(initialError); setGoogleLoading(false); }
  }, [initialError]);

  function switchView(next: View) {
    setError(null);
    setView(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password || submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await signInWithEmail(email, password);
    setSubmitting(false);
    if (res.success) onSignedIn();
    else setError(res.error);
  }

  function pairInstead() {
    setStoredDeviceClass('tv');
    window.location.reload();
  }

  const hearqaUrl = (path: string) => `https://hearqa.com/${locale}${path}`;

  return (
    <div style={pageWrap}>
      <div style={cardOuter}>
        <div style={card}>
          <div style={logoRow}>
            <Mark size={40} />
            <span style={wordmark}>
              <span style={wordmarkHear}>Hear</span>
              <span style={wordmarkQA}>QA</span>
            </span>
          </div>

          {view === 'choose' && (
            <>
              <h1 style={heading}>{t('signin.title')}</h1>
              <p style={{ ...subhead, marginBottom: 32 }}>{t('signin.subtitle')}</p>
            </>
          )}
          {view === 'email-login' && (
            <>
              <h1 style={heading}>{t('signin.emailLoginTitle')}</h1>
              <p style={{ ...subhead, marginBottom: 24 }}>{t('signin.emailLoginSubtitle')}</p>
            </>
          )}

          {error && (
            <div style={errorBox}>
              <p style={errorBoxText}>
                {error.code === 'invalid_credentials' ? t('signin.errorInvalid') : t('signin.errorGeneric')}
              </p>
            </div>
          )}

          {view === 'choose' && (
            <>
              <button
                type="button"
                style={{ ...btnPrimary, opacity: googleLoading ? 0.7 : 1 }}
                disabled={googleLoading}
                onClick={() => { setGoogleLoading(true); void initiateGoogleLogin(); }}
              >
                <GoogleIcon size={20} />
                {googleLoading ? t('signin.submitting') : t('signin.google')}
              </button>

              <div style={divider}>
                <div style={hline} />
                <span style={dividerText}>{t('signin.divider')}</span>
                <div style={hline} />
              </div>

              <button type="button" style={btnSecondary} onClick={() => switchView('email-login')}>
                {t('signin.signInWithEmail')}
              </button>

              <p style={noAccountText}>
                {t('signin.noAccount')}{' '}
                <a href={hearqaUrl('/portal/login?view=signup')} style={inlineLink}>
                  {t('signin.signUp')}
                </a>
              </p>
            </>
          )}

          {view === 'email-login' && (
            <form onSubmit={submit} style={form}>
              <div style={field}>
                <label style={fieldLabel}>{t('signin.emailLabel')}</label>
                <input
                  type="email" autoComplete="email" value={email}
                  onChange={(e) => setEmail(e.target.value)} style={input}
                  disabled={submitting} required
                />
              </div>
              <div style={field}>
                <label style={fieldLabel}>{t('signin.passwordLabel')}</label>
                <div style={passwordWrap}>
                  <input
                    type={passwordVisible ? 'text' : 'password'}
                    autoComplete="current-password" value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    style={{ ...input, paddingRight: 40 }}
                    disabled={submitting} required
                  />
                  <button
                    type="button"
                    style={eyeButton}
                    tabIndex={-1}
                    aria-label={passwordVisible ? t('signin.hidePassword') : t('signin.showPassword')}
                    onClick={() => setPasswordVisible((v) => !v)}
                  >
                    <EyeIcon visible={passwordVisible} />
                  </button>
                </div>
              </div>

              <button type="submit" style={{ ...btnPrimary, opacity: submitting ? 0.7 : 1 }} disabled={submitting}>
                {submitting ? t('signin.submitting') : t('signin.submit')}
              </button>

              <div style={loginLinksRow}>
                <a href={hearqaUrl('/portal/login')} style={smallLink}>{t('signin.forgotPassword')}</a>
                <a href={hearqaUrl('/portal/login?view=signup')} style={smallLink}>{t('signin.signUp')}</a>
              </div>

              <button type="button" style={backButton} onClick={() => switchView('choose')}>
                ← {t('signin.backToChoice')}
              </button>
            </form>
          )}

          {showPairInstead && (
            <button type="button" style={pairInsteadButton} onClick={pairInstead}>
              {t('signin.pairInstead')}
            </button>
          )}

          <p style={legalText}>
            {t('signin.legalConsent')}{' '}
            <a href={hearqaUrl('/terms/')} target="_blank" rel="noopener noreferrer" style={legalLink}>
              {t('signin.termsOfService')}
            </a>{' '}
            {t('signin.and')}{' '}
            <a href={hearqaUrl('/privacy/')} target="_blank" rel="noopener noreferrer" style={legalLink}>
              {t('signin.privacyPolicy')}
            </a>.
          </p>
        </div>

        <div style={langRow}>
          <select
            value={locale}
            onChange={(e) => setLocaleManual(e.target.value as Locale)}
            aria-label={t('set.language')}
            style={langSelect}
          >
            {LOCALES.map((code) => (
              <option key={code} value={code}>{LOCALE_NAMES[code]}</option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

function GoogleIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    // Eye-slash (currently visible — click to hide)
    <svg width={16} height={16} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
    </svg>
  ) : (
    // Eye (currently hidden — click to show)
    <svg width={16} height={16} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
    </svg>
  );
}

/* ---- styles — pixel-matched to hearqa-website's card/btn-primary/btn-
   secondary/input Tailwind classes (surface-base #09090B, surface-primary
   #111113, surface-secondary #1A1A1E, border-subtle #1E1E22, border-medium
   #2A2A2E, accent-primary #3B82F6, accent-cta #2563EB, accent-error #F87171) ---- */
const FONT = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const pageWrap: React.CSSProperties = {
  position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
  background: '#09090B', color: '#fff', display: 'flex', alignItems: 'center',
  justifyContent: 'center', padding: '24px 16px', overflowY: 'auto',
  fontFamily: FONT,
};
const cardOuter: React.CSSProperties = { width: '100%', maxWidth: 384 };
const card: React.CSSProperties = {
  borderRadius: 16, border: '1px solid #1E1E22', background: '#111113',
  padding: 24, textAlign: 'center',
};
const logoRow: React.CSSProperties = {
  marginBottom: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
};
const wordmark: React.CSSProperties = { fontSize: 24, lineHeight: 1 };
const wordmarkHear: React.CSSProperties = { fontWeight: 500, color: '#fff' };
const wordmarkQA: React.CSSProperties = { fontWeight: 700, color: '#3B82F6' };
const heading: React.CSSProperties = { fontSize: 20, fontWeight: 600, margin: '0 0 4px', color: '#fff' };
const subhead: React.CSSProperties = { fontSize: 14, color: '#9CA3AF', margin: 0 };
const form: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12, textAlign: 'left' };
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column' };
const fieldLabel: React.CSSProperties = { marginBottom: 4, fontSize: 12, fontWeight: 500, color: '#D1D5DB' };
const input: React.CSSProperties = {
  width: '100%', borderRadius: 8, border: '1px solid #1E1E22', background: '#1A1A1E',
  padding: '10px 12px', fontSize: 16, color: '#fff', fontFamily: 'inherit', outline: 'none',
  boxSizing: 'border-box',
};
const passwordWrap: React.CSSProperties = { position: 'relative' };
const eyeButton: React.CSSProperties = {
  position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  minWidth: 40, minHeight: 40, background: 'none', border: 'none', cursor: 'pointer',
  color: '#9CA3AF',
};
const btnPrimary: React.CSSProperties = {
  width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
  borderRadius: 12, background: '#2563EB', border: 'none', padding: '12px 24px',
  fontSize: 16, fontWeight: 600, color: '#fff', cursor: 'pointer', fontFamily: 'inherit',
};
const btnSecondary: React.CSSProperties = {
  width: '100%', borderRadius: 12, border: '1px solid #2A2A2E', background: '#1A1A1E',
  padding: '12px 24px', fontSize: 16, fontWeight: 600, color: '#E5E7EB', cursor: 'pointer',
  fontFamily: 'inherit',
};
const divider: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, margin: '24px 0' };
const hline: React.CSSProperties = { height: 1, flex: 1, background: '#1E1E22' };
const dividerText: React.CSSProperties = { fontSize: 12, color: '#9CA3AF' };
const noAccountText: React.CSSProperties = { marginTop: 24, fontSize: 14, color: '#9CA3AF' };
const inlineLink: React.CSSProperties = { color: '#3B82F6', textDecoration: 'none' };
const loginLinksRow: React.CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8, fontSize: 12,
};
const smallLink: React.CSSProperties = { color: '#9CA3AF', textDecoration: 'none' };
const backButton: React.CSSProperties = {
  width: '100%', paddingTop: 8, fontSize: 12, color: '#9CA3AF', background: 'none', border: 'none',
  cursor: 'pointer', fontFamily: 'inherit',
};
const errorBox: React.CSSProperties = {
  marginBottom: 16, borderRadius: 8, border: '1px solid rgba(248,113,113,0.3)',
  background: 'rgba(248,113,113,0.1)', padding: '12px', textAlign: 'left',
};
const errorBoxText: React.CSSProperties = { margin: 0, fontSize: 14, color: '#F87171', lineHeight: 1.5 };
const pairInsteadButton: React.CSSProperties = {
  fontSize: 12, color: '#8b93a8', marginTop: 20, background: 'none', border: 'none',
  cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline', textUnderlineOffset: 4,
  display: 'block', width: '100%',
};
const legalText: React.CSSProperties = {
  marginTop: 24, textAlign: 'center', fontSize: 11, lineHeight: 1.5, color: '#9CA3AF',
};
const legalLink: React.CSSProperties = { color: '#9CA3AF', textDecoration: 'underline' };
const langRow: React.CSSProperties = { marginTop: 16, display: 'flex', justifyContent: 'center' };
const langSelect: React.CSSProperties = {
  borderRadius: 8, border: '1px solid #1E1E22', background: '#111113', padding: '6px 12px',
  fontSize: 14, color: '#D1D5DB', outline: 'none', fontFamily: 'inherit',
};
