/**
 * Hamster runtime adapter: bridges the generic OO-method-call interface the
 * language runner expects (`resolveIdentifier`/`createObject`/`getMember`/
 * `setMember`/`callMethod`/`callBuiltin`) to the simulator engine's
 * `vor`/`nimm`/... built-in API, plus the `Territorium`/`Territory` static
 * helpers and terminal I/O glue. Moved out of `hamsterPanel.ts`'s inline
 * script unchanged in behavior.
 */
import { isWallAt, insideTerrain, findHamster, type Terrain } from '../shared/terrainEngineState.ts';
import { hamsterError, type LoggedResult, type SimulatorEngine, type SimulatorState } from './engine.ts';
import type { RuntimeAdapter } from '../../../lang/hamster-state.ts';
import {
    CALENDAR_CONSTANTS, TIME_METHOD_NOT_HANDLED,
    isDateClassName, isCalendarClassName, createJavaDate, createJavaCalendar,
    callJavaDateMethod, callJavaCalendarMethod,
} from './javaTime.ts';
import {
    JAVA_LANG_NOT_HANDLED, callStringMethod, callNumberMethod, callJavaLangStatic, javaLangConstant,
    createJavaLangObject, systemStream, callJavaLangObjectMethod,
} from './javaLang.ts';

/**
 * A library object this adapter builds for the runner (collections, timers,
 * locks, `Random`, …). Each class reads different fields, so they stay loosely
 * typed, as in `lang/hamster-concurrency.ts`.
 */
type LibraryObject = Record<string, any>;

/** A `Hamster` value; `id` is null until `init` places it on the territory. */
interface HamsterRef {
    __kind: 'hamster';
    id: number | null;
    className: string;
}

const TIMER_CLASS_NAMES = new Set(['Timer', 'java.util.Timer']);
/** Top-level package names that may start a fully qualified class name such as `java.util.Calendar`. */
const JAVA_PACKAGE_ROOTS = new Set(['java', 'javax']);
const TIMER_TASK_CLASS_NAMES = new Set(['TimerTask', 'java.util.TimerTask']);
const SEMAPHORE_CLASS_NAMES = new Set(['Semaphore', 'java.util.concurrent.Semaphore']);
const REENTRANT_LOCK_CLASS_NAMES = new Set([
    'ReentrantLock', 'java.util.concurrent.locks.ReentrantLock',
]);
const ATOMIC_BOOLEAN_CLASS_NAMES = new Set([
    'AtomicBoolean', 'java.util.concurrent.atomic.AtomicBoolean',
]);

function concurrentClassNames(simpleName: string) {
    return new Set([simpleName, 'java.util.concurrent.' + simpleName]);
}

const COUNT_DOWN_LATCH_CLASS_NAMES = concurrentClassNames('CountDownLatch');
const CYCLIC_BARRIER_CLASS_NAMES = concurrentClassNames('CyclicBarrier');
const EXCHANGER_CLASS_NAMES = concurrentClassNames('Exchanger');
const ARRAY_BLOCKING_QUEUE_CLASS_NAMES = concurrentClassNames('ArrayBlockingQueue');
const LINKED_BLOCKING_QUEUE_CLASS_NAMES = concurrentClassNames('LinkedBlockingQueue');
const SYNCHRONOUS_QUEUE_CLASS_NAMES = concurrentClassNames('SynchronousQueue');
const FUTURE_TASK_CLASS_NAMES = concurrentClassNames('FutureTask');
const THREAD_CLASS_NAMES = new Set(['Thread', 'java.lang.Thread']);

function concurrentObject(className: string, properties: Record<string, unknown> = {}): LibraryObject {
    return { __kind: 'object', className, ...properties, fields: Object.create(null) };
}

function requireIntegerArgument(value: unknown, isValid: (value: number) => boolean, typeName: string, message: string) {
    const number = Number(value);
    if (!Number.isInteger(number) || !isValid(number)) throw javaRuntimeException(typeName, message);
    return number;
}

/** `new Thread()`, `new Thread(target)`, `new Thread(name)` or `new Thread(target, name)`; the runner starts it. */
function createJavaThread(className: string, args: unknown[]) {
    if (args.length > 2) throw new Error('Thread constructor expects a Runnable and an optional name');
    const [first = null, second = null] = args;
    const isNameOnly = typeof first === 'string';
    return concurrentObject(className, {
        target: isNameOnly ? null : first,
        threadName: isNameOnly ? first : (second === null ? null : String(second)),
    });
}

/** `new FutureTask(callable)` returns call()'s result; `new FutureTask(runnable, result)` returns `result`. */
function createJavaFutureTask(className: string, args: unknown[]) {
    if (args.length < 1 || args.length > 2) {
        throw new Error('FutureTask constructor expects a Callable, or a Runnable and its result');
    }
    if (args[0] === null || args[0] === undefined) {
        throw javaRuntimeException('NullPointerException', 'FutureTask needs a task');
    }
    return concurrentObject(className, {
        task: args[0], usesCall: args.length === 1, result: args.length > 1 ? args[1] : null,
    });
}

/** `Executors` factories; the pool size bounds how many tasks run at once. */
function createJavaExecutor(methodName: string, args: unknown[]) {
    switch (methodName) {
        case 'newFixedThreadPool': {
            if (args.length !== 1) throw new Error('Executors.newFixedThreadPool expects a thread count');
            const poolSize = requireIntegerArgument(args[0], value => value > 0,
                'IllegalArgumentException', 'the thread count must be positive');
            return concurrentObject('ExecutorService', { poolSize });
        }
        case 'newSingleThreadExecutor':
            if (args.length !== 0) throw new Error('Executors.newSingleThreadExecutor expects no arguments');
            return concurrentObject('ExecutorService', { poolSize: 1 });
        case 'newCachedThreadPool':
            if (args.length !== 0) throw new Error('Executors.newCachedThreadPool expects no arguments');
            return concurrentObject('ExecutorService', { poolSize: Infinity });
        default:
            throw new Error('Unknown function: Executors.' + methodName);
    }
}

