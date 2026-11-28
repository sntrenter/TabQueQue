// TabQueQue, page-world half. Wraps window.open so that scripted "open in a new tab" calls can be queued.
// It only acts when content.js has flagged the page (data-tqq="1": a rule matches, scripted opens are enabled,
// and the override key isn't held), the call follows a real user gesture, and it is a plain tab open:
// real popup windows (features with width/height/popup, e.g. OAuth sign-in) and _self/_top targets pass through.
(() => {
  if (window.__tqqMain) return;
  window.__tqqMain = true;
  const orig = window.open;
  // Stand-in for the window we didn't open, so callers that use the return value don't throw.
  // closed:true stops "wait until the popup closes" polling loops.
  const stub = () => ({ closed: true, close() {}, focus() {}, blur() {}, postMessage() {}, location: { href: '' } });

  // Keep in sync with lib.js
  const hostOf = (u) => { try { return new URL(u, location.href).hostname.toLowerCase().replace(/^www\./, '').replace(/(^|\.)twitter\.com$/, '$1x.com'); } catch { return ''; } };
  const sameSite = (a, b) => { const x = hostOf(a), y = hostOf(b); return !!x && !!y && (x === y || x.endsWith('.' + y) || y.endsWith('.' + x)); };

  const unwrap = (u) => {
    try {
      const x = new URL(u, location.href);
      if (hostOf(x.href) === 'x.com' && x.pathname === '/i/redirect') { const d = x.searchParams.get('url'); if (d && /^https?:/i.test(d)) return d; }
    } catch { /* ignore */ }
    return u;
  };

  window.open = function (url, target, features) {
    try {
      const el = document.documentElement;
      if (el && el.getAttribute('data-tqq') === '1') {
        const active = navigator.userActivation ? navigator.userActivation.isActive : true;
        const abs = url ? new URL(String(url), location.href).href : '';
        const popup = typeof features === 'string' && /width|height|popup/i.test(features);
        const sameTab = typeof target === 'string' && /^_(self|parent|top)$/i.test(target);
        let linkOk = true;
        const lr = el.getAttribute('data-tqq-lr');
        if (lr) { try { linkOk = new RegExp(lr, 'i').test(abs); } catch { linkOk = true; } }
        const dest = unwrap(abs);
        if (el.getAttribute('data-tqq-ss') === '1' && !sameSite(location.href, dest)) linkOk = false; // links to other sites open normally
        const sr = el.getAttribute('data-tqq-sr');
        if (sr) { try { const re = new RegExp(sr, 'i'); if (re.test(abs) || re.test(dest)) linkOk = false; } catch { /* bad regex: ignore */ } }
        if (active && abs && /^https?:/i.test(abs) && !popup && !sameTab && linkOk) {
          window.postMessage({ __tqq: 1, type: 'open', url: abs }, location.origin);
          return stub();
        }
      }
    } catch { /* fall through to the real window.open */ }
    return orig.apply(this, arguments);
  };
})();
