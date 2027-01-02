# Commands & tooling

- NEVER call `run_commands` for ANY purpose: not verification (the user
  runs all of it), not read-only exploration (`ls`, `find`, `grep`, `cat`
  included). It overrides any plan-mode or tool hint offering read-only
  shell inspection. Discover files via `search_codebase` / `read_files`;
  if the layout stays opaque, ask the user for a listing.
- Never read `node_modules`; use public types, docs, and first-party code.
- Definition of done (in order): `npm run lint` (tsc --noEmit + prettier
  check + eslint, zero warnings) -> `npx vitest run` (node + browser
  projects) -> `npm run build` (verify worker chunks land in `dist/` and
  `dist/esm/`) -> `npm run test:package` (builds, packs the tarball, publint,
  then smokehouse runs the `examples/` projects across the Node/pm matrix).
- When presenting changes, attach the relevant verification subset and
  what to check; never declare done without it.

# Communication

- Every response ends with a conclusion block: what was found/decided plus a
  concrete proposal. Reasoning goes above it; never bury the ask.
- Never present a guess as fact: label unproven claims as hypotheses until
  demonstrated by evidence or an experiment.

# API design principle

Injectable for everything, optional for the obvious, required for the
contextual. Applies to every new translator, engine, provider, and adapter.
Prefer composition over inheritance: share behavior through factories and
small collaborators and delegate instead of subclassing.

# Signature convention

Required dependencies are positional constructor arguments; optional
configuration lives in an options bag. A required dependency never hides
inside an options object.

# Formatting

Prettier is the sole formatting authority (`.prettierrc`). Never hand-wrap
or hand-fix style — run `npm run prettify` or use the editor formatter.

# Testing

- Tests are executable specifications: assert observable behavior and
  invariants through public APIs. Mock only system boundaries (fetchers,
  filesystem, clocks); never mock the unit under test. Real-resource
  integration/probe tests stay mock-free.
- Put expensive shared setup in a file-level promise-returning `beforeAll`
  and load only what that file uses: `beforeAll(() => preload([...]), 180_000)`.
  When a hook only returns one promise, return it directly instead of wrapping
  it in `async`/`await`. Keep download/setup cost out of per-test timeouts.
- Timeouts are failure caps, not sleeps. Set a file-level extended
  `vi.setConfig({ testTimeout })` for the file's baseline when engine/WASM boot
  or other shared overhead exceeds Vitest's default; add a per-test timeout
  only when that test has a concrete extra cost (large stress loop, multiple
  heavy model loads, parallel boots, live-network check). Never add a large
  unexplained timeout.
- Use `onTestFinished` for per-test cleanup (dispose engines, translators,
  workers; clear intervals; restore spies and globals), registered immediately
  after acquiring the resource. Never wrap test bodies in `try/finally` for
  cleanup; `try/catch` is appropriate only when rejected behavior is asserted.
  Reserve `afterAll` for file-/describe-scoped shared resources. Exception:
  when deletion sequencing itself is the asserted behavior, delete explicitly
  inline.
- Prefer hermetic, deterministic tests: inject fakes for external systems and
  isolate unavoidable live-network checks in a dedicated test. Do not depend on
  wall-clock timing, shared mutable module state, or test order; if order is
  inherently required, document it.
- One behavior per test with a descriptive name; keep assertions focused on
  outcomes, and make stress/perf tests state their workload and thresholds.
  Use minimal purpose-built fixtures that still mirror real input shapes.
- Tests are excluded from eslint but remain type-checked by tsc and checked by
  prettier; keep them clean and warning-free anyway. Run the relevant test
  file(s), then the full Vitest projects per the done definition.

# Documentation

- Docs record only significant decisions with rationale and trade-offs; never
  restate code/config (API inventories, entity tables, workflow steps, config
  values, stale roadmaps). Before writing/restructuring docs, explain what
  will be documented and what is deliberately left to code/rules. Prefer short
  module READMEs; link instead of duplicating and delete superseded docs in
  the same task.
- Every package, project, or tool mention gets a link (npm, GitHub, or registry
  URL); claims about third-party projects need fetched evidence, never memory.

# Memory maintenance

At the end of every task, and whenever the user states or corrects a constraint,
check whether it is a durable rule: cross-task, general, not already captured
in code/config/docs, and true of the repo as it stands (never intentions):

- Repo-wide -> this file; area-specific -> that area's conditional rules
  file (`paths:` frontmatter).
- Merge and dedupe on append; rewrite rather than pile up.
- Never record task state, unlanded designs, machine/editor observations,
  or one-off specifics. When in doubt, leave it out.
- Fix or delete rules that stop matching reality, in the same task. Keep this
  file under ~100 lines; it is injected into every task.
- List memory edits separately from code changes so the user can reject them.