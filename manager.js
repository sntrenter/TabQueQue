// Manager page: queues, rules editor, settings, self-tests.
import { DEFAULT_SETTINGS, ORDERS, TRIGGER_LABELS, X_SKIP_SELECTOR, defaultRule, presetRegex, regexError, findRule, popOrder, makeId, migrateRules } from './lib.js';
import { runPureTests } from './tests.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let rules = [];
let queues = {};
let settings = { ...DEFAULT_SETTINGS };

// ---------- Views ----------
function showView(name) {
  if (!['queues', 'rules', 'settings', 'tests'].includes(name)) name = 'queues';
  for (const v of ['queues', 'rules', 'settings', 'tests']) $('view-' + v).hidden = v !== name;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === name));
}
window.addEventListener('hashchange', () => showView(location.hash.slice(1)));

// ---------- Storage ----------
async function load() {
  const v = await chrome.storage.local.get(['rules', 'queues', 'settings']);
  rules = Array.isArray(v.rules) ? v.rules : [];
  queues = v.queues || {};
  settings = { ...DEFAULT_SETTINGS, ...(v.settings || {}) };
}
let saveTimer;
function saveRules(now = false) {
  clearTimeout(saveTimer);
  const go = () => chrome.storage.local.set({ rules });
  if (now) go(); else saveTimer = setTimeout(go, 250);
}
const saveSettings = () => chrome.storage.local.set({ settings });

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.queues) { queues = ch.queues.newValue || {}; renderQueues(); }
  if (ch.settings) { settings = { ...DEFAULT_SETTINGS, ...(ch.settings.newValue || {}) }; renderSettings(); }
  if (ch.rules && JSON.stringify(ch.rules.newValue) !== JSON.stringify(rules)) { rules = ch.rules.newValue || []; renderRules(); renderQueues(); }
});

const itemTitle = (it) => {
  const t = (it.title || '').trim();
  return t.length >= 14 ? t : (it.context || '').trim() || t || it.url;
};
const send = (msg) => chrome.runtime.sendMessage(msg);

// ---------- Queues ----------
function renderQueues() {
  let total = 0;
  const html = rules.map((r) => {
    const q = queues[r.id] || [];
    total += q.length;
    const items = popOrder(q, r.order);
    const rows = items.map((it, i) => {
      const isNext = r.order !== 'random' && i === 0;
      return `<div class="item${isNext ? ' next' : ''}" data-rule="${esc(r.id)}" data-id="${esc(it.id)}">
        <div class="body">
          <div class="t"><a href="${esc(it.url)}" data-act="open">${esc(itemTitle(it))}</a>${isNext ? '<span class="badge">NEXT</span>' : ''}</div>
          <div class="s">${esc(it.url)}</div>
          ${it.context && it.context !== itemTitle(it) ? `<div class="s">“${esc(it.context)}”</div>` : ''}
          <div class="s">queued ${esc(new Date(it.addedAt).toLocaleString())}</div>
        </div>
        <div class="acts"><button data-act="open">Open</button>${r.order === 'random' || isNext ? '' : '<button data-act="next">Pop this next</button>'}<button data-act="remove">Remove</button></div>
      </div>`;
    }).join('');
    return `<div class="card${r.enabled ? '' : ' off'}" data-rule="${esc(r.id)}">
      <div class="qhead"><b>${esc(r.name || 'Untitled rule')}</b><span class="muted">${q.length} queued · ${esc(r.order.toUpperCase())}${r.enabled ? '' : ' · rule disabled'}</span>
        <span class="sp"></span>${q.length ? '<button data-act="clear" class="danger">Clear</button>' : ''}</div>
      ${rows || '<div class="muted" style="margin-top:6px">Empty. Middle-click a link on a matching page to add one.</div>'}
    </div>`;
  }).join('');
  $('queues').innerHTML = html || '<div class="card muted">No rules yet. Add one on the Rules tab.</div>';
  $('stats').textContent = `${total} queued · ${rules.filter((r) => r.enabled).length} active rule${rules.filter((r) => r.enabled).length === 1 ? '' : 's'}${settings.paused ? ' · PAUSED' : ''}`;
}

