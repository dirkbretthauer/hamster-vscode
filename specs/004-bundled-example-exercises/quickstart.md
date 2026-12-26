# Quickstart: Validating Bundled Example Exercises

Scenarios that prove the feature end to end. Data shapes: [data-model.md](data-model.md).
Commands and menus: [contracts/commands.md](contracts/commands.md).

## Prerequisites

```bash
npm install
npm run compile
```

The shipped `examples/` folder holds the maintainer's programs. For a quick run before they exist,
point the tests at `test/fixtures/examples/`.

## Automated

```bash
npm test               # includes exampleCatalog.test.ts and examples.test.ts
npm run typecheck
npm run lint
```

Expected: manifest validation rejects each invalid case in the data model; `nextAfter` crosses a
level boundary and returns nothing after the last example; progress survives a new
`ExampleProgress` over the same store; the real `examples/` manifest lists only files that exist
and every listed `.ham` passes `collectDiagnostics` (failures listed by example id).

## Manual: desktop (F5, Extension Development Host)

1. Open an empty folder. Run **Hamster: Open Example…**. Expect levels as separators, examples in
   order, no check marks.
2. Pick the first example. Expect `hamster-examples/<id>/` created, the program open, the
   simulator open with its terrain. Press Run.
3. Click **Mark as done** in the editor title. Expect the status bar count to rise by one and a
   **Next example** button on the message.
4. Run **Hamster: Next Example** repeatedly to the end of level 1. Expect level 2's first example
   and the status bar level to change. Run it past the last example. Expect "All examples complete".
5. Edit a copied program, run **Open Example…** and pick it again. Expect the Open existing /
   Overwrite choice; choose Open existing and confirm the edit is intact.
6. Restart VS Code. Expect check marks and the status bar count unchanged.
7. **Hamster: Reset Example Progress**, confirm. Expect no check marks and the start position.
8. Close the folder and run **Open Example…**. Expect a folder picker; cancel it and confirm
   nothing is written.
9. Open a non-example `.ham` and run **Mark Example as Done**. Expect "no example is active".

## Manual: web (Web Extension Host / vscode.dev)

Repeat steps 1 to 4 and 6. Expect the same results, including the copy into a virtual workspace.

## Manual: walkthrough

On a fresh profile open **Get Started**, pick the Hamster walkthrough, click each step button.
Expect each command to run and the steps to complete in order.

## Packaging

```bash
npm run package
unzip -l *.vsix | grep -E 'examples/|media/walkthrough/'
```

Expect `examples/manifest.json`, every example folder and the four walkthrough pages in the
package.
