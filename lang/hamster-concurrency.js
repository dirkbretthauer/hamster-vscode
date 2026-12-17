/**
 * Thread, monitor, java.util.concurrent and java.util.Timer operations on
 * library objects. They run in the runner, not the synchronous runtime adapter,
 * because they must block, which means yielding to the scheduler.
 *
 * The runner imports these adapters, and they call back into the runner to
 * look up and run user methods such as `run()` and `call()`. The cycle is safe
 * because neither module uses the other's bindings while it is being loaded.
 */
import {
    HamsterLanguageException,
    createExceptionValue,
    javaException,
    normalizeBuiltinFailure,
} from './hamster-exceptions.js';
import { findMethod, invokeObjectMethodGen } from './hamster-runner.js';

/** Returned by `tryThreadOperationGen` when the call is not a thread/monitor operation. */
export const THREAD_OPERATION_NOT_HANDLED = Symbol('threadOperationNotHandled');

/** Members that act on the thread behind a hamster or `Runnable` object. */
const THREAD_INSTANCE_OPERATIONS = new Set([
    'start', 'join', 'interrupt', 'isInterrupted', 'isAlive', 'stop',
    'setDaemon', 'isDaemon', 'setPriority', 'getPriority', 'setName', 'getName',
]);

/** Monitor members, legal on any object. */
const MONITOR_OPERATIONS = new Set(['wait', 'notify', 'notifyAll']);

