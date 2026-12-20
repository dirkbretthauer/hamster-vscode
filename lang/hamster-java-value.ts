/**
 * The values a `.ham` program computes, as the runner stores them, and one
 * type guard per kind. Primitives are JS numbers, booleans and strings, a
 * `char` is a `JavaChar`, and an array is a JS array. Every other reference is
 * an object whose `__kind` names its kind.
 *
 * Values travel through the runner as `unknown`: in scopes, arguments and
 * evaluation results. Code that reads one narrows it with these guards.
 *
 * An instance of a user class keeps the kind of the class it extends: a plain
 * user object is an `object`, while a user subclass of `Hamster` or `ArrayList`
 * stays a `hamster` or `collection`. `isUserInstance` checks for the members
 * every user instance adds.
 *
 * This module only imports types, so every other module can import it.
 */
import type { JavaChar } from './hamster-char.ts';
import type { EnumConstant } from './hamster-classes.ts';
import type { BuiltinException } from './hamster-exceptions.ts';
import type { CollectionIterator, JavaCollection } from './hamster-java-util.ts';
import type { ConditionObject } from './hamster-locks.ts';
import type { ClassLiteralValue } from './hamster-state.ts';

export { isJavaChar } from './hamster-char.ts';

/**
 * A user object or a library object. Library objects name their class in
 * `className`; user instances name theirs in `__className`.
 */
export interface JavaObject {
    __kind: 'object';
    className?: string;
    __className?: string;
    fields: Record<string, unknown>;
}

/** An object of a library class. A user subclass of the class also sets `__className`. */
export interface LibraryObject extends JavaObject {
    className: string;
}

/** A `Hamster`; `id` is null until `init` places it on the territory. */
export interface HamsterObject {
    __kind: 'hamster';
    id: number | null;
    className: string;
}

/** A class named in an expression, such as `Math` in `Math.max(a, b)`. */
export interface ClassReference {
    __kind: 'class';
    name: string;
}

/** A package prefix of a qualified class name, such as `java.util` in `java.util.Calendar`. */
export interface PackageReference {
    __kind: 'package';
    name: string;
}

/** `Thread.currentThread()` on a thread that has no hamster or `Thread` object. */
export interface ThreadHandle {
    __kind: 'threadHandle';
    __threadId: number;
}

export type JavaReference =
    | JavaObject
    | JavaCollection
    | CollectionIterator
    | HamsterObject
    | ClassReference
    | PackageReference
    | ClassLiteralValue
    | EnumConstant
    | BuiltinException
    | ConditionObject
    | ThreadHandle;

/**
 * A Java object's field table. It has no prototype, so a field named like an
 * Object method, such as `toString`, is just a field.
 */
export function createFieldTable<Value = unknown>(): Record<string, Value> {
    return Object.create(null) as Record<string, Value>;
}

export type JavaValue = number | boolean | string | JavaChar | JavaReference | JavaValue[] | null | undefined;

export type JavaKind = JavaReference['__kind'];

/** What a user class adds to an instance, on top of the kind of the class it extends. */
export interface UserInstanceMembers {
    __className: string;
    fields: Record<string, unknown>;
    /** The fields again, one record per declaring class, so a subclass field can hide a superclass one. */
    __fieldScopes: Record<string, Record<string, unknown>>;
}

export type UserInstance = JavaReference & UserInstanceMembers;

function hasKind<Kind extends JavaKind>(value: unknown, kind: Kind): value is Extract<JavaReference, { __kind: Kind }> {
    return typeof value === 'object' && value !== null && (value as { __kind?: unknown }).__kind === kind;
}

export function isJavaObject(value: unknown): value is JavaObject {
    return hasKind(value, 'object');
}

export function isJavaCollection(value: unknown): value is JavaCollection {
    return hasKind(value, 'collection');
}

export function isCollectionIterator(value: unknown): value is CollectionIterator {
    return hasKind(value, 'collectionIterator');
}

export function isHamsterObject(value: unknown): value is HamsterObject {
    return hasKind(value, 'hamster');
}

export function isClassReference(value: unknown): value is ClassReference {
    return hasKind(value, 'class');
}

export function isPackageReference(value: unknown): value is PackageReference {
    return hasKind(value, 'package');
}

export function isClassLiteral(value: unknown): value is ClassLiteralValue {
    return hasKind(value, 'classLiteral');
}

export function isEnumConstant(value: unknown): value is EnumConstant {
    return hasKind(value, 'enum');
}

export function isBuiltinException(value: unknown): value is BuiltinException {
    return hasKind(value, 'exception');
}

export function isConditionObject(value: unknown): value is ConditionObject {
    return hasKind(value, 'condition');
}

export function isThreadHandle(value: unknown): value is ThreadHandle {
    return hasKind(value, 'threadHandle');
}

export function isLibraryObject(value: unknown): value is LibraryObject {
    return isJavaObject(value) && typeof value.className === 'string';
}

/** An instance of a user class, whatever kind the class it extends gives it. */
export function isUserInstance(value: unknown): value is UserInstance {
    return typeof value === 'object' && value !== null &&
        typeof (value as { __fieldScopes?: unknown }).__fieldScopes === 'object';
}

/** The `fields` of an object, a collection or a user instance; undefined for other values. */
export function fieldsOf(value: unknown): Record<string, unknown> | undefined {
    return isJavaObject(value) || isJavaCollection(value) || isUserInstance(value) ? value.fields : undefined;
}

/**
 * The class a value names in `__className`: the user class of a user
 * instance or enum constant, or the type of a built-in exception.
 */
export function declaredClassName(value: unknown): string | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const className = (value as { __className?: unknown }).__className;
    return typeof className === 'string' ? className : undefined;
}

/** The class a library object names in `className`, such as `java.util.Calendar`. */
export function libraryClassName(value: unknown): string | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const className = (value as { className?: unknown }).className;
    return typeof className === 'string' ? className : undefined;
}
