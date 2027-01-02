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
- the extension service worker (`target.worker()`) exposes `console` and
  `exception` events, so background-side errors are captured too.

Waits and retries come from Puppeteer (`Locator`, `waitForFunction`,
`waitForTarget`) and Vitest (`vi.waitUntil`, `vi.waitFor`, `expect.poll`); the
fixtures are served by [`sirv`](https://www.npmjs.com/package/sirv); closed
shadow DOM inspection uses Puppeteer's CDP session with
[`devtools-protocol`](https://www.npmjs.com/package/devtools-protocol) types.

Requires Chrome for Testing 149+ (Puppeteer 26.2+ bundles Chrome 160).

## Structure

```
e2e/
├── tests/
│   ├── dictionary/
│   │   └── dictionaryPage.e2e.ts
│   ├── history/
│   │   └── historyPage.e2e.ts
│   ├── options/                  # settings page options flows
│   │   ├── switchTranslatorModule.e2e.ts
│   │   └── targetLanguage.e2e.ts
│   ├── page-translator/          # extension popup + page translation flows
│   │   ├── autoTranslateSite.e2e.ts
│   │   ├── bergamotError.e2e.ts
│   │   ├── excludeSelectors.e2e.ts
│   │   ├── languageDirection.e2e.ts
│   │   └── translatePageAndRevert.e2e.ts
│   ├── popup/                    # extension action popup behaviour
│   │   ├── popupWithoutContentScript.e2e.ts
│   │   └── rememberLastTab.e2e.ts
│   ├── select-translator/        # in-page text selection flows
│   │   ├── disabledWhilePageTranslated.e2e.ts
│   │   ├── quickTranslate.e2e.ts
│   │   ├── selectTranslatorDisabled.e2e.ts
│   │   └── textSelectionPopup.e2e.ts
│   └── text-translator/          # popup text translation flows
│       ├── languageSuggestion.e2e.ts
│       ├── rememberText.e2e.ts
│       ├── swapLanguages.e2e.ts
│       └── translateTypedText.e2e.ts
├── helpers/                      # reusable drivers; no test assertions here
│   ├── browser.ts                # launch browser, extension build checks, pause/close
│   ├── session.ts                # install extension + log collector wiring
│   ├── logs.ts                   # page/worker console + exception collection (Puppeteer events)
│   ├── optionsPage.ts            # options page UI driver (selects, checkboxes, save)
│   ├── popupPage.ts              # extension action popup driver
│   ├── fixturePage.ts            # fixture pages, content-script readiness, selection
│   ├── shadowDom.ts              # CDP DOM access to closed shadow roots
│   ├── click.ts                  # app-specific select-menu click fallback
│   ├── select.ts                 # Select dropdown driver (options page, language panel)
│   ├── staticServer.ts           # sirv-based HTTP server for fixtures/
│   ├── video.ts                  # opt-in mp4 recording (CDP screencast + ffmpeg) + key-frame dwell
│   ├── withTimeout.ts            # promise timeout helper for diagnostic calls
│   └── artifacts.ts              # failure diagnostics writer
├── fixtures/                     # real HTML pages served over HTTP
│   ├── germanPage.html
│   └── textSelectionPage.html
├── vitest.config.ts              # include: tests/**/*.e2e.ts
├── Dockerfile, docker-compose.yml
└── README.md
```

### Adding tests

- Create `tests/<area>/<scenario>.e2e.ts`; one file is one user flow (or a small
  related group sharing expensive setup).
- Keep assertions and scenario steps in the test file; move reusable UI/DOM
  interactions into `helpers/` split by responsibility (browser, one page/UI
  surface per file).
- Each test file launches its own browser and installs the extension into a fresh
  profile. Tests inside a file may share the browser via a file-level setup, but
  should open their own tabs/fixture pages. Files are independent and run in
  parallel — one Chrome instance per worker — up to `maxWorkers`, which defaults
  to half of the available cores (max 4) and can be tuned with `E2E_WORKERS`.
  Keep files free of shared state outside their own browser profile (fixture
  server ports, artifact directories and extension profiles are per test), and
  set `E2E_WORKERS=1` when a run must be sequential (debugging with
  `E2E_PAUSE=1`, CPU-limited machines).
- Run a subset with `npm test -- tests/page-translator` (or `npx vitest run
  tests/select-translator` inside `e2e/`).
- Fixtures are plain files in `fixtures/`; `startFixtureServer()` serves the whole
  directory over HTTP (address files explicitly, e.g. `${server.url}page.html`).
- Wait for extension page state from Node (`vi.waitUntil` + `page.evaluate`) rather
  than with `page.waitForFunction`: the latter polls with `requestAnimationFrame`,
  which is paused in background tabs, so a predicate on a backgrounded extension
  page (options, history, dictionary, the options tab that pings the content
  script) is evaluated once and then only times out.

## What is tested

### Page translator (`tests/page-translator/bergamotError.e2e.ts`)

Reproduces [translate-tools/linguist#623](https://github.com/translate-tools/linguist/issues/623):

1. The extension is installed into a fresh Chromium profile.
2. The options page is opened and Bergamot is selected in the real
   "Translation module" UI control, then saved.
3. A local HTTP fixture page with German text is opened. The extension content
   script is allowed to initialize.
4. `extension.triggerAction(page)` opens the real extension popup.
5. "Translate page" is clicked in the popup.
6. Console messages and uncaught exceptions are collected from the popup, the
   extension service worker and the page. On the buggy build the service worker logs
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

### Select translator (`tests/select-translator/textSelectionPopup.e2e.ts`)

Uses the default translator (AutoTranslator, first available online provider):

1. Opens a German fixture page and waits for the content script.
2. Selects a sentence with a real mouse drag.
3. Clicks the translate button rendered in the content script's closed shadow root
   (located and clicked through CDP geometry, like a user).
4. Waits for the translated text in the on-page popup and checks it differs from
   the selected text.
5. Presses Escape and checks the popup is removed from the shadow root.

Requires network access to the default online translator.

### Text translator (`tests/text-translator/translateTypedText.e2e.ts`)

Uses the default translator (AutoTranslator, first available online provider):

1. Opens a German fixture page and waits for the content script.
2. Opens the real extension popup, checks that both tabs are present and
   switches to "Text translation".
3. Types a German sentence into the input field.
4. Waits for the translated text in the result area, checks it differs from the
   input and fails fast when the translator reports an error.

Requires network access to the default online translator.

### Page translator (`tests/page-translator/translatePageAndRevert.e2e.ts`)

1. Opens a German fixture page and the real extension popup.
2. Checks the "Page translation" tab with the detected German → English
   language selection.
3. Clicks "Translate page" and waits until the page text is translated, the
   progress counters show translated texts without pending or errors, and the
   button turns into "Show original".
4. Clicks "Show original" and checks that the original page text is restored
   and the button returns to "Translate page".

Requires network access to the default online translator.

### Popup without content script (`tests/popup/popupWithoutContentScript.e2e.ts`)

Opens the extension popup on `chrome://version`, where the content script cannot
run: only the "Text translation" tab must be present (no "Page translation"
tab), and text typed in the popup must still be translated (requires network).

### More scenarios

All of these require network access to the default online translator:

- `tests/text-translator/`: `rememberText` (text and translation restored after
  reopening the popup), `swapLanguages` (swap direction, previous result is
  translated back), `languageSuggestion` (detected language suggestion applied
  to the source language).
- `tests/page-translator/`: `languageDirection` (target language picked in the
  popup, German → Russian), `autoTranslateSite` ("Always translate" site
  preference translates the page on reload), `excludeSelectors` (elements
  matching excluded selectors stay untranslated).
- `tests/select-translator/`: `quickTranslate` (translation appears on
  selection without pressing a button), `selectTranslatorDisabled` (feature
  disabled in settings shows no translate UI), `disabledWhilePageTranslated`
  (disabled while the page is translated, works again after revert).
- `tests/options/`: `targetLanguage` ("Your language" setting changes the
  translation target), `switchTranslatorModule` (Google module selected in
  settings is used for translation).
- `tests/history/historyPage.e2e.ts` and
  `tests/dictionary/dictionaryPage.e2e.ts` (translation appears on the
  corresponding extension page).

## Prerequisites

- Chromium build of the extension: `make build PLATFORMS=chromium` (with the
  Bergamot worker/wasm included, i.e. `make prepare buildThirdparty` first).
  Default path: `../build/chromium` relative to this directory.
- Node.js >= 20.
- Network access to `bergamot.s3.amazonaws.com`.
- [ffmpeg](https://ffmpeg.org/) in `PATH` — only for session recordings
  (`E2E_RECORD=1`); skipped with a warning when missing.

## Run on host

```bash
cd e2e
npm install
npm test
```

`npm install` downloads Chrome for Testing for Puppeteer. If install scripts are
blocked by your package manager, run `npx puppeteer browsers install chrome`.

Test files run in parallel: each worker owns a Chrome instance, so a run takes
about as long as the slowest file. Tune it with `E2E_WORKERS` (for example
`E2E_WORKERS=1 npm test` for a sequential run, or a higher value on a machine
with more cores and a fast connection). All tests hit the real translation
services, so raising it too far trades wall-clock time for rate-limit failures.

Some failures are not product failures. The suite translates through the free
Google endpoints, which throttle bursts of parallel requests and may answer with
an empty or punctuation-only translation; the extension renders that as-is, so a
translated node shows just `.`. Those waits fail fast with a message naming the
degraded response (see `isDegenerateTranslation`/`isCollapsedTranslation` in
`helpers/translation.ts`) instead of timing out on a pattern that never appears.
Re-run the affected test, or lower `E2E_WORKERS` if it keeps happening. The
extension itself reports such a translation as a translator error so the
fallback chain (`Google` → token-free Google → Bergamot) and the scheduler
retries take over instead of showing the broken text.

## Run in Docker

```bash
cd e2e
npm run test:docker
```

The compose service mounts `../build/chromium` as `/extension`, runs headless
Chrome as `pptruser` and passes `E2E_NO_SANDBOX=1` so Chrome can run without the
`SYS_ADMIN` capability.

## CI

The `e2e` job in [`.github/workflows/tests.yml`](../.github/workflows/tests.yml)
installs dependencies, builds the extension for the `chromium` target (reusing
the cached Bergamot third-party build), then runs `npm test` in this directory
with `E2E_NO_SANDBOX=1` since GitHub-hosted Ubuntu restricts unprivileged user
namespaces, `E2E_RECORD=1` to record session videos, and `E2E_WORKERS=4` to run
four test files in parallel on the 4-core runner. Session videos and failure
diagnostics from `e2e/.artifacts/` are uploaded as the `e2e-artifacts` artifact
on every run.

## Environment variables

| Variable              | Default            | Description                                                    |
| --------------------- | ------------------ | -------------------------------------------------------------- |
| `E2E_EXTENSION_PATH`  | `../build/chromium`| Path to the unpacked Chromium extension build                  |
| `E2E_PAGE_URL`        | local fixture      | Page URL to translate instead of the local German fixture      |
| `E2E_NO_SANDBOX`      | unset              | Set to `1` to launch Chrome with `--no-sandbox` (containers)   |
| `E2E_HEADED`          | unset              | Set to `1` to launch Chrome with a visible window for debugging|
| `E2E_PAUSE`           | unset              | Set to `1` to launch headed and wait for Enter before closing the browser after the test|
| `E2E_RECORD`          | unset              | Set to `1` to record mp4 video of tested pages to `e2e/.artifacts/<test-name>/` |
| `E2E_WORKERS`         | half of the cores, max 4 | Number of test files run in parallel; each worker launches its own Chrome with a fresh extension profile |

## Failure artifacts

On failure the test writes the collected console log plus page HTML and
screenshots to `e2e/.artifacts/<test-name>/` (ignored by git).

## Session recording

Set `E2E_RECORD=1` to record an mp4 video for every page target a test drives
(`page.mp4`, `popup.mp4`, …) into `e2e/.artifacts/<test-name>/`, next to the
failure artifacts; recordings are kept for passing runs too. Tests hold key
states (selection, translated text, counters) for a moment with `holdKeyFrame`
so they stay visible in the video.

Frames come from the CDP screencast (`Page.startScreencast`): Chrome pushes a
PNG frame whenever the tested page repaints. Frames are buffered during the
test and encoded when it finishes, repeated at ~10 fps to fill the timeline in
real time, including during static states. The screencast only streams frames
and cannot write a video file, so an encoder is still needed:
[ffmpeg](https://ffmpeg.org/) encodes them to H.264 yuv420p with explicit
limited-range BT.709 conversion and tags, so colors match the browser in every
player. Since a video stream has a fixed frame size, frames are fitted onto a
canvas sized to the largest captured frame — the popup window resizes with its
content, and mixed frame sizes would corrupt the video. Chrome's own recorder
`Page.startScreenRecording` (Puppeteer `page.record()`) would avoid the ffmpeg
dependency, but it records full-range AV1 without quality/bitrate controls,
so light tones clip to white when read as limited range and text looks
blurry. Screenshot polling (`page.screenshot()`) is also avoided: it blocks on
background tabs in Linux headless Chrome
([issue 571157133](https://issues.chromium.org/issues/571157133)) and forces a
full render on every frame. ffmpeg must be in `PATH` — the Docker image
installs it and the CI job ensures it is present; without ffmpeg recording is
skipped with a warning. The CI `e2e` job sets `E2E_RECORD=1`; videos are
uploaded as part of the `e2e-artifacts` artifact.
