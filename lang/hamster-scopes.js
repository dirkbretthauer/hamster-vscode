/**
 * Name lookup for the runner: variables in the thread's scope stack, fields
 * and static fields behind a bare name or a member access, and the dotted
 * name a call or `new` expression refers to. No user code runs here.
 */
import { ASTNodeType } from './hamster-parser.js';
import { nullPointerException } from './hamster-exceptions.js';
import { findInstanceFieldOwner, findStaticFieldOwner } from './hamster-classes.js';

export function declareVariable(state, name, value) {
    const scope = state.scopes[state.scopes.length - 1];
    if (scope.has(name)) {
        throw new Error('Variable already declared: ' + name);
    }
    scope.set(name, value);
}

export function assignVariable(state, name, value) {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            scope.set(name, value);
            return;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

export function getVariable(state, name) {
    for (const i of visibleScopeIndices(state)) {
        const scope = state.scopes[i];
        if (scope.has(name)) {
            return scope.get(name);
        }
    }
    throw new Error('Unknown variable: ' + name);
}

export function tryGetVariable(state, name) {
    for (const i of visibleScopeIndices(state)) {
        if (state.scopes[i].has(name)) {
            return state.scopes[i].get(name);
        }
    }
    return undefined;
}

export function hasLocalVariable(state, name) {
    return localScopeIndices(state).some(index => state.scopes[index].has(name));
}

function localScopeIndices(state) {
    return visibleScopeIndices(state).filter(index => index !== 0);
}

function visibleScopeIndices(state) {
    const frame = state.frames[state.frames.length - 1];
    const firstLocalScope = frame?.scopeIndex ?? 1;
    const indices = [];
    for (let i = state.scopes.length - 1; i >= firstLocalScope; i--) {
        indices.push(i);
    }
    if (state.scopes.length > 0 && !indices.includes(0)) {
        indices.push(0);
    }
    return indices;
}

export function resolveIdentifierValue(state, name) {
    for (const index of localScopeIndices(state)) {
        if (state.scopes[index].has(name)) {
            return state.scopes[index].get(name);
        }
    }
    const receiver = tryGetVariable(state, 'this');
    const fieldOwner = receiver
        ? findInstanceFieldOwner(state, currentClassName(state), name)
        : null;
    if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
        return receiver.__fieldScopes[fieldOwner][name];
    }
    const staticOwner = findStaticFieldOwner(state, currentClassName(state), name);
    if (staticOwner) {
        return state.staticFields.get(staticOwner).get(name);
    }
    if (state.scopes[0]?.has(name)) {
        return state.scopes[0].get(name);
    }
    if (state.classes.has(name)) {
        return { __kind: 'class', name };
    }
    if (typeof state.runtime.resolveIdentifier === 'function') {
        const resolved = state.runtime.resolveIdentifier(name, state.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    throw new Error('Unknown variable: ' + name);
}

export function currentClassName(state) {
    return state.frames[state.frames.length - 1]?.className || null;
}

export function readMemberValue(state, receiver, property, startClass = null) {
    if (receiver == null) throw nullPointerException('Cannot read field ' + property);
    if (Array.isArray(receiver) && property === 'length') {
        return receiver.length;
    }
    if (receiver.__kind === 'class') {
        const owner = findStaticFieldOwner(state, receiver.name, property);
        if (owner) {
            return state.staticFields.get(owner).get(property);
        }
    }
    const fieldOwner = findInstanceFieldOwner(
        state,
        startClass || receiver.__className,
        property
    );
    if (fieldOwner && receiver.__fieldScopes?.[fieldOwner]) {
        return receiver.__fieldScopes[fieldOwner][property];
    }
    if (receiver.fields && Object.prototype.hasOwnProperty.call(receiver.fields, property)) {
        return receiver.fields[property];
    }
    if (typeof state.runtime.getMember === 'function') {
        const resolved = state.runtime.getMember(receiver, property, state.functions);
        if (resolved !== undefined) {
            return resolved;
        }
    }
    if (typeof receiver === 'object' && Object.prototype.hasOwnProperty.call(receiver, property)) {
        return receiver[property];
    }
    throw new Error('Unknown member: ' + property);
}

export function resolveCalleeName(calleeNode) {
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
