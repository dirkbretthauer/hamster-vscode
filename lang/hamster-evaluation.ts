/**
 * Debugger expression evaluation: the read-only check, the copy of the
 * program state an evaluation runs against, and the step budget that stops
 * runaway evaluations. The runner's `evaluateExpression` runs the expression
 * itself, because that needs the interpreter.
 */
import { ASTNodeType } from './hamster-parser.ts';
import type { RunnerGenerator, RunnerYield, ThreadState } from './hamster-state.ts';

const DEBUG_EVALUATION_STEP_LIMIT = 10000;

/** Runs a debugger evaluation to its value, rejecting terminal input, hamster instructions and runaway loops. */
export function runEvaluationGenerator<Result>(generator: RunnerGenerator<Result>): Result {
    let yieldedSteps = 0;
    try {
        while (true) {
            if (++yieldedSteps > DEBUG_EVALUATION_STEP_LIMIT) {
                throw new Error('Debugger evaluation exceeded the step limit');
            }
            const result = generator.next();
            if (result.done) {
                return result.value;
            }
            // Not done, so a yield; the cast also serves the non-strict checkJs pass, which cannot narrow by `done`.
            const step = result.value as RunnerYield;
            if (step?.kind === 'needsInput') {
                throw new Error('Debugger evaluation cannot request terminal input');
            }
            if (step?.kind === 'instruction') {
                throw new Error('Debugger evaluation cannot execute hamster instructions');
            }
        }
    } finally {
        if (typeof generator.return === 'function') {
            // Closes the generator; the value it would return is discarded.
            generator.return(undefined as Result);
        }
    }
}

/** `frameId` counts frames from 1, outermost first; the innermost frame by default. */
export function stateForEvaluation(state: ThreadState, frameId?: number | string | null): ThreadState {
    let frameIndex = state.frames.length - 1;
    if (frameId != null) {
        frameIndex = Number(frameId) - 1;
        if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= state.frames.length) {
            throw new Error('Unknown stack frame: ' + frameId);
        }
    }
    const nextFrame = state.frames[frameIndex + 1];
    const scopeEnd = nextFrame ? nextFrame.scopeIndex : state.scopes.length;
    const seen = new Map<object, unknown>();
    return {
        ...state,
        scopes: state.scopes.slice(0, scopeEnd).map(scope => cloneEvaluationValue(scope, seen)),
        frames: state.frames.slice(0, Math.max(0, frameIndex + 1)),
        staticFields: cloneEvaluationValue(state.staticFields, seen),
        // Threads, monitors and timers belong to the live program; evaluation must not start or block them.
        scheduler: null,
        evaluationStepsRemaining: DEBUG_EVALUATION_STEP_LIMIT,
    };
}

/** A deep copy that keeps prototypes and shared references. */
function cloneEvaluationValue<Value>(value: Value, seen: Map<object, unknown>): Value {
    if (value == null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return seen.get(value) as Value;
    }
    if (value instanceof Map) {
        const clone = new Map();
        seen.set(value, clone);
        for (const [key, entry] of value) {
            clone.set(key, cloneEvaluationValue(entry, seen));
        }
        return clone as Value;
    }
    if (Array.isArray(value)) {
        const clone: unknown[] = [];
        seen.set(value, clone);
        for (const entry of value) {
            clone.push(cloneEvaluationValue(entry, seen));
        }
        return clone as Value;
    }
    const source = value as Record<string, unknown>;
    const clone: Record<string, unknown> = Object.create(Object.getPrototypeOf(value));
    seen.set(value, clone);
    for (const key of Object.keys(source)) {
        clone[key] = cloneEvaluationValue(source[key], seen);
    }
    return clone as Value;
}

/** Walks any node or node field; values that are not nodes pass. */
export function validateDebuggerExpression(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    const type = (node as { type?: unknown }).type;
    if (type === ASTNodeType.PrefixExpression ||
        type === ASTNodeType.PostfixExpression ||
        type === ASTNodeType.NewExpression) {
        throw new Error('Debugger evaluation only supports read-only expressions');
    }
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            value.forEach(validateDebuggerExpression);
        } else if (value && typeof value === 'object' && (value as { type?: unknown }).type) {
            validateDebuggerExpression(value);
        }
    }
}

export function isDebuggerEvaluation(state: ThreadState): state is ThreadState & { evaluationStepsRemaining: number } {
    return state.evaluationStepsRemaining != null;
}

export function consumeEvaluationStep(state: ThreadState): void {
    if (!isDebuggerEvaluation(state)) return;
    state.evaluationStepsRemaining -= 1;
    if (state.evaluationStepsRemaining < 0) {
        throw new Error('Debugger evaluation exceeded the step limit');
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// Generator-based interpreter (matches original mode A1/B)
//
// The generator yields a { kind, name } descriptor after every hamster
// instruction.  Non-hamster statements (variable decls, control flow,
// arithmetic, user-defined functions) execute transparently without yielding.
// ═══════════════════════════════════════════════════════════════════════════
