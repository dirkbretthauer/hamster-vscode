/**
 * Name lookup for the runner: variables in the thread's scope stack, fields
 * and static fields behind a bare name or a member access, and the dotted
 * name a call or `new` expression refers to. No user code runs here.
 */
import { ASTNodeType, type Expression } from './hamster-ast.ts';
import { nullPointerException } from './hamster-exceptions.ts';
import { findInstanceFieldOwner, findStaticFieldOwner } from './hamster-classes.ts';
import {
    declaredClassName, fieldsOf, isClassReference, isUserInstance, type ClassReference, type UserInstance,
} from './hamster-java-value.ts';
import type { ThreadState } from './hamster-state.ts';

/** The callee of a call or `new`: a name, or an identifier or member access node. */
type CalleeNode = string | Expression | null | undefined;

export function declareVariable(state: ThreadState, name: string, value: unknown): void {
    const scope = state.scopes[state.scopes.length - 1];
    if (scope.has(name)) {
        throw new Error('Variable already declared: ' + name);
    }
    scope.set(name, value);
}

export function assignVariable(state: ThreadState, name: string, value: unknown): void {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            scope.set(name, value);
            return;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

export function getVariable(state: ThreadState, name: string): unknown {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            return scope.get(name);
        }
    }
    throw new Error('Unknown variable: ' + name);
}

export function tryGetVariable(state: ThreadState, name: string): unknown {
    for (const i of visibleScopeIndices(state)) {
        if (state.scopes[i].has(name)) {
            return state.scopes[i].get(name);
        }
    }
    return undefined;
}

export function hasLocalVariable(state: ThreadState, name: string): boolean {
    return localScopeIndices(state).some(index => state.scopes[index].has(name));
}

function localScopeIndices(state: ThreadState): number[] {
    return visibleScopeIndices(state).filter(index => index !== 0);
}

function visibleScopeIndices(state: ThreadState): number[] {
    const frame = state.frames[state.frames.length - 1];
    const firstLocalScope = frame?.scopeIndex ?? 1;
    const indices: number[] = [];
    for (let i = state.scopes.length - 1; i >= firstLocalScope; i--) {
        indices.push(i);
    }
    if (state.scopes.length > 0 && !indices.includes(0)) {
        indices.push(0);
    }
    return indices;
}

export function resolveIdentifierValue(state: ThreadState, name: string): unknown {
    for (const index of localScopeIndices(state)) {
        if (state.scopes[index].has(name)) {
            return state.scopes[index].get(name);
        }
    }
    const receiver = thisInstance(state);
    const fieldOwner = receiver
        ? findInstanceFieldOwner(state.program, currentClassName(state), name)
        : null;
    if (fieldOwner && receiver?.__fieldScopes[fieldOwner]) {
        return receiver.__fieldScopes[fieldOwner][name];
    }
    const staticOwner = findStaticFieldOwner(state.program, currentClassName(state), name);
    if (staticOwner) {
        return state.program.staticFields.get(staticOwner)!.get(name);
    }
    if (state.scopes[0]?.has(name)) {
        return state.scopes[0].get(name);
    }
    if (state.program.classes.has(name)) {
        const classReference: ClassReference = { __kind: 'class', name };
        return classReference;
    }
    if (typeof state.program.runtime.resolveIdentifier === 'function') {
        const resolved = state.program.runtime.resolveIdentifier(name, state.program.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

/** `this` when it has instance fields; undefined in a static method, outside a class, or in an enum constant. */
export function thisInstance(state: ThreadState): UserInstance | undefined {
    const receiver = tryGetVariable(state, 'this');
    return isUserInstance(receiver) ? receiver : undefined;
}

export function currentClassName(state: ThreadState): string | null {
    return state.frames[state.frames.length - 1]?.className || null;
}

export function readMemberValue(
    state: ThreadState,
    value: unknown,
    property: string,
    startClass: string | null = null,
): unknown {
    if (value == null) throw nullPointerException('Cannot read field ' + property);
    if (Array.isArray(value) && property === 'length') {
        return value.length;
    }
    if (isClassReference(value)) {
        const owner = findStaticFieldOwner(state.program, value.name, property);
        if (owner) {
            return state.program.staticFields.get(owner)!.get(property);
        }
    }
    const fieldOwner = findInstanceFieldOwner(
        state.program,
        startClass || declaredClassName(value),
        property
    );
    if (fieldOwner && isUserInstance(value) && value.__fieldScopes[fieldOwner]) {
        return value.__fieldScopes[fieldOwner][property];
    }
    const fields = fieldsOf(value);
    if (fields && Object.prototype.hasOwnProperty.call(fields, property)) {
        return fields[property];
    }
    if (typeof state.program.runtime.getMember === 'function') {
        const resolved = state.program.runtime.getMember(value, property, state.program.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    // A member the value's own representation carries, such as a library object's state.
    if (typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, property)) {
        return (value as Record<string, unknown>)[property];
    }
    throw new Error('Unknown member: ' + property);
}

export function resolveCalleeName(calleeNode: CalleeNode): string | null {
    if (!calleeNode) {
        return null;
    }
    if (typeof calleeNode === 'string') {
        return calleeNode;
    }
    if (calleeNode.type === ASTNodeType.Identifier) {
        return calleeNode.name;
    }
    if (calleeNode.type === ASTNodeType.MemberExpression) {
        const objectName = resolveCalleeName(calleeNode.object);
        if (!objectName) return null;
        return objectName + '.' + calleeNode.property;
    }
    return null;
}
