# Data Model: Bundled Example Exercises

## Catalog (read-only, ships with the extension)

Source: `examples/manifest.json`, shape in [contracts/manifest.schema.json](contracts/manifest.schema.json).

### Level

| Field | Type | Rules |
|-------|------|-------|
| `id` | string | kebab-case, unique, stable |
| `title` | string | shown in the Quick Pick separator and status bar, e.g. `Level 1 · Basics` |
| `examples` | Example[] | order is play order; at least one |

Levels are played in the order they appear in the manifest. The level number shown to users is the
1-based position, not a stored field.

### Example

| Field | Type | Rules |
|-------|------|-------|
| `id` | string | kebab-case, unique across the whole manifest, never reused |
| `name` | string | the original example's name, shown in the Quick Pick |
| `folder` | string | folder under `examples/`; defaults to `id` |
| `files` | string[] | file names inside `folder`; first entry is the program (`.ham`); optional `.ter` and further sources |
| `description` | string? | optional one line shown next to the name |

Validation (`parseCatalog`) rejects: duplicate level or example ids, an empty level, a first file
that is not `.ham`, a file name containing a path separator or `..`, more than one `.ter`.
The pack may have no levels yet (the Open Example list then says so); a level always has at least one example.
A rejected manifest is a packaging error; the host shows one error message and registers the
commands as no-ops that repeat it.

### Derived: play order

`flattenCatalog(catalog)` returns every example once with its level and 0-based index.
`nextAfter(catalog, id)` returns the following example, crossing level boundaries, or `undefined`
after the last one.

## Progress (read-write, local)

Stored at `globalState['hamster.examples.progress']`.

```json
{
  "version": 1,
  "done": ["move-to-corn", "pick-corn"],
  "current": "corn-row",
  "copies": { "file:///home/me/ws/hamster-examples/corn-row/CornRow.ham": "corn-row" }
}
```

| Field | Rules |
|-------|-------|
| `version` | Always 1. A higher or unknown version is ignored and treated as empty, without overwriting it. |
| `done` | Example ids; a set (no duplicates). Ids not in the current catalog are kept but ignored for counts. |
| `current` | Id of the example last opened or marked done. Absent before the first. |
| `copies` | Program URI string → example id, for every copy the extension made or reopened. |

### State transitions

| Event | Effect |
|-------|--------|
| Open example X (list or Next) | `current = X`; `copies[programUri] = X` |
| Mark X done | add X to `done`; `current` unchanged |
| Mark X not done | remove X from `done` |
| Reset progress | `done = []`, `current` removed, `copies` kept |
| Catalog changes in an update | nothing is rewritten; counts ignore unknown ids |

### Derived values

- **Current example**: `current` if it is in the catalog, otherwise the first example.
- **Next example**: `nextAfter(catalog, current)`; if nothing was opened yet, the first example.
- **Level progress** (status bar): done count and total of the current example's level.
- **Active example** (context keys): the id in `copies` for the active editor's URI, if any.

`ExampleProgress` in `src/exampleCatalog.ts` implements these over `{ get(key), update(key, value) }`,
so tests and the later sidebar use the same code with no `vscode` import.
