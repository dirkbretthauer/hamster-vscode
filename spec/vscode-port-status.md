# VS Code Port — Spec Conformance Status

## Scope
Tracks how well `hamster-vscode` (this repo) implements the behavior documented in the original Java
application's specs, located in the sibling repo:
`hamstersimulator-v29-06-eclipse/hamstersimulator-2.9.6/spec/` (`hamster-language.md`, `domain-model.md`,
`simulation-ui.md`, `console.md`, `editor.md`, `compiler-pipeline.md`, `debugger-ui.md`,
`alternate-frontends.md`, `platform-concerns.md`, `architecture.md`).

This is a living checklist derived from a full-codebase review (see review date below). Update it as items
are fixed. Each finding that warrants standalone tracking is linked to a GitHub issue once filed (see
"Issue Filing" at the end — issue numbers to be filled in once created, since this environment could not
create them automatically).

**Review date:** 2026-09-20
**Reviewed against:** `hamster-vscode` v0.4.0 (`package.json`), full `src/` + `lang/` + `syntaxes/`.

## Executive Summary
The port is architecturally sound and, in the debugger/diagnostics area, **exceeds** the original (real
persistent breakpoints, live squiggle diagnostics — the original had neither). The weakest area is **language
conformance**: the custom JS lexer/parser/runner in `lang/` covers most of Band 1 (imperative) but only a
small fraction of Band 2 (the full Java-like OO/exception/concurrency model documented in
`hamster-language.md`).

**Update 2026-10-05 (feature `specs/001-full-sample-parsing`):** all 904 in-scope Java-like sample programs of
the reference simulator now parse (`node scripts/conformance.cjs --min-pass-rate=1`). The other 16 use
one of seven explicitly unsupported constructs and are reported as known gaps (see section 2).
The Java class library remains a runtime gap; cooperative concurrency is now supported (see the
2026-10-06 update below).

**Update 2026-10-05 (feature `specs/002-known-gap-constructs`):** the seven known-gap constructs are now
supported, so all 920 Java-like sample programs parse, with 0 known gaps.

**Update 2026-10-06 (feature `specs/003-cooperative-threads`):** a started hamster is now its own
cooperatively-scheduled thread, so the Band 3 chapter 10–12 teaching programs run. Of the 158
concurrency-using sample programs, **99 need nothing beyond threads and monitors** and are in scope
(`npm run concurrency-corpus`); 48 additionally need `util.AllroundHamster` (a pre-existing import
gap), 6 need `java.util.concurrent`/`Timer`, and 5 need collection classes. No syntax changed, so
the parse rate is unaffected.

