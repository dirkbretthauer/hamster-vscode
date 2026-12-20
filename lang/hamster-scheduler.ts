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
} from './hamster-runner.ts';
import {
    ThreadStatus, BLOCKED_YIELD, park, interruptedError, schedulerError,
} from './hamster-parking.ts';
import { createLocks, type LockOperations } from './hamster-locks.ts';
import { createCoordinators, isCoordinatorRecord, type CoordinatorOperations } from './hamster-coordinators.ts';
import { createTimers, type TimerOperations } from './hamster-timers.ts';
import type { FunctionDeclaration } from './hamster-parser.ts';
import type {
    ProgramState, RunnerGenerator, SchedulerThread, SteppedYield, ThreadState,
} from './hamster-state.ts';
import type { StepOptions } from './hamster-runner.ts';
import type { LockRecord } from './hamster-locks.ts';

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

export interface SchedulerOptions {
    random?: () => number;
    maxThreads?: number;
    /** The wall-clock epoch milliseconds the simulation clock starts from. */
    now?: () => number;
}

/** What the scheduler hands the lock, coordinator and timer modules instead of itself. */
export interface SchedulerContext {
    programState: ProgramState;
    currentThread(): SchedulerThread | null;
    /** The step at which a wait of `milliseconds` ends. */
    wakeStepAfter(milliseconds: number): number;
    /**
     * Creates and starts a library thread, such as a pool worker or a `Timer`
     * thread, whose body is `makeBody(state)`. The body runs from the next step,
     * so the caller can record the returned thread first.
     */
    startWorkerThread(
        name: string,
        makeBody: (state: ThreadState) => RunnerGenerator<unknown>,
        settings?: ThreadSettings,
    ): SchedulerThread;
    interrupt(target: SchedulerThread | null): void;
    currentTimeMillis(): number;
    /** The first step at which the simulation clock reaches `epochMillis`. */
    stepAtMillis(epochMillis: number): number;
}

export interface ThreadSettings {
    daemon?: boolean;
    priority?: number;
}

/** Settings made before `start()` creates the thread record. */
interface PendingSettings {
    daemon: boolean;
    priority: number;
    name: string | null;
}

export type SchedulerEvent =
    | { kind: 'started' | 'exited'; threadId: number; name: string }
    | { kind: 'error'; threadId: number; name: string; error: unknown };

/** What every step reports: the thread it ran, if any, its last instruction, and thread events. */
interface StepOutcome {
    thread: SchedulerThread | null;
    instruction: SteppedYield | null;
    events: SchedulerEvent[];
}

export type StepResult =
    /** A thread ran, or the clock moved on while every thread waited, which leaves `thread` null. */
    | StepOutcome & { status: 'progressed' }
    /** Every non-daemon thread has ended. */
    | StepOutcome & { status: 'finished' }
    /** `thread` waits for terminal input. */
    | StepOutcome & { status: 'needsInput'; thread: SchedulerThread; message: string }
    /** Nothing can run, no timer is pending and nobody waits for input. */
    | StepOutcome & { status: 'deadlocked'; thread: null; instruction: null; report: string };

/**
 * `java.lang.Thread` operations the runner calls: starting, sleeping,
 * joining and interrupting threads, and the settings a program makes on a
 * thread object before `start()` creates its thread.
 */
