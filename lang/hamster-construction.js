/**
 * Creating objects and initializing classes: `new` for classes and arrays,
 * constructor chaining through `this(...)`/`super(...)`, field initializers,
 * and static initialization on first use. The runner passes its evaluators to
 * `createConstruction`, so this module does not import the runner.
 */
import { ASTNodeType } from './hamster-parser.js';
import {
    BUILTIN_EXCEPTION_SUPERTYPES,
    createExceptionValue,
    javaException,
    normalizeBuiltinFailure,
} from './hamster-exceptions.js';
import {
    bindArguments,
    getConstructorChainingCall,
    isHamsterCreation,
    selectByArity,
    simpleTypeName,
} from './hamster-classes.js';
import { isDebuggerEvaluation } from './hamster-evaluation.js';
import { recordErrorStack, ReturnSignal } from './hamster-signals.js';
import {
    convertForDeclaredType,
    createNestedArray,
    defaultValueForType,
    toArrayLength,
} from './hamster-values.js';
import { resolveCalleeName } from './hamster-scopes.js';
/**
 * @param {object} interpreter the runner's `{ evalExpressionGen, executeStatementGen }`
 */
export function createConstruction(interpreter) {
    const { evalExpressionGen, executeStatementGen } = interpreter;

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

    return { initializeClassGen, instantiateClassGen, evalNewExpressionGen };
}
