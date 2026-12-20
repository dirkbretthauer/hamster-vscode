---
name: hamster-language
description: "Guides lexer, parser, runner, and syntax-highlighting changes for the Hamster (.ham) language. Use when adding keywords, operators, statements, expressions, or other language features to the hamster-vscode extension."
---

# Hamster Language – Lexer / Parser / Runner Change Guide

## Architecture Overview

The language pipeline lives in `lang/` as strict TypeScript ES modules with no build step of their own (see AGENTS.md for the TypeScript rules: erasable syntax only, imports with their `.ts` extension):

```
lang/hamster-lexer.ts   → tokenizes .ham source into a flat token array
lang/hamster-parser.ts  → recursive-descent parser producing an AST
lang/hamster-ast.ts     → the AST types: ASTNodeType, one interface per node, Statement/Expression/AstNode unions
lang/hamster-runner.ts  → generator-based interpreter: program/thread state, step API, statements, expressions
lang/hamster-state.ts → types only: ProgramState, ThreadState, RunnerYield, RunnerGenerator<T>, Interpreter
lang/hamster-calls.ts → method calls and dispatchLibraryMethodGen (factory: createCalls)
lang/hamster-construction.ts → new, constructors, static initialization (factory: createConstruction)
lang/hamster-assignment.ts → assignment targets for =, compound assignment, ++/-- (factory: createAssignment)
lang/hamster-java-value.ts → the JavaValue union and one type guard per value kind
lang/hamster-values.ts → Java value semantics: int arithmetic, casts, equality, defaults, arrays
lang/hamster-scopes.ts → variable, field and callee-name lookup
lang/hamster-signals.ts → RunnerPause, return/break/continue signals, uncaught-error stack
lang/hamster-exceptions.ts → Java exception model the runner imports (values, hierarchy, catch matching)
lang/hamster-concurrency.ts → thread, monitor, java.util.concurrent and Timer operations the runner intercepts
lang/hamster-classes.ts → class model lookups (methods, overloads, fields, subtypes, enums); no user code runs here
lang/hamster-collections.ts → equals/hashCode-based collection lookups and for-each elements
lang/hamster-evaluation.ts → debugger evaluation: read-only check, state copy, step budget
lang/hamster-scheduler.ts → cooperative scheduler: threads, life cycle, clock, deadlocks, step()
lang/hamster-locks.ts → monitors, ReentrantLock, Condition, Semaphore (scheduler module)
lang/hamster-coordinators.ts → latches, barriers, exchangers, queues, FutureTasks, pools (scheduler module)
lang/hamster-timers.ts → java.util.Timer workers on the simulation clock (scheduler module)
lang/hamster-parking.ts → thread states, the park() loop, blocking-operation errors
```

To make a runtime failure catchable, throw `javaException('SomeException', message)` from
`hamster-exceptions.ts`, and add the type to `BUILTIN_EXCEPTION_SUPERTYPES` with its Java
superclass if it is new. A plain `Error` cannot be caught by a `.ham` program.

A new kind of runtime value gets an interface with its own `__kind`, a place in the `JavaReference`
union in `hamster-java-value.ts`, and a guard there. Code that reads a value narrows it with a guard
(`isClassReference(receiver)`, `isUserInstance(value)`, …) rather than comparing `__kind` or casting.
A user subclass of a library class or `Hamster` keeps that class's kind and adds the user members,
so check `isUserInstance` or `declaredClassName` for the user class, not the kind.

Additional touchpoints when changing language features:

| File | Role |
|------|------|
| `syntaxes/hamster.tmLanguage.json` | TextMate grammar for VS Code syntax highlighting |
| `src/diagnostics.ts` | Runs the parser on-save for red-squiggle errors |
| `src/hamsterPanel.ts` | Panel lifecycle/host integration; the webview runtime that actually bridges runner ↔ simulator UI lives in `src/webview/simulator/*.ts` |

## Reference Specification

The authoritative language spec is at:
`D:\Projects\hamstersimulator-v29-06-eclipse\hamstersimulator-v29-06-eclipse\hamstersimulator-2.9.6\spec\hamster-language.md`

