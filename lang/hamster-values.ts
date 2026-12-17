/**
 * Java value semantics the runner applies: `int` arithmetic, casts, `char`
 * widening, equality, truthiness, default and declared-type conversions,
 * compound assignment operators, and array creation and index bounds.
 * No user code runs here.
 */
import { ASTNodeType } from './hamster-parser.js';
import { isJavaChar, javaChar, javaCharAt } from './hamster-char.ts';
import {
    HamsterLanguageException, createExceptionValue, javaArithmeticException,
} from './hamster-exceptions.ts';
import {
    isAssignableToType, isKnownReferenceType, runtimeTypeName, simpleTypeName,
} from './hamster-classes.js';

type SourceLocation = { line: number; column: number };

/** The parts of AST nodes this module reads; the AST gets precise types with the parser (#119). */
interface CastNode {
    targetType: string;
    arrayDimensions?: number;
}

interface InitializerNode {
    type: string;
    literalType?: string;
    value?: unknown;
    elements?: InitializerNode[];
}

/** Types a `char` widens to: its code, not its character. */
const CHAR_WIDENING_TYPES = new Set(['int', 'long', 'short', 'byte', 'float', 'double']);

const JAVA_INT_MIN = -2147483648;

const JAVA_INT_MAX = 2147483647;

function isJavaInt(value: number): boolean {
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
export function javaArithmetic(op: string, left: number, right: number): number {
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

/** Java's narrowing double→int conversion: truncate toward zero, NaN→0, saturate at the int range. */
function toJavaInt(value: unknown): number {
    const number = Number(value);
    if (Number.isNaN(number)) return 0;
    return Math.trunc(Math.min(JAVA_INT_MAX, Math.max(JAVA_INT_MIN, number)));
}

export function castValue(value: unknown, node: CastNode, state: object): unknown {
    if ((node.arrayDimensions ?? 0) > 0 || value == null) return value;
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

/** Java `==`: a char compares by its code with another char or a number. */
export function javaEquals(left: unknown, right: unknown): boolean {
    const isCharComparison = (isJavaChar(left) || isJavaChar(right)) &&
        (isJavaChar(left) || typeof left === 'number') &&
        (isJavaChar(right) || typeof right === 'number');
    return isCharComparison ? Number(left) === Number(right) : left === right;
}

// ---------------------------------------------------------------------------
// Helpers (unchanged)
// ---------------------------------------------------------------------------
export function truthy(value: unknown): boolean {
    return !!value;
}

export function literalValue(node: InitializerNode): unknown {
    return node.literalType === 'char' ? javaCharAt(node.value as string, 0) : node.value;
}

export function defaultValueForType(typeName: string | null | undefined): unknown {
    if (typeName === 'boolean') return false;
    if (typeName === 'int') return 0;
    if (typeName === 'char') return javaChar(0);
    return null;
}

/** Assigning to a declared `char` narrows an int to a char; numeric types widen a char to its code. */
export function convertForDeclaredType(typeName: string | null | undefined, value: unknown): unknown {
    if (typeName === 'char' && typeof value === 'number') return javaChar(value);
    if (isJavaChar(value) && CHAR_WIDENING_TYPES.has(typeName!)) return value.code;
    return value;
}

/**
 * Literal globals and array initializers built only from literals, which can be
 * evaluated before `main` runs without executing any program code.
 */
export function constantInitializerValue(
    initializer: InitializerNode | null | undefined,
): { isConstant: true; value: unknown } | { isConstant: false } {
    if (initializer?.type === ASTNodeType.Literal) {
        return { isConstant: true, value: literalValue(initializer) };
    }
    if (initializer?.type !== ASTNodeType.ArrayInitializer) {
        return { isConstant: false };
    }
    const values: unknown[] = [];
    for (const element of initializer.elements!) {
        const constant = constantInitializerValue(element);
        if (!constant.isConstant) return { isConstant: false };
        values.push(constant.value);
    }
    return { isConstant: true, value: values };
}

/** `c += 1` and `c++` on a char stay chars: Java casts compound results back to the variable's type. */
function keepCharType(current: unknown, result: number): unknown {
    return isJavaChar(current) ? javaChar(result) : result;
}

export function incrementValue(current: unknown, delta: number): unknown {
    return keepCharType(current, javaArithmetic('+', Number(current), delta));
}

export function applyAssignmentOperator(operator: string, current: unknown, right: unknown): unknown {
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

// ── Arrays ──────────────────────────────────────────────────────────────────

export function toArrayLength(value: unknown): number {
    const length = Number(value);
    return Number.isFinite(length) && length > 0 ? Math.trunc(length) : 0;
}

export function createNestedArray(lengths: number[], leafValue: unknown): unknown[] {
    const [length, ...innerLengths] = lengths;
    if (innerLengths.length === 0) {
        return new Array(length).fill(leafValue);
    }
    return Array.from({ length }, () => createNestedArray(innerLengths, leafValue));
}

export function checkIndexBounds(target: string | unknown[], index: number, loc?: SourceLocation | null): void {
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

export function readIndexValue(target: unknown, index: number, loc?: SourceLocation | null): unknown {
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
