/**
 * How the runner's generators unwind: `RunnerPause` for terminal input, the
 * return/break/continue signals statements hand back, and the Java stack an
 * uncaught error records. Imports nothing.
 */

export class RunnerPause extends Error {
    constructor(message = 'Runner paused') {
        super(message);
        this.name = 'RunnerPause';
    }
}

// ---------------------------------------------------------------------------
// Internal signal for return statements inside generator-based execution.
// ---------------------------------------------------------------------------
export class ReturnSignal {
    value: unknown;

    constructor(value: unknown) {
        this.value = value;
    }
}

export class BreakSignal {}

export class ContinueSignal {}

export type ControlSignal = ReturnSignal | BreakSignal | ContinueSignal;

export function isControlSignal(value: unknown): value is ControlSignal {
    return value instanceof ReturnSignal || value instanceof BreakSignal || value instanceof ContinueSignal;
}

/**
 * Records where an error escaping the current frame was thrown, as Java's
 * stack trace does: innermost call first, each with the line of the statement
 * it was executing. Outer frames keep the innermost capture.
 */
interface StackFrame {
    name: string;
    loc?: { line: number } | null;
    statementLoc?: { line: number } | null;
}

export function recordErrorStack(error: unknown, state: { frames: StackFrame[] }): void {
    if (!error || typeof error !== 'object' || error instanceof RunnerPause) return;
    const thrown = error as Error;
    if (thrown.hamsterStack) return;
    thrown.hamsterStack = state.frames.map(frame => ({
        name: frame.name,
        line: (frame.statementLoc || frame.loc)?.line ?? null,
    })).reverse();
}
