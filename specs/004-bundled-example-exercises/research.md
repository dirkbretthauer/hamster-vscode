# Research: Bundled Example Exercises

No `NEEDS CLARIFICATION` remained after the spec. These are the design decisions the plan rests on.

## R1. How examples ship and are read

- **Decision**: A top-level `examples/` folder in the package, read at run time with
  `vscode.workspace.fs.readFile(Uri.joinPath(context.extensionUri, 'examples', …))`.
- **Rationale**: `.vscodeignore` does not exclude it, so `vsce package` includes it. `workspace.fs`
  reads extension URIs on desktop and in the web host, which satisfies principle IV. Programs are
  text; webpack would only add a rebuild step.
- **Alternatives**: Bundle as strings through webpack (`raw-loader`): bigger extension bundle, a new
  loader, a rebuild for every example edit. Rejected.

## R2. Manifest: hand-written or generated

- **Decision**: Hand-maintained `examples/manifest.json`, checked by a unit test that walks the
  real folder (every listed file exists, ids unique, no unlisted example folder).
- **Rationale**: The levels and order are the maintainer's curriculum decision, so they should be
  one readable file. Generating from comment headers in `.ham` files would force edits to the
  original programs (the spec keeps them as is) and add a build step.
- **Alternatives**: Generate from front-matter comments; derive level from folder name
  (`level-01-…/`). The folder-name form loses explicit ordering and stable ids.

## R3. Stable id vs. name vs. position

- **Decision**: Each example has a stable `id` (kebab-case, never reused) separate from its
  display `name` (the original name) and its position.
- **Rationale**: FR-016. A later rename to a new curriculum (the user said names may change)
  or a reorder must not lose progress.

## R4. Where progress lives

- **Decision**: `context.globalState`, one key `hamster.examples.progress`, JSON value
  `{ version: 1, done: string[], current?: string, copies: Record<programUri, exampleId> }`. No
  `setKeysForSync`.
- **Rationale**: Memento exists in both hosts, survives restarts and is per machine. The spec says
  local only. `globalState` rather than `workspaceState` because a learner moves between folders.
- **Alternatives**: A `.hamster-progress.json` in the workspace: visible and syncable but clutters
  the learner's folder and needs file writes on every click. `workspaceState`: loses progress when
  the learner opens a different folder.

## R5. How the extension knows which open file is an example

- **Decision**: When an example is copied or opened, record `programUri → exampleId` in
  `copies`. A context key `hamster.exampleActive` is true when the active editor's URI is in
  that map, and `hamster.exampleDone` when that example is done.
- **Rationale**: Robust against the learner moving the folder around inside the workspace
  (the file is only "an example" while the URI still matches; if they move it, Mark done reports
  "no example is active", which the spec requires). Derived-from-path was rejected because it
  breaks with a custom destination and renames.
- **Alternatives**: A marker comment in the copied file: modifies the original program, and the
  learner can delete it.

## R6. Copy layout in the user's workspace

- **Decision**: Copy into `<destination>/hamster-examples/<example-id>/`, all files of the
  example, original file names. The destination is the first workspace folder; with none, the user
  picks one through `showOpenDialog`.
- **Rationale**: One folder per example keeps the existing terrain pairing rules working: same base
  name in the same folder wins, and the "single `.ter` in the folder" fallback is not confused by
  other examples' terrains. It also keeps class programs below the entry folder from picking up
  unrelated sources.
- **Overwrite**: if the example's folder already contains a file with a name we would write, ask
  once per example (Open existing / Overwrite / Cancel). Never partial-write on cancel.

## R7. Opening program and simulator

- **Decision**: After copying, `showTextDocument` for the program, then run the existing
  `hamster.openSimulator`.
- **Rationale**: `ensurePanel` and `createPanel` in `extension.ts` already take the active `.ham`
  editor and resolve its terrain and class sources, and re-send both to an already open panel.
  No new path into the simulator, no protocol change.

## R8. Status bar item

- **Decision**: Left-aligned item, text `$(mortar-board) Level N · done/total`, command
  `hamster.nextExample`. Created lazily the first time an example is opened or marked, then kept.
- **Rationale**: Spec edge case: users who never use examples do not see it. Level shown is the
  level of the current example; before any is opened the first level.

## R9. Walkthrough

- **Decision**: `contributes.walkthroughs` with four steps; each step has a markdown page in
  `media/walkthrough/` and a command link button. Completion events `onCommand:hamster.openExample`,
  `onCommand:hamster.run`, `onCommand:hamster.markExampleDone`, `onCommand:hamster.nextExample`.
- **Rationale**: Native "Get Started" page, works in the web host, no custom webview (principle III
  stays untouched).

## R10. Editor title buttons

- **Decision**: `editor/title` menu entries for Mark done / Mark not done / Next example with
  `when: resourceLangId == hamster && hamster.exampleActive` (plus `!hamster.exampleDone` or
  `hamster.exampleDone`).
- **Rationale**: Matches the existing `hamster.openSimulator` button placement. The context keys
  are set on `onDidChangeActiveTextEditor` and after any progress change.

## R11. Source of the original examples

- **Decision**: The maintainer supplies the original programs and terrains and decides the level
  assignment. The plan adds the mechanism and a small fixture set for tests. The shipped
  `examples/` content is a task for the maintainer (copy from the original set, write the manifest).
- **Risk**: Some originals may use language features this port does not support yet. Mitigation: a
  test that runs `collectDiagnostics` on every shipped `.ham` and reports any that fail. The result
  decides whether an example waits for a language fix (tracked in the `hamster-language` skill's
  gap list), not whether the feature ships.
