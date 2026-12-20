/**
 * Creating objects and initializing classes: `new` for classes and arrays,
 * constructor chaining through `this(...)`/`super(...)`, field initializers,
 * and static initialization on first use. The runner passes its evaluators to
 * `createConstruction`, so this module does not import the runner.
 */
import {
    ASTNodeType, type ClassLikeDeclaration, type ConstructorDeclaration, type NewExpression,
    type SourceLocation,
} from './hamster-ast.ts';
import {
    BUILTIN_EXCEPTION_SUPERTYPES,
    createExceptionValue,
    javaException,
    normalizeBuiltinFailure,
} from './hamster-exceptions.ts';
import {
    bindArguments,
    getConstructorChainingCall,
    isHamsterCreation,
    selectByArity,
    simpleTypeName,
} from './hamster-classes.ts';
import { isDebuggerEvaluation } from './hamster-evaluation.ts';
import { recordErrorStack, ReturnSignal } from './hamster-signals.ts';
import {
    convertForDeclaredType,
    createNestedArray,
    defaultValueForType,
    toArrayLength,
} from './hamster-values.ts';
import { resolveCalleeName } from './hamster-scopes.ts';
import type { JavaObject, UserInstanceMembers } from './hamster-java-value.ts';
import { createFieldTable } from './hamster-java-value.ts';
import type {
    ClassInitializer, Interpreter, RunnerGenerator, ThreadState,
} from './hamster-state.ts';

/**
 * An instance of a user class as `new` creates it. Extending a library class
 * or `Hamster` copies that object's members, and its kind, onto it.
 */
export interface UserObject extends UserInstanceMembers {
    __kind: 'object';
    /** Set when the class extends a built-in exception. */
    message?: string | null;
    cause?: unknown;
}

