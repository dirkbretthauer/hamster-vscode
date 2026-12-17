/**
 * Cooperative scheduler for hamster threads.
 *
 * In the reference simulator a hamster *is* a thread (`IHamster extends Thread`)
 * and every hamster command is a scheduling point. This module reproduces that
 * shape without real parallelism: exactly one thread runs at a time and the
 * scheduler switches between them at the points the runner yields.
 *
 * Imports flow one way only — this module imports the runner, the runner never
 * imports this one. The runner reaches the scheduler at runtime through
 * `programState.scheduler`.
 */
import {
    createThreadState, createNativeThreadState, executeRunnerStep, RunnerPause,
} from './hamster-runner.js';
import {
    ThreadStatus, BLOCKED_YIELD, park, interruptedError, schedulerError,
} from './hamster-parking.ts';
import { createLocks } from './hamster-locks.js';
import { createCoordinators, isCoordinatorRecord } from './hamster-coordinators.js';
import { createTimers } from './hamster-timers.js';

export { ThreadStatus };

export const MIN_PRIORITY = 1;
export const DEFAULT_PRIORITY = 5;
export const MAX_PRIORITY = 10;

/** Generous enough for every course program; guards against a runaway `new`+`start` loop. */
export const DEFAULT_MAX_THREADS = 64;

/**
 * Simulation-clock conversion. Durations in `.ham` programs are written in Java
 * milliseconds, but waiting must track the simulation rather than wall-clock
 * time so that stepping in the debugger and moving the speed slider behave
 * sensibly. 0.01 makes the common `Thread.sleep(2000)` last 20 scheduler steps.
 */
export const STEPS_PER_MILLISECOND = 0.01;

/**
 * When every live thread is parked on a timed wait, gaps of up to this many
 * steps are still paced one step at a time, so a short `Thread.sleep` remains
 * visible at the chosen speed. Longer idle gaps (more than 10 simulated
 * seconds) are skipped in a single step; otherwise a `Timer` scheduled for
 * noon tomorrow would take hours of UI ticks to fire.
 */
export const MAX_PACED_IDLE_STEPS = 100;

const MAIN_THREAD_NAME = 'main';

function durationToSteps(milliseconds) {
    const ms = Number(milliseconds);
    if (!Number.isFinite(ms) || ms <= 0) return 0;
    return Math.max(1, Math.round(ms * STEPS_PER_MILLISECOND));
}

/**
 * @param {object} programState shared program-wide runner state
 * @param {object} [options] `{ random, maxThreads, now }`; `now()` returns the
 *   wall-clock epoch milliseconds the simulation clock starts from
 */
