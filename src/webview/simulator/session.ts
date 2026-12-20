/**
 * The program the simulator runs, without any DOM: its source and class
 * programs, its compiled threads and scheduler, the thread waiting for
 * terminal input, and the one timer that paces it. The toolbar (`index.ts`),
 * the debugger controller (`debugger.ts`) and the headless test harness all
 * drive the program through a session, so they cannot disagree about which
 * program runs or step it from two loops at once.
 */
import type { HamsterLanguageError } from '../../../lang/hamster-lexer.ts';
import { parseProgram } from '../../../lang/hamster-parser.ts';
import type { Program } from '../../../lang/hamster-ast.ts';
import { createRunnerState, type StepOptions } from '../../../lang/hamster-runner.ts';
import { createScheduler, type SchedulerOptions, type StepResult } from '../../../lang/hamster-scheduler.ts';
import { collectDiagnostics } from '../../../lang/hamster-semantics.ts';
import type { RuntimeAdapter, Scheduler, SchedulerThread, ThreadState } from '../../../lang/hamster-state.ts';

export interface ProgramSessionOptions {
    runtime: RuntimeAdapter;
    /** Passed to every program's scheduler, such as a seeded `random` for tests. */
    schedulerOptions?: SchedulerOptions;
}

/** What `check()` found, for the toolbar's Compile button. */
export type CheckResult =
    | { status: 'ok' }
    | { status: 'noProgram' }
    /** Semantic errors in the program, in source order. */
    | { status: 'diagnostics'; errors: HamsterLanguageError[] }
    | { status: 'classProgramError'; message: string }
    /** A parse error, with the line of its token when it has one. */
    | { status: 'error'; message: string; line: number | null };

export interface ProgramSession {
    /** Replaces the program; returns false when exactly this program is already loaded. */
    load(source: string, classSources: string[]): boolean;
    hasProgram(): boolean;
    /** Compiles the program and creates its main thread, ready to step; throws the compile error. */
    start(): void;
    /** Checks the program as Compile does, without starting it. */
    check(): CheckResult;
    /** Discards the program: no tick runs, and no thread waits for input. */
    stop(): void;
    /** Ends the program after an error the scheduler did not attribute to one thread. */
    fail(): void;
    scheduler(): Scheduler | null;
    /** The main thread's state, which also holds the program's globals; null before `start()`. */
    mainState(): ThreadState | null;
    /** The state of thread `threadId`, or null when there is no such thread. */
    threadState(threadId: number): ThreadState | null;
    /** Started and not yet finished: paused, stepping or running. */
    isStarted(): boolean;
    /** Runs one scheduler step. Call it only while the program is started. */
    step(options?: StepOptions): StepResult;
    /**
     * Lets the thread that asked for terminal input run on: after the engine
     * received the value, or with none when the input is cancelled.
     */
    releaseInputThread(): void;
    /**
     * Runs `tick` after `delayMs`, replacing a tick either driver scheduled
     * before, so the toolbar and the debugger never step the program at once.
     */
    scheduleTick(tick: () => void, delayMs: number): void;
    cancelTick(): void;
    isTicking(): boolean;
}

function errorMessage(error: unknown): string {
    return (error as Error | null | undefined)?.message || String(error);
}

export function createProgramSession({ runtime, schedulerOptions }: ProgramSessionOptions): ProgramSession {
    let source = '';
    let classSources: string[] = [];
    /** The main thread's state, from `start()` until `stop()`. */
    let mainState: ThreadState | null = null;
    /** The thread parked on terminal input, so only it waits while the others run. */
    let inputThread: SchedulerThread | null = null;
    let tickTimer: ReturnType<typeof setTimeout> | null = null;

    function scheduler(): Scheduler | null {
        return mainState?.programState.scheduler ?? null;
    }

    function parseClassModules(): Program[] {
        return classSources.map(classSource => {
            const moduleAst = parseProgram(classSource, { requireMain: false, strict: true });
            if (!moduleAst.classes?.length) {
                throw new Error('A discovered class program did not declare a class.');
            }
            return moduleAst;
        });
    }

    function cancelTick(): void {
        if (tickTimer !== null) {
            clearTimeout(tickTimer);
            tickTimer = null;
        }
    }

    function releaseInputThread(): void {
        scheduler()?.provideInput(inputThread);
        inputThread = null;
    }

    return {
        load(newSource: string, newClassSources: string[]): boolean {
            if (newSource === source && JSON.stringify(newClassSources) === JSON.stringify(classSources)) return false;
            source = newSource;
            classSources = newClassSources;
            return true;
        },

        hasProgram(): boolean {
            return source !== '';
        },

        start(): void {
            mainState = null;
            const ast = parseProgram(source);
            if (ast.programType === 'class') {
                throw new Error('Class programs cannot be run directly.');
            }
            mainState = createRunnerState(ast, runtime, parseClassModules(), { createScheduler, schedulerOptions });
        },

        check(): CheckResult {
            if (!source) return { status: 'noProgram' };
            try {
                const errors = collectDiagnostics(source);
                if (errors.length > 0) return { status: 'diagnostics', errors };
                const ast = parseProgram(source, { strict: true });
                let classModules: Program[];
                try {
                    classModules = parseClassModules();
                } catch (error) {
                    return { status: 'classProgramError', message: errorMessage(error) };
                }
                if (ast.programType === 'class') {
                    if (!ast.classes?.length) throw new Error('A class program must declare a class.');
                } else {
                    // Building the runner state reports errors the parser leaves to it, such as a missing main.
                    createRunnerState(ast, runtime, classModules);
                }
                return { status: 'ok' };
            } catch (error) {
                const token = (error as { token?: { line?: number } | null }).token;
                return { status: 'error', message: errorMessage(error), line: token?.line || null };
            }
        },

        stop(): void {
            cancelTick();
            inputThread = null;
            mainState = null;
        },

        fail(): void {
            if (mainState) mainState.finished = true;
        },

        scheduler,

        mainState(): ThreadState | null {
            return mainState;
        },

        threadState(threadId: number): ThreadState | null {
            return scheduler()?.threadById(threadId)?.state ?? null;
        },

        isStarted(): boolean {
            const activeScheduler = scheduler();
            return Boolean(activeScheduler && !mainState!.finished && !activeScheduler.isFinished());
        },

        step(options?: StepOptions): StepResult {
            // isStarted() guarantees a scheduler.
            const result = scheduler()!.step(options);
            if (result.status === 'needsInput') inputThread = result.thread;
            if (result.status === 'finished') mainState!.finished = true;
            return result;
        },

        releaseInputThread,

        scheduleTick(tick: () => void, delayMs: number): void {
            cancelTick();
            tickTimer = setTimeout(() => {
                tickTimer = null;
                tick();
            }, delayMs);
        },
        cancelTick,
        isTicking(): boolean {
            return tickTimer !== null;
        },
    };
}
