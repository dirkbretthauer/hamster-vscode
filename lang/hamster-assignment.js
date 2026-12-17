/**
 * Assignment targets: a variable, field, static field or array element as a
 * `{ get, set }` reference, shared by `=`, compound assignment and `++`/`--`.
 * The runner passes its evaluators to `createAssignment`, so this module does
 * not import the runner.
 */
import { ASTNodeType } from './hamster-parser.js';
import { nullPointerException } from './hamster-exceptions.ts';
import { findInstanceFieldOwner, findStaticFieldOwner } from './hamster-classes.js';
import { checkIndexBounds, readIndexValue } from './hamster-values.ts';
import {
    assignVariable,
    currentClassName,
    getVariable,
    hasLocalVariable,
    readMemberValue,
    tryGetVariable,
} from './hamster-scopes.ts';
/**
 * @param {object} interpreter the runner's `{ evalExpressionGen, initializeClassGen }`
 */
export function createAssignment(interpreter) {
    const { evalExpressionGen, initializeClassGen } = interpreter;

    // ---------------------------------------------------------------------------
    // Assignment target generator
    // ---------------------------------------------------------------------------
    function* assignTargetGen(state, targetNode, name, value, callDepth) {
        const reference = yield* resolveAssignmentTargetGen(state, targetNode, name, callDepth);
        reference.set(value);
    }

    function* resolveAssignmentTargetGen(state, targetNode, name, callDepth) {
        if (targetNode && targetNode.type === ASTNodeType.Identifier) {
            const receiver = /** @type {import('./hamster-scopes.ts').RuntimeObject | undefined} */ (
                tryGetVariable(state, 'this'));
            const isLocal = hasLocalVariable(state, targetNode.name);
            const fieldOwner = !isLocal && receiver
                ? findInstanceFieldOwner(state, currentClassName(state), targetNode.name)
                : null;
            const staticOwner = !isLocal && !fieldOwner
                ? findStaticFieldOwner(state, currentClassName(state), targetNode.name)
                : null;
            return {
                get: () => fieldOwner
                    ? receiver.__fieldScopes[fieldOwner][targetNode.name]
                    : staticOwner
                        ? state.staticFields.get(staticOwner).get(targetNode.name)
                        : getVariable(state, targetNode.name),
                set: value => {
                    if (fieldOwner) {
                        receiver.__fieldScopes[fieldOwner][targetNode.name] = value;
                        receiver.fields[targetNode.name] = value;
                    } else if (staticOwner) {
                        state.staticFields.get(staticOwner).set(targetNode.name, value);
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
            let receiver;
            let fieldStartClass = null;
            if (targetNode.object?.type === ASTNodeType.SuperExpression) {
                receiver = getVariable(state, 'this');
                fieldStartClass = state.classes.get(currentClassName(state))?.superClass;
            } else {
                receiver = yield* evalExpressionGen(targetNode.object, state, callDepth);
                if (targetNode.object?.type === ASTNodeType.ThisExpression) {
                    fieldStartClass = currentClassName(state);
                }
            }
            if (receiver == null) throw nullPointerException('Cannot assign field ' + targetNode.property);
            if (receiver.__kind === 'class') {
                const staticOwner = findStaticFieldOwner(state, receiver.name, targetNode.property);
                if (staticOwner) {
                    yield* initializeClassGen(state, staticOwner, callDepth, targetNode.loc);
                }
            }
            return {
                get: () => readMemberValue(
                    state,
                    receiver,
                    targetNode.property,
                    fieldStartClass
                ),
                set: value => {
                    if (receiver.__kind === 'class') {
                        const owner = findStaticFieldOwner(state, receiver.name, targetNode.property);
                        if (owner) {
                            state.staticFields.get(owner).set(targetNode.property, value);
                            return;
                        }
                    }
                    const fieldOwner = findInstanceFieldOwner(
                        state,
                        fieldStartClass || receiver.__className,
                        targetNode.property
                    );
                    if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
                        receiver.__fieldScopes[fieldOwner][targetNode.property] = value;
                        receiver.fields[targetNode.property] = value;
                        return;
                    }
                    if (receiver.fields &&
                        Object.prototype.hasOwnProperty.call(receiver.fields, targetNode.property)) {
                        receiver.fields[targetNode.property] = value;
                        return;
                    }
                    if (typeof state.runtime.setMember === 'function') {
                        const handled = state.runtime.setMember(receiver, targetNode.property, value, state.functions);
                        if (handled === true) {
                            return;
                        }
                    }
                    if (typeof receiver === 'object') {
                        receiver[targetNode.property] = value;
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
