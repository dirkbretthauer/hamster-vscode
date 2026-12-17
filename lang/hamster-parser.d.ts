export interface HamsterLanguageError extends Error {
    token?: {
        line: number;
        column: number;
        length?: number;
    };
    line?: number;
    column?: number;
    length?: number;
    /** Set only for recognised-but-unsupported Java syntax (a known gap). */
    unsupportedConstruct?: string | null;
}

export const ASTNodeType: Readonly<Record<string, string>>;

export class HamsterParserError extends Error implements HamsterLanguageError {
    constructor(
        message: string,
        token?: { line: number; column: number; length?: number } | null,
        unsupportedConstruct?: string | null
    );
    token?: { line: number; column: number; length?: number };
    unsupportedConstruct?: string | null;
}

export const UnsupportedConstruct: Readonly<Record<string, string>>;

export const ProgramType: Readonly<Record<string, string>>;

export function detectProgramType(source: string): string;

export function parseExpression(source: string): Record<string, unknown>;

export function collectProgramErrors(
    source: string,
    options?: Record<string, unknown>
): HamsterLanguageError[];

/** The parsed program; node shapes are untyped until the parser moves to TypeScript. */
export interface ProgramAst {
    [field: string]: unknown;
    programType?: string;
    functions?: unknown[];
    classes?: unknown[];
    globals?: unknown[];
}

export function parseProgram(
    source: string,
    options?: Record<string, unknown>
): ProgramAst;

export function collectExecutableLines(ast: Record<string, unknown>): number[];

export function findExecutableLineAtOrAfter(
    requestedLine: number,
    executableLines: number[]
): number | null;
