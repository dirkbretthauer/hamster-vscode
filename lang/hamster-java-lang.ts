/**
 * The `java.lang` subset the simulator provides: `String` methods and
 * `String.valueOf`, `Math`, `Integer`, `Character` (boxed `Integer`s are plain
 * numbers, as autoboxing makes them in Java), `StringBuilder`/`StringBuffer`,
 * `System.out`/`System.err`, and `Scanner(System.in)` on the terminal input.
 *
 * Numbers carry no static type: Math functions return plain numbers, so
 * `Math.sqrt(16)` prints as `4`, not `4.0`. A `char` is a `lang/hamster-char.ts` value.
 */
import { isJavaChar, javaChar, javaCharAt } from './hamster-char.ts';
import { libraryException } from './hamster-exceptions.ts';
import { libraryClassName, type LibraryObject, createFieldTable } from './hamster-java-value.ts';

interface PrintStreamObject extends LibraryObject {
    className: 'PrintStream';
    /** `System.err` rather than `System.out`. */
    isError: boolean;
}

interface StringBuilderObject extends LibraryObject {
    text: string;
}

/** How `System.out`/`System.err` print and `Scanner` reads, supplied by the runtime adapter. */
export interface JavaLangIo {
    print(text: string, isError: boolean): void;
    read(kind: 'number' | 'string'): unknown;
}

/** Returned by the dispatchers below when a method is not part of this subset. */
export const JAVA_LANG_NOT_HANDLED = Symbol('javaLangNotHandled');

const JAVA_INT_MIN = -2147483648;
const JAVA_INT_MAX = 2147483647;
const STRING_BUILDER_CLASS_NAMES = new Set([
    'StringBuilder', 'java.lang.StringBuilder', 'StringBuffer', 'java.lang.StringBuffer',
]);
const SCANNER_CLASS_NAMES = new Set(['Scanner', 'java.util.Scanner']);
const INTEGER_CONSTANTS: Record<string, number> = { MAX_VALUE: JAVA_INT_MAX, MIN_VALUE: JAVA_INT_MIN };
const MATH_CONSTANTS: Record<string, number> = { PI: Math.PI, E: Math.E };

function isIntRange(value: number) {
    return Number.isInteger(value) && value >= JAVA_INT_MIN && value <= JAVA_INT_MAX;
}

function expectArgs(methodName: string, args: unknown[], min: number, max = min) {
    if (args.length < min || args.length > max) {
        const expected = min === max ? String(min) : min + '-' + max;
        throw new Error(methodName + ' expects ' + expected + ' arguments but got ' + args.length);
    }
}

/** A `char` argument prints as its character; an `int` one is a character code, as in `indexOf(int ch)`. */
function asSearchText(value: unknown) {
    return typeof value === 'number' ? String.fromCharCode(value) : String(value);
}

function compileSplitPattern(regex: unknown) {
    try {
        return new RegExp(String(regex), 'g');
    } catch (error) {
        throw libraryException('PatternSyntaxException', (error as Error).message);
    }
}

/**
 * Java's `String.split(regex, limit)`: a zero-width match at the start makes no
 * leading empty string, a positive limit caps the number of parts, and limit 0
 * drops trailing empty strings.
 */
function splitString(text: string, regex: unknown, limit: number) {
    const parts: string[] = [];
    let start = 0;
    for (const match of text.matchAll(compileSplitPattern(regex))) {
        if (limit > 0 && parts.length === limit - 1) break;
        if (match[0].length === 0 && match.index === 0) continue;
        parts.push(text.slice(start, match.index));
        start = match.index + match[0].length;
    }
    if (parts.length === 0) return [text];
    parts.push(text.slice(start));
    if (limit === 0) {
        while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
    }
    return parts;
}

function checkStringIndex(text: string, index: number, limit: number) {
    if (!Number.isInteger(index) || index < 0 || index > limit) {
        throw libraryException('StringIndexOutOfBoundsException',
            'String index out of range: ' + index);
    }
}

/** Java's `String.compareTo`: the first differing char codes, else the length difference. */
function compareStrings(left: string, right: string) {
    const shared = Math.min(left.length, right.length);
    for (let i = 0; i < shared; i++) {
        if (left.charCodeAt(i) !== right.charCodeAt(i)) return left.charCodeAt(i) - right.charCodeAt(i);
    }
    return left.length - right.length;
}