function requireThreadPriority(value) {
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
export function* tryThreadOperationGen(receiver, methodName, args, state, loc) {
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
                return Boolean(thread) && thread.status !== scheduler.ThreadStatus.TERMINATED &&
                    thread.status !== scheduler.ThreadStatus.NEW;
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
export function* tryThreadStaticGen(methodName, args, state) {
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

function isLibraryInstance(value, className) {
    return Boolean(value) && typeof value === 'object' && value.__kind === 'object' &&
        value.className === className;
}

export const CONCURRENT_OPERATION_NOT_HANDLED = Symbol('concurrentOperationNotHandled');

function isConcurrentLibraryInstance(value, className) {
    return Boolean(value) && typeof value === 'object' &&
        (value.__kind === 'object' || value.__kind === 'condition') &&
        value.className?.slice(value.className.lastIndexOf('.') + 1) === className;
}

function requireConcurrentArity(className, methodName, args, expectedCount) {
    if (args.length !== expectedCount) {
        const error = new Error(
            `${className}.${methodName} expects ${expectedCount} argument${expectedCount === 1 ? '' : 's'}`
        );
        error.hamsterExceptionType = 'IllegalArgumentException';
        throw error;
    }
}

export function* tryConcurrentOperationGen(receiver, methodName, args, state) {
    const scheduler = state.scheduler;
    if (!scheduler) return CONCURRENT_OPERATION_NOT_HANDLED;

    try {
        if (isConcurrentLibraryInstance(receiver, 'AtomicBoolean') &&
            methodName === 'compareAndSet') {
            requireConcurrentArity('AtomicBoolean', methodName, args, 2);
            const changed = state.runtime.callMethod(receiver, methodName, args);
            if (!changed) yield* scheduler.yieldNow();
            return changed;
        }

        if (isConcurrentLibraryInstance(receiver, 'Semaphore')) {
            switch (methodName) {
                case 'acquire':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    yield* scheduler.semaphoreAcquire(receiver, args.length ? args[0] : 1);
                    return undefined;
                case 'acquireUninterruptibly':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    yield* scheduler.semaphoreAcquire(receiver, args.length ? args[0] : 1, false);
                    return undefined;
                case 'release':
                    if (args.length > 1) requireConcurrentArity('Semaphore', methodName, args, 0);
                    scheduler.semaphoreRelease(receiver, args.length ? args[0] : 1);
                    return undefined;
                case 'availablePermits':
                    requireConcurrentArity('Semaphore', methodName, args, 0);
                    return scheduler.semaphoreAvailablePermits(receiver);
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'ReentrantLock')) {
            switch (methodName) {
                case 'lock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    yield* scheduler.lock(receiver);
                    return undefined;
                case 'unlock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    scheduler.unlock(receiver);
                    return undefined;
                case 'tryLock':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.tryLock(receiver);
                case 'isLocked':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockIsLocked(receiver);
                case 'isHeldByCurrentThread':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockIsHeldByCurrentThread(receiver);
                case 'getHoldCount':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.lockHoldCount(receiver);
                case 'newCondition':
                    requireConcurrentArity('ReentrantLock', methodName, args, 0);
                    return scheduler.newCondition(receiver);
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'Condition')) {
            switch (methodName) {
                case 'await':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    yield* scheduler.conditionAwait(receiver);
                    return undefined;
                case 'signal':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    scheduler.conditionSignal(receiver);
                    return undefined;
                case 'signalAll':
                    requireConcurrentArity('Condition', methodName, args, 0);
                    scheduler.conditionSignal(receiver, true);
                    return undefined;
                default:
                    return CONCURRENT_OPERATION_NOT_HANDLED;
            }
        }

        if (isConcurrentLibraryInstance(receiver, 'CountDownLatch')) {
            return yield* callCountDownLatchGen(scheduler, receiver, methodName, args);
        }
        if (isConcurrentLibraryInstance(receiver, 'CyclicBarrier')) {
            return yield* callCyclicBarrierGen(scheduler, receiver, methodName, args, state);
        }
        if (isConcurrentLibraryInstance(receiver, 'Exchanger') && methodName === 'exchange') {
            requireConcurrentArity('Exchanger', methodName, args, 1);
            return yield* scheduler.exchange(receiver, args[0]);
        }
        if (isConcurrentLibraryInstance(receiver, 'FutureTask')) {
            return yield* callFutureTaskGen(scheduler, receiver, methodName, args, state);
        }
        if (isConcurrentLibraryInstance(receiver, 'ExecutorService')) {
            return yield* callExecutorServiceGen(scheduler, receiver, methodName, args, state);
        }
        const queueClassName = blockingQueueClassName(receiver);
        if (queueClassName) {
            return yield* callBlockingQueueGen(scheduler, receiver, queueClassName, methodName, args);
        }
    } catch (error) {
        throw normalizeBuiltinFailure(error);
    }
    return CONCURRENT_OPERATION_NOT_HANDLED;
}

const BLOCKING_QUEUE_CLASS_NAMES = new Set(['ArrayBlockingQueue', 'LinkedBlockingQueue', 'SynchronousQueue']);

function blockingQueueClassName(receiver) {
    if (!receiver || typeof receiver !== 'object' || receiver.__kind !== 'object') return null;
    const name = String(receiver.className ?? '');
    const simpleName = name.slice(name.lastIndexOf('.') + 1);
    return BLOCKING_QUEUE_CLASS_NAMES.has(simpleName) ? simpleName : null;
}

function* callCountDownLatchGen(scheduler, latch, methodName, args) {
    switch (methodName) {
        case 'await':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            yield* scheduler.latchAwait(latch);
            return undefined;
        case 'countDown':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            scheduler.latchCountDown(latch);
            return undefined;
        case 'getCount':
            requireConcurrentArity('CountDownLatch', methodName, args, 0);
            return scheduler.latchCount(latch);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function* callCyclicBarrierGen(scheduler, barrier, methodName, args, state) {
    switch (methodName) {
        case 'await': {
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            const action = barrier.barrierAction;
            const runBarrierAction = action
                ? () => invokeObjectMethodGen(action, 'run', [], state)
                : null;
            return yield* scheduler.barrierAwait(barrier, runBarrierAction);
        }
        case 'reset':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            scheduler.barrierReset(barrier);
            return undefined;
        case 'getParties':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierParties(barrier);
        case 'getNumberWaiting':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierNumberWaiting(barrier);
        case 'isBroken':
            requireConcurrentArity('CyclicBarrier', methodName, args, 0);
            return scheduler.barrierIsBroken(barrier);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

// ── FutureTask, ExecutorService and Thread targets ──────────────────────────

/** Runs a `Runnable` given to `new Thread(...)` or an executor; a FutureTask runs its task. */
function* runRunnableGen(target, state) {
    if (target === null || target === undefined) return undefined;
    if (isConcurrentLibraryInstance(target, 'FutureTask')) return yield* runFutureTaskGen(target, state);
    return yield* invokeObjectMethodGen(target, 'run', [], state);
}

/**
 * Runs a FutureTask once. As in Java, a Java exception thrown by the task is
 * kept for `get()` instead of ending the thread; an internal error is still
 * reported.
 */
function* runFutureTaskGen(future, state) {
    const scheduler = state.scheduler;
    if (!scheduler.futureTaskClaim(future)) return undefined;
    let outcome;
    try {
        if (future.usesCall) {
            outcome = { value: yield* invokeObjectMethodGen(future.task, 'call', [], state) };
        } else {
            yield* invokeObjectMethodGen(future.task, 'run', [], state);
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
function* futureTaskGetGen(scheduler, future) {
    yield* scheduler.futureTaskAwait(future);
    const { isCancelled, outcome } = scheduler.futureTaskStatus(future);
    if (isCancelled) throw new HamsterLanguageException(createExceptionValue('CancellationException'));
    if (!outcome.error) return outcome.value;
    if (!(outcome.error instanceof HamsterLanguageException)) throw outcome.error;
    throw new HamsterLanguageException(createExceptionValue(
        'ExecutionException', [outcome.error.message], outcome.error.value));
}

function* callFutureTaskGen(scheduler, future, methodName, args, state) {
    switch (methodName) {
        case 'run':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return yield* runFutureTaskGen(future, state);
        case 'get':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return yield* futureTaskGetGen(scheduler, future);
        case 'isDone':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return scheduler.futureTaskStatus(future).isDone;
        case 'isCancelled':
            requireConcurrentArity('FutureTask', methodName, args, 0);
            return scheduler.futureTaskStatus(future).isCancelled;
        case 'cancel':
            requireConcurrentArity('FutureTask', methodName, args, 1);
            return scheduler.futureTaskCancel(future, Boolean(args[0]));
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function requireExecutorTask(task) {
    if (task === null || task === undefined) {
        throw queueException('NullPointerException', 'An executor cannot run a null task');
    }
    return task;
}

function* callExecutorServiceGen(scheduler, executor, methodName, args, state) {
    switch (methodName) {
        case 'execute':
            requireConcurrentArity('ExecutorService', methodName, args, 1);
            scheduler.executorExecute(executor, requireExecutorTask(args[0]), runRunnableGen);
            return undefined;
        case 'submit': {
            if (args.length !== 2) requireConcurrentArity('ExecutorService', methodName, args, 1);
            const task = requireExecutorTask(args[0]);
            // submit(Callable) keeps call()'s result; submit(Runnable[, result]) runs run().
            const isCallable = args.length === 1 && task.__className &&
                findMethod(state, task.__className, 'call', 0, false);
            const future = state.runtime.createObject('FutureTask',
                isCallable ? [task] : [task, args.length > 1 ? args[1] : null]);
            scheduler.executorExecute(executor, future, runRunnableGen);
            return future;
        }
        case 'shutdown':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            scheduler.executorShutdown(executor);
            return undefined;
        case 'shutdownNow': {
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            const pending = state.runtime.createObject('ArrayList', []);
            pending.values.push(...scheduler.executorShutdownNow(executor));
            return pending;
        }
        case 'isShutdown':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            return scheduler.executorIsShutdown(executor);
        case 'isTerminated':
            requireConcurrentArity('ExecutorService', methodName, args, 0);
            return scheduler.executorIsTerminated(executor);
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function queueException(typeName, message) {
    const error = new Error(message);
    error.hamsterExceptionType = typeName;
    return error;
}

function* callBlockingQueueGen(scheduler, queue, className, methodName, args) {
    switch (methodName) {
        case 'put':
            requireConcurrentArity(className, methodName, args, 1);
            yield* scheduler.queuePut(queue, args[0]);
            return undefined;
        case 'take':
            requireConcurrentArity(className, methodName, args, 0);
            return yield* scheduler.queueTake(queue);
        case 'offer':
            requireConcurrentArity(className, methodName, args, 1);
            return scheduler.queueOffer(queue, args[0]);
        case 'add':
            requireConcurrentArity(className, methodName, args, 1);
            if (!scheduler.queueOffer(queue, args[0])) {
                throw queueException('IllegalStateException', 'Queue full');
            }
            return true;
        case 'poll':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queuePoll(queue);
        case 'remove': {
            requireConcurrentArity(className, methodName, args, 0);
            const head = scheduler.queuePoll(queue);
            if (head === null) throw queueException('NoSuchElementException', className + ' is empty');
            return head;
        }
        case 'peek':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queuePeek(queue);
        case 'element': {
            requireConcurrentArity(className, methodName, args, 0);
            const head = scheduler.queuePeek(queue);
            if (head === null) throw queueException('NoSuchElementException', className + ' is empty');
            return head;
        }
        case 'size':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueSize(queue);
        case 'isEmpty':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueSize(queue) === 0;
        case 'remainingCapacity':
            requireConcurrentArity(className, methodName, args, 0);
            return scheduler.queueRemainingCapacity(queue);
        case 'clear':
            requireConcurrentArity(className, methodName, args, 0);
            scheduler.queueClear(queue);
            return undefined;
        default:
            return CONCURRENT_OPERATION_NOT_HANDLED;
    }
}

function timerArgumentError(message) {
    const error = new Error(message);
    error.hamsterExceptionType = 'IllegalArgumentException';
    return error;
}

/**
 * Normalise the `schedule`/`scheduleAtFixedRate` overloads — `(task, delay)`,
 * `(task, Date)`, `(task, delay, period)`, `(task, Date, period)` — to an
 * absolute first execution time and a period (0 = run once).
 */
function timerScheduleArguments(methodName, args, nowMillis) {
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
    let firstExecutionMillis;
    if (when && typeof when === 'object' && typeof when.__epochMillis === 'number') {
        if (when.__epochMillis < 0) throw timerArgumentError('Illegal execution time.');
        firstExecutionMillis = when.__epochMillis;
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
export function tryTimerOperation(receiver, methodName, args, state) {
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
