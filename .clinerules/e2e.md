---
paths:
  - "e2e/**"
---

# E2E testing rules

## Scope, isolation and layout

- Keep every e2e concern self-contained under `e2e/`: its own `package.json`,
  lockfile, `tsconfig`, Vitest config, fixtures, helpers, tests and Docker files.
  Do not spread e2e config or dependencies across the repository root.
- E2E is a separate test suite from unit tests. Use a `node` test environment, no
  `setupFiles`, and never reuse unit-test browser mocks (jsdom, fake IndexedDB,
  mocked extension APIs). Real browser APIs are the point of e2e.
- Organize tests as `e2e/tests/<area>/<scenario>.e2e.ts`: one user flow per file,
  grouped by feature/UI area. Use a file suffix that cannot be picked up by the
  unit-test runner by accident.
- Put reusable drivers under `e2e/helpers/` split by responsibility (browser
  lifecycle, extension install/session, log collection, one module per UI
  surface, CDP/shadow-DOM access, fixture server, artifacts). Helpers must not
  contain assertions; tests orchestrate and assert.
- Put fixture pages in `e2e/fixtures/`. Fixtures are real HTML files served over
  HTTP, not string snapshots or data URLs, so content scripts run in a realistic
  document with a real origin.

## Real user flows, no mocks

- E2E tests must exercise real product code, real browser APIs and real network
  calls. Never mock services, extension APIs, timers, storage or the UI.
- Interact as a user would: real mouse moves/clicks/drags, real keyboard input,
  real toolbar-action clicks, real settings-page selection. Reading extension
  storage or DOM state is fine for assertions/readiness, not as a shortcut to
  put the app into a state that a user flow should produce.
- When a test depends on an external artifact (models, online translators,
  APIs), do a real fetch, document the network requirement, validate
  inputs/build artifacts up front, and fail with a clear, actionable error.
- Prefer deterministic local HTTP fixture pages over live third-party websites:
  control the text, language, markup and load timing. Allow an explicit env
  override to point a scenario at a live page for manual reproduction/triage.
- Assert user-visible outcomes (DOM text, counters, popup presence/absence,
  console errors). Do not assert minified file names, line/column numbers or
  exact browser-internal stack frames; match stable, meaningful message
  substrings instead.
- Prefer strong deterministic outcome checks over guessing translated words:
  e.g. translate into a language with a distinct script (Russian → Cyrillic)
  to assert the chosen direction; use stopword heuristics only as a loose
  fallback.
- Decide deliberately whether a regression test asserts the fixed behavior
  (fails before the fix, passes after) or documents the broken behavior as a
  reproduction. State that intent in the test name/comment and flip it when the
  fix lands.

## Browser and extension mechanics

- Prefer Puppeteer + Chrome for Testing for browser-extension e2e. Chrome
  removed side-loading flags from branded builds; use Chrome for Testing that
  supports the CDP `Extensions` domain (recent Chromium/Chrome versions) and
  keep Puppeteer, protocol types and browser versions aligned.
- Playwright does not expose a real extension action popup as a first-class
  page; driving extension popups through it requires undocumented hooks/raw
  CDP. Use Puppeteer's extension APIs instead of fighting the tool.
- Launch a persistent browser profile per test file/session, enable extensions,
  and install the unpacked build via the browser API. Derive the extension ID
  from the installed extension; never hardcode it. Build extension URLs from
  that ID.
- Open the real action popup by triggering the extension action on the target
  page (`triggerAction(page)`). This makes the page the popup's active tab,
  matching real active-tab/permission semantics. Do not substitute opening the
  popup URL in a regular tab: tab queries then return the popup tab and
  behavior differs.
- Keep the page under test focused/active before triggering the action. Do not
  open/focus other tabs while the popup is open; action popups close on focus
  loss. Treat popup DOM as a regular page for DOM interaction/log collection.
- Closing the action popup target is asynchronous: wait for the popup target
  to disappear before triggering the action again, or the new popup lookup can
  resolve to the still-closing target.
- Capture logs per context, with source labels. Background/service-worker
  exceptions are not shown in the popup or page console: attach to the
  service-worker target's worker (`console`/`exception`) and to page events.
  Avoid collecting the same event twice through both high-level events and raw
  CDP; a single reliable path is easier to assert against.