export function callStringMethod(text: string, methodName: string, args: unknown[]) {
    const [first, second] = args;
    switch (methodName) {
        case 'length': expectArgs(methodName, args, 0); return text.length;
        case 'isEmpty': expectArgs(methodName, args, 0); return text.length === 0;
        case 'equals': expectArgs(methodName, args, 1); return typeof first === 'string' && text === first;
        case 'equalsIgnoreCase':
            expectArgs(methodName, args, 1);
            return typeof first === 'string' && text.toLowerCase() === first.toLowerCase();
        case 'charAt':
            expectArgs(methodName, args, 1);
            checkStringIndex(text, Number(first), text.length - 1);
            return javaCharAt(text, Number(first));
        case 'toCharArray':
            expectArgs(methodName, args, 0);
            return Array.from(text, (_, index) => javaCharAt(text, index));
        case 'split':
            expectArgs(methodName, args, 1, 2);
            return splitString(text, first, args.length > 1 ? Number(second) : 0);
        case 'substring': {
            expectArgs(methodName, args, 1, 2);
            const begin = Number(first);
            const end = args.length > 1 ? Number(second) : text.length;
            checkStringIndex(text, end, text.length);
            checkStringIndex(text, begin, end);
            return text.substring(begin, end);
        }
        case 'indexOf':
            expectArgs(methodName, args, 1, 2);
            return text.indexOf(asSearchText(first), args.length > 1 ? Math.max(0, Number(second)) : 0);
        case 'lastIndexOf':
            expectArgs(methodName, args, 1);
            return text.lastIndexOf(asSearchText(first));
        case 'contains': expectArgs(methodName, args, 1); return text.includes(String(first));
        case 'startsWith': expectArgs(methodName, args, 1); return text.startsWith(String(first));
        case 'endsWith': expectArgs(methodName, args, 1); return text.endsWith(String(first));
        case 'compareTo': expectArgs(methodName, args, 1); return compareStrings(text, String(first));
        case 'compareToIgnoreCase':
            expectArgs(methodName, args, 1);
            return compareStrings(text.toLowerCase(), String(first).toLowerCase());
        case 'concat': expectArgs(methodName, args, 1); return text + String(first);
        case 'replace':
            expectArgs(methodName, args, 2);
            return text.split(asSearchText(first)).join(asSearchText(second));
        case 'toUpperCase': expectArgs(methodName, args, 0); return text.toUpperCase();
        case 'toLowerCase': expectArgs(methodName, args, 0); return text.toLowerCase();
        case 'trim': expectArgs(methodName, args, 0); return text.trim();
        case 'toString': expectArgs(methodName, args, 0); return text;
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/** `Integer.parseInt`: optional sign and decimal digits within the int range, else `NumberFormatException`. */
function parseJavaInt(value: unknown) {
    const text = String(value);
    const number = /^[+-]?\d+$/.test(text) ? Number(text) : NaN;
    if (!isIntRange(number)) {
        throw libraryException('NumberFormatException', 'For input string: "' + text + '"');
    }
    return number;
}

function callIntegerStatic(methodName: string, args: unknown[]) {
    switch (methodName) {
        case 'parseInt': expectArgs('Integer.parseInt', args, 1); return parseJavaInt(args[0]);
        case 'valueOf':
            expectArgs('Integer.valueOf', args, 1);
            return typeof args[0] === 'string' ? parseJavaInt(args[0]) : Number(args[0]);
        case 'toString': expectArgs('Integer.toString', args, 1); return String(args[0]);
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/** Methods on a boxed number (`Integer`), which the runner holds as the number itself. */
export function callNumberMethod(number: number, methodName: string, args: unknown[]) {
    switch (methodName) {
        case 'intValue': expectArgs(methodName, args, 0); return Math.trunc(number) | 0;
        case 'doubleValue': expectArgs(methodName, args, 0); return number;
        case 'toString': expectArgs(methodName, args, 0); return String(number);
        case 'equals': expectArgs(methodName, args, 1); return typeof args[0] === 'number' && args[0] === number;
        case 'compareTo': {
            expectArgs(methodName, args, 1);
            const other = Number(args[0]);
            return number < other ? -1 : number > other ? 1 : 0;
        }
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

function callMathStatic(methodName: string, args: unknown[]) {
    const numbers = args.map(Number);
    const [a, b] = numbers;
    switch (methodName) {
        case 'random': expectArgs('Math.random', args, 0); return Math.random();
        // Math.abs(Integer.MIN_VALUE) stays negative in Java: the int wraps.
        case 'abs': expectArgs('Math.abs', args, 1); return isIntRange(a) ? Math.abs(a) | 0 : Math.abs(a);
        case 'max': expectArgs('Math.max', args, 2); return Math.max(a, b);
        case 'min': expectArgs('Math.min', args, 2); return Math.min(a, b);
        case 'sqrt': expectArgs('Math.sqrt', args, 1); return Math.sqrt(a);
        case 'pow': expectArgs('Math.pow', args, 2); return Math.pow(a, b);
        case 'floor': expectArgs('Math.floor', args, 1); return Math.floor(a);
        case 'ceil': expectArgs('Math.ceil', args, 1); return Math.ceil(a);
        // Java rounds half up (Math.round(-2.5) is -2), which is also JavaScript's rule.
        case 'round': expectArgs('Math.round', args, 1); return Math.round(a);
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/** `Character.isDigit(c)`, …; also accept an int code point, as Java's `int` overloads do. */
function callCharacterStatic(methodName: string, args: unknown[]) {
    expectArgs('Character.' + methodName, args, 1);
    const text = String.fromCharCode(Number(args[0]));
    switch (methodName) {
        case 'isDigit': return /^\d$/u.test(text);
        case 'isLetter': return /^\p{L}$/u.test(text);
        case 'isLetterOrDigit': return /^[\p{L}\d]$/u.test(text);
        case 'isUpperCase': return /^\p{Lu}$/u.test(text);
        case 'isLowerCase': return /^\p{Ll}$/u.test(text);
        // Java counts the separators U+001C to U+001F as whitespace.
        // eslint-disable-next-line no-control-regex
        case 'isWhitespace': return /^[ \t\n\v\f\r\u001C-\u001F]$/.test(text);
        case 'toUpperCase': return javaChar(text.toUpperCase().charCodeAt(0));
        case 'toLowerCase': return javaChar(text.toLowerCase().charCodeAt(0));
        case 'getNumericValue': return /^\d$/.test(text) ? Number(text) : -1;
        case 'valueOf': return isJavaChar(args[0]) ? args[0] : javaChar(Number(args[0]));
        case 'toString': return text;
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/** Static `Math.*`, `Integer.*`, `Character.*` and `String.valueOf` calls; `receiverName` is the simple class name. */
export function callJavaLangStatic(receiverName: string, methodName: string, args: unknown[]) {
    switch (receiverName) {
        case 'Math': return callMathStatic(methodName, args);
        case 'Integer': return callIntegerStatic(methodName, args);
        case 'Character': return callCharacterStatic(methodName, args);
        case 'String':
            if (methodName !== 'valueOf') return JAVA_LANG_NOT_HANDLED;
            expectArgs('String.valueOf', args, 1);
            return String(args[0]);
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/** `Integer.MAX_VALUE`, `Math.PI`, … ; `undefined` when the class has no such constant. */
export function javaLangConstant(className: string, property: string) {
    const constants = className === 'Integer' ? INTEGER_CONSTANTS : className === 'Math' ? MATH_CONSTANTS : null;
    return constants && Object.prototype.hasOwnProperty.call(constants, property) ? constants[property] : undefined;
}

function createStringBuilder(className: string, args: unknown[]) {
    expectArgs(className + ' constructor', args, 0, 1);
    // `new StringBuilder(16)` sets a capacity, `new StringBuilder("x")` the initial text.
    const text = typeof args[0] === 'string' ? args[0] : '';
    const builder: StringBuilderObject = { __kind: 'object', className, text, fields: createFieldTable() };
    Object.defineProperty(builder, 'toString', { value: () => builder.text, enumerable: false });
    return builder;
}

/**
 * `new String(...)`, `new Integer(...)`, `new StringBuilder(...)` and
 * `new Scanner(System.in)`; `JAVA_LANG_NOT_HANDLED` for any other class.
 */
export function createJavaLangObject(className: string, args: unknown[]) {
    if (className === 'String' || className === 'java.lang.String') {
        expectArgs('String constructor', args, 0, 1);
        return args.length === 0 ? '' : String(args[0]);
    }
    if (className === 'Integer' || className === 'java.lang.Integer') {
        expectArgs('Integer constructor', args, 1);
        return typeof args[0] === 'string' ? parseJavaInt(args[0]) : Number(args[0]);
    }
    if (STRING_BUILDER_CLASS_NAMES.has(className)) return createStringBuilder(className, args);
    if (SCANNER_CLASS_NAMES.has(className)) {
        expectArgs('Scanner constructor', args, 1);
        if (libraryClassName(args[0]) !== 'InputStream') {
            throw new Error('Scanner is only supported on System.in');
        }
        return { __kind: 'object', className: 'Scanner', fields: createFieldTable() };
    }
    return JAVA_LANG_NOT_HANDLED;
}

/** `System.out`, `System.err` and `System.in`; `undefined` for other members. */
export function systemStream(property: string): LibraryObject | undefined {
    if (property === 'out' || property === 'err') {
        const stream: PrintStreamObject = {
            __kind: 'object', className: 'PrintStream', isError: property === 'err', fields: createFieldTable(),
        };
        return stream;
    }
    if (property === 'in') return { __kind: 'object', className: 'InputStream', fields: createFieldTable() };
    return undefined;
}

function callStringBuilderMethod(builder: StringBuilderObject, methodName: string, args: unknown[]) {
    switch (methodName) {
        case 'append': expectArgs(methodName, args, 1); builder.text += String(args[0]); return builder;
        case 'insert': {
            expectArgs(methodName, args, 2);
            const offset = Number(args[0]);
            checkStringIndex(builder.text, offset, builder.text.length);
            builder.text = builder.text.slice(0, offset) + String(args[1]) + builder.text.slice(offset);
            return builder;
        }
        case 'reverse': expectArgs(methodName, args, 0); builder.text = [...builder.text].reverse().join(''); return builder;
        case 'deleteCharAt': {
            expectArgs(methodName, args, 1);
            const index = Number(args[0]);
            checkStringIndex(builder.text, index, builder.text.length - 1);
            builder.text = builder.text.slice(0, index) + builder.text.slice(index + 1);
            return builder;
        }
        case 'setLength': {
            expectArgs(methodName, args, 1);
            const length = Number(args[0]);
            if (!Number.isInteger(length) || length < 0) {
                throw libraryException('StringIndexOutOfBoundsException', 'String index out of range: ' + length);
            }
            builder.text = builder.text.slice(0, length).padEnd(length, '\u0000');
            return undefined;
        }
        case 'length': expectArgs(methodName, args, 0); return builder.text.length;
        case 'charAt':
            expectArgs(methodName, args, 1);
            checkStringIndex(builder.text, Number(args[0]), builder.text.length - 1);
            return javaCharAt(builder.text, Number(args[0]));
        case 'toString': expectArgs(methodName, args, 0); return builder.text;
        default: return JAVA_LANG_NOT_HANDLED;
    }
}

/**
 * Methods on `StringBuilder`, `PrintStream` (`System.out`/`err`) and
 * `Scanner` objects. `io.print(text, isError)` writes one log line;
 * `io.read(kind)` reads terminal input like `liesZahl`/`liesZeichenkette`.
 */
export function callJavaLangObjectMethod(receiver: LibraryObject, methodName: string, args: unknown[], io: JavaLangIo) {
    if (STRING_BUILDER_CLASS_NAMES.has(receiver.className)) {
        return callStringBuilderMethod(receiver as StringBuilderObject, methodName, args);
    }
    if (receiver.className === 'PrintStream') {
        // Each print is its own log line: the log has no partial lines.
        if (methodName === 'println' || methodName === 'print') {
            expectArgs(methodName, args, methodName === 'println' ? 0 : 1, 1);
            io.print(args.length > 0 ? String(args[0]) : '', (receiver as PrintStreamObject).isError);
            return undefined;
        }
        if (methodName === 'flush') return undefined;
        return JAVA_LANG_NOT_HANDLED;
    }
    if (receiver.className === 'Scanner') {
        switch (methodName) {
            case 'nextInt': expectArgs(methodName, args, 0); return io.read('number');
            case 'next':
            case 'nextLine': expectArgs(methodName, args, 0); return io.read('string');
            case 'close': return undefined;
            default: return JAVA_LANG_NOT_HANDLED;
        }
    }
    return JAVA_LANG_NOT_HANDLED;
}
