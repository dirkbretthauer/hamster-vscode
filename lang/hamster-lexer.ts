/**
 * Hamster Imperative Language lexer.
 *
 * Converts legacy `.ham` source text into a flat token stream while tracking
 * line/column metadata required by the parser and diagnostics.
 */

const KEYWORDS = new Set<string>([
    'void',
    'int',
    'boolean',
    'do',
    'for',
    'while',
    'if',
    'else',
    'switch',
    'case',
    'default',
    'break',
    'continue',
    'try',
    'catch',
    'finally',
    'throw',
    'return',
    'new',
    'null',
    'class',
    'interface',
    'public',
    'private',
    'protected',
    'static',
    'final',
    'abstract',
    'synchronized',
    'instanceof',
    'throws',
    'package',
    'import',
    'extends',
    'implements',
    'this',
    'super',
]);

const SINGLE_CHAR_TOKENS = new Map([
    ['(', 'LPAREN'],
    [')', 'RPAREN'],
    ['{', 'LBRACE'],
    ['}', 'RBRACE'],
    ['[', 'LBRACKET'],
    [']', 'RBRACKET'],
    ['.', 'DOT'],
    ['?', 'QUESTION'],
    [':', 'COLON'],
    [',', 'COMMA'],
    [';', 'SEMICOLON'],
]);

const MULTI_CHAR_OPERATORS = new Map([
    ['==', 'EQ'],
    ['!=', 'NEQ'],
    ['<=', 'LTE'],
    ['>=', 'GTE'],
    ['&&', 'AND'],
    ['||', 'OR'],
    ['++', 'INC'],
    ['--', 'DEC'],
    ['+=', 'PLUS_ASSIGN'],
    ['-=', 'MINUS_ASSIGN'],
]);

const SINGLE_CHAR_OPERATORS = new Map([
    ['+', 'PLUS'],
    ['-', 'MINUS'],
    ['*', 'STAR'],
    ['/', 'SLASH'],
    ['%', 'MOD'],
    ['<', 'LT'],
    ['>', 'GT'],
    ['=', 'ASSIGN'],
    ['!', 'BANG'],
]);

const SIMPLE_ESCAPES = new Map([
    ['n', '\n'], ['r', '\r'], ['t', '\t'], ['b', '\b'], ['f', '\f'],
    ['"', '"'], ["'", "'"], ['\\', '\\'],
]);
const UNICODE_ESCAPE_DIGITS = 4;

export const TokenType = Object.freeze({
    EOF: 'EOF',
    IDENTIFIER: 'IDENTIFIER',
    INTEGER: 'INTEGER',
    STRING: 'STRING',
    CHAR: 'CHAR',
    BOOLEAN: 'BOOLEAN',
    NULL: 'NULL',
    KEYWORD: 'KEYWORD',
    SYMBOL: 'SYMBOL',
    OPERATOR: 'OPERATOR',
});

export type TokenTypeName = (typeof TokenType)[keyof typeof TokenType];

/** Source text for most tokens; `true`/`false` for BOOLEAN, `null` for NULL and EOF. */
export type TokenValue = string | boolean | null;

export class Token {
    type: TokenTypeName;
    value: TokenValue;
    line: number;
    column: number;
    length: number;

    constructor(type: TokenTypeName, value: TokenValue, line: number, column: number, length = 0) {
        this.type = type;
        this.value = value;
        this.line = line;
        this.column = column;
        this.length = length;
    }
}

/**
 * Java syntax the extension recognises but deliberately does not support.
 * Errors carrying one of these codes are known gaps rather than parse bugs.
 */
export const UnsupportedConstruct = Object.freeze({
    EnumBody: 'enum-body',
});

export type UnsupportedConstructCode = (typeof UnsupportedConstruct)[keyof typeof UnsupportedConstruct];

/** Where a diagnostic points: a token, or a location with the length to underline. */
export interface TokenLocation {
    line: number;
    column: number;
    length?: number;
}

/** What diagnostics read from a lexer, parser, or semantic error. */
export interface HamsterLanguageError extends Error {
    token?: TokenLocation | null;
    line?: number;
    column?: number;
    length?: number;
    /** Set only for recognised-but-unsupported Java syntax (a known gap). */
    unsupportedConstruct?: UnsupportedConstructCode | null;
}