**Update 2026-10-30 (issue #66):** added cooperative `Semaphore`, `ReentrantLock`, and `Condition`
operations plus `AtomicBoolean`, covering the course samples that use explicit synchronizers.

**Update 2026-10-30 (issue #61):** added cooperative `CountDownLatch`, `CyclicBarrier`, `Exchanger`,
and the blocking queues `ArrayBlockingQueue`, `LinkedBlockingQueue`, and `SynchronousQueue`, covering
the Band 3 chapter 13 samples (`wettrennen`, `bergsteigen`, `austauschen`, `syncqueue`). Samples that
also import `util.AllroundHamster` still stop at that pre-existing gap.

**Update 2026-11-29 (issue #63):** added `ExecutorService` (`Executors.newFixedThreadPool`,
`newSingleThreadExecutor`, `newCachedThreadPool`), `Callable`, `FutureTask`, `ExecutionException`,
and `new Thread(runnable)`, which previously started a thread that did nothing. `execute.ham` and
`summenbeispiel.ham` now run; both `MaxKoernerAnzahl.ham` samples compute the right result once
`util.AllroundHamster` is available, which is still the pre-existing gap above.

Deviations from the reference, required by the constitution's reference-fidelity rule:

| Deviation | Reference behaviour | What this port does, and why |
| --- | --- | --- |
| Scheduling is cooperative, not pre-emptive | Real JVM threads, pre-empted anywhere | One hamster acts at a time, switching at hamster commands and blocking operations — exactly the points `IHamster._intern_sleep_200405()` marks. Keeps the webview responsive and the debugger coherent. |
| Interleaving is varied but not reproducible | Varied, via real thread scheduling | Weighted random choice among runnable threads. Deliberate: a fixed order would make unprotected programs always produce the right answer and hide the race the chapter 11 exercises teach. A consequence is that a failed run cannot be replayed by re-running it. |
| Priority means "picked more often" | `random() * (2 + MAX_PRIORITY - getPriority())` gives *higher*-priority threads more no-op yield points (`IHamster.java:76-85`) | Selection weight is the priority itself, so priority 10 is picked ten times as often as priority 1 and nobody is starved. The reference formula inverts the intuitive meaning and is an artefact of its Swing instruction pipeline. |
| `sleep`/timed `wait` use a simulation clock | Wall-clock milliseconds | Durations convert to scheduler steps (`STEPS_PER_MILLISECOND`). Wall-clock would make `Thread.sleep(2000)` expire instantly while single-stepping, making chapter 10.1's `stop.ham` undebuggable. During Run, a step in which every hamster sleeps lasts its 100 simulated ms, so a sleep alone takes about its real duration. |
| No `$_dibo_p_intern$` marker instruction | Pushes an invisible no-op through the processor to create extra preemption points | Dropped: it is an artefact of the Java UI pipeline (swallowed by `LogPanel.java:57` and `DialogTerminal.java:123`) with no counterpart here, and it would pollute the instruction log. |
| A breakpoint stops every thread | JDI can stop one thread | Cooperative execution means only one hamster is ever mid-action, so a stop-the-world snapshot is consistent. Stepping still advances the selected thread. |
| Thread count is capped | Unbounded | A documented limit keeps the editor responsive; it is far above anything the course material uses. |

| Area | Spec doc(s) | Status |
| --- | --- | --- |
| Editor & syntax highlighting | `editor.md` | 🟢 Appropriate simplification via native VS Code + TextMate grammar |
| Terrain custom editor (`.ter`) | `simulation-ui.md`, `domain-model.md` | 🟡 Mostly compatible, some gaps |
| Simulation rendering | `simulation-ui.md` | 🟡 Functional, missing per-hamster color sprites |
| Console/Terminal I/O | `console.md` | 🟢 Reasonably simplified (log panel + cooperative input) |
| Compiler pipeline | `compiler-pipeline.md` | 🟡 "Compile" is parse-validate only; no program-type marker handling |
| Debugger | `step-mechanism.md`, `debugger-ui.md` | 🟢 Real breakpoints (improvement) and distinct step-in/over/out |
| Hamster language — Band 1 | `hamster-language.md` | 🟡 ~70–75% complete |
| Hamster language — Band 2 (OO) | `hamster-language.md` | 🟢 Class model, generics (erased), exceptions incl. `finally`, `instanceof` |
| Hamster language — Band 3 (concurrency) | `hamster-language.md` | 🟢 Cooperative threads, monitors, `wait`/`notify`; ⚪ scheduling deviations documented below |
| Alternate frontends / 3D / i18n | `alternate-frontends.md`, `platform-concerns.md` | 🟢 Correctly out of scope, no confusing remnants |

## Detailed Findings

### 1. Language: Lexer (`lang/hamster-lexer.js`)
- 🟢 Control-flow keywords `switch`, `case`, `default`, `break`, `try`, `catch`, `finally`, and `throw` are recognized, as are `instanceof` and `synchronized`.
- 🟢 `long` literals (`0L`) are accepted. ⚪ Deviation: they are JavaScript numbers, exact only up to 2^53, with no 64-bit overflow semantics.
- 🟢 Compound-assignment operators `+=`, `-=` are recognized.
- 🟡 Identifier grammar excludes `$` (spec allows `[A-Za-z_$][A-Za-z0-9_$]*`).
- 🟡 Unknown string escapes are silently accepted (drops backslash) instead of raising a lexical error.
- 🟢 Core Band-1 keywords, comments, numeric/boolean/null/string literals, common operators all present.

### 2. Language: Parser (`lang/hamster-parser.js`)
- 🟢 Full Band 1 statement/expression grammar: `if/else`, `while`, `do/while`, `for` (desugared), `return`, blocks, calls, member access, indexing, postfix `++`/`--`.
- 🟢 Compatibility mode retains classes and interfaces with modifiers, inheritance, implemented interfaces, fields, constructors, and methods.
- 🟢 `switch/case/default/break` and `try/catch/finally/throw` (several `catch` clauses, optional `finally`) parse to dedicated AST nodes.
- 🟢 `instanceof` parses at relational precedence, including qualified, generic, and array types.
- 🟢 Generics: type arguments (nested, wildcards, diamond after `new`) and type parameters on classes, interfaces, and methods parse and are erased in the AST.
- 🟢 `synchronized` parses as a method modifier and as a `synchronized (lock) { … }` statement.
- 🟢 Array initializers (`{ … }`, nested, trailing comma) parse in declarations and after `new T[]`.
- 🟢 Qualified type names (`java.util.Calendar c`, `new pkg.Type()`) resolve by simple name, since packages are not modelled.
- 🟢 Several variables in one local, global, or `for` declaration.
- 🟢 Class literals `Foo.class` (one canonical value per class) and `getClass()`.
- 🟢 for-each loops over arrays and the supported list, queue, and set collections; maps are not iterable.
- 🟢 Varargs parameters, with Java's exact-arity-first overload choice and array pass-through.
- 🟢 Constant-only enums: `values()`, `valueOf()`, `name()`, `ordinal()`, `compareTo()`, unqualified `switch` labels. 🟡 Enums with constructors, constant bodies, or members are a tagged known gap (`enum-body`); no sample uses them.
- 🟢 Casts `(int) expr` / `(Type) expr` parse; `(int)` truncates like Java, and reference casts to known classes/interfaces throw a catchable `ClassCastException` on mismatch.
- 🟢 Prefix and postfix `++`/`--` are parsed.
- 🟢 Array creation (`new int[n]`, `new boolean[r][c]`, `new Type[n][]`) supports primitive element types and multiple dimensions, with Java default element values.
- 🟡 Unsupported top-level syntax can be silently skipped in non-strict compatibility mode rather than reported as an error.

### 3. Language: Runner/Interpreter (`lang/hamster-runner.js`)
- 🟢 Binary `+` performs numeric addition unless either operand is a string, matching Java string concatenation semantics.
- 🟢 Postfix `++`/`--` supports identifiers, array elements, and object members.
- 🟢 User-defined objects support inherited fields, constructor chaining, virtual method dispatch, and `this`/`super` access.
- 🟢 `try/catch/throw` supports typed catches, user-thrown values and objects, and the documented German/English `HamsterException` hierarchy. Failed `vor`/`nimm`/`gib` calls surface as catchable `WallInFrontException`/`TileEmptyException`/`MouthEmptyException`; uncaught exceptions remain fatal.
- 🟢 Failed commands match the reference's English texts (issue #85): `toString` is `WallInFrontException (R, S)`, `TileEmptyException (R, S)` or `MouthEmptyException`, `getMessage()` is `null`, and `getReihe`/`getSpalte` give the wall tile (outside the territory at its edge) or the empty tile. An uncaught error is logged with Java-style `at <method> (line N)` lines, innermost call first. ⚪ The reference's German texts (`MauerDaException (R, S)`, `Hamster steht auf Kachel …`) are out of scope, since messages are English-only (see section 9). 🟢 `HamsterException.getHamster()` returns the hamster whose command failed (the receiver for `h.vor()`, the standard or default hamster for bare `vor()`). `loeschen()` is not added: it belongs only to the reference's non-Java interpreter `Hamster` (marked "not part of the standard Hamster model"), and the corpus samples calling it define it themselves.
- 🟢 `switch` uses Java-style matching and fall-through; `break` exits the nearest loop or switch.
- 🟢 German and English Hamster API names dispatch consistently for top-level and object calls, including console input/output and property getters.
- 🟢 `Territorium`/`Territory` static queries and German/English direction and color constants are available, including `Territorium.getKachel`/`Territory.getTile`: one lock object per tile for `synchronized`, throwing `ArrayIndexOutOfBoundsException` outside the territory.
- 🟢 Multiple `catch` clauses match in order. `finally` runs on every exit path, and a `return`/`throw` inside it overrides the earlier outcome. `instanceof` uses the same class/interface hierarchy as casts and `catch` and is `false` for `null`.
- 🟢 Array initializers evaluate their elements left to right; literal-only global initializers are constant-folded.
- 🟢 Array reads, writes, compound assignments, and prefix/postfix updates reject negative, non-integer, and out-of-range indices with catchable `ArrayIndexOutOfBoundsException`, without growing the array. String indexing throws `StringIndexOutOfBoundsException`; both inherit from `IndexOutOfBoundsException`. Uncaught bounds errors carry the index expression's source location.
- 🟢 `synchronized` performs real mutual exclusion, per object and per class literal, re-entrant, and released on every exit path including an exception unwinding out of the section.
- 🟢 Cooperative concurrency: a started hamster becomes its own thread, matching the reference, where `IHamster extends Thread` and every hamster command is a scheduling point (`IHamster.java:33, 87-142`). Supported: `start`, `run`, `join`, `sleep`, `interrupt`, `isInterrupted`, `Thread.interrupted`, `isAlive`, `setDaemon`/`isDaemon`, `setPriority`/`getPriority`, `setName`/`getName`, `stop`, `Thread.currentThread`, `Thread.yield`, `wait`/`notify`/`notifyAll`, and `InterruptedException`.
- 🟢 `java.util.Random` supports the corpus-used no-argument and seeded constructors plus Java-compatible `nextInt(bound)`.
- 🟢 Numeric semantics (issue #83): arithmetic on two int-range integers is Java `int` arithmetic, so it wraps at 32 bits (also `++`, `--`, `+=`, `-=`, unary `-`), truncates division, and throws catchable `ArithmeticException: / by zero` for `/` and `%`. Other values (`Math` results, epoch milliseconds, large `long` literals) use floating-point arithmetic. Calls and field access on `null` throw `NullPointerException`.
- 🟡 **Numeric deviations.** Numbers carry no static type: a `long` holding small values wraps like an `int`, `double` results that happen to be whole numbers use integer division, and whole doubles print without `.0` (`Math.sqrt(16)` prints `4`).
- 🟢 `java.lang` subset in `src/webview/simulator/javaLang.js`: `String` (`length`, `isEmpty`, `equals`/`equalsIgnoreCase`, `charAt`, `substring`, `indexOf`/`lastIndexOf`, `contains`, `startsWith`/`endsWith`, `compareTo`/`compareToIgnoreCase`, `concat`, `replace`, `toUpperCase`/`toLowerCase`, `trim`, `new String(...)`, `String.valueOf`); `Math` (`random`, `abs`, `max`, `min`, `sqrt`, `pow`, `floor`, `ceil`, `round`, `PI`, `E`); `Integer` (`parseInt` with `NumberFormatException`, `valueOf`, `toString`, `MAX_VALUE`/`MIN_VALUE`, and boxed `new Integer(n)` with `intValue`/`equals`/`compareTo`, held as plain numbers); `StringBuilder`/`StringBuffer` (`append`, `insert`, `reverse`, `deleteCharAt`, `setLength`, `length`, `charAt`, `toString`); `System.out`/`System.err` `print`/`println` (one log line per call, `err` in red); `Scanner(System.in)` `nextInt`/`next`/`nextLine` on the terminal input. String index errors throw `StringIndexOutOfBoundsException`.
- 🟢 Issue #83: `char` literals (with `\n`, `\'`, octal and `\uXXXX` escapes) and `char` values compute by their code (`'a' + 1 == 98`, `c++`, `(char) (c + 1)`, `switch` on chars) but print as characters; `int i = 'a'` widens. `charAt`, `s[i]`, and `toCharArray()` return chars, and `Character` offers `isDigit`, `isLetter`, `isLetterOrDigit`, `isUpperCase`, `isLowerCase`, `isWhitespace`, `toUpperCase`, `toLowerCase`, `getNumericValue`, `valueOf`, `toString`. `String.split(regex[, limit])` follows Java (trailing empty strings dropped; an invalid pattern throws `PatternSyntaxException`, an `IllegalArgumentException`). Plain `continue` works in all loops, also through `switch` and `finally`. Deviation: a plain assignment `x = 'a'` to an `int` variable keeps the char (it still computes as 97 but prints as `a`), since the runner does not track declared types after declaration; `(char) -1` does not parse as a cast.
- ⚪ Not planned (#83): `double`/`float` (numbers stay untyped), lambdas, and labelled `break`/`continue` (no reference sample uses them). `s[0]` on strings stays supported (issue #74 made it bounds-checked).
- 🟢 Collection APIs used by the reference samples are available: `ArrayList`/`Vector` indexed list operations plus `indexOf`, `contains`, and `remove(Object)`, `LinkedList` queue operations, `HashMap` key operations, `HashSet` add/contains/remove and iteration, plus enhanced-for over lists, queues, and sets. List lookups compare with user-defined `equals`; `HashSet`/`HashMap` also require a matching user-defined `hashCode`, as in Java, including through `super.add` in subclasses. `remove` with an `int` argument removes by index, otherwise by object. Bad indices, `Random.nextInt` bounds, and exhausted iterators throw catchable `ArrayIndexOutOfBoundsException` (`Vector`)/`IndexOutOfBoundsException`, `IllegalArgumentException`, and `NoSuchElementException`. Collection generics remain erased.
- 🟢 `Stack`/`java.util.Stack` supports `push` (returns the pushed value), LIFO `pop`/`peek`, `empty`/`isEmpty`, `size`, and equals-based `search` (1-based from the top, `-1` if absent). Inherited `Vector` list operations, bottom-to-top enhanced-for/iterator traversal, and user subclasses are supported. Empty `pop`/`peek` throw catchable `EmptyStackException` (a `RuntimeException`); bad indices throw `ArrayIndexOutOfBoundsException`.
- 🟢 The `Hamster(Hamster)` copy constructor used by `stackprogramm.ham` creates an independent hamster with the source position, direction, grain count, and color. Copying an uninitialized hamster leaves the copy uninitialized, as in the Java reference.
- 🟢 `java.util.Timer`/`TimerTask` (issue #65): `schedule(task, delay | Date[, period])` (fixed delay), `scheduleAtFixedRate(task, delay | Date, period)`, `Timer.cancel`/`purge`, `TimerTask.cancel`/`scheduledExecutionTime`, `new Timer(isDaemon)`/`new Timer(name[, isDaemon])`, and user subclasses of both. Each timer runs its tasks on its own cooperatively-scheduled worker thread, so tasks can command hamsters. Illegal arguments throw catchable `IllegalArgumentException`; scheduling on a cancelled timer or rescheduling a task throws `IllegalStateException`; an exception escaping a task cancels its timer.
- 🟢 `java.util.Calendar` (`getInstance`, `get`/`set`/`add` incl. month-end clamping, `getTime`/`setTime`, `getTimeInMillis`/`setTimeInMillis`, comparisons, field and month/weekday constants) and `java.util.Date` (`new Date()`, `new Date(millis)`, `getTime`/`setTime`, `before`/`after`/`compareTo`), also fully qualified (`java.util.Calendar.getInstance()`). Local time zone, Gregorian rules only.
- 🟡 **Time policy.** Timers, `new Date()`, `Calendar.getInstance()` and `System.currentTimeMillis()` use the *simulation clock*: the wall-clock time at program start plus 100 ms per scheduler step. While the simulator is paused (or single-stepped) the clock only moves with steps, so repeating tasks neither pile up nor catch up after a pause; Stop discards all timers. When every thread is waiting and the next timer is more than 10 simulated seconds away, the clock jumps straight to it, so samples scheduled for "noon tomorrow" (Band 3 `Mittags1`/`Mittags2`) fire without waiting in real time. Deviation: a non-daemon timer's worker ends once its queue is empty (Java keeps it alive until `cancel()`), so programs whose timers are done can finish.
- 🟢 `Semaphore` (`acquire`/`acquireUninterruptibly`/`release`/`availablePermits`), `ReentrantLock` (`lock`/`unlock`/`tryLock`, ownership queries), and `Condition` (`await`/`signal`/`signalAll`) use cooperative scheduler queues; `Condition.await` fully releases and restores re-entrant lock depth. `AtomicBoolean` supports `get`, `set`, `compareAndSet`, and `getAndSet`; failed compare-and-set attempts yield to other hamster threads so active waiting does not starve a releaser. Invalid permit counts and lock ownership violations throw catchable Java exceptions.
- 🟢 `CountDownLatch` (`await`/`countDown`/`getCount`), `CyclicBarrier` (`await` returning the arrival index, optional barrier action run by the last arriver, `reset`/`getParties`/`getNumberWaiting`/`isBroken`, catchable `BrokenBarrierException`), `Exchanger.exchange`, and the blocking queues `ArrayBlockingQueue(capacity[, fair])`, `LinkedBlockingQueue([capacity])`, and `SynchronousQueue` (`put`/`take` block; `offer`/`add`/`poll`/`remove()`/`peek`/`element`/`size`/`isEmpty`/`remainingCapacity`/`clear`) use cooperative scheduler wait queues (issue #61). Interrupting a waiter throws `InterruptedException`; invalid counts/capacities throw `IllegalArgumentException`; `null` elements throw `NullPointerException`; `add` on a full queue throws `IllegalStateException`.
- 🟡 **Latch/barrier/queue deviations.** Timed overloads (`await(timeout, unit)`, `offer`/`poll(timeout, unit)`, timed `exchange`), `remove(Object)`, `contains`, iteration over blocking queues, and collection-copying queue constructors are not supported. `SynchronousQueue.offer`/`poll` succeed only if a partner is already parked. Threads arriving at a `CyclicBarrier` while its action runs join the next generation, and a waiter that is stopped or terminates breaks the barrier. When every thread is parked forever (e.g. consumers looping on `take` after producers finish), the simulator reports a deadlock instead of hanging like Java. Other `java.util.concurrent` classes remain unsupported.
- 🟢 `new Thread(target[, name])` runs the target's `run()` on its own cooperative thread, and a `FutureTask` target runs its task (issue #63). `FutureTask(callable)` and `FutureTask(runnable, result)` support `run`, blocking `get`, `isDone`, `isCancelled` and `cancel(mayInterruptIfRunning)`. A Java exception thrown by the task is kept and rethrown by `get` as a catchable `ExecutionException` whose `getCause()` is the original; `get` on a cancelled task throws `CancellationException`.
- 🟢 `ExecutorService` from `Executors.newFixedThreadPool(n)`, `newSingleThreadExecutor()` or `newCachedThreadPool()` supports `execute`, `submit` (a `Callable`, or a `Runnable` with an optional result, returning a `FutureTask`), `shutdown`, `shutdownNow` (interrupts running tasks and returns the queued ones), `isShutdown` and `isTerminated` (issue #63). Tasks run on cooperative pool threads named `pool-N-thread-M`, at most `n` at once; extra tasks queue. After `shutdown`, queued tasks still run and new ones throw `RejectedExecutionException`. A task that throws ends its pool thread, which is reported, and a new thread takes over the queue.
- 🟡 **Executor deviations (issue #63).** Timed `get(timeout, unit)`, `awaitTermination`, `invokeAll`/`invokeAny`, scheduled executors and `CompletableFuture` are not supported. An idle pool thread does not keep the program alive: in Java a program that never calls `shutdown()` keeps running, here it finishes once every other thread has. `cancel(true)` interrupts a running task, which stops it only if it checks the interrupt or blocks, as in Java; a task whose thread is stopped leaves its `get()` callers waiting.
- 🟢 Program-type markers select imperative, object-oriented, or reusable-class parsing semantics; unmarked files default to imperative as in the reference implementation.
- ⚪ Hardcoded loop-iteration (~100k) and recursion-depth (~256) guards not in the original spec — reasonable safety net, but undocumented for users. The loop guard is now a *per-thread progress budget*: it resets on every hamster instruction and every blocking operation, so `while (true) { … vor(); }` — the normal shape of a concurrent hamster — runs until the user stops it, while a loop that makes no observable progress is still caught.

### 4. Simulation Rendering (`hamsterPanel.ts` webview)
- 🟢 Simulation zoom controls use the original 32px default, ±4px steps, 4px minimum, and no maximum.
- 🟢 Run controls follow the reference (issue #80). The speed slider is the reference's delay: 0 to 1000 ms (default 500) after each hamster command, with right as fast; other statements run without delay, as in the debugger. While every hamster sleeps, each idle step lasts its simulated 100 ms, so `sleep` takes about as long as in the reference. Pause keeps the program, and Run or Step continues it; Step during a run pauses first. Stop ends the program. Run saves the territory and clears the log; Reset restores the saved territory and removes the program's hamsters, keeps the log, and is enabled only after a run has ended (not while running or paused). Running or stepping an unchanged program no longer restarts it.
- 🟢 The territory can be edited while a program runs, as in the reference (issue #80). The Corn tool skips walls instead of removing them; Turn is a button that turns the standard hamster left, like the reference's turn action; and a Mouth field sets the grains in its mouth.
- 🟢 Focusing a program's editor again reloads its territory only when the program or its `.ter` file changed, so edits made in the simulator and a running program survive switching editors (issue #80).
- ⚪ Editing tools paint cell by cell while dragging, with one Corn count field for the Corn tool (issue #80). The reference drags a rectangle with a preview and asks for the grain count on each Corn action; painting is the simpler gesture here, and webviews cannot show the reference's input dialog. The simulator has no territory Open/Save: it shows the `.ter` file paired with the program, and territories are opened and saved in the terrain editor.
- 🟢 Direction sprites are recolored and cached per hamster color, preserving their black details while supporting all ten German/English `Hamster` color constants.
- 🟢 Hamster colours follow the reference (issue #81): the palette is `Utils.COLORS`; a hamster without a colour is drawn in colour id + 1 (the standard hamster in blue); ids past the palette use its last colour, as `SimulationPanel.drawHamster` clamps them; and sprites are tinted like the reference's `ColorFilter`.
- ⚪ Walls and grain are drawn instead of using the reference's `Wall32.png` and `1Corn32.png`–`12Corn32.png` sprites (issue #81). This is deliberate: the drawing shows a pile's exact grain count where the reference stops at 12 grains, it stays sharp at every zoom level, and the terrain editor shares it. A hamster carrying grain also shows a small count bubble, which the reference does not have.
- 🟢 `.ter` loading preserves multiple direction markers as a VS Code extension. Legacy files keep the reference loader's last-marker default, while an optional trailing `@default x y` line preserves default-hamster identity across editor round trips and is ignored by the reference loader.
- 🟢 Terrain/corn/wall model (width/height/walls/corn grids, default hamster id -1) matches `domain-model.md` semantics.

### 5. Terrain Editor (`terrainEditor.ts`)
- 🟢 The default hamster's mouth/corn inventory can be edited and is preserved in the terrain file.
- 🟢 `setWall()` prevents placing a wall under any hamster and clears the cell's corn count when a wall is placed, matching the original terrain-editing invariants.
- 🟡 Width/height inputs don't refresh to reflect a loaded `.ter` file's actual dimensions (canvas resizes correctly; text inputs stay stale).
- 🟢 Malformed `.ter` files (invalid size, short row, unknown tile character, missing or non-numeric count) are rejected like the reference's "Territory error.", with the line number (issue #79). The simulator keeps its current territory and shows the error in its status line and as a VS Code error message; the terrain editor shows the error instead of the canvas and blocks editing until the file is fixed or replaced with New.
- 🟢 On-disk `.ter` format (dimensions, wall/corn grid, corn-count lines, mouth count) matches the reference: all 704 sample `.ter` files load and serialize back byte for byte. Every line is terminated, and saving keeps the file's CRLF or LF (new files use LF; the reference writes the platform's line ending). A hamster standing on a wall is written as the hamster, as in the reference.
- 🟢 Start-up territory is 14×10 as in the reference; the New size defaults to 10×10 like the reference's New dialog.

### 6. Console / Terminal I/O
- 🟢 `schreib`/output routed to a webview log panel — a reasonable, simpler substitute for the original's threaded `Console`.
- 🟢 The log matches the reference's `LogPanel` (issue #81). Every hamster instruction is logged: as `vor();` when it succeeds, as `vornFrei() : true` with its result, or as `vor() : WallInFrontException (0, 2)` when it fails. A line is shown in the colour of the hamster that ran it: its drawing colour, darkened except for blue. On dark themes, these colours are mixed with white so they stay readable; the reference's log is always white. `init(r, s, b, k);`, `Territorium` queries (`Mauer(0, 2) : true`, `getAnzahlReihen() : 2`), and `liesZahl("…") : 4` are logged too. The oldest lines are dropped once the log passes 20,000 characters.
- ⚪ `schreib` does not open the reference's modal `schreib()` dialog; its text appears in the log as `schreib("text");` (issue #81). In the reference, the dialog blocks the program until the user confirms it, which would interrupt every loop that writes output, so the port does not copy it. Uncaught exceptions likewise appear as red log lines with Java-style `at` lines, instead of the reference's exception dialog.
- 🟢 `liesZahl`/`liesZeichenkette` and their English aliases use a cooperative pause with an inline webview prompt, then resume the pending Run, Step, or debugger operation.

### 7. Compiler Pipeline Equivalent
- 🟢 `hamster.compile` is presented as **Compile Program** to match the reference's student-facing terminology. It reports syntax and supported semantic diagnostics for the active program (including `main` for runnable programs), then checks class-module syntax and runner setup. No bytecode is generated, and class modules are not analyzed semantically in isolation, as they can use declarations from the active program.
- 🟢 Program-type markers select validation behavior consistently across diagnostics, compile, run, and debug paths; class files do not require `main()` and cannot be run directly.
- 🟢 Live diagnostics (`diagnostics.ts`) recover after independent lexer/parser errors and underline each offending token using its exact source length; the compile command lists the active program's diagnostics in the simulator log.
- 🟢 The extension host statically imports and bundles the lexer/parser module; raw source loading is limited to the nonce-protected simulator webview script.

### 8. Debugger (`hamsterDebugSession.ts` + debug bridge in `hamsterPanel.ts`)
- 🟢 **Real, persistent, user-settable breakpoints** — a genuine improvement over the original app, which had none (`debugger-ui.md`).
- 🟢 Stack trace / scopes / variables implemented via interpreter-maintained frames — functions even without a JDI equivalent.
- 🟢 `next`, `stepIn`, and `stepOut` are call-depth-aware: step-over finishes calls on the current line, step-in enters them, and step-out runs until the frame returns (continuing when already at a thread's root frame).
- 🟢 Breakpoints are validated against parsed executable statement locations, moved to the next valid line, and honored during both continue and single-step operations.
- 🟢 `evaluate` (DAP hover/watch/debug console) parses and evaluates expressions in the selected stack frame.
- 🟢 Arrays and objects expand in the variables view (element indices / fields); references are reset whenever the program resumes.
- 🟢 Each live hamster is its own DAP thread with its own call stack, scopes, and variables; `thread` started/exited events track hamsters as they start and finish, and a blocked hamster reports what it is waiting for. Frame ids and variable references are namespaced by thread id.
- ⚪ Deviation: a breakpoint stops *every* thread (`allThreadsStopped`), and `supportsSingleThreadExecutionRequests` is deliberately not advertised. Because execution is cooperative only one hamster is ever mid-action, so stopping everything yields a consistent snapshot. Stepping still advances the thread the user selected.

### 9. Explicitly Out of Scope (confirmed clean)
No confusing partial/stub remnants found for: Scheme/JavaScript/Python/Ruby/Prolog consoles, Scratch/FSM/Flowchart visual editors, LEGO integration, 3D/OpenGL view, or Java-style multi-locale i18n bundles. Per `alternate-frontends.md`/`platform-concerns.md`, these are reasonable scope cuts for this port.

**Decision (2026-11-29): messages are English-only.** Diagnostics, simulator status and log texts, and exception texts are written in English only. The reference's German message texts (e.g. `MauerDaException (R, S)` as a `toString`) and its DE/EN locale switch (`hamster.properties`, spec §11) are out of scope, and there is no setting for them. This concerns messages only: the German Hamster *language* stays fully supported, including German command names (`vor`, `linksUm`), constants (`Hamster.NORD`, `Hamster.ROT`) and the German exception class names (`MauerDaException`, `KachelLeerException`), which programs can still throw and catch.

## Prioritization for Fixes
1. **P0 — correctness bugs likely to confuse users immediately:** postfix `++`/`--` restricted to identifiers, wall-under-hamster placement.
2. **P1 — core language gaps blocking Band 2 curriculum content:** real classes/inheritance/interfaces/constructors, `try/catch/throw` + exception hierarchy, `switch/case/break`, English API aliases, `+=`/`-=`, prefix `++`/`--`.
3. **P2 — fidelity/UX gaps:** per-hamster color sprites, multi-hamster `.ter` loading, program-type marker handling, step-in/out distinction, terrain editor mouth-count UI.
4. **P3 — polish/maintainability:** `new Function()` replacement, multi-error diagnostics, expression evaluation in debugger.

## Issue Filing
All 18 items are filed as GitHub issues in [`dirkbretthauer/hamster-vscode`](https://github.com/dirkbretthauer/hamster-vscode/issues),
labeled `spec-conformance` plus a priority label (`P0`–`P3`).

| Issue | Title | Priority |
| --- | --- | --- |
| [#1](https://github.com/dirkbretthauer/hamster-vscode/issues/1) | String concatenation with `+` produces `NaN` instead of concatenating | P0 |
| [#2](https://github.com/dirkbretthauer/hamster-vscode/issues/2) | Postfix `++`/`--` fails on non-identifier targets (`arr[i]++`, `this.x++`) | P0 |
| [#3](https://github.com/dirkbretthauer/hamster-vscode/issues/3) | Terrain editor allows placing a wall under an existing hamster | P0 |
| [#4](https://github.com/dirkbretthauer/hamster-vscode/issues/4) | No real class/inheritance/interface/constructor support (Band 2 OO) | P1 |
| [#5](https://github.com/dirkbretthauer/hamster-vscode/issues/5) | No `try`/`catch`/`throw` or Hamster exception hierarchy | P1 |
| [#6](https://github.com/dirkbretthauer/hamster-vscode/issues/6) | Missing `switch`/`case`/`default`/`break` | P1 |
| [#7](https://github.com/dirkbretthauer/hamster-vscode/issues/7) | English Hamster API aliases mostly unimplemented | P1 |
| [#8](https://github.com/dirkbretthauer/hamster-vscode/issues/8) | Missing compound assignment (`+=`, `-=`) and prefix `++`/`--` | P1 |
| [#9](https://github.com/dirkbretthauer/hamster-vscode/issues/9) | No zoom controls in simulation view | P2 |
| [#10](https://github.com/dirkbretthauer/hamster-vscode/issues/10) | Hamsters don't render in distinct colors (per-hamster sprite recoloring missing) | P2 |
| [#11](https://github.com/dirkbretthauer/hamster-vscode/issues/11) | `.ter` loading only supports a single (default) hamster, ignores multiple direction markers | P2 |
| [#12](https://github.com/dirkbretthauer/hamster-vscode/issues/12) | Program-type markers (`/*imperative program*/` etc.) are ignored | P2 |
| [#13](https://github.com/dirkbretthauer/hamster-vscode/issues/13) | Debugger `stepIn`/`stepOut`/`next` are not behaviorally distinct | P2 |
| [#14](https://github.com/dirkbretthauer/hamster-vscode/issues/14) | Terrain editor has no UI to set default hamster's mouth/corn count | P2 |
| [#18](https://github.com/dirkbretthauer/hamster-vscode/issues/18) | Replace `new Function()` eval of bundled parser in `diagnostics.ts` | P3 |
| [#19](https://github.com/dirkbretthauer/hamster-vscode/issues/19) | Placing a wall does not clear corn underneath it | P1 |
| [#15](https://github.com/dirkbretthauer/hamster-vscode/issues/15) | Diagnostics only report the first parse error, with an inaccurate fixed-width range | P3 |
| [#16](https://github.com/dirkbretthauer/hamster-vscode/issues/16) | Debugger breakpoints always reported as verified without executable-line validation | P3 |
| [#17](https://github.com/dirkbretthauer/hamster-vscode/issues/17) | Debugger `evaluate` only supports bare identifiers, not expressions | P3 |
| [#59](https://github.com/dirkbretthauer/hamster-vscode/issues/59) | Debugger variables view cannot expand objects or arrays | P3 |

### Semantic diagnostics (issue #82)
- 🟢 `lang/hamster-semantics.js` adds a conservative editor-diagnostics pass (runs only when the program parses cleanly): unknown unqualified functions/variables, wrong argument counts for user functions, trivial literal type mismatches (`int x = true;`), duplicate classes. Validated against the reference sample corpus with zero false positives; checks for names are disabled when `import`/`package` is present.
- 🟢 Flow checks (JLS 14.22/16): "Missing return statement" for non-void methods whose body can complete normally, and "Variable 'x' might not have been initialized" for locals read before definite assignment (reported once per variable). Covers `if`, loops (incl. `while (true)`/`for (;;)` and `break`), `switch` fall-through and `default`, `try`/`catch`/`finally` (a `break` through `finally` keeps its assignments), and `throw`. Where javac's answer depends on what this pass cannot see, it stays silent: `final` is not kept in the AST, so a condition built from fields or literal-initialised, never-reassigned locals counts as a possible constant (e.g. `while (ewig)` may be endless). `continue` ends the body path; its state flows into the `for` update and the `do`-`while` condition. Still zero false positives on the reference corpus.
- ⚪ Default keybindings are out of scope for #82; users can configure their own VS Code shortcuts.
- ⚪ Diagnostic messages are English-only, with no locale switch (see section 9).
