// TabQueQue content script (isolated world). Runs on every http(s) page but only acts when one of your rules
// matches the page's current URL (checked at the moment of each gesture, so single-page-app navigation works).
//
// When a rule matches, "open in a new tab" gestures are cancelled and the link is sent to that rule's queue:
//   middle-click, Ctrl/Cmd-click, left-click on target=_blank links, and window.open() forwarded from main.js.
// Hold the override key (Shift by default) and the gesture goes through untouched.
(() => {
  if (window.__tqq) return;
  window.__tqq = true;

  let rules = [];
  let settings = { override: 'shift', toast: true, paused: false };
  const cache = new Map();

  const compile = (src) => {
    const k = String(src || '');
    if (!k.trim()) return null;
    if (cache.has(k)) return cache.get(k);
    let re = null;
    try { re = new RegExp(k, 'i'); } catch { re = null; }
    if (cache.size > 300) cache.clear();
    cache.set(k, re);
    return re;
  };
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; } };

  function load() {
    try {
      chrome.storage.local.get(['rules', 'settings']).then((v) => {
        rules = Array.isArray(v.rules) ? v.rules : [];
        settings = { override: 'shift', toast: true, paused: false, ...(v.settings || {}) };
        syncFlag(null);
      }).catch(() => {});
    } catch { /* extension reloaded */ }
  }
  load();
  try { chrome.storage.onChanged.addListener(load); } catch { /* ignore */ }

  function currentRule() {
    if (settings.paused) return null;
    const url = location.href;
    for (const r of rules) {
      if (!r || !r.enabled) continue;
      const re = compile(r.pageRegex);
      if (re && re.test(url)) return r;
    }
    return null;
  }
  const bypass = (e) => (settings.override === 'shift' && e.shiftKey) || (settings.override === 'alt' && e.altKey);
  // Keep hostOf/sameSite in sync with lib.js
  const hostOf = (u) => { try { return new URL(u, location.href).hostname.toLowerCase().replace(/^www\./, '').replace(/(^|\.)twitter\.com$/, '$1x.com'); } catch { return ''; } };
  const sameSite = (a, b) => { const x = hostOf(a), y = hostOf(b); return !!x && !!y && (x === y || x.endsWith('.' + y) || y.endsWith('.' + x)); };
  const sameOnly = (rule) => rule.sameSiteOnly !== false;
  // Links inside elements matching the rule's CSS selector (e.g. an x.com profile's bio) are never queued.
  const inSkip = (rule, el) => {
    const sel = typeof rule.skipSelector === 'string' ? rule.skipSelector.trim() : '';
    if (!sel || !el || !el.closest) return false;
    try { return !!el.closest(sel); } catch { return false; }
  };
  // x.com/i/redirect?url=<dest> is X's wrapper for some bio/profile links: judge it by the destination. Keep in sync with lib.js
  const unwrap = (u) => {
    try {
      const x = new URL(u, location.href);
      if (hostOf(x.href) === 'x.com' && x.pathname === '/i/redirect') { const d = x.searchParams.get('url'); if (d && /^https?:/i.test(d)) return d; }
    } catch { /* ignore */ }
    return u;
  };
  // Links that leave the site (a tweet's t.co link, say) are never queued: you clicked them to go there.
  const linkOk = (rule, href, el) => {
    if (inSkip(rule, el)) return false;
    const dest = unwrap(href);
    if (sameOnly(rule) && !sameSite(location.href, dest)) return false;
    const skip = compile(rule.skipRegex);
    if (skip && (skip.test(href) || skip.test(dest))) return false;
    const re = compile(rule.linkRegex);
    return !re || re.test(href);
  };

  // main.js (page world) can't see our rules, so we publish "should window.open be queued right now?" as attributes.
  // Refreshed at the start of every user gesture, which always precedes a click-triggered window.open().
  function syncFlag(e) {
    const el = document.documentElement;
    if (!el) return;
    const r = currentRule();
    const on = !!(r && r.triggers && r.triggers.scripted && !(e && bypass(e)) && !(e && inSkip(r, e.target)));
    el.setAttribute('data-tqq', on ? '1' : '0');
    el.setAttribute('data-tqq-lr', on && r.linkRegex ? r.linkRegex : '');
    el.setAttribute('data-tqq-ss', on && sameOnly(r) ? '1' : '');
    el.setAttribute('data-tqq-sr', on && r.skipRegex ? r.skipRegex : '');
  }
  ['pointerdown', 'mousedown', 'keydown', 'touchstart'].forEach((t) => window.addEventListener(t, syncFlag, true));

  let toastEl, toastTimer;
  function toast(msg) {
    if (!settings.toast) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('data-tabqueque-toast', '');
      toastEl.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;border-radius:8px;' +
        'background:#6d28d9;color:#fff;font:600 13px/1.3 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.35);' +
        'pointer-events:none;opacity:0;transition:opacity .15s';
      (document.documentElement || document.body).appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 1800);
  }

  function describe(a) {
    const title = (a.getAttribute('aria-label') || a.textContent || a.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    let context = '';
    const art = a.closest && a.closest('article');
    if (art) {
      const t = art.querySelector('[data-testid="tweetText"]');
      if (t) context = t.textContent.replace(/\s+/g, ' ').trim().slice(0, 200);
    }
    return { title, context };
  }

  function send(rule, url, title, context) {
    try {
      chrome.runtime.sendMessage({ type: 'enqueue', ruleId: rule.id, url, title: title || '', context: context || '' })
        .then((r) => { if (r && r.ok) toast(r.dup ? `Already queued (${r.count})` : `Queued · ${r.count} waiting`); })
        .catch(() => {});
    } catch { /* extension reloaded: the gesture was already allowed through (see alive()) */ }
  }

  function linkOf(e) {
    const path = e.composedPath ? e.composedPath() : [];
    for (const n of path) if (n && n.tagName === 'A' && n.href) return n;
    return null;
  }
  function wanted(a) {
    if (!/^https?:/i.test(a.href) || a.hasAttribute('download')) return false;
    try {
      const u = new URL(a.href);
      if (u.hash && u.origin === location.origin && u.pathname === location.pathname && u.search === location.search) return false;
    } catch { return false; }
    return true;
  }
  function take(e, rule, a) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const d = describe(a);
    send(rule, a.href, d.title, d.context);
  }

  window.addEventListener('auxclick', (e) => {
    if (!e.isTrusted || e.button !== 1 || !alive()) return;
    const a = linkOf(e);
    if (!a || !wanted(a)) return;
    const rule = currentRule();
    if (!rule || bypass(e) || !(rule.triggers && rule.triggers.middle) || !linkOk(rule, a.href, a)) return;
    take(e, rule, a);
  }, true);

  window.addEventListener('click', (e) => {
    if (!e.isTrusted || e.button !== 0 || e.altKey || !alive()) return;
    const a = linkOf(e);
    if (!a || !wanted(a)) return;
    const rule = currentRule();
    if (!rule || bypass(e) || !linkOk(rule, a.href, a)) return;
    const t = rule.triggers || {};
    const mod = e.ctrlKey || e.metaKey;
    const blank = !!a.target && !/^_(self|parent|top)$/i.test(a.target);
    if ((mod && t.modified) || (blank && t.blank)) take(e, rule, a);
  }, true);

  // window.open() calls forwarded from main.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__tqq !== 1 || e.data.type !== 'open') return;
    if (!alive() || typeof e.data.url !== 'string' || !/^https?:/i.test(e.data.url)) return;
    const rule = currentRule();
    if (!rule || !(rule.triggers && rule.triggers.scripted) || !linkOk(rule, e.data.url)) return;
    send(rule, e.data.url, '', '');
  });
})();