function createJavaCountDownLatch(className: string, args: unknown[]) {
    if (args.length !== 1) throw new Error('CountDownLatch constructor expects one count argument');
    const count = requireIntegerArgument(args[0], value => value >= 0,
        'IllegalArgumentException', 'count < 0');
    return concurrentObject(className, { initialCount: count });
}

function createJavaCyclicBarrier(className: string, args: unknown[]) {
    if (args.length < 1 || args.length > 2) {
        throw new Error('CyclicBarrier constructor expects parties and an optional barrier action');
    }
    const parties = requireIntegerArgument(args[0], value => value > 0,
        'IllegalArgumentException', 'parties must be positive');
    return concurrentObject(className, { parties, barrierAction: args[1] ?? null });
}

function createJavaExchanger(className: string, args: unknown[]) {
    if (args.length !== 0) throw new Error('Exchanger constructor expects no arguments');
    return concurrentObject(className);
}

/**
 * `new ArrayBlockingQueue(capacity[, fair])`, `new LinkedBlockingQueue([capacity])`,
 * and `new SynchronousQueue([fair])`, which has no capacity at all.
 */
function createJavaBlockingQueue(className: string, args: unknown[]) {
    if (SYNCHRONOUS_QUEUE_CLASS_NAMES.has(className)) {
        if (args.length > 1) throw new Error('SynchronousQueue constructor expects at most one fairness flag');
        return concurrentObject(className, { capacity: 0 });
    }
    const isArrayQueue = ARRAY_BLOCKING_QUEUE_CLASS_NAMES.has(className);
    const maxArgs = isArrayQueue ? 2 : 1;
    if (args.length > maxArgs || (isArrayQueue && args.length === 0)) {
        throw new Error(isArrayQueue
            ? 'ArrayBlockingQueue constructor expects a capacity and an optional fairness flag'
            : 'LinkedBlockingQueue constructor expects at most one capacity argument');
    }
    const capacity = args.length === 0
        ? Infinity
        : requireIntegerArgument(args[0], value => value > 0,
            'IllegalArgumentException', 'capacity must be positive');
    return concurrentObject(className, { capacity });
}

function isBlockingQueueClassName(className: string) {
    return ARRAY_BLOCKING_QUEUE_CLASS_NAMES.has(className) ||
        LINKED_BLOCKING_QUEUE_CLASS_NAMES.has(className) ||
        SYNCHRONOUS_QUEUE_CLASS_NAMES.has(className);
}

function simpleClassName(name: string) {
    return name.slice(name.lastIndexOf('.') + 1);
}

/** `new Timer()`, `new Timer(isDaemon)`, `new Timer(name)` and `new Timer(name, isDaemon)`. */
function createJavaTimer(args: unknown[]) {
    if (args.length > 2) throw new Error('Timer constructor expects at most two arguments');
    const [first, second] = args;
    const name = typeof first === 'string' ? first : null;
    const isDaemon = Boolean(typeof first === 'boolean' ? first : second);
    return { __kind: 'object', className: 'Timer', timerName: name, isDaemon, fields: Object.create(null) };
}

function createJavaSemaphore(className: string, args: unknown[]) {
    if (args.length < 1 || args.length > 2) {
        throw new Error('Semaphore constructor expects permits and an optional fairness flag');
    }
    const permits = Number(args[0]);
    if (!Number.isInteger(permits) || permits < 0) {
        throw javaRuntimeException('IllegalArgumentException', 'Semaphore permits must be non-negative');
    }
    return {
        __kind: 'object',
        className,
        initialPermits: permits,
        fair: Boolean(args[1]),
        fields: Object.create(null),
    };
}

function createJavaReentrantLock(className: string, args: unknown[]) {
    if (args.length > 1) throw new Error('ReentrantLock constructor expects at most one fairness flag');
    return { __kind: 'object', className, fair: Boolean(args[0]), fields: Object.create(null) };
}

function createJavaAtomicBoolean(className: string, args: unknown[]) {
    if (args.length > 1) throw new Error('AtomicBoolean constructor expects at most one initial value');
    return { __kind: 'object', className, value: Boolean(args[0]), fields: Object.create(null) };
}

function callAtomicBooleanMethod(receiver: LibraryObject, methodName: string, args: unknown[]) {
    switch (methodName) {
        case 'get':
            if (args.length !== 0) throw new Error('AtomicBoolean.get expects no arguments');
            return receiver.value;
        case 'set':
        case 'lazySet':
            if (args.length !== 1) throw new Error('AtomicBoolean.' + methodName + ' expects one argument');
            receiver.value = Boolean(args[0]);
            return undefined;
        case 'compareAndSet':
            if (args.length !== 2) throw new Error('AtomicBoolean.compareAndSet expects two arguments');
            if (receiver.value !== Boolean(args[0])) return false;
            receiver.value = Boolean(args[1]);
            return true;
        case 'getAndSet': {
            if (args.length !== 1) throw new Error('AtomicBoolean.getAndSet expects one argument');
            const previous = receiver.value;
            receiver.value = Boolean(args[0]);
            return previous;
        }
        default:
            return null;
    }
}