- MV3 service workers can stop and restart (~30s idle). Re-attach listeners for
  new targets; do not assume a long-lived worker handle. Service-worker events
  may arrive before/after action dispatch; wait for the target explicitly.
- Extension pages (options, popup, dictionary, history) are ordinary pages at
  `chrome-extension://<id>/...`. Navigate to the real page when a flow starts
  there; prefer real UI controls over storage writes.
- Offscreen documents are hidden extension targets, not tab pages. They are not
  covered by ordinary page listeners; attach CDP per target only if a test
  actually needs their logs.
- Content scripts need a real HTTP(S) page. A content-script execution realm can
  appear before the script's message listeners are registered: verify readiness
  with an explicit ping/message from an extension page rather than assuming the
  realm implies readiness.
- Browser UI language drives extension defaults (default target language,
  localized labels). Set the browser locale explicitly for deterministic tests.
  Do not depend on translated UI text for selectors when a stable attribute or
  class exists.
- Some Chromium-only behavior (offscreen workers, message size limits) differs
  from Firefox's MV2 path, and Puppeteer's Firefox (WebDriver BiDi) cannot
  drive extension contexts at all: `Extension.triggerAction()`/`workers()`/
  `pages()` and `page.extensionRealms()`/`Page.createCDPSession()` are
  unsupported over BiDi, extension pages/popup/background logs are not exposed,
  and the origin is `moz-extension://<uuid>`. Chromium-only e2e; a Firefox
  suite needs a separate harness. Never assume a Chromium test covers Firefox.
- `extension.triggerAction(page)` works for any tab target, including
  `chrome://` pages — use a special page (e.g. `chrome://version`) to test the
  popup without a content script.
- The popup builds its tab list on mount from a short content-script ping. For
  flows that need the "Page translation" tab, wait for content-script
  readiness (`waitForContentScriptReady`) from an extension page before
  triggering the action.
- Do not assert a clean/empty extension log: the background logs benign
  exceptions (e.g. install-time injection into `about:blank` and extension
  pages: `Cannot access contents of url ...`). Keep logs in failure
  diagnostics and assert user-visible outcomes instead.

## Waiting, polling and timeouts

- Never use fixed sleeps as synchronization. Use built-in waiters:
  - Vitest `vi.waitUntil(callback, { timeout, interval })`: retries falsy
    results, fails fast on thrown errors, and resolves with the truthy value.
  - Vitest `vi.waitFor(callback, { timeout, interval })`: retries when the
    callback throws/rejects, resolves with the callback's value.
  - Vitest `expect.poll(fn, options).matcher(...)`: retries until the assertion
    passes; use it for assertion-shaped waits.
  - Puppeteer `waitForFunction` for in-page predicates (awaits async
    predicates and truthy values), `waitForTarget` for new targets, and
    `Locator` (`waitHandle`, `click`, `fill`) for auto-waiting on
    presence/visibility/stable box/enabled state.
- `waitForFunction` defaults to `polling: 'raf'`: it evaluates the predicate once
  and then retries only on animation frames (Puppeteer `RAFPoller`), and
  animation frames are paused in background tabs. A predicate on a page that may
  be in the background therefore gets a single attempt and can only time out —
  extension pages (options, history, dictionary) usually sit behind the fixture
  page. Poll such state with `vi.waitUntil` + `page.evaluate` from Node, as
  `waitForContentScriptReady` and `waitForStoredAppConfig` do, or pass a numeric
  `polling`.
- Pick the waiter whose error semantics match the condition: fail-fast waits for
  "any unexpected error must abort", retry-on-throw waits for transient
  browser/IPC errors, assertion polling for expected-value transitions.
- Use `ElementHandle`/`Locator` only while they are valid; React re-renders can
  detach handles. Prefer fresh lookups or locators that re-resolve on retry.
- Timeouts are failure caps, not sleeps. Set a file-level baseline for heavy
  shared costs (browser boot, model download) and a per-test override only when
  that test has concrete extra cost. Network/model-dependent waits need generous
  caps and a clear timeout diagnostic.
- Fast-fail known alternate failures (e.g. missing download/network) by throwing
  from inside a waiting predicate that is documented to fail fast, rather than
  waiting for a long timeout.
