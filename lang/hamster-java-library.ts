/**
 * The Java standard library the simulator provides, behind the operations of
 * the runner's `RuntimeAdapter`: `java.lang` (`hamster-java-lang.ts`), dates
 * (`hamster-java-time.ts`), collections and `Random` (`hamster-java-util.ts`),
 * and the objects of `Thread`, `Timer` and `java.util.concurrent`
 * (`hamster-java-concurrent.ts`). A runtime adapter handles its own classes,
 * such as the simulator's hamsters and territory, and passes the rest here.
 */
import {
    CONCURRENT_OBJECT_NOT_HANDLED, callAtomicBooleanObjectMethod, callConcurrentStatic, createConcurrentObject,
    unprovidedClassError,
} from './hamster-java-concurrent.ts';
import {
    JAVA_LANG_NOT_HANDLED, callJavaLangObjectMethod, callJavaLangStatic, callNumberMethod, callStringMethod,
    createJavaLangObject, javaLangConstant, systemStream, type JavaLangIo,
} from './hamster-java-lang.ts';
import {
    CALENDAR_CONSTANTS, TIME_METHOD_NOT_HANDLED, callJavaCalendarMethod, callJavaDateMethod, createJavaCalendar,
    createJavaDate, isCalendarClassName, isDateClassName,
} from './hamster-java-time.ts';
import {
    RANDOM_METHOD_NOT_HANDLED, callCollectionMethod, callJavaRandomMethod, createCollection, createRandom,
    isRandomClassName,
} from './hamster-java-util.ts';

/** Returned by `callStatic` for a class or method the library does not provide. */
export const JAVA_LIBRARY_NOT_HANDLED = Symbol('javaLibraryNotHandled');

/** Top-level package names that may start a fully qualified class name such as `java.util.Calendar`. */
const JAVA_PACKAGE_ROOTS = new Set(['java', 'javax']);

export type { JavaLangIo };

export interface JavaLibraryOptions {
    /** Where `System.out`/`System.err` print and `Scanner(System.in)` reads. */
    io: JavaLangIo;
    /** The wall clock `setClock(null)` returns to; `Date.now` by default. */
    currentTimeMillis?: () => number;
}

/** The class name without its package, such as `Calendar` for `java.util.Calendar`. */
export function simpleClassName(name: string): string {
    return name.slice(name.lastIndexOf('.') + 1);
}

