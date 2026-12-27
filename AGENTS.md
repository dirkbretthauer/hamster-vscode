# Copilot Instructions – hamster-vscode

VS Code extension that runs and visualises [Hamster Simulator](https://www.java-hamster-modell.de/)
programs (`.ham` files) with an integrated simulator webview, terrain editor, and debugger.

## Architecture

- **`lang/`** – strict TypeScript ES modules, no build step
  of their own, loaded by webpack both for the
  extension host (`src/diagnostics.ts` statically imports `hamster-semantics.ts`) and for the
  webviews, whose modules import them directly and get them bundled into their own scripts:
  - `hamster-lexer.ts` – tokenizes `.ham` source
  - `hamster-parser.ts` – recursive-descent parser producing the AST of `hamster-ast.ts`.
    `parseProgram` reads the program-type marker comment (`ProgramType`: imperative,
    object-oriented or class) and parses classes unless `compatibility: false`; it also exports
    `parseExpression` for debugger evaluation, `collectProgramErrors` (every recoverable syntax
    error) and `collectExecutableLines` for breakpoints
  - `hamster-ast.ts` – the AST the parser produces: the `ASTNodeType` constants, one interface per
    node, and the `Statement`/`Expression`/`AstNode` unions. Modules that only walk the AST import
    it from here, not from the parser
  - `hamster-semantics.ts` – the checks after parsing (unknown names, duplicate classes, type
    mismatches, uninitialized variables, missing returns); `collectDiagnostics` runs the syntax
    check and then these, for the Problems panel and the simulator's compile check
  - `hamster-runner.ts` – generator-based (`function*`) interpreter that walks the AST and yields
    `{ kind: 'instruction', ... }` / `{ kind: 'needsInput', ... }` steps for the UI. It keeps
    program and thread state, the public step API, and statement and expression evaluation
  - `hamster-state.ts` – types only: `ProgramState`, `ThreadState`, the `RunnerYield` union the
    generators yield, `RunnerGenerator<T>` for their signatures, and the `Interpreter` the runner
    hands its factories. The factories import these instead of the runner
  - `hamster-calls.ts`, `hamster-construction.ts`, `hamster-assignment.ts` – the interpreter parts
    that evaluate code themselves: method calls and the one library dispatch path
    (`dispatchLibraryMethodGen`); `new`, constructors and static initialization; assignment
    targets. Each exports a factory (`createCalls`, …) the runner calls once with its
    `evalExpressionGen`/`executeStatementGen`, so they do not import the runner
  - `hamster-java-value.ts` – the `JavaValue` union of every value a program computes, and one
    type guard per kind (`isJavaObject`, `isClassReference`, `isHamsterObject`, `isUserInstance`,
    …). Values travel through the runner as `unknown`; read one only after narrowing it with these
    guards, not with `__kind` string checks or casts. It imports only types, so any module can use it
  - `hamster-values.ts` – Java value semantics: `int` arithmetic, casts, equality, defaults,
    declared-type conversion, array creation and index bounds
  - `hamster-scopes.ts` – variable, field and callee-name lookup
  - `hamster-signals.ts` – `RunnerPause`, the return/break/continue signals and the recorded Java
    stack of an uncaught error
  - `hamster-exceptions.ts` – the Java exception model used by the runner: exception values and
    their methods, the built-in exception hierarchy `catch` matches against, `javaException(type,
    message)` for throwing catchable exceptions, and `normalizeBuiltinFailure`, which turns runtime
    errors tagged with `hamsterExceptionType` into catchable exceptions
  - `hamster-concurrency.ts` – thread, monitor, `java.util.concurrent` and `Timer` operations the
    runner intercepts before the runtime adapter, because they block by yielding to the scheduler;
    java.util.concurrent calls dispatch through its `CONCURRENT_METHODS` table
  - `hamster-classes.ts` – the class model's lookups: `main` selection, method lookup and overload
    choice by argument count, field owners, subtype checks, class literals and enum constants.
    Running constructors and static initializers is in `hamster-construction.ts`
  - `hamster-collections.ts` – collection lookups Java decides with user `equals`/`hashCode`
    (`contains`, `indexOf`, `Set.add`, `Map.get/put/remove`, …) and for-each elements; the runner
    passes its `invokeInstanceMethodGen` in the lookup context to run those methods
  - `hamster-evaluation.ts` – debugger evaluation support: the read-only check, the copy of the
    state an evaluation runs against, and its step budget (`evaluateExpression` itself stays in
    the runner)
  - Imports among these `lang/` modules go one way: the runner imports the modules above, and
    none of them imports the runner
  - `hamster-scheduler.ts` – the cooperative scheduler: thread records and picking, thread life
    cycle, the simulation clock, deadlock reporting and `step()`. It imports the runner (the
    runner reaches it only through `state.program.scheduler`). Its `Scheduler` interface groups the
    operations by facility (`threads`, `locks`, `coordinators`, `timers`). The last three come
    from modules it passes a shared context (current thread, thread creation, clock), so that
    only the scheduler imports the runner:
    `hamster-locks.ts` (monitors, `ReentrantLock`, `Condition`, `Semaphore`),
    `hamster-coordinators.ts` (latches, barriers, exchangers, blocking queues, `FutureTask`s and
    thread pools) and `hamster-timers.ts` (`java.util.Timer`). All four share
    `hamster-parking.ts`: thread states, the one `park()` loop every blocked thread waits in, and
    the errors blocking operations throw
  - `hamster-terrain.ts` – pure `.ter` terrain file parser/serializer, shared by the simulator
    webview (`src/webview/simulator/`) and the terrain editor webview (`src/webview/terrainEditor/`)
  - `hamster-api.ts` – the built-in Hamster API: one table of hamster commands (German name,
    aliases, whether the debugger stops before it) that the runner's call dispatch, the diagnostics
    and the simulator's runtime adapter derive their name lists from, plus the `Hamster` constants
  - `hamster-char.ts` – Java `char` values (interned `{ __kind: 'char', code }` objects), used by
    the runner and `hamster-java-lang.ts`
  - `hamster-java-library.ts` – the Java standard library the simulator provides, behind
    `createJavaLibrary`, which a runtime adapter falls back to for every class it does not handle
    itself. It dispatches to `hamster-java-lang.ts` (`String`/`Math`/`Integer`/`StringBuilder`/
    `System.out`/`Scanner`), `hamster-java-time.ts` (`java.util.Date`/`Calendar` on the
    simulation clock), `hamster-java-util.ts` (collections and `Random`) and
    `hamster-java-concurrent.ts` (the `Thread`, `Timer` and `java.util.concurrent` objects, whose
    blocking operations run in `hamster-concurrency.ts`)
- **`src/`** – TypeScript, the VS Code extension host:
  - `extension.ts` – activation, commands (`hamster.openSimulator/compile/run/step/stop/reset`)
  - `hamsterPanel.ts` – webview *panel* lifecycle/host integration only (creates the panel, loads
    the program, its class files and terrain, wires `postMessage`) — the simulator's
    engine/runtime/debugger/renderer/UI code itself lives in `src/webview/simulator/*.ts` (see
    below), not in this file
  - `simulatorHtml.ts` – `buildSimulatorHtml`, the simulator webview's HTML shell (CSP, nonce,
    script and asset URIs, the program and terrain passed in)
  - `hamsterClassResolver.ts` – finds the class-program sources next to a program, which the panel
    and the debug session load with it
  - `puzzleCatalog.ts` – the bundled puzzle pack, with no `vscode` import: `parseCatalog`
    validates `puzzles/manifest.json`, `flattenCatalog`/`nextAfter` give the play order across
    levels, and `PuzzleProgress` keeps the learner's done marks, position and copied files by
    puzzle id over a `Memento`-shaped store
  - `puzzles.ts` – the host side of the puzzles: `hamster.openPuzzle` (Quick Pick, copy the starter,
    terrain and class sources into `hamster-puzzles/<folder>` without overwriting unasked, open the
    starter and the simulator; the German task text and the solution stay in the extension and the
    task goes to the simulator's task panel),
    `nextPuzzle`, `markPuzzleDone`/`NotDone`, `resetPuzzleProgress`, the status bar item and the
    `hamster.puzzleActive`/`hamster.puzzleDone` context keys. Progress is in `globalState`
  - `terrainResolver.ts` – picks the `.ter` file that belongs to a `.ham` program
  - `diagnostics.ts` – runs `collectDiagnostics` on open/change for red-squiggle errors
  - `terrainEditor.ts` – custom editor *lifecycle/host integration* for `.ter` terrain files — its
    paint/drag/undo editor and canvas rendering live in `src/webview/terrainEditor/*.ts`
  - `hamsterDebugSession.ts` – Debug Adapter Protocol implementation for step debugging
  - `utils.ts` – shared host helpers: nonce generation, `getWebviewSimulatorScriptUri`/
    `getWebviewTerrainEditorScriptUri` for resolving the bundled `dist/webview/*.js` script URIs,
    and `createKeyedDebouncer`
  - `webviewProtocol.ts` – typed/validated host ⇄ webview `postMessage` message shapes and type
    guards; the single boundary contract both webviews and both host classes depend on. Each
    direction has one validator per message type in a table keyed by the message union, so a new
    message type without a validator fails to compile; both sides validate what they receive
- **`src/webview/`** – TypeScript ES modules with no build step of their own — same convention
  as `lang/`. The actual webview runtime
  implementations, bundled by webpack into `dist/webview/*.js` and loaded via `<script src>` from
  the HTML each host class emits:
  - `shared/` – terrain helpers used by *both* webviews: `terrainCanvasRenderer.ts` (grid, corn,
    wall and fallback hamster sprite drawing), `terrainEngineState.ts` (the terrain model) and
    `terrainHitTest.ts` (cell hit-testing) — on top of `lang/hamster-terrain.ts`'s
    `.ter` codec (stage 1), which both bundles also depend on
  - `simulator/` – the simulator webview: `engine.ts` (terrain + hamster state machine, built-in
    API), `runtime.ts` (the runtime adapter that connects the runner in `lang/` to the
    engine: hamsters, `Territorium` and terminal input, with the Java library from
    `lang/hamster-java-library.ts` for everything else), `session.ts` (the DOM-free
    `ProgramSession`: the loaded program, its compile check, start/step/stop, the thread waiting for
    terminal input, and the one tick timer, so the toolbar, the debugger and the test harness drive
    one program the same way), `renderer.ts` (canvas rendering incl. sprite
    tinting), `debugger.ts` (breakpoints/step/continue/stack/scopes/variables/evaluate),
    `terrainPicker.ts` (the toolbar's terrain dropdown, filled from the host's `terrainList`),
    `markdown.ts` (the pure Markdown subset parser for task texts) and `taskPanel.ts` (the puzzle
    task panel above the territory, built from DOM nodes only, never `innerHTML`), `index.ts`
    (DOM bootstrap, toolbar wiring, `window.addEventListener('message', ...)` dispatch, terminal
    input, zoom/speed controls) — bundled as `dist/webview/hamster-simulator.js`
  - `terrainEditor/` – the terrain editor webview: `engine.ts` (terrain edit state), `renderer.ts`
    (untinted canvas rendering), `index.ts` (paint/drag/undo bootstrap, stroke coalescing) —
    bundled as `dist/webview/hamster-terrain-editor.js`
- **`puzzles/`** – the shipped puzzles and `manifest.json` (version 2), which lists levels and
  puzzles. A puzzle is one folder `puzzles/<id>/` with `task.md` (German Markdown shown in the
  simulator), `start.ham` (the empty starter), `solution.ham` (shown read-only on request),
  `start.ter` and optional class sources; `media/walkthrough/` holds the Get Started pages. Add a
  puzzle by adding its folder and listing it in the manifest; `test/puzzleCatalog.test.ts` checks
  the pack
- **`syntaxes/hamster.tmLanguage.json`** – TextMate grammar for syntax highlighting
- **`spec/`** – Local copies of the reference language spec

**Reference implementation**: the authoritative language behavior comes from the real Java
Hamster Simulator sources, not just docs. When verifying language semantics, check:
`D:\Projects\hamstersimulator-v29-06-eclipse\hamstersimulator-v29-06-eclipse\hamstersimulator-2.9.6\spec\hamster-language.md`
(spec) and the Java sources under `...\hamstersimulator-2.9.6\de\hamster\` (e.g.
`de/hamster/debugger/model/{IHamster,Hamster,Territorium,Territory}.java` for the built-in API,
`de/hamster/compiler/model/Precompiler.java` for program-type wrapping). Prefer the Java source
over the markdown spec if they ever disagree, since the spec is a human-written summary of it.

## Working on language features

Use the `hamster-language` skill (`.agents/skills/hamster-language/SKILL.md`) whenever adding or
changing keywords, operators, statements, expressions, or other `.ham` language behavior — it has
a step-by-step guide for touching the lexer/parser/runner/grammar together and a "Current Feature
Gaps" backlog list. Keep that gap list in sync with reality: if a fix closes a gap (or the gap
description turns out to be wrong, e.g. dead code paths), update the skill file too.

Key conventions:
- AST nodes are plain objects: `{ type, ...fields, loc: { line, column } }`, typed in
  `hamster-ast.ts` as one interface per node in the `Statement`/`Expression` unions, so a
  check of `node.type` against `ASTNodeType` narrows the node.
- The runner must `yield*` when delegating to sub-generators (cooperative multitasking with the UI).
- The parser uses a checkpoint/rollback pattern (`tryParseFunction`) for speculative parsing of
  ambiguous constructs — follow the same pattern for new ambiguous grammar.
- Every new AST node type needs an `ASTNodeType` constant and an interface in `hamster-ast.ts`'s
  `Statement` or `Expression` union *and* a matching `case` in `hamster-runner.ts`'s
  `executeStatementGen`/`evalExpressionGen`.

## Build & test

```bash
npm install            # Node 24 (.nvmrc); tests import lang/ and src/webview/ directly
npm run compile       # webpack build
npm run typecheck      # strict tsc over the extension host, lang/, src/webview/, and the tests
npm run lint           # eslint with typescript-eslint's type-aware rules (eslint.config.mjs)
npm run watch          # webpack --watch
npm run package         # production build + vsce package (.vsix)
```

There is no automated Extension Development Host / webview test suite. `npm test` does run fast,
VS-Code-independent regression coverage: `scripts/language-smoke.ts` (lexer/parser/runner) and
`node --test` over the suites in `test/`: the simulator (`simulationIntegration`,
`simulatorRuntime`, `programSession`, `debuggerVariables`), the scheduler and timers, semantic
diagnostics, executable lines, terrain files and their resolution, class-source resolution, the
debug session, the terrain editor, the keyed debouncer and the host/webview message guards.
`scripts/test-helpers/simulationHarness.ts` runs a program in the simulator without a webview. The tests and their
helpers in `scripts/test-helpers/` are TypeScript too, type-checked through `tsconfig.test.json`.
Host modules import siblings without an extension, so tests load them with `loadHostModule`, which
also supplies the `vscode` mock in `mockVscode.ts`. After a change:
1. `npm test`
2. `npm run compile`, `npm run typecheck` and `npm run lint` (CI runs all three). `lang/`, `src/webview/` and the tests
   are strict TypeScript. Webview globals are declared in `src/webview/globals.d.ts`, and fields added to
   `Error` in `lang/global.d.ts`
3. Press F5 in VS Code to launch the Extension Development Host
4. Open a `.ham` file and verify syntax highlighting, parser diagnostics (Problems panel), and
   correct simulator behavior for the changed feature

## Conventions

- TypeScript in `lang/` and `src/webview/` runs unbuilt in Node (tests and scripts import it directly, using Node's type
  stripping), so it may only use erasable syntax: no `enum`, `namespace` or constructor parameter
  properties (keep `Object.freeze({...})` constants), and type-only imports must say `type`.
  Import other modules with their real extension (`./hamster-char.ts`); webpack and `tsc` accept it
  through `rewriteRelativeImportExtensions`. `tsconfig.json` enforces both rules
  (`erasableSyntaxOnly`, `verbatimModuleSyntax`) for the extension host too.
- Keep `src/diagnostics.ts` in sync if parser error shapes change (`HamsterParserError` /
  `HamsterLexerError` must carry `line`/`column` for diagnostics to work).
- `.ham` programs pair with optional `.ter` terrain files of the same base name in the same folder.

## Coding style

These are general readability best practices to follow in new/changed code, even where the
existing code doesn't consistently follow them yet. Prefer small, incremental improvements in
touched code over large unrelated reformatting.

- **Naming** – Use descriptive, intention-revealing names (`parseWhileStatement`, not `pWS` or
  `handle2`). Avoid abbreviations except well-known ones (`ast`, `loc`, `idx`). Booleans read as
  predicates (`isTypeKeywordAhead`, `hasWall`), not flags (`typeFlag`).
- **Function size & focus** – Keep functions short and single-purpose; a function should do one
  thing at one level of abstraction. Extract a helper rather than growing a function with nested
  conditionals or mixed levels of detail.
- **Early returns / guard clauses** – Prefer returning early over deeply nested `if`/`else`
  pyramids. Flatten control flow where possible.
- **Comments explain "why", not "what"** – Code should be readable without comments describing
  what it does; add comments only for non-obvious rationale, edge cases, or gotchas (matches the
  existing repo rule of only commenting where clarification is needed).
- **Avoid magic values** – Named constants (or enums) instead of unexplained literals/strings
  scattered through the code, especially for things like token types, instruction kinds, or
  limits (e.g. loop guards).
- **Consistent error handling** – Throw/raise specific, typed errors with actionable messages and
  location info (as `HamsterParserError`/`HamsterLexerError` already do) rather than generic
  `Error`s or silent failures. Don't swallow exceptions without at least a comment explaining why.
- **Limit side effects** – Prefer pure functions and explicit return values over mutating shared
  state or out-parameters, except where a documented pattern already exists (e.g. the parser's
  token-cursor mutation, the runner's generator-based state).
- **Small, focused diffs** – One logical change per commit/PR; don't mix refactors with behavior
  changes so reviewers (and future debugging) can isolate cause and effect.
- **Type safety in TS (`src/`)** – Avoid `any`; prefer precise types/interfaces. Let the compiler
  catch mistakes rather than relying on runtime checks alone.
- **Consistent formatting** – Match the surrounding file's indentation, quote style, and brace
  style rather than introducing a new style within the same file.
- **Duplication** – Prefer extracting shared logic (e.g. a helper for consuming a symbol/keyword)
  over copy-pasting similar blocks, but don't over-abstract for a single use case.

## VS Code extension best practices

General guidance for `src/` (extension host) and `src/webview/` (webview runtime code):

- **Dispose everything** – Every listener/subscription/panel must be pushed to
  `context.subscriptions` or the panel's own `disposables` array (already done for `HamsterPanel`)
  so it's cleaned up on deactivate/panel close. Never leak `onDid*` listeners.
- **Lazy, fast activation** – Keep `activate()` cheap and synchronous where possible; defer
  expensive work (webview creation, file I/O) until the user actually invokes a command, not on
  startup. Prefer specific `activationEvents`/`onLanguage`/command-based activation over `*`.
- **Webview security** – Keep the existing CSP + nonce pattern for every `<script>`/`<style>` tag;
  never inline unsandboxed script without a nonce, and always load local resources via
  `webview.asWebviewUri(...)`, never raw filesystem paths.
- **Typed, validated postMessage protocol** – Treat webview ⇄ extension `postMessage` payloads as
  untrusted input from the other side; define a discriminated-union message type and validate
  `message.type` before acting on it, on both ends.
- **Use the VS Code API surface, not Node directly, where possible** – Prefer
  `vscode.workspace.fs`/`vscode.Uri` over `fs`/raw paths so remote/virtual workspaces (Web
  extension, Codespaces) keep working; this extension already ships a `browser` entry point, so
  avoid introducing Node-only APIs in code paths shared with it.
- **Don't block the extension host** – Avoid synchronous heavy computation or file I/O on the
  main extension thread; use `async`/`await` and `vscode.window.withProgress` for long-running
  operations (e.g. big `.ham`/`.ter` file parsing).
- **Respect cancellation & re-entrancy** – Debounce/guard handlers like
  `onDidChangeTextDocument`/`onDidChangeActiveTextEditor` so rapid edits don't queue overlapping
  diagnostic or panel updates; use a `CancellationToken` for anything that can be superseded.
- **User-facing errors, not console noise** – Surface actionable failures via
  `vscode.window.showErrorMessage`/`showWarningMessage`; reserve `console.error` for developer
  diagnostics (Output channel), and never let a rejected promise from a fire-and-forget async call
  go unhandled.
- **Follow contribution-point conventions** – Command IDs, view IDs, and setting keys should stay
  namespaced under `hamster.*` (as already done); add new commands/settings to `package.json`
  `contributes` and keep titles/`when` clauses consistent with existing ones.
- **Test in both hosts** – Since this extension has a `browser` entry point, verify new features
  work in the Web Extension Host too (`Developer: Open Web Extension Host` or `vscode.dev`), not
  just the desktop Extension Development Host.