Always read this file before implementing a feature to check exact grammar rules, semantic details, and the gap table (what the webapp already supports vs what is missing).

## Step-by-Step: Adding a Language Feature

### 1. Lexer (`lang/hamster-lexer.ts`)

**When to change:** Adding new keywords, operators, or token types.

- **Keywords** – Add the word to the `KEYWORDS` Set (line ~8). The scanner already returns `TokenType.KEYWORD` for any word in this set.
- **Multi-char operators** (e.g., `+=`, `-=`, `instanceof`) – Add to `MULTI_CHAR_OPERATORS` Map. The scanner checks two-char combinations before single-char.
- **Single-char operators / symbols** – Add to `SINGLE_CHAR_OPERATORS` or `SINGLE_CHAR_TOKENS` respectively.
- **New token types** – Extend `TokenType` only if the new token doesn't fit `KEYWORD`, `OPERATOR`, or `SYMBOL`. This is rare.
- **Identifier rules** – Currently `[A-Za-z_][A-Za-z0-9_]*`. If you need `$` in identifiers, update `isIdentifierStart` and `isIdentifierPart`.

**Multi-char operator ordering matters.** The lexer tries the two-character match (`maybeTwoChar`) before falling back to single-character. If you add a three-character operator, you must extend `scanToken()` to try three chars first.

### 2. Parser (`lang/hamster-parser.ts`)

**When to change:** Adding new statements, expressions, or declaration forms.

#### Adding a new statement (e.g., `switch`, `try/catch`, `break`, `throw`)

1. In `lang/hamster-ast.ts`, add an `ASTNodeType` constant (e.g., `SwitchStatement: 'SwitchStatement'`), and an interface for the node (`interface SwitchStatement extends NodeBase<NodeTypes['SwitchStatement']>`) added to the `Statement` or `Expression` union.
2. In `parseStatement()`, add a `checkKeyword('...')` branch **before** the fallthrough to `parseExpressionStatement()`.
3. Write a `parseSwitchStatement()` (or similar) method following the pattern of `parseIfStatement()` / `parseWhileStatement()`.
4. The parser returns plain objects `{ type, ...fields, loc }`. Keep `loc: locationFrom(token)` for diagnostics.

#### Adding a new expression form (e.g., `instanceof`, `super`, type cast)

Expression parsing follows a standard **precedence-climbing** layout:

```
parseExpression → parseConditional → parseLogicalOr → parseLogicalAnd
→ parseEquality → parseRelational → parseAdditive → parseMultiplicative
→ parseUnary → parsePostfix → parsePrimary
```

- **Binary operators at existing precedence** – Add another `matchOperator(...)` call in the right `parse*()` method.
- **New precedence level** – Insert a new method in the chain and rewire the callers.
- **Prefix operators** (e.g., prefix `++`/`--`) – Add to `parseUnary()`.
- **Primary expressions** (e.g., `super`) – Add to `parsePrimary()` with `matchKeyword(...)`.
- **Postfix member/call chains** – Extend the `while(true)` loop in `parsePostfix()`.

#### Adding `instanceof` (example)

Since `instanceof` sits at the relational level (`a instanceof Foo` has the same precedence as `<`/`>`):

1. Add `'instanceof'` to `KEYWORDS` in the lexer.
2. In `parseRelational()`, add: `if (this.matchKeyword('instanceof')) { ... }` alongside the existing `<`/`>`/`<=`/`>=` checks.
3. Consume the type name and build a `BinaryExpression` node with `operator: 'instanceof'`.

#### Global variable declarations

Both parser modes support top-level (global) variable declarations like `int richtung = 0;` before or between function declarations. These are collected in `ast.globals[]` as `VariableDeclaration` nodes. The runner initializes them into the root scope before `main()` runs.

- **Normal mode**: `parseProgram()` parses globals before `main()` using `isTypeKeywordAhead()` + `isFunctionAhead()` to distinguish variables from functions.
- **Compatibility mode**: `parseCompatibilityProgram()` uses `tryParseGlobalVariable()` (checkpoint/rollback pattern) to speculatively parse globals at any position between functions.

When adding new type keywords or declaration forms, ensure `tryParseGlobalVariable()` and `isFunctionAhead()` still correctly distinguish variables from functions.

