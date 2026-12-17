/**
 * The class model: what the program's class declarations say, without running
 * any of their code. Finding methods and fields along the superclass chain,
 * choosing an overload by argument count, subtype checks for `instanceof`,
 * casts and `catch`, class literals, and enum constants.
 *
 * Running constructors and static initializers executes user code, so that
 * stays in the runner, which imports this module.
 */
import { ASTNodeType } from './hamster-parser.js';
import { BUILTIN_EXCEPTION_SUPERTYPES, javaException } from './hamster-exceptions.js';

// ── Declarations ────────────────────────────────────────────────────────────

const NATIVE_HAMSTER_CLASS = 'Hamster';

export function flattenClassDeclarations(declarations) {
    const result = [];
    for (const declaration of declarations) {
        result.push(declaration);
        result.push(...flattenClassDeclarations(declaration.nestedClasses || []));
    }
    return result;
}

export function selectMainFunction(candidates) {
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

// ── Method lookup and argument binding ──────────────────────────────────────

function isVarargsCallable(callable) {
    const parameters = callable.parameters || [];
    return parameters.length > 0 && parameters[parameters.length - 1].isVarargs === true;
}

export function acceptsArgumentCount(callable, count) {
    const parameterCount = (callable.parameters || []).length;
    return isVarargsCallable(callable) ? count >= parameterCount - 1 : count === parameterCount;
}

/** Like Java, an exact-arity candidate wins over one that needs varargs packing. */
export function selectByArity(candidates, count) {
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
export function bindArguments(parameters, args) {
    if (!parameters[parameters.length - 1]?.isVarargs) return args;
    const fixedCount = parameters.length - 1;
    const varargsValue = args[fixedCount];
    const passesArrayDirectly = args.length === parameters.length &&
        (Array.isArray(varargsValue) || varargsValue === null);
    return passesArrayDirectly ? args : [...args.slice(0, fixedCount), args.slice(fixedCount)];
}

export function findMethod(state, className, methodName, argumentCount, requireStatic) {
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

// ── Fields ──────────────────────────────────────────────────────────────────

export function findStaticFieldOwner(state, className, fieldName) {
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

export function findInstanceFieldOwner(state, className, fieldName) {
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

/**
 * Whether the class inherits from a type the program does not declare, such as
 * `Semaphore`, `ArrayList`, `Thread`, `Hamster` or an exception, so it may have
 * methods no user class declares.
 */
export function classHasLibraryBase(state, className) {
    let current = className;
    const visited = new Set();
    while (current && !visited.has(current)) {
        visited.add(current);
        const superClass = state.classes.get(current)?.superClass;
        if (superClass && superClass !== 'Object' && !state.classes.has(superClass)) return true;
        current = superClass;
    }
    return false;
}

export function classHasNativeHamsterBase(state, className) {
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

// ── Constructors ────────────────────────────────────────────────────────────

export function isHamsterCreation(className, args) {
    return className.endsWith('Hamster') && (args.length >= 4 ||
        (args.length === 1 && args[0]?.__kind === 'hamster' && args[0].id !== null));
}

export function getConstructorChainingCall(statement) {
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

// ── Types ───────────────────────────────────────────────────────────────────

export function classLiteralFor(state, name) {
    let literal = state.classLiterals.get(name);
    if (!literal) {
        literal = Object.freeze({ __kind: 'classLiteral', name, toString: () => 'class ' + name });
        state.classLiterals.set(name, literal);
    }
    return literal;
}

export function simpleTypeName(typeName) {
    return typeName.slice(typeName.lastIndexOf('.') + 1);
}

/** Type name of a runner/runtime object value, or null for primitives, arrays, and class references. */
export function runtimeTypeName(value) {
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
export function isKnownReferenceType(state, typeName) {
    return state.classes.has(typeName) ||
        BUILTIN_EXCEPTION_SUPERTYPES.has(typeName) ||
        typeName === NATIVE_HAMSTER_CLASS;
}

export function isAssignableToType(state, typeName, targetType) {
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

export function isInstanceOf(value, node, state) {
    if (value == null) return false;
    if (node.arrayDimensions > 0) return Array.isArray(value);
    const targetType = simpleTypeName(node.targetType);
    if (targetType === 'Object') return true;
    if (typeof value === 'string') return targetType === 'String';
    const valueType = runtimeTypeName(value);
    return valueType !== null && isAssignableToType(state, valueType, targetType);
}

// ── Enums ───────────────────────────────────────────────────────────────────

/** Frozen singleton per constant; `toString` makes string concatenation print the name, as in Java. */
export function createEnumConstants(declaration) {
    return declaration.enumConstants.map((name, ordinal) => Object.freeze({
        __kind: 'enum',
        __className: declaration.name,
        name,
        ordinal,
        toString: () => name,
    }));
}

export function enumConstantNamed(state, enumName, constantName) {
    const constant = state.enumConstants.get(enumName).find(candidate => candidate.name === constantName);
    if (!constant) {
        throw new Error('No enum constant ' + enumName + '.' + constantName);
    }
    return constant;
}

export function invokeEnumMethod(constant, methodName, args) {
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

export function invokeEnumStaticMethod(state, enumName, methodName, args) {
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