export function createScheduler(programState, options = {}) {
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const maxThreads = options.maxThreads || DEFAULT_MAX_THREADS;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();

    const threads = [];
    let nextThreadId = 1;
    let current = null;
    let stepCount = 0;
    let pendingEvents = [];
    let clockOriginMillis = now();

    /**
     * `setDaemon`/`setPriority`/`setName` may be called before `start()`, when
     * no thread record exists yet, so those settings are parked against the
     * hamster object until the thread is created.
     */
    const pendingSettings = new Map();

    function settingsFor(object) {
        let settings = pendingSettings.get(object);
        if (!settings) {
            settings = { daemon: false, priority: DEFAULT_PRIORITY, name: null };
            pendingSettings.set(object, settings);
        }
        return settings;
    }

    // ── thread records ──────────────────────────────────────────────────────

    function requireThreadCapacity() {
        if (liveThreads().length >= maxThreads) {
            throw schedulerError('Too many hamster threads (limit ' + maxThreads + ')');
        }
    }

    /** Creates a NEW thread record for `state`, links the two, and adds it to the thread list. */
    function addThread(name, hamster, state, { daemon = false, priority = DEFAULT_PRIORITY } = {}) {
        const thread = {
            id: nextThreadId++,
            name,
            state,
            hamster,
            status: ThreadStatus.NEW,
            daemon,
            priority,
            interrupted: false,
            blockedOn: null,
            wakeAtStep: null,
            monitorsHeld: [],
            locksHeld: [],
            progressCounter: 0,
            pendingInput: null,
            exitError: null,
            pendingReentryDepth: 0,
        };
        state.thread = thread;
        threads.push(thread);
        return thread;
    }

    function markStarted(thread) {
        thread.status = ThreadStatus.RUNNABLE;
        pendingEvents.push({ kind: 'started', threadId: thread.id, name: thread.name });
    }

    function liveThreads() {
        return threads.filter(thread => thread.status !== ThreadStatus.TERMINATED);
    }

    function runnableThreads() {
        return threads.filter(thread =>
            (thread.status === ThreadStatus.RUNNABLE || thread.status === ThreadStatus.RUNNING) &&
            thread.pendingInput === null);
    }

    /** Weighted by priority so a higher-priority thread is picked more often, never starving others. */
    function pick() {
        const candidates = runnableThreads();
        if (candidates.length === 0) return null;
        const total = candidates.reduce((sum, thread) => sum + thread.priority, 0);
        let ticket = random() * total;
        for (const thread of candidates) {
            ticket -= thread.priority;
            if (ticket < 0) return thread;
        }
        return candidates[candidates.length - 1];
    }

    // ── lifecycle ───────────────────────────────────────────────────────────

    function terminate(thread, error) {
        if (thread.status === ThreadStatus.TERMINATED) return;
        // Drop out of any queue it was parked in, so a dead thread can never be
        // handed a monitor.
        locks.unqueue(thread);
        coordinators.dropThread(thread);
        thread.pendingReentryDepth = 0;
        // Release everything so no other thread is stranded (FR-018, FR-029).
        locks.releaseHeld(thread);
        thread.status = ThreadStatus.TERMINATED;
        thread.state.finished = true;
        thread.blockedOn = null;
        thread.wakeAtStep = null;
        thread.pendingInput = null;
        if (error) thread.exitError = error;
        pendingEvents.push({ kind: 'exited', threadId: thread.id, name: thread.name });
        if (error) {
            pendingEvents.push({
                kind: 'error', threadId: thread.id, name: thread.name, error,
            });
        }
        wakeJoiners(thread);
    }

    function wakeJoiners(target) {
        for (const thread of threads) {
            if (thread.status === ThreadStatus.JOINING && thread.blockedOn === target) {
                thread.blockedOn = null;
                thread.wakeAtStep = null;
                thread.status = ThreadStatus.RUNNABLE;
            }
        }
    }

    function wakeExpiredTimers() {
        for (const thread of threads) {
            if (thread.wakeAtStep !== null && stepCount >= thread.wakeAtStep &&
                (thread.status === ThreadStatus.TIMED_WAITING || thread.status === ThreadStatus.JOINING)) {
                thread.wakeAtStep = null;
                if (thread.status === ThreadStatus.TIMED_WAITING && thread.blockedOn) {
                    locks.requeueMonitorWaiter(thread);
                    continue;
                }
                thread.blockedOn = null;
                thread.status = ThreadStatus.RUNNABLE;
            }
        }
    }

    function hasPendingTimer() {
        return threads.some(thread => thread.wakeAtStep !== null &&
            thread.status !== ThreadStatus.TERMINATED);
    }

    function earliestWakeStep() {
        let earliest = Infinity;
        for (const thread of threads) {
            if (thread.wakeAtStep !== null && thread.status !== ThreadStatus.TERMINATED) {
                earliest = Math.min(earliest, thread.wakeAtStep);
            }
        }
        return earliest;
    }

    /** Advance the clock while nothing can run; long gaps are skipped in one step. */
    function advanceIdleClock() {
        const gap = earliestWakeStep() - stepCount;
        stepCount += gap > MAX_PACED_IDLE_STEPS ? gap : 1;
    }

    // ── simulation clock ────────────────────────────────────────────────────

    /** Wall-clock time at program start plus the simulated time elapsed since. */
    function currentTimeMillis() {
        return clockOriginMillis + Math.round(stepCount / STEPS_PER_MILLISECOND);
    }

    /** The first step at which `currentTimeMillis()` reaches `epochMillis`. */
    function stepAtMillis(epochMillis) {
        return Math.ceil((epochMillis - clockOriginMillis) * STEPS_PER_MILLISECOND);
    }

    function hasPendingInput() {
        return threads.some(thread => thread.pendingInput !== null &&
            thread.status !== ThreadStatus.TERMINATED);
    }

    function isFinished() {
        return threads.every(thread =>
            thread.status === ThreadStatus.TERMINATED || thread.daemon);
    }

    function terminateDaemons() {
        for (const thread of threads) {
            if (thread.daemon && thread.status !== ThreadStatus.TERMINATED) {
                if (typeof thread.state.generator?.return === 'function') {
                    try { thread.state.generator.return(); } catch { /* already unwound */ }
                }
                terminate(thread, null);
            }
        }
    }

    function drainEvents() {
        const events = pendingEvents;
        pendingEvents = [];
        return events;
    }

    // ── deadlock reporting ──────────────────────────────────────────────────

    function describeWait(thread) {
        switch (thread.status) {
            case ThreadStatus.BLOCKED:
                if (thread.blockedOn?.kind === 'semaphore') {
                    return 'waiting for a semaphore permit';
                }
                if (thread.blockedOn?.kind === 'reentrantLock') {
                    return 'waiting for a reentrant lock held by ' +
                        (thread.blockedOn.owner?.name ?? 'another hamster');
                }
                return 'waiting to enter a synchronized section held by ' +
                    (thread.blockedOn?.owner?.name ?? 'another hamster');
            case ThreadStatus.WAITING:
                if (isCoordinatorRecord(thread.blockedOn)) return coordinators.describeWait(thread);
                return thread.blockedOn?.kind === 'condition'
                    ? 'suspended in Condition.await(), nobody has signalled it'
                    : 'suspended in wait(), nobody has signalled it';
            case ThreadStatus.TIMED_WAITING: return 'suspended in a timed wait';
            case ThreadStatus.JOINING: return 'waiting for ' + (thread.blockedOn?.name ?? 'another hamster');
            default: return thread.status;
        }
    }

    function deadlockReport() {
        const stuck = liveThreads();
        if (stuck.length === 0) return null;
        const lines = stuck.map(thread => `  - ${thread.name} (#${thread.id}): ${describeWait(thread)}`);
        return 'All hamsters are blocked:\n' + lines.join('\n');
    }

    function isDeadlocked() {
        return runnableThreads().length === 0 && !hasPendingTimer() &&
            !hasPendingInput() && liveThreads().length > 0;
    }

    // ── the scheduler object ────────────────────────────────────────────────

    const context = {
        programState,
        currentThread: () => current,
        wakeStepAfter: milliseconds => stepCount + durationToSteps(milliseconds),
        requireThreadCapacity,
        addThread,
        markStarted,
        interrupt: target => scheduler.interrupt(target),
        currentTimeMillis,
        stepAtMillis,
    };
    const locks = createLocks(context);
    const coordinators = createCoordinators(context);
    const timers = createTimers(context);

    const scheduler = {
        ThreadStatus,

        /** Registers the already-built main thread state as thread 1. */
        registerMain(mainState) {
            const thread = addThread(MAIN_THREAD_NAME, null, mainState);
            current = thread;
            markStarted(thread);
            return thread;
        },

        currentThread() {
            return current;
        },

        threads() { return [...threads]; },
        liveThreads() { return liveThreads(); },
        current() { return current; },
        threadById(id) { return threads.find(thread => thread.id === Number(id)) || null; },
        isFinished,
        deadlockReport,
        isDeadlocked,
        stepCount() { return stepCount; },
        currentTimeMillis,

        reset() {
            threads.length = 0;
            nextThreadId = 1;
            current = null;
            stepCount = 0;
            pendingEvents = [];
            pendingSettings.clear();
            locks.reset();
            coordinators.reset();
            timers.reset();
            clockOriginMillis = now();
        },

        /**
         * Advance at most one thread by at most one runner step, so the callers'
         * batching and speed pacing keep working unchanged.
         */
        step(opts) {
            wakeExpiredTimers();

            const thread = pick();
            if (!thread) {
                if (isFinished()) {
                    terminateDaemons();
                    return { status: 'finished', thread: null, instruction: null, events: drainEvents(), report: null };
                }
                if (hasPendingTimer()) {
                    // Nothing runnable but a timer is pending: let the clock advance.
                    advanceIdleClock();
                    return { status: 'progressed', thread: null, instruction: null, events: drainEvents(), report: null };
                }
                if (hasPendingInput()) {
                    const waiting = threads.find(t => t.pendingInput !== null && t.status !== ThreadStatus.TERMINATED);
                    return {
                        status: 'needsInput', thread: waiting, instruction: null,
                        events: drainEvents(), report: null, message: waiting.pendingInput.message,
                    };
                }
                return { status: 'deadlocked', thread: null, instruction: null, events: drainEvents(), report: deadlockReport() };
            }

            current = thread;
            thread.status = ThreadStatus.RUNNING;
            stepCount++;

            let progressed;
            try {
                progressed = executeRunnerStep(thread.state, opts);
            } catch (error) {
                if (error instanceof RunnerPause) {
                    thread.pendingInput = { message: error.message };
                    thread.status = ThreadStatus.RUNNABLE;
                    return {
                        status: 'needsInput', thread, instruction: thread.state.lastInstruction,
                        events: drainEvents(), report: null, message: error.message,
                    };
                }
                // An uncaught error kills only this thread (FR-008).
                terminate(thread, error);
                return {
                    status: 'progressed', thread, instruction: thread.state.lastInstruction,
                    events: drainEvents(), report: null,
                };
            }

            if (!progressed) {
                terminate(thread, null);
            } else if (thread.status === ThreadStatus.RUNNING) {
                thread.status = ThreadStatus.RUNNABLE;
            }

            if (isFinished()) terminateDaemons();

            return {
                status: isFinished() ? 'finished' : 'progressed',
                thread,
                instruction: thread.state.lastInstruction,
                events: drainEvents(),
                report: null,
            };
        },

        /** Resolves a thread parked on terminal input. */
        provideInput(thread) {
            const target = thread || threads.find(t => t.pendingInput !== null);
            if (target) target.pendingInput = null;
        },

        // ── thread operations called by the runner ──────────────────────────

        threadFor(object) {
            return threads.find(thread => thread.hamster === object) || null;
        },

        /** A `Thread.currentThread()` handle the program can call `getName()` on. */
        currentThreadHandle() {
            if (!current) return null;
            return current.hamster || { __kind: 'threadHandle', __threadId: current.id };
        },

        setPendingDaemon(object, value) { settingsFor(object).daemon = Boolean(value); },
        pendingDaemon(object) { return settingsFor(object).daemon; },

        setPendingPriority(object, priority, thread) {
            settingsFor(object).priority = priority;
            if (thread) thread.priority = priority;
        },
        pendingPriority(object) { return settingsFor(object).priority; },

        setThreadName(object, name, thread) {
            settingsFor(object).name = name;
            if (thread) thread.name = name;
        },
        pendingName(object, fallback) {
            return settingsFor(object).name || fallback || 'Hamster';
        },

        spawn(hamster, runMethod, name) {
            requireThreadCapacity();
            const state = createThreadState(programState, runMethod, hamster);
            const settings = settingsFor(hamster);
            return addThread(settings.name || name || 'Hamster', hamster, state, settings);
        },

        start(thread) {
            if (thread.status !== ThreadStatus.NEW) {
                throw schedulerError('Hamster ' + thread.name + ' has already been started');
            }
            markStarted(thread);
        },

        *yieldNow() {
            yield BLOCKED_YIELD;
        },

        *sleep(milliseconds) {
            const thread = current;
            const steps = durationToSteps(milliseconds);
            if (steps === 0) {
                yield BLOCKED_YIELD;
                return;
            }
            thread.status = ThreadStatus.TIMED_WAITING;
            thread.blockedOn = null;
            thread.wakeAtStep = stepCount + steps;
            yield* park(thread, () => thread.status === ThreadStatus.TIMED_WAITING, 'sleep',
                () => { thread.wakeAtStep = null; });
            if (thread.interrupted) {
                thread.interrupted = false;
                throw interruptedError('sleep');
            }
        },

        *join(target, milliseconds) {
            const thread = current;
            if (!target || target === thread) return;
            if (target.status === ThreadStatus.TERMINATED) return;
            thread.status = ThreadStatus.JOINING;
            thread.blockedOn = target;
            thread.wakeAtStep = milliseconds ? stepCount + durationToSteps(milliseconds) : null;
            yield* park(thread, () => thread.status === ThreadStatus.JOINING, 'join',
                () => { thread.wakeAtStep = null; });
            if (thread.interrupted) {
                thread.interrupted = false;
                throw interruptedError('join');
            }
        },

        interrupt(target) {
            if (!target || target.status === ThreadStatus.TERMINATED) return;
            target.interrupted = true;
            if (target.status === ThreadStatus.WAITING && isCoordinatorRecord(target.blockedOn)) {
                // `parkWaiter` sees the flag, unlinks the waiter, and throws.
                target.status = ThreadStatus.RUNNABLE;
                return;
            }
            if (locks.interruptWait(target)) return;
            // Wake it so it can observe the flag and throw.
            if (target.status === ThreadStatus.WAITING ||
                target.status === ThreadStatus.TIMED_WAITING ||
                target.status === ThreadStatus.JOINING) {
                target.blockedOn = null;
                target.wakeAtStep = null;
                target.status = ThreadStatus.RUNNABLE;
            }
        },

        isInterrupted(target) {
            return Boolean(target && target.interrupted);
        },

        /** Reads *and clears* the current thread's flag, matching `Thread.interrupted()`. */
        consumeInterrupted() {
            if (!current) return false;
            const was = current.interrupted;
            current.interrupted = false;
            return was;
        },

        stopThread(target) {
            if (!target || target.status === ThreadStatus.TERMINATED) return;
            if (typeof target.state.generator?.return === 'function') {
                try { target.state.generator.return(); } catch { /* already unwound */ }
            }
            terminate(target, null);
        },

        // ── java.util.Thread with a Runnable target, called by the runner ───

        /** A thread whose body is `makeBody(state)`, for `new Thread(runnable)`. Not started yet. */
        spawnNative(owner, makeBody, name) {
            requireThreadCapacity();
            const state = createNativeThreadState(programState, makeBody);
            const settings = settingsFor(owner);
            return addThread(settings.name || name, owner, state, settings);
        },

        ...locks.operations,
        ...coordinators.operations,
        ...timers.operations,
    };

    programState.scheduler = scheduler;
    return scheduler;
}
