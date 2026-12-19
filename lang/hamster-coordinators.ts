/**
 * `java.util.concurrent` coordinators for the cooperative scheduler: latches,
 * barriers, exchangers, blocking queues, FutureTasks and thread pools. Each is
 * a record keyed by its runtime object whose waiters park in `parkWaiter`.
 */
import {
    ThreadStatus, BLOCKED_YIELD, parkWaiter, wakeWaiter, removeWaiter, throwIfInterrupted,
    interruptedError, javaException,
    type Waiter,
} from './hamster-parking.ts';
import type {
    BlockingQueueObject, CountDownLatchObject, CyclicBarrierObject, ExecutorServiceObject, FutureTaskObject,
} from './hamster-java-concurrent.ts';
import type { LibraryObject } from './hamster-java-value.ts';
import type { RunnerGenerator, SchedulerThread, ThreadState } from './hamster-state.ts';
import type { SchedulerContext } from './hamster-scheduler.ts';

/** `Integer.MAX_VALUE`, the capacity Java reports for an unbounded `LinkedBlockingQueue`. */
const JAVA_INT_MAX = 2147483647;

/** Record kinds of the `java.util.concurrent` hand-off/rendezvous objects parked threads wait on. */
const CoordinatorKind = Object.freeze({
    LATCH: 'countDownLatch',
    BARRIER: 'cyclicBarrier',
    EXCHANGER: 'exchanger',
    BLOCKING_QUEUE: 'blockingQueue',
    FUTURE_TASK: 'futureTask',
    EXECUTOR: 'executor',
});

/** A FutureTask's life cycle; Java keeps a running task NEW, here it is RUNNING so it can only run once. */
const FutureState = Object.freeze({
    NEW: 'new', RUNNING: 'running', DONE: 'done', CANCELLED: 'cancelled',
});
const COORDINATOR_KINDS = new Set<unknown>(Object.values(CoordinatorKind));

type FutureStateValue = (typeof FutureState)[keyof typeof FutureState];


interface ItemWaiter extends Waiter {
    item?: unknown;
    received?: unknown;
}

interface PoolWaiter extends Waiter {
    thread: SchedulerThread;
    task: unknown;
}

/** How a FutureTask ended: its value, or the failure `get()` rethrows. */
export interface FutureOutcome {
    value?: unknown;
    error?: unknown;
}

type RunTask = (task: unknown, state: ThreadState) => RunnerGenerator<unknown>;

/**
 * Latches, barriers, exchangers, blocking queues, `FutureTask`s and thread
 * pools: the scheduler's `coordinators` facility.
 */
export interface CoordinatorOperations {
    latchAwait(latch: CountDownLatchObject): RunnerGenerator<void>;
    latchCountDown(latch: CountDownLatchObject): void;
    latchCount(latch: CountDownLatchObject): number;
    /** Returns the arrival index; the last thread to arrive runs `runBarrierAction` first. */
    barrierAwait(barrier: CyclicBarrierObject, runBarrierAction: (() => RunnerGenerator<unknown>) | null): RunnerGenerator<number>;
    barrierReset(barrier: CyclicBarrierObject): void;
    barrierParties(barrier: CyclicBarrierObject): number;
    barrierNumberWaiting(barrier: CyclicBarrierObject): number;
    barrierIsBroken(barrier: CyclicBarrierObject): boolean;
    exchange(exchanger: LibraryObject, item: unknown): RunnerGenerator<unknown>;
    queuePut(queue: BlockingQueueObject, item: unknown): RunnerGenerator<void>;
    queueTake(queue: BlockingQueueObject): RunnerGenerator<unknown>;
    queueOffer(queue: BlockingQueueObject, item: unknown): boolean;
    queuePoll(queue: BlockingQueueObject): unknown;
    queuePeek(queue: BlockingQueueObject): unknown;
    queueSize(queue: BlockingQueueObject): number;
    queueRemainingCapacity(queue: BlockingQueueObject): number;
    queueClear(queue: BlockingQueueObject): void;
    futureTaskClaim(future: FutureTaskObject): boolean;
    futureTaskSettle(future: FutureTaskObject, outcome: FutureOutcome): void;
    futureTaskCancel(future: FutureTaskObject, mayInterruptIfRunning: boolean): boolean;
    futureTaskStatus(future: FutureTaskObject): { isDone: boolean; isCancelled: boolean; outcome: FutureOutcome | null };
    futureTaskAwait(future: FutureTaskObject): RunnerGenerator<void>;
    executorExecute(executor: ExecutorServiceObject, task: unknown, runTask: RunTask): void;
    executorShutdown(executor: ExecutorServiceObject): void;
    executorShutdownNow(executor: ExecutorServiceObject): unknown[];
    executorIsShutdown(executor: ExecutorServiceObject): boolean;
    executorIsTerminated(executor: ExecutorServiceObject): boolean;
}

