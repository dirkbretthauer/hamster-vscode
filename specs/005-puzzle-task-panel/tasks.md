---

description: "Task list for Puzzle Task Panel"
---

# Tasks: Puzzle Task Panel

**Input**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: Included (constitution V).

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Foundational (blocks all stories)

- [x] T001 Change `src/puzzleCatalog.ts` to manifest version 2: `Puzzle` gets `task`, `start`, `solution`, optional `terrain` and `sources` and loses `files`; validate per data-model.md (extensions, same base name for `start` and `terrain`, file-name rule, version 2 only); keep ids, folder default and the id namespace rules
- [x] T002 [P] Update `test/puzzleCatalog.test.ts` and `test/fixtures/puzzles/` to v2 (each fixture puzzle with `task.md`, `start.ham`, `solution.ham`, `start.ter`; one with `sources`), including each invalid v2 case
- [x] T003 [P] Create `src/webview/simulator/markdown.ts` with pure `parseMarkdown(text)` returning the block tree from data-model.md (headings 1-3, paragraphs, fenced code, bullet and numbered lists, bold, italic, inline code; everything else stays text, raw HTML is text)
- [x] T004 [P] Write `test/markdown.test.ts`: each construct, unclosed `**` and unclosed fence stay text or code to the end, `<script>alert(1)</script>` stays literal text, nested list marker lines, empty input
- [x] T005 Add `showTask`, `clearTask` (host to webview) and `showSolution` (webview to host) to `src/webviewProtocol.ts` with validators in the keyed tables, and cases in `test/webviewProtocol.test.ts` (accept well-formed, reject missing/mistyped fields)

**Checkpoint**: catalog, parser and protocol tested.

---

## Phase 2: User Story 2 - Empty starter (P1)

**Goal**: Opening copies the starter, terrain and sources only and opens the starter.

- [x] T006 [US2] Change the open flow in `src/puzzles.ts`: copy `start`, `terrain`, `sources` into `hamster-puzzles/<puzzle-id>/` (folder is the puzzle id), never `task` or `solution`; open `start`; keep the overwrite question and progress recording
- [x] T007 [US2] Update `test/puzzles.test.ts`: solution and task are not in the copied folder, only the starter opens, overwrite rules still hold, a failing copy leaves progress unchanged

---

## Phase 3: User Story 1 - Task in the simulator (P1) 🎯 MVP

**Goal**: The simulator shows the task of the active puzzle above the territory.

- [x] T008 [US1] In `src/puzzles.ts` read the task text of the active puzzle from the extension (`workspace.fs`), derive the `Task` (title from the first `#` heading, else the puzzle name) and report changes through an `onTaskChanged(task | undefined)` callback, called on every active-editor and progress refresh
- [x] T009 [US1] In `src/hamsterPanel.ts` add `sendTask(task)`/`clearTask()`, add an `initialTask` option written into the initial-data element by `src/simulatorHtml.ts`; in `src/extension.ts` keep the current task, forward changes to `currentPanel` and pass the task to a newly created panel
- [x] T010 [P] [US1] Add the panel markup and styles to `src/simulatorHtml.ts` (hidden by default, between toolbars and canvas, `max-height: 40vh`, theme colours, German labels)
- [x] T011 [US1] Create `src/webview/simulator/taskPanel.ts`: renders the `parseMarkdown` tree with `createElement`/`textContent` only, collapse toggle with `aria-expanded`, expands on a new puzzle id; handle `showTask`/`clearTask` in `src/webview/simulator/index.ts`
- [x] T012 [US1] Host tests in `test/puzzles.test.ts` and `test/hamsterPanel.test.ts`: opening a puzzle reports its task, a new panel receives the remembered task, a non-puzzle editor clears it
- [x] T013 [US1] Render the panel in `npm run preview` (scripts/preview-server.mjs) with a sample task; inspect light, dark, long text and collapsed states

**Checkpoint**: MVP, a puzzle shows its task next to the territory.

---

## Phase 4: User Story 3 - Solution on request (P2)

- [x] T014 [US3] In `src/puzzles.ts` add a `TextDocumentContentProvider` for `hamster-solution` that reads `solution` from the extension, and `hamster.showPuzzleSolution` (modal confirmation, open beside, language `hamster`, no progress change, information message without active puzzle); register both on `context.subscriptions`
- [x] T015 [US3] Declare `hamster.showPuzzleSolution` and its `editor/title` entry (`when: resourceLangId == hamster && hamster.puzzleActive`) in `package.json`
- [x] T016 [US3] Handle the webview `showSolution` message in `src/hamsterPanel.ts` by running the same command for the active puzzle id only; add the panel button in `taskPanel.ts`
- [x] T017 [US3] Tests in `test/puzzles.test.ts`: declining opens nothing, confirming opens the `hamster-solution:` document with the shipped text, nothing is written to the workspace, progress unchanged, a mismatched puzzle id from the webview is ignored

---

## Phase 5: User Story 4 - Panel follows the file (P2)

- [x] T018 [US4] Tests for scenarios 1 to 3 of US4 in `test/puzzles.test.ts` (switch to a non-puzzle file clears, return shows, opening the simulator later with a puzzle active shows); fix any gap in `refreshUi`

---

## Phase 6: Content and polish

- [x] T019 Restructure `puzzles/` into `puzzles/<puzzle-id>/` with `git mv`: current program becomes `solution.ham`, terrain `start.ter`; add `start.ham` (`/*imperative program*/void main() {\n}\n`); write `puzzles/manifest.json` v2
- [x] T020 Draft German `task.md` for the 7 puzzles from the comments in their programs (story, challenge, technique), for maintainer review
- [x] T021 Extend the shipped-pack test in `test/puzzleCatalog.test.ts`: every listed file exists, nothing unlisted, `start` and `solution` pass `collectDiagnostics`, `task.md` non-empty with a heading
- [x] T022 [P] Update `AGENTS.md` (puzzle layout, `markdown.ts`, `taskPanel.ts`, new messages) and `CHANGELOG.md`
- [ ] T023 Run `npm test`, `npm run compile`, `npm run typecheck`, `npm run lint`, `npm run package` and check the `.vsix` holds `puzzles/<id>/*`
- [ ] T024 Manual run of quickstart.md in the Extension Development Host and the web extension host

---

## Dependencies & Order

- Phase 1 first. T001 before T006 and T019. T003 before T011. T005 before T009, T016.
- US2 (T006-T007) can run beside US1's webview work (T010, T011).
- T019 and T020 are content and can start at any time after T001 fixes the shape.
- US3 needs T008 (active puzzle) and T011 (panel button).

## Implementation Strategy

MVP: Phase 1, US2 and US1 (T001 to T013, plus T019 and T020 so something real shows). Then US3, US4, polish.
Out of scope: hints, automatic solved-checks, editing tasks, images and links in task texts.
