# Data Model: Puzzle Task Panel

## Manifest v2 (`puzzles/manifest.json`)

```json
{ "version": 2, "levels": [ { "id": "kapitel-7", "title": "Buch 1 · Kapitel 7", "puzzles": [
  { "id": "kapitel-7-beispiel-1a", "name": "Der erste Schritt",
    "folder": "kapitel-7-beispiel-1a",
    "task": "task.md", "start": "start.ham", "solution": "solution.ham",
    "terrain": "start.ter", "sources": [] } ] } ] }
```

| Field | Rules |
|-------|-------|
| `id`, `name`, `folder` | as before; `folder` defaults to `id` |
| `task` | file name ending `.md`; required |
| `start` | file name ending `.ham`; required |
| `solution` | file name ending `.ham`; required |
| `terrain` | file name ending `.ter`; optional; must have the same base name as `start` |
| `sources` | optional list of further `.ham`/`.java`-free class sources copied with the start |

All names obey the existing file-name rule (no separators, not `.`/`..`). Version other than 2 is rejected.

## Task (derived, not stored)

`{ puzzleId, title, markdown, canShowSolution }`. `title` is the first `#` heading of `task.md`, else the puzzle name.

## Markdown tree (`parseMarkdown`)

Blocks: `heading {level, inlines}`, `paragraph {inlines}`, `code {text}`, `list {ordered, items: inlines[]}`.
Inlines: `text`, `bold`, `italic`, `code`, each with `text`. Unknown syntax stays `text`.

## Progress

Unchanged: `{ version: 1, done, current?, copies }` under `hamster.puzzles.progress`.
