/**
 * `java.util.concurrent` coordinators for the cooperative scheduler: latches,
 * barriers, exchangers, blocking queues, FutureTasks and thread pools. Each is
 * a record keyed by its runtime object whose waiters park in `parkWaiter`.
 */
import { createNativeThreadState } from './hamster-runner.ts';
import {
    ThreadStatus, BLOCKED_YIELD, parkWaiter, wakeWaiter, removeWaiter, throwIfInterrupted,
    interruptedError, javaException,
} from './hamster-parking.ts';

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
const COORDINATOR_KINDS = new Set(Object.values(CoordinatorKind));

/** True when a thread blocked on `record` waits in `parkWaiter`. */
export function isCoordinatorRecord(record) {
    return COORDINATOR_KINDS.has(record?.kind);
}

/**
 * @param {object} context `{ programState, currentThread, requireThreadCapacity, addThread,
 *   markStarted, interrupt }` from the scheduler
 */
export function createCoordinators(context) {
    const { programState, currentThread, requireThreadCapacity, addThread, markStarted, interrupt } = context;
    /** Latch/barrier/exchanger/blocking-queue object → its waiter record. */
    const coordinators = new Map();
    /** Numbers thread pools like Java's `pool-N-thread-M` worker names. */
    let nextPoolSerial = 1;

    // ── latches, barriers, exchangers, blocking queues ──────────────────────

    function coordinatorFor(object, kind, createFields) {
        let record = coordinators.get(object);
        if (!record) {
            const className = String(object.className ?? kind);
            record = {
                kind,
                className: className.slice(className.lastIndexOf('.') + 1),
                ...createFields(),
            };
            coordinators.set(object, record);
        }
        return record;
    }

    function latchFor(latch) {
        return coordinatorFor(latch, CoordinatorKind.LATCH,
            () => ({ count: latch.initialCount, waiters: [] }));
    }

    function newBarrierGeneration() {
        return { broken: false, waiters: [] };
    }

    function barrierFor(barrier) {
        return coordinatorFor(barrier, CoordinatorKind.BARRIER,
            () => ({ parties: barrier.parties, generation: newBarrierGeneration() }));
    }

    function exchangerFor(exchanger) {
        return coordinatorFor(exchanger, CoordinatorKind.EXCHANGER, () => ({ slot: null }));
    }

    function blockingQueueFor(queue) {
        return coordinatorFor(queue, CoordinatorKind.BLOCKING_QUEUE,
            () => ({ capacity: queue.capacity, items: [], takers: [], putters: [] }));
    }

    function futureTaskFor(future) {
        return coordinatorFor(future, CoordinatorKind.FUTURE_TASK,
            () => ({ state: FutureState.NEW, outcome: null, runner: null, waiters: [] }));
    }

    function executorFor(executor) {
        return coordinatorFor(executor, CoordinatorKind.EXECUTOR, () => ({
            poolSize: executor.poolSize,
            poolNumber: nextPoolSerial++,
            nextWorkerNumber: 1,
            queue: [],
            workers: new Set(),
            idleWorkers: [],
            isShutdown: false,
            runTask: null,
        }));
    }

    function breakBarrier(record) {
        const generation = record.generation;
        generation.broken = true;
        for (const waiter of generation.waiters.splice(0)) wakeWaiter(waiter);
    }

    function brokenBarrierError() {
        return javaException('BrokenBarrierException', 'CyclicBarrier is broken');
    }

    function requireQueueElement(item) {
        if (item === null || item === undefined) {
            throw javaException('NullPointerException', 'Blocking queues do not accept null elements');
        }
    }

    /** Moves parked putters into freed capacity, oldest first. */
    function refillBlockingQueue(record) {
        while (record.putters.length > 0 && record.items.length < record.capacity) {
            const putter = record.putters.shift();
            record.items.push(putter.item);
            wakeWaiter(putter);
        }
    }

    /** Hands `item` to a parked taker or stores it if capacity allows. */
    function offerToBlockingQueue(record, item) {
        if (record.takers.length > 0) {
            const taker = record.takers.shift();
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
    function pollFromBlockingQueue(record) {
        if (record.items.length > 0) {
            const item = record.items.shift();
            refillBlockingQueue(record);
            return { item };
        }
        // Only a zero-capacity SynchronousQueue has putters while empty.
        if (record.putters.length > 0) {
            const putter = record.putters.shift();
            wakeWaiter(putter);
            return { item: putter.item };
        }
        return null;
    }

    function dropFromCoordinators(thread) {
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

    function describeCoordinatorWait(thread) {
        const record = thread.blockedOn;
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

    function startPoolWorker(record, firstTask) {
        requireThreadCapacity();
        const name = `pool-${record.poolNumber}-thread-${record.nextWorkerNumber++}`;
        const state = createNativeThreadState(programState,
            threadState => poolWorkerBody(record, firstTask, threadState));
        const thread = addThread(name, null, state);
        record.workers.add(thread);
        markStarted(thread);
    }

    /**
     * The next queued task, or null once the pool is shut down and drained.
     * An idle worker is a daemon, so it does not keep the program alive; in
     * Java it would, until `shutdown()`. Interrupts are ignored while idle, as
     * in Java's `getTask`.
     */
    function* takePoolTask(record, thread) {
        if (record.queue.length > 0) return record.queue.shift();
        if (record.isShutdown) return null;
        thread.daemon = true;
        const waiter = { thread, done: false, task: null };
        record.idleWorkers.push(waiter);
        while (!waiter.done) {
            thread.interrupted = false;
            thread.status = ThreadStatus.WAITING;
            thread.blockedOn = record;
            yield BLOCKED_YIELD;
        }
        return waiter.task;
    }

    function* poolWorkerBody(record, firstTask, state) {
        const thread = state.thread;
        try {
            for (let task = firstTask; task; task = yield* takePoolTask(record, thread)) {
                // A stale interrupt meant for the previous task must not reach the next one.
                thread.interrupted = false;
                yield* record.runTask(task, state);
            }
        } finally {
            record.workers.delete(thread);
            removeWaiter(record.idleWorkers, thread);
            // A task that threw ends its worker, as in Java; a new worker takes over the queue.
            if (record.queue.length > 0) startPoolWorker(record, record.queue.shift());
        }
    }

    const operations = {
        // ── CountDownLatch / CyclicBarrier / Exchanger / BlockingQueue ──────

        *latchAwait(latch) {
            const record = latchFor(latch);
            throwIfInterrupted(currentThread(), 'CountDownLatch.await');
            if (record.count === 0) return;
            const waiter = { thread: currentThread(), done: false };
            record.waiters.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.waiters, waiter.thread), 'CountDownLatch.await');
        },

        latchCountDown(latch) {
            const record = latchFor(latch);
            if (record.count === 0) return;
            record.count -= 1;
            if (record.count === 0) {
                for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
            }
        },

        latchCount(latch) {
            return latchFor(latch).count;
        },

        /**
         * Returns the arrival index (`parties - 1` for the first arrival, 0 for
         * the last). The last arrival runs `runBarrierAction` (a generator
         * function, or null) before releasing the others.
         */
        *barrierAwait(barrier, runBarrierAction) {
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

        barrierReset(barrier) {
            const record = barrierFor(barrier);
            breakBarrier(record);
            record.generation = newBarrierGeneration();
        },

        barrierParties(barrier) {
            return barrierFor(barrier).parties;
        },

        barrierNumberWaiting(barrier) {
            return barrierFor(barrier).generation.waiters.length;
        },

        barrierIsBroken(barrier) {
            return barrierFor(barrier).generation.broken;
        },

        *exchange(exchanger, item) {
            const record = exchangerFor(exchanger);
            throwIfInterrupted(currentThread(), 'Exchanger.exchange');
            const partner = record.slot;
            if (partner) {
                record.slot = null;
                partner.received = item;
                wakeWaiter(partner);
                return partner.item;
            }
            const waiter = { thread: currentThread(), item, received: null, done: false };
            record.slot = waiter;
            yield* parkWaiter(record, waiter, () => {
                if (record.slot === waiter) record.slot = null;
            }, 'Exchanger.exchange');
            return waiter.received;
        },

        *queuePut(queue, item) {
            requireQueueElement(item);
            const record = blockingQueueFor(queue);
            throwIfInterrupted(currentThread(), record.className + '.put');
            if (offerToBlockingQueue(record, item)) return;
            const waiter = { thread: currentThread(), item, done: false };
            record.putters.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.putters, waiter.thread), record.className + '.put');
        },

        *queueTake(queue) {
            const record = blockingQueueFor(queue);
            throwIfInterrupted(currentThread(), record.className + '.take');
            const polled = pollFromBlockingQueue(record);
            if (polled) return polled.item;
            const waiter = { thread: currentThread(), received: null, done: false };
            record.takers.push(waiter);
            yield* parkWaiter(record, waiter,
                () => removeWaiter(record.takers, waiter.thread), record.className + '.take');
            return waiter.received;
        },

        queueOffer(queue, item) {
            requireQueueElement(item);
            return offerToBlockingQueue(blockingQueueFor(queue), item);
        },

        /** Returns the head, or null if nothing can be taken without blocking. */
        queuePoll(queue) {
            return pollFromBlockingQueue(blockingQueueFor(queue))?.item ?? null;
        },

        queuePeek(queue) {
            return blockingQueueFor(queue).items[0] ?? null;
        },

        queueSize(queue) {
            return blockingQueueFor(queue).items.length;
        },

        queueRemainingCapacity(queue) {
            const record = blockingQueueFor(queue);
            const capacity = Number.isFinite(record.capacity) ? record.capacity : JAVA_INT_MAX;
            return capacity - record.items.length;
        },

        queueClear(queue) {
            const record = blockingQueueFor(queue);
            record.items.length = 0;
            refillBlockingQueue(record);
        },

        // ── FutureTask / ExecutorService, called by the runner ──────────────

        /** Marks a FutureTask as running on the currentThread() thread; false if it already ran or was cancelled. */
        futureTaskClaim(future) {
            const record = futureTaskFor(future);
            if (record.state !== FutureState.NEW) return false;
            record.state = FutureState.RUNNING;
            record.runner = currentThread();
            return true;
        },

        /** Stores `{ value }` or `{ error }`; ignored when the task was cancelled meanwhile. */
        futureTaskSettle(future, outcome) {
            const record = futureTaskFor(future);
            record.runner = null;
            if (record.state !== FutureState.RUNNING) return;
            record.state = FutureState.DONE;
            record.outcome = outcome;
            for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
        },

        futureTaskCancel(future, mayInterruptIfRunning) {
            const record = futureTaskFor(future);
            if (record.state === FutureState.DONE || record.state === FutureState.CANCELLED) return false;
            const runner = record.state === FutureState.RUNNING ? record.runner : null;
            record.state = FutureState.CANCELLED;
            for (const waiter of record.waiters.splice(0)) wakeWaiter(waiter);
            if (mayInterruptIfRunning && runner) interrupt(runner);
            return true;
        },

        /** `{ isDone, isCancelled, outcome }`; a cancelled task counts as done, as in Java. */
        futureTaskStatus(future) {
            const record = futureTaskFor(future);
            return {
                isDone: record.state === FutureState.DONE || record.state === FutureState.CANCELLED,
                isCancelled: record.state === FutureState.CANCELLED,
                outcome: record.outcome,
            };
        },

        *futureTaskAwait(future) {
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
        executorExecute(executor, task, runTask) {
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
        executorShutdown(executor) {
            const record = executorFor(executor);
            record.isShutdown = true;
            for (const waiter of record.idleWorkers.splice(0)) wakeWaiter(waiter);
        },

        /** Interrupts the running tasks and returns the queued ones, which never run. */
        executorShutdownNow(executor) {
            const record = executorFor(executor);
            operations.executorShutdown(executor);
            const pending = record.queue.splice(0);
            for (const worker of record.workers) interrupt(worker);
            return pending;
        },

        executorIsShutdown(executor) {
            return executorFor(executor).isShutdown;
        },

        executorIsTerminated(executor) {
            const record = executorFor(executor);
            return record.isShutdown && record.workers.size === 0;
        },
    };

    function reset() {
        coordinators.clear();
        nextPoolSerial = 1;
    }

    return {
        operations, dropThread: dropFromCoordinators, describeWait: describeCoordinatorWait, reset,
    };
}
