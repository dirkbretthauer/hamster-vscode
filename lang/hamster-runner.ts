import {
    ASTNodeType, type BinaryExpression, type CatchClause, type ClassDeclaration, type ClassLikeDeclaration,
    type Expression,
    type FunctionDeclaration, type IndexExpression, type MemberExpression, type Program,
    type Statement, type TryStatement, type VariableInitializer,
} from './hamster-parser.ts';
import { isJavaChar } from './hamster-char.ts';
import { HamsterLanguageException, exceptionMatchesType, javaException } from './hamster-exceptions.ts';
import {
    classLiteralFor,
    createEnumConstants,
    enumConstantNamed,
    findMethod,
    findStaticFieldOwner,
    flattenClassDeclarations,
    isInstanceOf,
    selectMainFunction,
    type EnumConstant,
} from './hamster-classes.ts';
import { forEachElements } from './hamster-collections.ts';
import {
    consumeEvaluationStep,
    runEvaluationGenerator,
    stateForEvaluation,
    validateDebuggerExpression,
} from './hamster-evaluation.ts';
import {
    currentClassName,
    declareVariable,
    getVariable,
    readMemberValue,
    resolveIdentifierValue,
    type RuntimeObject,
} from './hamster-scopes.ts';
import {
    applyAssignmentOperator,
    castValue,
    constantInitializerValue,
    convertForDeclaredType,
    defaultValueForType,
    incrementValue,
    javaArithmetic,
    javaEquals,
    literalValue,
    readIndexValue,
    truthy,
} from './hamster-values.ts';
import {
    BreakSignal,
    ContinueSignal,
    ReturnSignal,
    RunnerPause,
    isControlSignal,
    recordErrorStack,
    type ControlSignal,
} from './hamster-signals.ts';
import { createConstruction } from './hamster-construction.ts';
import { createCalls } from './hamster-calls.ts';
import { createAssignment } from './hamster-assignment.ts';
import type {
    ClassInitialization, ClassInitializer, ProgramState, RunnerGenerator, RunnerYield, RuntimeAdapter,
    SteppedYield, ThreadState,
} from './hamster-state.ts';

import type { SchedulerOptions } from './hamster-scheduler.ts';

export type * from './hamster-state.ts';

export interface RunnerOptions {
    /** Defaults to the `createScheduler` global the webview bundle installs. */
    createScheduler?: (programState: ProgramState, options?: SchedulerOptions) => { registerMain(state: ThreadState): unknown };
    schedulerOptions?: SchedulerOptions;
}

export interface StepOptions {
    granularity?: 'instruction' | 'statement';
}

/** How a generator ended: with a value, or by throwing. */
type Outcome<T> = { threw: false; value: T; error?: undefined } | { threw: true; error: unknown; value?: undefined };

export { HamsterLanguageException, RunnerPause };

// The evaluators below are function declarations, so they exist before these factories run.
const { initializeClassGen, instantiateClassGen, evalNewExpressionGen } =
    createConstruction({ evalExpressionGen, executeStatementGen });
const { evalCallExpressionGen, invokeUserFunctionGen, invokeInstanceMethodGen } =
    createCalls({ evalExpressionGen, executeStatementGen, initializeClassGen });
const { resolveAssignmentTargetGen } = createAssignment({ evalExpressionGen, initializeClassGen });

/**
 * Loop iterations a thread may run without making observable progress before it
 * is treated as runaway. A hamster thread is allowed to loop forever as long as
 * it keeps acting — `while (true) { … vor(); }` is the normal shape of a
 * concurrent hamster — so the counter resets on every hamster instruction and
 * every blocking operation (see `markThreadProgress`).
 */
const LOOP_PROGRESS_LIMIT = 100000;

function consumeLoopProgress(state: ThreadState): void {
    state.loopProgress = (state.loopProgress || 0) + 1;
    if (state.loopProgress > LOOP_PROGRESS_LIMIT) {
        throw new Error('Loop iteration limit exceeded');
    }
}

