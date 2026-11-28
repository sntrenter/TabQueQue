# TabQueQue

For problem sites: instead of opening another tab, the link goes into a queue. Click the toolbar icon to pop the next one into the tab you're on. Built for Brave (any Chromium browser should work).

## Install

1. In Brave open `brave://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose this folder.
2. The manager opens on the Rules tab. A starter rule for x.com is already there.
3. **Reload any tab that was already open.** Extensions only attach to pages loaded after they are installed.

## How it works

- **Rules** decide where TabQueQue is active. Each rule has a *page regex* tested against the full URL of the page you're on, so you can target a whole site, only the homepage, or only a section. Presets build the regex for you, and the **Test a URL** box shows which rule would catch a URL. The first enabled rule that matches wins, so order is priority.
- **What gets queued** is chosen per rule: middle-click, Ctrl/Cmd-click, links that open a new tab (`target=_blank`), and scripted `window.open()` calls made right after a click. An optional *link regex* limits which links are queued (for example only `/status/\d+` on x.com).
- **Links that leave the site open normally** by default (a per-rule checkbox). On x.com that means the link inside a tweet goes straight to its site, while links to other tweets and profiles are queued. `twitter.com` counts as `x.com`, and subdomains count as the same site.
- **Never queue links matching** (optional regex per rule) forces matching links to open normally, even on the same site. X's `x.com/i/redirect?url=…` wrapper links are judged by their real destination.
- **Never queue links inside page elements matching** (optional CSS selector per rule). The x.com rule ships with a profile preset, so bio, website and header links on profile pages always open normally. Older saved rules and restored backups get it filled in automatically.
- **Override:** hold **Shift** (or Alt, or nothing, in Settings) and the link opens normally. Shift+middle-click gives you a regular tab.
- **Order** is per rule: FIFO (oldest first), LIFO (newest first) or random.
- **Pop:** click the toolbar icon. The current tab becomes the next link in that site's queue. Settings can change this to "open in a new tab beside this one" or "open the manager". `Alt+Shift+Q` does the same as clicking. Right-click the icon for pop-into-new-tab, the manager, and Pause.
- **Badge:** the icon shows how many links are queued for the current tab's rule (0 in grey means the site is covered but the queue is empty, no badge means no rule matches).
- Duplicate links are ignored. Real popup windows (`window.open` with a size, like OAuth sign-in) and calls with no click behind them are never intercepted.

## Tests

- `npm test` (or `node run-tests.mjs`) runs the pure logic tests: presets, rule priority, ordering, duplicates, the override key.
- The manager's **Tests** tab runs them inside the extension plus a real storage and service-worker round trip.

## Notes

- It asks to run on every http(s) page because rules are regexes over URLs, so it can't know in advance which pages matter. It does nothing on a page unless a rule matches, never makes network requests, and stores everything in `chrome.storage.local`.
- Settings has JSON export and import for rules, settings and queues.

## Files

`manifest.json` · `background.js` (service worker: queue operations, badge, pop) · `content.js` (catches gestures) · `main.js` (page-world `window.open` hook) · `lib.js` (pure logic) · `manager.html/.js/.css` (queues, rules, settings, tests) · `tests.js`, `run-tests.mjs`
