/**
 * The class model: what the program's class declarations say, without running
 * any of their code. Finding methods and fields along the superclass chain,
 * choosing an overload by argument count, subtype checks for `instanceof`,
 * casts and `catch`, class literals, and enum constants.
 *
 * Running constructors and static initializers executes user code, so that
 * stays in the runner, which imports this module.
 */
import {
    ASTNodeType, type ClassDeclaration, type ClassLikeDeclaration, type ConstructorDeclaration,
    type Expression, type FunctionDeclaration, type InstanceofExpression, type Parameter,
    type SourceLocation, type Statement,
} from './hamster-parser.ts';
import { BUILTIN_EXCEPTION_SUPERTYPES, javaException } from './hamster-exceptions.ts';
import type { RuntimeObject } from './hamster-scopes.ts';
import type { ClassLiteralValue, ProgramState } from './hamster-state.ts';

/** A frozen singleton per enum constant. */
export interface EnumConstant {
    readonly __kind: 'enum';
    readonly __className: string;
    readonly name: string;
    readonly ordinal: number;
    toString(): string;
}

/** A method or constructor: what overload choice and argument binding read. */
type Callable = FunctionDeclaration | ConstructorDeclaration;

/** `this(...)` or `super(...)` as a constructor's first statement. */
export interface ConstructorChainingCall {
    kind: 'this' | 'super';
    arguments: Expression[];
    loc: SourceLocation;
}

// ── Declarations ────────────────────────────────────────────────────────────

const NATIVE_HAMSTER_CLASS = 'Hamster';

export function flattenClassDeclarations(declarations: ClassLikeDeclaration[]): ClassLikeDeclaration[] {
    const result: ClassLikeDeclaration[] = [];
    for (const declaration of declarations) {
        result.push(declaration);
        result.push(...flattenClassDeclarations(declaration.nestedClasses || []));
    }
    return result;
}