export class HamsterLexerError extends Error {
    override line: number;
    override column: number;
    length: number;
    unsupportedConstruct: UnsupportedConstructCode | null;

    constructor(
        message: string,
        line: number,
        column: number,
        length = 1,
        unsupportedConstruct: UnsupportedConstructCode | null = null
    ) {
        super(`Line ${line}, column ${column}: ${message}`);
        this.name = 'HamsterLexerError';
        this.line = line;
        this.column = column;
        this.length = length;
        this.unsupportedConstruct = unsupportedConstruct;
    }
}

export class HamsterLexer {
    source: string;
    length: number;
    index: number;
    line: number;
    column: number;

    constructor(source: string) {
        this.source = source ?? '';
        this.length = this.source.length;
        this.index = 0;
        this.line = 1;
        this.column = 1;
    }

    tokenize(errors: HamsterLanguageError[] | null = null): Token[] {
        const tokens: Token[] = [];
        while (true) {
            try {
                this.skipTrivia();
                if (this.isAtEnd()) {
                    tokens.push(new Token(TokenType.EOF, null, this.line, this.column));
                    break;
                }
                const token = this.scanToken();
                if (token) tokens.push(token);
            } catch (error) {
                if (!errors || !(error instanceof HamsterLexerError)) {
                    throw error;
                }
                errors.push(error);
                if (this.isAtEnd()) {
                    tokens.push(new Token(TokenType.EOF, null, this.line, this.column));
                    break;
                }
            }
        }
        return tokens;
    }

    scanToken(): Token {
        const startIndex = this.index;
        const startLine = this.line;
        const startColumn = this.column;
        const ch = this.advance();

        if (isDigit(ch)) {
            const value = this.readNumber(ch);
            // A `long` suffix is accepted; values are plain numbers, without 64-bit semantics.
            if (this.peek() === 'L' || this.peek() === 'l') {
                this.advance();
            }
            return new Token(TokenType.INTEGER, value, startLine, startColumn, this.index - startIndex);
        }

        if (isIdentifierStart(ch)) {
            const text = this.readIdentifier(ch);
            if (text === 'true' || text === 'false') {
                return new Token(TokenType.BOOLEAN, text === 'true', startLine, startColumn, this.index - startIndex);
            }
            if (text === 'null') {
                return new Token(TokenType.NULL, null, startLine, startColumn, this.index - startIndex);
            }
            if (KEYWORDS.has(text)) {
                return new Token(TokenType.KEYWORD, text, startLine, startColumn, this.index - startIndex);
            }
            return new Token(TokenType.IDENTIFIER, text, startLine, startColumn, this.index - startIndex);
        }

        if (ch === '"') {
            return this.readString(startIndex, startLine, startColumn);
        }

        if (ch === "'") {
            return this.readCharLiteral(startIndex, startLine, startColumn);
        }

        const maybeTwoChar = ch + this.peek();
        if (MULTI_CHAR_OPERATORS.has(maybeTwoChar)) {
            this.advance();
            return new Token(TokenType.OPERATOR, maybeTwoChar, startLine, startColumn, this.index - startIndex);
        }

        if (SINGLE_CHAR_TOKENS.has(ch)) {
            return new Token(TokenType.SYMBOL, ch, startLine, startColumn, this.index - startIndex);
        }

        if (SINGLE_CHAR_OPERATORS.has(ch)) {
            return new Token(TokenType.OPERATOR, ch, startLine, startColumn, this.index - startIndex);
        }

        throw new HamsterLexerError(`Unexpected character '${ch}'`, startLine, startColumn);
    }

    readNumber(initialChar: string): string {
        let value = initialChar;
        while (isDigit(this.peek())) {
            value += this.advance();
        }
        return value;
    }

    readIdentifier(initialChar: string): string {
        let value = initialChar;
        while (isIdentifierPart(this.peek())) {
            value += this.advance();
        }
        return value;
    }

