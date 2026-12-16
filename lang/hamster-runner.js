import { ASTNodeType } from './hamster-parser.js';
import { isJavaChar, javaChar, javaCharAt } from './hamster-char.js';

/** Types a `char` widens to: its code, not its character. */
const CHAR_WIDENING_TYPES = new Set(['int', 'long', 'short', 'byte', 'float', 'double']);

export class RunnerPause extends Error {
    constructor(message = 'Runner paused') {
        super(message);
        this.name = 'RunnerPause';
    }
}

// ---------------------------------------------------------------------------
// Internal signal for return statements inside generator-based execution.
// ---------------------------------------------------------------------------
class ReturnSignal {
    constructor(value) {
        this.value = value;
    }
}

class BreakSignal {}

class ContinueSignal {}

const COLLECTION_METHOD_NOT_HANDLED = Symbol('collectionMethodNotHandled');

export class HamsterLanguageException extends Error {
    constructor(value) {
        const typeName = exceptionTypeName(value);
        const detail = value?.message ? ': ' + value.message : '';
        super(value?.referenceText ?? typeName + detail);
        this.name = typeName;
        this.value = value;
    }
}

const BUILTIN_EXCEPTION_SUPERTYPES = new Map([
    ['WallInFrontException', 'MauerDaException'],
    ['MauerDaException', 'HamsterException'],
    ['TileEmptyException', 'KachelLeerException'],
    ['KachelLeerException', 'HamsterException'],
    ['MouthEmptyException', 'MaulLeerException'],
    ['MaulLeerException', 'HamsterException'],
    ['HamsterInitializationException', 'HamsterInitialisierungsException'],
    ['HamsterInitialisierungsException', 'HamsterException'],
    ['HamsterNotInitializedException', 'HamsterNichtInitialisiertException'],
    ['HamsterNichtInitialisiertException', 'HamsterException'],
    ['HamsterException', 'RuntimeException'],
    ['ClassCastException', 'RuntimeException'],
    ['ArrayIndexOutOfBoundsException', 'IndexOutOfBoundsException'],
    ['StringIndexOutOfBoundsException', 'IndexOutOfBoundsException'],
    ['IndexOutOfBoundsException', 'RuntimeException'],
    ['ArithmeticException', 'RuntimeException'],
    ['NumberFormatException', 'IllegalArgumentException'],
    ['PatternSyntaxException', 'IllegalArgumentException'],
    ['IllegalThreadStateException', 'IllegalArgumentException'],
    ['IllegalArgumentException', 'RuntimeException'],
    ['IllegalStateException', 'RuntimeException'],
    ['IllegalMonitorStateException', 'RuntimeException'],
    ['NullPointerException', 'RuntimeException'],
    ['BrokenBarrierException', 'Exception'],
    ['ExecutionException', 'Exception'],
    ['CancellationException', 'IllegalStateException'],
    ['RejectedExecutionException', 'RuntimeException'],
    ['NoSuchElementException', 'RuntimeException'],
    ['EmptyStackException', 'RuntimeException'],
    ['InterruptedException', 'Exception'],
    ['RuntimeException', 'Exception'],
    ['Exception', 'Throwable'],
    ['StackOverflowError', 'VirtualMachineError'],
    ['VirtualMachineError', 'Error'],
    ['Error', 'Throwable'],
    ['Throwable', 'Object'],
]);

/** Failed hamster commands, whose engine text is the reference toString rather than a message. */
const HAMSTER_FAILURE_TYPES = new Set(['WallInFrontException', 'TileEmptyException', 'MouthEmptyException']);

// ---------------------------------------------------------------------------
// Hamster instructions that constitute breakpoints (mode A1/B).
// One step = one hamster instruction.  Everything else executes invisibly.
// ---------------------------------------------------------------------------
const HAMSTER_INSTRUCTIONS = new Set([
    'vor', 'linksUm', 'nimm', 'gib',
    'vornFrei', 'kornDa', 'maulLeer',
    'move', 'turnLeft', 'pickGrain', 'putGrain',
    'frontIsClear', 'grainAvailable', 'mouthEmpty',
    'getReihe', 'getSpalte', 'getBlickrichtung',
    'getAnzahlKoerner', 'anzahlKoerner',
    'getRow', 'getColumn', 'getDirection', 'getNumberOfGrains',
    'schreib', 'write',
    'readInt', 'readNumber', 'readString',
    'liesZahl', 'liesZeichenkette', 'liesString',
    'createHamster',
    'init', 'initialisiere',
    'rechtsUm',
]);

const DEBUG_EVALUATION_STEP_LIMIT = 10000;

/**
 * Loop iterations a thread may run without making observable progress before it
 * is treated as runaway. A hamster thread is allowed to loop forever as long as
 * it keeps acting — `while (true) { … vor(); }` is the normal shape of a
 * concurrent hamster — so the counter resets on every hamster instruction and
 * every blocking operation (see `markThreadProgress`).
 */
const LOOP_PROGRESS_LIMIT = 100000;

function consumeLoopProgress(state) {
    state.loopProgress = (state.loopProgress || 0) + 1;
    if (state.loopProgress > LOOP_PROGRESS_LIMIT) {
        throw new Error('Loop iteration limit exceeded');
    }
}

function markThreadProgress(state) {
    state.loopProgress = 0;
}

const JAVA_INT_MIN = -2147483648;
const JAVA_INT_MAX = 2147483647;
const NATIVE_HAMSTER_CLASS = 'Hamster';

function isHamsterInstruction(name) {
    return HAMSTER_INSTRUCTIONS.has(name);
}

const KNOWN_BUILTINS = new Set([
    'vor',
    'linksUm',
    'nimm',
    'gib',
    'vornFrei',
    'kornDa',
    'maulLeer',
    'move',
    'turnLeft',
    'pickGrain',
    'putGrain',
    'frontIsClear',
    'grainAvailable',
    'mouthEmpty',
    'getReihe',
    'getSpalte',
    'getBlickrichtung',
    'getAnzahlKoerner',
    'anzahlKoerner',
    'getRow',
    'getColumn',
    'getDirection',
    'getNumberOfGrains',
    'createHamster',
    'init',
    'initialisiere',
    'schreib',
    'write',
    'liesZahl',
    'liesZeichenkette',
    'liesString',
    'readInt',
    'readNumber',
    'readString',
]);

function isKnownBuiltinName(name) {
    if (KNOWN_BUILTINS.has(name)) return true;
    if (name === 'Math.random') return true;
    return false;
}

// ═══════════════════════════════════════════════════════════════════════════
// Public API – createRunnerState / executeRunnerStep
// ═══════════════════════════════════════════════════════════════════════════

