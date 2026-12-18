/**
 * `java.util.Timer` and `TimerTask` for the cooperative scheduler, on the
 * simulation clock.
 */
import { createNativeThreadState, invokeObjectMethodGen } from './hamster-runner.ts';
import { ThreadStatus, park, javaException } from './hamster-parking.ts';
import type { RunnerGenerator, SchedulerThread, ThreadState } from './hamster-state.ts';
import type { SchedulerContext } from './hamster-scheduler.ts';

/** A `java.util.Timer` as the runtime adapter creates it. */
interface TimerObject {
    timerName?: string;
    isDaemon?: unknown;
}

interface TimerRecord {
    name: string;
    isDaemon: boolean;
    isCancelled: boolean;
    queue: TimerTaskRecord[];
    thread: SchedulerThread | null;
}

interface TimerTaskRecord {
    /** The TimerTask object, whose `run()` the worker calls. */
    task: unknown;
    state: string;
    nextExecutionMillis: number;
    periodMillis: number;
    isFixedRate: boolean;
    lastScheduledMillis: number;
}

export function createTimers(context: Pick<
    SchedulerContext,
    'programState' | 'requireThreadCapacity' | 'addThread' | 'markStarted' | 'currentTimeMillis' | 'stepAtMillis'
>) {
    const { programState, requireThreadCapacity, addThread, markStarted, currentTimeMillis, stepAtMillis } = context;
    /** Timer object → its task queue and worker thread. */
    const timers = new Map<TimerObject, TimerRecord>();
    /** TimerTask object → its scheduling state. */
    const timerTasks = new Map<unknown, TimerTaskRecord>();
    let nextTimerSerial = 0;

    // ── java.util.Timer ─────────────────────────────────────────────────────
    //
    // Each Timer owns one worker thread, as in Java: its tasks run one after
    // another on that thread, so a long `run()` delays the next task. The
    // worker parks on the simulation clock between tasks, and it ends when its
    // queue is empty, so a program whose timers have nothing left to do can
    // finish (Java would keep a non-daemon timer thread alive forever).

    const TaskState = Object.freeze({
        VIRGIN: 'virgin', SCHEDULED: 'scheduled', EXECUTED: 'executed', CANCELLED: 'cancelled',
    });

    function timerRecordFor(timer: TimerObject): TimerRecord {
        let record = timers.get(timer);
        if (!record) {
            record = {
                name: timer.timerName || 'Timer-' + nextTimerSerial++,
                isDaemon: Boolean(timer.isDaemon),
                isCancelled: false,
                queue: [],
                thread: null,
            };
            timers.set(timer, record);
        }
        return record;
    }

    function taskRecordFor(task: unknown): TimerTaskRecord {
        let record = timerTasks.get(task);
        if (!record) {
            record = {
                task,
                state: TaskState.VIRGIN,
                nextExecutionMillis: 0,
                periodMillis: 0,
                isFixedRate: false,
                lastScheduledMillis: 0,
            };
            timerTasks.set(task, record);
        }
        return record;
    }

    function wakeTimerWorker(record: TimerRecord): void {
        const worker = record.thread;
        if (worker && worker.status === ThreadStatus.TIMED_WAITING) {
            worker.wakeAtStep = null;
            worker.status = ThreadStatus.RUNNABLE;
        }
    }

    function* parkTimerWorker(thread: SchedulerThread, wakeAtStep: number): RunnerGenerator<void> {
        thread.status = ThreadStatus.TIMED_WAITING;
        thread.blockedOn = null;
        thread.wakeAtStep = wakeAtStep;
        yield* park(thread, () => thread.status === ThreadStatus.TIMED_WAITING);
    }

    /** Cancelled tasks stay queued until they fall due or are purged, as in Java's TimerThread. */
    function nextDueTask(record: TimerRecord): TimerTaskRecord | null {
        return record.queue.reduce<TimerTaskRecord | null>((earliest, task) =>
            earliest === null || task.nextExecutionMillis < earliest.nextExecutionMillis ? task : earliest, null);
    }

    /** Java computes the next execution *before* running the task, so a slow task can't drift a fixed-rate schedule. */
    function claimExecution(record: TimerRecord, task: TimerTaskRecord, nowMillis: number): void {
        task.lastScheduledMillis = task.nextExecutionMillis;
        if (task.periodMillis === 0) {
            task.state = TaskState.EXECUTED;
            record.queue.splice(record.queue.indexOf(task), 1);
            return;
        }
        task.nextExecutionMillis = task.isFixedRate
            ? task.nextExecutionMillis + task.periodMillis
            : nowMillis + task.periodMillis;
    }

    function* timerWorkerBody(record: TimerRecord, state: ThreadState): RunnerGenerator<void> {
        // addThread registers the thread before its body first runs.
        const thread = state.thread!;
        try {
            while (!record.isCancelled) {
                const task = nextDueTask(record);
                if (!task) return;
                const nowMillis = currentTimeMillis();
                if (task.nextExecutionMillis > nowMillis) {
                    yield* parkTimerWorker(thread, stepAtMillis(task.nextExecutionMillis));
                    continue;
                }
                if (task.state !== TaskState.SCHEDULED) {
                    record.queue.splice(record.queue.indexOf(task), 1);
                    continue;
                }
                claimExecution(record, task, nowMillis);
                yield* invokeObjectMethodGen(task.task, 'run', [], state);
            }
        } catch (error) {
            // As in Java, an exception escaping a task kills the timer.
            record.isCancelled = true;
            record.queue = [];
            throw error;
        } finally {
            if (record.thread === thread) record.thread = null;
        }
    }

    function startTimerWorker(record: TimerRecord): void {
        requireThreadCapacity();
        const state = createNativeThreadState(programState, threadState => timerWorkerBody(record, threadState));
        const thread = addThread(record.name, null, state, { daemon: record.isDaemon });
        record.thread = thread;
        markStarted(thread);
    }

    const operations = {
        // ── java.util.Timer / TimerTask, called by the runner ───────────────

        /**
         * @param firstExecutionMillis absolute epoch time of the first run
         * @param periodMillis 0 for a one-shot task
         */
        scheduleTimerTask(
            timer: TimerObject,
            task: unknown,
            firstExecutionMillis: number,
            periodMillis: number,
            isFixedRate: boolean
        ): void {
            const record = timerRecordFor(timer);
            if (record.isCancelled) throw javaException('IllegalStateException', 'Timer already cancelled.');
            const taskRecord = taskRecordFor(task);
            if (taskRecord.state !== TaskState.VIRGIN) {
                throw javaException('IllegalStateException', 'Task already scheduled or cancelled');
            }
            taskRecord.state = TaskState.SCHEDULED;
            taskRecord.nextExecutionMillis = firstExecutionMillis;
            taskRecord.periodMillis = periodMillis;
            taskRecord.isFixedRate = isFixedRate;
            record.queue.push(taskRecord);
            if (record.thread) {
                wakeTimerWorker(record);
            } else {
                startTimerWorker(record);
            }
        },

        /** Discards every scheduled task; a task that is running finishes first. */
        cancelTimer(timer: TimerObject): void {
            const record = timerRecordFor(timer);
            record.isCancelled = true;
            record.queue = [];
            wakeTimerWorker(record);
        },

        purgeTimer(timer: TimerObject): number {
            const record = timerRecordFor(timer);
            const before = record.queue.length;
            record.queue = record.queue.filter(task => task.state !== TaskState.CANCELLED);
            return before - record.queue.length;
        },

        /** True when cancelling prevented at least one future run, as in `TimerTask.cancel()`. */
        cancelTimerTask(task: unknown): boolean {
            const record = taskRecordFor(task);
            const preventedRun = record.state === TaskState.SCHEDULED;
            record.state = TaskState.CANCELLED;
            return preventedRun;
        },

        timerTaskScheduledExecutionTime(task: unknown): number {
            return timerTasks.get(task)?.lastScheduledMillis ?? 0;
        },
    };

    function reset(): void {
        timers.clear();
        timerTasks.clear();
        nextTimerSerial = 0;
    }

    return { operations, reset };
}