function markThreadProgress(state: ThreadState): void {
    state.loopProgress = 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// Public API – createRunnerState / executeRunnerStep
// ═══════════════════════════════════════════════════════════════════════════

export function createProgramState(
    ast: Program,
    runtime: RuntimeAdapter,
    classModules: Program[] = []
): { programState: ProgramState; main: FunctionDeclaration } {
    const functions = new Map<string, FunctionDeclaration[]>();
    for (const fn of ast.functions || []) {
        if (!functions.has(fn.name)) {
            functions.set(fn.name, []);
        }
        functions.get(fn.name)!.push(fn); // created just above
    }
    const classes = new Map<string, ClassLikeDeclaration>();
    const staticFields = new Map<string, Map<string, unknown>>();
    const staticInitializers: ClassInitializer[] = [];
    const staticInitializersByClass = new Map<string, ClassInitializer[]>();
    const classInitialization = new Map<string, ClassInitialization>();
    const enumConstants = new Map<string, EnumConstant[]>();
    const declarations = [
        ...(ast.classes || []),
        ...classModules.flatMap(moduleAst => moduleAst.classes || []),
    ];
    for (const declaration of flattenClassDeclarations(declarations)) {
        if (classes.has(declaration.name)) {
            throw new Error('Duplicate class or interface name: ' + declaration.name);
        }
        classes.set(declaration.name, declaration);
        classInitialization.set(declaration.name, { status: 'uninitialized', error: null });
        const classFields = new Map<string, unknown>();
        const classStaticInitializers: ClassInitializer[] = [];
        for (const field of declaration.fields || []) {
            if ((field.modifiers || []).includes('static')) {
                classFields.set(field.name, defaultValueForType(field.varType));
                if (field.initializer) {
                    classStaticInitializers.push({
                        className: declaration.name,
                        kind: 'field',
                        // The parser numbers every field of a class body.
                        order: field.order!,
                        field,
                    });
                }
            }
        }
        if (declaration.isEnum) {
            // Enum constants are fixed singletons, created eagerly as their static fields.
            // Only class declarations are enums.
            const constants = createEnumConstants(declaration as ClassDeclaration);
            enumConstants.set(declaration.name, constants);
            constants.forEach(constant => classFields.set(constant.name, constant));
        }
        staticFields.set(declaration.name, classFields);
        for (const initializer of declaration.initializerBlocks || []) {
            if (initializer.isStatic) {
                classStaticInitializers.push({
                    className: declaration.name,
                    kind: 'block',
                    order: initializer.order,
                    body: initializer.body,
                });
            }
        }
        classStaticInitializers.sort((left, right) => left.order - right.order);
        staticInitializersByClass.set(declaration.name, classStaticInitializers);
        staticInitializers.push(...classStaticInitializers);
    }
    const main = selectMainFunction(functions.get('main') || []);
    if (!runtime || typeof runtime.callBuiltin !== 'function') {
        throw new Error('Runner runtime must provide callBuiltin(name, args, functions)');
    }

    const programState: ProgramState = {
        ast,
        functions,
        classes,
        staticFields,
        staticInitializers,
        staticInitializersByClass,
        classInitialization,
        runtime,
        // One canonical value per class name, so `Foo.class == Foo.class` holds.
        // Doubles as the lock identity for class-level `synchronized`.
        classLiterals: new Map(),
        // Enum name → its constants in declaration order.
        enumConstants,
        // The single globals scope; every thread's `scopes[0]` is this same Map.
        globalScope: new Map(),
        // Lock object → monitor record. A plain Map, not a WeakMap, so the
        // deadlock reporter can enumerate who holds what.
        monitors: new Map(),
        scheduler: null,
        // Library adapters (hamster-concurrency.ts) call user `run()`/`call()` methods through this
        // instead of importing the runner, so imports between the two only go one way.
        invokeObjectMethodGen,
    };

    // Initialize global variables into the shared root scope before main runs.
    // Only constant initializers are evaluated here; others keep the type's default.
    for (const g of ast.globals || []) {
        const constant = constantInitializerValue(g.initializer);
        programState.globalScope.set(g.name, constant.isConstant
            ? convertForDeclaredType(g.varType, constant.value)
            : defaultValueForType(g.varType));
    }

    return { programState, main };
}

/** Fields every thread reads from the one shared program state. */
const SHARED_STATE_FIELDS: (keyof ProgramState)[] = [
    'ast', 'functions', 'classes', 'staticFields', 'staticInitializers',
    'staticInitializersByClass', 'classInitialization', 'runtime',
    'classLiterals', 'enumConstants', 'globalScope', 'monitors', 'scheduler', 'invokeObjectMethodGen',
];

/**
 * Build the per-thread half of the runner state: the shared program fields by
 * reference, plus this thread's own registers. Because the runner threads
 * `state` through every generator as an explicit parameter, a thread with its
 * own state object needs no changes to any generator body.
 *
 * `scopes[0]` is the *same* Map as `programState.globalScope` — copying it
 * would silently fork the globals.
 */
function makeThreadState(programState: ProgramState): ThreadState {
    // The shared fields are defined as getters just below; the thread's own fields follow.
    const state = {} as ThreadState;
    for (const field of SHARED_STATE_FIELDS) {
        Object.defineProperty(state, field, {
            get: () => programState[field],
            enumerable: true,
            configurable: true,
        });
    }
    state.programState = programState;
    state.scopes = [programState.globalScope];
    state.frames = [];
    state.finished = false;
    state.lastInstruction = null;
    state.generator = null;
    state.thread = null;
    state.loopProgress = 0;
    return state;
}

/**
 * Create the thread state for a started hamster. `runMethod` may be null, in
 * which case the thread finishes immediately without error.
 */
export function createThreadState(
    programState: ProgramState,
    runMethod: FunctionDeclaration | null,
    receiver: unknown
): ThreadState {
    const state = makeThreadState(programState);
    state.generator = threadBodyGenerator(state, runMethod, receiver);
    return state;
}

function* threadBodyGenerator(
    state: ThreadState,
    runMethod: FunctionDeclaration | null,
    receiver: unknown
): RunnerGenerator<void> {
    try {
        if (runMethod) {
            yield* invokeUserFunctionGen(
                runMethod, [], state, 1, receiver,
                runMethod.owner || (receiver as RuntimeObject | null | undefined)?.__className || null
            );
        }
    } finally {
        state.finished = true;
    }
}

/**
 * Create a thread whose body is a host-side generator rather than a user
 * `run()` method — the scheduler uses it for `java.util.Timer` workers.
 * `makeBody(state)` receives the new thread's own state.
 */
export function createNativeThreadState(
    programState: ProgramState,
    makeBody: (state: ThreadState) => RunnerGenerator<unknown>
): ThreadState {
    const state = makeThreadState(programState);
    state.generator = (function* nativeThreadBody() {
        try {
            yield* makeBody(state);
        } finally {
            state.finished = true;
        }
    })();
    return state;
}

/** Call `receiver.methodName(...args)` on behalf of host code such as a timer worker. */
export function* invokeObjectMethodGen(
    receiver: unknown,
    methodName: string,
    args: unknown[],
    state: ThreadState
): RunnerGenerator<unknown> {
    const object = receiver as RuntimeObject | null | undefined;
    const className = object?.__className;
    if (!className || !findMethod(state, className, methodName, args.length, false)) {
        throw new Error((className || object?.className || 'object') + ' does not implement ' +
            methodName + '()');
    }
    return yield* invokeInstanceMethodGen(receiver, methodName, args, state, 0, className, null);
}

/**
 * Backward-compatible entry point: builds the program state and returns the
 * main thread's state, which is what every existing caller expects.
 *
 * `options.createScheduler` is injected by the caller (the webview bundle or a
 * test) so the runner never has to import the scheduler, keeping the module
 * dependency one-directional.
 */
export function createRunnerState(
    ast: Program,
    runtime: RuntimeAdapter,
    classModules: Program[] = [],
    options: RunnerOptions = {}
): ThreadState {
    const { programState, main } = createProgramState(ast, runtime, classModules);
    const state = makeThreadState(programState);
    state.generator = programGenerator(state, main);
    const factory = options.createScheduler ||
        (typeof globalThis !== 'undefined'
            ? (globalThis as { createScheduler?: RunnerOptions['createScheduler'] }).createScheduler
            : null);
    if (typeof factory === 'function') {
        factory(programState, options.schedulerOptions).registerMain(state);
    }
    // Date/Calendar/System.currentTimeMillis read the same clock the timers run on.
    if (typeof runtime?.setClock === 'function') {
        runtime.setClock(programState.scheduler ? programState.scheduler.currentTimeMillis : null);
    }
    return state;
}

/**
 * Advance execution.
 *
 * `opts.granularity`:
 *   - 'instruction' (default): stop only on hamster instructions and user
 *     function-call sites. Used by the simulator's Run/Step buttons.
 *   - 'statement': also stop on every non-block statement. Used by the
 *     VS Code debugger so users can step through control flow / assignments.
 *
 * Returns `true` if the program has more work, `false` when finished.
 * Throws `RunnerPause` when the program needs terminal input.
 */
export function executeRunnerStep(state: ThreadState, opts?: StepOptions): boolean {
    if (state.finished || !state.generator) return false;
    const granularity = (opts && opts.granularity) || 'instruction';

    while (true) {
        const result = state.generator.next();
        if (result.done) {
            state.finished = true;
            return false;
        }

        // Not done, so a yield; the cast serves the non-strict checkJs pass, which cannot narrow by `done`.
        const yielded = result.value as RunnerYield;
        if (yielded && yielded.kind === 'needsInput') {
            markThreadProgress(state);
            throw new RunnerPause(yielded.message || 'Waiting for input');
        }

        // A parked thread is making progress in the scheduler's sense, but it
        // is not executing an instruction, so `lastInstruction` must survive.
        if (yielded && yielded.kind === 'blocked') {
            markThreadProgress(state);
            return true;
        }

        // In coarse 'instruction' mode, swallow statement-level yields so
        // visible stepping stays at one-hamster-instruction-per-step.
        if (granularity === 'instruction' && yielded && yielded.kind === 'statement') {
            continue;
        }

        if (yielded && yielded.kind === 'instruction') {
            markThreadProgress(state);
        }

        // needsInput and blocked returned above; non-strict checkJs cannot see that narrowing.
        state.lastInstruction = (yielded as SteppedYield) || null;
        return true;
    }
}

export function evaluateExpression(node: Expression, state: ThreadState, frameId?: number | string | null): unknown {
    validateDebuggerExpression(node);
    const evaluationState = stateForEvaluation(state, frameId);
    return runEvaluationGenerator(evalExpressionGen(node, evaluationState, 0));
}

function* programGenerator(state: ThreadState, mainFn: FunctionDeclaration): RunnerGenerator<void> {
    const isInstanceMain = mainFn.owner && !(mainFn.modifiers || []).includes('static');
    if (isInstanceMain) {
        try {
            // isInstanceMain checked that the method has an owner class.
            const receiver = yield* instantiateClassGen(
                mainFn.owner!, [], state, 0, mainFn.loc || null
            );
            yield* invokeUserFunctionGen(mainFn, [], state, 1, receiver, mainFn.owner);
        } finally {
            state.finished = true;
        }
        return;
    }
    state.frames.push({
        name: 'main',
        loc: mainFn.loc || null,
        scopeIndex: state.scopes.length,
        callerLoc: null,
        className: mainFn.owner || null,
    });
    try {
        yield* executeStatementGen(mainFn.body, state, 0);
    } catch (error) {
        recordErrorStack(error, state);
        throw error;
    } finally {
        state.frames.pop();
        state.finished = true;
    }
}

/** The uncaught-error text the simulator log shows: the exception, then one `at` line per frame. */
export function formatUncaughtError(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    const frames = (error as Error | null | undefined)?.hamsterStack || [];
    return [text, ...frames.map(frame =>
        '    at ' + frame.name + (frame.line ? ' (line ' + frame.line + ')' : ''))].join('\n');
}

// ---------------------------------------------------------------------------
// Statement generator – returns undefined or ReturnSignal
// ---------------------------------------------------------------------------
function* executeStatementGen(
    node: Statement | null | undefined,
    state: ThreadState,
    callDepth: number
): RunnerGenerator<ControlSignal | undefined> {
    if (!node) return undefined;
    consumeEvaluationStep(state);
    if (node.type !== ASTNodeType.Block && node.loc) {
        const frame = state.frames[state.frames.length - 1];
        if (frame) frame.statementLoc = node.loc;
    }

    // Statement-level yield – swallowed by the runner in 'instruction'
    // granularity mode, but observed by the debugger in 'statement' mode so
    // users can step through ifs, loops, assignments, etc.
    // Blocks are transparent: only their contained statements yield.
    if (node.type !== ASTNodeType.Block && node.loc) {
        yield { kind: 'statement', name: node.type, loc: node.loc };
    }

    switch (node.type) {
        case ASTNodeType.Block: {
            state.scopes.push(new Map());
            try {
                for (const stmt of node.statements || []) {
                    const result = yield* executeStatementGen(stmt, state, callDepth);
                    if (isControlSignal(result)) return result;
                }
            } finally {
                if (state.scopes.length > 1) state.scopes.pop();
            }
            return undefined;
        }

        case ASTNodeType.IfStatement: {
            const cond = truthy(yield* evalExpressionGen(node.test, state, callDepth));
            if (cond) {
                return yield* executeStatementGen(node.consequent, state, callDepth);
            } else if (node.alternate) {
                return yield* executeStatementGen(node.alternate, state, callDepth);
            }
            return undefined;
        }

        case ASTNodeType.WhileStatement: {
            while (truthy(yield* evalExpressionGen(node.test, state, callDepth))) {
                consumeLoopProgress(state);
                const result = yield* executeStatementGen(node.body, state, callDepth);
                if (result instanceof BreakSignal) return undefined;
                if (result instanceof ReturnSignal) return result;
                if (node.update) yield* executeStatementGen(node.update, state, callDepth);
            }
            return undefined;
        }

        case ASTNodeType.DoWhileStatement: {
            do {
                consumeLoopProgress(state);
                const result = yield* executeStatementGen(node.body, state, callDepth);
                if (result instanceof BreakSignal) return undefined;
                if (result instanceof ReturnSignal) return result;
            } while (truthy(yield* evalExpressionGen(node.test, state, callDepth)));
            return undefined;
        }

        case ASTNodeType.ForEachStatement: {
            const elements = forEachElements(yield* evalExpressionGen(node.iterable, state, callDepth));
            for (let i = 0; i < elements.length; i++) {
                state.scopes.push(new Map([[node.name, elements[i]]]));
                let result: ControlSignal | undefined;
                try {
                    result = yield* executeStatementGen(node.body, state, callDepth);
                } finally {
                    state.scopes.pop();
                }
                if (result instanceof BreakSignal) return undefined;
                if (result instanceof ReturnSignal) return result;
            }
            return undefined;
        }

        case ASTNodeType.SwitchStatement: {
            const discriminant = yield* evalExpressionGen(node.discriminant, state, callDepth);
            let startIndex = -1;
            let defaultIndex = -1;
            for (let i = 0; i < node.cases.length; i++) {
                const switchCase = node.cases[i];
                if (!switchCase.test) {
                    defaultIndex = i;
                    continue;
                }
                // Java writes enum case labels unqualified (`case NORD:`), resolved against the switched enum.
                const caseValue = (discriminant as RuntimeObject | null | undefined)?.__kind === 'enum' &&
                    switchCase.test.type === ASTNodeType.Identifier
                    ? enumConstantNamed(state, (discriminant as EnumConstant).__className, switchCase.test.name)
                    : yield* evalExpressionGen(switchCase.test, state, callDepth);
                if (javaEquals(discriminant, caseValue)) {
                    startIndex = i;
                    break;
                }
            }
            if (startIndex < 0) startIndex = defaultIndex;
            state.scopes.push(new Map());
            try {
                for (let i = startIndex; i >= 0 && i < node.cases.length; i++) {
                    for (const statement of node.cases[i].statements || []) {
                        const result = yield* executeStatementGen(statement, state, callDepth);
                        if (result instanceof BreakSignal) return undefined;
                        if (isControlSignal(result)) return result;
                    }
                }
            } finally {
                state.scopes.pop();
            }
            return undefined;
        }

        case ASTNodeType.BreakStatement:
            return new BreakSignal();

        case ASTNodeType.ContinueStatement:
            return new ContinueSignal();

        case ASTNodeType.TryStatement:
            return yield* executeTryStatementGen(node, state, callDepth);

        case ASTNodeType.SynchronizedStatement: {
            const lock = yield* evalExpressionGen(node.lock, state, callDepth);
            if (lock == null) {
                throw javaException('NullPointerException', 'Cannot enter synchronized block on null');
            }
            if (!state.scheduler) {
                // No scheduler attached (debugger evaluation): nothing to exclude.
                return yield* executeStatementGen(node.body, state, callDepth);
            }
            yield* state.scheduler.enterMonitor(lock);
            try {
                return yield* executeStatementGen(node.body, state, callDepth);
            } finally {
                // Released on every exit path, including an exception unwinding
                // out of the section or the thread being terminated.
                state.scheduler.exitMonitor(lock);
            }
        }

        case ASTNodeType.ThrowStatement: {
            const value = yield* evalExpressionGen(node.argument, state, callDepth);
            throw new HamsterLanguageException(value);
        }

        case ASTNodeType.VariableDecl: {
            let value = defaultValueForType(node.varType);
            if (node.initializer) {
                value = convertForDeclaredType(node.varType, yield* evalExpressionGen(node.initializer, state, callDepth));
            }
            declareVariable(state, node.name, value);
            return undefined;
        }

        case ASTNodeType.VariableDeclarationGroup:
            // No new scope: `int a = 1, b = a;` declares both in the enclosing block.
            for (const declaration of node.declarations) {
                yield* executeStatementGen(declaration, state, callDepth);
            }
            return undefined;

        case ASTNodeType.Assignment: {
            const reference = yield* resolveAssignmentTargetGen(
                state, node.target ?? null, node.name, callDepth
            );
            const operator = node.operator || '=';
            const current = operator === '=' ? undefined : reference.get();
            const right = yield* evalExpressionGen(node.value, state, callDepth);
            reference.set(applyAssignmentOperator(operator, current, right));
            return undefined;
        }

        case ASTNodeType.ExpressionStmt:
            yield* evalExpressionGen(node.expression, state, callDepth);
            return undefined;

        case ASTNodeType.ReturnStatement: {
            const value = node.argument
                ? yield* evalExpressionGen(node.argument, state, callDepth)
                : undefined;
            return new ReturnSignal(value);
        }

        default:
            throw new Error('Unsupported statement type: ' + (node as Statement).type);
    }
}

/**
 * Java `try`/`catch`/`finally`. Outcomes are captured explicitly rather than
 * with a JavaScript `finally` around `yield*`: closing a suspended generator
 * (e.g. when the debugger cleans up an evaluation) would otherwise run the
 * program's own finally blocks.
 */
function* executeTryStatementGen(
    node: TryStatement,
    state: ThreadState,
    callDepth: number
): RunnerGenerator<ControlSignal | undefined> {
    let outcome = yield* captureOutcomeGen(executeStatementGen(node.block, state, callDepth));
    if (outcome.threw && outcome.error instanceof HamsterLanguageException) {
        const handler = node.handlers.find(candidate =>
            // Checked just above; the callback cannot see that narrowing of a reassigned variable.
            exceptionMatchesType((outcome.error as HamsterLanguageException).value, candidate.paramType, state)
        );
        if (handler) {
            outcome = yield* captureOutcomeGen(
                executeCatchClauseGen(handler, outcome.error.value, state, callDepth)
            );
        }
    }
    if (node.finalizer) {
        // A finally block that completes abruptly replaces the try/catch outcome.
        const finalizerOutcome = yield* captureOutcomeGen(
            executeStatementGen(node.finalizer, state, callDepth)
        );
        if (finalizerOutcome.threw) throw finalizerOutcome.error;
        if (isControlSignal(finalizerOutcome.value)) return finalizerOutcome.value;
    }
    if (outcome.threw) throw outcome.error;
    return outcome.value;
}

function* captureOutcomeGen<T>(generator: RunnerGenerator<T>): RunnerGenerator<Outcome<T>> {
    try {
        return { threw: false as const, value: yield* generator };
    } catch (error) {
        return { threw: true as const, error };
    }
}

function* executeCatchClauseGen(
    handler: CatchClause,
    exceptionValue: unknown,
    state: ThreadState,
    callDepth: number
): RunnerGenerator<ControlSignal | undefined> {
    state.scopes.push(new Map([[handler.paramName, exceptionValue]]));
    try {
        return yield* executeStatementGen(handler.body, state, callDepth);
    } finally {
        state.scopes.pop();
    }
}

// ---------------------------------------------------------------------------
// Expression generator – returns the evaluated value.
// Yields only when a hamster instruction is encountered inside a call.
// ---------------------------------------------------------------------------
function* evalExpressionGen(node: VariableInitializer, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
    consumeEvaluationStep(state);
    switch (node.type) {
        case ASTNodeType.Literal:
            return literalValue(node);

        case ASTNodeType.Identifier:
            return resolveIdentifierValue(state, node.name);

        case ASTNodeType.MemberExpression:
            return yield* evalMemberExpressionGen(node, state, callDepth);

        case ASTNodeType.IndexExpression:
            return yield* evalIndexExpressionGen(node, state, callDepth);

        case ASTNodeType.NewExpression:
            return yield* evalNewExpressionGen(node, state, callDepth);

        case ASTNodeType.ThisExpression:
            return getVariable(state, 'this');

        case ASTNodeType.SuperExpression:
            throw new Error('super can only be used for constructor or method calls');

        case ASTNodeType.UnaryExpression: {
            const value = yield* evalExpressionGen(node.argument, state, callDepth);
            if (node.operator === '!') return !truthy(value);
            if (node.operator === '-') return javaArithmetic('-', 0, Number(value));
            throw new Error('Unsupported unary operator: ' + node.operator);
        }

        case ASTNodeType.PrefixExpression: {
            if (node.operator !== '--' && node.operator !== '++') {
                throw new Error('Unsupported prefix operator: ' + node.operator);
            }
            const reference = yield* resolveAssignmentTargetGen(state, node.argument, null, callDepth);
            const delta = node.operator === '++' ? 1 : -1;
            const updated = incrementValue(reference.get(), delta);
            reference.set(updated);
            return updated;
        }

        case ASTNodeType.PostfixExpression: {
            if (node.operator !== '--' && node.operator !== '++') {
                throw new Error('Unsupported postfix operator: ' + node.operator);
            }
            const reference = yield* resolveAssignmentTargetGen(state, node.argument, null, callDepth);
            const current = reference.get();
            const delta = node.operator === '++' ? 1 : -1;
            reference.set(incrementValue(current, delta));
            return isJavaChar(current) ? current : Number(current);
        }

        case ASTNodeType.InstanceofExpression:
            return isInstanceOf(yield* evalExpressionGen(node.argument, state, callDepth), node, state);

        case ASTNodeType.ArrayInitializer: {
            const elements: unknown[] = [];
            for (const element of node.elements) {
                elements.push(yield* evalExpressionGen(element, state, callDepth));
            }
            return elements;
        }

        case ASTNodeType.ClassLiteral:
            return classLiteralFor(state, node.typeName);

        case ASTNodeType.CastExpression:
            return castValue(yield* evalExpressionGen(node.argument, state, callDepth), node, state);

        case ASTNodeType.BinaryExpression:
            return yield* evalBinaryExpressionGen(node, state, callDepth);

        case ASTNodeType.ConditionalExpression: {
            const test = yield* evalExpressionGen(node.test, state, callDepth);
            return truthy(test)
                ? yield* evalExpressionGen(node.consequent, state, callDepth)
                : yield* evalExpressionGen(node.alternate, state, callDepth);
        }

        case ASTNodeType.CallExpression:
            return yield* evalCallExpressionGen(node, state, callDepth);

        default:
            throw new Error('Unsupported expression type: ' + (node as VariableInitializer).type);
    }
}

// ---------------------------------------------------------------------------
// Binary expression generator
// ---------------------------------------------------------------------------
function* evalBinaryExpressionGen(node: BinaryExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
    const op = node.operator;
    if (op === '&&') {
        const left = truthy(yield* evalExpressionGen(node.left, state, callDepth));
        if (!left) return false;
        return truthy(yield* evalExpressionGen(node.right, state, callDepth));
    }
    if (op === '||') {
        const left = truthy(yield* evalExpressionGen(node.left, state, callDepth));
        if (left) return true;
        return truthy(yield* evalExpressionGen(node.right, state, callDepth));
    }

    const left = yield* evalExpressionGen(node.left, state, callDepth);
    const right = yield* evalExpressionGen(node.right, state, callDepth);

    switch (op) {
        case '+':
            if (typeof left === 'string' || typeof right === 'string') {
                return String(left) + String(right);
            }
            return javaArithmetic('+', Number(left), Number(right));
        case '-':
        case '*':
        case '/':
        case '%': return javaArithmetic(op, Number(left), Number(right));
        case '==': return javaEquals(left, right);
        case '!=': return !javaEquals(left, right);
        case '<': return Number(left) < Number(right);
        case '<=': return Number(left) <= Number(right);
        case '>': return Number(left) > Number(right);
        case '>=': return Number(left) >= Number(right);
        default:
            throw new Error('Unsupported binary operator: ' + op);
    }
}

// ---------------------------------------------------------------------------
// Member / index / new expression generators
// ---------------------------------------------------------------------------
function* evalMemberExpressionGen(node: MemberExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
    if (node.object?.type === ASTNodeType.SuperExpression) {
        const receiver = getVariable(state, 'this');
        // Outside a class the name is null, which the map simply does not contain.
        const superClass = state.classes.get(currentClassName(state)!)?.superClass;
        return readMemberValue(state, receiver, node.property, superClass);
    }
    const receiver = yield* evalExpressionGen(node.object, state, callDepth);
    const lexicalClass = node.object?.type === ASTNodeType.ThisExpression
        ? currentClassName(state)
        : null;
    if ((receiver as RuntimeObject | null | undefined)?.__kind === 'class') {
        const owner = findStaticFieldOwner(state, (receiver as RuntimeObject).name, node.property);
        if (owner) yield* initializeClassGen(state, owner, callDepth, node.loc);
    }
    return readMemberValue(state, receiver, node.property, lexicalClass);
}

function* evalIndexExpressionGen(node: IndexExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
    const target = yield* evalExpressionGen(node.object, state, callDepth);
    const index = Number(yield* evalExpressionGen(node.index, state, callDepth));
    return readIndexValue(target, index, node.loc);
}

