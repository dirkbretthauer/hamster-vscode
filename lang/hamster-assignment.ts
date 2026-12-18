/**
 * Assignment targets: a variable, field, static field or array element as a
 * `{ get, set }` reference, shared by `=`, compound assignment and `++`/`--`.
 * The runner passes its evaluators to `createAssignment`, so this module does
 * not import the runner.
 */
import { ASTNodeType, type AssignmentTarget } from './hamster-parser.ts';
import { nullPointerException } from './hamster-exceptions.ts';
import { findInstanceFieldOwner, findStaticFieldOwner } from './hamster-classes.ts';
import { checkIndexBounds, readIndexValue } from './hamster-values.ts';
import {
    assignVariable,
    currentClassName,
    getVariable,
    hasLocalVariable,
    readMemberValue,
    tryGetVariable,
    type RuntimeObject,
} from './hamster-scopes.ts';
import type { Interpreter, RunnerGenerator, ThreadState } from './hamster-state.ts';

/** A variable, field or array element that `=`, compound assignment and `++`/`--` read and write. */
export interface AssignmentReference {
    get(): unknown;
    set(value: unknown): void;
}

export function createAssignment(interpreter: Pick<Interpreter, 'evalExpressionGen' | 'initializeClassGen'>) {
    const { evalExpressionGen, initializeClassGen } = interpreter;

    // ---------------------------------------------------------------------------
    // Assignment target generator
    // ---------------------------------------------------------------------------
    function* assignTargetGen(
        state: ThreadState,
        targetNode: AssignmentTarget | null,
        name: string | null,
        value: unknown,
        callDepth: number
    ): RunnerGenerator<void> {
        const reference = yield* resolveAssignmentTargetGen(state, targetNode, name, callDepth);
        reference.set(value);
    }

    /** `name` stands in for the target when there is no target node. */
    function* resolveAssignmentTargetGen(
        state: ThreadState,
        targetNode: AssignmentTarget | null,
        name: string | null,
        callDepth: number
    ): RunnerGenerator<AssignmentReference> {
        if (targetNode && targetNode.type === ASTNodeType.Identifier) {
            const receiver = tryGetVariable(state, 'this') as RuntimeObject | undefined;
            const isLocal = hasLocalVariable(state, targetNode.name);
            const fieldOwner = !isLocal && receiver
                ? findInstanceFieldOwner(state, currentClassName(state), targetNode.name)
                : null;
            const staticOwner = !isLocal && !fieldOwner
                ? findStaticFieldOwner(state, currentClassName(state), targetNode.name)
                : null;
            // A field owner is only found for a receiver, an instance of a user class with its
            // field scopes and fields; a static owner always has its static field map.
            return {
                get: () => fieldOwner
                    ? receiver!.__fieldScopes![fieldOwner][targetNode.name]
                    : staticOwner
                        ? state.staticFields.get(staticOwner)!.get(targetNode.name)
                        : getVariable(state, targetNode.name),
                set: value => {
                    if (fieldOwner) {
                        receiver!.__fieldScopes![fieldOwner][targetNode.name] = value;
                        receiver!.fields![targetNode.name] = value;
                    } else if (staticOwner) {
                        state.staticFields.get(staticOwner)!.set(targetNode.name, value);
                    } else {
                        assignVariable(state, targetNode.name, value);
                    }
                },
            };
        }
        if (!targetNode && name) {
            return {
                get: () => getVariable(state, name),
                set: value => assignVariable(state, name, value),
            };
        }
        if (targetNode && targetNode.type === ASTNodeType.MemberExpression) {
            let receiver: RuntimeObject | null | undefined;
            let fieldStartClass: string | null | undefined = null;
            if (targetNode.object?.type === ASTNodeType.SuperExpression) {
                receiver = getVariable(state, 'this') as RuntimeObject;
                // currentClassName is null outside a class, which the map simply does not contain.
                fieldStartClass = state.classes.get(currentClassName(state)!)?.superClass;
            } else {
                receiver = (yield* evalExpressionGen(targetNode.object, state, callDepth)) as RuntimeObject | null | undefined;
                if (targetNode.object?.type === ASTNodeType.ThisExpression) {
                    fieldStartClass = currentClassName(state);
                }
            }
            if (receiver == null) throw nullPointerException('Cannot assign field ' + targetNode.property);
            const object = receiver;
            if (object.__kind === 'class') {
                const staticOwner = findStaticFieldOwner(state, object.name, targetNode.property);
                if (staticOwner) {
                    yield* initializeClassGen(state, staticOwner, callDepth, targetNode.loc);
                }
            }
            return {
                get: () => readMemberValue(
                    state,
                    object,
                    targetNode.property,
                    fieldStartClass
                ),
                set: value => {
                    if (object.__kind === 'class') {
                        const owner = findStaticFieldOwner(state, object.name, targetNode.property);
                        if (owner) {
                            state.staticFields.get(owner)!.set(targetNode.property, value);
                            return;
                        }
                    }
                    const fieldOwner = findInstanceFieldOwner(
                        state,
                        fieldStartClass || object.__className,
                        targetNode.property
                    );
                    if (fieldOwner && object.__fieldScopes?.[fieldOwner]) {
                        object.__fieldScopes[fieldOwner][targetNode.property] = value;
                        // Objects with field scopes are user instances, which always have fields.
                        object.fields![targetNode.property] = value;
                        return;
                    }
                    if (object.fields &&
                        Object.prototype.hasOwnProperty.call(object.fields, targetNode.property)) {
                        object.fields[targetNode.property] = value;
                        return;
                    }
                    if (typeof state.runtime.setMember === 'function') {
                        const handled = state.runtime.setMember(object, targetNode.property, value, state.functions);
                        if (handled === true) {
                            return;
                        }
                    }
                    if (typeof object === 'object') {
                        object[targetNode.property] = value;
                        return;
                    }
                    throw new Error('Unsupported assignment target');
                },
            };
        }
        if (targetNode && targetNode.type === ASTNodeType.IndexExpression) {
            const receiver = yield* evalExpressionGen(targetNode.object, state, callDepth);
            const index = Number(yield* evalExpressionGen(targetNode.index, state, callDepth));
            return {
                get: () => readIndexValue(receiver, index, targetNode.loc),
                set: value => {
                    if (Array.isArray(receiver)) {
                        checkIndexBounds(receiver, index, targetNode.loc);
                        receiver[index] = value;
                        return;
                    }
                    throw new Error('Unsupported index assignment target');
                },
            };
        }
        throw new Error('Unsupported assignment target');
    }

    return { resolveAssignmentTargetGen };
}
