/**
 * Thread states, the one loop every blocked scheduler thread waits in, and the
 * errors blocking operations throw. Shared by the scheduler and its lock,
 * coordinator and timer modules; imports nothing.
 */
export const ThreadStatus = Object.freeze({
    NEW: 'new',
    RUNNABLE: 'runnable',
    RUNNING: 'running',
    BLOCKED: 'blocked',
    WAITING: 'waiting',
    TIMED_WAITING: 'timedWaiting',
    JOINING: 'joining',
    TERMINATED: 'terminated',
});

/** Yielded while a thread is parked; never becomes `lastInstruction`. */
export const BLOCKED_YIELD = Object.freeze({ kind: 'blocked' });

export function interruptedError(operation) {
    const error = new Error(operation + ' was interrupted');
    error.hamsterExceptionType = 'InterruptedException';
    return error;
}

export function schedulerError(message) {
    return new Error(message);
}

/** An error the runner turns into a catchable Java exception of `typeName`. */
export function javaException(typeName, message) {
    const error = new Error(message);
    error.name = typeName;
    error.hamsterExceptionType = typeName;
    return error;
}

export function wakeWaiter(waiter) {
    waiter.done = true;
    const thread = waiter.thread;
    if (thread.status === ThreadStatus.TERMINATED) return;
    thread.blockedOn = null;
    thread.status = ThreadStatus.RUNNABLE;
}

export function removeWaiter(list, thread) {
    const index = list.findIndex(waiter => waiter.thread === thread);
    if (index >= 0) list.splice(index, 1);
    return index >= 0;
}

/**
 * Yields until `isParked()` turns false. With `onInterrupt`, the wait is
 * interruptible: a set flag is cleared, `onInterrupt` unlinks the thread,
 * and `operation` throws InterruptedException.
 */
export function* park(thread, isParked, operation, onInterrupt) {
    while (isParked()) {
        if (onInterrupt && thread.interrupted) {
            thread.interrupted = false;
            onInterrupt();
            thread.blockedOn = null;
            thread.status = ThreadStatus.RUNNABLE;
            throw interruptedError(operation);
        }
        yield BLOCKED_YIELD;
    }
}

/**
 * Parks the waiter's thread on `record` until another thread marks the
 * waiter done. An interrupt first unlinks it via `cancel`, then throws.
 */
export function* parkWaiter(record, waiter, cancel, operation) {
    const thread = waiter.thread;
    thread.status = ThreadStatus.WAITING;
    thread.blockedOn = record;
    yield* park(thread, () => !waiter.done, operation, cancel);
}

/** Java's interruptible blocking calls throw at once when the flag is already set. */
export function throwIfInterrupted(thread, operation) {
    if (!thread?.interrupted) return;
    thread.interrupted = false;
    throw interruptedError(operation);
}
