// Meta (Facebook) Pixel — loaded only after the user grants "marketing"
// consent via CookieConsent.jsx, so it never fires before opt-in.
//
// It is NEVER active inside /plataforma (the private area: admin panel, jefe de obra workspace, client area). There
// people see and type buyers' and clients' names, emails and phones, and the Pixel reads page URLs, titles and
// (with automatic matching) form fields. Entering the private area from a page where it was already loaded switches
// it off with fbq('consent', 'revoke'); coming back to a public page grants it again if the visitor consented.
const PIXEL_ID = '1441327277814616';
const CONSENT_KEY = 'ledens.cookieConsent.v1';

export const isPrivateAreaPath = (pathname) => typeof pathname === 'string' && (pathname === '/plataforma' || pathname.startsWith('/plataforma/'));
let privateArea = typeof window !== 'undefined' && isPrivateAreaPath(window.location?.pathname);

/** Called by App on every route change: pauses the Pixel in the private area and resumes it outside. */
export function setPrivateArea(isPrivate) {
  privateArea = !!isPrivate;
  if (typeof window === 'undefined') return;
  // Outside the private area the Pixel is granted only if the visitor's stored choice still allows marketing
  // (they may have withdrawn it from the cookie settings while inside /plataforma).
  if (window.fbq) window.fbq('consent', !privateArea && hasMarketingConsent() ? 'grant' : 'revoke');
  else if (!privateArea && hasMarketingConsent()) injectPixel();
}

function injectPixel() {
  if (window.fbq) return;

  /* eslint-disable */
  !function (f, b, e, v, n, t, s) {
    if (f.fbq) return;
    n = f.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!f._fbq) f._fbq = n;
    n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
    t = b.createElement(e); t.async = true; t.src = v;
    s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
  }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
  /* eslint-enable */

  window.fbq('init', PIXEL_ID);
  window.fbq('track', 'PageView');
}

function hasMarketingConsent() {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    return raw ? !!JSON.parse(raw).marketing : false;
  } catch {
    return false;
  }
}

export function initMetaPixel() {
  if (!privateArea && hasMarketingConsent()) injectPixel();

  document.addEventListener('ledens:cookieconsent', (e) => {
    if (e.detail?.marketing && !privateArea) injectPixel();
  });
}