#### Compatibility mode

The parser has two entry points:
- **Normal mode** (`parseProgram`): expects global variables + `void main() { ... }` + helper functions. This is the imperative (Band 1) path.
- **Compatibility mode** (`parseCompatibilityProgram`): skips `package`/`import`, strips class/interface headers, and extracts method bodies and global variables. Used for OO programs that are "flattened" into top-level functions.

If your feature is relevant in OO programs, make sure `parseCompatibilityClassLikeDeclaration()` and `tryParseFunction()` can handle it.

#### Assignment operators (`+=`, `-=`)

The parser currently only supports `=`. To add compound assignment:
1. Add `+=` and `-=` to `MULTI_CHAR_OPERATORS` in the lexer.
2. In `parseAssignmentStatement()` and `parseForAssignment()`, extend the operator check to accept `+=` and `-=` in addition to `=`.
3. Store the operator in the `Assignment` AST node so the runner can apply the correct semantics.
4. Update `isAssignmentAhead()` to also look for `+=` and `-=` tokens.

### 3. Runner (`lang/hamster-runner.ts`)

**When to change:** Any new AST node type needs an execution handler.

- **Statements** – Add a `case ASTNodeType.XxxStatement:` in `executeStatementGen()`. Follow the generator pattern: use `yield*` to delegate to sub-expressions and `yield` to emit hamster instructions.
- **Expressions** – Add a `case ASTNodeType.XxxExpression:` in `evalExpressionGen()`.
- **Calls, construction and assignment** live in `hamster-calls.ts`, `hamster-construction.ts` and
  `hamster-assignment.ts`. They need the interpreter but must not import the runner, so each
  exports a factory that the runner calls once at load time with `evalExpressionGen` and
  `executeStatementGen` (and `initializeClassGen`); a new generator that evaluates code goes into
  one of them the same way. Leaf helpers go in `hamster-values.ts` or `hamster-scopes.ts`.
- **Library methods** – `receiver.m()` and `super.m()` look for a user method first, then both call `dispatchLibraryMethodGen()`, which tries threads, java.util.concurrent, timers, collections, enums, exceptions and `getClass()` before the runtime adapter. Bare calls such as `availablePermits()` in an instance method of a class that extends an undeclared type (`Semaphore`, `ArrayList`, `Thread`, `Hamster`, an exception) reach it too, unless the name is a known built-in like `schreib` or a top-level function of the program. Add library handling there, not in one caller, so the paths cannot drift apart again. Runtime adapter calls go through `callRuntimeWithInputGen()`, which handles terminal input pauses.
- **Global variables** – `createRunnerState()` iterates `ast.globals[]` and pre-populates the root scope. Currently only literal initializers are evaluated eagerly; complex initializers would need generator-based evaluation.
- **`for` loops already work** – `parseForStatement()` always desugars into `BlockStatement`/`WhileStatement` nodes (the update goes in `WhileStatement.update`), so the runner has no `ForStatement` case and `ASTNodeType.ForStatement` names no node type.
- **Compound assignment** – Modify the `case ASTNodeType.Assignment:` handler to read the current value, apply the operator, then assign.
- **String concatenation** – The `+` operator in `evalBinaryExpressionGen` performs numeric addition unless either operand is a string, in which case it concatenates their string representations.

**Generator protocol:**
- `yield { kind: 'instruction', name, loc }` – pauses for one "step" in the UI (each hamster command is one visible step).
- `yield { kind: 'needsInput', message }` – suspends until the user provides terminal input.
- `return new ReturnSignal(value)` – propagates `return` statements up the call stack.

### 4. Syntax Highlighting (`syntaxes/hamster.tmLanguage.json`)

**When to change:** Any new keyword, operator, or built-in function should be highlighted.

- **Keywords** – Add to the appropriate `match` regex in `repository.keywords.patterns[]`. Use `keyword.control.hamster` for control flow, `keyword.other.hamster` for OO keywords, `storage.modifier.hamster` for modifiers.
- **Built-in functions** – Add to `repository.hamster-builtins.patterns[0].match`. A new hamster command also needs an entry in `lang/hamster-api.ts` (which the runner and diagnostics read) and a case in `callHamsterCommand` in `src/webview/simulator/runtime.ts`.
- **Operators** – Add to the relevant regex in `repository.operators.patterns[]`.
- **New constants** – Add to `repository.constants.patterns[]`.