export interface ThreadOperations {
    threadFor(object: unknown): SchedulerThread | null;
    /** A `Thread.currentThread()` value the program can call `getName()` on. */
    currentThreadHandle(): unknown;
    setPendingDaemon(object: unknown, value: unknown): void;
    pendingDaemon(object: unknown): boolean;
    setPendingPriority(object: unknown, priority: number, thread: SchedulerThread | null): void;
    pendingPriority(object: unknown): number;
    setThreadName(object: unknown, name: string, thread: SchedulerThread | null): void;
    pendingName(object: unknown, fallback: string | null | undefined): string;
    /** A NEW thread that runs `runMethod` on `hamster`. */
    spawn(hamster: unknown, runMethod: FunctionDeclaration | null, name: string | null): SchedulerThread;
    /** A NEW thread whose body is `makeBody(state)`, for `new Thread(runnable)`. */
    spawnNative(owner: unknown, makeBody: (state: ThreadState) => RunnerGenerator<unknown>, name: string): SchedulerThread;
    start(thread: SchedulerThread): void;
    yieldNow(): RunnerGenerator<void>;
    sleep(milliseconds: number): RunnerGenerator<void>;
    join(target: SchedulerThread | null, milliseconds: number): RunnerGenerator<void>;
    interrupt(target: SchedulerThread | null): void;
    isInterrupted(target: SchedulerThread | null): boolean;
    /** Reads and clears the current thread's flag, as `Thread.interrupted()` does. */
    consumeInterrupted(): boolean;
    stopThread(target: SchedulerThread | null): void;
}

/**
 * The scheduler a program's threads share, reached through
 * `programState.scheduler`. The top level runs and inspects the program;
 * each Java facility the runner blocks on has its own group.
 */
export interface Scheduler {
    readonly ThreadStatus: typeof ThreadStatus;
    /** Registers the already-built main thread state as thread 1. */
    registerMain(mainState: ThreadState): SchedulerThread;
    /** Advances at most one thread by at most one runner step. */
    step(options?: StepOptions): StepResult;
    /** Resolves a thread parked on terminal input. */
    provideInput(thread?: SchedulerThread | null): void;
    reset(): void;
    isFinished(): boolean;
    isDeadlocked(): boolean;
    deadlockReport(): string | null;
    current(): SchedulerThread | null;
    allThreads(): SchedulerThread[];
    liveThreads(): SchedulerThread[];
    threadById(id: unknown): SchedulerThread | null;
    stepCount(): number;
    /** Epoch milliseconds on the simulation clock; the runtime takes it as its clock, without `this`. */
    currentTimeMillis: () => number;

    readonly threads: ThreadOperations;
    readonly locks: LockOperations;
    readonly coordinators: CoordinatorOperations;
    readonly timers: TimerOperations;
}

function durationToSteps(milliseconds: unknown): number {
    const ms = Number(milliseconds);
    if (!Number.isFinite(ms) || ms <= 0) return 0;
    return Math.max(1, Math.round(ms * STEPS_PER_MILLISECOND));
}