- When waiting on collected logs/events, poll a labelled in-memory collection
  and return/throw from the predicate; enrich timeout errors in the test's
  catch block with full diagnostics.
- Negative UI assertions (a disabled feature must not show its UI) are a
  bounded observation window after the action; comment it as a deliberate
  window so it is not mistaken for a synchronization sleep.
- Free translation providers answer with a degraded result (empty or
  punctuation-only text) when they throttle a burst of runs. Treat that as
  infrastructure, not a product regression: validate translation results in
  waits (`isDegenerateTranslation`/`isCollapsedTranslation` in
  `helpers/translation.ts`) and fail fast with a clear message instead of
  waiting for a pattern that can never appear.
- After changing settings/preferences through the UI, wait for the state to be
  persisted before reloading/reopening: `chrome.storage.local` `appConfig`,
  extension IndexedDB (e.g. `autoTranslation`/`sitePreferences`), or re-read the
  control's displayed value — UI state updates before the async backend write
  completes.

## UI interaction techniques

- Prefer Puppeteer Locators and stable CSS/BEM class selectors for normal
  controls. Use text selectors only for user-facing text that is locale-stable
  (or after pinning the locale).
- Form controls built from custom widgets (dropdowns, selects, popovers) need
  care:
  - Scroll the trigger into the viewport center before opening; poppers may
    mark themselves hidden/escaped when clipped or offscreen
    (`visibility: hidden`, `pointer-events: none`).
  - A pointer click can fail because the element is detached, `display: none`,
    or flagged hidden with a zero-sized box. On failure, collect diagnostics
    (connected, rect, computed visibility/display, popup attributes, list
    classes), then use a deliberate fallback.
  - Menu-like widgets may select the item under their hover/cursor state rather
    than the DOM node clicked. Move/hover the target option first and give React
    a tick to update cursor state before clicking; verify the widget's displayed
    value changed and retry with a live DOM lookup if needed.
  - If a menu closes, reopen via the real trigger before retrying.
  - Real pointer interaction is preferred. Programmatic `el.click()` is only a
    fallback for handlers known to accept it; controls built on press hooks may
    ignore synthetic/virtual clicks.
  - react-elegant-ui `Select` keeps menus of closed selects mounted: scope
    option lookup to the open list (`.Select-List_visible [role="option"]`).
    Several selects on one page may share identical option lists (`from`/`to`
    languages), so an unscoped lookup can change the wrong select.
  - Select triggers toggle via pressable pointer events (`onPress`);
    synthetic DOM clicks are ignored and a press may be intercepted (clipped
    popup). Verify `aria-expanded="true"` after pressing and fall back to the
    keyboard path (`focus()` + `ArrowDown` opens on keyup); keep this in the
    shared select driver.
  - react-elegant-ui `Checkbox` renders its label as a sibling linked by
    `aria-labelledby`/`for` (not an ancestor), and `Spoiler` is native
    `<details>`/`<summary>`. Use the shared helpers for these widgets.
- Hidden tab panes/views are often still rendered. Scope queries to the active
  pane/container (e.g. by a container class); global selectors like
  "all language selects" or "all buttons with text" will collect duplicates
  from hidden panes.
- Open shadow roots can be traversed with Puppeteer's deep combinators/selectors.
  Closed shadow roots are invisible to page JS and standard selectors:
  - Use CDP `DOM.getDocument({ depth: -1, pierce: true })` and walk
    `children`/`shadowRoots`/`contentDocument`.
  - Use `DOM.resolveNode` + `Runtime.callFunctionOn` (or `DOM.getOuterHTML`)
    to read state/text; use `DOM.getBoxModel` coordinates with real
    `page.mouse` clicks for interaction.
  - Give the CDP probe typed protocol types; enable `DOM` once per session;
    dispose the session on cleanup; expect transient empty/zero boxes while UI
    animates and retry.
- Simulate real text selection with mouse drag over the rendered text rectangle
  (viewport coordinates), then read `window.getSelection()` to verify the
  selection actually happened. Selection-triggered UI (button/popup) depends on
  real pointer events, not synthetic selection.
