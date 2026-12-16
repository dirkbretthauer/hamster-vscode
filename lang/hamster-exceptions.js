/**
 * The Java exception model: exception values and their methods, the built-in
 * exception hierarchy that `catch` clauses match against, and the conversion
 * of runtime failures tagged with `hamsterExceptionType` into catchable
 * exceptions.
 */

export class HamsterLanguageException extends Error {
    constructor(value) {
        const typeName = exceptionTypeName(value);
        const detail = value?.message ? ': ' + value.message : '';
        super(value?.referenceText ?? typeName + detail);
        this.name = typeName;
        this.value = value;
    }
}

export const BUILTIN_EXCEPTION_SUPERTYPES = new Map([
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

export function javaArithmeticException() {
    return new HamsterLanguageException(createExceptionValue('ArithmeticException', ['/ by zero']));
}

/** A Java exception the program can catch, unlike a plain `Error`. */
export function javaException(typeName, message) {
    return new HamsterLanguageException(createExceptionValue(typeName, [message]));
}

export function nullPointerException(action) {
    return javaException('NullPointerException', action + ' on null');
}

export function createExceptionValue(typeName, args = [], cause = null) {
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

export function invokeExceptionMethod(exception, methodName, args) {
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

export function exceptionMatchesType(value, catchType, state) {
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

export function normalizeBuiltinFailure(error) {
    if (error instanceof HamsterLanguageException) return error;
    const message = error instanceof Error ? error.message : String(error);
    const typeName = error?.hamsterExceptionType;
    // Untagged errors, including the runner's input pause, pass through unchanged.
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
