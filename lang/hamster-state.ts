/**
 * Types of the runner's state and of the interpreter generators: the program
 * state threads share, one thread's state, what the generators yield, and the
 * evaluators the runner hands to the call, construction and assignment
 * factories. Types only: the factories import these instead of the runner.
 */
import type { ParsedProgram } from './hamster-parser.ts';
import type {
    ClassLikeDeclaration, FieldDeclaration, FunctionDeclaration, Program, SourceLocation, Statement,
    BlockStatement, VariableInitializer,
} from './hamster-ast.ts';
import type { ControlSignal } from './hamster-signals.ts';
import type { BlockedYield, ThreadStatusValue } from './hamster-parking.ts';
import type { EnumConstant } from './hamster-classes.ts';
import type { Scheduler } from './hamster-scheduler.ts';
import type { LockRecord, MonitorRecord, ReentrantLockRecord } from './hamster-locks.ts';
import type { CoordinatorRecord } from './hamster-coordinators.ts';

// ── What the generators yield ───────────────────────────────────────────────

/** Before every statement but a block; the debugger stops here in 'statement' granularity. */
export interface StatementYield {
    kind: 'statement';
    name: string;
    loc: SourceLocation;
}

/** Before a hamster command runs, so the debugger highlights the line about to run. */
export interface InstructionYield {
    kind: 'instruction';
    name: string;
    loc: SourceLocation | null;
}

/** At the call site of a user function or method, before stepping into it. */
export interface CallYield {
    kind: 'call';
    name: string;
    loc: SourceLocation | null;
}

/** The runtime adapter needs terminal input; the call is retried once it arrives. */
export interface NeedsInputYield {
    kind: 'needsInput';
    message: string;
}

export type RunnerYield = StatementYield | InstructionYield | CallYield | NeedsInputYield | BlockedYield;

/** A step a thread stops on; input requests and parking never become `lastInstruction`. */
export type SteppedYield = StatementYield | InstructionYield | CallYield;

/** Every interpreter generator: yields steps, returns `T`, and is resumed without a value. */
export type RunnerGenerator<T> = Generator<RunnerYield, T, unknown>;

// ── Program state ───────────────────────────────────────────────────────────

/**
 * The simulator or test harness the runner calls for everything it does not
 * model itself: hamster commands, library objects, input and output. Values
 * crossing it are untyped Java values.
 */
export interface RuntimeAdapter {
    callBuiltin(name: string, args: unknown[], functions: Map<string, FunctionDeclaration[]>): unknown;
    callMethod?(receiver: unknown, methodName: string, args: unknown[], functions?: Map<string, FunctionDeclaration[]>): unknown;
    createObject?(className: string, args: unknown[], functions?: Map<string, FunctionDeclaration[]>): unknown;
    /** Returns true when it stored the value. */
    setMember?(receiver: unknown, property: string, value: unknown, functions: Map<string, FunctionDeclaration[]>): unknown;
    resolveIdentifier?(name: string, functions: Map<string, FunctionDeclaration[]>): unknown;
    getMember?(receiver: unknown, property: string, functions: Map<string, FunctionDeclaration[]>): unknown;
    setClock?(currentTimeMillis: (() => number) | null): void;
}

/** A static field initializer or static block, in the order the class declares them. */
export type ClassInitializer =
    | { className?: string; kind: 'field'; order: number; field: FieldDeclaration; body?: undefined }
    | { className?: string; kind: 'block'; order: number; body: BlockStatement; field?: undefined };

export interface ClassInitialization {
    status: 'uninitialized' | 'initializing' | 'initialized' | 'failed';
    error: unknown;
}

export type { Scheduler };

