/**
 * Java `char` values. A char is a frozen `{ __kind: 'char', code }` object
 * rather than a one-character string, so that `'a' + 1` is the int 98 while
 * `"a" + 1` is the string "a1". `valueOf` makes it act as its code in numeric
 * contexts and `toString` as its character in string contexts. Chars are
 * interned, so the same char is always `===` to itself.
 */

const CHAR_KIND = 'char';
const CHAR_CODE_MASK = 0xFFFF;

export interface JavaChar {
    readonly __kind: typeof CHAR_KIND;
    readonly code: number;
}

const internedChars = new Map<number, JavaChar>();

/** The char with the given code, wrapped to 16 bits like Java's `(char)` cast. */
export function javaChar(code: number): JavaChar {
    const wrapped = Number(code) & CHAR_CODE_MASK;
    let value = internedChars.get(wrapped);
    if (!value) {
        const text = String.fromCharCode(wrapped);
        value = Object.freeze({
            __kind: CHAR_KIND,
            code: wrapped,
            valueOf: () => wrapped,
            toString: () => text,
        });
        internedChars.set(wrapped, value);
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