### 5. Diagnostics (`src/diagnostics.ts`)

Usually no changes needed. The diagnostics system uses the parser's static ES-module import and surfaces any `HamsterParserError` or `HamsterLexerError` as VS Code diagnostics. As long as your parser changes throw proper errors with token location info, diagnostics will work automatically.

## Current Feature Gaps (from spec)

These features exist in the spec but are **not yet implemented**. Use this as a backlog reference:

### Lexer gaps
- `$` not allowed in identifiers
- Hexadecimal/octal/binary and floating-point literals (floating-point needs static numeric types
  first: the runner decides `int` arithmetic from the operand values, see `javaArithmetic`); `long`
  literals (`0L`) are accepted but are plain JavaScript numbers (no 64-bit semantics)
- `char` literals are supported: a char is an interned `{ __kind: 'char', code }` value from
  `lang/hamster-char.ts` (interned, so `===` holds), numeric
  in arithmetic/comparison but printed as a character. `char` is not a keyword, so `(char) -1` does
  not parse as a cast.

### Parser gaps (known gaps)
All 920 Java-like reference samples parse (`node scripts/conformance.cjs --min-pass-rate=1`). Recognised
but unsupported syntax is rejected with a `HamsterParserError` whose `unsupportedConstruct` field holds a
code from `UnsupportedConstruct`; `npm run conformance` reports such programs separately as known gaps:
- Enums with constructors, constant bodies, or members (`enum-body`); constant-only enums are supported
- Not tagged, plain syntax errors (no sample uses them): explicit generic call type arguments
  (`obj.<T>m()`), `&` type-parameter bounds, multi-catch unions (`catch (A | B e)`), try-with-resources

### Runner gaps
- Lambdas and labelled `break`/`continue` are not parsed (out of scope per #83; no reference sample
  uses them). Plain `continue` is a `ContinueStatement` (parser error outside a loop); `for` loops keep
  their update in `WhileStatement.update` so it runs after a `continue`.
- A declared `char`/numeric type converts initializers, parameters, and return values
  (`convertForDeclaredType`), but a later plain assignment `x = 'a'` to an `int` keeps the char.
- Numbers are untyped: `javaArithmetic` treats two int-range integer operands as Java `int` (32-bit
  wrap, truncating division, `ArithmeticException` on `/ 0` and `% 0`) and anything else as `double`.
  The `java.lang` subset (`String`, `Math`, `Integer`, `StringBuilder`, `System.out`/`err`,
  `Scanner(System.in)`) lives in `lang/hamster-java-lang.ts`; `lang/hamster-java-library.ts` lists the
  other library modules.
- Java library support includes `java.util.Random`'s no-argument/seeded constructors and
  `nextInt(bound)`, and the sample-used subset of `ArrayList`/`Vector`, `Stack`, `LinkedList`, `HashSet`,
  and `HashMap` (see `spec/vscode-port-status.md`). Equality-sensitive collection operations run in
  `lang/hamster-collections.ts` (`tryCollectionMethodGen`), called by the runner with its
  `invokeInstanceMethodGen` in the context, so they can call user `equals`/`hashCode`; runtime failures
  carry `hamsterExceptionType` so they are catchable. `Stack` supports `push`/`pop`/`peek`,
  `empty`/`isEmpty`, `size`, equals-based top-relative `search`, inherited list operations,
  bottom-to-top iteration, and user subclasses; empty `pop`/`peek` throw catchable
  `EmptyStackException` (a `RuntimeException`). `Timer`/`TimerTask` and `Calendar`/`Date` run on
  the simulation clock (see Concurrency below). `Semaphore`, `ReentrantLock`, `Condition`, and
  `AtomicBoolean` implement the course-used synchronization APIs, as do `CountDownLatch`,
  `CyclicBarrier`, `Exchanger`, `ArrayBlockingQueue`/`LinkedBlockingQueue`/`SynchronousQueue`
  (untimed operations only), and `ExecutorService`/`Executors`/`FutureTask`/`Callable` (no timed
  `get` or `awaitTermination`); other classes
  (`java.util.concurrent.*`, …) still fail with a message naming the class. Note
  `Thread`'s *own* members are supported (see below); it is the library classes around it that are not.
