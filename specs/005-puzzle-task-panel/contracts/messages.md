# Contract: Messages, Commands, Panel

## Webview messages (`src/webviewProtocol.ts`)

| Direction | Message | Fields | Behavior |
|-----------|---------|--------|----------|
| host → webview | `showTask` | `puzzleId: string`, `title: string`, `markdown: string`, `canShowSolution: boolean` | Renders the panel and expands it when the puzzle changed |
| host → webview | `clearTask` | none | Hides the panel |
| webview → host | `showSolution` | `puzzleId: string` | Host runs the confirmed solution flow for that id, only if it is the active puzzle |

Each has a validator in the keyed tables; malformed messages are rejected.

## Commands

| ID | Title | Behavior |
|----|-------|----------|
| `hamster.showPuzzleSolution` | Hamster: Show Solution | Modal "Möchtest du die Lösung wirklich ansehen?" with the button `Lösung anzeigen` (the modal adds Cancel itself); on confirm opens `hamster-solution:/<id>/solution.ham` beside. No active puzzle: information message. |

Menu: `editor/title` navigation, `when: resourceLangId == hamster && hamster.puzzleActive`. Existing `hamster.puzzleActive` key is reused.

## Panel (simulator webview)

- Between toolbars and canvas: title bar with a collapse toggle (`aria-expanded`) and a **Lösung ansehen** button; scrolling body, `max-height: 40vh`.
- Hidden without a task. Uses `--vscode-*` colours.
- Button labels and panel texts in German.