- Use `page.keyboard` for Escape/Enter/shortcuts. Focus matters: real key events
  must land on the focused element/document; shadow-DOM events retarget at the
  host, and document-level listeners may still receive non-stopped phases.
- When an interaction is inherently app-specific (custom widget behavior,
  closed shadow DOM geometry, hover-cursor menus), isolate it in one small
  helper with diagnostics instead of scattering workarounds through tests.

## Structure, lifecycle and isolation

- Reuse expensive setup within a file when safe (file-level promise-returning
  setup hook) and isolate tests by opening fresh tabs/pages/fixture URLs.
  Do not rely on test order or shared mutable browser state.
- Register cleanup (`onTestFinished`) immediately after acquiring each resource
  (browser, server, CDP session, temporary files). Prefer framework cleanup
  hooks over `try/finally` for resource disposal; use explicit try/catch when
  behavior under test requires it. Vitest runs `onTestFinished` callbacks in
  reverse registration order: register browser/page cleanup first so
  later-registered flushes (video recording stop, artifact writes) run before
  the browser closes.
- Do not assume ordering between `onTestFailed` and `onTestFinished`: write
  failure artifacts and enrich errors inside the test's own catch while pages
  and browser are alive, or make cleanup ordering explicit. Never depend on
  cleanup having not closed the browser when collecting diagnostics.
- Do not assume a cached handle/page stays usable after navigation, re-render or
  popup focus changes. Re-resolve or check connectivity.
- Tests that use external network services/models are slower and may rate-limit:
  test files run in parallel by default, capped by `maxWorkers` (default: half the
  cores, max 4) and tunable with `E2E_WORKERS`. Each worker launches its own
  browser with a fresh extension profile, so files must not share state outside
  their own profile/artifacts. Keep e2e out of the default unit-test command;
  provide explicit scripts/filters for subsets.
- Use environment variables for machine-specific inputs: extension build path,
  optional page URL override, headed/debug/pause mode, sandbox flags. Validate
  extension build contents up front (manifest, background script, third-party
  workers/wasm) and fail with an actionable message.
- Prefer fresh browser profiles for isolation. If deliberately reusing a profile
  to cache downloads, ensure tests remain independent of pre-existing settings/
  storage; state assumptions in docs.

## Diagnostics, artifacts and debugging

- Collect console messages and uncaught exceptions from all relevant contexts
  (popup page, service worker, page/content script, and offscreen targets when
  explicitly needed) with context labels. Print or attach them on failure.
- On any failure, write diagnostic artifacts to a git-ignored per-test directory:
  collected logs, page HTML and screenshots, plus target/URL summaries. Guard
  every artifact write independently so one detached frame does not hide the
  original error; enrich the thrown error message with diagnostics while it is
  still possible to read pages.
- Include useful state in diagnostics: browser version, extension ID, page and
  popup URLs, target types/URLs, current/selected text, widget counters or
  visibility attributes. Keep artifacts bounded (avoid dumping binary/large
  payloads).
