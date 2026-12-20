/**
 * Assignment targets: a variable, field, static field or array element as a
 * `{ get, set }` reference, shared by `=`, compound assignment and `++`/`--`.
 * The runner passes its evaluators to `createAssignment`, so this module does
 * not import the runner.
 */
import { ASTNodeType, type AssignmentTarget } from './hamster-ast.ts';
import { nullPointerException } from './hamster-exceptions.ts';
import { findInstanceFieldOwner, findStaticFieldOwner } from './hamster-classes.ts';
import { checkIndexBounds, readIndexValue } from './hamster-values.ts';
import {
    assignVariable,
    currentClassName,
    getVariable,
    hasLocalVariable,
    readMemberValue,
    thisInstance,
} from './hamster-scopes.ts';
import { declaredClassName, fieldsOf, isClassReference, isUserInstance } from './hamster-java-value.ts';
import type { Interpreter, RunnerGenerator, ThreadState } from './hamster-state.ts';

/** A variable, field or array element that `=`, compound assignment and `++`/`--` read and write. */
export interface AssignmentReference {
    get(): unknown;
    set(value: unknown): void;
}

export function createAssignment(interpreter: Pick<Interpreter, 'evalExpressionGen' | 'initializeClassGen'>) {
    const { evalExpressionGen, initializeClassGen } = interpreter;

    /** `name` stands in for the target when there is no target node. */
    function* resolveAssignmentTargetGen(
        state: ThreadState,
        targetNode: AssignmentTarget | null,
        name: string | null,
        callDepth: number
    ): RunnerGenerator<AssignmentReference> {
        if (targetNode && targetNode.type === ASTNodeType.Identifier) {
            const receiver = thisInstance(state);
            const isLocal = hasLocalVariable(state, targetNode.name);
            const fieldOwner = !isLocal && receiver
                ? findInstanceFieldOwner(state.program, currentClassName(state), targetNode.name)
                : null;
            const staticOwner = !isLocal && !fieldOwner
                ? findStaticFieldOwner(state.program, currentClassName(state), targetNode.name)
                : null;
            // A field owner is only found for a receiver; a static owner always has its static field map.
            return {
                get: () => fieldOwner
                    ? receiver!.__fieldScopes[fieldOwner][targetNode.name]
                    : staticOwner
                        ? state.program.staticFields.get(staticOwner)!.get(targetNode.name)
                        : getVariable(state, targetNode.name),
                set: value => {
                    if (fieldOwner) {
                        receiver!.__fieldScopes[fieldOwner][targetNode.name] = value;
                        receiver!.fields[targetNode.name] = value;
                    } else if (staticOwner) {
                        state.program.staticFields.get(staticOwner)!.set(targetNode.name, value);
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
            let receiver: unknown;
            let fieldStartClass: string | null | undefined = null;
            if (targetNode.object?.type === ASTNodeType.SuperExpression) {
                receiver = getVariable(state, 'this');
                // currentClassName is null outside a class, which the map simply does not contain.
                fieldStartClass = state.program.classes.get(currentClassName(state)!)?.superClass;
            } else {
                receiver = yield* evalExpressionGen(targetNode.object, state, callDepth);
                if (targetNode.object?.type === ASTNodeType.ThisExpression) {
                    fieldStartClass = currentClassName(state);
                }
            }
            if (receiver == null) throw nullPointerException('Cannot assign field ' + targetNode.property);
            const object = receiver;
            if (isClassReference(object)) {
                const staticOwner = findStaticFieldOwner(state.program, object.name, targetNode.property);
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
                    if (isClassReference(object)) {
                        const owner = findStaticFieldOwner(state.program, object.name, targetNode.property);
                        if (owner) {
                            state.program.staticFields.get(owner)!.set(targetNode.property, value);
                            return;
                        }
                    }
                    const fieldOwner = findInstanceFieldOwner(
                        state.program,
                        fieldStartClass || declaredClassName(object),
                        targetNode.property
                    );
                    if (fieldOwner && isUserInstance(object) && object.__fieldScopes[fieldOwner]) {
                        object.__fieldScopes[fieldOwner][targetNode.property] = value;
                        object.fields[targetNode.property] = value;
                        return;
                    }
                    const fields = fieldsOf(object);
                    if (fields && Object.prototype.hasOwnProperty.call(fields, targetNode.property)) {
                        fields[targetNode.property] = value;
                        return;
                    }
                    if (typeof state.program.runtime.setMember === 'function') {
                        const handled = state.program.runtime.setMember(object, targetNode.property, value, state.program.functions);
                        if (handled === true) {
                            return;
                        }
                    }
                    if (typeof object === 'object') {
                        // A member the value's own representation carries, as `readMemberValue` reads it.
                        (object as Record<string, unknown>)[targetNode.property] = value;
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
