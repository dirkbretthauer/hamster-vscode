/**
 * Thread, monitor, java.util.concurrent and java.util.Timer operations on
 * library objects. They run in the runner, not the synchronous runtime adapter,
 * because they must block, which means yielding to the scheduler.
 *
 * The runner imports this module, never the other way round. User methods such
 * as `run()` and `call()` run through `state.invokeObjectMethodGen`, which the
 * runner puts on the program state.
 */
import {
    HamsterLanguageException,
    createExceptionValue,
    javaException,
    normalizeBuiltinFailure,
} from './hamster-exceptions.ts';
import { findMethod } from './hamster-classes.ts';
import type { SourceLocation } from './hamster-parser.ts';
import type { RunnerGenerator, Scheduler, ThreadState } from './hamster-state.ts';
import type { FutureOutcome } from './hamster-coordinators.ts';
import type { JavaCollection } from './hamster-collections.ts';

/**
 * A library object (thread, lock, queue, timer, …) as the runtime adapter creates it.
 * `any` on purpose: each operation reads the fields its own class carries.
 */
type LibraryObject = Record<string, any>;

interface ConcurrentContext {
    scheduler: Scheduler;
    state: ThreadState;
    className: string;
}

interface ConcurrentMethod {
    /** The allowed argument counts. */
    arity: number | number[];
    call(receiver: LibraryObject, args: unknown[], context: ConcurrentContext): RunnerGenerator<unknown>;
}

/** Returned by `tryThreadOperationGen` when the call is not a thread/monitor operation. */
export const THREAD_OPERATION_NOT_HANDLED = Symbol('threadOperationNotHandled');

/** Members that act on the thread behind a hamster or `Runnable` object. */
const THREAD_INSTANCE_OPERATIONS = new Set<string>([
    'start', 'join', 'interrupt', 'isInterrupted', 'isAlive', 'stop',
    'setDaemon', 'isDaemon', 'setPriority', 'getPriority', 'setName', 'getName',
]);

/** Monitor members, legal on any object. */
const MONITOR_OPERATIONS = new Set<string>(['wait', 'notify', 'notifyAll']);

function requireThreadPriority(value: unknown): number {
    const priority = Number(value);
    if (!Number.isInteger(priority) || priority < 1 || priority > 10) {
        throw javaException('IllegalArgumentException', 'Thread priority must be between 1 and 10');
    }
    return priority;
}

/**
 * Intercept thread and monitor operations before they reach the runtime
 * adapter. They must be able to block, which means yielding to the scheduler —
 * something the synchronous adapter cannot do.
 */
