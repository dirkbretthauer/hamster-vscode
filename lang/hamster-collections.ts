/**
 * Collection operations the runner handles itself instead of the runtime
 * adapter: lookups that Java decides with user-defined `equals`/`hashCode`
 * (`contains`, `indexOf`, `remove(Object)`, `Set.add`, `Map.get/put/remove`,
 * `Stack.search`), and the elements a for-each loop visits.
 *
 * User methods run through the `invokeInstanceMethodGen` the runner passes in
 * the lookup context, so this module does not import the runner.
 */
import { findMethod, runtimeTypeName } from './hamster-classes.ts';
import { javaException } from './hamster-exceptions.ts';
import type { SourceLocation } from './hamster-parser.ts';
import type { RuntimeObject } from './hamster-scopes.ts';
import type { InvokeInstanceMethodGen, RunnerGenerator, ThreadState } from './hamster-state.ts';

export const COLLECTION_METHOD_NOT_HANDLED = Symbol('collectionMethodNotHandled');

/** A `java.util` collection as the runtime adapter creates it; maps keep `entries`, the others `values`. */
export interface JavaCollection extends RuntimeObject {
    __kind: 'collection';
    className: string;
    collectionType: string;
    values: unknown[];
    entries: MapEntry[];
}

interface MapEntry {
    key: unknown;
    value: unknown;
}

/** What a lookup needs to run user `equals`/`hashCode` methods. */
interface LookupContext {
    state: ThreadState;
    callDepth: number;
    loc: SourceLocation | null | undefined;
    invokeInstanceMethodGen: InvokeInstanceMethodGen;
}

type CollectionMatch<Item> = { found: true; item: Item } | { found: false; item: undefined };

/**
 * Collection operations that compare elements or keys run here rather than in
 * the runtime adapter, because Java compares them with user-defined
 * `equals`/`hashCode`, which only the runner can invoke. `context` carries the
 * runner state, the caller's call depth and location, and the runner's
 * `invokeInstanceMethodGen`, which runs those user methods.
 */
export function* tryCollectionMethodGen(
    receiver: unknown,
    methodName: string,
    args: unknown[],
    context: LookupContext
): RunnerGenerator<unknown> {
    const collection = receiver as JavaCollection | null | undefined;
    if (collection?.__kind !== 'collection') return COLLECTION_METHOD_NOT_HANDLED;
    switch (collection.collectionType) {
        case 'stack':
            if (methodName === 'search' && args.length === 1) {
                return yield* searchStackGen(collection.values, args[0], context);
            }
            return yield* tryListMethodGen(collection.values, methodName, args, context);
        case 'set': return yield* trySetMethodGen(collection.values, methodName, args, context);
        case 'map': return yield* tryMapMethodGen(collection.entries, methodName, args, context);
        case 'list':
        case 'queue': return yield* tryListMethodGen(collection.values, methodName, args, context);
        default: return COLLECTION_METHOD_NOT_HANDLED;
    }
}

function* searchStackGen(values: unknown[], wanted: unknown, context: LookupContext): RunnerGenerator<number> {
    for (let index = values.length - 1; index >= 0; index--) {
        if (yield* javaValuesEqualGen(wanted, values[index], false, context)) {
            return values.length - index;
        }
    }
    return -1;
}

function* trySetMethodGen(
    values: unknown[],
    methodName: string,
    args: unknown[],
    context: LookupContext
): RunnerGenerator<unknown> {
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

function* tryMapMethodGen(
    entries: MapEntry[],
    methodName: string,
    args: unknown[],
    context: LookupContext
): RunnerGenerator<unknown> {
    const isKeyLookup = args.length === 1 && ['get', 'containsKey', 'remove'].includes(methodName);
    const isPut = args.length === 2 && methodName === 'put';
    if (!isKeyLookup && !isPut) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(entries, entry => entry.key, args[0], true, context);
    if (methodName === 'containsKey') return match.found;
    if (methodName === 'get') return match.found ? match.item.value : null;
    // removeCollectionItem only succeeds for a found match.
    if (methodName === 'remove') return removeCollectionItem(entries, match) ? match.item!.value : null;
    if (!match.found) {
        entries.push({ key: args[0], value: args[1] });
        return null;
    }
    const previous = match.item.value;
    match.item.value = args[1];
    return previous;
}

/** `remove(int)` keeps going to the runtime by index; a non-int argument means `remove(Object)`, as Java's overloads resolve it. */
function* tryListMethodGen(
    values: unknown[],
    methodName: string,
    args: unknown[],
    context: LookupContext
): RunnerGenerator<unknown> {
    const isValueMethod = args.length === 1 && (methodName === 'indexOf' || methodName === 'contains' ||
        (methodName === 'remove' && typeof args[0] !== 'number'));
    if (!isValueMethod) return COLLECTION_METHOD_NOT_HANDLED;

    const match = yield* findCollectionMatchGen(values, value => value, args[0], false, context);
    if (methodName === 'contains') return match.found;
    if (methodName === 'remove') return removeCollectionItem(values, match);
    return match.found ? values.indexOf(match.item) : -1;
}

function* findCollectionMatchGen<Item>(
    items: Item[],
    keyOf: (item: Item) => unknown,
    wanted: unknown,
    isHashBased: boolean,
    context: LookupContext
): RunnerGenerator<CollectionMatch<Item>> {
    for (const item of items) {
        if (yield* javaValuesEqualGen(wanted, keyOf(item), isHashBased, context)) {
            return { found: true, item };
        }
    }
    return { found: false, item: undefined };
}

/** Re-locates the match by identity: a user `equals` may yield to other threads that change the collection. */
function removeCollectionItem<Item>(items: Item[], match: CollectionMatch<Item>): boolean {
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
function* javaValuesEqualGen(
    wanted: unknown,
    existing: unknown,
    isHashBased: boolean,
    { state, callDepth, loc, invokeInstanceMethodGen }: LookupContext
): RunnerGenerator<boolean> {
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

export function forEachElements(value: unknown): unknown[] {
    if (value == null) {
        throw javaException('NullPointerException', 'Cannot iterate over null');
    }
    if (Array.isArray(value)) return value;
    const object = value as RuntimeObject;
    if (object.__kind === 'collection' && object.collectionType !== 'map') {
        return (object as JavaCollection).values;
    }
    const typeName = runtimeTypeName(value) ?? object.className ?? typeof value;
    throw new Error(`for-each over ${typeName} is not supported (arrays and collections only)`);
}
