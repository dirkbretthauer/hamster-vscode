/**
 * Fields the interpreter and the simulator attach to errors so that a runtime
 * failure can become a catchable Java exception and report where it happened.
 */
interface Error {
    /** Java exception type a `catch` clause matches, such as `NullPointerException`. */
    hamsterExceptionType?: string;
    /** `{ row, col }` a hamster exception reports through `getReihe`/`getSpalte`. */
    hamsterTile?: { row: number; col: number };
    /** The Java call stack recorded when the error escaped, innermost frame first. */
    hamsterStack?: { name: string; line: number | null }[];
    /** The hamster object a failed hamster command belongs to, for `getHamster()`. */
    hamsterRef?: unknown;
    /** Id of the hamster whose command failed, set by the simulator engine. */
    hamsterId?: number;
    loc?: { line: number; column: number } | null;
    line?: number;
    column?: number;
}
