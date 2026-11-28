# TODO

## Look at more edge cases (reminder from 2026-11-28; it works for now)
- **Right-click → "Open link in new tab"** bypasses the click handlers. Fallback idea: watch for tabs opened from a matching tab and queue instead.
- **Clickable elements that aren't real links** (x.com tweet cards are scripted `div`s). A middle-click on one may still open a tab.
- **Links inside iframes** (embeds): the content script only runs in the top frame.
- **Other redirect wrappers** (`l.facebook.com/l.php?u=`, `google.com/url?q=`) are judged by the wrapper's site, like X's `/i/redirect` was before 0.1.2.
- **Pop replaces the current tab**, so the page you were on is gone. Maybe an option to keep it (new tab beside it is already in Settings).
- **Overlapping rules**: first match wins, but the badge and pop only reflect that one. Worth a clearer UI.
- Keyboard-only use (Ctrl+Enter on a focused link) and touch.
- Pin an extension `key` in `manifest.json` so moving the folder doesn't orphan the data (export/import once when doing it).

## Publishing (not urgent)
- Chrome Web Store account + listing (screenshots, description, privacy statement, justification for the all-sites permission).
- GitHub Actions: on a version tag, zip and upload with `chrome-webstore-upload-cli` using API credentials stored as repo secrets.
- A store install has a different extension ID than the unpacked one, so export first and import after.