$('queues').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  e.preventDefault();
  const act = btn.dataset.act;
  const item = btn.closest('.item');
  const ruleId = (item || btn.closest('.card')).dataset.rule;
  if (act === 'clear') {
    const r = rules.find((x) => x.id === ruleId);
    if (confirm(`Remove all ${(queues[ruleId] || []).length} queued links for "${r ? r.name : 'this rule'}"?`)) await send({ type: 'queue-op', op: 'clear', ruleId });
  } else if (item) {
    await send({ type: 'queue-op', op: act, ruleId, itemId: item.dataset.id });
  }
});

// ---------- Rules ----------
function ruleHtml(r, i) {
  const t = r.triggers || {};
  const trig = Object.entries(TRIGGER_LABELS).map(([k, label]) =>
    `<label><input type="checkbox" data-t="${k}" ${t[k] ? 'checked' : ''}> ${esc(label)}</label>`).join('');
  const orders = Object.entries(ORDERS).map(([k, label]) => `<option value="${k}" ${r.order === k ? 'selected' : ''}>${esc(label)}</option>`).join('');
  return `<div class="card rule${r.enabled ? '' : ' off'}" data-i="${i}">
    <div class="row">
      <input type="checkbox" data-f="enabled" ${r.enabled ? 'checked' : ''} title="Rule enabled">
      <input type="text" data-f="name" value="${esc(r.name)}" style="flex:1;margin:0" placeholder="Rule name">
      <button data-act="up" ${i === 0 ? 'disabled' : ''} title="Higher priority">↑</button>
      <button data-act="down" ${i === rules.length - 1 ? 'disabled' : ''} title="Lower priority">↓</button>
      <button data-act="delete" class="danger">Delete</button>
    </div>
    <label class="field"><span>Page regex: where this rule applies</span>
      <input type="text" data-f="pageRegex" value="${esc(r.pageRegex)}" spellcheck="false" placeholder="^https?://([a-z0-9-]+\\.)*example\\.com(/|$)"></label>
    <div class="err" data-err="pageRegex"></div>
    <div class="row small">
      <span class="muted">Presets:</span>
      <input type="text" data-p="domain" placeholder="example.com" size="18">
      <input type="text" data-p="path" placeholder="/r/rust (for path)" size="18">
      <button data-act="preset-site">Whole site</button>
      <button data-act="preset-home">Homepage only</button>
      <button data-act="preset-path">Path starts with</button>
    </div>
    <label class="field"><span>Link regex (optional): only queue links matching this</span>
      <input type="text" data-f="linkRegex" value="${esc(r.linkRegex)}" spellcheck="false" placeholder="e.g. /status/\\d+"></label>
    <div class="err" data-err="linkRegex"></div>
    <label class="field"><span>Never queue links matching (optional): these always open normally</span>
      <input type="text" data-f="skipRegex" value="${esc(r.skipRegex)}" spellcheck="false" placeholder="e.g. /i/redirect|/settings"></label>
    <div class="err" data-err="skipRegex"></div>
    <label class="field"><span>Never queue links inside page elements matching (CSS selector, optional)</span>
      <input type="text" data-f="skipSelector" value="${esc(r.skipSelector)}" spellcheck="false" placeholder='e.g. [data-testid="UserDescription"]'></label>
    <div class="row small"><button data-act="skipsel-x">Use x.com profile preset</button><span class="muted">bio, website and header links on profiles always open normally</span></div>
    <div class="err" data-err="skipSelector"></div>
    <label class="block"><input type="checkbox" data-f="sameSiteOnly" ${r.sameSiteOnly !== false ? 'checked' : ''}> Links that go to <b>other sites</b> open normally (only queue links that stay on this site)</label>
    <div class="row"><label><b>Order</b> <select data-f="order">${orders}</select></label></div>
    <div class="field"><span>What adds a link to the queue</span><div class="trig">${trig}</div></div>
  </div>`;
}

