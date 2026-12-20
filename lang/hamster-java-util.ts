/**
 * The `java.util` collections (`ArrayList`, `Vector`, `Stack`, `LinkedList`,
 * `HashSet`, `HashMap` and their iterators) and `java.util.Random`. Lookups
 * that Java decides with user `equals`/`hashCode` run in the runner instead
 * (`hamster-collections.ts`); the identity-based versions here serve callers
 * without one.
 */
import { libraryException } from './hamster-exceptions.ts';
import type { LibraryObject } from './hamster-java-value.ts';
import { createFieldTable } from './hamster-java-value.ts';

/** How a collection stores its elements: maps keep `entries`, the others `values`. */
export type CollectionType = 'list' | 'stack' | 'queue' | 'set' | 'map';

/** A `java.util` collection, or a user subclass of one. */
export interface JavaCollection {
    __kind: 'collection';
    className: string;
    /** The user subclass, for an instance of one. */
    __className?: string;
    collectionType: CollectionType;
    values: unknown[];
    entries: MapEntry[];
    fields: Record<string, unknown>;
}

export interface MapEntry {
    key: unknown;
    value: unknown;
}

/** What `iterator()` returns: a snapshot of the elements and the position in it. */
export interface CollectionIterator {
    __kind: 'collectionIterator';
    className: 'Iterator';
    values: unknown[];
    index: number;
}

export interface RandomObject extends LibraryObject {
    nextRandomBits(bitCount: number): number;
}

export const RANDOM_METHOD_NOT_HANDLED = Symbol('randomMethodNotHandled');
const JAVA_RANDOM_MULTIPLIER = 0x5DEECE66Dn;
const JAVA_RANDOM_ADDEND = 0xBn;
const JAVA_RANDOM_MASK = (1n << 48n) - 1n;

function createJavaRandom(seed: unknown): RandomObject {
    const numericSeed = Number(seed);
    if (!Number.isFinite(numericSeed) || !Number.isInteger(numericSeed)) {
        throw new Error('Random constructor seed must be an integer');
    }
    let state = (BigInt(numericSeed) ^ JAVA_RANDOM_MULTIPLIER) & JAVA_RANDOM_MASK;
    return {
        __kind: 'object',
        className: 'Random',
        fields: createFieldTable(),
        nextRandomBits(bitCount: number) {
            state = (state * JAVA_RANDOM_MULTIPLIER + JAVA_RANDOM_ADDEND) & JAVA_RANDOM_MASK;
            return Number(state >> BigInt(48 - bitCount));
        },
    };
}

export function callJavaRandomMethod(receiver: RandomObject, methodName: string, args: unknown[]) {
    if (methodName !== 'nextInt') return RANDOM_METHOD_NOT_HANDLED;
    if (args.length !== 1) throw new Error('Random.nextInt expects exactly one bound');

    const bound = Number(args[0]);
    if (!Number.isInteger(bound) || bound <= 0 || bound > 0x7fffffff) {
        throw libraryException('IllegalArgumentException', 'bound must be positive');
    }

    if ((bound & -bound) === bound) {
        return Number((BigInt(bound) * BigInt(receiver.nextRandomBits(31))) >> 31n);
    }

    let bits: number;
    let value: number;
    do {
        bits = receiver.nextRandomBits(31);
        value = bits % bound;
    } while (((bits - value + (bound - 1)) | 0) < 0);
    return value;
}

function collectionClassType(className: string): CollectionType | null {
    switch (className.slice(className.lastIndexOf('.') + 1)) {
        case 'ArrayList':
        case 'Vector': return 'list';
        case 'Stack': return 'stack';
        case 'LinkedList': return 'queue';
        case 'HashSet': return 'set';
        case 'HashMap': return 'map';
        default: return null;
    }
}

