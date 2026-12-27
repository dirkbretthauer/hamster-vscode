# Quickstart: Validating the Puzzle Task Panel

```bash
npm install && npm run compile && npm test && npm run typecheck && npm run lint
```

## Manual (F5 and web extension host)

1. **Hamster: Open Puzzle…**, pick the first puzzle. Expect: simulator with the territory, a task
   panel above it with the German text, and only an empty `main` in the editor.
2. Collapse and expand the panel; resize the window; switch theme (light, dark, high contrast).
3. Open a non-puzzle `.ham` file. Expect the panel hidden; return to the puzzle, expect it back.
4. Click **Lösung ansehen** in the panel, decline: nothing opens. Click again, confirm: the solution
   opens beside, cannot be edited, and no file appears in `hamster-puzzles/`.
5. Open the next puzzle: panel and territory switch. Mark done: status bar and list as before.
6. Reopen a puzzle you edited: the overwrite question appears.
7. Package: `npm run package`, then confirm `puzzles/<id>/task.md` and `solution.ham` are in the `.vsix`.
