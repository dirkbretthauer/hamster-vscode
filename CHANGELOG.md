# Changelog

## 1.1.0

### Bundled Puzzles

- The example programs from book 1, chapters 7 and 8 now ship with the extension as puzzles, grouped into
  levels. **Hamster: Open Puzzle…** lists them, copies the chosen one into
  `hamster-puzzles/` in your workspace (asking before it overwrites anything), opens it and loads
  the simulator with its terrain
- **Hamster: Next Puzzle** continues with the following example and the next level. Mark an
  example as done with the check button in the editor title or **Hamster: Mark Puzzle as Done**;
  the status bar shows your level and how many of its puzzles are done. **Hamster: Reset Puzzle
  Progress** starts over. Progress stays on your computer
- A **Get Started with Hamster** walkthrough leads through these steps
- A puzzle opens as a task: the simulator shows the territory with a collapsible panel above it that
  holds the story, the challenge and the technique to use (in German), and the editor shows an
  empty starter program. **Hamster: Show Solution**, the editor title button or **Lösung ansehen** in the
  panel opens the solution read-only beside your program after a confirmation; it never marks the
  puzzle done and writes no file

### Under the Hood

- The package no longer contains development folders such as `lang/`, `specs/` and `scripts/`; it
  shrinks from about 520 KB to about 145 KB

## 1.0.0

### Terrains in the Simulator

- A terrain dropdown at the start of the simulator's terrain toolbar lists the workspace's `.ter`
  files, those next to the program first. **From program** goes back to the program's own terrain
- A chosen terrain stays loaded (📌) while you switch programs, run, step, compile or debug, so one
  program can run against several terrains and terrains from other folders can be used.
  **Hamster: Load Terrain in Simulator** pins one from the Explorer, the terrain editor's title bar
  or the Command Palette, and **Hamster: Use the Program's Terrain in Simulator** unpins it
- **Save** and **Save As...** write the simulator's territory to a `.ter` file, as toolbar buttons
  and commands. Unsaved edits are marked ● in the dropdown, and choosing another terrain asks before
  discarding them. Saving waits until the program has stopped and **Reset** has restored the
  territory from before the run
- The simulator follows changes to its terrain's file, from the terrain editor (even before saving)
  or from other tools. During a run it reloads once the program stops (↻ in the dropdown), and it
  asks first when the simulator has unsaved edits of its own
- Unsaved edits in the terrain editor now reach the simulator

### Under the Hood

- The tests are TypeScript and type-checked, and CI lints with `typescript-eslint`

## 0.6.0

### Java Library for the Course Samples

- `java.util.Random`, seeded or not; seeded instances produce the same numbers as Java
- Collections: `ArrayList`, `Vector`, `LinkedList`, `Stack`, `HashMap` and `HashSet`, with for-each
  over lists, queues and sets, and `equals` from your own classes for lookups
- `java.util.Timer`/`TimerTask`, and `Calendar`/`Date` on the simulation clock
- Synchronizers: `Semaphore`, `ReentrantLock`, `Condition`, `AtomicBoolean`, `CountDownLatch`,
  `CyclicBarrier`, `Exchanger` and the blocking queues
- Thread pools: `ExecutorService` from `Executors`, `FutureTask`, `Callable`, and threads started
  from a `Runnable`
- A `java.lang` subset: `String` methods including `split`, `Math`, `Integer`, `Character`,
  `StringBuilder` and `System.out`
- A class that extends a library class, such as `class Gate extends Semaphore`, can call the
  inherited methods directly

### Java Semantics

- `int` arithmetic wraps at 32 bits, `/` truncates, and dividing by zero throws `ArithmeticException`
- `char` literals and values, which compute as numbers and print as characters
- Plain `continue` in every loop, and `final` local and for-each variables
- Out-of-range array and string indices throw `ArrayIndexOutOfBoundsException` and
  `StringIndexOutOfBoundsException`; calls and field access on `null` throw `NullPointerException`
- `interrupt()` on a hamster waiting in `wait()` makes it take the monitor back and throw
  `InterruptedException`
- Null monitors, enums, threads and runaway recursion throw exceptions a program can catch

### Behaviour of the Reference Simulator

- Hamster creation and `init` match the reference: invalid positions, directions and mouth counts
  throw `HamsterInitializationException`, and new hamsters get the automatic colour
- Failed commands report as the reference does, for example `WallInFrontException (0, 2)`, and
  `getHamster()` returns the hamster that failed
- An uncaught error is logged with its source line and call stack
- The log shows every instruction in the reference format, such as `vornFrei() : false`, coloured
  per hamster
- The speed slider is the reference's delay after each hamster command. The new Pause button
  pauses a run; Run or Step continues it, and Reset restores the territory once a run has ended
- Malformed `.ter` files are rejected with the line of the error instead of loading an empty
  territory, and saving keeps the file's line endings

### Compile and Editor Checks

- Compile reports every error it finds and highlights the first one
- The editor and Compile flag unknown functions and variables, wrong argument counts, literal type
  mismatches, duplicate classes, missing `return` statements, and locals read before they are
  assigned

### Debugger