export function selectMainFunction(candidates: FunctionDeclaration[]): FunctionDeclaration {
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

function isVarargsCallable(callable: Callable): boolean {
    const parameters = callable.parameters || [];
    return parameters.length > 0 && parameters[parameters.length - 1].isVarargs === true;
}

export function acceptsArgumentCount(callable: Callable, count: number): boolean {
    const parameterCount = (callable.parameters || []).length;
    return isVarargsCallable(callable) ? count >= parameterCount - 1 : count === parameterCount;
}

/** Like Java, an exact-arity candidate wins over one that needs varargs packing. */
export function selectByArity<Candidate extends Callable>(candidates: Candidate[], count: number): Candidate | null {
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
export function bindArguments(parameters: Parameter[], args: unknown[]): unknown[] {
    if (!parameters[parameters.length - 1]?.isVarargs) return args;
    const fixedCount = parameters.length - 1;
    const varargsValue = args[fixedCount];
    const passesArrayDirectly = args.length === parameters.length &&
        (Array.isArray(varargsValue) || varargsValue === null);
    return passesArrayDirectly ? args : [...args.slice(0, fixedCount), args.slice(fixedCount)];
}

export function findMethod(
    state: ProgramState,
    className: string | null | undefined,
    methodName: string,
    argumentCount: number,
    requireStatic: boolean
): FunctionDeclaration | null {
    let current = className;
    const visited = new Set<string>();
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

export function findStaticFieldOwner(
    state: ProgramState,
    className: string | null | undefined,
    fieldName: string
): string | null {
    let current = className;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
        visited.add(current);
        if (state.staticFields.get(current)?.has(fieldName)) {
            return current;
        }
        current = state.classes.get(current)?.superClass;
    }
    return null;
}

export function findInstanceFieldOwner(
    state: ProgramState,
    className: string | null | undefined,
    fieldName: string
): string | null {
    let current = className;
    const visited = new Set<string>();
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
export function classHasLibraryBase(state: ProgramState, className: string): boolean {
    let current: string | null | undefined = className;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
        visited.add(current);
        const superClass: string | null | undefined = state.classes.get(current)?.superClass;
        if (superClass && superClass !== 'Object' && !state.classes.has(superClass)) return true;
        current = superClass;
    }
    return false;
}

export function classHasNativeHamsterBase(state: ProgramState, className: string): boolean {
    let current: string | null | undefined = className;
    const visited = new Set<string>();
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

export function isHamsterCreation(className: string, args: unknown[]): boolean {
    const first = args[0] as RuntimeObject | null | undefined;
    return className.endsWith('Hamster') && (args.length >= 4 ||
        (args.length === 1 && first?.__kind === 'hamster' && first.id !== null));
}

export function getConstructorChainingCall(statement: Statement | undefined): ConstructorChainingCall | null {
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

export function classLiteralFor(state: ProgramState, name: string): ClassLiteralValue {
    let literal = state.classLiterals.get(name);
    if (!literal) {
        literal = Object.freeze({ __kind: 'classLiteral' as const, name, toString: () => 'class ' + name });
        state.classLiterals.set(name, literal);
    }
    return literal;
}

export function simpleTypeName(typeName: string): string {
    return typeName.slice(typeName.lastIndexOf('.') + 1);
}

/** Type name of a runner/runtime object value, or null for primitives, arrays, and class references. */
export function runtimeTypeName(value: unknown): string | null {
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    // Callers rule out null, which would fail on the first property read.
    const object = value as RuntimeObject;
    if (typeof object.__className === 'string') return object.__className;
    if (object.__kind === 'hamster') return (object.className as string) || 'Hamster';
    return null;
}

/**
 * Only types whose hierarchy the runner fully knows are checked; casts to
 * anything else (e.g. `Integer`, library types) pass through unchanged
 * rather than failing on a hierarchy we can't see.
 */
export function isKnownReferenceType(state: ProgramState, typeName: string): boolean {
    return state.classes.has(typeName) ||
        BUILTIN_EXCEPTION_SUPERTYPES.has(typeName) ||
        typeName === NATIVE_HAMSTER_CLASS;
}

export function isAssignableToType(state: ProgramState, typeName: string, targetType: string): boolean {
    const pending = [typeName];
    const visited = new Set<string>();
    while (pending.length > 0) {
        const current = pending.pop()!; // the loop runs only while pending is non-empty
        if (current === targetType || targetType === 'Object') return true;
        if (visited.has(current)) continue;
        visited.add(current);
        pending.push(...directSupertypes(state, current));
    }
    return false;
}

function directSupertypes(state: ProgramState, typeName: string): string[] {
    const declaration = state.classes.get(typeName);
    if (declaration) {
        const interfaces = (declaration.interfaces || []).map(simpleTypeName);
        return declaration.superClass
            ? [simpleTypeName(declaration.superClass), ...interfaces]
            : interfaces;
    }
    if (BUILTIN_EXCEPTION_SUPERTYPES.has(typeName)) {
        return [BUILTIN_EXCEPTION_SUPERTYPES.get(typeName)!];
    }
    // The runtime creates native objects for any `*Hamster` class name it doesn't know.
    if (typeName !== NATIVE_HAMSTER_CLASS && typeName.endsWith(NATIVE_HAMSTER_CLASS)) {
        return [NATIVE_HAMSTER_CLASS];
    }
    return [];
}

export function isInstanceOf(value: unknown, node: InstanceofExpression, state: ProgramState): boolean {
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
export function createEnumConstants(declaration: ClassDeclaration): EnumConstant[] {
    // Called only for enums, whose declaration always lists its constants.
    return declaration.enumConstants!.map((name, ordinal) => Object.freeze({
        __kind: 'enum' as const,
        __className: declaration.name,
        name,
        ordinal,
        toString: () => name,
    }));
}

export function enumConstantNamed(state: ProgramState, enumName: string, constantName: string): EnumConstant {
    // Callers pass the name of a declared enum, whose constants exist from program start.
    const constant = state.enumConstants.get(enumName)!.find(candidate => candidate.name === constantName);
    if (!constant) {
        throw new Error('No enum constant ' + enumName + '.' + constantName);
    }
    return constant;
}

export function invokeEnumMethod(constant: EnumConstant, methodName: string, args: unknown[]): unknown {
    switch (methodName) {
        case 'name':
        case 'toString': return constant.name;
        case 'ordinal':
        case 'hashCode': return constant.ordinal;
        case 'equals': return args[0] === constant;
        case 'compareTo': return constant.ordinal - (args[0] as EnumConstant).ordinal;
        default: throw new Error('Unknown method ' + constant.__className + '.' + methodName);
    }
}

export function invokeEnumStaticMethod(state: ProgramState, enumName: string, methodName: string, args: unknown[]): unknown {
    // Callers check that enumName is a declared enum.
    const constants = state.enumConstants.get(enumName)!;
    switch (methodName) {
        case 'values': return [...constants];
        case 'valueOf': {
            const name = String(args[0]);
            if (!constants.some(constant => constant.name === name)) {
                throw javaException('IllegalArgumentException', 'No enum constant ' + enumName + '.' + name);
            }
            return enumConstantNamed(state, enumName, name);
        }
        default: throw new Error('Unknown method ' + enumName + '.' + methodName);
    }
}