interface CoordinatorBase {
    className: string;
}

export interface LatchRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.LATCH;
    count: number;
    waiters: Waiter[];
}

interface BarrierGeneration {
    broken: boolean;
    waiters: Waiter[];
}

export interface BarrierRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.BARRIER;
    parties: number;
    generation: BarrierGeneration;
}

export interface ExchangerRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.EXCHANGER;
    slot: ItemWaiter | null;
}

export interface BlockingQueueRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.BLOCKING_QUEUE;
    capacity: number;
    items: unknown[];
    takers: ItemWaiter[];
    putters: ItemWaiter[];
}

export interface FutureTaskRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.FUTURE_TASK;
    state: FutureStateValue;
    outcome: FutureOutcome | null;
    runner: SchedulerThread | null;
    waiters: Waiter[];
}

export interface ExecutorRecord extends CoordinatorBase {
    kind: typeof CoordinatorKind.EXECUTOR;
    poolSize: number;
    poolNumber: number;
    nextWorkerNumber: number;
    queue: unknown[];
    workers: Set<SchedulerThread>;
    idleWorkers: PoolWaiter[];
    isShutdown: boolean;
    runTask: RunTask | null;
}

export type CoordinatorRecord =
    | LatchRecord | BarrierRecord | ExchangerRecord | BlockingQueueRecord | FutureTaskRecord | ExecutorRecord;

/** True when a thread blocked on `record` waits in `parkWaiter`. */
export function isCoordinatorRecord(record: unknown): record is CoordinatorRecord {
    return COORDINATOR_KINDS.has((record as { kind?: unknown } | null | undefined)?.kind);
}