    readString(startIndex: number, startLine: number, startColumn: number): Token {
        let value = '';
        while (!this.isAtEnd()) {
            if (this.peek() === '\r' || this.peek() === '\n') {
                throw new HamsterLexerError(
                    'Unterminated string literal',
                    startLine,
                    startColumn,
                    this.index - startIndex
                );
            }
            const ch = this.advance();
            if (ch === '"') {
                return new Token(
                    TokenType.STRING,
                    value,
                    startLine,
                    startColumn,
                    this.index - startIndex
                );
            }
            if (ch === '\\') {
                if (this.isAtEnd() || this.peek() === '\r' || this.peek() === '\n') {
                    continue;
                }
                value += this.readEscapeSequence();
                continue;
            }
            value += ch;
        }
        throw new HamsterLexerError(
            'Unterminated string literal',
            startLine,
            startColumn,
            this.index - startIndex
        );
    }

    /** Decodes the escape after a consumed backslash; an unknown escape stands for its own character. */
    readEscapeSequence(): string {
        const escaped = this.advance();
        if (escaped === 'u') {
            while (this.peek() === 'u') this.advance();
            let hex = '';
            while (hex.length < UNICODE_ESCAPE_DIGITS && isHexDigit(this.peek())) hex += this.advance();
            if (hex.length === UNICODE_ESCAPE_DIGITS) return String.fromCharCode(parseInt(hex, 16));
            return 'u' + hex;
        }
        if (isOctalDigit(escaped)) {
            // Java allows up to three octal digits, at most \377.
            const maxDigits = escaped <= '3' ? 3 : 2;
            let octal = escaped;
            while (octal.length < maxDigits && isOctalDigit(this.peek())) octal += this.advance();
            return String.fromCharCode(parseInt(octal, 8));
        }
        return SIMPLE_ESCAPES.get(escaped) ?? escaped;
    }

    readCharLiteral(startIndex: number, startLine: number, startColumn: number): Token {
        const fail = (message: string) => new HamsterLexerError(message, startLine, startColumn, this.index - startIndex);
        if (this.isAtEnd() || this.peek() === '\r' || this.peek() === '\n') {
            throw fail('Unterminated character literal');
        }
        if (this.peek() === "'") {
            this.advance();
            throw fail('Empty character literal');
        }
        const ch = this.advance();
        const value = ch === '\\' ? this.readEscapeSequence() : ch;
        if (this.peek() !== "'") {
            throw fail('Unterminated character literal');
        }
        this.advance();
        return new Token(TokenType.CHAR, value, startLine, startColumn, this.index - startIndex);
    }

    skipTrivia(): void {
        while (!this.isAtEnd()) {
            const ch = this.peek();
            if (isWhitespace(ch)) {
                this.advance();
                continue;
            }
            if (ch === '/' && this.peekNext() === '/') {
                this.skipLineComment();
                continue;
            }
            if (ch === '/' && this.peekNext() === '*') {
                this.skipBlockComment();
                continue;
            }
            break;
        }
    }

    skipLineComment(): void {
        while (!this.isAtEnd() && this.peek() !== '\n') {
            this.advance();
        }
        if (!this.isAtEnd()) {
            this.advance();
        }
    }

    skipBlockComment(): void {
        const startIndex = this.index;
        const startLine = this.line;
        const startColumn = this.column;
        // consume the initial "/*"
        this.advance();
        this.advance();
        while (!this.isAtEnd()) {
            if (this.peek() === '*' && this.peekNext() === '/') {
                this.advance();
                this.advance();
                return;
            }
            this.advance();
        }
        throw new HamsterLexerError(
            'Unterminated block comment',
            startLine,
            startColumn,
            this.index - startIndex
        );
    }

    advance(): string {
        const ch = this.source[this.index++];
        if (ch === '\n') {
            this.line += 1;
            this.column = 1;
        } else {
            this.column += 1;
        }
        return ch;
    }

    peek(): string {
        if (this.isAtEnd()) return '\0';
        return this.source[this.index];
    }

    peekNext(): string {
        if (this.index + 1 >= this.length) return '\0';
        return this.source[this.index + 1];
    }

    isAtEnd(): boolean {
        return this.index >= this.length;
    }
}

function isWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isDigit(ch: string): boolean {
    return ch >= '0' && ch <= '9';
}

function isOctalDigit(ch: string): boolean {
    return ch >= '0' && ch <= '7';
}

function isHexDigit(ch: string): boolean {
    return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isIdentifierStart(ch: string): boolean {
    return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentifierPart(ch: string): boolean {
    return isIdentifierStart(ch) || isDigit(ch);
}
