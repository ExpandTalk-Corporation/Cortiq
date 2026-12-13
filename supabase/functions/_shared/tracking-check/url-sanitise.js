// Sanitises URLs and free text before Tracking Check evidence leaves the browser probe or is stored
// (spec 2026-12-02 §4.5, §11, AC16). makeSanitiser() is serialised with toString() into the probe source,
// so it must not reference anything outside its own body.
export function makeSanitiser() {
  const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+/gi;
  const FILE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'ico', 'css', 'js', 'json', 'pdf', 'html', 'php']);
  const SERVICE_ACCOUNT = /(^|\.)gserviceaccount\.com$/i;
  const SIGNED_URL_CREDENTIAL = /^x-(goog|amz)-credential$/i;
  const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|\d{9,}|[A-Za-z0-9_-]{32,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/i;
  const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
  const OPAQUE_ID_CHARS = /^[a-z0-9_.-]+$/i;
  const SENSITIVE_NAMES = 'token|session|sess|sid|key|secret|auth|password|passwd|cookie|jwt';
  const BEARER = /\bBearer\s+[^\s;,&]+/gi;
  const SENSITIVE_COLON = new RegExp(
    `\\b(${SENSITIVE_NAMES})\\b(\\s*:\\s*)(?!\\b(?:${SENSITIVE_NAMES})\\b\\s*[:=])[^\\s;,&]+`, 'gi');
  const SENSITIVE_EQUALS = new RegExp(`\\b(${SENSITIVE_NAMES})\\b(\\s*=\\s*)[^\\s;,&]+`, 'gi');
  const JWT_STANDALONE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
  // Values the assessors and vendor matchers read. Anything else is masked.
  const KEEP = {
    id: /^(G|GT|AW|DC|GTM|UA)-[A-Z0-9-]{4,24}$/i,
    tid: /^(G|GT|AW|DC|UA)-[A-Z0-9-]{4,24}$/i,
    gcs: /^G[0-9]{3}$/, gcd: /^[0-9a-z.]{1,48}$/i, npa: /^[01]$/, dma: /^[01]$/, dma_cps: /^[a-z-]{0,16}$/i,
    v: /^\d{1,2}$/, en: /^[a-z0-9_]{1,40}$/i,
  };
  // Must equal TRACKING_TEST_VALUES in types.ts (test-enforced): synthetic values CortIQ adds itself.
  const TEST = { utm_source: 'cortiq_check', utm_medium: 'test', utm_campaign: 'tracking_check', gclid: 'TC_GCLID_TEST',
    gbraid: 'TC_GBRAID_TEST', wbraid: 'TC_WBRAID_TEST', fbclid: 'TC_FBCLID_TEST', msclkid: 'TC_MSCLKID_TEST', _gl: '1*tc*test' };

  function decodeDeep(v) {
    let s = v;
    for (let i = 0; i < 3; i++) {
      let next = s;
      try { next = decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { break; }
      if (next === s) break;
      s = next;
    }
    return s;
  }

  function containsEmail(value) {
    const s = decodeDeep(value);
    for (const m of s.matchAll(EMAIL)) {
      // Not credentials in "https://key@host", and file extensions are not TLDs ("logo@2x.png").
      if (m.index && /[/:]/.test(s[m.index - 1])) continue;
      const domain = m[0].split('@')[1].replace(/\.+$/, '');
      if (SERVICE_ACCOUNT.test(domain)) continue;
      const labels = domain.split('.');
      const tld = labels[labels.length - 1].toLowerCase();
      if (labels.length >= 2 && labels.every(Boolean) && /^[a-z]{2,24}$/.test(tld) && !FILE_EXT.has(tld)) return true;
    }
    return false;
  }

  function segment(seg) {
    if (!seg) return seg;
    const d = decodeDeep(seg);
    if (containsEmail(d)) return '~email';
    if (ID_SEGMENT.test(d)) return ':id';
    // An email immediately followed by a real file extension isn't caught by containsEmail above (the extension
    // reads as the apparent TLD, e.g. "anna@example.se.json"); re-check with that trailing extension removed.
    const extAt = d.lastIndexOf('.');
    if (extAt > 0 && FILE_EXT.has(d.slice(extAt + 1).toLowerCase()) && containsEmail(d.slice(0, extAt))) return '~email';
    // A dotted segment can still be a public, identical-for-every-visitor filename ("jquery-3.7.1.min.js") or an
    // opaque id with a real extension tacked on ("abc123def456.json", a UUID + ".json"). Test each dot-separated
    // part on its own rather than excluding dotted segments wholesale, so a filename's short parts stay unmasked
    // while a long/structured part is still caught (a content-hashed bundle masking too, e.g. "main.a1b2c3d4e5.js", is acceptable).
    const isOpaquePart = (p) => ID_SEGMENT.test(p) || (p.length >= 10 && OPAQUE_ID_CHARS.test(p) && /[a-z]/i.test(p) && /[0-9]/.test(p));
    if (d.split('.').some(isOpaquePart)) return ':id';
    return seg;
  }

  function sanitiseUrl(raw) {
    if (typeof raw !== 'string') return '';
    const hasScheme = SCHEME.test(raw);
    const isProtocolRelative = !hasScheme && raw.startsWith('//');
    let u;
    try {
      u = hasScheme ? new URL(raw) : new URL(raw, 'http://relative.invalid');
    } catch (e) {
      return sanitiseText(raw.replace(/[?#].*$/, ''));
    }
    if (hasScheme && u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol;
    const path = u.pathname.split('/').map(segment).join('/');
    const params = [];
    for (const [k, v] of u.searchParams) {
      const keep = (KEEP[k] && KEEP[k].test(v)) || TEST[k] === v;
      const masked = !SIGNED_URL_CREDENTIAL.test(k) && containsEmail(v) ? '~email' : '~';
      params.push(`${encodeURIComponent(k)}=${keep ? encodeURIComponent(v) : masked}`);
    }
    const query = params.length ? '?' + params.join('&') : '';
    if (hasScheme) return `${u.protocol}//${u.host}${path}${query}`;
    if (isProtocolRelative) return `//${u.host}${path}${query}`;
    return `${path}${query}`;
  }

  function sanitiseText(s) {
    if (typeof s !== 'string') return s;
    let out = s.replace(/https?:\/\/[^\s"'<>)]+/g, (m) => sanitiseUrl(m))
      .replace(EMAIL, (m, offset, all) => (containsEmail(all.slice(Math.max(0, offset - 1), offset + m.length)) ? '~email' : m));
    out = out.replace(BEARER, 'Bearer ~');
    out = out.replace(SENSITIVE_COLON, '$1$2~');
    out = out.replace(SENSITIVE_EQUALS, '$1$2~');
    out = out.replace(JWT_STANDALONE, '~');
    return out;
  }

  // Shared by sanitisePageText and sanitiseIdentifierName: mask emails (via sanitiseText), phone-like digit runs
  // (also dates and number ranges — masking too much is the safe side) and long letter+digit IDs/tokens, then cap.
  function maskExcerpt(s, max) {
    const out = sanitiseText(s)
      .replace(/\+?\d[\d\s().-]{5,}\d/g, '~')
      .replace(/[A-Za-z0-9_-]{24,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '~' : m))
      .replace(/\s+/g, ' ').trim().slice(0, max);
    return out || null;
  }

  // Spec 2026-12-12 §4.1: the page's own title/h1, sanitised like excerpts. Max 200 characters.
  function sanitisePageText(s) {
    if (typeof s !== 'string') return null;
    return maskExcerpt(s, 200);
  }

  // I-2: a cookie/storage key name (RiskEvidence.name), published verbatim on the public risk section — masked
  // the same way as page text (emails, long digit runs, long letter+digit tokens), capped tighter: a name is not
  // an excerpt. Called on both the probe side (sanitiseProbeOutput) and the server side (sanitiseObservation).
  function sanitiseIdentifierName(s) {
    if (typeof s !== 'string') return null;
    return maskExcerpt(s, 100);
  }

  const REFERRER_POLICIES = ['no-referrer', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin',
    'same-origin', 'strict-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
  function sanitisePageMeta(m) {
    if (!m || typeof m !== 'object') return null;
    const lang = typeof m.lang === 'string' ? m.lang.trim().toLowerCase() : '';
    return {
      title: sanitisePageText(m.title),
      h1: sanitisePageText(m.h1),
      lang: /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(lang) ? lang : null,
      referrerPolicy: REFERRER_POLICIES.includes(m.referrerPolicy) ? m.referrerPolicy : null,
    };
  }

  return { sanitiseUrl, sanitiseText, containsEmail, sanitisePageText, sanitisePageMeta, sanitiseIdentifierName };
}