export function createCoordinators(context: Pick<
    SchedulerContext,
    'currentThread' | 'startWorkerThread' | 'interrupt'
>) {
    const { currentThread: optionalCurrentThread, startWorkerThread, interrupt } = context;
    // Coordinator operations run on a scheduler thread, so one is always current.
    const currentThread = () => optionalCurrentThread()!;
    /** Latch/barrier/exchanger/blocking-queue object → its waiter record. */
    const coordinators = new Map<unknown, CoordinatorRecord>();
    /** Numbers thread pools like Java's `pool-N-thread-M` worker names. */
    let nextPoolSerial = 1;

    // ── latches, barriers, exchangers, blocking queues ──────────────────────

    /** The record of `object`, created on first use; a record's kind never changes. */
    function coordinatorFor<Record extends CoordinatorRecord>(
        object: LibraryObject,
        kind: Record['kind'],
        createFields: () => Omit<Record, 'kind' | 'className'>
    ): Record {
        let record = coordinators.get(object);
        if (!record) {
            const className = object.className;
            record = {
                kind,
                className: className.slice(className.lastIndexOf('.') + 1),
                ...createFields(),
            } as Record;
            coordinators.set(object, record);
        }
        return record as Record;
    }

    function latchFor(latch: CountDownLatchObject): LatchRecord {
        return coordinatorFor<LatchRecord>(latch, CoordinatorKind.LATCH,
            () => ({ count: latch.initialCount, waiters: [] }));
    }

    function newBarrierGeneration(): BarrierGeneration {
        return { broken: false, waiters: [] };
    }

    function barrierFor(barrier: CyclicBarrierObject): BarrierRecord {
        return coordinatorFor<BarrierRecord>(barrier, CoordinatorKind.BARRIER,
            () => ({ parties: barrier.parties, generation: newBarrierGeneration() }));
    }

    function exchangerFor(exchanger: LibraryObject): ExchangerRecord {
        return coordinatorFor<ExchangerRecord>(exchanger, CoordinatorKind.EXCHANGER, () => ({ slot: null }));
    }

    function blockingQueueFor(queue: BlockingQueueObject): BlockingQueueRecord {
        return coordinatorFor<BlockingQueueRecord>(queue, CoordinatorKind.BLOCKING_QUEUE,
            () => ({ capacity: queue.capacity, items: [], takers: [], putters: [] }));
    }

    function futureTaskFor(future: FutureTaskObject): FutureTaskRecord {
        return coordinatorFor<FutureTaskRecord>(future, CoordinatorKind.FUTURE_TASK,
            () => ({ state: FutureState.NEW as FutureStateValue, outcome: null, runner: null, waiters: [] }));
    }

    function executorFor(executor: ExecutorServiceObject): ExecutorRecord {
        return coordinatorFor<ExecutorRecord>(executor, CoordinatorKind.EXECUTOR, () => ({
            poolSize: executor.poolSize,
            poolNumber: nextPoolSerial++,
            nextWorkerNumber: 1,
            queue: [],
            workers: new Set<SchedulerThread>(),
            idleWorkers: [],
            isShutdown: false,
            runTask: null,
        }));
    }

    function breakBarrier(record: BarrierRecord): void {
        const generation = record.generation;
        generation.broken = true;
        for (const waiter of generation.waiters.splice(0)) wakeWaiter(waiter);
    }

    function brokenBarrierError(): Error {
        return javaException('BrokenBarrierException', 'CyclicBarrier is broken');
    }

    function requireQueueElement(item: unknown): void {
        if (item === null || item === undefined) {
            throw javaException('NullPointerException', 'Blocking queues do not accept null elements');
        }
    }

    /** Moves parked putters into freed capacity, oldest first. */
    function refillBlockingQueue(record: BlockingQueueRecord): void {
        while (record.putters.length > 0 && record.items.length < record.capacity) {
            const putter = record.putters.shift()!; // checked non-empty above
            record.items.push(putter.item);
            wakeWaiter(putter);
        }
    }

    /** Hands `item` to a parked taker or stores it if capacity allows. */
    function offerToBlockingQueue(record: BlockingQueueRecord, item: unknown): boolean {
        if (record.takers.length > 0) {
            const taker = record.takers.shift()!; // checked non-empty above
            taker.received = item;
            wakeWaiter(taker);
            return true;
        }
        if (record.items.length < record.capacity) {
            record.items.push(item);
            return true;
        }
        return false;
    }

    /** Returns `{ item }`, or null when nothing is stored and no putter is parked. */
    function pollFromBlockingQueue(record: BlockingQueueRecord): { item: unknown } | null {
        if (record.items.length > 0) {
            const item = record.items.shift();
            refillBlockingQueue(record);
            return { item };
        }
        // Only a zero-capacity SynchronousQueue has putters while empty.
        if (record.putters.length > 0) {
            const putter = record.putters.shift()!; // checked non-empty above
            wakeWaiter(putter);
            return { item: putter.item };
        }
        return null;
    }

    function dropFromCoordinators(thread: SchedulerThread): void {
        for (const record of coordinators.values()) {
            switch (record.kind) {
                case CoordinatorKind.LATCH:
                    removeWaiter(record.waiters, thread);
                    break;
                case CoordinatorKind.BARRIER:
                    if (removeWaiter(record.generation.waiters, thread)) breakBarrier(record);
                    break;
                case CoordinatorKind.EXCHANGER:
                    if (record.slot?.thread === thread) record.slot = null;
                    break;
                case CoordinatorKind.BLOCKING_QUEUE:
                    removeWaiter(record.takers, thread);
                    removeWaiter(record.putters, thread);
                    break;
                case CoordinatorKind.FUTURE_TASK:
                    removeWaiter(record.waiters, thread);
                    break;
                case CoordinatorKind.EXECUTOR:
                    removeWaiter(record.idleWorkers, thread);
                    break;
            }
        }
    }

    function describeCoordinatorWait(thread: SchedulerThread): string | null {
        // Called only for a thread blocked on a coordinator record.
        const record = thread.blockedOn as CoordinatorRecord | null;
        switch (record?.kind) {
            case CoordinatorKind.LATCH:
                return `suspended in CountDownLatch.await(), the count is still ${record.count}`;
            case CoordinatorKind.BARRIER:
                return `waiting at a CyclicBarrier, ${record.generation.waiters.length} of ` +
                    `${record.parties} parties have arrived`;
            case CoordinatorKind.EXCHANGER:
                return 'suspended in Exchanger.exchange(), no partner has arrived';
            case CoordinatorKind.BLOCKING_QUEUE:
                return record.takers.some(waiter => waiter.thread === thread)
                    ? `waiting to take from an empty ${record.className}`
                    : `waiting to put into a full ${record.className}`;
            case CoordinatorKind.FUTURE_TASK:
                return 'suspended in FutureTask.get(), the task has not finished';
            case CoordinatorKind.EXECUTOR:
                return 'an idle pool thread waiting for a task';
            default:
                return null;
        }
    }

    // ── thread pools (ExecutorService) ──────────────────────────────────────

    function startPoolWorker(record: ExecutorRecord, firstTask: unknown): void {
        const name = `pool-${record.poolNumber}-thread-${record.nextWorkerNumber++}`;
        const thread = startWorkerThread(name, threadState => poolWorkerBody(record, firstTask, threadState));
        record.workers.add(thread);
    }

    /**
     * The next queued task, or null once the pool is shut down and drained.
     * An idle worker is a daemon, so it does not keep the program alive; in
     * Java it would, until `shutdown()`. Interrupts are ignored while idle, as
     * in Java's `getTask`.
     */
    function* takePoolTask(record: ExecutorRecord, thread: SchedulerThread): RunnerGenerator<unknown> {
        if (record.queue.length > 0) return record.queue.shift();
        if (record.isShutdown) return null;
        thread.daemon = true;
        const waiter: PoolWaiter = { thread, done: false, task: null };
        record.idleWorkers.push(waiter);
        while (!waiter.done) {
            thread.interrupted = false;
            thread.status = ThreadStatus.WAITING;
            thread.blockedOn = record;
            yield BLOCKED_YIELD;
        }
        return waiter.task;
    }

    function* poolWorkerBody(record: ExecutorRecord, firstTask: unknown, state: ThreadState): RunnerGenerator<void> {
        // startWorkerThread registers the thread before its body first runs.
        const thread = state.thread!;
        try {
            for (let task = firstTask; task; task = yield* takePoolTask(record, thread)) {
                // A stale interrupt meant for the previous task must not reach the next one.
                thread.interrupted = false;
                // executorExecute sets runTask before the first worker starts.
                yield* record.runTask!(task, state);
            }
        } finally {
            record.workers.delete(thread);
            removeWaiter(record.idleWorkers, thread);
            // A task that threw ends its worker, as in Java; a new worker takes over the queue.
            if (record.queue.length > 0) startPoolWorker(record, record.queue.shift());
        }
    }

    const operations: CoordinatorOperations = {
        // ── CountDownLatch / CyclicBarrier / Exchanger / BlockingQueue ──────

        *latchAwait(latch: CountDownLatchObject): RunnerGenerator<void> {
            const record = latchFor(latch);
            throwIfInterrupted(currentThread(), 'CountDownLatch.await');
            if (record.count === 0) return;
            const waiter = { thread: currentThread(), done: false };
            record.waiters.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.waiters, waiter.thread), 'CountDownLatch.await');
        },

        latchCountDown(latch: CountDownLatchObject): void {
            const record = latchFor(latch);
            if (record.count === 0) return;
            record.count -= 1;
            if (record.count === 0) {
                for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
            }
        },

        latchCount(latch: CountDownLatchObject): number {
            return latchFor(latch).count;
        },

        /**
         * Returns the arrival index (`parties - 1` for the first arrival, 0 for
         * the last). The last arrival runs `runBarrierAction` (a generator
         * function, or null) before releasing the others.
         */
        *barrierAwait(
            barrier: CyclicBarrierObject,
            runBarrierAction: (() => RunnerGenerator<unknown>) | null
        ): RunnerGenerator<number> {
            const record = barrierFor(barrier);
            const generation = record.generation;
            if (generation.broken) throw brokenBarrierError();
            if (currentThread().interrupted) {
                currentThread().interrupted = false;
                breakBarrier(record);
                throw interruptedError('CyclicBarrier.await');
            }
            const arrivalIndex = record.parties - 1 - generation.waiters.length;
            if (arrivalIndex === 0) {
                // Later arrivals belong to the next generation, even while the action runs.
                record.generation = newBarrierGeneration();
                if (runBarrierAction) {
                    try {
                        yield* runBarrierAction();
                    } catch (error) {
                        generation.broken = true;
                        for (const waiter of generation.waiters.splice(0)) wakeWaiter(waiter);
                        breakBarrier(record);
                        throw error;
                    }
                }
                for (const waiter of generation.waiters.splice(0)) wakeWaiter(waiter);
                return 0;
            }
            const waiter = { thread: currentThread(), done: false };
            generation.waiters.push(waiter);
            yield* parkWaiter(record, waiter, () => {
                if (removeWaiter(generation.waiters, waiter.thread)) breakBarrier(record);
            }, 'CyclicBarrier.await');
            if (generation.broken) throw brokenBarrierError();
            return arrivalIndex;
        },

        barrierReset(barrier: CyclicBarrierObject): void {
            const record = barrierFor(barrier);
            breakBarrier(record);
            record.generation = newBarrierGeneration();
        },

        barrierParties(barrier: CyclicBarrierObject): number {
            return barrierFor(barrier).parties;
        },

        barrierNumberWaiting(barrier: CyclicBarrierObject): number {
            return barrierFor(barrier).generation.waiters.length;
        },

        barrierIsBroken(barrier: CyclicBarrierObject): boolean {
            return barrierFor(barrier).generation.broken;
        },

        *exchange(exchanger: LibraryObject, item: unknown): RunnerGenerator<unknown> {
            const record = exchangerFor(exchanger);
            throwIfInterrupted(currentThread(), 'Exchanger.exchange');
            const partner = record.slot;
            if (partner) {
                record.slot = null;
                partner.received = item;
                wakeWaiter(partner);
                return partner.item;
            }
            const waiter: ItemWaiter = { thread: currentThread(), item, received: null, done: false };
            record.slot = waiter;
            yield* parkWaiter(record, waiter, () => {
                if (record.slot === waiter) record.slot = null;
            }, 'Exchanger.exchange');
            return waiter.received;
        },

        *queuePut(queue: BlockingQueueObject, item: unknown): RunnerGenerator<void> {
            requireQueueElement(item);
            const record = blockingQueueFor(queue);
            throwIfInterrupted(currentThread(), record.className + '.put');
            if (offerToBlockingQueue(record, item)) return;
            const waiter: ItemWaiter = { thread: currentThread(), item, done: false };
            record.putters.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.putters, waiter.thread), record.className + '.put');
        },

        *queueTake(queue: BlockingQueueObject): RunnerGenerator<unknown> {
            const record = blockingQueueFor(queue);
            throwIfInterrupted(currentThread(), record.className + '.take');
            const polled = pollFromBlockingQueue(record);
            if (polled) return polled.item;
            const waiter: ItemWaiter = { thread: currentThread(), received: null, done: false };
            record.takers.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.takers, waiter.thread), record.className + '.take');
            return waiter.received;
        },

        queueOffer(queue: BlockingQueueObject, item: unknown): boolean {
            requireQueueElement(item);
            return offerToBlockingQueue(blockingQueueFor(queue), item);
        },

        /** Returns the head, or null if nothing can be taken without blocking. */
        queuePoll(queue: BlockingQueueObject): unknown {
            return pollFromBlockingQueue(blockingQueueFor(queue))?.item ?? null;
        },

        queuePeek(queue: BlockingQueueObject): unknown {
            return blockingQueueFor(queue).items[0] ?? null;
        },

        queueSize(queue: BlockingQueueObject): number {
            return blockingQueueFor(queue).items.length;
        },

        queueRemainingCapacity(queue: BlockingQueueObject): number {
            const record = blockingQueueFor(queue);
            const capacity = Number.isFinite(record.capacity) ? record.capacity : JAVA_INT_MAX;
            return capacity - record.items.length;
        },

        queueClear(queue: BlockingQueueObject): void {
            const record = blockingQueueFor(queue);
            record.items.length = 0;
            refillBlockingQueue(record);
        },

        // ── FutureTask / ExecutorService, called by the runner ──────────────

        /** Marks a FutureTask as running on the currentThread() thread; false if it already ran or was cancelled. */
        futureTaskClaim(future: FutureTaskObject): boolean {
            const record = futureTaskFor(future);
            if (record.state !== FutureState.NEW) return false;
            record.state = FutureState.RUNNING;
            record.runner = currentThread();
            return true;
        },

        /** Stores `{ value }` or `{ error }`; ignored when the task was cancelled meanwhile. */
        futureTaskSettle(future: FutureTaskObject, outcome: FutureOutcome): void {
            const record = futureTaskFor(future);
            record.runner = null;
            if (record.state !== FutureState.RUNNING) return;
            record.state = FutureState.DONE;
            record.outcome = outcome;
            for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
        },

        futureTaskCancel(future: FutureTaskObject, mayInterruptIfRunning: boolean): boolean {
            const record = futureTaskFor(future);
            if (record.state === FutureState.DONE || record.state === FutureState.CANCELLED) return false;
            const runner = record.state === FutureState.RUNNING ? record.runner : null;
            record.state = FutureState.CANCELLED;
            for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
            if (mayInterruptIfRunning && runner) interrupt(runner);
            return true;
        },

        /** `{ isDone, isCancelled, outcome }`; a cancelled task counts as done, as in Java. */
        futureTaskStatus(future: FutureTaskObject): { isDone: boolean; isCancelled: boolean; outcome: FutureOutcome | null } {
            const record = futureTaskFor(future);
            return {
                isDone: record.state === FutureState.DONE || record.state === FutureState.CANCELLED,
                isCancelled: record.state === FutureState.CANCELLED,
                outcome: record.outcome,
            };
        },

        *futureTaskAwait(future: FutureTaskObject): RunnerGenerator<void> {
            const record = futureTaskFor(future);
            throwIfInterrupted(currentThread(), 'FutureTask.get');
            if (record.state === FutureState.DONE || record.state === FutureState.CANCELLED) return;
            const waiter = { thread: currentThread(), done: false };
            record.waiters.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.waiters, waiter.thread), 'FutureTask.get');
        },

        /**
         * Hands `task` to an idle worker, starts a new one while the pool is
         * below its size, or queues it. `runTask(task, state)` runs a task on
         * a worker thread.
         */
        executorExecute(executor: ExecutorServiceObject, task: unknown, runTask: RunTask): void {
            const record = executorFor(executor);
            if (record.isShutdown) {
                throw javaException('RejectedExecutionException', 'the executor has been shut down');
            }
            record.runTask = runTask;
            const idle = record.idleWorkers.shift();
            if (idle) {
                idle.task = task;
                // Not a daemon from here on, or the program could end before the task runs.
                idle.thread.daemon = false;
                wakeWaiter(idle);
            } else if (record.workers.size < record.poolSize) {
                startPoolWorker(record, task);
            } else {
                record.queue.push(task);
            }
        },

        /** Queued tasks still run; idle workers end. */
        executorShutdown(executor: ExecutorServiceObject): void {
            const record = executorFor(executor);
            record.isShutdown = true;
            for (const waiter of record.idleWorkers.splice(0)) wakeWaiter(waiter);
        },

        /** Interrupts the running tasks and returns the queued ones, which never run. */
        executorShutdownNow(executor: ExecutorServiceObject): unknown[] {
            const record = executorFor(executor);
            operations.executorShutdown(executor);
            const pending = record.queue.splice(0);
            for (const worker of record.workers) interrupt(worker);
            return pending;
        },

        executorIsShutdown(executor: ExecutorServiceObject): boolean {
            return executorFor(executor).isShutdown;
        },

        executorIsTerminated(executor: ExecutorServiceObject): boolean {
            const record = executorFor(executor);
            return record.isShutdown && record.workers.size === 0;
        },
    };

    function reset(): void {
        coordinators.clear();
        nextPoolSerial = 1;
    }

    return {
        operations, dropThread: dropFromCoordinators, describeWait: describeCoordinatorWait, reset,
    };
}
