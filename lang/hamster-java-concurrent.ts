/**
 * The library objects of `java.lang.Thread`, `java.util.Timer`,
 * `java.util.concurrent` and `AtomicBoolean`, as `new` and `Executors` create
 * them. Their blocking operations run in `hamster-concurrency.ts` and the
 * scheduler; only `AtomicBoolean`'s methods, which never block, are here.
 */
import { libraryException } from './hamster-exceptions.ts';

/** Returned when a class or method is not one of these. */
export const CONCURRENT_OBJECT_NOT_HANDLED = Symbol('concurrentObjectNotHandled');

/** What every library object carries. A user subclass of the class also sets `__className`. */
export interface LibraryObject {
    __kind: 'object';
    className: string;
    __className?: string;
    /** Fields a user subclass declares. */
    fields: Record<string, unknown>;
}

export interface ThreadObject extends LibraryObject {
    /** The `Runnable` to run, or null when the thread runs its own `run()`. */
    target: unknown;
    threadName: string | null;
}

export interface FutureTaskObject extends LibraryObject {
    task: unknown;
    /** Runs `task.call()` and keeps its result; otherwise runs `task.run()` and keeps `result`. */
    usesCall: boolean;
    result: unknown;
}

export interface ExecutorServiceObject extends LibraryObject {
    /** How many tasks run at once; `Infinity` for a cached pool. */
    poolSize: number;
}

export interface CountDownLatchObject extends LibraryObject {
    initialCount: number;
}

export interface CyclicBarrierObject extends LibraryObject {
    parties: number;
    /** A `Runnable` the last arriving thread runs, or null. */
    barrierAction: unknown;
}

export interface BlockingQueueObject extends LibraryObject {
    /** `Infinity` for an unbounded `LinkedBlockingQueue`, 0 for a `SynchronousQueue`. */
    capacity: number;
}

export interface TimerObject extends LibraryObject {
    timerName: string | null;
    isDaemon: boolean;
}

export interface SemaphoreObject extends LibraryObject {
    initialPermits: number;
    fair: boolean;
}

export interface ReentrantLockObject extends LibraryObject {
    fair: boolean;
}

export interface AtomicBooleanObject extends LibraryObject {
    value: boolean;
}

const TIMER_CLASS_NAMES = new Set(['Timer', 'java.util.Timer']);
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

function concurrentObject<Properties extends object>(className: string, properties: Properties): LibraryObject & Properties {
    return { __kind: 'object', className, ...properties, fields: Object.create(null) };
}

function requireIntegerArgument(value: unknown, isValid: (value: number) => boolean, typeName: string, message: string) {
    const number = Number(value);
    if (!Number.isInteger(number) || !isValid(number)) throw libraryException(typeName, message);
    return number;
}

/** `new Thread()`, `new Thread(target)`, `new Thread(name)` or `new Thread(target, name)`; the runner starts it. */
function createJavaThread(className: string, args: unknown[]): ThreadObject {
    if (args.length > 2) throw new Error('Thread constructor expects a Runnable and an optional name');
    const [first = null, second = null] = args;
    const isNameOnly = typeof first === 'string';
    return concurrentObject(className, {
        target: isNameOnly ? null : first,
        threadName: isNameOnly ? first as string : (second === null ? null : String(second)),
    });
}

/** `new FutureTask(callable)` returns call()'s result; `new FutureTask(runnable, result)` returns `result`. */
export function createJavaFutureTask(className: string, args: unknown[]): FutureTaskObject {
    if (args.length < 1 || args.length > 2) {
        throw new Error('FutureTask constructor expects a Callable, or a Runnable and its result');
    }
    if (args[0] === null || args[0] === undefined) {
        throw libraryException('NullPointerException', 'FutureTask needs a task');
    }
    return concurrentObject(className, {
        task: args[0], usesCall: args.length === 1, result: args.length > 1 ? args[1] : null,
    });
}

