# Hamster Simulator – VS Code Extension

A VS Code extension for writing and running [Hamster Simulator](https://www.java-hamster-modell.de/) programs (`.ham` files) with an integrated visual simulator.

## Features

- **Syntax highlighting** for `.ham` files (Java-like Hamster language)
- **Simulator panel** with Compile, Run, Step, Pause, Stop, and Reset controls
- **Terrain editor** for `.ter` files with wall, corn, and hamster placement tools
- **Real-time diagnostics** showing parse errors as you type
- **Step debugging** with line highlighting in the editor

## Usage

1. Open a `.ham` file
2. Click the ▶ icon in the editor title bar (or run **Hamster: Open Simulator** from the command palette)
3. Click **Run** to execute the program or **Step** to step through it

By default the simulator loads the program's terrain: the `.ter` file with the same name as the `.ham` file, or the only `.ter` file in its folder. Open a `.ter` file directly to edit the terrain visually.

To use another terrain, pick it in the terrain dropdown at the start of the simulator's terrain toolbar, which lists the workspace's `.ter` files, or run **Hamster: Load Terrain in Simulator** from the command palette, the terrain editor's title bar, or the Explorer context menu of a `.ter` file. The simulator then keeps that terrain (📌) while you switch programs, until you choose **From program** in the dropdown or run **Hamster: Use the Program's Terrain in Simulator**.

Edits made in the simulator (walls, corn, the hamster, or a New territory) are marked ● in the dropdown. **Save** writes them to the terrain's `.ter` file and **Save As...** to another file, which the simulator then keeps. A run changes the territory, so saving waits until the program has stopped and **Reset** has restored the territory from before the run.

The simulator follows changes to the terrain's file, from the terrain editor (even before saving) or from other tools. While a program runs, it reloads the file once the program stops (↻ in the dropdown). If the simulator has unsaved edits of its own, it asks before reloading.

## Commands

| Command | Description |
|---|---|
| `Hamster: Open Simulator` | Open the simulator panel |
| `Hamster: Compile Program` | Check syntax and supported semantic errors |
| `Hamster: Run Program` | Run the current program |
| `Hamster: Step` | Execute one step |
| `Hamster: Stop` | Stop execution |
| `Hamster: Reset` | Restore the territory from the start of the last run |
| `Hamster: Load Terrain in Simulator` | Load a `.ter` file into the simulator and keep it while programs change |
| `Hamster: Use the Program's Terrain in Simulator` | Go back to loading the program's own terrain |
| `Hamster: Save Simulator Terrain` | Save the simulator's territory to its `.ter` file |
| `Hamster: Save Simulator Terrain As...` | Save the simulator's territory to another `.ter` file and keep that one |

## Development

```bash
npm install
npm run compile
# Press F5 in VS Code to launch Extension Development Host
```

To build a `.vsix` package:

```bash
npm run package
```

### Pull request checks

GitHub Actions runs `Build (no warnings)` and `Tests` on every push and on pull
requests targeting `main`. The build runs `npm run compile -- --fail-on-warnings`,
so webpack warnings fail the check rather than producing a successful build.
The test check runs the full `npm test` command (language smoke tests and all
Node.js test suites). The optional reference-corpus scripts require files outside
this repository and are not part of this test suite.

Both checks are required by `main` branch protection, including for administrators,
and branches must be up to date before merging. No review approvals are required.
Protection is configured in GitHub's branch settings, not by this workflow file;
keep the required check names in sync if renaming these jobs. "No warnings" applies
to webpack build diagnostics, not npm dependency deprecation or audit notices.