export function* tryThreadOperationGen(
    receiverValue: unknown,
    methodName: string,
    args: unknown[],
    state: ThreadState,
    loc: SourceLocation | null | undefined
): RunnerGenerator<unknown> {
    const receiver = receiverValue as LibraryObject | null | undefined;
    const scheduler = state.scheduler;
    if (!scheduler) return THREAD_OPERATION_NOT_HANDLED;
    if (!receiver || typeof receiver !== 'object') return THREAD_OPERATION_NOT_HANDLED;

    if (MONITOR_OPERATIONS.has(methodName)) {
        try {
            if (methodName === 'wait') {
                yield* scheduler.monitorWait(receiver, args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            }
            scheduler.monitorNotify(receiver, methodName === 'notifyAll');
            return undefined;
        } catch (error) {
            throw normalizeBuiltinFailure(error);
        }
    }

    if (!THREAD_INSTANCE_OPERATIONS.has(methodName)) return THREAD_OPERATION_NOT_HANDLED;

    const className = receiver.__className || receiver.className || null;
    // `Thread.currentThread()` on a thread without a hamster object (main, pool and timer threads) returns a handle.
    let thread = receiver.__kind === 'threadHandle'
        ? scheduler.threadById(receiver.__threadId)
        : scheduler.threadFor(receiver);

    try {
        switch (methodName) {
            case 'start': {
                if (thread) {
                    throw javaException('IllegalThreadStateException', 'Hamster ' + thread.name + ' has already been started');
                }
                const runMethod = className
                    ? findMethod(state, className, 'run', 0, false)
                    : null;
                if (!runMethod && isConcurrentLibraryInstance(receiver, 'Thread')) {
                    // `new Thread(runnable)` runs its target's run(), or a FutureTask's task.
                    thread = scheduler.spawnNative(receiver,
                        threadState => runRunnableGen(receiver.target, threadState),
                        receiver.threadName || 'Thread');
                } else {
                    thread = scheduler.spawn(receiver, runMethod, className || 'Hamster');
                }
                scheduler.start(thread);
                return undefined;
            }
            case 'join':
                yield* scheduler.join(thread, args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            case 'interrupt':
                scheduler.interrupt(thread);
                return undefined;
            case 'isInterrupted':
                return scheduler.isInterrupted(thread);
            case 'isAlive':
                // Boolean(thread) rules out null, which TypeScript cannot see through the call.
                return Boolean(thread) && thread!.status !== scheduler.ThreadStatus.TERMINATED &&
                    thread!.status !== scheduler.ThreadStatus.NEW;
            case 'stop':
                scheduler.stopThread(thread);
                return undefined;
            case 'setDaemon': {
                if (thread) throw javaException('IllegalThreadStateException', 'setDaemon must be called before start()');
                scheduler.setPendingDaemon(receiver, Boolean(args[0]));
                return undefined;
            }
            case 'isDaemon':
                return thread ? thread.daemon : scheduler.pendingDaemon(receiver);
            case 'setPriority':
                scheduler.setPendingPriority(receiver, requireThreadPriority(args[0]), thread);
                return undefined;
            case 'getPriority':
                return thread ? thread.priority : scheduler.pendingPriority(receiver);
            case 'setName':
                scheduler.setThreadName(receiver, String(args[0] ?? ''), thread);
                return undefined;
            case 'getName':
                return thread ? thread.name : scheduler.pendingName(receiver, receiver.threadName || className);
            default:
                return THREAD_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

/** `Thread.sleep` / `Thread.currentThread` / `Thread.yield` / `Thread.interrupted`. */
export function* tryThreadStaticGen(methodName: string, args: unknown[], state: ThreadState): RunnerGenerator<unknown> {
    const scheduler = state.scheduler;
    if (!scheduler) return THREAD_OPERATION_NOT_HANDLED;
    try {
        switch (methodName) {
            case 'sleep':
                yield* scheduler.sleep(args.length > 0 ? Number(args[0]) : 0);
                return undefined;
            case 'yield':
                yield* scheduler.yieldNow();
                return undefined;
            case 'currentThread':
                return scheduler.currentThreadHandle();
            case 'interrupted':
                return scheduler.consumeInterrupted();
            default:
                return THREAD_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

/** Returned by `tryTimerOperation` when the call is not a Timer/TimerTask operation. */
export const TIMER_OPERATION_NOT_HANDLED = Symbol('timerOperationNotHandled');

function isLibraryInstance(value: unknown, className: string): boolean {
    return Boolean(value) && typeof value === 'object' && (value as LibraryObject).__kind === 'object' &&
        (value as LibraryObject).className === className;
}

export const CONCURRENT_OPERATION_NOT_HANDLED = Symbol('concurrentOperationNotHandled');

function isConcurrentLibraryInstance(value: unknown, className: string): boolean {
    const object = value as LibraryObject;
    return Boolean(value) && typeof value === 'object' &&
        (object.__kind === 'object' || object.__kind === 'condition') &&
        object.className?.slice(object.className.lastIndexOf('.') + 1) === className;
}

/**
 * Throws IllegalArgumentException unless `args` has an allowed length.
 * `arity` is one count or a list of counts; the message names the first.
 */
function requireConcurrentArity(className: string, methodName: string, args: unknown[], arity: number | number[]): void {
    const allowedCounts = Array.isArray(arity) ? arity : [arity];
    if (allowedCounts.includes(args.length)) return;
    const expectedCount = allowedCounts[0];
    const error = new Error(
        `${className}.${methodName} expects ${expectedCount} argument${expectedCount === 1 ? '' : 's'}`
    );
    error.hamsterExceptionType = 'IllegalArgumentException';
    throw error;
}

/** `acquire`, `acquireUninterruptibly` and `release` take an optional permit count. */
const OPTIONAL_PERMIT_COUNT = [0, 1];

function permitCount(args: unknown[]): unknown {
    return args.length ? args[0] : 1;
}

/** Shared by every blocking queue class; `className` names the receiver's class in messages. */
const BLOCKING_QUEUE_METHODS: Record<string, ConcurrentMethod> = {
    put: { arity: 1, *call(queue, args, { scheduler }) { yield* scheduler.queuePut(queue, args[0]); } },
    take: { arity: 0, *call(queue, args, { scheduler }) { return yield* scheduler.queueTake(queue); } },
    offer: { arity: 1, *call(queue, args, { scheduler }) { return scheduler.queueOffer(queue, args[0]); } },
    add: {
        arity: 1,
        *call(queue, args, { scheduler }) {
            if (!scheduler.queueOffer(queue, args[0])) throw queueException('IllegalStateException', 'Queue full');
            return true;
        },
    },
    poll: { arity: 0, *call(queue, args, { scheduler }) { return scheduler.queuePoll(queue); } },
    remove: {
        arity: 0,
        *call(queue, args, { scheduler, className }) {
            return requireQueueHead(scheduler.queuePoll(queue), className);
        },
    },
    peek: { arity: 0, *call(queue, args, { scheduler }) { return scheduler.queuePeek(queue); } },
    element: {
        arity: 0,
        *call(queue, args, { scheduler, className }) {
            return requireQueueHead(scheduler.queuePeek(queue), className);
        },
    },
    size: { arity: 0, *call(queue, args, { scheduler }) { return scheduler.queueSize(queue); } },
    isEmpty: { arity: 0, *call(queue, args, { scheduler }) { return scheduler.queueSize(queue) === 0; } },
    remainingCapacity: {
        arity: 0,
        *call(queue, args, { scheduler }) { return scheduler.queueRemainingCapacity(queue); },
    },
    clear: { arity: 0, *call(queue, args, { scheduler }) { scheduler.queueClear(queue); } },
};

/**
 * The java.util.concurrent methods the scheduler implements, by simple class
 * name, each with its allowed argument count. A handler receives the receiver,
 * the arguments, and `{ scheduler, state, className }`.
 */
const CONCURRENT_METHODS = new Map<string, Record<string, ConcurrentMethod>>([
    ['AtomicBoolean', {
        compareAndSet: {
            arity: 2,
            *call(flag, args, { scheduler, state }) {
                // The simulator runtime, the only one with atomics, implements callMethod.
                const changed = state.runtime.callMethod!(flag, 'compareAndSet', args);
                if (!changed) yield* scheduler.yieldNow();
                return changed;
            },
        },
    }],
    ['Semaphore', {
        acquire: {
            arity: OPTIONAL_PERMIT_COUNT,
            *call(semaphore, args, { scheduler }) {
                yield* scheduler.semaphoreAcquire(semaphore, permitCount(args));
            },
        },
        acquireUninterruptibly: {
            arity: OPTIONAL_PERMIT_COUNT,
            *call(semaphore, args, { scheduler }) {
                yield* scheduler.semaphoreAcquire(semaphore, permitCount(args), false);
            },
        },
        release: {
            arity: OPTIONAL_PERMIT_COUNT,
            *call(semaphore, args, { scheduler }) { scheduler.semaphoreRelease(semaphore, permitCount(args)); },
        },
        availablePermits: {
            arity: 0,
            *call(semaphore, args, { scheduler }) { return scheduler.semaphoreAvailablePermits(semaphore); },
        },
    }],
    ['ReentrantLock', {
        lock: { arity: 0, *call(lock, args, { scheduler }) { yield* scheduler.lock(lock); } },
        unlock: { arity: 0, *call(lock, args, { scheduler }) { scheduler.unlock(lock); } },
        tryLock: { arity: 0, *call(lock, args, { scheduler }) { return scheduler.tryLock(lock); } },
        isLocked: { arity: 0, *call(lock, args, { scheduler }) { return scheduler.lockIsLocked(lock); } },
        isHeldByCurrentThread: {
            arity: 0,
            *call(lock, args, { scheduler }) { return scheduler.lockIsHeldByCurrentThread(lock); },
        },
        getHoldCount: { arity: 0, *call(lock, args, { scheduler }) { return scheduler.lockHoldCount(lock); } },
        newCondition: { arity: 0, *call(lock, args, { scheduler }) { return scheduler.newCondition(lock); } },
    }],
    ['Condition', {
        await: { arity: 0, *call(condition, args, { scheduler }) { yield* scheduler.conditionAwait(condition); } },
        signal: { arity: 0, *call(condition, args, { scheduler }) { scheduler.conditionSignal(condition); } },
        signalAll: {
            arity: 0,
            *call(condition, args, { scheduler }) { scheduler.conditionSignal(condition, true); },
        },
    }],
    ['CountDownLatch', {
        await: { arity: 0, *call(latch, args, { scheduler }) { yield* scheduler.latchAwait(latch); } },
        countDown: { arity: 0, *call(latch, args, { scheduler }) { scheduler.latchCountDown(latch); } },
        getCount: { arity: 0, *call(latch, args, { scheduler }) { return scheduler.latchCount(latch); } },
    }],
    ['CyclicBarrier', {
        await: {
            arity: 0,
            *call(barrier, args, { scheduler, state }) {
                const action = barrier.barrierAction;
                const runBarrierAction = action
                    ? () => state.invokeObjectMethodGen(action, 'run', [], state)
                    : null;
                return yield* scheduler.barrierAwait(barrier, runBarrierAction);
            },
        },
        reset: { arity: 0, *call(barrier, args, { scheduler }) { scheduler.barrierReset(barrier); } },
        getParties: {
            arity: 0,
            *call(barrier, args, { scheduler }) { return scheduler.barrierParties(barrier); },
        },
        getNumberWaiting: {
            arity: 0,
            *call(barrier, args, { scheduler }) { return scheduler.barrierNumberWaiting(barrier); },
        },
        isBroken: { arity: 0, *call(barrier, args, { scheduler }) { return scheduler.barrierIsBroken(barrier); } },
    }],
    ['Exchanger', {
        exchange: {
            arity: 1,
            *call(exchanger, args, { scheduler }) { return yield* scheduler.exchange(exchanger, args[0]); },
        },
    }],
    ['FutureTask', {
        run: { arity: 0, *call(future, args, { state }) { return yield* runFutureTaskGen(future, state); } },
        get: {
            arity: 0,
            *call(future, args, { scheduler }) { return yield* futureTaskGetGen(scheduler, future); },
        },
        isDone: {
            arity: 0,
            *call(future, args, { scheduler }) { return scheduler.futureTaskStatus(future).isDone; },
        },
        isCancelled: {
            arity: 0,
            *call(future, args, { scheduler }) { return scheduler.futureTaskStatus(future).isCancelled; },
        },
        cancel: {
            arity: 1,
            *call(future, args, { scheduler }) { return scheduler.futureTaskCancel(future, Boolean(args[0])); },
        },
    }],
    ['ExecutorService', {
        execute: {
            arity: 1,
            *call(executor, args, { scheduler }) {
                scheduler.executorExecute(executor, requireExecutorTask(args[0]), runRunnableGen);
            },
        },
        submit: {
            arity: [1, 2],
            *call(executor, args, { scheduler, state }) {
                const task = requireExecutorTask(args[0]);
                // submit(Callable) keeps call()'s result; submit(Runnable[, result]) runs run().
                const isCallable = args.length === 1 && task.__className &&
                    findMethod(state, task.__className, 'call', 0, false);
                // The simulator runtime, the only one with executors, implements createObject.
                const future = state.runtime.createObject!('FutureTask',
                    isCallable ? [task] : [task, args.length > 1 ? args[1] : null]);
                scheduler.executorExecute(executor, future, runRunnableGen);
                return future;
            },
        },
        shutdown: { arity: 0, *call(executor, args, { scheduler }) { scheduler.executorShutdown(executor); } },
        shutdownNow: {
            arity: 0,
            *call(executor, args, { scheduler, state }) {
                const pending = state.runtime.createObject!('ArrayList', []) as JavaCollection; // as above
                pending.values.push(...scheduler.executorShutdownNow(executor));
                return pending;
            },
        },
        isShutdown: {
            arity: 0,
            *call(executor, args, { scheduler }) { return scheduler.executorIsShutdown(executor); },
        },
        isTerminated: {
            arity: 0,
            *call(executor, args, { scheduler }) { return scheduler.executorIsTerminated(executor); },
        },
    }],
    ['ArrayBlockingQueue', BLOCKING_QUEUE_METHODS],
    ['LinkedBlockingQueue', BLOCKING_QUEUE_METHODS],
    ['SynchronousQueue', BLOCKING_QUEUE_METHODS],
]);

/** The simple class name of a library object, such as `Semaphore` for `java.util.concurrent.Semaphore`. */
function concurrentClassName(receiver: unknown): string | null {
    if (!receiver || typeof receiver !== 'object') return null;
    const object = receiver as LibraryObject;
    if (object.__kind !== 'object' && object.__kind !== 'condition') return null;
    const name = String(object.className ?? '');
    return name.slice(name.lastIndexOf('.') + 1);
}

export function* tryConcurrentOperationGen(
    receiver: unknown,
    methodName: string,
    args: unknown[],
    state: ThreadState
): RunnerGenerator<unknown> {
    const scheduler = state.scheduler;
    if (!scheduler) return CONCURRENT_OPERATION_NOT_HANDLED;
    // null for anything but a library object, and then no methods are found below.
    const className = concurrentClassName(receiver) as string;
    const methods = CONCURRENT_METHODS.get(className);
    if (!methods || !Object.hasOwn(methods, methodName)) return CONCURRENT_OPERATION_NOT_HANDLED;

    const method = methods[methodName];
    try {
        requireConcurrentArity(className, methodName, args, method.arity);
        return yield* method.call(receiver as LibraryObject, args, { scheduler, state, className });
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}

function requireQueueHead(head: unknown, className: string): unknown {
    if (head === null) throw queueException('NoSuchElementException', className + ' is empty');
    return head;
}

// ── FutureTask, ExecutorService and Thread targets ──────────────────────────

/** Runs a `Runnable` given to `new Thread(...)` or an executor; a FutureTask runs its task. */
function* runRunnableGen(target: unknown, state: ThreadState): RunnerGenerator<unknown> {
    if (target === null || target === undefined) return undefined;
    if (isConcurrentLibraryInstance(target, 'FutureTask')) return yield* runFutureTaskGen(target as LibraryObject, state);
    return yield* state.invokeObjectMethodGen(target, 'run', [], state);
}

/**
 * Runs a FutureTask once. As in Java, a Java exception thrown by the task is
 * kept for `get()` instead of ending the thread; an internal error is still
 * reported.
 */
function* runFutureTaskGen(future: LibraryObject, state: ThreadState): RunnerGenerator<unknown> {
    // FutureTasks only run through scheduler operations, so a scheduler is attached.
    const scheduler = state.scheduler!;
    if (!scheduler.futureTaskClaim(future)) return undefined;
    let outcome: FutureOutcome;
    try {
        if (future.usesCall) {
            outcome = { value: yield* state.invokeObjectMethodGen(future.task, 'call', [], state) };
        } else {
            yield* state.invokeObjectMethodGen(future.task, 'run', [], state);
            outcome = { value: future.result };
        }
    } catch (error) {
        const failure = normalizeBuiltinFailure(error);
        scheduler.futureTaskSettle(future, { error: failure });
        if (failure instanceof HamsterLanguageException) return undefined;
        throw failure;
    }
    scheduler.futureTaskSettle(future, outcome);
    return undefined;
}

/** Waits for the task; a failure comes back wrapped in `ExecutionException`, as in Java. */
function* futureTaskGetGen(scheduler: Scheduler, future: LibraryObject): RunnerGenerator<unknown> {
    yield* scheduler.futureTaskAwait(future);
    // The await returns once the task is done or cancelled; a done task has its outcome.
    const { isCancelled, outcome } = scheduler.futureTaskStatus(future) as { isCancelled: boolean; outcome: FutureOutcome };
    if (isCancelled) throw new HamsterLanguageException(createExceptionValue('CancellationException'));
    if (!outcome.error) return outcome.value;
    if (!(outcome.error instanceof HamsterLanguageException)) throw outcome.error;
    throw new HamsterLanguageException(createExceptionValue(
        'ExecutionException', [outcome.error.message], outcome.error.value));
}

function requireExecutorTask(task: unknown): LibraryObject {
    if (task === null || task === undefined) {
        throw queueException('NullPointerException', 'An executor cannot run a null task');
    }
    return task as LibraryObject;
}

function queueException(typeName: string, message: string): Error {
    const error = new Error(message);
    error.hamsterExceptionType = typeName;
    return error;
}

function timerArgumentError(message: string): Error {
    const error = new Error(message);
    error.hamsterExceptionType = 'IllegalArgumentException';
    return error;
}

/**
 * Normalise the `schedule`/`scheduleAtFixedRate` overloads — `(task, delay)`,
 * `(task, Date)`, `(task, delay, period)`, `(task, Date, period)` — to an
 * absolute first execution time and a period (0 = run once).
 */
function timerScheduleArguments(
    methodName: string,
    args: unknown[],
    nowMillis: number
): { task: unknown; firstExecutionMillis: number; periodMillis: number; isFixedRate: boolean } {
    const isFixedRate = methodName === 'scheduleAtFixedRate';
    if (args.length !== 2 && args.length !== 3) {
        throw new Error('Timer.' + methodName + ' expects (task, delay or Date[, period])');
    }
    if (isFixedRate && args.length !== 3) {
        throw new Error('Timer.scheduleAtFixedRate expects (task, delay or Date, period)');
    }
    const [task, when, period] = args;
    if (!isLibraryInstance(task, 'TimerTask')) {
        throw new Error('Timer.' + methodName + ' expects a TimerTask');
    }
    let firstExecutionMillis: number;
    const date = when as LibraryObject;
    if (when && typeof when === 'object' && typeof date.__epochMillis === 'number') {
        if (date.__epochMillis < 0) throw timerArgumentError('Illegal execution time.');
        firstExecutionMillis = date.__epochMillis;
    } else {
        const delay = Number(when);
        if (!Number.isFinite(delay)) throw new Error('Timer.' + methodName + ' expects a delay or a Date');
        if (delay < 0) throw timerArgumentError('Negative delay.');
        firstExecutionMillis = nowMillis + Math.trunc(delay);
    }
    let periodMillis = 0;
    if (args.length === 3) {
        periodMillis = Math.trunc(Number(period));
        if (!(periodMillis > 0)) throw timerArgumentError('Non-positive period.');
    }
    return { task, firstExecutionMillis, periodMillis, isFixedRate };
}

/**
 * `java.util.Timer` and `TimerTask` members. Scheduling lives in the
 * scheduler because tasks run on their own cooperatively-scheduled thread
 * and wait on the simulation clock.
 */
export function tryTimerOperation(
    receiverValue: unknown,
    methodName: string,
    args: unknown[],
    state: ThreadState
): unknown {
    const receiver = receiverValue as LibraryObject;
    const isTimer = isLibraryInstance(receiver, 'Timer');
    const isTimerTask = isLibraryInstance(receiver, 'TimerTask');
    if (!isTimer && !isTimerTask) return TIMER_OPERATION_NOT_HANDLED;
    const scheduler = state.scheduler;
    if (!scheduler) throw new Error(receiver.className + '.' + methodName + ' needs the thread scheduler');

    try {
        if (isTimerTask) {
            if (methodName === 'cancel' && args.length === 0) return scheduler.cancelTimerTask(receiver);
            if (methodName === 'scheduledExecutionTime' && args.length === 0) {
                return scheduler.timerTaskScheduledExecutionTime(receiver);
            }
            return TIMER_OPERATION_NOT_HANDLED;
        }
        switch (methodName) {
            case 'schedule':
            case 'scheduleAtFixedRate': {
                const request = timerScheduleArguments(methodName, args, scheduler.currentTimeMillis());
                scheduler.scheduleTimerTask(
                    receiver, request.task, request.firstExecutionMillis, request.periodMillis, request.isFixedRate
                );
                return undefined;
            }
            case 'cancel':
                scheduler.cancelTimer(receiver);
                return undefined;
            case 'purge':
                return scheduler.purgeTimer(receiver);
            default:
                return TIMER_OPERATION_NOT_HANDLED;
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
}
