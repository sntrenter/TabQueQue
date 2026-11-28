// TabQueQue service worker. Holds no state in memory: rules, queues and settings live in chrome.storage.local.
// Every change to a queue goes through one lock, so rapid-fire middle-clicks can't overwrite each other.
import { DEFAULT_SETTINGS, X_SKIP_SELECTOR, defaultRule, presetRegex, findRule, addItem, pickNext, makeNext, makeId, migrateRules } from './lib.js';

const MANAGER = chrome.runtime.getURL('manager.html');

let chain = Promise.resolve();
function locked(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
}

async function getAll() {
  const v = await chrome.storage.local.get(['rules', 'queues', 'settings']);
  return {
    rules: Array.isArray(v.rules) ? v.rules : [],
    queues: v.queues && typeof v.queues === 'object' ? v.queues : {},
    settings: { ...DEFAULT_SETTINGS, ...(v.settings || {}) },
  };
}

// ---------- Install, menus ----------

function buildMenus(paused) {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'pop-newtab', title: 'Pop next link into a new tab', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'manager', title: 'Open queue manager', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'pause', type: 'checkbox', checked: !!paused, title: 'Pause TabQueQue (links open normally)', contexts: ['action'] });
  });
}

chrome.runtime.onInstalled.addListener(async (d) => {
  const v = await chrome.storage.local.get(['rules', 'settings', 'queues']);
  const w = {};
  if (!Array.isArray(v.rules)) w.rules = [defaultRule({ name: 'x.com (whole site)', pageRegex: presetRegex('x.com', 'site'), skipSelector: X_SKIP_SELECTOR })];
  if (!v.settings) w.settings = { ...DEFAULT_SETTINGS };
  if (!v.queues) w.queues = {};
  if (Object.keys(w).length) await chrome.storage.local.set(w);
  buildMenus((w.settings || v.settings || {}).paused);
  if (d.reason === 'install') openManager('#rules');
  refreshActive();
});
chrome.runtime.onStartup.addListener(() => refreshActive());

// Rules saved by older versions (or restored from an old backup) get any new fields filled in. Runs whenever the worker starts.
locked(async () => {
  const v = await chrome.storage.local.get('rules');
  if (!Array.isArray(v.rules)) return;
  const migrated = migrateRules(v.rules);
  if (JSON.stringify(migrated) !== JSON.stringify(v.rules)) await chrome.storage.local.set({ rules: migrated });
}).catch(() => {});

async function openManager(hash = '') {
  const all = await chrome.tabs.query({});
  const ex = all.find((t) => (t.url || '').startsWith(MANAGER));
  if (ex) {
    await chrome.tabs.update(ex.id, { active: true, url: MANAGER + hash });
    await chrome.windows.update(ex.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: MANAGER + hash });
  }
}

// ---------- Badge: number queued for the current tab's rule ----------

async function updateBadge(tab) {
  if (!tab || tab.id == null) return;
  const { rules, queues, settings } = await getAll();
  let text = '';
  let color = '#6b7280';
  let title = 'TabQueQue';
  if (settings.paused) {
    text = 'off';
    title = 'TabQueQue is paused. Links open normally.';
  } else {
    const r = findRule(rules, tab.url);
    if (r) {
      const n = (queues[r.id] || []).length;
      text = n > 999 ? '999+' : String(n);
      color = n > 0 ? '#6d28d9' : '#6b7280';
      title = `TabQueQue: ${n} queued for "${r.name}" (${r.order.toUpperCase()}). Click to pop the next one.`;
    }
  }
  try {
    await chrome.action.setBadgeText({ tabId: tab.id, text });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color });
    await chrome.action.setTitle({ tabId: tab.id, title });
  } catch { /* tab closed meanwhile */ }
}

async function refreshActive() {
  const tabs = await chrome.tabs.query({ active: true });
  await Promise.all(tabs.map(updateBadge));
}

chrome.tabs.onActivated.addListener(({ tabId }) => chrome.tabs.get(tabId).then(updateBadge).catch(() => {}));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status) updateBadge(tab);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings) {
    const paused = (changes.settings.newValue || {}).paused;
    try { chrome.contextMenus.update('pause', { checked: !!paused }, () => void chrome.runtime.lastError); } catch { /* menus not ready */ }
  }
  refreshActive();
});

function flash(tabId, text, color) {
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
  setTimeout(() => chrome.tabs.get(tabId).then(updateBadge).catch(() => {}), 1600);
}

// ---------- Queue operations (all serialized) ----------