/** `Executors` factories; the pool size bounds how many tasks run at once. */
function createJavaExecutor(methodName: string, args: unknown[]): ExecutorServiceObject {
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

function createJavaCountDownLatch(className: string, args: unknown[]): CountDownLatchObject {
    if (args.length !== 1) throw new Error('CountDownLatch constructor expects one count argument');
    const count = requireIntegerArgument(args[0], value => value >= 0,
        'IllegalArgumentException', 'count < 0');
    return concurrentObject(className, { initialCount: count });
}

function createJavaCyclicBarrier(className: string, args: unknown[]): CyclicBarrierObject {
    if (args.length < 1 || args.length > 2) {
        throw new Error('CyclicBarrier constructor expects parties and an optional barrier action');
    }
    const parties = requireIntegerArgument(args[0], value => value > 0,
        'IllegalArgumentException', 'parties must be positive');
    return concurrentObject(className, { parties, barrierAction: args[1] ?? null });
}

function createJavaExchanger(className: string, args: unknown[]): LibraryObject {
    if (args.length !== 0) throw new Error('Exchanger constructor expects no arguments');
    return concurrentObject(className, {});
}

/**
 * `new ArrayBlockingQueue(capacity[, fair])`, `new LinkedBlockingQueue([capacity])`,
 * and `new SynchronousQueue([fair])`, which has no capacity at all.
 */
function createJavaBlockingQueue(className: string, args: unknown[]): BlockingQueueObject {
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

/** `new Timer()`, `new Timer(isDaemon)`, `new Timer(name)` and `new Timer(name, isDaemon)`. */
function createJavaTimer(args: unknown[]): TimerObject {
    if (args.length > 2) throw new Error('Timer constructor expects at most two arguments');
    const [first, second] = args;
    const name = typeof first === 'string' ? first : null;
    const isDaemon = Boolean(typeof first === 'boolean' ? first : second);
    return concurrentObject('Timer', { timerName: name, isDaemon });
}

function createJavaSemaphore(className: string, args: unknown[]): SemaphoreObject {
    if (args.length < 1 || args.length > 2) {
        throw new Error('Semaphore constructor expects permits and an optional fairness flag');
    }
    const permits = Number(args[0]);
    if (!Number.isInteger(permits) || permits < 0) {
        throw libraryException('IllegalArgumentException', 'Semaphore permits must be non-negative');
    }
    return concurrentObject(className, { initialPermits: permits, fair: Boolean(args[1]) });
}

function createJavaReentrantLock(className: string, args: unknown[]): ReentrantLockObject {
    if (args.length > 1) throw new Error('ReentrantLock constructor expects at most one fairness flag');
    return concurrentObject(className, { fair: Boolean(args[0]) });
}

function createJavaAtomicBoolean(className: string, args: unknown[]): AtomicBooleanObject {
    if (args.length > 1) throw new Error('AtomicBoolean constructor expects at most one initial value');
    return concurrentObject(className, { value: Boolean(args[0]) });
}

export function callAtomicBooleanMethod(receiver: AtomicBooleanObject, methodName: string, args: unknown[]) {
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

/** `new` for one of these classes. */
export function createConcurrentObject(className: string, args: unknown[]): LibraryObject | typeof CONCURRENT_OBJECT_NOT_HANDLED {
    if (SEMAPHORE_CLASS_NAMES.has(className)) return createJavaSemaphore(className, args);
    if (REENTRANT_LOCK_CLASS_NAMES.has(className)) return createJavaReentrantLock(className, args);
    if (ATOMIC_BOOLEAN_CLASS_NAMES.has(className)) return createJavaAtomicBoolean(className, args);
    if (COUNT_DOWN_LATCH_CLASS_NAMES.has(className)) return createJavaCountDownLatch(className, args);
    if (CYCLIC_BARRIER_CLASS_NAMES.has(className)) return createJavaCyclicBarrier(className, args);
    if (EXCHANGER_CLASS_NAMES.has(className)) return createJavaExchanger(className, args);
    if (isBlockingQueueClassName(className)) return createJavaBlockingQueue(className, args);
    if (FUTURE_TASK_CLASS_NAMES.has(className)) return createJavaFutureTask(className, args);
    if (THREAD_CLASS_NAMES.has(className)) return createJavaThread(className, args);
    if (TIMER_CLASS_NAMES.has(className)) return createJavaTimer(args);
    if (TIMER_TASK_CLASS_NAMES.has(className)) {
        return concurrentObject('TimerTask', {});
    }
    return CONCURRENT_OBJECT_NOT_HANDLED;
}

/** `Executors.<methodName>(...)`; `simpleReceiverName` is the class name without its package. */
export function callConcurrentStatic(simpleReceiverName: string, methodName: string, args: unknown[]) {
    if (simpleReceiverName === 'Executors') return createJavaExecutor(methodName, args);
    return CONCURRENT_OBJECT_NOT_HANDLED;
}

/** `AtomicBoolean` methods, or `CONCURRENT_OBJECT_NOT_HANDLED` for another receiver. */
export function callAtomicBooleanObjectMethod(receiver: LibraryObject, methodName: string, args: unknown[]) {
    if (!isAtomicBoolean(receiver)) return CONCURRENT_OBJECT_NOT_HANDLED;
    const result = callAtomicBooleanMethod(receiver, methodName, args);
    if (result !== null) return result;
    throw unprovidedClassError(receiver.className, methodName);
}

function isAtomicBoolean(object: LibraryObject): object is AtomicBooleanObject {
    return ATOMIC_BOOLEAN_CLASS_NAMES.has(object.className);
}

/** Placeholder objects stand in for library classes the simulator doesn't provide. */
export function unprovidedClassError(className: string, methodName: string) {
    return new Error(`${className}.${methodName}: class ${className} is not provided by the Hamster simulator`);
}
