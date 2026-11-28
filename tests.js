// Pure tests (no browser APIs). Run from the manager's Tests tab, or in Node:  node run-tests.mjs
import {
  presetRegex, findRule, linkAllowed, addItem, pickNext, popOrder, makeNext, shouldBypass, regexError,
  defaultRule, normalizeUrl, compileRegex, sameSite, unwrapRedirect, migrateRules, X_SKIP_SELECTOR, presetRegex as preset,
} from './lib.js';

export function runPureTests() {
  const results = [];
  const test = (name, fn) => {
    try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: String((e && e.message) || e) }); }
  };
  const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`); };
  const re = (src, url) => { const r = compileRegex(src); if (!r) throw new Error('bad regex ' + src); return r.test(url); };

  test('Preset: whole site (x.com also covers twitter.com, not look-alikes)', () => {
    const p = presetRegex('x.com', 'site');
    eq(re(p, 'https://x.com/home'), true, 'x.com/home');
    eq(re(p, 'https://www.x.com/'), true, 'www.x.com');
    eq(re(p, 'https://mobile.twitter.com/a/status/1'), true, 'mobile.twitter.com');
    eq(re(p, 'https://max.com/'), false, 'max.com');
    eq(re(p, 'https://x.com.evil.test/'), false, 'x.com.evil.test');
    eq(re(p, 'https://example.com/x.com/'), false, 'path containing x.com');
  });
  test('Preset: homepage only', () => {
    const p = presetRegex('reddit.com', 'home');
    eq(re(p, 'https://www.reddit.com/'), true, 'root');
    eq(re(p, 'https://reddit.com'), true, 'bare host');
    eq(re(p, 'https://reddit.com/?feed=home'), true, 'with query');
    eq(re(p, 'https://www.reddit.com/r/rust'), false, 'subpage');
  });
  test('Preset: path prefix', () => {
    const p = presetRegex('reddit.com', 'path', '/r/rust');
    eq(re(p, 'https://www.reddit.com/r/rust/comments/abc'), true, 'inside');
    eq(re(p, 'https://www.reddit.com/r/python'), false, 'sibling');
  });
  test('Rules: first enabled match wins; disabled rules are skipped', () => {
    const a = defaultRule({ id: 'a', name: 'A', pageRegex: 'example\\.com/news', enabled: false });
    const b = defaultRule({ id: 'b', name: 'B', pageRegex: 'example\\.com' });
    const c = defaultRule({ id: 'c', name: 'C', pageRegex: 'example\\.com/news' });
    eq(findRule([a, b, c], 'https://example.com/news/1').id, 'b', 'priority order');
    eq(findRule([a, c, b], 'https://example.com/news/1').id, 'c', 'reordered');
    eq(findRule([a], 'https://example.com/news/1'), null, 'only disabled');
  });
  test('Regex: invalid and empty patterns never match; error text is reported', () => {
    eq(findRule([defaultRule({ pageRegex: '(' })], 'https://a.test/'), null, 'invalid');
    eq(findRule([defaultRule({ pageRegex: '' })], 'https://a.test/'), null, 'empty');
    eq(regexError('(') !== '', true, 'error text');
    eq(regexError('a+'), '', 'valid');
  });
  test('Link regex filters which links are queued', () => {
    const r = defaultRule({ linkRegex: '/status/\\d+' });
    eq(linkAllowed(r, 'https://x.com/a/status/12'), true);
    eq(linkAllowed(r, 'https://x.com/a'), false);
    eq(linkAllowed(defaultRule({}), 'https://anything.test/'), true, 'empty link regex allows all');
  });
  test('Same-site: links that leave the site are not queued (t.co, other domains); same-site and subdomains are', () => {
    const rule = defaultRule({});
    const page = 'https://x.com/coah80/status/1';
    eq(linkAllowed(rule, 'https://t.co/abc123', page), false, 't.co shortlink');
    eq(linkAllowed(rule, 'https://grandtheftgta.com/', page), false, 'other domain');
    eq(linkAllowed(rule, 'https://x.com/alice/status/2', page), true, 'same site');
    eq(linkAllowed(rule, 'https://twitter.com/alice/status/2', page), true, 'twitter.com alias');
    eq(linkAllowed(rule, 'https://mobile.x.com/alice', page), true, 'subdomain');
    eq(linkAllowed(rule, 'https://evilx.com/', page), false, 'look-alike host');
    eq(linkAllowed(rule, 'https://t.co/abc', 'https://x.com/home'), false, 'from the home feed');
    eq(linkAllowed({ ...rule, sameSiteOnly: false }, 'https://t.co/abc', page), true, 'option off allows external');
    const legacy = { ...rule }; delete legacy.sameSiteOnly;
    eq(linkAllowed(legacy, 'https://t.co/abc', page), false, 'rules saved before the option existed default to on');
    eq(sameSite('https://a.test/', 'not a url'), false, 'bad url');
  });
  test("X's /i/redirect wrapper is judged by its destination (bio and profile-URL links)", () => {
    const rule = defaultRule({});
    const page = 'https://x.com/EnviVR';
    const wrapped = 'https://x.com/i/redirect?url=' + encodeURIComponent('https://example.com/site');
    eq(unwrapRedirect(wrapped), 'https://example.com/site', 'unwrap');
    eq(unwrapRedirect('https://x.com/alice/status/1'), 'https://x.com/alice/status/1', 'normal links untouched');
    eq(unwrapRedirect('https://x.com/i/redirect?url=javascript:alert(1)'), 'https://x.com/i/redirect?url=javascript:alert(1)', 'non-web destination ignored');
    eq(linkAllowed(rule, wrapped, page), false, 'wrapped external link opens normally');
    const inner = 'https://x.com/i/redirect?url=' + encodeURIComponent('https://x.com/alice/status/9');
    eq(linkAllowed(rule, inner, page), true, 'wrapped link that stays on x.com is still queueable');
  });
  test('Never-queue regex: matching links always open normally, even on the same site', () => {
    const rule = defaultRule({ skipRegex: '/settings|/i/redirect' });
    const page = 'https://x.com/home';
    eq(linkAllowed(rule, 'https://x.com/settings/profile', page), false, 'settings');
    eq(linkAllowed(rule, 'https://x.com/alice/status/1', page), true, 'normal link still queued');
    eq(linkAllowed(defaultRule({ skipRegex: '(' }), 'https://x.com/a', page), true, 'invalid skip regex is ignored');
  });
  test('Migration: old rules gain the new fields; x.com rules get the profile-header exclusion', () => {
    const old = [
      { id: 'a', name: 'x', enabled: true, pageRegex: presetRegex('x.com', 'site'), order: 'fifo', triggers: {} },
      { id: 'b', name: 'r', enabled: true, pageRegex: presetRegex('reddit.com', 'site'), order: 'fifo', triggers: {} },
      { id: 'c', name: 'kept', enabled: true, pageRegex: presetRegex('x.com', 'site'), skipSelector: '.mine', skipRegex: '/z', order: 'fifo', triggers: {} },
    ];
    const m = migrateRules(old);
    eq(m[0].skipSelector, X_SKIP_SELECTOR, 'x.com rule'); eq(m[0].skipRegex, '', 'skipRegex default');
    eq(m[1].skipSelector, '', 'other site');
    eq(m[2].skipSelector, '.mine', 'existing values kept'); eq(m[2].skipRegex, '/z', 'existing regex kept');
    eq(JSON.stringify(migrateRules(m)), JSON.stringify(m), 'idempotent');
  });
  test('Queue: duplicates (tracking params, twitter vs x.com) are ignored', () => {
    let q = [];
    q = addItem(q, { id: '1', url: 'https://twitter.com/Al/status/5?s=20', addedAt: 1 }).queue;
    const r = addItem(q, { id: '2', url: 'https://x.com/al/status/5', addedAt: 2 });
    eq(r.dup, true, 'dup'); eq(r.count, 1, 'count');
    eq(addItem(q, { id: '3', url: 'https://x.com/al/status/6', addedAt: 3 }).count, 2, 'different tweet');
    eq(normalizeUrl('https://www.a.test/p/?utm_source=z&k=1#h'), 'a.test/p?k=1', 'normalize');
  });
  test('Queue: cap drops the oldest', () => {
    let q = [];
    for (let i = 1; i <= 5; i++) q = addItem(q, { id: 'i' + i, url: 'https://a.test/' + i, addedAt: i }, 3).queue;
    eq(q.map((x) => x.id).join(','), 'i3,i4,i5');
  });
  test('Order: FIFO takes oldest, LIFO takes newest, random is injectable', () => {
    const q = [{ id: 'b', addedAt: 20 }, { id: 'a', addedAt: 10 }, { id: 'c', addedAt: 30 }];
    eq(pickNext(q, 'fifo').id, 'a'); eq(pickNext(q, 'lifo').id, 'c');
    eq(pickNext(q, 'random', () => 0).id, 'b'); eq(pickNext(q, 'random', () => 0.99).id, 'c');
    eq(pickNext([], 'fifo'), null, 'empty');
    eq(popOrder(q, 'fifo').map((x) => x.id).join(''), 'abc'); eq(popOrder(q, 'lifo').map((x) => x.id).join(''), 'cba');
  });
  test('Order: "pop this next" works for FIFO and LIFO', () => {
    const q = [{ id: 'a', addedAt: 10 }, { id: 'b', addedAt: 20 }, { id: 'c', addedAt: 30 }];
    eq(pickNext(makeNext(q, 'c', 'fifo'), 'fifo').id, 'c', 'fifo');
    eq(pickNext(makeNext(q, 'a', 'lifo'), 'lifo').id, 'a', 'lifo');
  });
  test('Override key: shift by default, alt or none when chosen', () => {
    eq(shouldBypass({ override: 'shift' }, { shiftKey: true }), true);
    eq(shouldBypass({ override: 'shift' }, { altKey: true }), false);
    eq(shouldBypass({ override: 'alt' }, { altKey: true }), true);
    eq(shouldBypass({ override: 'none' }, { shiftKey: true, altKey: true }), false);
  });
  return results;
}
