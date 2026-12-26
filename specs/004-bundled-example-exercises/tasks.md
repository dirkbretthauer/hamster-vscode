---

description: "Task list for Bundled Example Exercises"
---

# Tasks: Bundled Example Exercises

**Input**: Design documents from `/specs/004-bundled-example-exercises/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md),
[data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: Included. Constitution principle V requires `test/` unit coverage for new pure helpers
(the catalog and progress rules) and a manual F5 and Web Extension Host check for user-visible
changes.

**Organization**: Tasks are grouped by user story so each can be implemented, tested and
demonstrated independently. Stories US1 and US2 are both P1; US2 builds on US1's open flow.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on unfinished tasks)
- **[Story]**: US1 to US4, from spec.md
- Exact file paths are given in every task

## Path Conventions

VS Code extension (plan.md → Structure Decision):

- `src/exampleCatalog.ts` (pure, no `vscode` import) and `src/examples.ts` (host layer)
- `examples/` (shipped pack and `manifest.json`), `media/walkthrough/`
- `test/` and `test/fixtures/examples/`
- `specs/004-bundled-example-exercises/` (design docs)

---

## Phase 1: Setup

**Purpose**: Folders and a fixture set so code and tests can start before the real pack exists

- [x] T001 [P] Create `test/fixtures/examples/manifest.json` with two levels (2 and 1 examples), one example without a `.ter`, one with two extra source files, plus the matching `.ham`/`.ter` files under `test/fixtures/examples/<example-id>/`
- [x] T002 [P] Create `examples/manifest.json` as `{ "version": 1, "levels": [] }` placeholder and confirm `.vscodeignore` does not exclude `examples/` or `media/`

---

## Phase 2: Foundational (blocks all user stories)

**Purpose**: The pure catalog and progress core every story uses (FR-002, FR-010, FR-016, FR-017)

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

- [x] T003 Add `parseCatalog(json)` to `src/exampleCatalog.ts` with types `Catalog`, `Level`, `Example`; reject (throw an `Error` naming the id or file) duplicate level or example ids across the whole manifest, an empty level, ids not matching `^[a-z0-9]+(-[a-z0-9]+)*$`, a first file not ending in `.ham`, a file name containing `/`, `\` or equal to `..`, more than one `.ter` per example; `folder` defaults to `id`
- [x] T004 Add `flattenCatalog(catalog)` and `nextAfter(catalog, id)` to `src/exampleCatalog.ts`: play order across levels, next crosses a level boundary, `undefined` after the last example
- [x] T005 Add `ExampleProgress` to `src/exampleCatalog.ts` over a `{ get(key), update(key, value) }` store at key `hamster.examples.progress`: value `{ version: 1, done, current?, copies }`; methods `isDone`, `markDone`, `markNotDone`, `setCurrent`, `recordCopy(programUri, id)`, `exampleForUri(uri)`, `reset` (clears `done` and `current`, keeps `copies`), `currentExample(catalog)` (first example when unset or unknown), `levelProgress(catalog)`; a `version` other than 1 reads as empty and is never overwritten by reads; ids not in the catalog are ignored for counts
- [x] T006 [P] Write `test/exampleCatalog.test.ts` for T003 to T005: each invalid-manifest case from data-model.md fails and a valid one passes; `nextAfter` at the last example of level 1 returns level 2's first, and `undefined` after the final one; progress survives a new `ExampleProgress` over the same store; marking done twice keeps one entry; reset keeps `copies`; unknown version is ignored and not overwritten; counts ignore removed ids; reordering the catalog keeps done marks
- [x] T007 Extend `scripts/test-helpers/mockVscode.ts` with what `src/examples.ts` will call and the tests will fake: `commands.registerCommand/executeCommand`, `window.showQuickPick/showOpenDialog/showTextDocument`, `QuickPickItemKind`, `workspace.workspaceFolders`, `workspace.fs.createDirectory`; the status bar and active-editor mocks follow with T017

**Checkpoint**: `npm test` passes with the catalog suite; user stories can start.

---

## Phase 3: User Story 1 - Open an example and run it (Priority: P1) 🎯 MVP

**Goal**: **Hamster: Open Example…** lists examples by level, copies the chosen one into the workspace, opens the program and the simulator (FR-001, FR-004 to FR-007, FR-015).

**Independent Test**: In an empty folder run **Hamster: Open Example…**, pick any example, press Run in the simulator.

### Tests for User Story 1

- [x] T008 [P] [US1] Write `test/examples.test.ts` (uses `loadHostModule` and the mock, fixture pack from T001): the Quick Pick items are separated by level in order with original names; picking copies every file of the example into `<folder>/hamster-examples/<id>/` byte for byte; an existing file triggers the Open existing / Overwrite choice and dismissing writes nothing; Open existing leaves a user-edited file intact; with no workspace folder `showOpenDialog` is used and cancelling writes nothing; a copy error shows `showErrorMessage` and leaves progress unchanged

### Implementation for User Story 1

- [x] T009 [US1] In `src/examples.ts` add `registerExampleCommands(context)`: read and parse `examples/manifest.json` through `workspace.fs` from `context.extensionUri` on first use and cache it; on parse failure show one error and register the commands to repeat it (research R2, data-model)
- [x] T010 [US1] In `src/examples.ts` implement the open flow from contracts/commands.md steps 1 to 6 as an exported `openExample(id)`: destination (first workspace folder, else `showOpenDialog`), target `<destination>/hamster-examples/<folder>`, overwrite prompt, write files with `workspace.fs`, `progress.setCurrent` and `recordCopy`, `showTextDocument`, then `executeCommand('hamster.openSimulator')`
- [x] T011 [US1] In `src/examples.ts` implement `hamster.openExample` (Quick Pick grouped with `QuickPickItemKind.Separator` per level, label = original name, optional example id argument) and wire it to `openExample`
- [x] T012 [US1] Call `registerExampleCommands(context)` from `activate()` in `src/extension.ts` (registration only, no file reads at activation)
- [x] T013 [US1] Declare `hamster.openExample` in `package.json` `contributes.commands` (title "Hamster: Open Example…")

**Checkpoint**: US1 works alone with the fixture pack or any real pack.

---

## Phase 4: User Story 2 - Follow the levels with "Next example" (Priority: P1)

**Goal**: Mark done, Next example across levels, status bar item, editor title buttons (FR-008, FR-009, FR-011).

**Independent Test**: Open the first example, mark it done, run **Hamster: Next Example**; the second opens and the status bar shows the new position.

### Tests for User Story 2

- [ ] T014 [P] [US2] Extend `test/examples.test.ts`: `nextExample` before any start opens the first example; at the end of a level it opens the next level's first; after the last it shows "All examples complete" with an **Open list** button; `markExampleDone` on the active copy adds the mark and offers **Next example**; on a non-example file it shows "no example is active" and changes nothing; marking twice and `markExampleNotDone` toggle without error; the status bar item stays hidden until the first open or mark, then reads `Level {n} · {done}/{total}`

### Implementation for User Story 2

- [ ] T015 [US2] In `src/examples.ts` implement `hamster.nextExample` using `nextAfter` and `currentExample`, including the "all complete" message with an **Open list** button that runs `hamster.openExample`
- [ ] T016 [US2] In `src/examples.ts` implement `hamster.markExampleDone` and `hamster.markExampleNotDone` for the active editor's example via `exampleForUri`; show the information message required by contracts/commands.md when none is active
- [ ] T017 [US2] Extend the mock with `window.createStatusBarItem`, `StatusBarAlignment`, `window.onDidChangeActiveTextEditor` and `commands.executeCommand('setContext')` handling, then in `src/examples.ts` add the lazily created status bar item (`$(mortar-board) Level {n} · {done}/{total}`, tooltip with the current name, command `hamster.nextExample`) and the context keys `hamster.exampleActive` / `hamster.exampleDone` via `setContext`, refreshed on `onDidChangeActiveTextEditor` and after each progress change; all disposables on `context.subscriptions`
- [ ] T018 [US2] Declare `hamster.nextExample`, `hamster.markExampleDone`, `hamster.markExampleNotDone` in `package.json` commands and the three `editor/title` entries with the `when` clauses from contracts/commands.md

**Checkpoint**: US1 and US2 give the full "work through the levels" loop.

---

## Phase 5: User Story 3 - Get started from a Walkthrough (Priority: P2)

**Goal**: A Get Started walkthrough whose buttons run the commands (FR-014).

**Independent Test**: Open Get Started on a fresh profile and click the first step's button; the first example opens.

- [ ] T019 [P] [US3] Write the four short step pages `media/walkthrough/open-example.md`, `run.md`, `mark-done.md`, `next-level.md` (what to do, one or two sentences each, command link buttons)
- [ ] T020 [US3] Add `contributes.walkthroughs` `hamster.gettingStarted` to `package.json` with the four steps, their command buttons and `onCommand:` completion events from contracts/commands.md, pointing at the pages from T019

**Checkpoint**: The walkthrough appears and each step runs its command.

---

## Phase 6: User Story 4 - See and keep my progress (Priority: P2)

**Goal**: Check marks and current position in the list, reset, and persistence across restarts (FR-010, FR-012, FR-013, FR-016).

**Independent Test**: Mark two examples done, restart VS Code, open **Hamster: Open Example…**; both show a check mark and the status bar count is unchanged.

- [ ] T021 [P] [US4] Extend `test/examples.test.ts`: finished items get a `$(check)` label prefix and the current one is marked in its description; **Reset Example Progress** clears marks only after a modal confirmation and declining changes nothing; opening a non-next example makes it the current one so **Next example** continues after it
- [ ] T022 [US4] In `src/examples.ts` mark done and current examples in the Quick Pick items from T011
- [ ] T023 [US4] In `src/examples.ts` implement `hamster.resetExampleProgress` (modal confirmation, `progress.reset()`, refresh status bar and context keys) and declare it in `package.json` commands
- [ ] T024 [US4] Verify persistence: back `ExampleProgress` with `context.globalState` (no `setKeysForSync`) in `registerExampleCommands`, and confirm in the F5 host that marks survive a restart

**Checkpoint**: All four stories work together.

---

## Phase 7: Polish & Cross-Cutting

- [ ] T025 **Maintainer input**: copy the original example programs and terrains into `examples/<example-id>/` keeping their original names, assign levels and order, and write `examples/manifest.json` (replaces the T002 placeholder)
- [ ] T026 Add a test in `test/exampleCatalog.test.ts` over the real `examples/` folder: manifest parses, every listed file exists, no `examples/` folder is unlisted, every listed `.ham` passes `collectDiagnostics`; report failures by example id and record any language gap in `.agents/skills/hamster-language/SKILL.md` (principle I)
- [ ] T027 [P] Update `AGENTS.md` architecture list with `src/exampleCatalog.ts`, `src/examples.ts`, `examples/` and `media/walkthrough/`, and add the release note to `CHANGELOG.md`
- [ ] T028 Run `npm test`, `npm run compile`, `npm run typecheck`, `npm run lint`
- [ ] T029 Run the manual scenarios in quickstart.md in the Extension Development Host and in the Web Extension Host; record the result in the PR test plan
- [ ] T030 Run `npm run package` and confirm `examples/` and `media/walkthrough/` are in the `.vsix` (quickstart.md, Packaging)

---

## Dependencies & Execution Order

- **Phase 1** has no dependencies. **Phase 2** needs T001 for fixtures in tests (T006) and blocks all stories.
- **US1** (Phase 3) needs Phase 2. **US2** needs US1's `openExample` (T010) and Quick Pick wiring. **US3** needs only the commands to exist (T013, T018), so it can run in parallel with US2 once T013 is done. **US4** needs T011 and T017.
- **Phase 7**: T025 is independent and can start any time; T026 needs T025. T028 to T030 come last.
- Within each story: tests before implementation; `src/examples.ts` tasks run in order because they share one file.

### Parallel opportunities

- T001 and T002; T006 and T007 after T003 to T005.
- T008 can be written while T009 to T011 are built.
- T019 (walkthrough pages) can run alongside all of Phase 3 and 4.
- T025 (maintainer's pack) can run alongside everything.

## Implementation Strategy

**MVP**: Phase 1, Phase 2 and US1 (T001 to T013). That alone makes the bundled examples available
after install, which is the reported problem. Then add US2 for the level-by-level loop, then
US3 and US4. Each phase ends at a checkpoint that can be demonstrated and merged.

The Hamster Academy sidebar is a later feature; it uses `parseCatalog`, `flattenCatalog`,
`ExampleProgress` and `openExample` from this work unchanged (FR-017).