- for-each iterates arrays, lists, queues, and sets; maps fail with a message naming the type
- Array and string indexing checks bounds through `checkIndexBounds` in `hamster-values.ts`. Array reads
  and assignment references share that check, including compound assignments and prefix/postfix
  updates. Bounds failures are catchable Java exceptions with source locations.
- Non-constant global initializers (e.g. `int[] a = new int[3];` at top level) keep the type's default value

### Concurrency (supported since `specs/003-cooperative-threads`)
A started hamster is its own cooperatively-scheduled thread, matching the reference where
`IHamster extends Thread` and every hamster command is a scheduling point.
- `lang/hamster-scheduler.ts` owns threads, their life cycle, and the simulation clock. Imports flow
  one way: the scheduler imports the runner; the runner reaches it at runtime via
  `state.program.scheduler`. The `Scheduler` interface keeps stepping, the clock and thread queries
  at its top level and groups the rest by facility: `scheduler.threads` (`ThreadOperations`), and
  the `operations` of `createLocks`/`createCoordinators`/`createTimers` as `scheduler.locks`,
  `scheduler.coordinators` and `scheduler.timers` (`hamster-locks.ts`, `hamster-coordinators.ts`,
  `hamster-timers.ts`). A new operation goes into its facility's interface. Those modules get a
  `SchedulerContext` from the scheduler instead of importing it or the runner, start their worker
  threads through `context.startWorkerThread`, and keep their own records and `reset()`. Every blocked thread waits in `park()` from
  `hamster-parking.ts`; add new blocking operations through it (or `parkWaiter` for coordinator
  records) rather than another yield loop. Only idle pool workers (`takePoolTask`) keep their own
  loop, because they ignore interrupts and re-park.
- Runner state is split: `createProgramState` builds the shared `ProgramState`, and
  `createThreadState` builds a `ThreadState` that holds it as `program` next to the thread's own
  registers (`scopes`, `frames`, `generator`, `finished`, `lastInstruction`, …). Read shared
  fields through it (`state.program.classes`). **`scopes[0]` must be the same Map as
  `program.globalScope`** or globals fork silently. `createRunnerState` stays as the backward-compatible wrapper.
- Thread and monitor operations are intercepted before the runtime adapter by
  `lang/hamster-concurrency.ts` (`tryThreadOperationGen` / `tryThreadStaticGen`), which the runner
  calls, because they must block, which means yielding — the adapter is synchronous and cannot.
  That module must not import the runner: it calls user `run()`/`call()` methods through
  `state.program.invokeObjectMethodGen`, which the runner puts on the program state.
- `Semaphore.acquire/acquireUninterruptibly/release`, `ReentrantLock.lock/unlock/tryLock`, and
  `Condition.await/signal/signalAll` are also intercepted there and cooperatively block in
  the scheduler. A
  condition wait releases the full re-entrant lock depth and reacquires it before returning.
  `AtomicBoolean` (`get`, `set`, `compareAndSet`, `getAndSet`) is synchronous and atomic with
  respect to the cooperative scheduler; a failed `compareAndSet` yields so active-wait loops do
  not starve the thread that can release the flag.
- The loop guard is a per-thread progress budget that resets on hamster instructions and blocking
  operations, so `while (true) { … vor(); }` is legal.
- Scheduling is deliberately varied (so unprotected programs can go wrong); tests must assert
  interleaving-independent invariants and inject `random` rather than pin an exact order.
- Deviations are tabulated in `spec/vscode-port-status.md` (2026-10-06 update).
- `java.util.Timer` gets one worker thread per timer (`timerWorkerBody` in `hamster-timers.ts`);
  `Timer`/`TimerTask` calls are intercepted by `tryTimerOperation` in `hamster-concurrency.ts`. Timer deadlines,
  `new Date()`, `Calendar.getInstance()`, and `System.currentTimeMillis()` all read the scheduler's
  simulation clock (start wall-clock + 100 ms per step), installed in the runtime via
  `runtime.setClock` on every `createRunnerState`. Tests inject `now` for determinism.
