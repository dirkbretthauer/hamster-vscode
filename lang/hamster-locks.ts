/**
 * Monitors (`synchronized`, `wait`/`notify`), `ReentrantLock`, `Condition` and
 * `Semaphore` for the cooperative scheduler, which spreads `operations` into
 * its scheduler object and calls the other hooks from its thread life cycle.
 */
import { ThreadStatus, park, interruptedError, schedulerError, javaException } from './hamster-parking.ts';
import type { RunnerGenerator, SchedulerThread } from './hamster-state.ts';
import type { SchedulerContext } from './hamster-scheduler.ts';
import type { SemaphoreObject } from './hamster-java-concurrent.ts';

/** The monitor of one object, for `synchronized` and `wait`/`notify`. */
export interface MonitorRecord {
    kind: 'monitor';
    lock: unknown;
    owner: SchedulerThread | null;
    depth: number;
    entryQueue: SchedulerThread[];
    waitSet: SchedulerThread[];
}

export interface ReentrantLockRecord {
    kind: 'reentrantLock';
    lock: unknown;
    owner: SchedulerThread | null;
    depth: number;
    entryQueue: SchedulerThread[];
}

interface SemaphoreWaiter {
    thread: SchedulerThread;
    permits: number;
    granted: boolean;
    interruptible: boolean;
}

export interface SemaphoreRecord {
    kind: 'semaphore';
    semaphore: SemaphoreObject;
    permits: number;
    waiters: SemaphoreWaiter[];
}

export interface ConditionRecord {
    kind: 'condition';
    lockRecord: ReentrantLockRecord;
    waiters: { thread: SchedulerThread; depth: number }[];
}

/** What `ReentrantLock.newCondition()` returns. */
export interface ConditionObject {
    __kind: 'condition';
    className: 'Condition';
}

/** Monitors, `ReentrantLock`, `Condition` and `Semaphore`: the scheduler's `locks` facility. */
export interface LockOperations {
    enterMonitor(lock: unknown): RunnerGenerator<void>;
    exitMonitor(lock: unknown): void;
    monitorWait(lock: unknown, milliseconds: number): RunnerGenerator<void>;
    monitorNotify(lock: unknown, all: boolean): void;
    semaphoreAcquire(semaphore: SemaphoreObject, permits?: unknown, interruptible?: boolean): RunnerGenerator<void>;
    semaphoreRelease(semaphore: SemaphoreObject, permits?: unknown): void;
    semaphoreAvailablePermits(semaphore: SemaphoreObject): number;
    lock(lock: unknown): RunnerGenerator<void>;
    tryLock(lock: unknown): boolean;
    unlock(lock: unknown): void;
    lockIsLocked(lock: unknown): boolean;
    lockIsHeldByCurrentThread(lock: unknown): boolean;
    lockHoldCount(lock: unknown): number;
    newCondition(lock: unknown): ConditionObject;
    conditionAwait(condition: unknown): RunnerGenerator<void>;
    conditionSignal(condition: unknown, all?: boolean): void;
}

/** A record a thread blocked on a lock-like object waits on. */
export type LockRecord = MonitorRecord | ReentrantLockRecord | SemaphoreRecord | ConditionRecord;