export function createScheduler(programState: ProgramState, options: SchedulerOptions = {}): Scheduler {
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const maxThreads = options.maxThreads || DEFAULT_MAX_THREADS;
    const now = typeof options.now === 'function' ? options.now : () => Date.now();

    const threads: SchedulerThread[] = [];
    let nextThreadId = 1;
    let current: SchedulerThread | null = null;
    let stepCount = 0;
    let pendingEvents: SchedulerEvent[] = [];
    let clockOriginMillis = now();

    /**
     * `setDaemon`/`setPriority`/`setName` may be called before `start()`, when
     * no thread record exists yet, so those settings are parked against the
     * hamster object until the thread is created.
     */
    const pendingSettings = new Map<unknown, PendingSettings>();

    function settingsFor(object: unknown): PendingSettings {
        let settings = pendingSettings.get(object);
        if (!settings) {
            settings = { daemon: false, priority: DEFAULT_PRIORITY, name: null };
            pendingSettings.set(object, settings);
        }
        return settings;
    }

    // ── thread records ──────────────────────────────────────────────────────

    function requireThreadCapacity(): void {
        if (liveThreads().length >= maxThreads) {
            throw schedulerError('Too many hamster threads (limit ' + maxThreads + ')');
        }
    }

    /** Creates a NEW thread record for `state`, links the two, and adds it to the thread list. */
    function addThread(
        name: string,
        hamster: unknown,
        state: ThreadState,
        { daemon = false, priority = DEFAULT_PRIORITY }: ThreadSettings = {}
    ): SchedulerThread {
        const thread: SchedulerThread = {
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

    function markStarted(thread: SchedulerThread): void {
        thread.status = ThreadStatus.RUNNABLE;
        pendingEvents.push({ kind: 'started', threadId: thread.id, name: thread.name });
    }

    function liveThreads(): SchedulerThread[] {
        return threads.filter(thread => thread.status !== ThreadStatus.TERMINATED);
    }

    function runnableThreads(): SchedulerThread[] {
        return threads.filter(thread =>
            (thread.status === ThreadStatus.RUNNABLE || thread.status === ThreadStatus.RUNNING) &&
            thread.pendingInput === null);
    }

    /** Weighted by priority so a higher-priority thread is picked more often, never starving others. */
    function pick(): SchedulerThread | null {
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

    function terminate(thread: SchedulerThread, error: unknown): void {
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

    function wakeJoiners(target: SchedulerThread): void {
        for (const thread of threads) {
            if (thread.status === ThreadStatus.JOINING && thread.blockedOn === target) {
                thread.blockedOn = null;
                thread.wakeAtStep = null;
                thread.status = ThreadStatus.RUNNABLE;
            }
        }
    }

    function wakeExpiredTimers(): void {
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

    function hasPendingTimer(): boolean {
        return threads.some(thread => thread.wakeAtStep !== null &&
            thread.status !== ThreadStatus.TERMINATED);
    }

    function earliestWakeStep(): number {
        let earliest = Infinity;
        for (const thread of threads) {
            if (thread.wakeAtStep !== null && thread.status !== ThreadStatus.TERMINATED) {
                earliest = Math.min(earliest, thread.wakeAtStep);
            }
        }
        return earliest;
    }

    /** Advance the clock while nothing can run; long gaps are skipped in one step. */
    function advanceIdleClock(): void {
        const gap = earliestWakeStep() - stepCount;
        stepCount += gap > MAX_PACED_IDLE_STEPS ? gap : 1;
    }

    // ── simulation clock ────────────────────────────────────────────────────

    /** Wall-clock time at program start plus the simulated time elapsed since. */
    function currentTimeMillis(): number {
        return clockOriginMillis + Math.round(stepCount / STEPS_PER_MILLISECOND);
    }

    /** The first step at which `currentTimeMillis()` reaches `epochMillis`. */
    function stepAtMillis(epochMillis: number): number {
        return Math.ceil((epochMillis - clockOriginMillis) * STEPS_PER_MILLISECOND);
    }

    function hasPendingInput(): boolean {
        return threads.some(thread => thread.pendingInput !== null &&
            thread.status !== ThreadStatus.TERMINATED);
    }

    function isFinished(): boolean {
        return threads.every(thread =>
            thread.status === ThreadStatus.TERMINATED || thread.daemon);
    }

    function terminateDaemons(): void {
        for (const thread of threads) {
            if (thread.daemon && thread.status !== ThreadStatus.TERMINATED) {
                if (typeof thread.state.generator?.return === 'function') {
                    try { thread.state.generator.return(undefined); } catch { /* already unwound */ }
                }
                terminate(thread, null);
            }
        }
    }

    function drainEvents(): SchedulerEvent[] {
        const events = pendingEvents;
        pendingEvents = [];
        return events;
    }

    // ── deadlock reporting ──────────────────────────────────────────────────

    function describeWait(thread: SchedulerThread): string | null {
        // Lock records and the joined thread; coordinator records are described by their module.
        const blockedOn = thread.blockedOn as LockRecord | SchedulerThread | null;
        switch (thread.status) {
            case ThreadStatus.BLOCKED:
                if (blockedOn?.kind === 'semaphore') {
                    return 'waiting for a semaphore permit';
                }
                if (blockedOn?.kind === 'reentrantLock') {
                    return 'waiting for a reentrant lock held by ' + (blockedOn.owner?.name ?? 'another hamster');
                }
                return 'waiting to enter a synchronized section held by ' +
                    ((blockedOn as { owner?: SchedulerThread | null } | null)?.owner?.name ?? 'another hamster');
            case ThreadStatus.WAITING:
                if (isCoordinatorRecord(thread.blockedOn)) return coordinators.describeWait(thread);
                return blockedOn?.kind === 'condition'
                    ? 'suspended in Condition.await(), nobody has signalled it'
                    : 'suspended in wait(), nobody has signalled it';
            case ThreadStatus.TIMED_WAITING: return 'suspended in a timed wait';
            case ThreadStatus.JOINING: return 'waiting for ' + ((blockedOn as SchedulerThread | null)?.name ?? 'another hamster');
            default: return thread.status;
        }
    }

    function deadlockReport(): string | null {
        const stuck = liveThreads();
        if (stuck.length === 0) return null;
        const lines = stuck.map(thread => `  - ${thread.name} (#${thread.id}): ${describeWait(thread)}`);
        return 'All hamsters are blocked:\n' + lines.join('\n');
    }

    function isDeadlocked(): boolean {
        return runnableThreads().length === 0 && !hasPendingTimer() &&
            !hasPendingInput() && liveThreads().length > 0;
    }

    // ── the scheduler object ────────────────────────────────────────────────

    const context: SchedulerContext = {
        programState,
        currentThread: () => current,
        wakeStepAfter: milliseconds => stepCount + durationToSteps(milliseconds),
        startWorkerThread(name, makeBody, settings) {
            requireThreadCapacity();
            const thread = addThread(name, null, createNativeThreadState(programState, makeBody), settings);
            markStarted(thread);
            return thread;
        },
        interrupt: target => threadOperations.interrupt(target),
        currentTimeMillis,
        stepAtMillis,
    };
    const locks = createLocks(context);
    const coordinators = createCoordinators(context);
    const timers = createTimers(context);

    const threadOperations: ThreadOperations = {
        threadFor(object: unknown): SchedulerThread | null {
            return threads.find(thread => thread.hamster === object) || null;
        },

        /** A `Thread.currentThread()` handle the program can call `getName()` on. */
        currentThreadHandle(): unknown {
            if (!current) return null;
            return current.hamster || { __kind: 'threadHandle', __threadId: current.id };
        },

        setPendingDaemon(object: unknown, value: unknown): void { settingsFor(object).daemon = Boolean(value); },
        pendingDaemon(object: unknown): boolean { return settingsFor(object).daemon; },

        setPendingPriority(object: unknown, priority: number, thread: SchedulerThread | null): void {
            settingsFor(object).priority = priority;
            if (thread) thread.priority = priority;
        },
        pendingPriority(object: unknown): number { return settingsFor(object).priority; },

        setThreadName(object: unknown, name: string, thread: SchedulerThread | null): void {
            settingsFor(object).name = name;
            if (thread) thread.name = name;
        },
        pendingName(object: unknown, fallback: string | null | undefined): string {
            return settingsFor(object).name || fallback || 'Hamster';
        },

        spawn(hamster: unknown, runMethod: FunctionDeclaration | null, name: string | null): SchedulerThread {
            requireThreadCapacity();
            const state = createThreadState(programState, runMethod, hamster);
            const settings = settingsFor(hamster);
            return addThread(settings.name || name || 'Hamster', hamster, state, settings);
        },

        start(thread: SchedulerThread): void {
            if (thread.status !== ThreadStatus.NEW) {
                throw schedulerError('Hamster ' + thread.name + ' has already been started');
            }
            markStarted(thread);
        },

        *yieldNow(): RunnerGenerator<void> {
            yield BLOCKED_YIELD;
        },

        *sleep(milliseconds: number): RunnerGenerator<void> {
            // Called from a running thread, which is always the current one.
            const thread = current!;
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

        *join(target: SchedulerThread | null, milliseconds: number): RunnerGenerator<void> {
            const thread = current!; // as in sleep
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

        interrupt(target: SchedulerThread | null): void {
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

        isInterrupted(target: SchedulerThread | null): boolean {
            return Boolean(target && target.interrupted);
        },

        /** Reads *and clears* the current thread's flag, matching `Thread.interrupted()`. */
        consumeInterrupted(): boolean {
            if (!current) return false;
            const was = current.interrupted;
            current.interrupted = false;
            return was;
        },

        stopThread(target: SchedulerThread | null): void {
            if (!target || target.status === ThreadStatus.TERMINATED) return;
            if (typeof target.state.generator?.return === 'function') {
                try { target.state.generator.return(undefined); } catch { /* already unwound */ }
            }
            terminate(target, null);
        },

        /** A thread whose body is `makeBody(state)`, for `new Thread(runnable)`. Not started yet. */
        spawnNative(owner: unknown, makeBody: (state: ThreadState) => RunnerGenerator<unknown>, name: string): SchedulerThread {
            requireThreadCapacity();
            const state = createNativeThreadState(programState, makeBody);
            const settings = settingsFor(owner);
            return addThread(settings.name || name, owner, state, settings);
        },
    };


    const scheduler: Scheduler = {
        ThreadStatus,

        /** Registers the already-built main thread state as thread 1. */
        registerMain(mainState: ThreadState): SchedulerThread {
            const thread = addThread(MAIN_THREAD_NAME, null, mainState);
            current = thread;
            markStarted(thread);
            return thread;
        },

        allThreads(): SchedulerThread[] { return [...threads]; },
        liveThreads(): SchedulerThread[] { return liveThreads(); },
        current(): SchedulerThread | null { return current; },
        threadById(id: unknown): SchedulerThread | null { return threads.find(thread => thread.id === Number(id)) || null; },
        isFinished,
        deadlockReport,
        isDeadlocked,
        stepCount(): number { return stepCount; },
        currentTimeMillis,

        reset(): void {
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
        step(opts?: StepOptions): StepResult {
            wakeExpiredTimers();

            const thread = pick();
            if (!thread) {
                if (isFinished()) {
                    terminateDaemons();
                    return { status: 'finished', thread: null, instruction: null, events: drainEvents() };
                }
                if (hasPendingTimer()) {
                    // Nothing runnable but a timer is pending: let the clock advance.
                    advanceIdleClock();
                    return { status: 'progressed', thread: null, instruction: null, events: drainEvents() };
                }
                if (hasPendingInput()) {
                    // hasPendingInput found such a thread.
                    const waiting = threads.find(t => t.pendingInput !== null && t.status !== ThreadStatus.TERMINATED)!;
                    return {
                        status: 'needsInput', thread: waiting, instruction: null,
                        events: drainEvents(), message: waiting.pendingInput!.message,
                    };
                }
                // Not finished, so a live thread is stuck and the report names it.
                return { status: 'deadlocked', thread: null, instruction: null, events: drainEvents(), report: deadlockReport()! };
            }

            current = thread;
            thread.status = ThreadStatus.RUNNING;
            stepCount++;

            let progressed: boolean;
            try {
                progressed = executeRunnerStep(thread.state, opts);
            } catch (error) {
                if (error instanceof RunnerPause) {
                    thread.pendingInput = { message: error.message };
                    thread.status = ThreadStatus.RUNNABLE;
                    return {
                        status: 'needsInput', thread, instruction: thread.state.lastInstruction,
                        events: drainEvents(), message: error.message,
                    };
                }
                // An uncaught error kills only this thread (FR-008).
                terminate(thread, error);
                return {
                    status: 'progressed', thread, instruction: thread.state.lastInstruction,
                    events: drainEvents(),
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
            };
        },

        /** Resolves a thread parked on terminal input. */
        provideInput(thread?: SchedulerThread | null): void {
            const target = thread || threads.find(t => t.pendingInput !== null);
            if (target) target.pendingInput = null;
        },


        threads: threadOperations,
        locks: locks.operations,
        coordinators: coordinators.operations,
        timers: timers.operations,
    };

    programState.scheduler = scheduler;
    return scheduler;
}