- Semaphore permits, reentrant lock ownership, condition wait queues, and atomic booleans are
  implemented in the same scheduler/runtime boundary. Invalid lock ownership throws a catchable
  `IllegalMonitorStateException`; invalid permit counts throw `IllegalArgumentException`.
- Latches, barriers, exchangers, and blocking queues are scheduler *coordinator* records keyed by
  the runtime object (`coordinators` map in `hamster-coordinators.ts`, `parkWaiter`/`wakeWaiter`). `tryConcurrentOperationGen`
  dispatches every java.util.concurrent call through the `CONCURRENT_METHODS` table (simple class
  name → method → `{ arity, *call }`), which also checks the argument count; add a method there. The barrier action runs via `invokeObjectMethodGen(action, 'run')` after
  the last arriver installs the next generation. Interrupts wake coordinator waiters, which then
  throw `InterruptedException`; terminating a barrier waiter breaks the barrier.
- `FutureTask`s and executors are coordinator records too, with `CONCURRENT_METHODS` entries. `runRunnableGen` runs any `Runnable` target, a FutureTask included,
  for `new Thread(target)` (started through `scheduler.threads.spawnNative`) and for pool threads
  (`poolWorkerBody`). Idle pool threads are daemons, so a program without `shutdown()` can finish.

### Removed
- The dead `state.stack` field is gone — it was declared but never read or written.

## Conventions

- All `lang/*.ts` files use **ES module syntax** (`export`/`import`). The extension host bundles the parser through a static import. The simulator and terrain editor webviews import the same modules directly, and webpack bundles them into each webview's own script.
- Run `npm run watch` while editing `lang/*.ts` so extension-host diagnostics and debugger validation stay in sync with the webview's runtime-loaded scripts.
- AST nodes are **plain objects** with a `type` string field and `loc: { line, column }` for source mapping. `hamster-ast.ts` types each one; checking `node.type` against `ASTNodeType` narrows a `Statement`, `Expression` or `AstNode` to that node.
- The parser uses a **checkpoint/rollback** pattern (`tryParseFunction`) for speculative parsing. Use the same pattern when adding ambiguous constructs.
- Token helpers: `matchKeyword(v)`, `matchSymbol(s)`, `matchOperator(op)`, `checkKeyword(v)`, `checkSymbol(s)`, `checkOperator(op)`, `consumeKeyword(v, msg)`, `consumeSymbol(s, msg)`, `consumeOperator(op, msg)`.
- The runner uses **JavaScript generators** (`function*`) for cooperative multitasking with the UI. Every code path in statement/expression execution must use `yield*` when delegating to sub-generators. Type a new generator as `RunnerGenerator<T>` (`hamster-state.ts`), and add a new yield kind to its `RunnerYield` union.

## Testing

`npm test` runs `scripts/language-smoke.ts` (lexer/parser/runner smoke coverage) and
`node --test` (unit suites under `test/`, covering terrain parse/serialize round trips,
terrain-file resolution, host/webview message guards, executable-line collection, and the
simulator runtime adapter's error messages).
There is no automated webview/DAP integration suite yet. For a broader parser check, run
`node scripts/conformance.cjs --min-pass-rate=1` (also `npm run conformance`; in PowerShell `npm`
may drop the `--` flags), which parses all ~950 sample programs under the reference simulator's
`Programme/` folder. Every in-scope program must parse; known gaps are listed separately by code.
It is not part of `npm test` because the corpus lives outside the repo. After making a language change:
1. Build: `npm run compile`
2. Run `npm test` for fast regression coverage of the lexer/parser/runner and the above helpers.
3. Launch the extension in VS Code (F5) and open a `.ham` file.
4. Verify syntax highlighting for new tokens.
5. Verify that the parser accepts valid programs using the new feature (check the Problems panel for errors).
6. Run a `.ham` program that exercises the new feature and verify correct behavior in the simulator webview.