export function createLocks(context: Pick<SchedulerContext, 'programState' | 'currentThread' | 'wakeStepAfter'>) {
    const { programState, currentThread: optionalCurrentThread, wakeStepAfter } = context;
    // Lock operations run on a scheduler thread, so one is always current.
    const currentThread = () => optionalCurrentThread()!;
    const reentrantLocks = new Map<unknown, ReentrantLockRecord>();
    const semaphores = new Map<SemaphoreObject, SemaphoreRecord>();
    const conditions = new Map<unknown, ConditionRecord>();

    // ── monitors ────────────────────────────────────────────────────────────

    function monitorFor(lock: unknown): MonitorRecord {
        let monitor = programState.monitors.get(lock);
        if (!monitor) {
            monitor = { kind: 'monitor' as const, lock, owner: null, depth: 0, entryQueue: [], waitSet: [] };
            programState.monitors.set(lock, monitor);
        }
        return monitor;
    }

    function acquire(monitor: MonitorRecord, thread: SchedulerThread, depth: number): void {
        monitor.owner = thread;
        monitor.depth = depth;
        if (!thread.monitorsHeld.includes(monitor)) thread.monitorsHeld.push(monitor);
    }

    function releaseFully(monitor: MonitorRecord, thread: SchedulerThread): number {
        const depth = monitor.depth;
        monitor.owner = null;
        monitor.depth = 0;
        const index = thread.monitorsHeld.indexOf(monitor);
        if (index >= 0) thread.monitorsHeld.splice(index, 1);
        admitNextOwner(monitor);
        return depth;
    }

    /**
     * Hand the monitor straight to the next queued thread. Ownership must
     * transfer here rather than being left for the woken thread to take: if the
     * monitor were briefly unowned, a thread that is merely runnable could
     * acquire it first and two threads would end up inside the section.
     */
    function admitNextOwner(monitor: MonitorRecord): void {
        if (monitor.owner !== null || monitor.entryQueue.length === 0) return;
        const next = monitor.entryQueue.shift()!; // checked non-empty above
        next.blockedOn = null;
        next.status = ThreadStatus.RUNNABLE;
        acquire(monitor, next, next.pendingReentryDepth || 1);
        next.pendingReentryDepth = 0;
    }

    /** Ends a thread's `wait()` (timed out or interrupted): it must re-acquire the monitor before continuing. */
    function requeueMonitorWaiter(thread: SchedulerThread): void {
        // Called only for a thread waiting in a monitor's wait set.
        const monitor = thread.blockedOn as MonitorRecord;
        const waiting = monitor.waitSet.indexOf(thread);
        if (waiting >= 0) monitor.waitSet.splice(waiting, 1);
        thread.wakeAtStep = null;
        thread.status = ThreadStatus.BLOCKED;
        monitor.entryQueue.push(thread);
        admitNextOwner(monitor);
    }

    function lockFor(lock: unknown): ReentrantLockRecord {
        let record = reentrantLocks.get(lock);
        if (!record) {
            record = { kind: 'reentrantLock' as const, lock, owner: null, depth: 0, entryQueue: [] };
            reentrantLocks.set(lock, record);
        }
        return record;
    }

    function acquireLock(record: ReentrantLockRecord, thread: SchedulerThread, depth = 1): void {
        record.owner = thread;
        record.depth = depth;
        if (!thread.locksHeld.includes(record)) thread.locksHeld.push(record);
    }

    function admitNextLockOwner(record: ReentrantLockRecord): void {
        if (record.owner !== null || record.entryQueue.length === 0) return;
        const next = record.entryQueue.shift()!; // checked non-empty above
        next.blockedOn = null;
        next.status = ThreadStatus.RUNNABLE;
        acquireLock(record, next, next.pendingReentryDepth || 1);
        next.pendingReentryDepth = 0;
    }

    function semaphoreFor(semaphore: SemaphoreObject): SemaphoreRecord {
        let record = semaphores.get(semaphore);
        if (!record) {
            record = {
                kind: 'semaphore' as const,
                semaphore,
                permits: semaphore.initialPermits,
                waiters: [],
            };
            semaphores.set(semaphore, record);
        }
        return record;
    }

    function grantSemaphoreWaiters(record: SemaphoreRecord): void {
        while (record.waiters.length > 0) {
            const waiter = record.waiters[0];
            if (waiter.permits > record.permits) return;
            record.waiters.shift();
            record.permits -= waiter.permits;
            waiter.granted = true;
            waiter.thread.blockedOn = null;
            waiter.thread.status = ThreadStatus.RUNNABLE;
        }
    }

    function moveConditionWaiterToLock(conditionRecord: ConditionRecord, thread: SchedulerThread): void {
        const lock = conditionRecord.lockRecord;
        const index = conditionRecord.waiters.findIndex(waiter => waiter.thread === thread);
        if (index < 0) return;
        const [waiter] = conditionRecord.waiters.splice(index, 1);
        thread.pendingReentryDepth = waiter.depth;
        thread.status = ThreadStatus.BLOCKED;
        thread.blockedOn = lock;
        lock.entryQueue.push(thread);
        admitNextLockOwner(lock);
    }

    const operations: LockOperations = {
        // ── monitors ────────────────────────────────────────────────────────

        *enterMonitor(lock: unknown): RunnerGenerator<void> {
            const thread = currentThread();
            const monitor = monitorFor(lock);
            if (monitor.owner === null) {
                acquire(monitor, thread, 1);
                return;
            }
            if (monitor.owner === thread) {
                monitor.depth += 1;   // re-entrant
                return;
            }
            thread.pendingReentryDepth = 1;
            thread.status = ThreadStatus.BLOCKED;
            thread.blockedOn = monitor;
            monitor.entryQueue.push(thread);
            yield* park(thread, () => thread.status === ThreadStatus.BLOCKED);
            // `admitNextOwner` already handed the monitor to this thread.
        },

        exitMonitor(lock: unknown): void {
            const thread = currentThread();
            const monitor = programState.monitors.get(lock);
            if (!monitor || monitor.owner !== thread) return;
            monitor.depth -= 1;
            if (monitor.depth === 0) {
                monitor.owner = null;
                const index = thread.monitorsHeld.indexOf(monitor);
                if (index >= 0) thread.monitorsHeld.splice(index, 1);
                admitNextOwner(monitor);
            }
        },

        *monitorWait(lock: unknown, milliseconds: number): RunnerGenerator<void> {
            const thread = currentThread();
            const monitor = programState.monitors.get(lock);
            if (!monitor || monitor.owner !== thread) {
                throw schedulerError('wait requires the monitor of the object (use synchronized)');
            }
            // The full re-entrancy depth is restored on wake, so a thread that
            // entered three times still holds it three times afterwards.
            thread.pendingReentryDepth = releaseFully(monitor, thread);
            thread.status = ThreadStatus.WAITING;
            thread.blockedOn = monitor;
            monitor.waitSet.push(thread);
            if (milliseconds) {
                thread.status = ThreadStatus.TIMED_WAITING;
                thread.wakeAtStep = wakeStepAfter(milliseconds);
            }

            const isWaiting = () =>
                thread.status === ThreadStatus.WAITING || thread.status === ThreadStatus.TIMED_WAITING;
            yield* park(thread, () => isWaiting() && !thread.interrupted);
            // Interrupted before waiting; an interrupt during the wait requeues the thread itself.
            if (isWaiting()) requeueMonitorWaiter(thread);

            // Signalled, timed out or interrupted: re-acquire before continuing (FR-022).
            yield* park(thread, () => thread.status === ThreadStatus.BLOCKED);
            thread.blockedOn = null;
            if (thread.interrupted) {
                thread.interrupted = false;
                throw interruptedError('wait');
            }
        },

        monitorNotify(lock: unknown, all: boolean): void {
            const thread = currentThread();
            const monitor = programState.monitors.get(lock);
            if (!monitor || monitor.owner !== thread) {
                throw schedulerError((all ? 'notifyAll' : 'notify') +
                    ' requires the monitor of the object (use synchronized)');
            }
            const waking = all ? monitor.waitSet.splice(0) : monitor.waitSet.splice(0, 1);
            for (const woken of waking) {
                woken.wakeAtStep = null;
                woken.status = ThreadStatus.BLOCKED;
                woken.blockedOn = monitor;
                monitor.entryQueue.push(woken);
            }
        },

        // ── java.util.concurrent synchronization primitives ────────────────

        *semaphoreAcquire(semaphore: SemaphoreObject, permits: unknown = 1, interruptible = true): RunnerGenerator<void> {
            const count = Number(permits);
            if (!Number.isInteger(count) || count <= 0) {
                throw javaException('IllegalArgumentException', 'Semaphore permits must be positive');
            }
            const record = semaphoreFor(semaphore);
            if (record.waiters.length === 0 && record.permits >= count) {
                record.permits -= count;
                return;
            }
            const thread = currentThread();
            const waiter = { thread, permits: count, granted: false, interruptible };
            record.waiters.push(waiter);
            thread.status = ThreadStatus.BLOCKED;
            thread.blockedOn = record;
            yield* park(thread, () => !waiter.granted, 'Semaphore.acquire', interruptible ? () => {
                const index = record.waiters.indexOf(waiter);
                if (index >= 0) record.waiters.splice(index, 1);
                grantSemaphoreWaiters(record);
            } : undefined);
        },

        semaphoreRelease(semaphore: SemaphoreObject, permits: unknown = 1): void {
            const count = Number(permits);
            if (!Number.isInteger(count) || count <= 0) {
                throw javaException('IllegalArgumentException', 'Semaphore permits must be positive');
            }
            const record = semaphoreFor(semaphore);
            record.permits += count;
            grantSemaphoreWaiters(record);
        },

        semaphoreAvailablePermits(semaphore: SemaphoreObject): number {
            return semaphoreFor(semaphore).permits;
        },

        *lock(lock: unknown): RunnerGenerator<void> {
            const thread = currentThread();
            const record = lockFor(lock);
            if (record.owner === null) {
                acquireLock(record, thread);
                return;
            }
            if (record.owner === thread) {
                record.depth += 1;
                return;
            }
            thread.pendingReentryDepth = 1;
            thread.status = ThreadStatus.BLOCKED;
            thread.blockedOn = record;
            record.entryQueue.push(thread);
            yield* park(thread, () => thread.status === ThreadStatus.BLOCKED);
        },

        tryLock(lock: unknown): boolean {
            const thread = currentThread();
            const record = lockFor(lock);
            if (record.owner === null) {
                acquireLock(record, thread);
                return true;
            }
            if (record.owner === thread) {
                record.depth += 1;
                return true;
            }
            return false;
        },

        unlock(lock: unknown): void {
            const thread = currentThread();
            const record = reentrantLocks.get(lock);
            if (!record || record.owner !== thread) {
                throw javaException('IllegalMonitorStateException', 'Current hamster does not own this lock');
            }
            record.depth -= 1;
            if (record.depth === 0) {
                record.owner = null;
                const index = thread.locksHeld.indexOf(record);
                if (index >= 0) thread.locksHeld.splice(index, 1);
                admitNextLockOwner(record);
            }
        },

        lockIsLocked(lock: unknown): boolean {
            return (reentrantLocks.get(lock)?.owner ?? null) !== null;
        },

        lockIsHeldByCurrentThread(lock: unknown): boolean {
            return reentrantLocks.get(lock)?.owner === currentThread();
        },

        lockHoldCount(lock: unknown): number {
            const record = reentrantLocks.get(lock);
            return record?.owner === currentThread() ? record.depth : 0;
        },

        newCondition(lock: unknown): ConditionObject {
            const record = lockFor(lock);
            const condition: ConditionObject = { __kind: 'condition', className: 'Condition' };
            conditions.set(condition, { kind: 'condition' as const, lockRecord: record, waiters: [] });
            return condition;
        },

        *conditionAwait(condition: unknown): RunnerGenerator<void> {
            const thread = currentThread();
            const conditionRecord = conditions.get(condition);
            if (!conditionRecord || conditionRecord.lockRecord.owner !== thread) {
                throw javaException('IllegalMonitorStateException', 'Condition.await requires owning its lock');
            }
            const lock = conditionRecord.lockRecord;
            const depth = lock.depth;
            const index = thread.locksHeld.indexOf(lock);
            if (index >= 0) thread.locksHeld.splice(index, 1);
            lock.owner = null;
            lock.depth = 0;
            const waiter = { thread, depth };
            conditionRecord.waiters.push(waiter);
            thread.status = ThreadStatus.WAITING;
            thread.blockedOn = conditionRecord;
            admitNextLockOwner(lock);
            yield* park(thread, () =>
                thread.status === ThreadStatus.WAITING || thread.status === ThreadStatus.BLOCKED);
            thread.blockedOn = null;
            if (thread.interrupted) {
                thread.interrupted = false;
                throw interruptedError('Condition.await');
            }
        },

        conditionSignal(condition: unknown, all = false): void {
            const conditionRecord = conditions.get(condition);
            if (!conditionRecord || conditionRecord.lockRecord.owner !== currentThread()) {
                throw javaException('IllegalMonitorStateException', 'Condition.signal requires owning its lock');
            }
            const waking = all ? conditionRecord.waiters.splice(0) : conditionRecord.waiters.splice(0, 1);
            for (const waiter of waking) {
                const thread = waiter.thread;
                thread.pendingReentryDepth = waiter.depth;
                thread.status = ThreadStatus.BLOCKED;
                thread.blockedOn = conditionRecord.lockRecord;
                conditionRecord.lockRecord.entryQueue.push(thread);
            }
        },
    };

    /**
     * Ends `target`'s wait on a condition, semaphore or monitor so it can see its
     * interrupt flag; false when it waits on none of them.
     */
    function interruptWait(target: SchedulerThread): boolean {
        if (target.status === ThreadStatus.WAITING &&
            target.blockedOn?.kind === 'condition') {
            moveConditionWaiterToLock(target.blockedOn, target);
            return true;
        }
        if (target.status === ThreadStatus.BLOCKED &&
            target.blockedOn?.kind === 'semaphore') {
            const record = target.blockedOn;
            const index = record.waiters.findIndex(waiter => waiter.thread === target);
            if (index >= 0 && !record.waiters[index].interruptible) return true;
            if (index >= 0) record.waiters.splice(index, 1);
            target.blockedOn = null;
            target.status = ThreadStatus.RUNNABLE;
            grantSemaphoreWaiters(record);
            return true;
        }
        if ((target.status === ThreadStatus.WAITING || target.status === ThreadStatus.TIMED_WAITING) &&
            target.blockedOn?.kind === 'monitor') {
            // `monitorWait` throws once it holds the monitor again.
            requeueMonitorWaiter(target);
            return true;
        }
        return false;
    }

    /** Removes a terminating thread from every entry queue, wait set and waiter list. */
    function unqueue(thread: SchedulerThread): void {
        for (const monitor of programState.monitors.values()) {
            const queued = monitor.entryQueue.indexOf(thread);
            if (queued >= 0) monitor.entryQueue.splice(queued, 1);
            const waiting = monitor.waitSet.indexOf(thread);
            if (waiting >= 0) monitor.waitSet.splice(waiting, 1);
        }
        for (const record of reentrantLocks.values()) {
            const queued = record.entryQueue.indexOf(thread);
            if (queued >= 0) record.entryQueue.splice(queued, 1);
            for (const condition of conditions.values()) {
                const waiting = condition.waiters.findIndex(waiter => waiter.thread === thread);
                if (waiting >= 0) condition.waiters.splice(waiting, 1);
            }
        }
        for (const record of semaphores.values()) {
            const waiting = record.waiters.findIndex(waiter => waiter.thread === thread);
            if (waiting >= 0) record.waiters.splice(waiting, 1);
        }
    }

    /** Hands every monitor and lock a terminating thread holds to its next waiter. */
    function releaseHeld(thread: SchedulerThread): void {
        for (const monitor of [...thread.monitorsHeld]) {
            monitor.owner = null;
            monitor.depth = 0;
            admitNextOwner(monitor);
        }
        thread.monitorsHeld.length = 0;
        for (const record of [...thread.locksHeld]) {
            record.owner = null;
            record.depth = 0;
            admitNextLockOwner(record);
        }
        thread.locksHeld.length = 0;
    }

    function reset(): void {
        programState.monitors.clear();
        reentrantLocks.clear();
        semaphores.clear();
        conditions.clear();
    }

    return { operations, requeueMonitorWaiter, interruptWait, unqueue, releaseHeld, reset };
}
