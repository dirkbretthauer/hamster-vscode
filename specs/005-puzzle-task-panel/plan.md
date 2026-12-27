# Implementation Plan: Puzzle Task Panel

**Branch**: `005-puzzle-task-panel` | **Date**: 2026-12-27 | **Spec**: [spec.md](spec.md)

## Summary

Make a puzzle a task. Each puzzle folder holds `task.md` (German), `start.ham`, `solution.ham` and
an optional `.ter`. Opening a puzzle copies the starter, terrain and class sources, opens only the
starter and sends the task text to the simulator, which renders it in a collapsible panel above the
territory. **Hamster: Show Solution** opens the solution read-only from the extension, after a
confirmation.

Approach, in four parts:

1. **Manifest v2** (`puzzles/manifest.json`): a puzzle lists `task`, `start`, `solution`,
   optional `terrain` and `sources` instead of a flat `files` list. Ids are unchanged, so progress
   stays valid. `parseCatalog` validates the new shape.
2. **Open flow** (`src/puzzles.ts`): copies `start`, `terrain` and `sources` only. The task text
   and solution are read from the extension when needed and never written to the workspace.
3. **Task to the webview** (`src/webviewProtocol.ts`, `src/hamsterPanel.ts`): new messages
   `showTask`/`clearTask` (host to webview) and `showSolution` (webview to host), each with a
   validator. `extension.ts` keeps the current task; a freshly created panel gets it in its initial HTML data
   (a message would be lost before the script runs), later changes go by message.
4. **Rendering** (`src/webview/simulator/markdown.ts`, `taskPanel.ts`): a pure, DOM-free
   `parseMarkdown` returns a small block tree; `taskPanel.ts` builds DOM nodes from it with
   `createElement`/`textContent`. No `innerHTML`, no HTML passthrough, no links that load anything,
   so the existing CSP stays unchanged.

The solution opens through a `TextDocumentContentProvider` on a `hamster-solution:` scheme, which is
read-only by construction, needs no file in the workspace and works in the web host.

## Technical Context

**Language/Version**: TypeScript 5.x, erasable syntax only (AGENTS.md)

**Dependencies**: VS Code API ^1.85 only; no Markdown library (the supported subset is small and a
library would need sanitising).

**Storage**: Progress unchanged (`globalState`, key `hamster.puzzles.progress`, same shape).

**Testing**: `node --test`: `parseMarkdown`, manifest v2 validation, host open flow and solution
command through `loadHostModule`, protocol guards, the shipped pack. Manual F5 and web host check
for the panel.

**Target Platform**: Desktop and web extension host.

**Constraints**: CSP and nonce unchanged; webview messages validated on both ends; offline.

**Scale/Scope**: 7 puzzles now, tens later; one panel, three messages, one command.

## Constitution Check

| Principle | Status | Note |
|-----------|--------|------|
| I. Reference Fidelity | Pass | No language or `.ter` semantics change; terrains copied byte for byte. |
| II. Language Pipeline Integrity | Pass | No lexer, parser or runner change. |
| III. Webview Security & Typed Messages | Pass | Three new messages are in `webviewProtocol.ts` with validators in the keyed tables; task text rendered via DOM nodes, never HTML; no CSP change. |
| IV. Web-Compatible Host | Pass | `workspace.fs`, `Uri`, a content provider; no Node APIs; disposables on `context.subscriptions`. |
| V. Test-Backed Changes | Pass | See Testing; manual F5 and web check in the PR. |
| VI. Simplicity | Pass | One small parser, one panel module, one provider. No library, no new webview. |

Post-design re-check: Pass.

## Project Structure

### Documentation

```text
specs/005-puzzle-task-panel/
├── spec.md  plan.md  research.md  data-model.md  quickstart.md  tasks.md
├── contracts/ (messages.md, manifest-v2.md)
└── checklists/requirements.md
```

### Source Code

```text
puzzles/
├── manifest.json                 # CHANGED: version 2
└── <puzzle-id>/                  # CHANGED: one folder per puzzle (two puzzles shared a folder before)
    ├── task.md  start.ham  solution.ham  start.ter

src/
├── puzzleCatalog.ts              # CHANGED: v2 manifest, Puzzle fields
├── puzzles.ts                    # CHANGED: copy rules, task changes, showSolution, provider
├── hamsterPanel.ts               # CHANGED: sendTask/clearTask, remembers task, handles showSolution
├── webviewProtocol.ts            # CHANGED: three messages and validators
├── simulatorHtml.ts              # CHANGED: task panel markup and styles
├── extension.ts                  # CHANGED: wires task changes to the panel
└── webview/simulator/
    ├── markdown.ts               # NEW: pure parseMarkdown
    ├── taskPanel.ts              # NEW: renders the tree, collapse, solution button
    └── index.ts                  # CHANGED: handles showTask/clearTask

package.json                      # CHANGED: showSolution command, menu entry, context key
test/  puzzleCatalog, puzzles, markdown (NEW), webviewProtocol, fixtures/puzzles v2
AGENTS.md, CHANGELOG.md           # CHANGED
```

**Structure Decision**: Extend the existing puzzle modules; add only the Markdown parser and the
panel to the simulator webview, following its existing one-concern-per-file layout.

## Complexity Tracking

No violations.
