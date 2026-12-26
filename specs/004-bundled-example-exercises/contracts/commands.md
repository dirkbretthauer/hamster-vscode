# Contract: Commands, Menus, Context Keys, Walkthrough

All IDs live under `hamster.*` and are declared in `package.json`.

## Commands

| Command ID | Title | Behavior |
|------------|-------|----------|
| `hamster.openExample` | Hamster: Open Example… | Quick Pick, one separator per level, items in order. Item label is the example name, `$(check)` prefix when done, description marks the current one. Picking copies and opens (spec US1). Accepts an optional example id argument so the sidebar and the walkthrough can open one directly. |
| `hamster.nextExample` | Hamster: Next Example | Opens the next example after the current one (the first if none). After the last: information message "All examples complete" with an **Open list** button. |
| `hamster.markExampleDone` | Hamster: Mark Example as Done | Marks the active example done. No active example: information message, no state change. Then offers **Next example** in the same message. |
| `hamster.markExampleNotDone` | Hamster: Mark Example as Not Done | Removes the done mark of the active example. |
| `hamster.resetExampleProgress` | Hamster: Reset Example Progress | Modal confirmation, then clears `done` and `current`. |

`hamster.run`, `hamster.openSimulator` and the others are existing commands and not changed.

## Open flow (shared by `openExample` and `nextExample`)

1. Resolve the destination: first workspace folder, else `showOpenDialog` (folders only). Cancel
   ends the flow with no change.
2. Target folder: `<destination>/hamster-examples/<folder>`.
3. If any target file exists: modal with **Open existing**, **Overwrite**; dismissing cancels.
4. Create the folder, write the files read from the extension's `examples/` folder.
5. Update progress (`current`, `copies`), refresh status bar and context keys.
6. `showTextDocument(program)`, then run `hamster.openSimulator`.

Failures in steps 1 to 4 show `showErrorMessage('Hamster: …')` and leave progress unchanged.

## Menus

| Menu | Entry | `when` |
|------|-------|--------|
| `editor/title` (navigation) | `hamster.markExampleDone` | `resourceLangId == hamster && hamster.exampleActive && !hamster.exampleDone` |
| `editor/title` (navigation) | `hamster.markExampleNotDone` | `resourceLangId == hamster && hamster.exampleActive && hamster.exampleDone` |
| `editor/title` (navigation) | `hamster.nextExample` | `resourceLangId == hamster && hamster.exampleActive && hamster.exampleDone` |

## Context keys (set by the extension)

| Key | True when |
|-----|-----------|
| `hamster.exampleActive` | The active editor's URI is a recorded copy of a bundled example in the current catalog |
| `hamster.exampleDone` | That example is in `done` |

Refreshed on `onDidChangeActiveTextEditor` and after every progress change.

## Status bar item

- Text: `$(mortar-board) Level {n} · {done}/{total}`; tooltip: current example name and "Click for next example".
- Command: `hamster.nextExample`.
- Hidden until the first example is opened or marked.

## Walkthrough `hamster.gettingStarted`

| Step | Button command | Completes on |
|------|----------------|--------------|
| Open your first example | `hamster.openExample` | `onCommand:hamster.openExample` |
| Run it in the simulator | `hamster.run` | `onCommand:hamster.run` |
| Mark it as done | `hamster.markExampleDone` | `onCommand:hamster.markExampleDone` |
| Continue with the next one | `hamster.nextExample` | `onCommand:hamster.nextExample` |

Step pages: `media/walkthrough/*.md`.

## Reuse by the Hamster Academy sidebar (not built here)

The sidebar calls `parseCatalog`, `flattenCatalog`, `ExampleProgress` and the open flow's exported
`openExample(id)`; it must not read `globalState` directly.
