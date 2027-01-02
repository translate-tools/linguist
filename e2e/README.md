# E2E tests

Black-box browser tests for Linguist. Everything needed to run them lives in this
directory: its own `package.json`, Vitest config, fixture page, Docker image and
runner. Nothing outside `e2e/` is involved.

## Why Puppeteer

The tests must reproduce a real user flow: install the extension, change settings,
click the extension toolbar button to open the real action popup, click "Translate
page", and inspect the console. [Playwright](https://playwright.dev/docs/chrome-extensions)
does not expose extension action popups as pages (see
[microsoft/playwright#40554](https://github.com/microsoft/playwright/issues/40554));
its workaround relies on an undocumented environment variable and raw CDP.

[Puppeteer](https://pptr.dev/guides/chrome-extensions) (26.x) has first-class support:

- `browser.installExtension(path)` loads an unpacked extension via the CDP
  `Extensions` domain (works headless, no `--load-extension` flag needed);
- `extension.triggerAction(page)` triggers the toolbar action on a page — the page
  becomes the popup's active tab, exactly like a real click;
- the real popup target can be obtained with `browser.waitForTarget()` and
  `target.asPage()`, including `console` and `exception` events;
- the extension service worker (`target.worker()`) exposes `console`, `exception`
  events and its CDP session, so background-side errors are captured too.

Requires Chrome for Testing 149+ (Puppeteer 26.2+ bundles Chrome 160).

## What is tested

`bergamotPageTranslation.e2e.ts` reproduces
[translate-tools/linguist#623](https://github.com/translate-tools/linguist/issues/623):

1. The extension is installed into a fresh Chromium profile.
2. The options page is opened and Bergamot is selected in the real
   "Translation module" UI control, then saved.
3. A local HTTP fixture page with German text is opened. The extension content
   script is allowed to initialize.
4. `extension.triggerAction(page)` opens the real extension popup.
5. "Translate page" is clicked in the popup.
6. Console messages and uncaught exceptions are collected from the popup, the
   extension service worker, offscreen documents and the page. On the buggy build
   the service worker logs
   `TypeError: Error in invocation of runtime.sendMessage(...): Message exceeded
   maximum allowed size of 64MiB.`, the popup "Pending" counter stays above zero
   and the page stays untranslated.

The model is really downloaded from `https://bergamot.s3.amazonaws.com` (~23 MB
for German → English) by the extension; nothing is mocked. The first run therefore
needs network access and may take a while (the test timeout is 5 minutes).

A local fixture page is used instead of `mydealz.de` because the failure depends
only on loading the Bergamot model for a German page, not on site-specific markup.
Set `E2E_PAGE_URL=https://www.mydealz.de/gruppe/freebies` to run against the live
page from the bug report.

## Prerequisites

- Chromium build of the extension: `make build PLATFORMS=chromium` (with the
  Bergamot worker/wasm included, i.e. `make prepare buildThirdparty` first).
  Default path: `../build/chromium` relative to this directory.
- Node.js >= 20.
- Network access to `bergamot.s3.amazonaws.com`.

## Run on host

```bash
cd e2e
npm install
npm test
```

`npm install` downloads Chrome for Testing for Puppeteer. If install scripts are
blocked by your package manager, run `npx puppeteer browsers install chrome`.

## Run in Docker

```bash
cd e2e
npm run test:docker
```

The compose service mounts `../build/chromium` as `/extension`, runs headless
Chrome as `pptruser` and passes `E2E_NO_SANDBOX=1` so Chrome can run without the
`SYS_ADMIN` capability.

## Environment variables

| Variable              | Default            | Description                                                    |
| --------------------- | ------------------ | -------------------------------------------------------------- |
| `E2E_EXTENSION_PATH`  | `../build/chromium`| Path to the unpacked Chromium extension build                  |
| `E2E_PAGE_URL`        | local fixture      | Page URL to translate instead of the local German fixture      |
| `E2E_NO_SANDBOX`      | unset              | Set to `1` to launch Chrome with `--no-sandbox` (containers)   |
| `E2E_HEADED`          | unset              | Set to `1` to launch Chrome with a visible window for debugging|
| `E2E_PAUSE`           | unset              | Set to `1` to launch headed and wait for Enter before closing the browser after the test|

## Failure artifacts

On failure the test writes the popup/page HTML, a screenshot and the collected
console log to `e2e/.artifacts/` (ignored by git).