function renderRules() {
  $('rules').innerHTML = rules.map(ruleHtml).join('') || '<div class="card muted">No rules. Add one to start queueing.</div>';
  document.querySelectorAll('#rules .rule').forEach((c) => validateCard(c));
  runUrlTest();
}

function selectorError(sel) {
  if (!String(sel || '').trim()) return '';
  try { document.createDocumentFragment().querySelector(sel); return ''; } catch (e) { return String((e && e.message) || e); }
}

function validateCard(card) {
  const r = rules[Number(card.dataset.i)];
  for (const f of ['pageRegex', 'linkRegex', 'skipRegex', 'skipSelector']) {
    const err = f === 'skipSelector' ? selectorError(r[f]) : regexError(r[f]);
    card.querySelector(`[data-f=${f}]`).classList.toggle('bad', !!err);
    card.querySelector(`[data-err=${f}]`).textContent = err ? 'Invalid ' + (f === 'skipSelector' ? 'selector' : 'regex') + ': ' + err : '';
  }
}

function runUrlTest() {
  const url = $('test-url').value.trim();
  const hit = url ? findRule(rules, url) : null;
  document.querySelectorAll('#rules .rule').forEach((c) => c.classList.toggle('match', !!hit && rules[Number(c.dataset.i)].id === hit.id));
  $('test-result').textContent = !url ? '' : hit ? `Caught by "${hit.name}" (${hit.order.toUpperCase()}).` : 'No enabled rule matches this URL, so links open normally there.';
}
$('test-url').addEventListener('input', runUrlTest);

$('rules').addEventListener('input', (e) => {
  const card = e.target.closest('.rule');
  if (!card || e.target.dataset.p) return;
  const r = rules[Number(card.dataset.i)];
  if (e.target.dataset.t) r.triggers = { ...(r.triggers || {}), [e.target.dataset.t]: e.target.checked };
  else if (e.target.dataset.f) {
    r[e.target.dataset.f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (e.target.dataset.f === 'enabled') card.classList.toggle('off', !r.enabled);
  } else return;
  validateCard(card);
  runUrlTest();
  saveRules();
});

$('rules').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  const card = e.target.closest('.rule');
  if (!btn || !card) return;
  const i = Number(card.dataset.i);
  const r = rules[i];
  const act = btn.dataset.act;
  if (act === 'up' || act === 'down') {
    const j = act === 'up' ? i - 1 : i + 1;
    [rules[i], rules[j]] = [rules[j], rules[i]];
  } else if (act === 'delete') {
    const n = (queues[r.id] || []).length;
    if (!confirm(`Delete rule "${r.name}"?` + (n ? `\n\nIts ${n} queued links will be dropped too.` : ''))) return;
    rules.splice(i, 1);
    await send({ type: 'queue-op', op: 'drop', ruleId: r.id });
  } else if (act === 'skipsel-x') {
    r.skipSelector = X_SKIP_SELECTOR;
  } else if (act.startsWith('preset-')) {
    const domain = card.querySelector('[data-p=domain]').value.trim();
    const path = card.querySelector('[data-p=path]').value.trim();
    if (!domain) { card.querySelector('[data-err=pageRegex]').textContent = 'Type a domain first, e.g. example.com'; return; }
    const kind = act.slice(7);
    if (kind === 'path' && !path) { card.querySelector('[data-err=pageRegex]').textContent = 'Type a path too, e.g. /r/rust'; return; }
    r.pageRegex = presetRegex(domain, kind, path);
    if (!r.name || r.name === 'New rule') r.name = domain.replace(/^www\./, '') + (kind === 'home' ? ' (homepage)' : kind === 'path' ? ' ' + path : '');
  } else return;
  saveRules(true);
  renderRules();
  renderQueues();
});

$('add-rule').addEventListener('click', () => {
  rules.push(defaultRule());
  saveRules(true);
  renderRules();
  const cards = document.querySelectorAll('#rules .rule');
  const last = cards[cards.length - 1];
  if (last) { last.scrollIntoView({ block: 'center' }); last.querySelector('[data-p=domain]').focus(); }
});

