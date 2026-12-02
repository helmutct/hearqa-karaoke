/** The HearQA "H" mark — white H + sound-wave arcs on the brand-blue rounded
 *  square (identical to the web app's logo). Used across nav, pairing, settings. */
import { color, gap } from './tokens';

export function Mark({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="none" aria-hidden>
      <rect width="512" height="512" rx="112" fill={color.accent} />
      <rect x="76" y="112" width="56" height="288" rx="28" fill="white" />
      <rect x="212" y="112" width="56" height="288" rx="28" fill="white" />
      <rect x="132" y="228" width="80" height="56" rx="28" fill="white" />
      <path d="M296 192a68 68 0 0 1 0 128" stroke="white" strokeWidth="32" strokeLinecap="round" fill="none" />
      <path d="M320 152a104 104 0 0 1 0 208" stroke="white" strokeWidth="26" strokeLinecap="round" fill="none" opacity="0.5" />
    </svg>
  );
}

/** The "HearQA" wordmark — "Hear" medium-white + "QA" bold-accent (Inter). */
export function Wordmark({ size = 30, withMark = false, markSize }: {
  size?: number; withMark?: boolean; markSize?: number;
}) {
  return (
    <span className="hq-gx" style={{ ...gap(12), display: 'inline-flex', alignItems: 'center' }}>
      {withMark && <Mark size={markSize ?? Math.round(size * 1.3)} />}
      <span style={{ fontSize: size, letterSpacing: -0.5, lineHeight: 1 }}>
        <span style={{ fontWeight: 500, color: color.text }}>Hear</span>
        <span style={{ fontWeight: 700, color: color.accent }}>QA</span>
      </span>
    </span>
  );
}
