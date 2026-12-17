/**
 * Collection operations the runner handles itself instead of the runtime
 * adapter: lookups that Java decides with user-defined `equals`/`hashCode`
 * (`contains`, `indexOf`, `remove(Object)`, `Set.add`, `Map.get/put/remove`,
 * `Stack.search`), and the elements a for-each loop visits.
 *
 * User methods run through the `invokeInstanceMethodGen` the runner passes in
 * the lookup context, so this module does not import the runner.
 */
import { findMethod, runtimeTypeName } from './hamster-classes.js';
import { javaException } from './hamster-exceptions.js';

export const COLLECTION_METHOD_NOT_HANDLED = Symbol('collectionMethodNotHandled');

/**
 * Collection operations that compare elements or keys run here rather than in
 * the runtime adapter, because Java compares them with user-defined
 * `equals`/`hashCode`, which only the runner can invoke. `context` carries the
 * runner state, the caller's call depth and location, and the runner's
 * `invokeInstanceMethodGen`, which runs those user methods.
 */
export function* tryCollectionMethodGen(receiver, methodName, args, context) {
    if (receiver?.__kind !== 'collection') return COLLECTION_METHOD_NOT_HANDLED;
    switch (receiver.collectionType) {
        case 'stack':
            if (methodName === 'search' && args.length === 1) {
                return yield* searchStackGen(receiver.values, args[0], context);
            }
            return yield* tryListMethodGen(receiver.values, methodName, args, context);
        case 'set': return yield* trySetMethodGen(receiver.values, methodName, args, context);
        case 'map': return yield* tryMapMethodGen(receiver.entries, methodName, args, context);
        case 'list':
        case 'queue': return yield* tryListMethodGen(receiver.values, methodName, args, context);
        default: return COLLECTION_METHOD_NOT_HANDLED;
    }
}

function* searchStackGen(values, wanted, context) {
    for (let index = values.length - 1; index >= 0; index--) {
        if (yield* javaValuesEqualGen(wanted, values[index], false, context)) {
            return values.length - index;
        }
    }
    return -1;
}

function* trySetMethodGen(values, methodName, args, context) {
    if (args.length !== 1 || !['add', 'contains', 'remove'].includes(methodName)) {
        return COLLECTION_METHOD_NOT_HANDLED;
    }
    const match = yield* findCollectionMatchGen(values, value => value, args[0], true, context);
    if (methodName === 'contains') return match.found;
    if (methodName === 'remove') return removeCollectionItem(values, match);
    if (match.found) return false;
    values.push(args[0]);
    return true;
}

function* tryMapMethodGen(entries, methodName, args, context) {
    const isKeyLookup = args.length === 1 && ['get', 'containsKey', 'remove'].includes(methodName);
    const isPut = args.length === 2 && methodName === 'put';
    if (!isKeyLookup && !isPut) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(entries, entry => entry.key, args[0], true, context);
    if (methodName === 'containsKey') return match.found;
    if (methodName === 'get') return match.found ? match.item.value : null;
    if (methodName === 'remove') return removeCollectionItem(entries, match) ? match.item.value : null;
    if (!match.found) {
        entries.push({ key: args[0], value: args[1] });
        return null;
    }
    const previous = match.item.value;
    match.item.value = args[1];
    return previous;
}

/** `remove(int)` keeps going to the runtime by index; a non-int argument means `remove(Object)`, as Java's overloads resolve it. */
function* tryListMethodGen(values, methodName, args, context) {
    const isValueMethod = args.length === 1 && (methodName === 'indexOf' || methodName === 'contains' ||
        (methodName === 'remove' && typeof args[0] !== 'number'));
    if (!isValueMethod) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(values, value => value, args[0], false, context);
    if (methodName === 'contains') return match.found;
    if (methodName === 'remove') return removeCollectionItem(values, match);
    return match.found ? values.indexOf(match.item) : -1;
}

function* findCollectionMatchGen(items, keyOf, wanted, isHashBased, context) {
    for (const item of items) {
        if (yield* javaValuesEqualGen(wanted, keyOf(item), isHashBased, context)) {
            return { found: true, item };
        }
    }
    return { found: false, item: undefined };
}

/** Re-locates the match by identity: a user `equals` may yield to other threads that change the collection. */
function removeCollectionItem(items, match) {
    const index = match.found ? items.indexOf(match.item) : -1;
    if (index < 0) return false;
    items.splice(index, 1);
    return true;
}

/**
 * Java's `wanted.equals(existing)` for collection lookups. Hash-based
 * collections only consult `equals` when both sides define `hashCode` and the
 * hashes agree; without a user `hashCode`, Java uses identity hashes, so
 * distinct instances never match.
 */
function* javaValuesEqualGen(wanted, existing, isHashBased, { state, callDepth, loc, invokeInstanceMethodGen }) {
    if (Object.is(wanted, existing)) return true;
    if (wanted == null || existing == null || typeof wanted !== 'object') return false;

    const wantedType = runtimeTypeName(wanted);
    if (!wantedType || !findMethod(state, wantedType, 'equals', 1, false)) return false;
    if (isHashBased) {
        const existingType = runtimeTypeName(existing);
        if (!existingType || !findMethod(state, wantedType, 'hashCode', 0, false) ||
            !findMethod(state, existingType, 'hashCode', 0, false)) {
            return false;
        }
        const wantedHash = yield* invokeInstanceMethodGen(
            wanted, 'hashCode', [], state, callDepth, wantedType, loc
        );
        const existingHash = yield* invokeInstanceMethodGen(
            existing, 'hashCode', [], state, callDepth, existingType, loc
        );
        if (wantedHash !== existingHash) return false;
    }
    return Boolean(yield* invokeInstanceMethodGen(
        wanted, 'equals', [existing], state, callDepth, wantedType, loc
    ));
}

// ── For-each ────────────────────────────────────────────────────────────────

export function forEachElements(value) {
    if (value == null) {
        throw javaException('NullPointerException', 'Cannot iterate over null');
    }
    if (Array.isArray(value)) return value;
    if (value.__kind === 'collection' && value.collectionType !== 'map') {
        return value.values;
    }
    const typeName = runtimeTypeName(value) ?? value.className ?? typeof value;
    throw new Error(`for-each over ${typeName} is not supported (arrays and collections only)`);
}
