# VS Code Port — Status Against the Reference Specs

This document tracks the scope and implementation status of `hamster-vscode` against the
reference simulator's `specs/00`–`06` set. Those reference documents live in the sibling
`hamstersimulator-2.9.6/specs/` directory, not in this repository:

| Reference spec | Subject |
| --- | --- |
| `00-overview-and-rebuild-guide.md` | Product architecture and rebuild scope |
| `01-core-domain.md` | Hamster, terrain, execution model, files and configuration |
| `02-compiler-editor-debugger.md` | Java-like language tools, console and debugger |
| `03-workbench-and-simulation-view.md` | Application shell, simulation UI, settings, 3D and i18n |
| `04-flowchart-and-fsm.md` | Flowchart (PAP) and finite-state-machine editors |
| `05-scratch-lego-visual.md` | Scratch-style programming and Lego/NXT |
| `06-alternative-languages-and-dependencies.md` | Alternative language runtimes and dependencies |

**Reviewed:** 2026-12-04
**Project version:** 0.5.0

## Summary

The extension implements the Java-like Hamster programming experience in VS Code: `.ham`
language support, parser and semantic diagnostics, an interpreter, a simulator webview, a
`.ter` terrain editor, and a DAP debugger. It does not attempt to reproduce the original
Swing workbench or bundle every editor, language runtime, and peripheral described by the
reference.

| Spec | Port status |
| --- | --- |
| `00` — Overview | VS Code extension architecture; no separate desktop workbench |
| `01` — Core domain | Hamster and terrain model, `.ter` support, simulator and cooperative concurrency implemented; documented behavioral differences remain |
| `02` — Toolchain | Java-like subset parsed, analyzed, interpreted and debugged; no `javac`, JVM bytecode, or JDI |
| `03` — Workbench and simulation | VS Code UI, simulator webview and terrain custom editor implemented; reference 3D, sound, settings persistence and locale switch are out of scope |
| `04` — Flowchart/FSM | Out of scope |
| `05` — Scratch/Lego | Out of scope |
| `06` — Alternative languages | Out of scope |

## Implemented port

### Core domain and runtime — spec `01`

- The simulator models terrain, walls, corn and hamsters, and supports paired `.ham`/`.ter`
  files. The `.ter` terrain editor supports painting, resizing, undo and saving.
- The interpreter supports imperative and flattened Java-like object-oriented programs,
  including classes, inheritance, exceptions, arrays, collections and the implemented
  Hamster API. Numeric values remain dynamically represented rather than fully Java-typed.
- Hamster threads and the implemented synchronization APIs use a cooperative scheduler.
  Scheduling occurs at hamster commands and blocking operations, rather than arbitrary JVM
  preemption.
- German Hamster language constructs and API names remain supported. User-facing diagnostics,
  simulator messages and exception messages are English-only.

### Compiler, editor and debugger — spec `02`

- VS Code supplies the editor, file operations and syntax-highlighting integration. The
  extension adds parser diagnostics, supported semantic checks, compile validation, Run/Step
  controls and a Debug Adapter Protocol implementation.
- “Compile Program” validates supported syntax and semantics; it does not invoke `javac` or
  generate Java bytecode. The interpreter executes programs in the simulator.
- Debugging includes persistent breakpoints, call stacks, variables, expression evaluation
  and thread views. Since execution is cooperative, a breakpoint stops all threads.
- Supported program-type markers select imperative, object-oriented or class-module parsing.
  Recognized markers for unsupported program types produce an unsupported-type diagnostic.

### Workbench and simulation — spec `03`

- The VS Code extension host and webviews replace the reference Swing workbench. The
  simulator provides 2D terrain rendering, per-hamster sprite tinting, run controls, a log
  and cooperative terminal input. A custom editor handles `.ter` files.
- The simulator exposes the implemented subset of reference settings as controls where
  appropriate (for example, speed); it does not provide persisted equivalents of
  `hamster.properties` or `Programme/settings.properties`.
- Differences from the reference that are intentional or documented include cooperative
  rather than preemptive scheduling, English-only messages, and the simpler log-based
  output experience.

## Explicit scope decisions

Each item below is intentionally **out of scope** for this port, not an untracked feature gap.

| Reference feature | Decision |
| --- | --- |
| Flowchart / PAP editor and execution | Out of scope |
| Finite-state-machine editor and execution | Out of scope |
| Scratch-style block editor and execution | Out of scope |
| Python, Ruby, JavaScript, Scheme and Prolog runtimes/editors | Out of scope |
| Lego / Mindstorms NXT integration | Out of scope |
| 3D / OpenGL simulation view | Out of scope |
| Footstep and music sound effects | Out of scope |
| German/English UI and message localization, including a locale setting | Out of scope; user-facing messages remain English. German Hamster-language names remain supported. |
| Persisted equivalents of `hamster.properties` and `Programme/settings.properties` (such as default-color and speed preferences) | Out of scope |
| Example-program browser | Out of scope |
| Automatic `.ham` header writing | Out of scope |
| New-file templates | Out of scope |

The extension does not provide partial editors or runtimes for these items. For language
markers it recognizes, it reports unsupported program types rather than running them.

## Known differences and remaining limitations

- The simulator's thread scheduling is cooperative, not JVM-preemptive. Its simulation clock
  advances with scheduler steps, which keeps sleep and timer behavior usable during
  single-stepping.
- Java numeric types are not fully represented: in particular, `long`, `float` and `double`
  do not have complete Java width/precision semantics.
- The implemented Java library is a subset; unsupported classes and methods are not implied
  to be available merely because the reference specs describe them.
- UI and exception text is English-only. This does not remove support for German Hamster
  commands, constants or exception class names in programs.
- The architecture, Webview security model, current commands and language support are
  described in `AGENTS.md` and the project README. This status document records the comparison
  and scope decisions; it is not an exhaustive API reference.
