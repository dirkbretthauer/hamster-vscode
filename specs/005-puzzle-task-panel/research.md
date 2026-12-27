# Research: Puzzle Task Panel

## R1. Where the task is shown
- **Decision**: In the simulator webview, above the canvas (user requirement).
- **Alternative**: VS Code's Markdown preview beside the editor. Rejected: user wants it inside the simulator.

## R2. Rendering Markdown
- **Decision**: Own `parseMarkdown` for a fixed subset (`#`–`###` headings, paragraphs, `**bold**`,
  `*italic*`, `` `code` ``, fenced code, `-`/`*` and `1.` lists), producing a block tree; the
  webview builds DOM nodes with `textContent`.
- **Rationale**: CSP is `default-src 'none'` with a script nonce; a library plus HTML sanitising is
  more code and risk than the subset. Text never reaches `innerHTML`, so SC-004 holds by construction.
- **Not supported**: raw HTML (shown as text), images, links (shown as plain text), tables.

## R3. Who sends the task
- **Decision**: `puzzles.ts` computes the active puzzle on every editor change (it already tracks
  context keys) and reports it through a callback; `extension.ts` calls `currentPanel?.sendTask`.
  `extension.ts` keeps the current task and passes it to a new panel as `initialTask`, which
  `buildSimulatorHtml` writes into the initial-data element like the program (a message posted
  right after creation would arrive before the webview script runs and be lost). Later changes go
  by `showTask`/`clearTask`.
- **Solution view**: active editors of the `hamster-solution` scheme leave the task unchanged, so
  looking at the solution does not hide the task.
- **Rationale**: One source of truth for "which puzzle is active"; the panel stays a thin host.

## R4. Read-only solution
- **Decision**: `TextDocumentContentProvider` for scheme `hamster-solution`, URI
  `hamster-solution:/<puzzle-id>/solution.ham`; opened `ViewColumn.Beside`, preview. Content read
  from the extension folder on demand. Confirmation via modal `showWarningMessage`.
- **Rationale**: Documents from a content provider are read-only, leave the workspace untouched, and
  work in the web host. Language id is set to `hamster` for highlighting.
- **Alternative**: Copy `solution.ham` into the workspace read-only. Rejected: leaves a copy that
  can be mistaken for the student's work (user chose read-only view).

## R5. Starter program and terrain pairing
- **Decision**: Copy as `start.ham` + `start.ter` into `hamster-puzzles/<puzzle-id>/`. Same base
  name, so existing terrain resolution applies. Class sources are copied beside it.
- **Starter content**: `/*imperative program*/void main() {\n}\n`; for puzzles that need functions
  or classes, the maintainer may add a skeleton.

## R6. Layout of the shipped puzzles
- **Decision**: `puzzles/<puzzle-id>/`, one folder per puzzle, files renamed to the fixed names.
  Today two puzzles share a folder and use different base names; the fixed names need separate folders.
- **Content**: existing programs become `solution.ham` (git history keeps them); `task.md` drafted
  from their comments, in German, for maintainer review.

## R7. Progress and old copies
- **Decision**: Keep key and shape. Copies recorded earlier point at solution files in the
  workspace; they keep resolving to their puzzle, so the panel shows for them. No migration.
