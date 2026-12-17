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
    constructor(value) {
        this.value = value;
    }
}

export class BreakSignal {}

export class ContinueSignal {}

export function isControlSignal(value) {
    return value instanceof ReturnSignal || value instanceof BreakSignal || value instanceof ContinueSignal;
}

/**
 * Records where an error escaping the current frame was thrown, as Java's
 * stack trace does: innermost call first, each with the line of the statement
 * it was executing. Outer frames keep the innermost capture.
 */
export function recordErrorStack(error, state) {
    if (!error || typeof error !== 'object' || error instanceof RunnerPause || error.hamsterStack) return;
    error.hamsterStack = state.frames.map(frame => ({
        name: frame.name,
        line: (frame.statementLoc || frame.loc)?.line ?? null,
    })).reverse();
}