export function createConstruction(interpreter: Pick<Interpreter, 'evalExpressionGen' | 'executeStatementGen'>) {
    const { evalExpressionGen, executeStatementGen } = interpreter;

    function* initializeClassGen(
        state: ThreadState,
        className: string,
        callDepth: number,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<void> {
        const declaration = state.program.classes.get(className);
        if (!declaration) return;
        // Every declared class has an initialization record from program start.
        const initialization = state.program.classInitialization.get(className)!;
        if (initialization.status === 'initialized' || initialization.status === 'initializing') return;
        if (initialization.status === 'failed') throw initialization.error;
        if (isDebuggerEvaluation(state)) {
            // Initialization status is shared with the live program, and static initializers may have side effects.
            throw new Error(`Debugger evaluation cannot initialize class ${className} before the program uses it`);
        }

        initialization.status = 'initializing';
        try {
            if (declaration.superClass && state.program.classes.has(declaration.superClass)) {
                yield* initializeClassGen(state, declaration.superClass, callDepth + 1, loc);
            }
            for (const initializer of state.program.staticInitializersByClass.get(className) || []) {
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
                        // Static field initializers are only recorded for fields that have an initializer.
                        state.program.staticFields.get(className)!.set(
                            initializer.field.name,
                            convertForDeclaredType(
                                initializer.field.varType,
                                yield* evalExpressionGen(initializer.field.initializer!, state, callDepth + 1)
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

    function* evalNewExpressionGen(node: NewExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
        if (node.dimensions && node.dimensions.length > 0) {
            return yield* evalArrayCreationGen(node, state, callDepth);
        }

        const args: unknown[] = [];
        for (const arg of (node.arguments || [])) {
            args.push(yield* evalExpressionGen(arg, state, callDepth));
        }
        // Packages aren't modelled: `new pkg.Type()` and `new Outer.Inner()` resolve by simple name.
        const className = simpleTypeName(resolveCalleeName(node.callee) || 'Object');
        if (state.program.classes.has(className)) {
            yield* initializeClassGen(state, className, callDepth, node.loc);
            return yield* instantiateClassGen(className, args, state, callDepth, node.loc);
        }
        if (BUILTIN_EXCEPTION_SUPERTYPES.has(className)) {
            return createExceptionValue(className, args);
        }
        if (typeof state.program.runtime.createObject === 'function') {
            // Hamster constructor is a breakpoint (CreateInstruction).
            // Yield BEFORE constructing so the debugger highlights the line
            // that is *about to* run.
            if (isHamsterCreation(className, args)) {
                yield { kind: 'instruction', name: 'createHamster', loc: node.loc || null };
            }
            try {
                return state.program.runtime.createObject(className, args, state.program.functions);
            } catch (e) {
                throw normalizeBuiltinFailure(e);
            }
        }
        const placeholder: JavaObject = { __kind: 'object', __className: className, fields: createFieldTable() };
        return placeholder;
    }

    /**
     * `new T[a][b][]` allocates nested arrays for every sized dimension. Leaves
     * get T's Java default (0/false/null), except when trailing dimensions are
     * left unsized: then the innermost sized level holds null sub-array slots.
     */
    function* evalArrayCreationGen(node: NewExpression, state: ThreadState, callDepth: number): RunnerGenerator<unknown> {
        if (node.initializer) {
            return yield* evalExpressionGen(node.initializer, state, callDepth);
        }
        const lengths: number[] = [];
        for (const dimension of node.dimensions) {
            if (dimension == null) break;
            lengths.push(toArrayLength(yield* evalExpressionGen(dimension, state, callDepth)));
        }
        if (lengths.length === 0) return [];
        const hasUnsizedDimensions = lengths.length < node.dimensions.length;
        const leafValue = hasUnsizedDimensions ? null : defaultValueForType(resolveCalleeName(node.callee));
        return createNestedArray(lengths, leafValue);
    }

    function* instantiateClassGen(
        className: string,
        args: unknown[],
        state: ThreadState,
        callDepth: number,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<UserObject> {
        const declaration = state.program.classes.get(className);
        if (!declaration || declaration.type !== ASTNodeType.ClassDecl) {
            throw new Error('Cannot instantiate unknown or non-class type ' + className);
        }
        if (declaration.isEnum) {
            throw new Error('Cannot instantiate enum ' + className);
        }
        if ((declaration.modifiers || []).includes('abstract')) {
            throw new Error('Cannot instantiate abstract class ' + className);
        }
        const receiver: UserObject = {
            __kind: 'object',
            __className: className,
            fields: createFieldTable(),
            __fieldScopes: createFieldTable<Record<string, unknown>>(),
        };
        const constructor = selectByArity(declaration.constructors || [], args.length);
        if (!constructor && ((declaration.constructors || []).length > 0 || args.length > 0)) {
            throw new Error('No matching constructor for ' + className + '(' + args.length + ' arguments)');
        }
        yield* invokeConstructorGen(declaration, constructor, args, receiver, state, callDepth + 1, loc);
        return receiver;
    }

    function* invokeConstructorGen(
        declaration: ClassLikeDeclaration,
        constructor: ConstructorDeclaration | null,
        args: unknown[],
        receiver: UserObject,
        state: ThreadState,
        callDepth: number,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<void> {
        if (callDepth > 256) {
            throw javaException('StackOverflowError', 'Maximum constructor call depth exceeded');
        }
        const constructorScope = new Map<string, unknown>([['this', receiver]]);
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
                const chainedArgs: unknown[] = [];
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
                const superArgs: unknown[] = [];
                if (chainingCall?.kind === 'super') {
                    for (const argument of chainingCall.arguments) {
                        superArgs.push(yield* evalExpressionGen(argument, state, callDepth));
                    }
                }
                yield* initializeSuperclassGen(
                    declaration, superArgs, receiver, state, callDepth + 1, chainingCall?.loc || loc
                );
                const declaredFields = createFieldTable();
                receiver.__fieldScopes[declaration.name] = declaredFields;
                const instanceInitializers: ClassInitializer[] = [
                    ...(declaration.fields || [])
                        .filter(field => !(field.modifiers || []).includes('static'))
                        // The parser numbers every field of a class body.
                        .map(field => ({ kind: 'field' as const, order: field.order!, field })),
                    ...(declaration.initializerBlocks || [])
                        .filter(initializer => !initializer.isStatic)
                        .map(initializer => ({
                            kind: 'block' as const,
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

    function* initializeSuperclassGen(
        declaration: ClassLikeDeclaration,
        args: unknown[],
        receiver: UserObject,
        state: ThreadState,
        callDepth: number,
        loc: SourceLocation | null | undefined
    ): RunnerGenerator<void> {
        if (!declaration.superClass || declaration.superClass === 'Object') {
            return;
        }
        const superDeclaration = state.program.classes.get(declaration.superClass);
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
        if (typeof state.program.runtime.createObject !== 'function') {
            throw new Error('Unknown superclass ' + declaration.superClass);
        }
        if (isHamsterCreation(declaration.superClass, args)) {
            yield { kind: 'instruction', name: 'createHamster', loc: loc || declaration.loc || null };
        }
        let nativeObject: unknown;
        try {
            nativeObject = state.program.runtime.createObject(declaration.superClass, args, state.program.functions);
        } catch (e) {
            throw normalizeBuiltinFailure(e);
        }
        Object.assign(receiver, nativeObject, {
            __className: receiver.__className,
            fields: receiver.fields,
        });
    }

    return { initializeClassGen, instantiateClassGen, evalNewExpressionGen };
}