- Never poll `page.screenshot()` for timed capture or diagnostics: in Linux
  headless Chrome `Page.captureScreenshot` never returns for a background tab
  ([Chromium 571157133](https://issues.chromium.org/issues/571157133)). Capture
  frames with CDP `Page.startScreencast` instead, and wrap diagnostic
  `screenshot()`/`content()` calls in a timeout that skips the write on
  timeout.
- Session recording (opt-in `E2E_RECORD=1`) is diagnostic: recording/encoding
  failures are warnings, never test failures. Record each page target
  separately (`recordPageVideo` → `page.mp4`, `popup.mp4`, …), dwell key states
  with `holdKeyFrame(~1s)` so results/counters are visible, and flush a page's
  recording before closing that page. Windows and popups resize during a test,
  so frames are encoded at stop onto one canvas sized to the largest frame
  (a video stream has a fixed frame size) with ffmpeg H.264 limited-range
  BT.709 — Chrome's native `Page.startScreenRecording` outputs full-range AV1
  without quality control (washed-out colors, blurry text).
- Provide an opt-in debug/pause mode that launches a headed browser and keeps
  it open at the end for inspection: print extension ID, URLs and where to look
  (service worker inspect link in `chrome://extensions`, popup right-click →
  Inspect), then wait for Enter. Read from the controlling terminal (`/dev/tty`,
  `CONIN$` on Windows) so it works from test workers, with a fallback timeout
  for non-interactive environments.
- When a step fails, first inspect diagnostics: connected/detached node state,
  computed visibility/display, layout rect, popper attributes, list/menu
  classes, current UI value and collected console context. Add temporary
  logging only when the failure cannot be explained by artifacts.

## Environment, Docker and CI

- Host prerequisites: Node >= 20, installed e2e dependencies (browser download
  included), built extension artifacts in the configured path, and network for
  real external dependencies. Missing browser errors should point to the
  browser-install command; incomplete builds should name the missing files.
- Validate e2e changes with `cd e2e && npm run typecheck` and the affected
  tests: root `npm run lint`/prettier skips `e2e/` (listed in
  `.prettierignore`), so the e2e tsconfig is the type gate. Session recording
  needs `ffmpeg` in `PATH` (Docker image installs it, the CI job ensures it);
  without it recording is skipped with a warning.
- Containerize e2e with a pinned official Puppeteer image matching the package
  version: it bundles Chrome for Testing and required system libraries. During
  image build skip the duplicate browser download; run as the image's
  non-root user; mount the built extension read-only; use an init process;
  disable Chrome sandbox only in containers (or grant `SYS_ADMIN`) and disable
  `/dev/shm` usage as needed. Keep container dependencies in sync with the e2e
  package (avoid stale lockfile/`npm ci` mismatches).
- Headless Chrome for Testing is the default; keep a headed mode for manual
  observation (requires display or Xvfb in containers). Ensure the browser
  locale/UI language is pinned (`--lang`) for deterministic labels/defaults.
- Document networked tests and external endpoints in the e2e README. CI should
  run e2e explicitly (separate command), keep artifacts on failure, and avoid
  retries masking real flakiness; fix flaky waits/selectors instead.
  `upload-artifact@v4` skips hidden paths by default: uploading the
  `e2e/.artifacts` directory needs `include-hidden-files: true`.

## Dependencies and maintainability

- Prefer built-ins and mature, small packages over custom infrastructure:
  Vitest's wait/poll utilities, Puppeteer's Locators/events/CDP, Node
  `http`/`fs`; a small static file middleware for fixtures; official CDP type
  packages. Pin versions aligned with the browser/Puppeteer versions.
- Avoid Jest-oriented, inactive or niche packages for Puppeteer assertions and
  console capture; they usually lack extension popup/service-worker/closed-shadow
  support and add maintenance risk. Do not swap test runners for a tool that
  cannot reproduce real extension action-popup behavior.
- Keep custom helpers minimal, typed, and app-specific. Isolate workarounds with
  comments explaining the trade-off (e.g. popper-hidden menu fallback, closed
  shadow root geometry, hover-cursor menu selection) so they can be removed when
  the underlying library/browser behavior changes.
- Write helper code to the same standard as product code: TypeScript strict,
  formatted by the formatter, lint-clean, spell-check directives for tool names,
  no dead code. Avoid giant "god" helper files; split by responsibility and keep
  tests declarative.
- Avoid modifying product code for testability unless the change is a minimal,
  behavior-neutral seam; real user flows remain the source of truth.
- Document significant decisions and trade-offs (tool choice, real network
  requirements, fixture strategy, known browser-specific workarounds) in a
  short e2e README instead of duplicating code/config inventories.

## TypeScript and page-evaluation notes

- Page functions passed to `evaluate`/`waitForFunction` are serialized: no
  closures over Node values, no imports; pass arguments explicitly and return
  JSON-serializable values.
- Extension globals (`chrome.*`) may not be typed in the e2e tsconfig; define
  local structural types inside page functions instead of relying on ambient
  types. Prefer reading extension state via those APIs only for assertions or
  readiness checks.
- Prefer official protocol types for CDP calls and `CDPSession.send` typing over
  hand-written response casts. Keep page helpers typed with Puppeteer's
  `Page`/`ElementHandle`/`Locator`/`WebWorker` types.
- Keep imports of test-runner APIs explicit in helpers/tests (`vi`, `expect`)
  and follow repository import-order/lint/format conventions even for tests.