// ---------- Settings ----------
function renderSettings() {
  document.querySelectorAll('input[name=clickAction]').forEach((r) => (r.checked = r.value === settings.clickAction));
  $('set-override').value = settings.override;
  $('set-toast').checked = !!settings.toast;
  $('set-paused').checked = !!settings.paused;
  renderQueues();
}
document.querySelectorAll('input[name=clickAction]').forEach((r) =>
  r.addEventListener('change', () => { settings.clickAction = r.value; saveSettings(); }));
$('set-override').addEventListener('change', () => { settings.override = $('set-override').value; saveSettings(); });
$('set-toast').addEventListener('change', () => { settings.toast = $('set-toast').checked; saveSettings(); });
$('set-paused').addEventListener('change', () => { settings.paused = $('set-paused').checked; saveSettings(); });
$('open-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'brave://extensions/shortcuts' }));

$('export').addEventListener('click', () => {
  const data = { format: 'tabqueque', version: 1, exportedAt: new Date().toISOString(), rules, settings, queues };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = `tabqueque-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  $('io-status').textContent = 'Exported.';
});
$('import').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.format !== 'tabqueque' || !Array.isArray(d.rules)) throw new Error('Not a TabQueQue backup file');
    if (!confirm(`Replace your current rules, settings and queues with this file (${d.rules.length} rules)?`)) return;
    await chrome.storage.local.set({ rules: migrateRules(d.rules), settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) }, queues: d.queues || {} });
    $('io-status').textContent = 'Imported.';
  } catch (err) { $('io-status').textContent = 'Import failed: ' + (err && err.message); }
});

// ---------- Tests ----------
async function runStorageTests() {
  const results = [];
  const test = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: String((e && e.message) || e) }); }
  };
  const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected equal'}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`); };
  await test('Storage: write, read back, delete', async () => {
    await chrome.storage.local.set({ __selftest: { n: 1 } });
    eq((await chrome.storage.local.get('__selftest')).__selftest.n, 1);
    await chrome.storage.local.remove('__selftest');
    eq((await chrome.storage.local.get('__selftest')).__selftest, undefined, 'removed');
  });
  await test('Service worker: enqueue, duplicate ignored, remove (real message round-trip)', async () => {
    const rule = defaultRule({ id: 'selftest-' + makeId(), name: 'selftest', pageRegex: '^https://selftest\\.invalid/' });
    await chrome.storage.local.set({ rules: [...rules, rule] });
    try {
      const a = await send({ type: 'enqueue', ruleId: rule.id, url: 'https://selftest.invalid/a?utm_source=x', title: 'A' });
      const b = await send({ type: 'enqueue', ruleId: rule.id, url: 'https://selftest.invalid/a', title: 'A again' });
      const c = await send({ type: 'enqueue', ruleId: rule.id, url: 'https://selftest.invalid/b', title: 'B' });
      eq(a.ok && !a.dup, true, 'first add'); eq(b.dup, true, 'duplicate'); eq(c.count, 2, 'count');
      eq((await send({ type: 'enqueue', ruleId: rule.id, url: 'javascript:alert(1)' })).ok, false, 'non-web link refused');
    } finally {
      await send({ type: 'queue-op', op: 'drop', ruleId: rule.id });
      await chrome.storage.local.set({ rules });
    }
  });
  return results;
}
$('run-tests').addEventListener('click', async () => {
  $('test-out').textContent = 'Running…';
  const res = [...runPureTests(), ...(await runStorageTests())];
  const bad = res.filter((r) => !r.ok).length;
  $('test-out').textContent = res.map((r) => (r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '\n      ' + r.error : '')).join('\n') + `\n\n${res.length - bad}/${res.length} passed`;
});

// ---------- Boot ----------
(async () => {
  showView(location.hash.slice(1));
  await load();
  renderRules();
  renderSettings();
})().catch((e) => { $('stats').textContent = 'Startup error: ' + (e && e.message); console.error(e); });
