/**
 * Method calls: built-in hamster commands, top-level and user methods,
 * `receiver.m()`, `super.m()`, and the one library dispatch path both reach
 * (`dispatchLibraryMethodGen`), with terminal-input retries for runtime
 * adapter calls. The runner passes its evaluators to `createCalls`, so this
 * module does not import the runner.
 */
import { ASTNodeType } from './hamster-parser.ts';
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
} from './hamster-classes.js';
import { COLLECTION_METHOD_NOT_HANDLED, tryCollectionMethodGen } from './hamster-collections.js';
import { recordErrorStack, ReturnSignal, RunnerPause } from './hamster-signals.ts';
import { convertForDeclaredType, defaultValueForType } from './hamster-values.ts';
import {
    currentClassName,
    getVariable,
    resolveCalleeName,
    tryGetVariable,
} from './hamster-scopes.ts';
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

function topLevelFunctions(state, name) {
    return (state.functions.get(name) || []).filter(candidate => candidate.body && !candidate.owner);
}

function hasTopLevelFunction(state, name) {
    return topLevelFunctions(state, name).length > 0;
}

/**
 * Calls the runtime adapter. When it throws `RunnerPause` because the program
 * needs terminal input, yields `needsInput` and retries once resumed; any other
 * failure tagged with `hamsterExceptionType` becomes a catchable Java exception.
 */
function* callRuntimeWithInputGen(call) {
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

function synchronizedMethodLock(fn, state, receiver, className) {
    if (!state.scheduler) return null;
    if (!(fn.modifiers || []).includes('synchronized')) return null;
    if (receiver != null) return receiver;
    const owner = className || fn.owner;
    return owner ? classLiteralFor(state, owner) : null;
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

/**
 * @param {object} interpreter the runner's `{ evalExpressionGen, executeStatementGen, initializeClassGen }`
 */
export function createCalls(interpreter) {
    const { evalExpressionGen, executeStatementGen, initializeClassGen } = interpreter;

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

            return yield* dispatchLibraryMethodGen(receiver, methodName, args, state, callDepth, node.loc);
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

        const receiver = /** @type {import('./hamster-scopes.ts').RuntimeObject | undefined} */ (
            tryGetVariable(state, 'this'));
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

    function* invokeInstanceMethodGen(receiver, methodName, args, state, callDepth, startClass, loc) {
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
    function* dispatchLibraryMethodGen(receiver, methodName, args, state, callDepth, loc) {
        if (methodName === 'getClass' && args.length === 0 && runtimeTypeName(receiver)) {
            return classLiteralFor(state, runtimeTypeName(receiver));
        }

        if (receiver?.__kind === 'class' && receiver.name === 'Thread') {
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