function requireCollectionArguments(className: string, methodName: string, args: unknown[], expectedCount: number) {
    if (args.length !== expectedCount) {
        throw new Error(`${className}.${methodName} expects ${expectedCount} argument${expectedCount === 1 ? '' : 's'}`);
    }
}

function collectionError(receiver: JavaCollection | CollectionIterator, methodName: string) {
    return new Error(`${receiver.className}.${methodName}: unsupported collection method`);
}

function collectionKeyIndex(entries: { key: unknown; value: unknown }[], key: unknown) {
    return entries.findIndex(entry => Object.is(entry.key, key));
}

/** Vector and its Stack subclass use `ArrayIndexOutOfBoundsException` for bad indices. */
function indexOutOfBoundsTypeFor(className: string) {
    return ['Vector', 'Stack'].includes(className.slice(className.lastIndexOf('.') + 1))
        ? 'ArrayIndexOutOfBoundsException'
        : 'IndexOutOfBoundsException';
}

function requireCollectionIndex(receiver: JavaCollection, index: unknown, isEndAllowed: boolean) {
    const limit = isEndAllowed ? receiver.values.length : receiver.values.length - 1;
    if (Number.isInteger(index) && (index as number) >= 0 && (index as number) <= limit) return;
    throw libraryException(
        indexOutOfBoundsTypeFor(receiver.className),
        `Index ${index} out of bounds for length ${receiver.values.length}`
    );
}

/**
 * Index-free `remove`/`indexOf`/`contains` on lists. The runner answers these
 * itself with Java `equals` semantics; this identity-based version only serves
 * callers that use the runtime directly.
 */
function callListValueMethod(values: unknown[], methodName: string, value: unknown) {
    const index = values.findIndex(candidate => Object.is(candidate, value));
    if (methodName === 'indexOf') return index;
    if (methodName === 'contains') return index >= 0;
    if (index < 0) return false;
    values.splice(index, 1);
    return true;
}

function isListValueMethod(methodName: string, args: unknown[]) {
    if (args.length !== 1) return false;
    if (methodName === 'indexOf' || methodName === 'contains') return true;
    return methodName === 'remove' && typeof args[0] !== 'number';
}

function callStackMethod(receiver: JavaCollection, methodName: string, args: unknown[]) {
    const values = receiver.values;
    const hasArgument = methodName === 'push' || methodName === 'search';
    requireCollectionArguments(receiver.className, methodName, args, hasArgument ? 1 : 0);
    if (methodName === 'push') {
        values.push(args[0]);
        return args[0];
    }
    if (methodName === 'empty') return values.length === 0;
    if (methodName === 'search') {
        for (let index = values.length - 1; index >= 0; index--) {
            if (Object.is(values[index], args[0])) return values.length - index;
        }
        return -1;
    }
    if (values.length === 0) {
        throw libraryException('EmptyStackException', 'Stack is empty');
    }
    return methodName === 'pop' ? values.pop() : values[values.length - 1];
}

export function callIteratorMethod(iterator: CollectionIterator, methodName: string, args: unknown[]) {
    requireCollectionArguments(iterator.className, methodName, args, 0);
    if (methodName === 'hasNext') return iterator.index < iterator.values.length;
    if (methodName === 'next') {
        if (iterator.index >= iterator.values.length) {
            throw libraryException('NoSuchElementException', 'Iterator has no more elements');
        }
        return iterator.values[iterator.index++];
    }
    throw collectionError(iterator, methodName);
}