export function createProgramState(ast, runtime, classModules = []) {
    const functions = new Map();
    for (const fn of ast.functions || []) {
        if (!functions.has(fn.name)) {
            functions.set(fn.name, []);
        }
        functions.get(fn.name).push(fn);
    }
    const classes = new Map();
    const staticFields = new Map();
    const staticInitializers = [];
    const staticInitializersByClass = new Map();
    const classInitialization = new Map();
    const enumConstants = new Map();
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
        const classFields = new Map();
        const classStaticInitializers = [];
        for (const field of declaration.fields || []) {
            if ((field.modifiers || []).includes('static')) {
                classFields.set(field.name, defaultValueForType(field.varType));
                if (field.initializer) {
                    classStaticInitializers.push({
                        className: declaration.name,
                        kind: 'field',
                        order: field.order,
                        field,
                    });
                }
            }
        }
        if (declaration.isEnum) {
            // Enum constants are fixed singletons, created eagerly as their static fields.
            const constants = createEnumConstants(declaration);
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

    const programState = {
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
const SHARED_STATE_FIELDS = [
    'ast', 'functions', 'classes', 'staticFields', 'staticInitializers',
    'staticInitializersByClass', 'classInitialization', 'runtime',
    'classLiterals', 'enumConstants', 'globalScope', 'monitors', 'scheduler',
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
function makeThreadState(programState) {
    const state = {};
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
export function createThreadState(programState, runMethod, receiver) {
    const state = makeThreadState(programState);
    state.generator = threadBodyGenerator(state, runMethod, receiver);
    return state;
}

function* threadBodyGenerator(state, runMethod, receiver) {
    try {
        if (runMethod) {
            yield* invokeUserFunctionGen(
                runMethod, [], state, 1, receiver, runMethod.owner || receiver?.__className || null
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
export function createNativeThreadState(programState, makeBody) {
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
export function* invokeObjectMethodGen(receiver, methodName, args, state) {
    const className = receiver?.__className;
    if (!className || !findMethod(state, className, methodName, args.length, false)) {
        throw new Error((className || receiver?.className || 'object') + ' does not implement ' +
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
export function createRunnerState(ast, runtime, classModules = [], options = {}) {
    const { programState, main } = createProgramState(ast, runtime, classModules);
    const state = makeThreadState(programState);
    state.generator = programGenerator(state, main);
    const factory = options.createScheduler ||
        (typeof globalThis !== 'undefined' ? globalThis.createScheduler : null);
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
export function executeRunnerStep(state, opts) {
    if (state.finished || !state.generator) return false;
    const granularity = (opts && opts.granularity) || 'instruction';

    while (true) {
        const result = state.generator.next();
        if (result.done) {
            state.finished = true;
            return false;
        }

        const yielded = result.value;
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

        state.lastInstruction = yielded || null;
        return true;
    }
}

export function evaluateExpression(node, state, frameId) {
    validateDebuggerExpression(node);
    const evaluationState = stateForEvaluation(state, frameId);
    const generator = evalExpressionGen(node, evaluationState, 0);
    let yieldedSteps = 0;
    try {
        while (true) {
            if (++yieldedSteps > DEBUG_EVALUATION_STEP_LIMIT) {
                throw new Error('Debugger evaluation exceeded the step limit');
            }
            const result = generator.next();
            if (result.done) {
                return result.value;
            }
            if (result.value?.kind === 'needsInput') {
                throw new Error('Debugger evaluation cannot request terminal input');
            }
            if (result.value?.kind === 'instruction') {
                throw new Error('Debugger evaluation cannot execute hamster instructions');
            }
        }
    } finally {
        if (typeof generator.return === 'function') {
            generator.return();
        }
    }
}

function stateForEvaluation(state, frameId) {
    let frameIndex = state.frames.length - 1;
    if (frameId != null) {
        frameIndex = Number(frameId) - 1;
        if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= state.frames.length) {
            throw new Error('Unknown stack frame: ' + frameId);
        }
    }
    const nextFrame = state.frames[frameIndex + 1];
    const scopeEnd = nextFrame ? nextFrame.scopeIndex : state.scopes.length;
    const seen = new Map();
    return {
        ...state,
        scopes: state.scopes.slice(0, scopeEnd).map(scope => cloneEvaluationValue(scope, seen)),
        frames: state.frames.slice(0, Math.max(0, frameIndex + 1)),
        staticFields: cloneEvaluationValue(state.staticFields, seen),
        // Threads, monitors and timers belong to the live program; evaluation must not start or block them.
        scheduler: null,
        evaluationStepsRemaining: DEBUG_EVALUATION_STEP_LIMIT,
    };
}

function cloneEvaluationValue(value, seen) {
    if (value == null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return seen.get(value);
    }
    if (value instanceof Map) {
        const clone = new Map();
        seen.set(value, clone);
        for (const [key, entry] of value) {
            clone.set(key, cloneEvaluationValue(entry, seen));
        }
        return clone;
    }
    if (Array.isArray(value)) {
        const clone = [];
        seen.set(value, clone);
        for (const entry of value) {
            clone.push(cloneEvaluationValue(entry, seen));
        }
        return clone;
    }
    const clone = Object.create(Object.getPrototypeOf(value));
    seen.set(value, clone);
    for (const key of Object.keys(value)) {
        clone[key] = cloneEvaluationValue(value[key], seen);
    }
    return clone;
}

function validateDebuggerExpression(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === ASTNodeType.PrefixExpression ||
        node.type === ASTNodeType.PostfixExpression ||
        node.type === ASTNodeType.NewExpression) {
        throw new Error('Debugger evaluation only supports read-only expressions');
    }
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            value.forEach(validateDebuggerExpression);
        } else if (value && typeof value === 'object' && value.type) {
            validateDebuggerExpression(value);
        }
    }
}

function isDebuggerEvaluation(state) {
    return state.evaluationStepsRemaining != null;
}

function consumeEvaluationStep(state) {
    if (!isDebuggerEvaluation(state)) return;
    state.evaluationStepsRemaining -= 1;
    if (state.evaluationStepsRemaining < 0) {
        throw new Error('Debugger evaluation exceeded the step limit');
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Generator-based interpreter (matches original mode A1/B)
//
// The generator yields a { kind, name } descriptor after every hamster
// instruction.  Non-hamster statements (variable decls, control flow,
// arithmetic, user-defined functions) execute transparently without yielding.
// ═══════════════════════════════════════════════════════════════════════════

function* programGenerator(state, mainFn) {
    const isInstanceMain = mainFn.owner && !(mainFn.modifiers || []).includes('static');
    if (isInstanceMain) {
        try {
            const receiver = yield* instantiateClassGen(
                mainFn.owner, [], state, 0, mainFn.loc || null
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

/**
 * Records where an error escaping the current frame was thrown, as Java's
 * stack trace does: innermost call first, each with the line of the statement
 * it was executing. Outer frames keep the innermost capture.
 */
function recordErrorStack(error, state) {
    if (!error || typeof error !== 'object' || error instanceof RunnerPause || error.hamsterStack) return;
    error.hamsterStack = state.frames.map(frame => ({
        name: frame.name,
        line: (frame.statementLoc || frame.loc)?.line ?? null,
    })).reverse();
}

/** The uncaught-error text the simulator log shows: the exception, then one `at` line per frame. */
export function formatUncaughtError(error) {
    const text = error instanceof Error ? error.message : String(error);
    const frames = error?.hamsterStack || [];
    return [text, ...frames.map(frame =>
        '    at ' + frame.name + (frame.line ? ' (line ' + frame.line + ')' : ''))].join('\n');
}

function* initializeClassGen(state, className, callDepth, loc) {
    const declaration = state.classes.get(className);
    if (!declaration) return;
    const initialization = state.classInitialization.get(className);
    if (initialization.status === 'initialized' || initialization.status === 'initializing') return;
    if (initialization.status === 'failed') throw initialization.error;
    if (isDebuggerEvaluation(state)) {
        // Initialization status is shared with the live program, and static initializers may have side effects.
        throw new Error(`Debugger evaluation cannot initialize class ${className} before the program uses it`);
    }

    initialization.status = 'initializing';
    try {
        if (declaration.superClass && state.classes.has(declaration.superClass)) {
            yield* initializeClassGen(state, declaration.superClass, callDepth + 1, loc);
        }
        for (const initializer of state.staticInitializersByClass.get(className) || []) {
            const initializerLoc = initializer.field?.loc || initializer.body?.loc || loc || null;
            state.frames.push({
                name: '<static>',
                loc: initializerLoc,
                scopeIndex: state.scopes.length,
                callerLoc: loc || null,
                className,
            });
            try {
                if (initializer.kind === 'field') {
                    state.staticFields.get(className).set(
                        initializer.field.name,
                        convertForDeclaredType(
                            initializer.field.varType,
                            yield* evalExpressionGen(initializer.field.initializer, state, callDepth + 1)
                        )
                    );
                } else {
                    const result = yield* executeStatementGen(initializer.body, state, callDepth + 1);
                    if (result instanceof ReturnSignal) {
                        throw new Error('Static initializer blocks cannot return');
                    }
                }
            } catch (error) {
                recordErrorStack(error, state);
                throw error;
            } finally {
                state.frames.pop();
            }
        }
        initialization.status = 'initialized';
    } catch (error) {
        initialization.status = 'failed';
        initialization.error = error;
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Statement generator – returns undefined or ReturnSignal
// ---------------------------------------------------------------------------
function* executeStatementGen(node, state, callDepth) {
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
                let result;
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

        case ASTNodeType.ForStatement:
            throw new Error('For statements are not supported at runtime');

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
                const caseValue = discriminant?.__kind === 'enum' &&
                    switchCase.test.type === ASTNodeType.Identifier
                    ? enumConstantNamed(state, discriminant.__className, switchCase.test.name)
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
            throw new Error('Unsupported statement type: ' + node.type);
    }
}

/**
 * Java `try`/`catch`/`finally`. Outcomes are captured explicitly rather than
 * with a JavaScript `finally` around `yield*`: closing a suspended generator
 * (e.g. when the debugger cleans up an evaluation) would otherwise run the
 * program's own finally blocks.
 */
function* executeTryStatementGen(node, state, callDepth) {
    let outcome = yield* captureOutcomeGen(executeStatementGen(node.block, state, callDepth));
    if (outcome.threw && outcome.error instanceof HamsterLanguageException) {
        const handler = node.handlers.find(candidate =>
            exceptionMatchesType(outcome.error.value, candidate.paramType, state)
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

function* captureOutcomeGen(generator) {
    try {
        return { threw: false, value: yield* generator };
    } catch (error) {
        return { threw: true, error };
    }
}

function* executeCatchClauseGen(handler, exceptionValue, state, callDepth) {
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
function* evalExpressionGen(node, state, callDepth) {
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
            const elements = [];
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
            throw new Error('Unsupported expression type: ' + node.type);
    }
}

// ---------------------------------------------------------------------------
// Call expression generator – handles builtin + user function dispatch.
// Yields { kind:'instruction', name } after every hamster instruction,
// and { kind:'needsInput', message } when RunnerPause is caught.
// ---------------------------------------------------------------------------
function* evalCallExpressionGen(node, state, callDepth) {
    // ── Member call: receiver.method(args) ──────────────────────────────
    if (node.callee?.type === ASTNodeType.MemberExpression) {
        const methodName = node.callee.property;
        const args = [];
        for (const arg of node.arguments) {
            args.push(yield* evalExpressionGen(arg, state, callDepth));
        }

        if (node.callee.object?.type === ASTNodeType.SuperExpression) {
            const receiver = getVariable(state, 'this');
            const currentClass = currentClassName(state);
            const superClass = state.classes.get(currentClass)?.superClass;
            if (!superClass) {
                throw new Error('Class ' + currentClass + ' has no superclass method ' + methodName);
            }
            return yield* invokeInstanceMethodGen(
                receiver,
                methodName,
                args,
                state,
                callDepth,
                superClass,
                node.loc
            );
        }

        const receiver = yield* evalExpressionGen(node.callee.object, state, callDepth);
        if (receiver === null) throw nullPointerException('Cannot invoke ' + methodName + '()');

        // Compatibility: static class calls → user functions
        if (receiver && receiver.__kind === 'class') {
            const fn = findMethod(state, receiver.name, methodName, args.length, true);
            if (fn) {
                yield* initializeClassGen(state, fn.owner, callDepth, node.loc);
                yield { kind: 'call', name: fn.name, loc: node.loc || null };
                return yield* invokeUserFunctionGen(fn, args, state, callDepth + 1, null, fn.owner);
            }
        }

        if (receiver && typeof receiver === 'object' && receiver.__className &&
            state.classes.has(receiver.__className)) {
            const fn = findMethod(state, receiver.__className, methodName, args.length, false);
            if (fn) {
                yield { kind: 'call', name: fn.name, loc: node.loc || null };
                return yield* invokeUserFunctionGen(
                    fn,
                    args,
                    state,
                    callDepth + 1,
                    receiver,
                    fn.owner
                );
            }
        }

        if (methodName === 'getClass' && args.length === 0 && runtimeTypeName(receiver)) {
            return classLiteralFor(state, runtimeTypeName(receiver));
        }

        if (receiver?.__kind === 'class' && receiver.name === 'Thread') {
            const staticResult = yield* tryThreadStaticGen(methodName, args, state);
            if (staticResult !== THREAD_OPERATION_NOT_HANDLED) return staticResult;
        }

        const memberThreadResult = yield* tryThreadOperationGen(
            receiver, methodName, args, state, node.loc
        );
        if (memberThreadResult !== THREAD_OPERATION_NOT_HANDLED) return memberThreadResult;

        const concurrentResult = yield* tryConcurrentOperationGen(
            receiver, methodName, args, state
        );
        if (concurrentResult !== CONCURRENT_OPERATION_NOT_HANDLED) return concurrentResult;

        const timerResult = tryTimerOperation(receiver, methodName, args, state);
        if (timerResult !== TIMER_OPERATION_NOT_HANDLED) return timerResult;

        const collectionResult = yield* tryCollectionMethodGen(
            receiver, methodName, args, state, callDepth, node.loc
        );
        if (collectionResult !== COLLECTION_METHOD_NOT_HANDLED) return collectionResult;

        if (receiver?.__kind === 'enum') {
            return invokeEnumMethod(receiver, methodName, args);
        }
        if (receiver?.__kind === 'class' && state.classes.get(receiver.name)?.isEnum) {
            return invokeEnumStaticMethod(state, receiver.name, methodName, args);
        }

        if (receiver?.__kind === 'exception' ||
            (receiver?.__className && exceptionMatchesType(receiver, 'Throwable', state))) {
            return invokeExceptionMethod(receiver, methodName, args);
        }

        // Stop before executing a hamster instruction so the debugger can
        // highlight the line that is *about to* run.
        if (isHamsterInstruction(methodName)) {
            yield { kind: 'instruction', name: methodName, loc: node.loc || null };
        }

        // Runtime method call (retry loop for terminal input)
        let result;
        while (true) {
            try {
                if (typeof state.runtime.callMethod === 'function') {
                    result = state.runtime.callMethod(receiver, methodName, args, state.functions);
                } else {
                    const fallbackName = stringifyReceiver(receiver) + '.' + methodName;
                    result = state.runtime.callBuiltin(fallbackName, args, state.functions);
                }
                break;
            } catch (e) {
                if (e instanceof RunnerPause) {
                    yield { kind: 'needsInput', message: e.message };
                    continue;
                }
                throw normalizeBuiltinFailure(e);
            }
        }
        return result;
    }

    // ── Non-member call: func(args) ─────────────────────────────────────
    const args = [];
    for (const arg of node.arguments) {
        args.push(yield* evalExpressionGen(arg, state, callDepth));
    }
    const calleeName = resolveCalleeName(node.callee);
    if (!calleeName) {
        throw new Error('Unsupported call expression callee');
    }

    const receiver = tryGetVariable(state, 'this');
    const activeClass = receiver?.__className || currentClassName(state);
    if (activeClass) {
        const method = findMethod(state, activeClass, calleeName, args.length, receiver == null);
        if (method) {
            yield { kind: 'call', name: method.name, loc: node.loc || null };
            return yield* invokeUserFunctionGen(
                method,
                args,
                state,
                callDepth + 1,
                receiver,
                method.owner
            );
        }
        if (receiver && classHasNativeHamsterBase(state, activeClass) &&
            (isKnownBuiltinName(calleeName) || isHamsterInstruction(calleeName))) {
            return yield* invokeInstanceMethodGen(
                receiver, calleeName, args, state, callDepth, activeClass, node.loc
            );
        }
    }

    // User-defined function takes priority
    const candidates = (state.functions.get(calleeName) || []).filter(
        candidate => candidate.body && !candidate.owner
    );
    const fn = selectByArity(candidates, args.length);
    if (fn) {
        // Stop on the call site so the debugger highlights the
        // function-call line before stepping into the function.
        yield { kind: 'call', name: fn.name, loc: node.loc || null };
        return yield* invokeUserFunctionGen(fn, args, state, callDepth + 1);
    }

    if (candidates.length > 0) {
        if (isKnownBuiltinName(calleeName)) {
            // Fall through to builtin
        } else {
            const expected = (candidates[0].parameters || []).length;
            throw new Error('Function ' + calleeName + ' expects ' + expected + ' arguments but got ' + args.length);
        }
    }

    // Stop before executing a hamster instruction so the debugger can
    // highlight the line that is *about to* run.
    if (isHamsterInstruction(calleeName)) {
        yield { kind: 'instruction', name: calleeName, loc: node.loc || null };
    }

    // Builtin call (retry loop for terminal input)
    let result;
    while (true) {
        try {
            result = state.runtime.callBuiltin(calleeName, args, state.functions);
            break;
        } catch (e) {
            if (e instanceof RunnerPause) {
                yield { kind: 'needsInput', message: e.message };
                continue;
            }
            throw normalizeBuiltinFailure(e);
        }
    }
    return result;
}

// ---------------------------------------------------------------------------
// User function invocation – transparent; each internal hamster instruction
// produces its own yield (matching mode A1/B compound-step behaviour).
// ---------------------------------------------------------------------------
function* invokeUserFunctionGen(fn, args, state, callDepth, receiver = null, className = null) {
    if (callDepth > 256) {
        throw javaException('StackOverflowError', 'Maximum function call depth exceeded');
    }
    if (!acceptsArgumentCount(fn, args.length)) {
        throw new Error('Function ' + fn.name + ' expects ' + fn.parameters.length + ' arguments but got ' + args.length);
    }

    const functionScope = new Map();
    const boundArgs = bindArguments(fn.parameters, args);
    for (let i = 0; i < fn.parameters.length; i++) {
        const parameter = fn.parameters[i];
        functionScope.set(parameter.name, convertForDeclaredType(parameter.paramType, boundArgs[i]));
    }
    if (receiver != null) {
        functionScope.set('this', receiver);
    }

    state.frames.push({
        name: fn.name,
        loc: fn.loc || null,
        scopeIndex: state.scopes.length,
        callerLoc: (state.lastInstruction && state.lastInstruction.loc) || null,
        className: className || fn.owner || null,
    });
    state.scopes.push(functionScope);
    // A `synchronized` method locks `this` for an instance method and the
    // class literal for a static one. `classLiteralFor` returns one canonical
    // object per class, so class-level locking needs no special case.
    const lock = synchronizedMethodLock(fn, state, receiver, className);
    if (lock) yield* state.scheduler.enterMonitor(lock);
    try {
        if (!fn.body) {
            throw new Error('Cannot invoke abstract method ' + fn.name);
        }
        const result = yield* executeStatementGen(fn.body, state, callDepth);
        if (result instanceof ReturnSignal) {
            return fn.returnType === 'void' ? undefined : convertForDeclaredType(fn.returnType, result.value);
        }
        return fn.returnType === 'void' ? undefined : defaultValueForType(fn.returnType);
    } catch (error) {
        recordErrorStack(error, state);
        throw error;
    } finally {
        if (lock) state.scheduler.exitMonitor(lock);
        state.scopes.pop();
        state.frames.pop();
    }
}

function synchronizedMethodLock(fn, state, receiver, className) {
    if (!state.scheduler) return null;
    if (!(fn.modifiers || []).includes('synchronized')) return null;
    if (receiver != null) return receiver;
    const owner = className || fn.owner;
    return owner ? classLiteralFor(state, owner) : null;
}

// ---------------------------------------------------------------------------
// Binary expression generator
// ---------------------------------------------------------------------------
function* evalBinaryExpressionGen(node, state, callDepth) {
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

function isJavaInt(value) {
    return Number.isInteger(value) && value >= JAVA_INT_MIN && value <= JAVA_INT_MAX;
}

/**
 * Java arithmetic without static types: when both operands are int-range
 * integers the operation is `int` arithmetic, which wraps at 32 bits,
 * truncates division and throws `ArithmeticException` on division by zero.
 * Anything else (`Math.random()` results, epoch milliseconds) is plain
 * floating-point arithmetic, which covers `double` and the large `long`
 * values the samples use.
 */
function javaArithmetic(op, left, right) {
    if (!isJavaInt(left) || !isJavaInt(right)) {
        switch (op) {
            case '+': return left + right;
            case '-': return left - right;
            case '*': return left * right;
            case '/': return left / right;
            case '%': return left % right;
        }
    }
    switch (op) {
        case '+': return (left + right) | 0;
        case '-': return (left - right) | 0;
        case '*': return Math.imul(left, right);
        case '/':
            if (right === 0) throw javaArithmeticException();
            return (left / right) | 0;
        case '%':
            if (right === 0) throw javaArithmeticException();
            // `| 0` turns JavaScript's -0 (from `-4 % 2`) into Java's 0.
            return (left % right) | 0;
    }
    throw new Error('Unsupported arithmetic operator: ' + op);
}

function javaArithmeticException() {
    return new HamsterLanguageException(createExceptionValue('ArithmeticException', ['/ by zero']));
}

/** A Java exception the program can catch, unlike a plain `Error`. */
function javaException(typeName, message) {
    return new HamsterLanguageException(createExceptionValue(typeName, [message]));
}

function nullPointerException(action) {
    return javaException('NullPointerException', action + ' on null');
}

// ---------------------------------------------------------------------------
// Member / index / new expression generators
// ---------------------------------------------------------------------------
function* evalMemberExpressionGen(node, state, callDepth) {
    if (node.object?.type === ASTNodeType.SuperExpression) {
        const receiver = getVariable(state, 'this');
        const superClass = state.classes.get(currentClassName(state))?.superClass;
        return readMemberValue(state, receiver, node.property, superClass);
    }
    const receiver = yield* evalExpressionGen(node.object, state, callDepth);
    const lexicalClass = node.object?.type === ASTNodeType.ThisExpression
        ? currentClassName(state)
        : null;
    if (receiver?.__kind === 'class') {
        const owner = findStaticFieldOwner(state, receiver.name, node.property);
        if (owner) yield* initializeClassGen(state, owner, callDepth, node.loc);
    }
    return readMemberValue(state, receiver, node.property, lexicalClass);
}

function readMemberValue(state, receiver, property, startClass = null) {
    if (receiver == null) throw nullPointerException('Cannot read field ' + property);
    if (Array.isArray(receiver) && property === 'length') {
        return receiver.length;
    }
    if (receiver.__kind === 'class') {
        const owner = findStaticFieldOwner(state, receiver.name, property);
        if (owner) {
            return state.staticFields.get(owner).get(property);
        }
    }
    const fieldOwner = findInstanceFieldOwner(
        state,
        startClass || receiver.__className,
        property
    );
    if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
        return receiver.__fieldScopes[fieldOwner][property];
    }
    if (receiver.fields && Object.prototype.hasOwnProperty.call(receiver.fields, property)) {
        return receiver.fields[property];
    }
    if (typeof state.runtime.getMember === 'function') {
        const resolved = state.runtime.getMember(receiver, property, state.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    if (typeof receiver === 'object' && Object.prototype.hasOwnProperty.call(receiver, property)) {
        return receiver[property];
    }
    throw new Error('Unknown member: ' + property);
}

function* evalIndexExpressionGen(node, state, callDepth) {
    const target = yield* evalExpressionGen(node.object, state, callDepth);
    const index = Number(yield* evalExpressionGen(node.index, state, callDepth));
    return readIndexValue(target, index, node.loc);
}

function checkIndexBounds(target, index, loc) {
    if (Number.isInteger(index) && index >= 0 && index < target.length) return;
    const typeName = typeof target === 'string'
        ? 'StringIndexOutOfBoundsException'
        : 'ArrayIndexOutOfBoundsException';
    const error = new HamsterLanguageException(createExceptionValue(
        typeName, ['Index ' + index + ' out of bounds for length ' + target.length]
    ));
    error.loc = loc || null;
    error.line = loc?.line;
    error.column = loc?.column;
    throw error;
}

function readIndexValue(target, index, loc) {
    if (Array.isArray(target)) {
        checkIndexBounds(target, index, loc);
        return target[index];
    }
    if (typeof target === 'string') {
        checkIndexBounds(target, index, loc);
        return javaCharAt(target, index);
    }
    throw new Error('Index access is only supported for arrays and strings');
}

function* evalNewExpressionGen(node, state, callDepth) {
    if (node.dimensions && node.dimensions.length > 0) {
        return yield* evalArrayCreationGen(node, state, callDepth);
    }

    const args = [];
    for (const arg of (node.arguments || [])) {
        args.push(yield* evalExpressionGen(arg, state, callDepth));
    }
    // Packages aren't modelled: `new pkg.Type()` and `new Outer.Inner()` resolve by simple name.
    const className = simpleTypeName(resolveCalleeName(node.callee) || 'Object');
    if (state.classes.has(className)) {
        yield* initializeClassGen(state, className, callDepth, node.loc);
        return yield* instantiateClassGen(className, args, state, callDepth, node.loc);
    }
    if (BUILTIN_EXCEPTION_SUPERTYPES.has(className)) {
        return createExceptionValue(className, args);
    }
    if (typeof state.runtime.createObject === 'function') {
        // Hamster constructor is a breakpoint (CreateInstruction).
        // Yield BEFORE constructing so the debugger highlights the line
        // that is *about to* run.
        if (isHamsterCreation(className, args)) {
            yield { kind: 'instruction', name: 'createHamster', loc: node.loc || null };
        }
        try {
            return state.runtime.createObject(className, args, state.functions);
        } catch (e) {
            throw normalizeBuiltinFailure(e);
        }
    }
    return {
        __className: className,
        __args: args,
        fields: Object.create(null),
    };
}

/**
 * `new T[a][b][]` allocates nested arrays for every sized dimension. Leaves
 * get T's Java default (0/false/null), except when trailing dimensions are
 * left unsized: then the innermost sized level holds null sub-array slots.
 */
function* evalArrayCreationGen(node, state, callDepth) {
    if (node.initializer) {
        return yield* evalExpressionGen(node.initializer, state, callDepth);
    }
    const lengths = [];
    for (const dimension of node.dimensions) {
        if (dimension == null) break;
        lengths.push(toArrayLength(yield* evalExpressionGen(dimension, state, callDepth)));
    }
    if (lengths.length === 0) return [];
    const hasUnsizedDimensions = lengths.length < node.dimensions.length;
    const leafValue = hasUnsizedDimensions ? null : defaultValueForType(resolveCalleeName(node.callee));
    return createNestedArray(lengths, leafValue);
}

function toArrayLength(value) {
    const length = Number(value);
    return Number.isFinite(length) && length > 0 ? Math.trunc(length) : 0;
}

function createNestedArray(lengths, leafValue) {
    const [length, ...innerLengths] = lengths;
    if (innerLengths.length === 0) {
        return new Array(length).fill(leafValue);
    }
    return Array.from({ length }, () => createNestedArray(innerLengths, leafValue));
}

/**
 * Literal globals and array initializers built only from literals, which can be
 * evaluated before `main` runs without executing any program code.
 */
function constantInitializerValue(initializer) {
    if (initializer?.type === ASTNodeType.Literal) {
        return { isConstant: true, value: literalValue(initializer) };
    }
    if (initializer?.type !== ASTNodeType.ArrayInitializer) {
        return { isConstant: false };
    }
    const values = [];
    for (const element of initializer.elements) {
        const constant = constantInitializerValue(element);
        if (!constant.isConstant) return { isConstant: false };
        values.push(constant.value);
    }
    return { isConstant: true, value: values };
}

/** Frozen singleton per constant; `toString` makes string concatenation print the name, as in Java. */
function createEnumConstants(declaration) {
    return declaration.enumConstants.map((name, ordinal) => Object.freeze({
        __kind: 'enum',
        __className: declaration.name,
        name,
        ordinal,
        toString: () => name,
    }));
}

function enumConstantNamed(state, enumName, constantName) {
    const constant = state.enumConstants.get(enumName).find(candidate => candidate.name === constantName);
    if (!constant) {
        throw new Error('No enum constant ' + enumName + '.' + constantName);
    }
    return constant;
}

function invokeEnumMethod(constant, methodName, args) {
    switch (methodName) {
        case 'name':
        case 'toString': return constant.name;
        case 'ordinal':
        case 'hashCode': return constant.ordinal;
        case 'equals': return args[0] === constant;
        case 'compareTo': return constant.ordinal - args[0].ordinal;
        default: throw new Error('Unknown method ' + constant.__className + '.' + methodName);
    }
}

function invokeEnumStaticMethod(state, enumName, methodName, args) {
    switch (methodName) {
        case 'values': return [...state.enumConstants.get(enumName)];
        case 'valueOf': {
            const name = String(args[0]);
            if (!state.enumConstants.get(enumName).some(constant => constant.name === name)) {
                throw javaException('IllegalArgumentException', 'No enum constant ' + enumName + '.' + name);
            }
            return enumConstantNamed(state, enumName, name);
        }
        default: throw new Error('Unknown method ' + enumName + '.' + methodName);
    }
}

/**
 * Collection operations that compare elements or keys run here rather than in
 * the runtime adapter, because Java compares them with user-defined
 * `equals`/`hashCode`, which only the runner can invoke.
 */
function* tryCollectionMethodGen(receiver, methodName, args, state, callDepth, loc) {
    if (receiver?.__kind !== 'collection') return COLLECTION_METHOD_NOT_HANDLED;
    const context = { state, callDepth, loc };
    switch (receiver.collectionType) {
        case 'stack':
            if (methodName === 'search' && args.length === 1) {
                return yield* searchStackGen(receiver.values, args[0], context);
            }
            return yield* tryListMethodGen(receiver.values, methodName, args, context);
        case 'set': return yield* trySetMethodGen(receiver.values, methodName, args, context);
        case 'map': return yield* tryMapMethodGen(receiver.entries, methodName, args, context);
        case 'list':
        case 'queue': return yield* tryListMethodGen(receiver.values, methodName, args, context);
        default: return COLLECTION_METHOD_NOT_HANDLED;
    }
}

function* searchStackGen(values, wanted, context) {
    for (let index = values.length - 1; index >= 0; index--) {
        if (yield* javaValuesEqualGen(wanted, values[index], false, context)) {
            return values.length - index;
        }
    }
    return -1;
}

function* trySetMethodGen(values, methodName, args, context) {
    if (args.length !== 1 || !['add', 'contains', 'remove'].includes(methodName)) {
        return COLLECTION_METHOD_NOT_HANDLED;
    }
    const match = yield* findCollectionMatchGen(values, value => value, args[0], true, context);
    if (methodName === 'contains') return match.found;
    if (methodName === 'remove') return removeCollectionItem(values, match);
    if (match.found) return false;
    values.push(args[0]);
    return true;
}

function* tryMapMethodGen(entries, methodName, args, context) {
    const isKeyLookup = args.length === 1 && ['get', 'containsKey', 'remove'].includes(methodName);
    const isPut = args.length === 2 && methodName === 'put';
    if (!isKeyLookup && !isPut) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(entries, entry => entry.key, args[0], true, context);
    if (methodName === 'containsKey') return match.found;
    if (methodName === 'get') return match.found ? match.item.value : null;
    if (methodName === 'remove') return removeCollectionItem(entries, match) ? match.item.value : null;
    if (!match.found) {
        entries.push({ key: args[0], value: args[1] });
        return null;
    }
    const previous = match.item.value;
    match.item.value = args[1];
    return previous;
}

/** `remove(int)` keeps going to the runtime by index; a non-int argument means `remove(Object)`, as Java's overloads resolve it. */
function* tryListMethodGen(values, methodName, args, context) {
    const isValueMethod = args.length === 1 && (methodName === 'indexOf' || methodName === 'contains' ||
        (methodName === 'remove' && typeof args[0] !== 'number'));
    if (!isValueMethod) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(values, value => value, args[0], false, context);
    if (methodName === 'contains') return match.found;
    if (methodName === 'remove') return removeCollectionItem(values, match);
    return match.found ? values.indexOf(match.item) : -1;
}

function* findCollectionMatchGen(items, keyOf, wanted, isHashBased, context) {
    for (const item of items) {
        if (yield* javaValuesEqualGen(wanted, keyOf(item), isHashBased, context)) {
            return { found: true, item };
        }
    }
    return { found: false, item: undefined };
}

/** Re-locates the match by identity: a user `equals` may yield to other threads that change the collection. */
function removeCollectionItem(items, match) {
    const index = match.found ? items.indexOf(match.item) : -1;
    if (index < 0) return false;
    items.splice(index, 1);
    return true;
}

/**
 * Java's `wanted.equals(existing)` for collection lookups. Hash-based
 * collections only consult `equals` when both sides define `hashCode` and the
 * hashes agree; without a user `hashCode`, Java uses identity hashes, so
 * distinct instances never match.
 */
function* javaValuesEqualGen(wanted, existing, isHashBased, { state, callDepth, loc }) {
    if (Object.is(wanted, existing)) return true;
    if (wanted == null || existing == null || typeof wanted !== 'object') return false;

    const wantedType = runtimeTypeName(wanted);
    if (!wantedType || !findMethod(state, wantedType, 'equals', 1, false)) return false;
    if (isHashBased) {
        const existingType = runtimeTypeName(existing);
        if (!existingType || !findMethod(state, wantedType, 'hashCode', 0, false) ||
            !findMethod(state, existingType, 'hashCode', 0, false)) {
            return false;
        }
        const wantedHash = yield* invokeInstanceMethodGen(
            wanted, 'hashCode', [], state, callDepth, wantedType, loc
        );
        const existingHash = yield* invokeInstanceMethodGen(
            existing, 'hashCode', [], state, callDepth, existingType, loc
        );
        if (wantedHash !== existingHash) return false;
    }
    return Boolean(yield* invokeInstanceMethodGen(
        wanted, 'equals', [existing], state, callDepth, wantedType, loc
    ));
}

function forEachElements(value) {
    if (value == null) {
        throw javaException('NullPointerException', 'Cannot iterate over null');
    }
    if (Array.isArray(value)) return value;
    if (value.__kind === 'collection' && value.collectionType !== 'map') {
        return value.values;
    }
    const typeName = runtimeTypeName(value) ?? value.className ?? typeof value;
    throw new Error(`for-each over ${typeName} is not supported (arrays and collections only)`);
}

function classLiteralFor(state, name) {
    let literal = state.classLiterals.get(name);
    if (!literal) {
        literal = Object.freeze({ __kind: 'classLiteral', name, toString: () => 'class ' + name });
        state.classLiterals.set(name, literal);
    }
    return literal;
}

function isInstanceOf(value, node, state) {
    if (value == null) return false;
    if (node.arrayDimensions > 0) return Array.isArray(value);
    const targetType = simpleTypeName(node.targetType);
    if (targetType === 'Object') return true;
    if (typeof value === 'string') return targetType === 'String';
    const valueType = runtimeTypeName(value);
    return valueType !== null && isAssignableToType(state, valueType, targetType);
}

function castValue(value, node, state) {
    if (node.arrayDimensions > 0 || value == null) return value;
    if (node.targetType === 'int') return toJavaInt(value);
    if (node.targetType === 'char') return javaChar(toJavaInt(value));
    if (node.targetType === 'boolean') return value;
    if (isJavaChar(value) && CHAR_WIDENING_TYPES.has(node.targetType)) return value.code;
    const targetType = simpleTypeName(node.targetType);
    const valueType = runtimeTypeName(value);
    if (valueType && isKnownReferenceType(state, targetType) &&
        !isAssignableToType(state, valueType, targetType)) {
        throw new HamsterLanguageException(createExceptionValue(
            'ClassCastException',
            [valueType + ' cannot be cast to ' + targetType]
        ));
    }
    return value;
}

/** Java's narrowing double→int conversion: truncate toward zero, NaN→0, saturate at the int range. */
function toJavaInt(value) {
    const number = Number(value);
    if (Number.isNaN(number)) return 0;
    return Math.trunc(Math.min(JAVA_INT_MAX, Math.max(JAVA_INT_MIN, number)));
}

function simpleTypeName(typeName) {
    return typeName.slice(typeName.lastIndexOf('.') + 1);
}

/** Type name of a runner/runtime object value, or null for primitives, arrays, and class references. */
function runtimeTypeName(value) {
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    if (typeof value.__className === 'string') return value.__className;
    if (value.__kind === 'hamster') return value.className || 'Hamster';
    return null;
}

/**
 * Only types whose hierarchy the runner fully knows are checked; casts to
 * anything else (e.g. `Integer`, library types) pass through unchanged
 * rather than failing on a hierarchy we can't see.
 */
function isKnownReferenceType(state, typeName) {
    return state.classes.has(typeName) ||
        BUILTIN_EXCEPTION_SUPERTYPES.has(typeName) ||
        typeName === NATIVE_HAMSTER_CLASS;
}

function isAssignableToType(state, typeName, targetType) {
    const pending = [typeName];
    const visited = new Set();
    while (pending.length > 0) {
        const current = pending.pop();
        if (current === targetType || targetType === 'Object') return true;
        if (visited.has(current)) continue;
        visited.add(current);
        pending.push(...directSupertypes(state, current));
    }
    return false;
}

function directSupertypes(state, typeName) {
    const declaration = state.classes.get(typeName);
    if (declaration) {
        const interfaces = (declaration.interfaces || []).map(simpleTypeName);
        return declaration.superClass
            ? [simpleTypeName(declaration.superClass), ...interfaces]
            : interfaces;
    }
    if (BUILTIN_EXCEPTION_SUPERTYPES.has(typeName)) {
        return [BUILTIN_EXCEPTION_SUPERTYPES.get(typeName)];
    }
    // The runtime creates native objects for any `*Hamster` class name it doesn't know.
    if (typeName !== NATIVE_HAMSTER_CLASS && typeName.endsWith(NATIVE_HAMSTER_CLASS)) {
        return [NATIVE_HAMSTER_CLASS];
    }
    return [];
}

function* instantiateClassGen(className, args, state, callDepth, loc) {
    const declaration = state.classes.get(className);
    if (!declaration || declaration.type !== ASTNodeType.ClassDecl) {
        throw new Error('Cannot instantiate unknown or non-class type ' + className);
    }
    if (declaration.isEnum) {
        throw new Error('Cannot instantiate enum ' + className);
    }
    if ((declaration.modifiers || []).includes('abstract')) {
        throw new Error('Cannot instantiate abstract class ' + className);
    }
    const receiver = {
        __kind: 'object',
        __className: className,
        fields: Object.create(null),
        __fieldScopes: Object.create(null),
    };
    const constructor = selectByArity(declaration.constructors || [], args.length);
    if (!constructor && ((declaration.constructors || []).length > 0 || args.length > 0)) {
        throw new Error('No matching constructor for ' + className + '(' + args.length + ' arguments)');
    }
    yield* invokeConstructorGen(declaration, constructor, args, receiver, state, callDepth + 1, loc);
    return receiver;
}

function* invokeConstructorGen(declaration, constructor, args, receiver, state, callDepth, loc) {
    if (callDepth > 256) {
        throw javaException('StackOverflowError', 'Maximum constructor call depth exceeded');
    }
    const constructorScope = new Map([['this', receiver]]);
    if (constructor) {
        const boundArgs = bindArguments(constructor.parameters, args);
        for (let i = 0; i < constructor.parameters.length; i++) {
            const parameter = constructor.parameters[i];
            constructorScope.set(parameter.name, convertForDeclaredType(parameter.paramType, boundArgs[i]));
        }
    }
    state.frames.push({
        name: declaration.name,
        loc: constructor?.loc || declaration.loc || null,
        scopeIndex: state.scopes.length,
        callerLoc: loc || null,
        className: declaration.name,
    });
    state.scopes.push(constructorScope);
    try {
        const statements = constructor?.body?.statements || [];
        const chainingCall = getConstructorChainingCall(statements[0]);
        // `this(...)`/`super(...)` run outside executeStatementGen, so record their line here.
        if (statements[0]?.loc && chainingCall) state.frames[state.frames.length - 1].statementLoc = statements[0].loc;
        if (chainingCall?.kind === 'this') {
            const chainedArgs = [];
            for (const argument of chainingCall.arguments) {
                chainedArgs.push(yield* evalExpressionGen(argument, state, callDepth));
            }
            const target = selectByArity(
                (declaration.constructors || []).filter(candidate => candidate !== constructor),
                chainedArgs.length
            );
            if (!target) {
                throw new Error('No matching constructor for this(...) in ' + declaration.name);
            }
            yield* invokeConstructorGen(
                declaration, target, chainedArgs, receiver, state, callDepth + 1, chainingCall.loc
            );
        } else {
            const superArgs = [];
            if (chainingCall?.kind === 'super') {
                for (const argument of chainingCall.arguments) {
                    superArgs.push(yield* evalExpressionGen(argument, state, callDepth));
                }
            }
            yield* initializeSuperclassGen(
                declaration, superArgs, receiver, state, callDepth + 1, chainingCall?.loc || loc
            );
            const declaredFields = Object.create(null);
            receiver.__fieldScopes[declaration.name] = declaredFields;
            const instanceInitializers = [
                ...(declaration.fields || [])
                    .filter(field => !(field.modifiers || []).includes('static'))
                    .map(field => ({ kind: 'field', order: field.order, field })),
                ...(declaration.initializerBlocks || [])
                    .filter(initializer => !initializer.isStatic)
                    .map(initializer => ({
                        kind: 'block',
                        order: initializer.order,
                        body: initializer.body,
                    })),
            ].sort((left, right) => left.order - right.order);
            for (const initializer of instanceInitializers) {
                if (initializer.kind === 'field') {
                    const field = initializer.field;
                    const value = field.initializer
                        ? convertForDeclaredType(field.varType, yield* evalExpressionGen(field.initializer, state, callDepth))
                        : defaultValueForType(field.varType);
                    declaredFields[field.name] = value;
                    receiver.fields[field.name] = value;
                } else {
                    const result = yield* executeStatementGen(
                        initializer.body,
                        state,
                        callDepth
                    );
                    if (result instanceof ReturnSignal) {
                        throw new Error('Instance initializer blocks cannot return');
                    }
                }
            }
        }
        for (let i = chainingCall ? 1 : 0; i < statements.length; i++) {
            const result = yield* executeStatementGen(statements[i], state, callDepth);
            if (result instanceof ReturnSignal) {
                if (result.value !== undefined) {
                    throw new Error('Constructors cannot return a value');
                }
                return;
            }
        }
    } catch (error) {
        recordErrorStack(error, state);
        throw error;
    } finally {
        state.scopes.pop();
        state.frames.pop();
    }
}

function* initializeSuperclassGen(declaration, args, receiver, state, callDepth, loc) {
    if (!declaration.superClass || declaration.superClass === 'Object') {
        return;
    }
    const superDeclaration = state.classes.get(declaration.superClass);
    if (superDeclaration) {
        const constructor = selectByArity(superDeclaration.constructors || [], args.length);
        if (!constructor && (superDeclaration.constructors || []).length > 0) {
            throw new Error('No matching superclass constructor for ' + declaration.superClass);
        }
        yield* invokeConstructorGen(
            superDeclaration, constructor, args, receiver, state, callDepth + 1, loc
        );
        return;
    }
    if (BUILTIN_EXCEPTION_SUPERTYPES.has(declaration.superClass)) {
        const exception = createExceptionValue(declaration.superClass, args);
        receiver.message = exception.message;
        receiver.cause = exception.cause;
        return;
    }
    if (typeof state.runtime.createObject !== 'function') {
        throw new Error('Unknown superclass ' + declaration.superClass);
    }
    if (isHamsterCreation(declaration.superClass, args)) {
        yield { kind: 'instruction', name: 'createHamster', loc: loc || declaration.loc || null };
    }
    let nativeObject;
    try {
        nativeObject = state.runtime.createObject(declaration.superClass, args, state.functions);
    } catch (e) {
        throw normalizeBuiltinFailure(e);
    }
    Object.assign(receiver, nativeObject, {
        __className: receiver.__className,
        fields: receiver.fields,
    });
}

function isHamsterCreation(className, args) {
    return className.endsWith('Hamster') && (args.length >= 4 ||
        (args.length === 1 && args[0]?.__kind === 'hamster' && args[0].id !== null));
}

function getConstructorChainingCall(statement) {
    const call = statement?.type === ASTNodeType.ExpressionStmt ? statement.expression : null;
    if (call?.type !== ASTNodeType.CallExpression) {
        return null;
    }
    if (call.callee?.type === ASTNodeType.SuperExpression) {
        return { kind: 'super', arguments: call.arguments || [], loc: call.loc };
    }
    if (call.callee?.type === ASTNodeType.ThisExpression) {
        return { kind: 'this', arguments: call.arguments || [], loc: call.loc };
    }
    return null;
}

// ---------------------------------------------------------------------------
// Assignment target generator
// ---------------------------------------------------------------------------
function* assignTargetGen(state, targetNode, name, value, callDepth) {
    const reference = yield* resolveAssignmentTargetGen(state, targetNode, name, callDepth);
    reference.set(value);
}

function applyAssignmentOperator(operator, current, right) {
    if (operator === '=') return right;
    if (operator === '+=') {
        if (typeof current === 'string' || typeof right === 'string') {
            return String(current) + String(right);
        }
        return keepCharType(current, javaArithmetic('+', Number(current), Number(right)));
    }
    if (operator === '-=') return keepCharType(current, javaArithmetic('-', Number(current), Number(right)));
    throw new Error('Unsupported assignment operator: ' + operator);
}

/** `c += 1` and `c++` on a char stay chars: Java casts compound results back to the variable's type. */
function keepCharType(current, result) {
    return isJavaChar(current) ? javaChar(result) : result;
}

function incrementValue(current, delta) {
    return keepCharType(current, javaArithmetic('+', Number(current), delta));
}

function* resolveAssignmentTargetGen(state, targetNode, name, callDepth) {
    if (targetNode && targetNode.type === ASTNodeType.Identifier) {
        const receiver = tryGetVariable(state, 'this');
        const isLocal = hasLocalVariable(state, targetNode.name);
        const fieldOwner = !isLocal && receiver
            ? findInstanceFieldOwner(state, currentClassName(state), targetNode.name)
            : null;
        const staticOwner = !isLocal && !fieldOwner
            ? findStaticFieldOwner(state, currentClassName(state), targetNode.name)
            : null;
        return {
            get: () => fieldOwner
                ? receiver.__fieldScopes[fieldOwner][targetNode.name]
                : staticOwner
                    ? state.staticFields.get(staticOwner).get(targetNode.name)
                    : getVariable(state, targetNode.name),
            set: value => {
                if (fieldOwner) {
                    receiver.__fieldScopes[fieldOwner][targetNode.name] = value;
                    receiver.fields[targetNode.name] = value;
                } else if (staticOwner) {
                    state.staticFields.get(staticOwner).set(targetNode.name, value);
                } else {
                    assignVariable(state, targetNode.name, value);
                }
            },
        };
    }
    if (!targetNode && name) {
        return {
            get: () => getVariable(state, name),
            set: value => assignVariable(state, name, value),
        };
    }
    if (targetNode && targetNode.type === ASTNodeType.MemberExpression) {
        let receiver;
        let fieldStartClass = null;
        if (targetNode.object?.type === ASTNodeType.SuperExpression) {
            receiver = getVariable(state, 'this');
            fieldStartClass = state.classes.get(currentClassName(state))?.superClass;
        } else {
            receiver = yield* evalExpressionGen(targetNode.object, state, callDepth);
            if (targetNode.object?.type === ASTNodeType.ThisExpression) {
                fieldStartClass = currentClassName(state);
            }
        }
        if (receiver == null) throw nullPointerException('Cannot assign field ' + targetNode.property);
        if (receiver.__kind === 'class') {
            const staticOwner = findStaticFieldOwner(state, receiver.name, targetNode.property);
            if (staticOwner) {
                yield* initializeClassGen(state, staticOwner, callDepth, targetNode.loc);
            }
        }
        return {
            get: () => readMemberValue(
                state,
                receiver,
                targetNode.property,
                fieldStartClass
            ),
            set: value => {
                if (receiver.__kind === 'class') {
                    const owner = findStaticFieldOwner(state, receiver.name, targetNode.property);
                    if (owner) {
                        state.staticFields.get(owner).set(targetNode.property, value);
                        return;
                    }
                }
                const fieldOwner = findInstanceFieldOwner(
                    state,
                    fieldStartClass || receiver.__className,
                    targetNode.property
                );
                if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
                    receiver.__fieldScopes[fieldOwner][targetNode.property] = value;
                    receiver.fields[targetNode.property] = value;
                    return;
                }
                if (receiver.fields &&
                    Object.prototype.hasOwnProperty.call(receiver.fields, targetNode.property)) {
                    receiver.fields[targetNode.property] = value;
                    return;
                }
                if (typeof state.runtime.setMember === 'function') {
                    const handled = state.runtime.setMember(receiver, targetNode.property, value, state.functions);
                    if (handled === true) {
                        return;
                    }
                }
                if (typeof receiver === 'object') {
                    receiver[targetNode.property] = value;
                    return;
                }
                throw new Error('Unsupported assignment target');
            },
        };
    }
    if (targetNode && targetNode.type === ASTNodeType.IndexExpression) {
        const receiver = yield* evalExpressionGen(targetNode.object, state, callDepth);
        const index = Number(yield* evalExpressionGen(targetNode.index, state, callDepth));
        return {
            get: () => readIndexValue(receiver, index, targetNode.loc),
            set: value => {
                if (Array.isArray(receiver)) {
                    checkIndexBounds(receiver, index, targetNode.loc);
                    receiver[index] = value;
                    return;
                }
                throw new Error('Unsupported index assignment target');
            },
        };
    }
    throw new Error('Unsupported assignment target');
}

// ---------------------------------------------------------------------------
// Helpers (unchanged)
// ---------------------------------------------------------------------------
function truthy(value) {
    return !!value;
}

function isControlSignal(value) {
    return value instanceof ReturnSignal || value instanceof BreakSignal || value instanceof ContinueSignal;
}

/** Java `==`: a char compares by its code with another char or a number. */
function javaEquals(left, right) {
    const isCharComparison = (isJavaChar(left) || isJavaChar(right)) &&
        (isJavaChar(left) || typeof left === 'number') &&
        (isJavaChar(right) || typeof right === 'number');
    return isCharComparison ? Number(left) === Number(right) : left === right;
}

/** Assigning to a declared `char` narrows an int to a char; numeric types widen a char to its code. */
function convertForDeclaredType(typeName, value) {
    if (typeName === 'char' && typeof value === 'number') return javaChar(value);
    if (isJavaChar(value) && CHAR_WIDENING_TYPES.has(typeName)) return value.code;
    return value;
}

function literalValue(node) {
    return node.literalType === 'char' ? javaCharAt(node.value, 0) : node.value;
}

function createExceptionValue(typeName, args = [], cause = null) {
    const message = args.length > 0 ? String(args[0]) : '';
    return {
        __kind: 'exception',
        __className: typeName,
        message,
        cause,
        toString() {
            return typeName + (message ? ': ' + message : '');
        },
    };
}

/**
 * A failed `vor`/`nimm`/`gib`. As in the reference, it has no message, its
 * toString is the engine's text (`WallInFrontException (3, 5)`), and wall and
 * tile failures report their tile through `getReihe`/`getSpalte`.
 */
function createHamsterFailureValue(typeName, text, tile, hamster) {
    return {
        __kind: 'exception',
        __className: typeName,
        message: null,
        cause: null,
        hamster: hamster ?? null,
        tile,
        referenceText: text,
        toString() {
            return text;
        },
    };
}

function invokeHamsterFailureMethod(exception, methodName) {
    switch (methodName) {
        case 'getMessage':
        case 'getNachricht': return null;
        case 'toString': return exception.referenceText;
        case 'getReihe': if (exception.tile) return exception.tile.row; break;
        case 'getSpalte': if (exception.tile) return exception.tile.col; break;
        case 'getCause': return null;
        case 'getHamster': return exception.hamster;
    }
    throw new Error('Unknown exception method: ' + methodName);
}

function invokeExceptionMethod(exception, methodName, args) {
    if (args.length > 0) {
        throw new Error(methodName + ' expects 0 arguments but got ' + args.length);
    }
    if (exception.referenceText !== undefined) return invokeHamsterFailureMethod(exception, methodName);
    const message = exception.fields &&
        Object.prototype.hasOwnProperty.call(exception.fields, 'message')
        ? exception.fields.message
        : exception.message || '';
    const cause = exception.fields &&
        Object.prototype.hasOwnProperty.call(exception.fields, 'cause')
        ? exception.fields.cause
        : exception.cause || null;
    if (methodName === 'getMessage' || methodName === 'getNachricht') {
        return message;
    }
    if (methodName === 'getCause') {
        return cause;
    }
    if (methodName === 'getHamster' && 'hamster' in exception) return exception.hamster;
    if (methodName === 'toString') {
        const typeName = exception.__className || 'HamsterException';
        return typeName + (message ? ': ' + message : '');
    }
    throw new Error('Unknown exception method: ' + methodName);
}

function exceptionTypeName(value) {
    if (value && typeof value === 'object' && value.__className) {
        return value.__className;
    }
    if (value === null) return 'null';
    if (typeof value === 'number') return 'int';
    if (typeof value === 'boolean') return 'boolean';
    if (typeof value === 'string') return 'String';
    return 'Throwable';
}

function exceptionMatchesType(value, catchType, state) {
    let currentType = exceptionTypeName(value);
    if (catchType === 'Object') return true;
    const visited = new Set();
    while (currentType && !visited.has(currentType)) {
        if (currentType === catchType) return true;
        visited.add(currentType);
        currentType = state.classes.get(currentType)?.superClass ||
            BUILTIN_EXCEPTION_SUPERTYPES.get(currentType) ||
            null;
    }
    return false;
}

function normalizeBuiltinFailure(error) {
    if (error instanceof RunnerPause || error instanceof HamsterLanguageException) {
        return error;
    }
    const message = error instanceof Error ? error.message : String(error);
    const typeName = error?.hamsterExceptionType;
    if (!typeName) return error;
    if (HAMSTER_FAILURE_TYPES.has(typeName)) {
        return new HamsterLanguageException(
            createHamsterFailureValue(typeName, message, error.hamsterTile || null, error.hamsterRef)
        );
    }
    const value = createExceptionValue(typeName, [message], error);
    if (error.hamsterRef) value.hamster = error.hamsterRef;
    return new HamsterLanguageException(value);
}

function defaultValueForType(typeName) {
    if (typeName === 'boolean') return false;
    if (typeName === 'int') return 0;
    if (typeName === 'char') return javaChar(0);
    return null;
}

function declareVariable(state, name, value) {
    const scope = state.scopes[state.scopes.length - 1];
    if (scope.has(name)) {
        throw new Error('Variable already declared: ' + name);
    }
    scope.set(name, value);
}

function assignVariable(state, name, value) {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            scope.set(name, value);
            return;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

function getVariable(state, name) {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            return scope.get(name);
        }
    }
    throw new Error('Unknown variable: ' + name);
}

function tryGetVariable(state, name) {
    for (const i of visibleScopeIndices(state)) {
        if (state.scopes[i].has(name)) {
            return state.scopes[i].get(name);
        }
    }
    return undefined;
}

function hasLocalVariable(state, name) {
    return localScopeIndices(state).some(index => state.scopes[index].has(name));
}

function localScopeIndices(state) {
    return visibleScopeIndices(state).filter(index => index !== 0);
}

function visibleScopeIndices(state) {
    const frame = state.frames[state.frames.length - 1];
    const firstLocalScope = frame?.scopeIndex ?? 1;
    const indices = [];
    for (let i = state.scopes.length - 1; i >= firstLocalScope; i--) {
        indices.push(i);
    }
    if (state.scopes.length > 0 && !indices.includes(0)) {
        indices.push(0);
    }
    return indices;
}

function resolveIdentifierValue(state, name) {
    for (const index of localScopeIndices(state)) {
        if (state.scopes[index].has(name)) {
            return state.scopes[index].get(name);
        }
    }
    const receiver = tryGetVariable(state, 'this');
    const fieldOwner = receiver
        ? findInstanceFieldOwner(state, currentClassName(state), name)
        : null;
    if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
        return receiver.__fieldScopes[fieldOwner][name];
    }
    const staticOwner = findStaticFieldOwner(state, currentClassName(state), name);
    if (staticOwner) {
        return state.staticFields.get(staticOwner).get(name);
    }
    if (state.scopes[0]?.has(name)) {
        return state.scopes[0].get(name);
    }
    if (state.classes.has(name)) {
        return { __kind: 'class', name };
    }
    if (typeof state.runtime.resolveIdentifier === 'function') {
        const resolved = state.runtime.resolveIdentifier(name, state.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

function currentClassName(state) {
    return state.frames[state.frames.length - 1]?.className || null;
}

function flattenClassDeclarations(declarations) {
    const result = [];
    for (const declaration of declarations) {
        result.push(declaration);
        result.push(...flattenClassDeclarations(declaration.nestedClasses || []));
    }
    return result;
}

function selectMainFunction(candidates) {
    const runnable = candidates.filter(candidate =>
        candidate.body &&
        candidate.returnType === 'void' &&
        (candidate.parameters || []).length === 0
    );
    const topLevel = runnable.filter(candidate => !candidate.owner);
    if (topLevel.length > 1) {
        throw new Error('Program defines multiple top-level void main() functions');
    }
    if (topLevel.length === 1) {
        return topLevel[0];
    }
    const staticMethods = runnable.filter(candidate =>
        (candidate.modifiers || []).includes('static')
    );
    if (staticMethods.length > 1) {
        throw new Error('Program defines multiple static void main() methods');
    }
    if (staticMethods.length === 1) {
        return staticMethods[0];
    }
    const instanceMethods = runnable.filter(candidate => candidate.owner);
    if (instanceMethods.length > 1) {
        throw new Error('Program defines multiple instance void main() methods');
    }
    if (instanceMethods.length === 1) {
        return instanceMethods[0];
    }
    throw new Error('Program must define void main()');
}

function isVarargsCallable(callable) {
    const parameters = callable.parameters || [];
    return parameters.length > 0 && parameters[parameters.length - 1].isVarargs === true;
}

function acceptsArgumentCount(callable, count) {
    const parameterCount = (callable.parameters || []).length;
    return isVarargsCallable(callable) ? count >= parameterCount - 1 : count === parameterCount;
}

/** Like Java, an exact-arity candidate wins over one that needs varargs packing. */
function selectByArity(candidates, count) {
    return candidates.find(candidate =>
        !isVarargsCallable(candidate) && (candidate.parameters || []).length === count
    ) ?? candidates.find(candidate =>
        isVarargsCallable(candidate) && acceptsArgumentCount(candidate, count)
    ) ?? null;
}

/**
 * Packs trailing arguments into the varargs array. An array (or null) passed
 * directly in the varargs position is used as the array itself, as in Java.
 */
function bindArguments(parameters, args) {
    if (!parameters[parameters.length - 1]?.isVarargs) return args;
    const fixedCount = parameters.length - 1;
    const varargsValue = args[fixedCount];
    const passesArrayDirectly = args.length === parameters.length &&
        (Array.isArray(varargsValue) || varargsValue === null);
    return passesArrayDirectly ? args : [...args.slice(0, fixedCount), args.slice(fixedCount)];
}

function findMethod(state, className, methodName, argumentCount, requireStatic) {
    let current = className;
    const visited = new Set();
    while (current && !visited.has(current)) {
        visited.add(current);
        const declaration = state.classes.get(current);
        if (!declaration) {
            return null;
        }

        const namedMethods = (declaration.methods || []).filter(candidate =>
            candidate.name === methodName &&
            (!requireStatic || (candidate.modifiers || []).includes('static'))
        );
        const method = selectByArity(namedMethods, argumentCount);
        if (method) {
            return method;
        }
        current = declaration.superClass;
    }
    return null;
}

function findStaticFieldOwner(state, className, fieldName) {
    let current = className;
    const visited = new Set();
    while (current && !visited.has(current)) {
        visited.add(current);
        if (state.staticFields.get(current)?.has(fieldName)) {
            return current;
        }
        current = state.classes.get(current)?.superClass;
    }
    return null;
}

function findInstanceFieldOwner(state, className, fieldName) {
    let current = className;
    const visited = new Set();
    while (current && !visited.has(current)) {
        visited.add(current);
        const declaration = state.classes.get(current);
        if ((declaration?.fields || []).some(field =>
            field.name === fieldName && !(field.modifiers || []).includes('static'))) {
            return current;
        }
        current = declaration?.superClass;
    }
    return null;
}

function classHasNativeHamsterBase(state, className) {
    let current = className;
    const visited = new Set();
    while (current && !visited.has(current)) {
        visited.add(current);
        if (current.endsWith('Hamster') && !state.classes.has(current)) {
            return true;
        }
        current = state.classes.get(current)?.superClass;
    }
    return false;
}

/** Returned by `tryThreadOperationGen` when the call is not a thread/monitor operation. */
const THREAD_OPERATION_NOT_HANDLED = Symbol('threadOperationNotHandled');

/** Members that act on the thread behind a hamster or `Runnable` object. */
const THREAD_INSTANCE_OPERATIONS = new Set([
    'start', 'join', 'interrupt', 'isInterrupted', 'isAlive', 'stop',
    'setDaemon', 'isDaemon', 'setPriority', 'getPriority', 'setName', 'getName',
]);

/** Monitor members, legal on any object. */
const MONITOR_OPERATIONS = new Set(['wait', 'notify', 'notifyAll']);

function requireThreadPriority(value) {
    const priority = Number(value);
    if (!Number.isInteger(priority) || priority < 1 || priority > 10) {
        throw javaException('IllegalArgumentException', 'Thread priority must be between 1 and 10');
    }
    return priority;
}

/**
 * Intercept thread and monitor operations before they reach the runtime
 * adapter. They must be able to block, which means yielding to the scheduler —
 * something the synchronous adapter cannot do.
 */
function* tryThreadOperationGen(receiver, methodName, args, state, loc) {
    const scheduler = state.scheduler;
    if (!scheduler) return THREAD_OPERATION_NOT_HANDLED;
    if (!receiver || typeof receiver !== 'object') return THREAD_OPERATION_NOT_HANDLED;

    if (MONITOR_OPERATIONS.has(methodName)) {
        try {
            if (methodName === 'wait') {
                yield* scheduler.monitorWait(receiver, args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            }
            scheduler.monitorNotify(receiver, methodName === 'notifyAll');
            return undefined;
        } catch (error) {
            throw normalizeBuiltinFailure(error);
        }
    }

    if (!THREAD_INSTANCE_OPERATIONS.has(methodName)) return THREAD_OPERATION_NOT_HANDLED;

    const className = receiver.__className || receiver.className || null;
    // `Thread.currentThread()` on a thread without a hamster object (main, pool and timer threads) returns a handle.
    let thread = receiver.__kind === 'threadHandle'
        ? scheduler.threadById(receiver.__threadId)
        : scheduler.threadFor(receiver);

    try {
        switch (methodName) {
            case 'start': {
                if (thread) {
                    throw javaException('IllegalThreadStateException', 'Hamster ' + thread.name + ' has already been started');
                }
                const runMethod = className
                    ? findMethod(state, className, 'run', 0, false)
                    : null;
                if (!runMethod && isConcurrentLibraryInstance(receiver, 'Thread')) {
                    // `new Thread(runnable)` runs its target's run(), or a FutureTask's task.
                    thread = scheduler.spawnNative(receiver,
                        threadState => runRunnableGen(receiver.target, threadState),
                        receiver.threadName || 'Thread');
                } else {
                    thread = scheduler.spawn(receiver, runMethod, className || 'Hamster');
                }
                scheduler.start(thread);
                return undefined;
            }
            case 'join':
                yield* scheduler.join(thread, args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            case 'interrupt':
                scheduler.interrupt(thread);
                return undefined;
            case 'isInterrupted':
                return scheduler.isInterrupted(thread);
            case 'isAlive':
                return Boolean(thread) && thread.status !== scheduler.ThreadStatus.TERMINATED &&
                    thread.status !== scheduler.ThreadStatus.NEW;
            case 'stop':
                scheduler.stopThread(thread);
                return undefined;
            case 'setDaemon': {
                if (thread) throw javaException('IllegalThreadStateException', 'setDaemon must be called before start()');
                scheduler.setPendingDaemon(receiver, truthy(args[0]));
                return undefined;
            }
            case 'isDaemon':
                return thread ? thread.daemon : scheduler.pendingDaemon(receiver);
            case 'setPriority':
                scheduler.setPendingPriority(receiver, requireThreadPriority(args[0]), thread);
                return undefined;
            case 'getPriority':
                return thread ? thread.priority : scheduler.pendingPriority(receiver);
            case 'setName':
                scheduler.setThreadName(receiver, String(args[0] ?? ''), thread);
                return undefined;
            case 'getName':
                return thread ? thread.name : scheduler.pendingName(receiver, receiver.threadName || className);
            default:
                return THREAD_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

/** `Thread.sleep` / `Thread.currentThread` / `Thread.yield` / `Thread.interrupted`. */
function* tryThreadStaticGen(methodName, args, state) {
    const scheduler = state.scheduler;
    if (!scheduler) return THREAD_OPERATION_NOT_HANDLED;
    try {
        switch (methodName) {
            case 'sleep':
                yield* scheduler.sleep(args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            case 'yield':
                yield* scheduler.yieldNow();
                return undefined;
            case 'currentThread':
                return scheduler.currentThreadHandle();
            case 'interrupted':
                return scheduler.consumeInterrupted();
            default:
                return THREAD_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

/** Returned by `tryTimerOperation` when the call is not a Timer/TimerTask operation. */
const TIMER_OPERATION_NOT_HANDLED = Symbol('timerOperationNotHandled');

function isLibraryInstance(value, className) {
    return Boolean(value) && typeof value === 'object' && value.__kind === 'object' &&
        value.className === className;
}

const CONCURRENT_OPERATION_NOT_HANDLED = Symbol('concurrentOperationNotHandled');

function isConcurrentLibraryInstance(value, className) {
    return Boolean(value) && typeof value === 'object' &&
        (value.__kind === 'object' || value.__kind === 'condition') &&
        value.className?.slice(value.className.lastIndexOf('.') + 1) === className;
}

function requireConcurrentArity(className, methodName, args, expectedCount) {
    if (args.length !== expectedCount) {
        const error = new Error(
            `${className}.${methodName} expects ${expectedCount} argument${expectedCount === 1 ? '' : 's'}`
        );
        error.hamsterExceptionType = 'IllegalArgumentException';
        throw error;
    }
}

function* tryConcurrentOperationGen(receiver, methodName, args, state) {
    const scheduler = state.scheduler;
    if (!scheduler) return CONCURRENT_OPERATION_NOT_HANDLED;

    try {
        if (isConcurrentLibraryInstance(receiver, 'AtomicBoolean') &&
            methodName === 'compareAndSet') {
            requireConcurrentArity('AtomicBoolean', methodName, args, 2);
            const changed = state.runtime.callMethod(receiver, methodName, args);
            if (!changed) yield* scheduler.yieldNow();
            return changed;
        }

        if (isConcurrentLibraryInstance(receiver, 'Semaphore')) {
            switch (methodName) {
                case 'acquire':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    yield* scheduler.semaphoreAcquire(receiver, args.length ? args[0] : 1);
                    return undefined;
                case 'acquireUninterruptibly':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    yield* scheduler.semaphoreAcquire(receiver, args.length ? args[0] : 1, false);
                    return undefined;
                case 'release':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    scheduler.semaphoreRelease(receiver, args.length ? args[0] : 1);
                    return undefined;
                case 'availablePermits':
                    requireConcurrentArity('Semaphore', methodName, args, 0);
                    return scheduler.semaphoreAvailablePermits(receiver);
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'ReentrantLock')) {
            switch (methodName) {
                case 'lock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    yield* scheduler.lock(receiver);
                    return undefined;
                case 'unlock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    scheduler.unlock(receiver);
                    return undefined;
                case 'tryLock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.tryLock(receiver);
                case 'isLocked':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockIsLocked(receiver);
                case 'isHeldByCurrentThread':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockIsHeldByCurrentThread(receiver);
                case 'getHoldCount':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockHoldCount(receiver);
                case 'newCondition':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.newCondition(receiver);
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'Condition')) {
            switch (methodName) {
                case 'await':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    yield* scheduler.conditionAwait(receiver);
                    return undefined;
                case 'signal':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    scheduler.conditionSignal(receiver);
                    return undefined;
                case 'signalAll':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    scheduler.conditionSignal(receiver, true);
                    return undefined;
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'CountDownLatch')) {
            return yield* callCountDownLatchGen(scheduler, receiver, methodName, args);
        }
        if (isConcurrentLibraryInstance(receiver, 'CyclicBarrier')) {
            return yield* callCyclicBarrierGen(scheduler, receiver, methodName, args, state);
        }
        if (isConcurrentLibraryInstance(receiver, 'Exchanger') && methodName === 'exchange') {
            requireConcurrentArity('Exchanger', methodName, args, 1);
            return yield* scheduler.exchange(receiver, args[0]);
        }
        if (isConcurrentLibraryInstance(receiver, 'FutureTask')) {
            return yield* callFutureTaskGen(scheduler, receiver, methodName, args, state);
        }
        if (isConcurrentLibraryInstance(receiver, 'ExecutorService')) {
            return yield* callExecutorServiceGen(scheduler, receiver, methodName, args, state);
        }
        const queueClassName = blockingQueueClassName(receiver);
        if (queueClassName) {
            return yield* callBlockingQueueGen(scheduler, receiver, queueClassName, methodName, args);
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
    return CONCURRENT_OPERATION_NOT_HANDLED;
}

const BLOCKING_QUEUE_CLASS_NAMES = new Set(['ArrayBlockingQueue', 'LinkedBlockingQueue', 'SynchronousQueue']);

function blockingQueueClassName(receiver) {
    if (!receiver || typeof receiver !== 'object' || receiver.__kind !== 'object') return null;
    const name = String(receiver.className ?? '');
    const simpleName = name.slice(name.lastIndexOf('.') + 1);
    return BLOCKING_QUEUE_CLASS_NAMES.has(simpleName) ? simpleName : null;
}

function* callCountDownLatchGen(scheduler, latch, methodName, args) {
    switch (methodName) {
        case 'await':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            yield* scheduler.latchAwait(latch);
            return undefined;
        case 'countDown':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            scheduler.latchCountDown(latch);
            return undefined;
        case 'getCount':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            return scheduler.latchCount(latch);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function* callCyclicBarrierGen(scheduler, barrier, methodName, args, state) {
    switch (methodName) {
        case 'await': {
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            const action = barrier.barrierAction;
            const runBarrierAction = action
                ? () => invokeObjectMethodGen(action, 'run', [], state)
                : null;
            return yield* scheduler.barrierAwait(barrier, runBarrierAction);
        }
        case 'reset':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            scheduler.barrierReset(barrier);
            return undefined;
        case 'getParties':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierParties(barrier);
        case 'getNumberWaiting':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierNumberWaiting(barrier);
        case 'isBroken':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierIsBroken(barrier);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

// ── FutureTask, ExecutorService and Thread targets ──────────────────────────

/** Runs a `Runnable` given to `new Thread(...)` or an executor; a FutureTask runs its task. */
function* runRunnableGen(target, state) {
    if (target === null || target === undefined) return undefined;
    if (isConcurrentLibraryInstance(target, 'FutureTask')) return yield* runFutureTaskGen(target, state);
    return yield* invokeObjectMethodGen(target, 'run', [], state);
}

/**
 * Runs a FutureTask once. As in Java, a Java exception thrown by the task is
 * kept for `get()` instead of ending the thread; an internal error is still
 * reported.
 */
function* runFutureTaskGen(future, state) {
    const scheduler = state.scheduler;
    if (!scheduler.futureTaskClaim(future)) return undefined;
    let outcome;
    try {
        if (future.usesCall) {
            outcome = { value: yield* invokeObjectMethodGen(future.task, 'call', [], state) };
        } else {
            yield* invokeObjectMethodGen(future.task, 'run', [], state);
            outcome = { value: future.result };
        }
    } catch (error) {
        const failure = normalizeBuiltinFailure(error);
        scheduler.futureTaskSettle(future, { error: failure });
        if (failure instanceof HamsterLanguageException) return undefined;
        throw failure;
    }
    scheduler.futureTaskSettle(future, outcome);
    return undefined;
}

/** Waits for the task; a failure comes back wrapped in `ExecutionException`, as in Java. */
function* futureTaskGetGen(scheduler, future) {
    yield* scheduler.futureTaskAwait(future);
    const { isCancelled, outcome } = scheduler.futureTaskStatus(future);
    if (isCancelled) throw new HamsterLanguageException(createExceptionValue('CancellationException'));
    if (!outcome.error) return outcome.value;
    if (!(outcome.error instanceof HamsterLanguageException)) throw outcome.error;
    throw new HamsterLanguageException(createExceptionValue(
        'ExecutionException', [outcome.error.message], outcome.error.value));
}

function* callFutureTaskGen(scheduler, future, methodName, args, state) {
    switch (methodName) {
        case 'run':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return yield* runFutureTaskGen(future, state);
        case 'get':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return yield* futureTaskGetGen(scheduler, future);
        case 'isDone':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return scheduler.futureTaskStatus(future).isDone;
        case 'isCancelled':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return scheduler.futureTaskStatus(future).isCancelled;
        case 'cancel':
            requireConcurrentArity('FutureTask', methodName, args, 1);
            return scheduler.futureTaskCancel(future, truthy(args[0]));
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function requireExecutorTask(task) {
    if (task === null || task === undefined) {
        throw queueException('NullPointerException', 'An executor cannot run a null task');
    }
    return task;
}

function* callExecutorServiceGen(scheduler, executor, methodName, args, state) {
    switch (methodName) {
        case 'execute':
            requireConcurrentArity('ExecutorService', methodName, args, 1);
            scheduler.executorExecute(executor, requireExecutorTask(args[0]), runRunnableGen);
            return undefined;
        case 'submit': {
            if (args.length !== 2) requireConcurrentArity('ExecutorService', methodName, args, 1);
            const task = requireExecutorTask(args[0]);
            // submit(Callable) keeps call()'s result; submit(Runnable[, result]) runs run().
            const isCallable = args.length === 1 && task.__className &&
                findMethod(state, task.__className, 'call', 0, false);
            const future = state.runtime.createObject('FutureTask',
                isCallable ? [task] : [task, args.length > 1 ? args[1] : null]);
            scheduler.executorExecute(executor, future, runRunnableGen);
            return future;
        }
        case 'shutdown':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            scheduler.executorShutdown(executor);
            return undefined;
        case 'shutdownNow': {
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            const pending = state.runtime.createObject('ArrayList', []);
            pending.values.push(...scheduler.executorShutdownNow(executor));
            return pending;
        }
        case 'isShutdown':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            return scheduler.executorIsShutdown(executor);
        case 'isTerminated':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            return scheduler.executorIsTerminated(executor);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function queueException(typeName, message) {
    const error = new Error(message);
    error.hamsterExceptionType = typeName;
    return error;
}

function* callBlockingQueueGen(scheduler, queue, className, methodName, args) {
    switch (methodName) {
        case 'put':
            requireConcurrentArity(className, methodName, args, 1);
            yield* scheduler.queuePut(queue, args[0]);
            return undefined;
        case 'take':
            requireConcurrentArity(className, methodName, args, 0);
            return yield* scheduler.queueTake(queue);
        case 'offer':
            requireConcurrentArity(className, methodName, args, 1);
            return scheduler.queueOffer(queue, args[0]);
        case 'add':
            requireConcurrentArity(className, methodName, args, 1);
            if (!scheduler.queueOffer(queue, args[0])) {
                throw queueException('IllegalStateException', 'Queue full');
            }
            return true;
        case 'poll':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queuePoll(queue);
        case 'remove': {
            requireConcurrentArity(className, methodName, args, 0);
            const head = scheduler.queuePoll(queue);
            if (head === null) throw queueException('NoSuchElementException', className + ' is empty');
            return head;
        }
        case 'peek':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queuePeek(queue);
        case 'element': {
            requireConcurrentArity(className, methodName, args, 0);
            const head = scheduler.queuePeek(queue);
            if (head === null) throw queueException('NoSuchElementException', className + ' is empty');
            return head;
        }
        case 'size':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueSize(queue);
        case 'isEmpty':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueSize(queue) === 0;
        case 'remainingCapacity':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueRemainingCapacity(queue);
        case 'clear':
            requireConcurrentArity(className, methodName, args, 0);
            scheduler.queueClear(queue);
            return undefined;
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function timerArgumentError(message) {
    const error = new Error(message);
    error.hamsterExceptionType = 'IllegalArgumentException';
    return error;
}

/**
 * Normalise the `schedule`/`scheduleAtFixedRate` overloads — `(task, delay)`,
 * `(task, Date)`, `(task, delay, period)`, `(task, Date, period)` — to an
 * absolute first execution time and a period (0 = run once).
 */
function timerScheduleArguments(methodName, args, nowMillis) {
    const isFixedRate = methodName === 'scheduleAtFixedRate';
    if (args.length !== 2 && args.length !== 3) {
        throw new Error('Timer.' + methodName + ' expects (task, delay or Date[, period])');
    }
    if (isFixedRate && args.length !== 3) {
        throw new Error('Timer.scheduleAtFixedRate expects (task, delay or Date, period)');
    }
    const [task, when, period] = args;
    if (!isLibraryInstance(task, 'TimerTask')) {
        throw new Error('Timer.' + methodName + ' expects a TimerTask');
    }
    let firstExecutionMillis;
    if (when && typeof when === 'object' && typeof when.__epochMillis === 'number') {
        if (when.__epochMillis < 0) throw timerArgumentError('Illegal execution time.');
        firstExecutionMillis = when.__epochMillis;
    } else {
        const delay = Number(when);
        if (!Number.isFinite(delay)) throw new Error('Timer.' + methodName + ' expects a delay or a Date');
        if (delay < 0) throw timerArgumentError('Negative delay.');
        firstExecutionMillis = nowMillis + Math.trunc(delay);
    }
    let periodMillis = 0;
    if (args.length === 3) {
        periodMillis = Math.trunc(Number(period));
        if (!(periodMillis > 0)) throw timerArgumentError('Non-positive period.');
    }
    return { task, firstExecutionMillis, periodMillis, isFixedRate };
}

/**
 * `java.util.Timer` and `TimerTask` members. Scheduling lives in the
 * scheduler because tasks run on their own cooperatively-scheduled thread
 * and wait on the simulation clock.
 */
function tryTimerOperation(receiver, methodName, args, state) {
    const isTimer = isLibraryInstance(receiver, 'Timer');
    const isTimerTask = isLibraryInstance(receiver, 'TimerTask');
    if (!isTimer && !isTimerTask) return TIMER_OPERATION_NOT_HANDLED;
    const scheduler = state.scheduler;
    if (!scheduler) throw new Error(receiver.className + '.' + methodName + ' needs the thread scheduler');

    try {
        if (isTimerTask) {
            if (methodName === 'cancel' && args.length === 0) return scheduler.cancelTimerTask(receiver);
            if (methodName === 'scheduledExecutionTime' && args.length === 0) {
                return scheduler.timerTaskScheduledExecutionTime(receiver);
            }
            return TIMER_OPERATION_NOT_HANDLED;
        }
        switch (methodName) {
            case 'schedule':
            case 'scheduleAtFixedRate': {
                const request = timerScheduleArguments(methodName, args, scheduler.currentTimeMillis());
                scheduler.scheduleTimerTask(
                    receiver, request.task, request.firstExecutionMillis, request.periodMillis, request.isFixedRate
                );
                return undefined;
            }
            case 'cancel':
                scheduler.cancelTimer(receiver);
                return undefined;
            case 'purge':
                return scheduler.purgeTimer(receiver);
            default:
                return TIMER_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

function* invokeInstanceMethodGen(receiver, methodName, args, state, callDepth, startClass, loc) {
    const method = findMethod(state, startClass, methodName, args.length, false);
    if (method) {
        yield { kind: 'call', name: method.name, loc: loc || null };
        return yield* invokeUserFunctionGen(
            method, args, state, callDepth + 1, receiver, method.owner
        );
    }
    const threadResult = yield* tryThreadOperationGen(receiver, methodName, args, state, loc);
    if (threadResult !== THREAD_OPERATION_NOT_HANDLED) return threadResult;

    const timerResult = tryTimerOperation(receiver, methodName, args, state);
    if (timerResult !== TIMER_OPERATION_NOT_HANDLED) return timerResult;

    // `super.add(x)` in a user subclass of a library collection lands here.
    const collectionResult = yield* tryCollectionMethodGen(receiver, methodName, args, state, callDepth, loc);
    if (collectionResult !== COLLECTION_METHOD_NOT_HANDLED) return collectionResult;

    // `super.getMessage()` in a user exception class lands here.
    if (receiver?.__kind === 'exception' ||
        (receiver?.__className && exceptionMatchesType(receiver, 'Throwable', state))) {
        return invokeExceptionMethod(receiver, methodName, args);
    }

    if (isHamsterInstruction(methodName)) {
        yield { kind: 'instruction', name: methodName, loc: loc || null };
    }
    if (typeof state.runtime.callMethod === 'function') {
        while (true) {
            try {
                return state.runtime.callMethod(receiver, methodName, args, state.functions);
            } catch (error) {
                if (error instanceof RunnerPause) {
                    yield { kind: 'needsInput', message: error.message };
                    continue;
                }
                throw normalizeBuiltinFailure(error);
            }
        }
    }
    throw new Error('Unknown method: ' + methodName);
}

function stringifyReceiver(receiver) {
    if (receiver && typeof receiver === 'object' && typeof receiver.__className === 'string') {
        return receiver.__className;
    }
    if (typeof receiver === 'string') {
        return receiver;
    }
    return 'object';
}

function resolveCalleeName(calleeNode) {
    if (!calleeNode) {
        return null;
    }
    if (typeof calleeNode === 'string') {
        return calleeNode;
    }
    if (calleeNode.type === ASTNodeType.Identifier) {
        return calleeNode.name;
    }
    if (calleeNode.type === ASTNodeType.MemberExpression) {
        const objectName = resolveCalleeName(calleeNode.object);
        if (!objectName) return null;
        return objectName + '.' + calleeNode.property;
    }
    return null;
}
