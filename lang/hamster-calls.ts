/**
 * Method calls: built-in hamster commands, top-level and user methods,
 * `receiver.m()`, `super.m()`, and the one library dispatch path both reach
 * (`dispatchLibraryMethodGen`), with terminal-input retries for runtime
 * adapter calls. The runner passes its evaluators to `createCalls`, so this
 * module does not import the runner.
 */
import {
    ASTNodeType, type CallExpression, type FunctionDeclaration, type SourceLocation,
} from './hamster-parser.ts';
import {
    exceptionMatchesType,
    invokeExceptionMethod,
    javaException,
    normalizeBuiltinFailure,
    nullPointerException,
} from './hamster-exceptions.ts';
import {
    CONCURRENT_OPERATION_NOT_HANDLED,
    THREAD_OPERATION_NOT_HANDLED,
    TIMER_OPERATION_NOT_HANDLED,
    tryConcurrentOperationGen,
    tryThreadOperationGen,
    tryThreadStaticGen,
    tryTimerOperation,
} from './hamster-concurrency.js';
import {
    acceptsArgumentCount,
    bindArguments,
    classHasLibraryBase,
    classHasNativeHamsterBase,
    classLiteralFor,
    findMethod,
    invokeEnumMethod,
    invokeEnumStaticMethod,
    runtimeTypeName,
    selectByArity,
    type EnumConstant,
} from './hamster-classes.ts';
import { COLLECTION_METHOD_NOT_HANDLED, tryCollectionMethodGen } from './hamster-collections.ts';
import { recordErrorStack, ReturnSignal, RunnerPause } from './hamster-signals.ts';
import { convertForDeclaredType, defaultValueForType } from './hamster-values.ts';
import {
    currentClassName,
    getVariable,
    resolveCalleeName,
    tryGetVariable,
    type RuntimeObject,
} from './hamster-scopes.ts';
import type { ExceptionValue } from './hamster-exceptions.ts';
import type { Interpreter, ProgramState, RunnerGenerator, ThreadState } from './hamster-state.ts';
// ---------------------------------------------------------------------------
// Hamster instructions that constitute breakpoints (mode A1/B).
// One step = one hamster instruction.  Everything else executes invisibly.
// ---------------------------------------------------------------------------
const HAMSTER_INSTRUCTIONS = new Set<string>([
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

function isHamsterInstruction(name: string): boolean {
    return HAMSTER_INSTRUCTIONS.has(name);
}

const KNOWN_BUILTINS = new Set<string>([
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

function isKnownBuiltinName(name: string): boolean {
    if (KNOWN_BUILTINS.has(name)) return true;
    if (name === 'Math.random') return true;
    return false;
}

function topLevelFunctions(state: ProgramState, name: string): FunctionDeclaration[] {
    return (state.functions.get(name) || []).filter(candidate => candidate.body && !candidate.owner);
}

function hasTopLevelFunction(state: ProgramState, name: string): boolean {
    return topLevelFunctions(state, name).length > 0;
}

/**
 * Calls the runtime adapter. When it throws `RunnerPause` because the program
 * needs terminal input, yields `needsInput` and retries once resumed; any other
 * failure tagged with `hamsterExceptionType` becomes a catchable Java exception.
 */
function* callRuntimeWithInputGen<Result>(call: () => Result): RunnerGenerator<Result> {
    while (true) {
        try {
            return call();
        } catch (error) {
            if (error instanceof RunnerPause) {
                yield { kind: 'needsInput', message: error.message };
                continue;
            }
            throw normalizeBuiltinFailure(error);
        }
    }
}

function synchronizedMethodLock(
    fn: FunctionDeclaration,
    state: ThreadState,
    receiver: unknown,
    className: string | null | undefined
): unknown {
    if (!state.scheduler) return null;
    if (!(fn.modifiers || []).includes('synchronized')) return null;
    if (receiver != null) return receiver;
    const owner = className || fn.owner;
    return owner ? classLiteralFor(state, owner) : null;
}

function stringifyReceiver(receiver: unknown): string {
    if (receiver && typeof receiver === 'object' && typeof (receiver as RuntimeObject).__className === 'string') {
        return (receiver as RuntimeObject).__className as string;
    }
    if (typeof receiver === 'string') {
        return receiver;
    }
    return 'object';
}

export function createCalls(interpreter: Interpreter) {
    const { evalExpressionGen, executeStatementGen, initializeClassGen } = interpreter;

    // ---------------------------------------------------------------------------
    // Call expression generator – handles builtin + user function dispatch.
    // Yields { kind:'instruction', name } after every hamster instruction,
    // and { kind:'needsInput', message } when RunnerPause is caught.
    // ---------------------------------------------------------------------------
    function* evalCallExpressionGen(node: CallExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
        // ── Member call: receiver.method(args) ──────────────────────────────
        if (node.callee?.type === ASTNodeType.MemberExpression) {
            const methodName = node.callee.property;
            const args: unknown[] = [];
            for (const arg of node.arguments) {
                args.push(yield* evalExpressionGen(arg, state, callDepth));
            }

            if (node.callee.object?.type === ASTNodeType.SuperExpression) {
                const receiver = getVariable(state, 'this');
                const currentClass = currentClassName(state);
                // Outside a class the name is null, which the map simply does not contain.
                const superClass = state.classes.get(currentClass!)?.superClass;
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

            // Any Java value; only property reads happen before dispatch, which are safe on primitives too.
            const receiver = (yield* evalExpressionGen(node.callee.object, state, callDepth)) as RuntimeObject | null | undefined;
            if (receiver === null) throw nullPointerException('Cannot invoke ' + methodName + '()');

            // Compatibility: static class calls → user functions
            if (receiver && receiver.__kind === 'class') {
                const fn = findMethod(state, receiver.name, methodName, args.length, true);
                if (fn) {
                    // A method found on a class always names its owner.
                    yield* initializeClassGen(state, fn.owner!, callDepth, node.loc);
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

            return yield* dispatchLibraryMethodGen(receiver, methodName, args, state, callDepth, node.loc);
        }

        // ── Non-member call: func(args) ─────────────────────────────────────
        const args: unknown[] = [];
        for (const arg of node.arguments) {
            args.push(yield* evalExpressionGen(arg, state, callDepth));
        }
        const calleeName = resolveCalleeName(node.callee);
        if (!calleeName) {
            throw new Error('Unsupported call expression callee');
        }

        const receiver = tryGetVariable(state, 'this') as RuntimeObject | undefined;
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
            // An inherited library method, such as `availablePermits()` in a Semaphore subclass.
            // Built-in functions like `schreib` and the program's own top-level functions keep their meaning.
            if (receiver && !isKnownBuiltinName(calleeName) && !hasTopLevelFunction(state, calleeName) &&
                classHasLibraryBase(state, activeClass)) {
                return yield* invokeInstanceMethodGen(
                    receiver, calleeName, args, state, callDepth, activeClass, node.loc
                );
            }
        }

        // User-defined function takes priority
        const candidates = topLevelFunctions(state, calleeName);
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

        return yield* callRuntimeWithInputGen(() => state.runtime.callBuiltin(calleeName, args, state.functions));
    }

    // ---------------------------------------------------------------------------
    // User function invocation – transparent; each internal hamster instruction
    // produces its own yield (matching mode A1/B compound-step behaviour).
    // ---------------------------------------------------------------------------
    function* invokeUserFunctionGen(
        fn: FunctionDeclaration,
        args: unknown[],
        state: ThreadState,
        callDepth: number,
        receiver: unknown = null,
        className: string | null | undefined = null
    ): RunnerGenerator<unknown> {
        if (callDepth > 256) {
            throw javaException('StackOverflowError', 'Maximum function call depth exceeded');
        }
        if (!acceptsArgumentCount(fn, args.length)) {
            throw new Error('Function ' + fn.name + ' expects ' + fn.parameters.length + ' arguments but got ' + args.length);
        }

        const functionScope = new Map<string, unknown>();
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
        // A lock is only chosen when a scheduler is attached.
        const lock = synchronizedMethodLock(fn, state, receiver, className);
        if (lock) yield* state.scheduler!.enterMonitor(lock);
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
            if (lock) state.scheduler!.exitMonitor(lock);
            state.scopes.pop();
            state.frames.pop();
        }
    }

    function* invokeInstanceMethodGen(
        receiver: unknown,
        methodName: string,
        args: unknown[],
        state: ThreadState,
        callDepth: number,
        startClass: string | null | undefined,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<unknown> {
        const method = findMethod(state, startClass, methodName, args.length, false);
        if (method) {
            yield { kind: 'call', name: method.name, loc: loc || null };
            return yield* invokeUserFunctionGen(
                method, args, state, callDepth + 1, receiver, method.owner
            );
        }
        return yield* dispatchLibraryMethodGen(receiver, methodName, args, state, callDepth, loc);
    }

    /**
     * Calls a method that no user class declares: library objects (threads,
     * java.util.concurrent, timers, collections), enums, exceptions, `getClass()`,
     * and finally the runtime adapter. Both `receiver.method()` and `super.method()`
     * end here, so they reach the same methods.
     */
    function* dispatchLibraryMethodGen(
        receiver: unknown,
        methodName: string,
        args: unknown[],
        state: ThreadState,
        callDepth: number,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<unknown> {
        if (methodName === 'getClass' && args.length === 0 && runtimeTypeName(receiver)) {
            // Checked just above.
            return classLiteralFor(state, runtimeTypeName(receiver)!);
        }

        // Any Java value; the checks below only read properties, which are safe on primitives too.
        const object = receiver as RuntimeObject | null | undefined;
        if (object?.__kind === 'class' && object.name === 'Thread') {
            const staticResult = yield* tryThreadStaticGen(methodName, args, state);
            if (staticResult !== THREAD_OPERATION_NOT_HANDLED) return staticResult;
        }

        const threadResult = yield* tryThreadOperationGen(receiver, methodName, args, state, loc);
        if (threadResult !== THREAD_OPERATION_NOT_HANDLED) return threadResult;

        const concurrentResult = yield* tryConcurrentOperationGen(receiver, methodName, args, state);
        if (concurrentResult !== CONCURRENT_OPERATION_NOT_HANDLED) return concurrentResult;

        const timerResult = tryTimerOperation(receiver, methodName, args, state);
        if (timerResult !== TIMER_OPERATION_NOT_HANDLED) return timerResult;

        const collectionResult = yield* tryCollectionMethodGen(
            receiver, methodName, args, { state, callDepth, loc, invokeInstanceMethodGen }
        );
        if (collectionResult !== COLLECTION_METHOD_NOT_HANDLED) return collectionResult;

        if (object?.__kind === 'enum') {
            return invokeEnumMethod(receiver as EnumConstant, methodName, args);
        }
        // Class references always carry their name.
        if (object?.__kind === 'class' && state.classes.get(object.name!)?.isEnum) {
            return invokeEnumStaticMethod(state, object.name!, methodName, args);
        }

        if (object?.__kind === 'exception' ||
            (object?.__className && exceptionMatchesType(receiver, 'Throwable', state))) {
            return invokeExceptionMethod(receiver as ExceptionValue, methodName, args);
        }

        // Stop before executing a hamster instruction so the debugger can
        // highlight the line that is *about to* run.
        if (isHamsterInstruction(methodName)) {
            yield { kind: 'instruction', name: methodName, loc: loc || null };
        }

        return yield* callRuntimeWithInputGen(() => {
            if (typeof state.runtime.callMethod === 'function') {
                return state.runtime.callMethod(receiver, methodName, args, state.functions);
            }
            const fallbackName = stringifyReceiver(receiver) + '.' + methodName;
            return state.runtime.callBuiltin(fallbackName, args, state.functions);
        });
    }

    return { evalCallExpressionGen, invokeUserFunctionGen, invokeInstanceMethodGen };
}