export function createJavaLibrary({ io, currentTimeMillis }: JavaLibraryOptions) {
    const wallClock = typeof currentTimeMillis === 'function' ? currentTimeMillis : () => Date.now();
    let clock = wallClock;

    function createCalendarFromArgs(args: unknown[]) {
        const calendar = createJavaCalendar(clock());
        if (args.length === 0) return calendar;
        // Java's field constructors start from midnight, not from "now".
        const midnight = new Date(calendar.__epochMillis);
        midnight.setHours(0, 0, 0, 0);
        calendar.__epochMillis = midnight.getTime();
        callJavaCalendarMethod(calendar, 'set', args);
        return calendar;
    }

    return {
        /**
         * Installs the time source for `new Date()`, `Calendar.getInstance()` and
         * `System.currentTimeMillis()`. The runner passes the scheduler's
         * simulation clock; `null` restores the wall clock.
         */
        setClock(source: (() => number) | null): void {
            clock = typeof source === 'function' ? source : wallClock;
        },

        resolveIdentifier(name: string) {
            if (/^[A-Z][A-Za-z0-9_]*$/.test(name)) return { __kind: 'class', name };
            if (JAVA_PACKAGE_ROOTS.has(name)) return { __kind: 'package', name };
            return undefined;
        },

        /** `new className(...args)`; an unknown class gets a placeholder object. */
        createObject(className: string, args: unknown[]): unknown {
            const concurrentObject = createConcurrentObject(className, args);
            if (concurrentObject !== CONCURRENT_OBJECT_NOT_HANDLED) return concurrentObject;
            if (isRandomClassName(className)) return createRandom(args);
            if (isDateClassName(className)) {
                if (args.length > 1) throw new Error('Date constructor expects zero arguments or a time in milliseconds');
                return createJavaDate(args.length === 0 ? clock() : args[0]);
            }
            if (isCalendarClassName(className)) return createCalendarFromArgs(args);
            const javaLangObject = createJavaLangObject(className, args);
            if (javaLangObject !== JAVA_LANG_NOT_HANDLED) return javaLangObject;
            return createCollection(className) ?? { __kind: 'object', className, fields: Object.create(null) };
        },

        // The runner hands these any Java value; each branch checks `__kind` or `typeof` before reading it.
        getMember(receiver: any, property: string): unknown {
            if (receiver && receiver.__kind === 'package') {
                // `java.util.Calendar` names the same class as an imported `Calendar`.
                return /^[A-Z]/.test(property)
                    ? { __kind: 'class', name: property }
                    : { __kind: 'package', name: receiver.name + '.' + property };
            }
            if (receiver && receiver.__kind === 'class') {
                const className = simpleClassName(receiver.name);
                const value = className === 'System' ? systemStream(property) : javaLangConstant(className, property);
                if (value !== undefined) return value;
            }
            if (receiver && receiver.__kind === 'class' && isCalendarClassName(receiver.name) &&
                Object.prototype.hasOwnProperty.call(CALENDAR_CONSTANTS, property)) {
                return CALENDAR_CONSTANTS[property as keyof typeof CALENDAR_CONSTANTS];
            }
            if (receiver && (receiver.__kind === 'object' || receiver.__kind === 'collection')) {
                return receiver.fields[property];
            }
            return undefined;
        },

        /** Returns true when it stored the value. */
        setMember(receiver: any, property: string, value: unknown): boolean {
            if (receiver && (receiver.__kind === 'object' || receiver.__kind === 'collection')) {
                receiver.fields[property] = value;
                return true;
            }
            return false;
        },

        /** A method of a library object, string or number; throws for anything else. */
        callMethod(receiver: any, methodName: string, args: unknown[]): unknown {
            if (receiver && (receiver.__kind === 'collection' || receiver.__kind === 'collectionIterator')) {
                return callCollectionMethod(receiver, methodName, args);
            }
            if (receiver && receiver.__kind === 'object' && receiver.className === 'Random') {
                const result = callJavaRandomMethod(receiver, methodName, args);
                if (result !== RANDOM_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object') {
                const result = callAtomicBooleanObjectMethod(receiver, methodName, args);
                if (result !== CONCURRENT_OBJECT_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' && isDateClassName(receiver.className)) {
                const result = callJavaDateMethod(receiver, methodName, args);
                if (result !== TIME_METHOD_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' && isCalendarClassName(receiver.className)) {
                const result = callJavaCalendarMethod(receiver, methodName, args);
                if (result !== TIME_METHOD_NOT_HANDLED) return result;
            }
            if (typeof receiver === 'string') {
                const result = callStringMethod(receiver, methodName, args);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (typeof receiver === 'number') {
                const result = callNumberMethod(receiver, methodName, args);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object') {
                const result = callJavaLangObjectMethod(receiver, methodName, args, io);
                if (result !== JAVA_LANG_NOT_HANDLED) return result;
            }
            if (receiver && receiver.__kind === 'object' && !receiver.__className) {
                throw unprovidedClassError(receiver.className, methodName);
            }
            throw new Error('Unsupported method call: ' + methodName);
        },

        /** `receiverName.methodName(...args)` on a library class, such as `Math.max` or `Executors.newFixedThreadPool`. */
        callStatic(receiverName: string, methodName: string, args: unknown[]): unknown {
            const simpleName = simpleClassName(receiverName);
            const concurrentResult = callConcurrentStatic(simpleName, methodName, args);
            if (concurrentResult !== CONCURRENT_OBJECT_NOT_HANDLED) return concurrentResult;
            const javaLangResult = callJavaLangStatic(simpleName, methodName, args);
            if (javaLangResult !== JAVA_LANG_NOT_HANDLED) return javaLangResult;
            if (isCalendarClassName(receiverName) && methodName === 'getInstance') {
                if (args.length > 0) throw new Error('Calendar.getInstance expects no arguments');
                return createJavaCalendar(clock());
            }
            if (simpleName === 'System' && methodName === 'currentTimeMillis') return clock();
            return JAVA_LIBRARY_NOT_HANDLED;
        },
    };
}

export type JavaLibrary = ReturnType<typeof createJavaLibrary>;