- Arrays and objects in the Variables view expand into their elements and fields
- The Call Stack view lists every hamster thread
- Evaluating an expression no longer changes the running program
- While a debug session runs the program, the simulator toolbar ignores commands and points to the
  debug toolbar

### Fixes

- The terrain editor stays in sync with its file when its tab is hidden, and across undo and redo

### Under the Hood

- The extension is now written in TypeScript and type-checked in CI, and the interpreter is split
  into smaller modules

## 0.5.0

### Cooperative Hamster Threads

- Several hamsters can now act at the same time: `start()` runs a hamster's `run()` method
  concurrently, over one shared terrain, the way the reference simulator does
- The program keeps running until every started hamster has finished; hamsters marked with
  `setDaemon(true)` do not keep it alive
- An uncaught error in one hamster reports that hamster and leaves the others running
- Real mutual exclusion for `synchronized` blocks and methods: per object and per class, re-entrant,
  and released even when an exception unwinds out of the section
- `wait()`, `notify()` and `notifyAll()` let hamsters suspend and signal each other, so the course's
  semaphore, producer/consumer, readers/writers and dining-philosophers exercises work
- Thread lifetime control: `join()`, `Thread.sleep()`, `interrupt()`, `isInterrupted()`,
  `Thread.interrupted()`, `isAlive()`, `setDaemon`/`isDaemon`, `setPriority`/`getPriority`,
  `setName`/`getName`, `stop()`, `Thread.currentThread()` and `Thread.yield()`
- `InterruptedException` can be caught like any other exception
- A program in which every hamster is permanently blocked now reports the deadlock, naming each
  hamster and what it is waiting for, instead of appearing to hang
- The simulator marks the hamster that performed the most recent action
- The debugger shows every live hamster as its own thread with its own call stack, scopes and
  variables; threads appear and disappear as hamsters start and finish, and a blocked hamster
  reports what it is waiting for. Stepping advances the hamster you selected
- Reading from the terminal now blocks only the hamster that asked; the others keep running
- A hamster may loop forever as long as it keeps acting — `while (true) { … vor(); }` is no longer
  cut off by the runaway-loop guard, which now measures progress per hamster
- Interleaving is deliberately varied, so a program with unprotected shared data can genuinely go
  wrong; two runs of the same concurrent program may differ

### Full Sample-Program Parsing

- All 920 Java-like sample programs of the reference Hamster Simulator now parse without false errors
- Formerly unsupported constructs now work:
  - constant-only `enum`s with `values()`, `valueOf()`, `name()`, `ordinal()`, and `switch` over enum constants
  - for-each loops over arrays
  - varargs parameters (`int... values`)
  - class literals `Foo.class` and `getClass()`
  - several variables in one declaration (`A a = null, b = null;`)
  - qualified type names (`java.util.Calendar c`, `new pkg.Type()`), resolved by simple name
  - `long` literals (`0L`), as plain numbers
- Enums with constructors, fields, or methods still report a clear "not supported" error
- New language support:
  - generics (type arguments, wildcards, generic classes/interfaces/methods; erased at runtime)
  - `synchronized` methods and blocks
  - `try` with several `catch` clauses and `finally`
  - `instanceof`
  - array initializers (`{ 1, 2 }`, `new int[] { … }`)
- Runtime errors now name the missing Java library class (e.g. `ArrayList`) or say that hamster threads are not supported
- Syntax highlighting for `finally`, `instanceof`, `synchronized`, and `enum`
- `npm run conformance` reports known gaps separately and can require a 100% in-scope pass rate

## 0.4.0 — Compile Button & Debugger Integration

- Added a **Compile** button to the simulator toolbar (left of Run) that validates the current `.ham` file and reports errors with line/column information
- Parser gained a `strict` option that surfaces previously-swallowed top-level garbage (e.g. malformed function declarations next to a valid `void main()`); the Compile button uses it
- Added full **VS Code debugger** integration for `.ham` files (press F5)
  - Breakpoints in the editor gutter
  - Step over / step in / step out, continue, pause
  - Call stack showing nested user-function calls
  - Variables view with Locals (current frame) and Globals
  - Hover and watch expressions for identifiers
  - Program output routed to the Debug Console
- Runner now tracks call frames (`state.frames`) to support stack traces

## 0.3.0 — Global Variable Support

- Added support for top-level (global) variable declarations in imperative programs (e.g., `int richtung = 0;` before `void main()`)
- Parser now collects globals in both normal and compatibility modes
- Runner initializes global variables into the root scope before `main()` executes

## 0.2.0 — Web Extension Support

- Migrated to VS Code web extension — now runs in vscode.dev and github.dev
- Replaced Node.js `fs`/`path` APIs with `vscode.workspace.fs` and `vscode.Uri`
- Added webpack bundling for `webworker` target
- Fully compatible with desktop VS Code as well

## 0.1.0 — Initial Release

- Syntax highlighting for `.ham` files (Java-like Hamster language)
- Simulator panel with Run, Step, Stop, and Reset controls
- Canvas-based terrain rendering with hamster, walls, and corn
- Step debugging with editor line highlighting
- Custom terrain editor for `.ter` files with wall, corn, and hamster placement tools
- Real-time parse error diagnostics
