// Pure logic shared by the service worker, the manager page and the tests. No browser APIs in here.

export const ORDERS = {
  fifo: 'FIFO: oldest added comes out first',
  lifo: 'LIFO: newest added comes out first',
  random: 'Random',
};

export const DEFAULT_SETTINGS = {
  clickAction: 'navigate', // 'navigate' = current tab becomes the next link, 'newtab', 'manager'
  override: 'shift', // hold this key to skip the queue and open normally: 'shift' | 'alt' | 'none'
  toast: true,
  paused: false,
};

export const QUEUE_CAP = 5000;

// x.com profile header: bio, website link, location/join-date row. Links in these always open normally.
export const X_SKIP_SELECTOR = '[data-testid="UserDescription"], [data-testid="UserUrl"], [data-testid="UserProfileHeader_Items"]';

export function makeId() {
  return Date.now().toString(36).padStart(9, '0') + Math.random().toString(36).slice(2, 8);
}

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------- Regex rules ----------

const cache = new Map();
// Compile a user regex (case-insensitive). Returns null for empty or invalid patterns.
export function compileRegex(src) {
  const key = String(src || '');
  if (!key.trim()) return null;
  if (cache.has(key)) return cache.get(key);
  let re = null;
  try {
    re = new RegExp(key, 'i');
  } catch {
    re = null;
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, re);
  return re;
}

export function regexError(src) {
  if (!String(src || '').trim()) return '';
  try {
    new RegExp(src, 'i');
    return '';
  } catch (e) {
    return String((e && e.message) || e);
  }
}

export function ruleMatchesUrl(rule, url) {
  if (!rule || !rule.enabled) return false;
  const re = compileRegex(rule.pageRegex);
  return !!re && re.test(String(url || ''));
}

// First enabled rule whose page regex matches wins, so rule order is priority order.
export function findRule(rules, url) {
  for (const r of rules || []) if (ruleMatchesUrl(r, url)) return r;
  return null;
}

function siteHost(u) {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, '').replace(/(^|\.)twitter\.com$/, '$1x.com');
  } catch {
    return '';
  }
}

// Same site = same host, or one is a subdomain of the other. twitter.com counts as x.com.
// (content.js and main.js carry a copy of this logic because content scripts can't import modules. Keep them in sync.)
export function sameSite(a, b) {
  const x = siteHost(a);
  const y = siteHost(b);
  return !!x && !!y && (x === y || x.endsWith('.' + y) || y.endsWith('.' + x));
}

// X sends some links (bio and profile-URL links, flagged links) through https://x.com/i/redirect?url=<real destination>.
// That wrapper is on x.com, but the link really leaves the site, so judge it by where it goes.
export function unwrapRedirect(href) {
  try {
    const u = new URL(href);
    if (siteHost(href) === 'x.com' && u.pathname === '/i/redirect') {
      const d = u.searchParams.get('url');
      if (d && /^https?:/i.test(d)) return d;
    }
  } catch { /* not a URL */ }
  return href;
}

// pageUrl is the page the click happened on. Rules saved before sameSiteOnly existed behave as "on".
export function linkAllowed(rule, href, pageUrl) {
  const dest = unwrapRedirect(href);
  if (rule && rule.sameSiteOnly !== false && pageUrl && !sameSite(pageUrl, dest)) return false;
  const skip = compileRegex(rule && rule.skipRegex);
  if (skip && (skip.test(String(href || '')) || skip.test(String(dest || '')))) return false; // "never queue" list wins
  const re = compileRegex(rule && rule.linkRegex);
  return !re || re.test(String(href || ''));
}

export const TRIGGER_LABELS = {
  middle: 'Middle-click',
  modified: 'Ctrl/Cmd-click',
  blank: 'Links that open a new tab (target=_blank)',
  scripted: 'Scripted window.open() after a click',
};