/** Aliases accepted by both the German and English Hamster APIs, normalized to the German canonical name. */
const hamsterMethodAliases: Readonly<Record<string, string>> = Object.freeze({
    move: 'vor',
    turnLeft: 'linksUm',
    pickGrain: 'nimm',
    putGrain: 'gib',
    frontIsClear: 'vornFrei',
    grainAvailable: 'kornDa',
    mouthEmpty: 'maulLeer',
    getRow: 'getReihe',
    getColumn: 'getSpalte',
    getDirection: 'getBlickrichtung',
    getNumberOfGrains: 'getAnzahlKoerner',
    write: 'schreib',
    readNumber: 'liesZahl',
    readInt: 'liesZahl',
    readString: 'liesZeichenkette',
    liesString: 'liesZeichenkette',
});

function normalizeHamsterMethodName(name: string) {
    // hasOwn: a bare lookup would resolve "toString" to Object.prototype.toString.
    return Object.hasOwn(hamsterMethodAliases, name) ? hamsterMethodAliases[name] : name;
}

/** Sentinel returned by `callHamsterInstanceMethod` when `methodName` isn't a known built-in. */
const HAMSTER_METHOD_NOT_HANDLED = Symbol('hamsterMethodNotHandled');
const RANDOM_METHOD_NOT_HANDLED = Symbol('randomMethodNotHandled');
const JAVA_RANDOM_MULTIPLIER = 0x5DEECE66Dn;
const JAVA_RANDOM_ADDEND = 0xBn;
const JAVA_RANDOM_MASK = (1n << 48n) - 1n;

/** Runtime-created placeholder objects stand in for Java library classes the simulator doesn't provide. */
function unprovidedClassError(className: string, methodName: string) {
    return new Error(`${className}.${methodName}: class ${className} is not provided by the Hamster simulator`);
}

/** An error the runner turns into a catchable Java exception of `typeName` (see `normalizeBuiltinFailure`). */
function javaRuntimeException(typeName: string, message: string) {
    const error = new Error(message);
    error.name = typeName;
    error.hamsterExceptionType = typeName;
    return error;
}

/** `Territorium` query → the name its instruction log line uses (`hamster.*` labels in the reference). */
const TERRITORY_LOG_NAMES: Record<string, string> = {
    getAnzahlReihen: 'getAnzahlReihen', getNumberOfRows: 'getAnzahlReihen',
    getAnzahlSpalten: 'getAnzahlSpalten', getNumberOfColumns: 'getAnzahlSpalten',
    mauerDa: 'Mauer', wall: 'Mauer',
    getAnzahlKoerner: 'getAnzahlKoerner', getNumberOfGrains: 'getAnzahlKoerner',
    getAnzahlHamster: 'getAnzahlHamster', getNumberOfHamsters: 'getAnzahlHamster',
    getHamster: 'getHamster',
};

const UNINITIALIZED_HAMSTER_TEXT = 'Hamster has not been initialized yet';
const DIRECTION_NAMES = ['NORTH', 'EAST', 'SOUTH', 'WEST'];

function describeHamster(terrain: Terrain, id: number) {
    const hamster = findHamster(terrain, id);
    if (!hamster) return UNINITIALIZED_HAMSTER_TEXT;
    return 'Hamster on tile (' + hamster.y + '/' + hamster.x + ') looking in direction ' +
        DIRECTION_NAMES[hamster.dir] + ' with ' + hamster.mouth + ' corn in its mouth';
}

function defaultHamsterId(args: unknown[]) {
    if (!args || args.length === 0) return -1;
    const first = args[0];
    if (first && typeof first === 'object' && (first as HamsterRef).__kind === 'hamster') return Number((first as HamsterRef).id);
    return Number(first);
}

function createJavaRandom(seed: unknown) {
    let numericSeed = Number(seed);
    if (!Number.isFinite(numericSeed) || !Number.isInteger(numericSeed)) {
        throw new Error('Random constructor seed must be an integer');
    }
    let state = (BigInt(numericSeed) ^ JAVA_RANDOM_MULTIPLIER) & JAVA_RANDOM_MASK;
    return {
        __kind: 'object',
        className: 'Random',
        fields: Object.create(null),
        nextRandomBits(bitCount: number) {
            state = (state * JAVA_RANDOM_MULTIPLIER + JAVA_RANDOM_ADDEND) & JAVA_RANDOM_MASK;
            return Number(state >> BigInt(48 - bitCount));
        },
    };
}

function callJavaRandomMethod(receiver: LibraryObject, methodName: string, args: unknown[]) {
    if (methodName !== 'nextInt') return RANDOM_METHOD_NOT_HANDLED;
    if (args.length !== 1) throw new Error('Random.nextInt expects exactly one bound');

    const bound = Number(args[0]);
    if (!Number.isInteger(bound) || bound <= 0 || bound > 0x7fffffff) {
        throw javaRuntimeException('IllegalArgumentException', 'bound must be positive');
    }

    if ((bound & -bound) === bound) {
        return Number((BigInt(bound) * BigInt(receiver.nextRandomBits(31))) >> 31n);
    }

    let bits: number;
    let value: number;
    do {
        bits = receiver.nextRandomBits(31);
        value = bits % bound;
    } while (((bits - value + (bound - 1)) | 0) < 0);
    return value;
}

function collectionClassType(className: string) {
    switch (className.slice(className.lastIndexOf('.') + 1)) {
        case 'ArrayList':
        case 'Vector': return 'list';
        case 'Stack': return 'stack';
        case 'LinkedList': return 'queue';
        case 'HashSet': return 'set';
        case 'HashMap': return 'map';
        default: return null;
    }
}