function enqueue(msg, sender) {
  return locked(async () => {
    const { rules, queues, settings } = await getAll();
    if (settings.paused) return { ok: false, error: 'paused' };
    const rule = rules.find((r) => r.id === msg.ruleId);
    if (!rule || !rule.enabled) return { ok: false, error: 'rule not found' };
    const url = String(msg.url || '');
    if (!/^https?:/i.test(url)) return { ok: false, error: 'not a web link' };
    const item = {
      id: makeId(),
      url,
      title: String(msg.title || '').slice(0, 200),
      context: String(msg.context || '').slice(0, 200),
      fromUrl: (sender && sender.tab && sender.tab.url) || '',
      addedAt: Date.now(),
    };
    const r = addItem(queues[rule.id] || [], item);
    if (!r.dup) {
      queues[rule.id] = r.queue;
      await chrome.storage.local.set({ queues });
    }
    return { ok: true, dup: r.dup, count: r.count };
  });
}

// Take the next item from the queue of the rule matching `tab`, and put it in the tab (or a new one).
function pop(tab, mode) {
  return locked(async () => {
    const { rules, queues, settings } = await getAll();
    const rule = findRule(rules, tab && tab.url);
    if (!rule) return { ok: false, reason: 'no-rule' };
    const q = queues[rule.id] || [];
    const item = pickNext(q, rule.order);
    if (!item) return { ok: false, reason: 'empty' };
    const how = mode || settings.clickAction;
    if (how === 'newtab') await chrome.tabs.create({ url: item.url, index: tab.index + 1, openerTabId: tab.id, active: true });
    else await chrome.tabs.update(tab.id, { url: item.url });
    // Only remove the item once the tab action has succeeded, so a failure never loses a link.
    queues[rule.id] = q.filter((x) => x.id !== item.id);
    await chrome.storage.local.set({ queues });
    return { ok: true, item, remaining: queues[rule.id].length };
  });
}

async function doPop(tab, mode) {
  if (!tab || tab.id == null) return;
  const r = await pop(tab, mode);
  if (r.reason === 'no-rule') openManager('#queues');
  else if (r.reason === 'empty') flash(tab.id, '∅', '#dc2626');
  return r;
}

function queueOp(msg) {
  return locked(async () => {
    const { rules, queues } = await getAll();
    const rule = rules.find((r) => r.id === msg.ruleId);
    const q = queues[msg.ruleId] || [];
    if (msg.op === 'remove') queues[msg.ruleId] = q.filter((x) => x.id !== msg.itemId);
    else if (msg.op === 'clear' || msg.op === 'drop') {
      if (msg.op === 'drop') delete queues[msg.ruleId];
      else queues[msg.ruleId] = [];
    } else if (msg.op === 'next') queues[msg.ruleId] = makeNext(q, msg.itemId, rule ? rule.order : 'fifo');
    else if (msg.op === 'open') {
      const it = q.find((x) => x.id === msg.itemId);
      if (it) {
        await chrome.tabs.create({ url: it.url });
        queues[msg.ruleId] = q.filter((x) => x.id !== it.id);
      }
    } else return { ok: false, error: 'unknown op' };
    await chrome.storage.local.set({ queues });
    return { ok: true };
  });
}

// ---------- Wiring ----------

chrome.action.onClicked.addListener(async (tab) => {
  const { settings } = await getAll();
  if (settings.clickAction === 'manager') return openManager();
  doPop(tab, settings.clickAction);
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'pop') return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const { settings } = await getAll();
  doPop(tab, settings.clickAction === 'manager' ? 'navigate' : settings.clickAction);
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'pop-newtab') doPop(tab, 'newtab');
  else if (info.menuItemId === 'manager') openManager();
  else if (info.menuItemId === 'pause') {
    await locked(async () => {
      const { settings } = await getAll();
      await chrome.storage.local.set({ settings: { ...settings, paused: !!info.checked } });
    });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || !msg.type) return;
  let run = null;
  if (msg.type === 'enqueue') run = enqueue(msg, sender);
  else if (msg.type === 'queue-op') run = queueOp(msg);
  else if (msg.type === 'pop' && String(sender.url || '').startsWith(chrome.runtime.getURL(''))) {
    // Internal: lets the manager page (and the tests) pop for a given tab. Web pages and content scripts can't call this.
    run = chrome.tabs.get(msg.tabId).then((t) => doPop(t, msg.mode));
  }
  if (!run) return;
  run.then(respond).catch((e) => respond({ ok: false, error: String((e && e.message) || e) }));
  return true; // async response
});
