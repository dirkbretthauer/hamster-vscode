/**
 * Debugger expression evaluation: the read-only check, the copy of the
 * program state an evaluation runs against, and the step budget that stops
 * runaway evaluations. The runner's `evaluateExpression` runs the expression
 * itself, because that needs the interpreter.
 */
import { ASTNodeType } from './hamster-parser.js';

const DEBUG_EVALUATION_STEP_LIMIT = 10000;

/** Runs a debugger evaluation to its value, rejecting terminal input, hamster instructions and runaway loops. */
export function runEvaluationGenerator(generator) {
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
            if (result.value?.kind === 'needsInput') {
                throw new Error('Debugger evaluation cannot request terminal input');
            }
            if (result.value?.kind === 'instruction') {
                throw new Error('Debugger evaluation cannot execute hamster instructions');
            }
        }
    } finally {
        if (typeof generator.return === 'function') {
            generator.return();
        }
    }
}

export function stateForEvaluation(state, frameId) {
    let frameIndex = state.frames.length - 1;
    if (frameId != null) {
        frameIndex = Number(frameId) - 1;
        if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= state.frames.length) {
            throw new Error('Unknown stack frame: ' + frameId);
        }
    }
    const nextFrame = state.frames[frameIndex + 1];
    const scopeEnd = nextFrame ? nextFrame.scopeIndex : state.scopes.length;
    const seen = new Map();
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

function cloneEvaluationValue(value, seen) {
    if (value == null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return seen.get(value);
    }
    if (value instanceof Map) {
        const clone = new Map();
        seen.set(value, clone);
        for (const [key, entry] of value) {
            clone.set(key, cloneEvaluationValue(entry, seen));
        }
        return clone;
    }
    if (Array.isArray(value)) {
        const clone = [];
        seen.set(value, clone);
        for (const entry of value) {
            clone.push(cloneEvaluationValue(entry, seen));
        }
        return clone;
    }
    const clone = Object.create(Object.getPrototypeOf(value));
    seen.set(value, clone);
    for (const key of Object.keys(value)) {
        clone[key] = cloneEvaluationValue(value[key], seen);
    }
    return clone;
}

export function validateDebuggerExpression(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === ASTNodeType.PrefixExpression ||
        node.type === ASTNodeType.PostfixExpression ||
        node.type === ASTNodeType.NewExpression) {
        throw new Error('Debugger evaluation only supports read-only expressions');
    }
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            value.forEach(validateDebuggerExpression);
        } else if (value && typeof value === 'object' && value.type) {
            validateDebuggerExpression(value);
        }
    }
}

export function isDebuggerEvaluation(state) {
    return state.evaluationStepsRemaining != null;
}

export function consumeEvaluationStep(state) {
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