function requireCollectionArguments(className: string, methodName: string, args: unknown[], expectedCount: number) {
    if (args.length !== expectedCount) {
        throw new Error(`${className}.${methodName} expects ${expectedCount} argument${expectedCount === 1 ? '' : 's'}`);
    }
}

function collectionError(receiver: LibraryObject, methodName: string) {
    return new Error(`${receiver.className}.${methodName}: unsupported collection method`);
}

function collectionKeyIndex(entries: { key: unknown; value: unknown }[], key: unknown) {
    return entries.findIndex(entry => Object.is(entry.key, key));
}

/** Vector and its Stack subclass use `ArrayIndexOutOfBoundsException` for bad indices. */
function indexOutOfBoundsTypeFor(className: string) {
    return ['Vector', 'Stack'].includes(className.slice(className.lastIndexOf('.') + 1))
        ? 'ArrayIndexOutOfBoundsException'
        : 'IndexOutOfBoundsException';
}

function requireCollectionIndex(receiver: LibraryObject, index: unknown, isEndAllowed: boolean) {
    const limit = isEndAllowed ? receiver.values.length : receiver.values.length - 1;
    if (Number.isInteger(index) && (index as number) >= 0 && (index as number) <= limit) return;
    throw javaRuntimeException(
        indexOutOfBoundsTypeFor(receiver.className),
        `Index ${index} out of bounds for length ${receiver.values.length}`
    );
}

/**
 * Index-free `remove`/`indexOf`/`contains` on lists. The runner answers these
 * itself with Java `equals` semantics; this identity-based version only serves
 * callers that use the runtime directly.
 */
function callListValueMethod(values: unknown[], methodName: string, value: unknown) {
    const index = values.findIndex(candidate => Object.is(candidate, value));
    if (methodName === 'indexOf') return index;
    if (methodName === 'contains') return index >= 0;
    if (index < 0) return false;
    values.splice(index, 1);
    return true;
}

function isListValueMethod(methodName: string, args: unknown[]) {
    if (args.length !== 1) return false;
    if (methodName === 'indexOf' || methodName === 'contains') return true;
    return methodName === 'remove' && typeof args[0] !== 'number';
}

function callStackMethod(receiver: LibraryObject, methodName: string, args: unknown[]) {
    const values = receiver.values;
    const hasArgument = methodName === 'push' || methodName === 'search';
    requireCollectionArguments(receiver.className, methodName, args, hasArgument ? 1 : 0);
    if (methodName === 'push') {
        values.push(args[0]);
        return args[0];
    }
    if (methodName === 'empty') return values.length === 0;
    if (methodName === 'search') {
        for (let index = values.length - 1; index >= 0; index--) {
            if (Object.is(values[index], args[0])) return values.length - index;
        }
        return -1;
    }
    if (values.length === 0) {
        throw javaRuntimeException('EmptyStackException', 'Stack is empty');
    }
    return methodName === 'pop' ? values.pop() : values[values.length - 1];
}

function callCollectionMethod(receiver: LibraryObject, methodName: string, args: unknown[]) {
    const values: unknown[] = receiver.values;
    const entries: { key: unknown; value: unknown }[] = receiver.entries;
    const className = receiver.className;

    if (receiver.__kind === 'collectionIterator') {
        requireCollectionArguments(className, methodName, args, 0);
        if (methodName === 'hasNext') return receiver.index < values.length;
        if (methodName === 'next') {
            if (receiver.index >= values.length) {
                throw javaRuntimeException('NoSuchElementException', 'Iterator has no more elements');
            }
            return values[receiver.index++];
        }
        throw collectionError(receiver, methodName);
    }

    if (receiver.collectionType === 'stack' &&
        ['push', 'pop', 'peek', 'empty', 'search'].includes(methodName)) {
        return callStackMethod(receiver, methodName, args);
    }

    if (methodName === 'size' || methodName === 'isEmpty' || methodName === 'clear' ||
        methodName === 'iterator') {
        requireCollectionArguments(className, methodName, args, 0);
        if (methodName === 'size') return receiver.collectionType === 'map' ? entries.length : values.length;
        if (methodName === 'isEmpty') return receiver.collectionType === 'map' ? entries.length === 0 : values.length === 0;
        if (methodName === 'clear') {
            if (receiver.collectionType === 'map') entries.length = 0;
            else values.length = 0;
            return undefined;
        }
        if (receiver.collectionType === 'map') throw collectionError(receiver, methodName);
        return { __kind: 'collectionIterator', className: 'Iterator', values: [...values], index: 0 };
    }

    switch (receiver.collectionType) {
        case 'list':
        case 'stack':
        case 'queue':
            if ((methodName === 'add' || (receiver.collectionType === 'queue' && methodName === 'offer')) &&
                args.length === 1) {
                values.push(args[0]);
                return true;
            }
            if (receiver.collectionType !== 'queue' && methodName === 'add' && args.length === 2) {
                const [index, value] = args;
                requireCollectionIndex(receiver, index, true);
                values.splice(index as number, 0, value);
                return undefined;
            }
            if (receiver.collectionType === 'queue' && args.length === 0) {
                if (methodName === 'poll') return values.shift() ?? null;
                if (methodName === 'peek') return values[0] ?? null;
            }
            if (isListValueMethod(methodName, args)) {
                return callListValueMethod(values, methodName, args[0]);
            }
            if (methodName === 'get' && args.length === 1) {
                requireCollectionIndex(receiver, args[0], false);
                return values[args[0] as number];
            }
            if (methodName === 'remove' && args.length === 1) {
                requireCollectionIndex(receiver, args[0], false);
                return values.splice(args[0] as number, 1)[0];
            }
            break;
        case 'set':
            if (methodName === 'add' && args.length === 1) {
                if (values.some(value => Object.is(value, args[0]))) return false;
                values.push(args[0]);
                return true;
            }
            if ((methodName === 'contains' || methodName === 'remove') && args.length === 1) {
                const index = values.findIndex(value => Object.is(value, args[0]));
                if (methodName === 'contains') return index >= 0;
                return index < 0 ? false : (values.splice(index, 1), true);
            }
            break;
        case 'map':
            if (methodName === 'put' && args.length === 2) {
                const [key, value] = args;
                const index = collectionKeyIndex(entries, key);
                if (index >= 0) {
                    const previous = entries[index].value;
                    entries[index].value = value;
                    return previous;
                }
                entries.push({ key, value });
                return null;
            }
            if (methodName === 'get' && args.length === 1) {
                const index = collectionKeyIndex(entries, args[0]);
                return index >= 0 ? entries[index].value : null;
            }
            if (methodName === 'containsKey' && args.length === 1) {
                return collectionKeyIndex(entries, args[0]) >= 0;
            }
            if (methodName === 'remove' && args.length === 1) {
                const index = collectionKeyIndex(entries, args[0]);
                return index < 0 ? null : entries.splice(index, 1)[0].value;
            }
            break;
    }
    throw collectionError(receiver, methodName);
}

