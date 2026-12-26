# Implementation Plan: Bundled Example Exercises

**Branch**: `004-bundled-example-exercises` | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/004-bundled-example-exercises/spec.md`

## Summary

Ship the original example programs inside the extension as a leveled pack and let the user work
through it: **Hamster: Open Example…** (Quick Pick grouped by level), **Next Example**, **Mark
Example as Done / Not Done**, **Reset Example Progress**, a status bar item, and a Get Started
walkthrough.

The approach has three parts, chosen so the later Hamster Academy sidebar can reuse them:

1. **One manifest** (`examples/manifest.json`) lists levels, examples, their order and their files.
   The files sit next to it in `examples/`. Nothing is bundled by webpack: the host reads them at
   run time through `vscode.workspace.fs` from the extension's own URI, which works in the
   desktop and the web host.
2. **A pure core** (`src/exampleCatalog.ts`) with no `vscode` import: it validates the manifest,
   flattens it into play order, finds "next", and holds the progress rules over a minimal
   `Memento`-shaped store. Unit tests cover it directly, and the sidebar will call the same API.
3. **A thin host layer** (`src/examples.ts`) registers the commands, builds the Quick Pick and the
   status bar item, copies files and opens program + simulator. It reuses the existing
   `hamster.openSimulator` flow, which already loads the active `.ham` editor and its terrain.

Progress lives in `ExtensionContext.globalState`, is keyed by example id, and is never synced
(no `setKeysForSync`).

## Technical Context

**Language/Version**: TypeScript 5.x (`src/`, extension host), erasable syntax only (AGENTS.md)

**Primary Dependencies**: VS Code API ^1.85 only (`commands`, `window.showQuickPick`,
`StatusBarItem`, `workspace.fs`, `Memento`, `contributes.walkthroughs`). No new npm packages.

**Storage**: `globalState` for progress; JSON manifest and `.ham`/`.ter` files shipped in the
extension package. Copies are written to the user's workspace.

**Testing**: `node --test` unit tests in `test/` for the catalog and progress rules, and the
host layer through `loadHostModule` with the `vscode` mock. Manifest integrity is a test that
runs over the real `examples/` folder. Manual F5 and Web Extension Host check for the UI.

**Target Platform**: Desktop VS Code (`main`) and vscode.dev (`browser`). All file access via
`vscode.workspace.fs` and `vscode.Uri`.

**Project Type**: VS Code extension.

**Performance Goals**: Quick Pick appears in under 200 ms (one small JSON read, cached after the
first read). No work at activation beyond registering commands.

**Constraints**: Offline; never overwrite user files unasked; activation stays cheap; every
disposable on `context.subscriptions`.

**Scale/Scope**: Tens of examples in up to ~10 levels. Two new source files, one manifest,
`package.json` contributions, one walkthrough (4 short markdown pages), one test file.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | Note |
|-----------|--------|------|
| I. Reference Fidelity | Pass | Programs and terrains ship unchanged from the reference set; this feature does not touch language or `.ter` semantics. The `.ter` files are copied byte for byte. |
| II. Language Pipeline Integrity | Pass | No lexer, parser or runner change. |
| III. Webview Security & Typed Message Protocol | Pass | No new webview and no new message. The simulator is opened through the existing command. |
| IV. Web-Compatible, Well-Behaved Host | Pass | `workspace.fs` and `Uri.joinPath` only; no `fs`/`path`. Commands, status bar item and listeners are disposed via `context.subscriptions`. Activation only registers. All failures reach `show*Message`. IDs are `hamster.*`. |
| V. Test-Backed Changes | Pass | Pure helpers get `test/` coverage (see Project Structure). Manual F5 and Web Extension Host check recorded in the PR. |
| VI. Simplicity & Focused Changes | Pass | Two files, no framework. No abstraction until the sidebar exists, except that the catalog is pure so the sidebar can use it (FR-017). |

**Post-design re-check**: still Pass. Design added no violating element. One doc inconsistency
found: the constitution still says `lang/*.js` and `.js` webview modules, while AGENTS.md says
TypeScript. It does not affect this feature, so it is noted, not fixed here.

## Project Structure

### Documentation (this feature)

```text
specs/004-bundled-example-exercises/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── commands.md             # commands, menus, context keys, walkthrough
│   └── manifest.schema.json    # shape of examples/manifest.json
├── checklists/requirements.md
└── tasks.md                    # /speckit-tasks, not created here
```

### Source Code (repository root)

```text
examples/
├── manifest.json                    # levels, examples, order, files
└── <example-id>/                    # one folder per example, original file names inside
    ├── <OriginalName>.ham
    └── <OriginalName>.ter           # optional; more files allowed (class programs)

media/walkthrough/                   # step pages for the Get Started walkthrough
├── open-example.md
├── run.md
├── mark-done.md
└── next-level.md

src/
├── exampleCatalog.ts                # NEW, pure: parse/validate manifest, play order, next,
│                                    #   ExampleProgress over a Memento-shaped store
├── examples.ts                      # NEW, host: commands, Quick Pick, copy, status bar, context keys
└── extension.ts                     # CHANGED: call registerExampleCommands(context)

package.json                         # CHANGED: commands, menus, walkthroughs
.vscodeignore                        # unchanged: examples/ and media/ must NOT be excluded
test/
├── exampleCatalog.test.ts           # NEW: manifest validation, order, next, progress rules
├── examples.test.ts                 # NEW: copy/overwrite, open flow, mark done (vscode mock)
└── fixtures/examples/               # NEW: small manifest + files for the tests
AGENTS.md, CHANGELOG.md              # CHANGED: architecture entry and release note
```

**Structure Decision**: Single extension project. Pure logic and host glue are split into two
files because the Academy sidebar will import the pure part, and because the pure part can be
tested without the `vscode` mock. The manifest is hand-maintained JSON, validated by a unit
test over the real `examples/` folder, not generated.

## Complexity Tracking

No constitution violations to justify.
