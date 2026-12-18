/**
 * `java.util.Timer` and `TimerTask` for the cooperative scheduler, on the
 * simulation clock.
 */
import { createNativeThreadState, invokeObjectMethodGen } from './hamster-runner.ts';
import { ThreadStatus, park, javaException } from './hamster-parking.ts';

/**
 * @param {object} context `{ programState, requireThreadCapacity, addThread, markStarted,
 *   currentTimeMillis, stepAtMillis }` from the scheduler
 */
export function createTimers(context) {
    const { programState, requireThreadCapacity, addThread, markStarted, currentTimeMillis, stepAtMillis } = context;
    /** Timer object → its task queue and worker thread. */
    const timers = new Map();
    /** TimerTask object → its scheduling state. */
    const timerTasks = new Map();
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

    function timerRecordFor(timer) {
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

    function taskRecordFor(task) {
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

    function wakeTimerWorker(record) {
        const worker = record.thread;
        if (worker && worker.status === ThreadStatus.TIMED_WAITING) {
            worker.wakeAtStep = null;
            worker.status = ThreadStatus.RUNNABLE;
        }
    }

    function* parkTimerWorker(thread, wakeAtStep) {
        thread.status = ThreadStatus.TIMED_WAITING;
        thread.blockedOn = null;
        thread.wakeAtStep = wakeAtStep;
        yield* park(thread, () => thread.status === ThreadStatus.TIMED_WAITING);
    }

    /** Cancelled tasks stay queued until they fall due or are purged, as in Java's TimerThread. */
    function nextDueTask(record) {
        return record.queue.reduce((earliest, task) =>
            earliest === null || task.nextExecutionMillis < earliest.nextExecutionMillis ? task : earliest, null);
    }

    /** Java computes the next execution *before* running the task, so a slow task can't drift a fixed-rate schedule. */
    function claimExecution(record, task, nowMillis) {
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

    function* timerWorkerBody(record, state) {
        const thread = state.thread;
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

    function startTimerWorker(record) {
        requireThreadCapacity();
        const state = createNativeThreadState(programState, threadState => timerWorkerBody(record, threadState));
        const thread = addThread(record.name, null, state, { daemon: record.isDaemon });
        record.thread = thread;
        markStarted(thread);
    }

    const operations = {
        // ── java.util.Timer / TimerTask, called by the runner ───────────────

        /**
         * @param {number} firstExecutionMillis absolute epoch time of the first run
         * @param {number} periodMillis 0 for a one-shot task
         */
        scheduleTimerTask(timer, task, firstExecutionMillis, periodMillis, isFixedRate) {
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
        cancelTimer(timer) {
            const record = timerRecordFor(timer);
            record.isCancelled = true;
            record.queue = [];
            wakeTimerWorker(record);
        },

        purgeTimer(timer) {
            const record = timerRecordFor(timer);
            const before = record.queue.length;
            record.queue = record.queue.filter(task => task.state !== TaskState.CANCELLED);
            return before - record.queue.length;
        },

        /** True when cancelling prevented at least one future run, as in `TimerTask.cancel()`. */
        cancelTimerTask(task) {
            const record = taskRecordFor(task);
            const preventedRun = record.state === TaskState.SCHEDULED;
            record.state = TaskState.CANCELLED;
            return preventedRun;
        },

        timerTaskScheduledExecutionTime(task) {
            return timerTasks.get(task)?.lastScheduledMillis ?? 0;
        },
    };

    function reset() {
        timers.clear();
        timerTasks.clear();
        nextTimerSerial = 0;
    }

    return { operations, reset };
}