interface HamsterRuntimeDeps {
    /** The simulator engine's built-in API (vor/nimm/...). */
    engine: SimulatorEngine;
    /** Live (non-cloned) engine state; the runtime only runs once the engine has one. */
    getEngineState: () => SimulatorState | null;
    /** Writes `System.out`/`System.err` output to the on-screen log (hamster commands log through the engine). */
    appendLog: (text: string, isError?: boolean) => void;
    readTerminalValue: (kind: 'number' | 'string', hamsterId: number, prompt: unknown) => number | string;
    /** The simulation clock; wall-clock time when omitted. */
    currentTimeMillis?: () => number;
}

export function createHamsterRuntime(
    { engine, getEngineState, appendLog, readTerminalValue, currentTimeMillis }: HamsterRuntimeDeps,
) {
    const wallClock = typeof currentTimeMillis === 'function' ? currentTimeMillis : () => Date.now();
    let clock = wallClock;
    /** Output and input for `System.out`/`System.err` and `Scanner(System.in)`, on the log and terminal. */
    const javaLangIo = {
        print: (text: string, isError: boolean) => appendLog(text, isError),
        read: (kind: 'number' | 'string') => readTerminalValue(kind, -1, ''),
    };
    /** "row,col" → the tile's lock object (see `tileLock`). */
    const tileLocks = new Map<string, LibraryObject>();

    function createCalendarFromArgs(args: unknown[]) {
        const calendar = createJavaCalendar(clock());
        if (args.length === 0) return calendar;
        // Java's field constructors start from midnight, not from "now".
        const midnight = new Date(calendar.__epochMillis);
        midnight.setHours(0, 0, 0, 0);
        calendar.__epochMillis = midnight.getTime();
        callJavaCalendarMethod(calendar, 'set', args);
        return calendar;
    }

    /** Hamster handle whose toString makes string concatenation print the description, as in Java. */
    function createHamsterRef(id: number | null, className: string) {
        const ref: HamsterRef = { __kind: 'hamster', id, className };
        Object.defineProperty(ref, 'toString', {
            value: () => (ref.id === null ? UNINITIALIZED_HAMSTER_TEXT : describeHamster(getEngineState()!.terrain, ref.id)),
            enumerable: false,
        });
        return ref;
    }

    /**
     * Records which hamster a failed command ran on, for `HamsterException.getHamster()`.
     * An explicit receiver keeps its identity; implicit calls only know the engine's id.
     */
    function withFailingHamster<T>(receiver: LibraryObject | null, action: () => T): T {
        try {
            return action();
        } catch (error) {
            const failure = error as Error | null | undefined;
            if (failure?.hamsterExceptionType && !failure.hamsterRef) {
                if (receiver) failure.hamsterRef = receiver;
                else if (failure.hamsterId !== undefined) failure.hamsterRef = createHamsterRef(failure.hamsterId, 'Hamster');
            }
            throw error;
        }
    }

    /** `liesZahl`/`liesZeichenkette`, logged with the value once it was typed (Scanner reads are not logged). */
    function readAndLog(kind: 'number' | 'string', hamsterId: number, prompt: unknown) {
        const value = readTerminalValue(kind, hamsterId, prompt);
        const call = (kind === 'number' ? 'liesZahl' : 'liesZeichenkette') + '("' + (prompt === undefined ? '' : String(prompt)) + '")';
        engine.logInstruction(hamsterId, call, value);
        return value;
    }

    function territoryHamsters(args: unknown[]) {
        let hamsters = getEngineState()!.terrain.hamsters;
        if (args.length >= 2) {
            const row = Number(args[0]), col = Number(args[1]);
            hamsters = hamsters.filter(h => h.y === row && h.x === col);
        }
        // The reference (compiled-program path) lists the standard hamster last.
        hamsters = [...hamsters.filter(h => h.id !== -1), ...hamsters.filter(h => h.id === -1)];
        return hamsters.map(h => createHamsterRef(h.id, 'Hamster'));
    }

    /**
     * `Territorium.getKachel(row, col)`: one plain object per tile, the same on
     * every call, so programs can `synchronized` on a tile. Like the
     * reference's tile array, a position outside the territory throws.
     */
    function tileLock(terrain: Terrain, row: number, col: number) {
        if (!Number.isInteger(row) || !Number.isInteger(col) || !insideTerrain(terrain, col, row)) {
            throw javaRuntimeException('ArrayIndexOutOfBoundsException',
                'Tile (' + row + ', ' + col + ') is outside the territory');
        }
        const key = row + ',' + col;
        if (!tileLocks.has(key)) tileLocks.set(key, { __kind: 'object', className: 'Object', fields: Object.create(null) });
        return tileLocks.get(key);
    }

    /**
     * `Territorium` queries and their instruction log line, which the
     * reference writes for every query except `getKachel` (`Mauer` is its
     * log label for `mauerDa`). A call with a row and column names them.
     */
    function callTerritoryBuiltin(methodName: string, args: unknown[]) {
        const result = queryTerritory(methodName, args);
        const logName = TERRITORY_LOG_NAMES[methodName];
        if (logName) {
            const cell = args.length >= 2 ? Number(args[0]) + ', ' + Number(args[1]) : '';
            const logged = Array.isArray(result) ? '[' + result.map(h => h.id).join(', ') + ']' : result;
            // Every logged query answers a number, a boolean or a list of hamsters.
            engine.logInstruction(null, logName + '(' + cell + ')', logged as LoggedResult);
        }
        return result;
    }

    function queryTerritory(methodName: string, args: unknown[]) {
        const terrain = getEngineState()!.terrain;
        switch (methodName) {
            case 'getKachel':
            case 'getTile': return tileLock(terrain, Number(args[0]), Number(args[1]));
            case 'getAnzahlReihen':
            case 'getNumberOfRows': return terrain.height;
            case 'getAnzahlSpalten':
            case 'getNumberOfColumns': return terrain.width;
            case 'mauerDa':
            case 'wall': return isWallAt(terrain, Number(args[1]), Number(args[0]));
            case 'getAnzahlKoerner':
            case 'getNumberOfGrains':
                if (args.length >= 2) {
                    const row = Number(args[0]), col = Number(args[1]);
                    return insideTerrain(terrain, col, row) ? terrain.corn[row][col] : 0;
                }
                return terrain.corn.reduce(
                    (total, row) => total + row.reduce((sum, count) => sum + count, 0), 0
                );
            case 'getAnzahlHamster':
            case 'getNumberOfHamsters': return territoryHamsters(args).length;
            case 'getHamster': return territoryHamsters(args);
            default: throw new Error('Unknown territory function: ' + methodName);
        }
    }

    function callHamsterInstanceMethod(hid: number, methodName: string, args: unknown[]) {
        switch (methodName) {
            case 'vor': return engine.vor(hid);
            case 'linksUm': return engine.linksUm(hid);
            case 'rechtsUm': engine.linksUm(hid); engine.linksUm(hid); return engine.linksUm(hid);
            case 'nimm': return engine.nimm(hid);
            case 'gib': return engine.gib(hid);
            case 'vornFrei': return engine.vornFrei(hid);
            case 'kornDa': return engine.kornDa(hid);
            case 'maulLeer': return engine.maulLeer(hid);
            case 'getReihe': return engine.getReihe(hid);
            case 'getSpalte': return engine.getSpalte(hid);
            case 'getBlickrichtung': return engine.getBlickrichtung(hid);
            case 'anzahlKoerner':
            case 'getAnzahlKoerner': return engine.getAnzahlKoerner(hid);
            case 'getColor':
            case 'getFarbe': return engine.getColor(hid);
            case 'toString': return describeHamster(getEngineState()!.terrain, hid);
            case 'schreib': engine.schreib(hid, String(args.length > 0 ? args[0] : '')); return undefined;
            case 'liesZahl': return readAndLog('number', hid, args[0]);
            case 'liesZeichenkette': return readAndLog('string', hid, args[0]);
            // No matching built-in method: fall through to the generic class/string
            // handling below, which ends in "Unsupported method call" for hamsters.
            default: return HAMSTER_METHOD_NOT_HANDLED;
        }
    }

    return {
        /**
         * Installs the time source for `new Date()`, `Calendar.getInstance()` and
         * `System.currentTimeMillis()`. The runner passes the scheduler's
         * simulation clock; `null` restores the wall clock.
         */
        setClock(source: (() => number) | null) {
            clock = typeof source === 'function' ? source : wallClock;
        },
        currentTimeMillis() {
            return clock();
        },
        resolveIdentifier(name: string) {
            if (name === 'Hamster') return { __kind: 'class', name: 'Hamster' };
            if (/^[A-Z][A-Za-z0-9_]*$/.test(name)) return { __kind: 'class', name };
            if (JAVA_PACKAGE_ROOTS.has(name)) return { __kind: 'package', name };
            return undefined;
        },
        createObject(className: string, args: unknown[]) {
            if (SEMAPHORE_CLASS_NAMES.has(className)) return createJavaSemaphore(className, args);
            if (REENTRANT_LOCK_CLASS_NAMES.has(className)) return createJavaReentrantLock(className, args);
            if (ATOMIC_BOOLEAN_CLASS_NAMES.has(className)) return createJavaAtomicBoolean(className, args);
            if (COUNT_DOWN_LATCH_CLASS_NAMES.has(className)) return createJavaCountDownLatch(className, args);
            if (CYCLIC_BARRIER_CLASS_NAMES.has(className)) return createJavaCyclicBarrier(className, args);
            if (EXCHANGER_CLASS_NAMES.has(className)) return createJavaExchanger(className, args);
            if (isBlockingQueueClassName(className)) return createJavaBlockingQueue(className, args);
            if (FUTURE_TASK_CLASS_NAMES.has(className)) return createJavaFutureTask(className, args);
            if (THREAD_CLASS_NAMES.has(className)) return createJavaThread(className, args);
            if (className === 'Random' || className === 'java.util.Random') {
                if (args.length > 1) throw new Error('Random constructor expects zero or one seed argument');
                const seed = args.length === 0
                    ? Math.floor(Math.random() * 2 ** 48)
                    : args[0];
                return createJavaRandom(seed);
            }
            if (isDateClassName(className)) {
                if (args.length > 1) throw new Error('Date constructor expects zero arguments or a time in milliseconds');
                return createJavaDate(args.length === 0 ? clock() : args[0]);
            }
            if (isCalendarClassName(className)) return createCalendarFromArgs(args);
            if (TIMER_CLASS_NAMES.has(className)) return createJavaTimer(args);
            if (TIMER_TASK_CLASS_NAMES.has(className)) {
                return { __kind: 'object', className: 'TimerTask', fields: Object.create(null) };
            }
            const javaLangObject = createJavaLangObject(className, args);
            if (javaLangObject !== JAVA_LANG_NOT_HANDLED) return javaLangObject;
            if (className.endsWith('Hamster')) {
                if (args.length === 0) {
                    return createHamsterRef(null, className);
                }
                const template = args[0] as HamsterRef | null | undefined;
                if (args.length === 1 && template?.__kind === 'hamster') {
                    if (template.id === null) return createHamsterRef(null, className);
                    const source = findHamster(getEngineState()!.terrain, template.id);
                    if (!source) {
                        throw hamsterError('HamsterNotInitializedException', 'Hamster not initialised');
                    }
                    const id = engine.createHamster(source.y, source.x, source.dir, source.mouth, source.color);
                    return createHamsterRef(id, className);
                }
                if (args.length < 4) throw new Error(className + ' constructor expects at least 4 arguments');
                const id = engine.createHamster(
                    Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                    args.length >= 5 ? Number(args[4]) : undefined,
                );
                return createHamsterRef(id, className);
            }
            const collectionType = collectionClassType(className);
            if (collectionType) {
                return {
                    __kind: 'collection',
                    className,
                    collectionType,
                    values: [],
                    entries: [],
                    fields: Object.create(null),
                };
            }
            return { __kind: 'object', className, fields: Object.create(null) };
        },
        // The runner hands these any Java value; each branch checks `__kind` or `typeof` before reading it.
        getMember(receiver: any, property: string) {
            if (receiver && receiver.__kind === 'package') {
                // `java.util.Calendar` names the same class as an imported `Calendar`.
                return /^[A-Z]/.test(property)
                    ? { __kind: 'class', name: property }
                    : { __kind: 'package', name: receiver.name + '.' + property };
            }
            if (receiver && receiver.__kind === 'class' && receiver.name === 'Hamster') {
                const constants: Record<string, number> = {
                    NORD: 0, NORTH: 0, OST: 1, EAST: 1, SUED: 2, SOUTH: 2, WEST: 3,
                    BLAU: 0, BLUE: 0, ROT: 1, RED: 1, GRUEN: 2, GREEN: 2,
                    GELB: 3, YELLOW: 3, CYAN: 4, MAGENTA: 5, ORANGE: 6, PINK: 7,
                    GRAU: 8, GRAY: 8, WEISS: 9, WHITE: 9,
                };
                if (Object.prototype.hasOwnProperty.call(constants, property)) return constants[property];
            }
            if (receiver && receiver.__kind === 'class') {
                const className = simpleClassName(receiver.name);
                const value = className === 'System' ? systemStream(property) : javaLangConstant(className, property);
                if (value !== undefined) return value;
            }
            if (receiver && receiver.__kind === 'class' && isCalendarClassName(receiver.name) &&
                Object.prototype.hasOwnProperty.call(CALENDAR_CONSTANTS, property)) {
                return CALENDAR_CONSTANTS[property as keyof typeof CALENDAR_CONSTANTS];
            }
            if (receiver && (receiver.__kind === 'object' || receiver.__kind === 'collection')) {
                return receiver.fields[property];
            }
            return undefined;
        },
        setMember(receiver: any, property: string, value: unknown) {
            if (receiver && (receiver.__kind === 'object' || receiver.__kind === 'collection')) {
                receiver.fields[property] = value;
                return true;
            }
            return false;
        },
        callMethod(receiver: any, methodName: string, args: unknown[]): unknown {
            if (receiver && (receiver.__kind === 'collection' || receiver.__kind === 'collectionIterator')) {
                return callCollectionMethod(receiver, methodName, args);
            }
            if (receiver && receiver.__kind === 'object' && receiver.className === 'Random') {
                const result = callJavaRandomMethod(receiver, methodName, args);
                if (result !== RANDOM_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' &&
                ATOMIC_BOOLEAN_CLASS_NAMES.has(receiver.className)) {
                const result = callAtomicBooleanMethod(receiver, methodName, args);
                if (result !== null) return result;
                throw unprovidedClassError(receiver.className, methodName);
            }
            if (receiver && receiver.__kind === 'object' && isDateClassName(receiver.className)) {
                const result = callJavaDateMethod(receiver, methodName, args);
                if (result !== TIME_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' && isCalendarClassName(receiver.className)) {
                const result = callJavaCalendarMethod(receiver, methodName, args);
                if (result !== TIME_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'hamster') {
                methodName = normalizeHamsterMethodName(methodName);
                if (methodName === 'init' || methodName === 'initialisiere') {
                    // The reference ignores a repeated init().
                    if (receiver.id !== null) return undefined;
                    if (args.length < 4) throw new Error(methodName + ' expects at least 4 arguments');
                    receiver.id = engine.createHamster(
                        Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                        args.length >= 5 ? Number(args[4]) : undefined,
                    );
                    return undefined;
                }
                // Like the reference, toString() describes an uninitialized hamster instead of throwing.
                if (receiver.id === null && methodName === 'toString') return UNINITIALIZED_HAMSTER_TEXT;
                if (receiver.id === null) throw hamsterError('HamsterNotInitializedException', receiver.className + ' is not initialized');
                const hid = receiver.id;
                const result = withFailingHamster(receiver, () => callHamsterInstanceMethod(hid, methodName, args));
                if (result !== HAMSTER_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'class') return this.callBuiltin(receiver.name + '.' + methodName, args);
            if (typeof receiver === 'string') {
                const result = callStringMethod(receiver, methodName, args);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (typeof receiver === 'number') {
                const result = callNumberMethod(receiver, methodName, args);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object') {
                const result = callJavaLangObjectMethod(receiver, methodName, args, javaLangIo);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' && !receiver.__className) {
                throw unprovidedClassError(receiver.className, methodName);
            }
            throw new Error('Unsupported method call: ' + methodName);
        },
        callBuiltin(name: string, args: unknown[]): unknown {
            return withFailingHamster(null, () => this.callBuiltinUnguarded(name, args));
        },
        callBuiltinUnguarded(name: string, args: unknown[]): unknown {
            const separator = name.lastIndexOf('.');
            const receiverName = separator >= 0 ? name.slice(0, separator) : '';
            const rawMethodName = separator >= 0 ? name.slice(separator + 1) : name;
            // `Thread.*` statics never reach here: the runner intercepts them,
            // because they must be able to block and this adapter is synchronous.
            if (receiverName === 'Territorium' || receiverName === 'Territory') {
                return callTerritoryBuiltin(rawMethodName, args);
            }
            if (simpleClassName(receiverName) === 'Executors') return createJavaExecutor(rawMethodName, args);
            const javaLangResult = callJavaLangStatic(simpleClassName(receiverName), rawMethodName, args);
            if (javaLangResult !== JAVA_LANG_NOT_HANDLED) return javaLangResult;
            if (isCalendarClassName(receiverName) && rawMethodName === 'getInstance') {
                if (args.length > 0) throw new Error('Calendar.getInstance expects no arguments');
                return createJavaCalendar(clock());
            }
            if (simpleClassName(receiverName) === 'System' && rawMethodName === 'currentTimeMillis') {
                return clock();
            }
            if ((receiverName === 'Hamster' || receiverName.endsWith('Hamster')) &&
                (rawMethodName === 'getStandardHamster' ||
                 rawMethodName === 'getStandardHamsterAlsDrehHamster' ||
                 rawMethodName === 'getDefaultHamster')) {
                return createHamsterRef(-1, 'Hamster');
            }
            if ((receiverName === 'Hamster' || receiverName.endsWith('Hamster')) &&
                (rawMethodName === 'getAnzahlHamster' || rawMethodName === 'getNumberOfHamsters')) {
                return callTerritoryBuiltin('getAnzahlHamster', []);
            }
            const isHamsterReceiver = receiverName === 'Hamster' || receiverName.endsWith('Hamster');
            const methodName = !receiverName || isHamsterReceiver
                ? normalizeHamsterMethodName(rawMethodName)
                : rawMethodName;
            switch (methodName) {
                case 'vor': return engine.vor(defaultHamsterId(args));
                case 'linksUm': return engine.linksUm(defaultHamsterId(args));
                case 'nimm': return engine.nimm(defaultHamsterId(args));
                case 'gib': return engine.gib(defaultHamsterId(args));
                case 'vornFrei': return engine.vornFrei(defaultHamsterId(args));
                case 'kornDa': return engine.kornDa(defaultHamsterId(args));
                case 'maulLeer': return engine.maulLeer(defaultHamsterId(args));
                case 'getReihe': return engine.getReihe(defaultHamsterId(args));
                case 'getSpalte': return engine.getSpalte(defaultHamsterId(args));
                case 'getBlickrichtung': return engine.getBlickrichtung(defaultHamsterId(args));
                case 'rechtsUm': {
                    const hid = defaultHamsterId(args);
                    engine.linksUm(hid); engine.linksUm(hid); return engine.linksUm(hid);
                }
                case 'getColor':
                case 'getFarbe': return engine.getColor(defaultHamsterId(args));
                case 'anzahlKoerner':
                case 'getAnzahlKoerner': return engine.getAnzahlKoerner(defaultHamsterId(args));
                case 'createHamster':
                    if (args.length < 4) throw new Error('createHamster expects at least 4 arguments');
                    return engine.createHamster(
                        Number(args[0]), Number(args[1]), Number(args[2]), Number(args[3]),
                        args.length >= 5 ? Number(args[4]) : undefined,
                    );
                case 'schreib': engine.schreib(-1, String(args.length > 0 ? args[0] : '')); return undefined;
                case 'liesZahl': return readAndLog('number', -1, args[0]);
                case 'liesZeichenkette': return readAndLog('string', -1, args[0]);
                default: throw new Error('Unknown function: ' + name);
            }
        },
    };
}