export function defaultRule(over = {}) {
  return {
    id: makeId(),
    name: 'New rule',
    enabled: true,
    pageRegex: '',
    linkRegex: '',
    skipRegex: '', // links matching this are never queued (they open normally)
    skipSelector: '', // links inside page elements matching this CSS selector are never queued
    sameSiteOnly: true, // links that leave the site (e.g. the t.co link in a tweet) open normally
    order: 'fifo',
    triggers: { middle: true, modified: true, blank: true, scripted: true },
    ...over,
  };
}

// Regex presets for a domain, so nobody has to write one by hand for the common cases.
export function presetRegex(domain, kind, path = '') {
  let d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');
  if (!d) return '';
  const host = d === 'x.com' || d === 'twitter.com' ? '(x|twitter)\\.com' : escapeRegex(d);
  const front = '^https?://([a-z0-9-]+\\.)*';
  if (kind === 'home') return front + host + '/?([?#].*)?$';
  if (kind === 'path') {
    const p = String(path || '').replace(/^\/+/, '');
    return front + host + '/' + escapeRegex(p);
  }
  return front + host + '(/|$|\\?|#)'; // whole site
}

// Fill in fields that older saved rules don't have. x.com rules get the profile-header exclusion.
export function migrateRules(rules) {
  return (rules || []).map((r) => {
    const m = { ...r };
    if (typeof m.skipRegex !== 'string') m.skipRegex = '';
    if (typeof m.skipSelector !== 'string') m.skipSelector = /twitter|\bx\\?\.com/i.test(String(m.pageRegex || '')) ? X_SKIP_SELECTOR : '';
    return m;
  });
}

// ---------- Queue operations ----------

export function normalizeUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return String(raw || '');
  }
  if (!/^https?:$/.test(u.protocol)) return String(raw);
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^(mobile\.)?twitter\.com$/, 'x.com');
  const m = u.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
  if (host === 'x.com' && m) return host + '/' + m[1].toLowerCase() + '/status/' + m[2];
  const keep = [];
  for (const [k, v] of u.searchParams) if (!/^(utm_.*|fbclid|gclid|dclid|msclkid|igshid|ref_src|ref_url)$/i.test(k)) keep.push([k, v]);
  const q = keep.length ? '?' + new URLSearchParams(keep).toString() : '';
  return host + u.pathname.replace(/\/+$/, '') + q;
}

// Add an item unless the same page is already queued. Returns { queue, dup, count }.
export function addItem(queue, item, cap = QUEUE_CAP) {
  const norm = normalizeUrl(item.url);
  const q = queue || [];
  if (q.some((x) => (x.norm || normalizeUrl(x.url)) === norm)) return { queue: q, dup: true, count: q.length };
  const next = [...q, { ...item, norm }];
  while (next.length > cap) next.shift();
  return { queue: next, dup: false, count: next.length };
}

// The item that comes out next, by the rule's order. Returns null for an empty queue.
export function pickNext(queue, order, rnd = Math.random) {
  if (!queue || !queue.length) return null;
  if (order === 'random') return queue[Math.floor(rnd() * queue.length)];
  let best = queue[0];
  for (const it of queue) {
    if (order === 'lifo' ? it.addedAt >= best.addedAt : it.addedAt < best.addedAt) best = it;
  }
  return best;
}

// Queue sorted in pop order, for display. (Random queues are shown oldest first.)
export function popOrder(queue, order) {
  const q = [...(queue || [])].sort((a, b) => a.addedAt - b.addedAt);
  return order === 'lifo' ? q.reverse() : q;
}

// Make `id` the next item out for this order, by changing its timestamp. No-op for random queues.
export function makeNext(queue, id, order) {
  if (order === 'random' || !queue.length) return queue;
  const times = queue.map((x) => x.addedAt);
  const t = order === 'lifo' ? Math.max(...times) + 1 : Math.min(...times) - 1;
  return queue.map((x) => (x.id === id ? { ...x, addedAt: t } : x));
}

export function shouldBypass(settings, e) {
  const o = (settings && settings.override) || 'shift';
  return (o === 'shift' && !!e.shiftKey) || (o === 'alt' && !!e.altKey);
}