/** What every thread of one program shares. */
export interface ProgramState {
    ast: Program | ParsedProgram;
    /** Top-level functions and every class method, by name. */
    functions: Map<string, FunctionDeclaration[]>;
    classes: Map<string, ClassLikeDeclaration>;
    staticFields: Map<string, Map<string, unknown>>;
    staticInitializers: ClassInitializer[];
    staticInitializersByClass: Map<string, ClassInitializer[]>;
    classInitialization: Map<string, ClassInitialization>;
    runtime: RuntimeAdapter;
    /** One canonical value per class name, so `Foo.class == Foo.class` holds; also the lock of class-level `synchronized`. */
    classLiterals: Map<string, ClassLiteralValue>;
    /** Enum name → its constants in declaration order. */
    enumConstants: Map<string, EnumConstant[]>;
    /** The single globals scope; every thread's `scopes[0]` is this same Map. */
    globalScope: Map<string, unknown>;
    /** Lock object → monitor record, enumerable so the deadlock reporter can see who holds what. */
    monitors: Map<unknown, MonitorRecord>;
    scheduler: Scheduler | null;
    /** Lets library adapters call user `run()`/`call()` methods without importing the runner. */
    invokeObjectMethodGen: (receiver: unknown, methodName: string, args: unknown[], state: ThreadState) => RunnerGenerator<unknown>;
}

export interface ClassLiteralValue {
    readonly __kind: 'classLiteral';
    readonly name: string;
    toString(): string;
}

// ── Thread state ────────────────────────────────────────────────────────────

/** One Java call on a thread's stack. */
export interface StackFrame {
    name: string;
    loc: SourceLocation | null;
    /** Index in `scopes` where this call's scopes start. */
    scopeIndex: number;
    callerLoc: SourceLocation | null;
    className: string | null;
    /** The statement the frame is executing, for stack traces. */
    statementLoc?: SourceLocation;
}

/** The scheduler's record of a thread, as `hamster-scheduler.ts` creates it. */
export interface SchedulerThread {
    /** Thread records have no `kind`, which tells them apart from the wait records in `blockedOn`. */
    kind?: undefined;
    id: number;
    name: string;
    state: ThreadState;
    /** The hamster or `Thread` object the thread runs for; null for main, pool and timer threads. */
    hamster: unknown;
    status: ThreadStatusValue;
    daemon: boolean;
    priority: number;
    interrupted: boolean;
    /** What a waiting thread waits on: a lock or coordinator record, or the thread it joins. */
    blockedOn: LockRecord | CoordinatorRecord | SchedulerThread | null;
    wakeAtStep: number | null;
    monitorsHeld: MonitorRecord[];
    locksHeld: ReentrantLockRecord[];
    progressCounter: number;
    /** Set while the thread waits for terminal input. */
    pendingInput: { message: string } | null;
    exitError: unknown;
    /** Monitor or lock depth to restore when the thread is admitted again. */
    pendingReentryDepth: number;
}

/**
 * One thread: the shared program fields, read through to the program state,
 * plus this thread's own scopes, call stack and generator.
 */
export interface ThreadState extends ProgramState {
    programState: ProgramState;
    /** Innermost last; `scopes[0]` is the program's global scope. */
    scopes: Map<string, unknown>[];
    frames: StackFrame[];
    finished: boolean;
    /** The last step `executeRunnerStep` stopped on. */
    lastInstruction: SteppedYield | null;
    generator: RunnerGenerator<unknown> | null;
    /** Set by the scheduler when it registers the thread. */
    thread: SchedulerThread | null;
    /** Loop iterations since the thread last made observable progress. */
    loopProgress: number;
    /** Only set on the copy of a state that a debugger evaluation runs against. */
    evaluationStepsRemaining?: number;
}

// ── The evaluators the runner passes to its factories ───────────────────────

export interface Interpreter {
    // Properties, not methods: the factories destructure them and call them without `this`.
    evalExpressionGen: (node: VariableInitializer, state: ThreadState, callDepth: number) => RunnerGenerator<unknown>;
    executeStatementGen: (
        node: Statement | null | undefined,
        state: ThreadState,
        callDepth: number,
    ) => RunnerGenerator<ControlSignal | undefined>;
    initializeClassGen: (
        state: ThreadState,
        className: string,
        callDepth: number,
        loc: SourceLocation | null | undefined,
    ) => RunnerGenerator<void>;
}

export type InvokeInstanceMethodGen = (
    receiver: unknown,
    methodName: string,
    args: unknown[],
    state: ThreadState,
    callDepth: number,
    startClass: string | null | undefined,
    loc: SourceLocation | null | undefined,
) => RunnerGenerator<unknown>;
