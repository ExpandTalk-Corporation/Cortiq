// Prompt for an AI-built site (Claude, Lovable, Bolt, v0 …), spec 2026-12-04 "AI-built sites: the contract".
// The AI tool pastes the dashboard snippet unchanged; it never writes its own loader or copies the tracker.
import type { ConsentSetup } from './snippetTemplate';

export interface AiInstallPromptOptions {
  /** The snippet exactly as the Setup tab shows it. */
  snippet: string;
  consentSetup: ConsentSetup;
  /** Origin that serves cortiq.js and the banner. */
  scriptOrigin: string;
  /** Edge Function base URL the tracker posts to. */
  apiBase: string;
}

// The sessionStorage keys the tracker writes (public/spa-tracking.js); a test keeps this list in step.
export const TRACKER_SESSION_KEYS = ['cortiq_session_id', 'cortiq_session_expires', 'cortiq_click_ids', '_ciq_adp'];

const origin = (url: string) => {
  try { return new URL(url).origin; } catch { return url; }
};

export function buildAiInstallPrompt(o: AiInstallPromptOptions): string {
  const lines = [
    'Add CortIQ analytics to this site. Follow these rules exactly.',
    '',
    '1. Paste the snippet below unchanged into the root layout, just before </body>, so it is on every page.',
    '   Do not rewrite it, split it, bundle it, write your own loader or copy cortiq.js into the project.',
  ];
  if (o.consentSetup === 'own-cmp') {
    lines.push(
      '',
      '2. This site has its own cookie banner. When the visitor accepts or changes their choice, do both:',
      '   localStorage.setItem(\'site_cookie_consent\', JSON.stringify({',
      '     analytics: <true|false>, marketing: <true|false>,',
      '     policyVersion: \'<privacy policy version, e.g. 1>\',',
      '     expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),',
      '   }));',
      '   window.dispatchEvent(new CustomEvent(\'siteConsentUpdated\', { detail: { analytics: <true|false>, marketing: <true|false> } }));',
      '   If the site uses Cookiebot or sends Google Consent Mode v2 updates, CortIQ reads those instead and this step is not needed.',
      '',
      `3. When the visitor withdraws consent: remove ${TRACKER_SESSION_KEYS.map((k) => `'${k}'`).join(', ')} from sessionStorage,`,
      '   update site_cookie_consent as above, then reload the page.',
    );
  } else if (o.consentSetup === 'cortiq-banner') {
    lines.push(
      '',
      '2. The snippet includes the CortIQ cookie banner. Do not add another banner for analytics, and remove any',
      '   existing banner that asks for the same thing.',
    );
  } else {
    lines.push(
      '',
      '2. This snippet counts aggregate page views only: no cookies, no storage, no banner needed for it.',
    );
  }
  lines.push(
    '',
    `4. If the site sends a Content-Security-Policy (meta tag, headers file, middleware or host config): add ${origin(o.scriptOrigin)}`,
    `   to script-src and ${origin(o.apiBase)} to connect-src. Keep everything else in the policy as it is.`,
    '',
    '5. When done, list every file you changed.',
    '',
    'Snippet:',
    '',
    o.snippet,
  );
  return lines.join('\n');
}
