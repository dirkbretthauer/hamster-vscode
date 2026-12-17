/**
 * Java `char` values. A char is a frozen `{ __kind: 'char', code }` object
 * rather than a one-character string, so that `'a' + 1` is the int 98 while
 * `"a" + 1` is the string "a1". `valueOf` makes it act as its code in numeric
 * contexts and `toString` as its character in string contexts.
 *
 * Chars are interned in a realm-wide registry: the language bundle and the
 * simulator bundle each carry their own copy of this module, and a char from
 * one must still be `===` to the same char from the other.
 */

const CHAR_KIND = 'char';
const CHAR_CODE_MASK = 0xFFFF;
const REGISTRY_KEY = Symbol.for('hamster.javaChars');

function registry(): Map<number, JavaChar> {
    const realm = globalThis as unknown as Record<symbol, Map<number, JavaChar> | undefined>;
    return (realm[REGISTRY_KEY] ??= new Map());
}

export interface JavaChar {
    readonly __kind: typeof CHAR_KIND;
    readonly code: number;
}

/** The char with the given code, wrapped to 16 bits like Java's `(char)` cast. */
export function javaChar(code: number): JavaChar {
    const wrapped = Number(code) & CHAR_CODE_MASK;
    const chars = registry();
    let value = chars.get(wrapped);
    if (!value) {
        const text = String.fromCharCode(wrapped);
        value = Object.freeze({
            __kind: CHAR_KIND,
            code: wrapped,
            valueOf: () => wrapped,
            toString: () => text,
        });
        chars.set(wrapped, value);
    }
    return value;
}

/** The char at `index` of `text`; the caller checks the bounds. */
export function javaCharAt(text: string, index: number): JavaChar {
    return javaChar(text.charCodeAt(index));
}

export function isJavaChar(value: unknown): value is JavaChar {
    return value !== null && typeof value === 'object' && (value as { __kind?: unknown }).__kind === CHAR_KIND;
}