export function callCollectionMethod(receiver: JavaCollection, methodName: string, args: unknown[]) {
    const { values, entries, className } = receiver;

    if (receiver.collectionType === 'stack' &&
        ['push', 'pop', 'peek', 'empty', 'search'].includes(methodName)) {
        return callStackMethod(receiver, methodName, args);
    }

    if (methodName === 'size' || methodName === 'isEmpty' || methodName === 'clear' ||
        methodName === 'iterator') {
        requireCollectionArguments(className, methodName, args, 0);
        if (methodName === 'size') return receiver.collectionType === 'map' ? entries.length : values.length;
        if (methodName === 'isEmpty') return receiver.collectionType === 'map' ? entries.length === 0 : values.length === 0;
        if (methodName === 'clear') {
            if (receiver.collectionType === 'map') entries.length = 0;
            else values.length = 0;
            return undefined;
        }
        if (receiver.collectionType === 'map') throw collectionError(receiver, methodName);
        const iterator: CollectionIterator = { __kind: 'collectionIterator', className: 'Iterator', values: [...values], index: 0 };
        return iterator;
    }

    switch (receiver.collectionType) {
        case 'list':
        case 'stack':
        case 'queue':
            if ((methodName === 'add' || (receiver.collectionType === 'queue' && methodName === 'offer')) &&
                args.length === 1) {
                values.push(args[0]);
                return true;
            }
            if (receiver.collectionType !== 'queue' && methodName === 'add' && args.length === 2) {
                const [index, value] = args;
                requireCollectionIndex(receiver, index, true);
                values.splice(index as number, 0, value);
                return undefined;
            }
            if (receiver.collectionType === 'queue' && args.length === 0) {
                if (methodName === 'poll') return values.shift() ?? null;
                if (methodName === 'peek') return values[0] ?? null;
            }
            if (isListValueMethod(methodName, args)) {
                return callListValueMethod(values, methodName, args[0]);
            }
            if (methodName === 'get' && args.length === 1) {
                requireCollectionIndex(receiver, args[0], false);
                return values[args[0] as number];
            }
            if (methodName === 'remove' && args.length === 1) {
                requireCollectionIndex(receiver, args[0], false);
                return values.splice(args[0] as number, 1)[0];
            }
            break;
        case 'set':
            if (methodName === 'add' && args.length === 1) {
                if (values.some(value => Object.is(value, args[0]))) return false;
                values.push(args[0]);
                return true;
            }
            if ((methodName === 'contains' || methodName === 'remove') && args.length === 1) {
                const index = values.findIndex(value => Object.is(value, args[0]));
                if (methodName === 'contains') return index >= 0;
                return index < 0 ? false : (values.splice(index, 1), true);
            }
            break;
        case 'map':
            if (methodName === 'put' && args.length === 2) {
                const [key, value] = args;
                const index = collectionKeyIndex(entries, key);
                if (index >= 0) {
                    const previous = entries[index].value;
                    entries[index].value = value;
                    return previous;
                }
                entries.push({ key, value });
                return null;
            }
            if (methodName === 'get' && args.length === 1) {
                const index = collectionKeyIndex(entries, args[0]);
                return index >= 0 ? entries[index].value : null;
            }
            if (methodName === 'containsKey' && args.length === 1) {
                return collectionKeyIndex(entries, args[0]) >= 0;
            }
            if (methodName === 'remove' && args.length === 1) {
                const index = collectionKeyIndex(entries, args[0]);
                return index < 0 ? null : entries.splice(index, 1)[0].value;
            }
            break;
    }
    throw collectionError(receiver, methodName);
}

/** `new` for a collection class, or null for any other class. */
export function createCollection(className: string): JavaCollection | null {
    const collectionType = collectionClassType(className);
    if (!collectionType) return null;
    return {
        __kind: 'collection',
        className,
        collectionType,
        values: [],
        entries: [],
        fields: createFieldTable(),
    };
}

/** `new Random()` or `new Random(seed)`. */
export function createRandom(args: unknown[]): RandomObject {
    if (args.length > 1) throw new Error('Random constructor expects zero or one seed argument');
    const seed = args.length === 0
        ? Math.floor(Math.random() * 2 ** 48)
        : args[0];
    return createJavaRandom(seed);
}

export function isJavaRandom(object: LibraryObject): object is RandomObject {
    return object.className === 'Random';
}

export function isRandomClassName(className: string) {
    return className === 'Random' || className === 'java.util.Random';
}
