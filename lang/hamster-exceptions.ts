/**
 * The Java exception model: exception values and their methods, the built-in
 * exception hierarchy that `catch` clauses match against, and the conversion
 * of runtime failures tagged with `hamsterExceptionType` into catchable
 * exceptions.
 */
import { declaredClassName } from './hamster-java-value.ts';

/**
 * An exception object a `.ham` program sees: a built-in exception created here,
 * or a user exception instance, which also carries `fields`.
 */
export interface ExceptionValue {
    /** `object` for an instance of a user exception class. */
    __kind: 'exception' | 'object';
    __className: string;
    message?: string | null;
    cause?: unknown;
    hamster?: unknown;
    tile?: { row: number; col: number } | null;
    /** The engine's text for a failed hamster command, which is its toString. */
    referenceText?: string;
    fields?: Record<string, unknown>;
    toString(): string;
}

/** An exception the library creates, rather than an instance of a user exception class. */
export interface BuiltinException extends ExceptionValue {
    __kind: 'exception';
}

/** Thrown to unwind a Java `throw`; `value` is whatever the program threw. */
export class HamsterLanguageException extends Error {
    value: unknown;

    constructor(value: unknown) {
        const typeName = exceptionTypeName(value);
        const thrown = value as Partial<ExceptionValue> | null | undefined;
        const detail = thrown?.message ? ': ' + thrown.message : '';
        super(thrown?.referenceText ?? typeName + detail);
        this.name = typeName;
        this.value = value;
    }
}

export const BUILTIN_EXCEPTION_SUPERTYPES = new Map<string, string>([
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

export function javaArithmeticException(): HamsterLanguageException {
    return new HamsterLanguageException(createExceptionValue('ArithmeticException', ['/ by zero']));
}

/** A Java exception the program can catch, unlike a plain `Error`. */
export function javaException(typeName: string, message: string): HamsterLanguageException {
    return new HamsterLanguageException(createExceptionValue(typeName, [message]));
}

export function nullPointerException(action: string): HamsterLanguageException {
    return javaException('NullPointerException', action + ' on null');
}

export function createExceptionValue(typeName: string, args: unknown[] = [], cause: unknown = null): BuiltinException {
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
function createHamsterFailureValue(
    typeName: string,
    text: string,
    tile: { row: number; col: number } | null,
    hamster: unknown,
): BuiltinException {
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

function invokeHamsterFailureMethod(exception: ExceptionValue, methodName: string): unknown {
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

export function invokeExceptionMethod(exception: ExceptionValue, methodName: string, args: unknown[]): unknown {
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

function exceptionTypeName(value: unknown): string {
    const className = declaredClassName(value);
    if (className) {
        return className;
    }
    if (value === null) return 'null';
    if (typeof value === 'number') return 'int';
    if (typeof value === 'boolean') return 'boolean';
    if (typeof value === 'string') return 'String';
    return 'Throwable';
}

export function exceptionMatchesType(
    value: unknown,
    catchType: string,
    state: { classes: Map<string, { superClass?: string | null }> },
): boolean {
    let currentType: string | null = exceptionTypeName(value);
    if (catchType === 'Object') return true;
    const visited = new Set<string>();
    while (currentType && !visited.has(currentType)) {
        if (currentType === catchType) return true;
        visited.add(currentType);
        currentType = state.classes.get(currentType)?.superClass ||
            BUILTIN_EXCEPTION_SUPERTYPES.get(currentType) ||
            null;
    }
    return false;
}

/**
 * A failure a library call throws, tagged so that `normalizeBuiltinFailure`
 * turns it into a catchable Java exception of `typeName`.
 */
export function libraryException(typeName: string, message: string): Error {
    const error = new Error(message);
    error.name = typeName;
    error.hamsterExceptionType = typeName;
    return error;
}

/** Returns a catchable exception for a tagged failure, and any other thrown value unchanged. */
export function normalizeBuiltinFailure(error: unknown): unknown {
    if (error instanceof HamsterLanguageException) return error;
    const message = error instanceof Error ? error.message : String(error);
    const tagged = error as Error | null | undefined;
    const typeName = tagged?.hamsterExceptionType;
    // Untagged errors, including the runner's input pause, pass through unchanged.
    if (!typeName) return error;
    if (HAMSTER_FAILURE_TYPES.has(typeName)) {
        return new HamsterLanguageException(
            createHamsterFailureValue(typeName, message, tagged!.hamsterTile || null, tagged!.hamsterRef)
        );
    }
    const value = createExceptionValue(typeName, [message], error);
    if (tagged!.hamsterRef) value.hamster = tagged!.hamsterRef;
    return new HamsterLanguageException(value);
}
