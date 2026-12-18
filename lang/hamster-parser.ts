import {
    HamsterLexer, HamsterLexerError, TokenType, UnsupportedConstruct,
    type HamsterLanguageError, type Token, type TokenLocation, type TokenTypeName, type TokenValue,
    type UnsupportedConstructCode,
} from './hamster-lexer.ts';

export { UnsupportedConstruct };
export type { HamsterLanguageError };

export const ASTNodeType = Object.freeze({
    Program: 'Program',
    ClassDecl: 'ClassDeclaration',
    InterfaceDecl: 'InterfaceDeclaration',
    FunctionDecl: 'FunctionDeclaration',
    FieldDecl: 'FieldDeclaration',
    ConstructorDecl: 'ConstructorDeclaration',
    Parameter: 'Parameter',
    Block: 'BlockStatement',
    VariableDecl: 'VariableDeclaration',
    VariableDeclarationGroup: 'VariableDeclarationGroup',
    Assignment: 'AssignmentStatement',
    ExpressionStmt: 'ExpressionStatement',
    IfStatement: 'IfStatement',
    WhileStatement: 'WhileStatement',
    DoWhileStatement: 'DoWhileStatement',
    ForStatement: 'ForStatement',
    ForEachStatement: 'ForEachStatement',
    SwitchStatement: 'SwitchStatement',
    SwitchCase: 'SwitchCase',
    BreakStatement: 'BreakStatement',
    ContinueStatement: 'ContinueStatement',
    TryStatement: 'TryStatement',
    CatchClause: 'CatchClause',
    ThrowStatement: 'ThrowStatement',
    SynchronizedStatement: 'SynchronizedStatement',
    ReturnStatement: 'ReturnStatement',
    ConditionalExpression: 'ConditionalExpression',
    BinaryExpression: 'BinaryExpression',
    UnaryExpression: 'UnaryExpression',
    PrefixExpression: 'PrefixExpression',
    PostfixExpression: 'PostfixExpression',
    CastExpression: 'CastExpression',
    InstanceofExpression: 'InstanceofExpression',
    ArrayInitializer: 'ArrayInitializer',
    ClassLiteral: 'ClassLiteral',
    Literal: 'Literal',
    Identifier: 'Identifier',
    CallExpression: 'CallExpression',
    MemberExpression: 'MemberExpression',
    IndexExpression: 'IndexExpression',
    NewExpression: 'NewExpression',
    ThisExpression: 'ThisExpression',
    SuperExpression: 'SuperExpression',
});

type NodeTypes = typeof ASTNodeType;

export interface SourceLocation {
    line: number;
    column: number;
}

interface NodeBase<Type extends NodeTypes[keyof NodeTypes]> {
    type: Type;
    loc: SourceLocation;
}

// ── Declarations ────────────────────────────────────────────────────────────

/** The parsed program; compatibility programs also list every class method in `functions`. */
export interface Program {
    type: NodeTypes['Program'];
    functions: FunctionDeclaration[];
    globals: VariableDeclaration[];
    classes: ClassLikeDeclaration[];
}

export type ParsedProgram = Program & { programType: ProgramTypeName };

interface ClassMembers {
    name: string;
    typeParameters: string[];
    superClass: string | null;
    interfaces: string[];
    modifiers: string[];
    fields: FieldDeclaration[];
    constructors: ConstructorDeclaration[];
    methods: FunctionDeclaration[];
    nestedClasses: ClassLikeDeclaration[];
    initializerBlocks: InitializerBlock[];
}

/** A class, or a constant-only enum (`isEnum`) represented as one. */
export interface ClassDeclaration extends NodeBase<NodeTypes['ClassDecl']>, ClassMembers {
    isEnum?: true;
    enumConstants?: string[];
}

export interface InterfaceDeclaration extends NodeBase<NodeTypes['InterfaceDecl']>, ClassMembers {
    isEnum?: undefined;
    enumConstants?: undefined;
}

export type ClassLikeDeclaration = ClassDeclaration | InterfaceDeclaration;

/** A `{ … }` or `static { … }` block in a class body; not an AST node of its own. */
export interface InitializerBlock {
    body: BlockStatement;
    isStatic: boolean;
    order: number;
}

/** A top-level function, or a method; only methods carry modifiers and their owner class. */
export interface FunctionDeclaration extends NodeBase<NodeTypes['FunctionDecl']> {
    name: string;
    returnType: string;
    typeParameters: string[];
    parameters: Parameter[];
    /** null for an abstract or interface method. */
    body: BlockStatement | null;
    modifiers?: string[];
    owner?: string;
}

export interface FieldDeclaration extends NodeBase<NodeTypes['FieldDecl']> {
    varType: string;
    name: string;
    initializer: VariableInitializer | null;
    modifiers: string[];
    /** Position among the class's field initializers and initializer blocks, which run in order. */
    order?: number;
}

export interface ConstructorDeclaration extends NodeBase<NodeTypes['ConstructorDecl']> {
    name: string;
    parameters: Parameter[];
    body: BlockStatement;
    modifiers: string[];
}

export interface Parameter extends NodeBase<NodeTypes['Parameter']> {
    name: string;
    paramType: string;
    isVarargs: boolean;
}

// ── Statements ──────────────────────────────────────────────────────────────

export interface BlockStatement extends NodeBase<NodeTypes['Block']> {
    statements: Statement[];
}

export interface VariableDeclaration extends NodeBase<NodeTypes['VariableDecl']> {
    varType: string;
    name: string;
    initializer: VariableInitializer | null;
}

/** `int a = 1, b;`: the declarations run in order in the current scope. */
export interface VariableDeclarationGroup extends NodeBase<NodeTypes['VariableDeclarationGroup']> {
    declarations: VariableDeclaration[];
}

export interface AssignmentStatement extends NodeBase<NodeTypes['Assignment']> {
    /** The variable name when the target is a bare identifier. */
    name: string | null;
    target: AssignmentTarget;
    operator: string;
    value: Expression;
}

export interface ExpressionStatement extends NodeBase<NodeTypes['ExpressionStmt']> {
    expression: Expression;
}

export interface IfStatement extends NodeBase<NodeTypes['IfStatement']> {
    test: Expression;
    consequent: Statement;
    alternate: Statement | null;
}

/** Also a desugared `for` loop, whose update runs after the body and after `continue`. */
export interface WhileStatement extends NodeBase<NodeTypes['WhileStatement']> {
    test: Expression;
    body: Statement;
    update?: AssignmentStatement | ExpressionStatement | null;
}

export interface DoWhileStatement extends NodeBase<NodeTypes['DoWhileStatement']> {
    test: Expression;
    body: Statement;
}

export interface ForEachStatement extends NodeBase<NodeTypes['ForEachStatement']> {
    varType: string;
    name: string;
    iterable: Expression;
    body: Statement;
}

export interface SwitchStatement extends NodeBase<NodeTypes['SwitchStatement']> {
    discriminant: Expression;
    cases: SwitchCase[];
}

export interface SwitchCase extends NodeBase<NodeTypes['SwitchCase']> {
    /** null for `default`. */
    test: Expression | null;
    statements: Statement[];
}

export interface BreakStatement extends NodeBase<NodeTypes['BreakStatement']> {}

export interface ContinueStatement extends NodeBase<NodeTypes['ContinueStatement']> {}

export interface TryStatement extends NodeBase<NodeTypes['TryStatement']> {
    block: BlockStatement;
    handlers: CatchClause[];
    finalizer: BlockStatement | null;
}

export interface CatchClause extends NodeBase<NodeTypes['CatchClause']> {
    paramType: string;
    paramName: string;
    body: BlockStatement;
}

export interface ThrowStatement extends NodeBase<NodeTypes['ThrowStatement']> {
    argument: Expression;
}

export interface SynchronizedStatement extends NodeBase<NodeTypes['SynchronizedStatement']> {
    lock: Expression;
    body: BlockStatement;
}

export interface ReturnStatement extends NodeBase<NodeTypes['ReturnStatement']> {
    argument: Expression | null;
}

export type Statement =
    | BlockStatement
    | VariableDeclaration
    | VariableDeclarationGroup
    | AssignmentStatement
    | ExpressionStatement
    | IfStatement
    | WhileStatement
    | DoWhileStatement
    | ForEachStatement
    | SwitchStatement
    | BreakStatement
    | ContinueStatement
    | TryStatement
    | ThrowStatement
    | SynchronizedStatement
    | ReturnStatement;

// ── Expressions ─────────────────────────────────────────────────────────────

export interface ConditionalExpression extends NodeBase<NodeTypes['ConditionalExpression']> {
    test: Expression;
    consequent: Expression;
    alternate: Expression;
}

export interface BinaryExpression extends NodeBase<NodeTypes['BinaryExpression']> {
    operator: string;
    left: Expression;
    right: Expression;
}

export interface UnaryExpression extends NodeBase<NodeTypes['UnaryExpression']> {
    operator: string;
    argument: Expression;
}

/** What `++` and `--` may update. */
export type UpdateTarget = Identifier | MemberExpression | IndexExpression;

export interface PrefixExpression extends NodeBase<NodeTypes['PrefixExpression']> {
    operator: string;
    argument: UpdateTarget;
}

export interface PostfixExpression extends NodeBase<NodeTypes['PostfixExpression']> {
    operator: string;
    argument: UpdateTarget;
}

export interface CastExpression extends NodeBase<NodeTypes['CastExpression']> {
    targetType: string;
    arrayDimensions: number;
    argument: Expression;
}

export interface InstanceofExpression extends NodeBase<NodeTypes['InstanceofExpression']> {
    argument: Expression;
    targetType: string;
    arrayDimensions: number;
}

export interface ClassLiteral extends NodeBase<NodeTypes['ClassLiteral']> {
    /** Simple name: types resolve without their package. */
    typeName: string;
}

export type Literal = NodeBase<NodeTypes['Literal']> & (
    | { literalType: 'int'; value: number }
    | { literalType: 'boolean'; value: boolean }
    | { literalType: 'string' | 'char'; value: string }
    | { literalType: 'null'; value: null }
);

export interface Identifier extends NodeBase<NodeTypes['Identifier']> {
    name: string;
}

export interface CallExpression extends NodeBase<NodeTypes['CallExpression']> {
    callee: Expression;
    arguments: Expression[];
}

export interface MemberExpression extends NodeBase<NodeTypes['MemberExpression']> {
    object: Expression;
    property: string;
}

export interface IndexExpression extends NodeBase<NodeTypes['IndexExpression']> {
    object: Expression;
    index: Expression;
}

/** An object creation (`arguments`) or an array creation (`dimensions`, `initializer`). */
export interface NewExpression extends NodeBase<NodeTypes['NewExpression']> {
    callee: Identifier | MemberExpression;
    arguments: Expression[];
    /** One entry per `[]`; null where the size is left out (`new int[3][]`). */
    dimensions: (Expression | null)[];
    initializer: ArrayInitializer | null;
}

export interface ThisExpression extends NodeBase<NodeTypes['ThisExpression']> {}

export interface SuperExpression extends NodeBase<NodeTypes['SuperExpression']> {}

export type Expression =
    | ConditionalExpression
    | BinaryExpression
    | UnaryExpression
    | PrefixExpression
    | PostfixExpression
    | CastExpression
    | InstanceofExpression
    | ClassLiteral
    | Literal
    | Identifier
    | CallExpression
    | MemberExpression
    | IndexExpression
    | NewExpression
    | ThisExpression
    | SuperExpression;

export type AssignmentTarget = UpdateTarget | ThisExpression | SuperExpression;

/** `{ 1, { 2, 3 } }`, only valid as a declaration's initializer or after `new T[]`. */
export interface ArrayInitializer extends NodeBase<NodeTypes['ArrayInitializer']> {
    elements: VariableInitializer[];
}

export type VariableInitializer = Expression | ArrayInitializer;

/** Every node the parser produces. `ForStatement` has none: `for` loops become while loops. */
export type AstNode =
    | Program
    | ClassLikeDeclaration
    | FunctionDeclaration
    | FieldDeclaration
    | ConstructorDeclaration
    | Parameter
    | Statement
    | SwitchCase
    | CatchClause
    | Expression
    | ArrayInitializer;

export interface ParseOptions {
    /** Whether the program must define `void main()`; parseProgram defaults it to true except for class files. */
    requireMain?: boolean;
    /** Parse object-oriented programs with classes; parseProgram defaults it to true. */
    compatibility?: boolean;
    /** Report unparseable top-level code instead of skipping it. */
    strict?: boolean;
    /** Collects recoverable errors instead of stopping at the first one. */
    errors?: HamsterLanguageError[];
}

/** A token the parser matched as an identifier, keyword, symbol, operator, or string/char literal. */
type TextToken = Token & { value: string };

export class HamsterParserError extends Error {
    token: TokenLocation | null | undefined;
    unsupportedConstruct: UnsupportedConstructCode | null;

    /**
     * @param unsupportedConstruct one of `UnsupportedConstruct`, set only for
     *   recognised-but-unsupported Java syntax so tools can tell known gaps from real errors.
     */
    constructor(
        message: string,
        token?: TokenLocation | null,
        unsupportedConstruct: UnsupportedConstructCode | null = null
    ) {
        const location = token ? ` (line ${token.line}, column ${token.column})` : '';
        super(message + location);
        this.name = 'HamsterParserError';
        this.token = token;
        this.unsupportedConstruct = unsupportedConstruct;
    }
}

const UNSUPPORTED_CONSTRUCT_MESSAGES: Readonly<Record<UnsupportedConstructCode, string>> = Object.freeze({
    [UnsupportedConstruct.EnumBody]: 'Enums with constructors, fields, or methods are not supported',
});

function unsupportedConstructError(construct: UnsupportedConstructCode, token: TokenLocation): HamsterParserError {
    return new HamsterParserError(UNSUPPORTED_CONSTRUCT_MESSAGES[construct], token, construct);
}

export const ProgramType = Object.freeze({
    Imperative: 'imperative',
    ObjectOriented: 'object-oriented',
    Class: 'class',
    Scheme: 'scheme',
    Prolog: 'prolog',
    Python: 'python',
    JavaScript: 'javascript',
    Ruby: 'ruby',
    Lego: 'lego',
});

export type ProgramTypeName = (typeof ProgramType)[keyof typeof ProgramType];

const PROGRAM_TYPE_MARKERS = new Map<string, ProgramTypeName>([
    ['imperative program', ProgramType.Imperative],
    ['object-oriented program', ProgramType.ObjectOriented],
    ['class', ProgramType.Class],
    ['scheme program', ProgramType.Scheme],
    ['prolog program', ProgramType.Prolog],
    ['python program', ProgramType.Python],
    ['javascript program', ProgramType.JavaScript],
    ['ruby program', ProgramType.Ruby],
    ['lego program', ProgramType.Lego],
]);

function readProgramTypeMarker(source: string): string | null {
    const marker = /^\uFEFF?\s*\/\*\s*([^*]+?)\s*\*\//.exec(source ?? '');
    if (!marker) return null;
    const markerText = marker[1];
    if (PROGRAM_TYPE_MARKERS.has(markerText) || markerText.endsWith('program')) {
        return markerText;
    }
    return null;
}

/** undefined for a program-type marker comment that names no known type, such as `foo program`. */
export function detectProgramType(source: string): ProgramTypeName | undefined {
    const marker = readProgramTypeMarker(source);
    return marker ? PROGRAM_TYPE_MARKERS.get(marker) : ProgramType.Imperative;
}

export function parseProgram(source: string, options: ParseOptions = {}): ParsedProgram {
    const marker = readProgramTypeMarker(source);
    const programType = marker ? PROGRAM_TYPE_MARKERS.get(marker) : ProgramType.Imperative;
    // Without a marker the type is Imperative, so only an unknown marker leaves it undefined.
    if (!programType) {
        throw new HamsterParserError(
            `Unsupported program type marker '${marker}'`,
            { line: 1, column: 1 }
        );
    }
    const supportedTypes = new Set<ProgramTypeName>([
        ProgramType.Imperative,
        ProgramType.ObjectOriented,
        ProgramType.Class,
    ]);
    if (!supportedTypes.has(programType)) {
        throw new HamsterParserError(
            `Program type '${programType}' is not supported by this extension`,
            { line: 1, column: 1 }
        );
    }
    const parserOptions: ParseOptions = {
        ...options,
        compatibility: options.compatibility !== undefined
            ? options.compatibility
            : true,
        requireMain: options.requireMain !== undefined
            ? options.requireMain
            : programType !== ProgramType.Class,
    };
    if (options.strict === undefined) {
        parserOptions.strict = parserOptions.requireMain;
    }
    const ast = new Parser(source, parserOptions).parseProgram();
    return { ...ast, programType };
}

export function parseExpression(source: string): Expression {
    const parser = new Parser(source);
    const expression = parser.parseExpression();
    if (!parser.isAtEnd()) {
        throw new HamsterParserError('Unexpected token after expression', parser.peek());
    }
    return expression;
}

export function collectProgramErrors(source: string, options: ParseOptions = {}): HamsterLanguageError[] {
    const errors: HamsterLanguageError[] = [];
    try {
        parseProgram(source, {
            ...options,
            strict: true,
            errors,
        });
    } catch (error) {
        if (!isLanguageError(error)) {
            throw error;
        }
        if (!errors.includes(error)) {
            errors.push(error);
        }
    }
    return errors;
}

const EXECUTABLE_STATEMENT_TYPES = new Set<string>([
    ASTNodeType.VariableDecl,
    ASTNodeType.Assignment,
    ASTNodeType.ExpressionStmt,
    ASTNodeType.IfStatement,
    ASTNodeType.WhileStatement,
    ASTNodeType.DoWhileStatement,
    ASTNodeType.SwitchStatement,
    ASTNodeType.BreakStatement,
    ASTNodeType.ContinueStatement,
    ASTNodeType.TryStatement,
    ASTNodeType.ThrowStatement,
    ASTNodeType.ReturnStatement,
    ASTNodeType.SynchronizedStatement,
    ASTNodeType.ForEachStatement,
]);

export function collectExecutableLines(ast: Program): number[] {
    const lines = new Set<number>();
    const collectStatement = (node: Statement | null | undefined): void => {
        if (!node) return;
        if (node.type === ASTNodeType.Block) {
            for (const statement of node.statements || []) {
                collectStatement(statement);
            }
            return;
        }
        if (node.type === ASTNodeType.VariableDeclarationGroup) {
            node.declarations.forEach(collectStatement);
            return;
        }
        if (EXECUTABLE_STATEMENT_TYPES.has(node.type) && node.loc?.line) {
            lines.add(node.loc.line);
        }
        switch (node.type) {
            case ASTNodeType.IfStatement:
                collectStatement(node.consequent);
                collectStatement(node.alternate);
                break;
            case ASTNodeType.WhileStatement:
                collectStatement(node.body);
                collectStatement(node.update);
                break;
            case ASTNodeType.DoWhileStatement:
            case ASTNodeType.SynchronizedStatement:
            case ASTNodeType.ForEachStatement:
                collectStatement(node.body);
                break;
            case ASTNodeType.SwitchStatement:
                for (const switchCase of node.cases || []) {
                    for (const statement of switchCase.statements || []) {
                        collectStatement(statement);
                    }
                }
                break;
            case ASTNodeType.TryStatement:
                collectStatement(node.block);
                for (const handler of node.handlers || []) {
                    collectStatement(handler.body);
                }
                collectStatement(node.finalizer);
                break;
        }
    };
    const collectClass = (declaration: ClassLikeDeclaration): void => {
        for (const method of declaration.methods || []) {
            collectStatement(method.body);
        }
        for (const constructor of declaration.constructors || []) {
            collectStatement(constructor.body);
        }
        for (const initializer of declaration.initializerBlocks || []) {
            collectStatement(initializer.body);
        }
        for (const nestedClass of declaration.nestedClasses || []) {
            collectClass(nestedClass);
        }
    };

    for (const fn of ast.functions || []) {
        collectStatement(fn.body);
    }
    for (const declaration of ast.classes || []) {
        collectClass(declaration);
    }
    return [...lines].sort((left, right) => left - right);
}

export function findExecutableLineAtOrAfter(requestedLine: number, executableLines: number[]): number | null {
    return executableLines.find(line => line >= requestedLine) ?? null;
}

class Parser {
    errors: HamsterLanguageError[] | null;
    tokens: Token[];
    current: number;
    breakableDepth: number;
    loopDepth: number;
    options: { requireMain: boolean; compatibility: boolean; strict: boolean };

    constructor(source: string, options: ParseOptions = {}) {
        this.errors = Array.isArray(options.errors) ? options.errors : null;
        this.tokens = new HamsterLexer(source).tokenize(this.errors);
        this.current = 0;
        this.breakableDepth = 0;
        this.loopDepth = 0;
        this.options = {
            requireMain: options.requireMain !== undefined ? options.requireMain : true,
            compatibility: options.compatibility === true,
            strict: options.strict === true,
        };
    }

    parseProgram(): Program {
        if (this.options.compatibility) {
            return this.parseCompatibilityProgram();
        }
        if (this.isAtEnd()) {
            if (this.options.requireMain) {
                throw new HamsterParserError('Program must define void main()', this.peek());
            }
            return { type: ASTNodeType.Program, functions: [], globals: [], classes: [] };
        }
        const functions: FunctionDeclaration[] = [];
        const globals: VariableDeclaration[] = [];
        // Parse global variable declarations before main()
        while (!this.isAtEnd() && this.isTypeKeywordAhead() && !this.isFunctionAhead()) {
            globals.push(...declarationsOf(this.parseVariableDeclaration()));
        }
        if (this.isAtEnd()) {
            if (this.options.requireMain) {
                throw new HamsterParserError('Program must define void main()', this.peek());
            }
            return { type: ASTNodeType.Program, functions, globals, classes: [] };
        }
        functions.push(this.parseFunction(this.options.requireMain));
        while (!this.isAtEnd()) {
            functions.push(this.parseFunction(false));
        }
        return { type: ASTNodeType.Program, functions, globals, classes: [] };
    }

    parseCompatibilityProgram(): Program {
        const functions: FunctionDeclaration[] = [];
        const globals: VariableDeclaration[] = [];
        const classes: ClassLikeDeclaration[] = [];
        while (!this.isAtEnd()) {
            try {
                if (this.checkKeyword('package') || this.checkKeyword('import')) {
                    this.skipUntilSymbol(';');
                    continue;
                }
                if (this.isClassLikeDeclarationAhead()) {
                    const declaration = this.parseClassLikeDeclaration();
                    classes.push(declaration);
                    functions.push(...collectClassMethods(declaration));
                    continue;
                }
                if (this.isEnumDeclarationAt(this.current)) {
                    classes.push(this.parseEnumDeclaration());
                    continue;
                }
                const fn = this.tryParseFunction(true);
                if (fn) {
                    functions.push(fn);
                    continue;
                }
                const varDecl = this.tryParseGlobalVariable();
                if (varDecl) {
                    globals.push(...declarationsOf(varDecl));
                    continue;
                }
                if (this.options.strict) {
                    functions.push(this.parseFunction(false));
                    continue;
                }
                this.advance();
            } catch (error) {
                if (!this.captureError(error)) {
                    throw error;
                }
                this.synchronizeTopLevel();
            }
        }
        if (this.options.requireMain &&
            !functions.some(fn => fn.name === 'main' && fn.returnType === 'void' && fn.body)) {
            throw new HamsterParserError('Program must define void main()', this.peek());
        }
        return { type: ASTNodeType.Program, functions, globals, classes };
    }

    isClassLikeDeclarationAhead(): boolean {
        let idx = this.current;
        while (this.isModifierToken(this.tokens[idx])) {
            idx += 1;
        }
        const token = this.tokens[idx];
        return token?.type === TokenType.KEYWORD &&
            (token.value === 'class' || token.value === 'interface');
    }

    parseClassLikeDeclaration(leadingModifiers: string[] | null = null): ClassLikeDeclaration {
        const modifiers = leadingModifiers || this.parseModifiers();
        const kindToken = this.advance();
        const nameToken = this.consumeIdentifier(`Expected ${kindToken.value} name`);
        const typeParameters = this.parseTypeParameters();
        const isInterface = kindToken.value === 'interface';
        let superClass: string | null = null;
        const interfaces: string[] = [];

        if (this.matchKeyword('extends')) {
            if (isInterface) {
                do {
                    interfaces.push(simpleTypeName(this.consumeQualifiedName('Expected interface name after extends')));
                } while (this.matchSymbol(','));
            } else {
                superClass = simpleTypeName(this.consumeQualifiedName('Expected superclass name after extends'));
            }
        }
        if (!isInterface && this.matchKeyword('implements')) {
            do {
                interfaces.push(simpleTypeName(this.consumeQualifiedName('Expected interface name after implements')));
            } while (this.matchSymbol(','));
        }

        this.consumeSymbol('{', `Expected { to start ${kindToken.value} body`);
        const fields: FieldDeclaration[] = [];
        const constructors: ConstructorDeclaration[] = [];
        const methods: FunctionDeclaration[] = [];
        const nestedClasses: ClassLikeDeclaration[] = [];
        const initializerBlocks: InitializerBlock[] = [];
        let initializationOrder = 0;
        while (!this.checkSymbol('}') && !this.isAtEnd()) {
            if (this.matchSymbol(';')) {
                continue;
            }
            if (this.isEnumDeclarationAt(this.current)) {
                nestedClasses.push(this.parseEnumDeclaration());
                continue;
            }
            const memberModifiers = this.parseModifiers();
            if (this.checkSymbol('{')) {
                if (memberModifiers.some(modifier => modifier !== 'static')) {
                    throw new HamsterParserError('Initializer blocks may only be static', this.peek());
                }
                initializerBlocks.push({
                    body: this.parseBlock(),
                    isStatic: memberModifiers.includes('static'),
                    order: initializationOrder++,
                });
                continue;
            }
            if (this.checkKeyword('class') || this.checkKeyword('interface')) {
                nestedClasses.push(this.parseClassLikeDeclaration(memberModifiers));
                continue;
            }
            if (!isInterface && this.checkToken(TokenType.IDENTIFIER) &&
                this.peek().value === nameToken.value && this.checkNextSymbol('(')) {
                constructors.push(this.parseConstructor(nameToken.value, memberModifiers));
                continue;
            }
            const methodTypeParameters = this.parseTypeParameters();
            const typeToken = this.consumeTypeName(true);
            while (this.matchSymbol('[')) {
                this.consumeSymbol(']', 'Expected ] after [ in member type');
            }
            const memberName = this.consumeIdentifier('Expected member name');
            if (this.checkSymbol('(')) {
                methods.push(this.parseMethodRest(
                    memberName,
                    typeToken.value,
                    memberModifiers,
                    nameToken.value,
                    isInterface,
                    methodTypeParameters
                ));
                continue;
            }
            if (methodTypeParameters.length > 0) {
                throw new HamsterParserError('Type parameters are only allowed on methods', memberName);
            }
            if (typeToken.value === 'void') {
                throw new HamsterParserError('Fields cannot have type void', typeToken);
            }
            const declarations = this.parseFieldRest(memberName, typeToken.value, memberModifiers);
            for (const field of declarations) {
                field.order = initializationOrder++;
                fields.push(field);
            }
        }
        this.consumeSymbol('}', `Expected } to close ${kindToken.value} body`);

        return {
            type: isInterface ? ASTNodeType.InterfaceDecl : ASTNodeType.ClassDecl,
            name: nameToken.value,
            typeParameters,
            superClass,
            interfaces,
            modifiers,
            fields,
            constructors,
            methods,
            nestedClasses,
            initializerBlocks,
            loc: locationFrom(kindToken),
        };
    }

    parseConstructor(className: string, modifiers: string[]): ConstructorDeclaration {
        const nameToken = this.consumeIdentifier('Expected constructor name');
        const parameters = this.parseParameterList();
        this.parseThrowsClause();
        const body = this.parseBlock();
        return {
            type: ASTNodeType.ConstructorDecl,
            name: className,
            parameters,
            body,
            modifiers,
            loc: locationFrom(nameToken),
        };
    }

    parseMethodRest(
        nameToken: TextToken,
        returnType: string,
        modifiers: string[],
        owner: string,
        allowAbstract: boolean,
        typeParameters: string[] = []
    ): FunctionDeclaration {
        const parameters = this.parseParameterList();
        this.parseThrowsClause();
        let body = null;
        if (this.matchSymbol(';')) {
            if (!allowAbstract && !modifiers.includes('abstract')) {
                throw new HamsterParserError('Expected method body', this.previous());
            }
        } else {
            body = this.parseBlock();
        }
        return {
            type: ASTNodeType.FunctionDecl,
            name: nameToken.value,
            returnType,
            typeParameters,
            parameters,
            body,
            modifiers,
            owner,
            loc: locationFrom(nameToken),
        };
    }

    parseFieldRest(nameToken: TextToken, varType: string, modifiers: string[]): FieldDeclaration[] {
        const fields: FieldDeclaration[] = [];
        let currentName = nameToken;
        do {
            while (this.matchSymbol('[')) {
                this.consumeSymbol(']', 'Expected ] after [ in field declarator');
            }
            let initializer: VariableInitializer | null = null;
            if (this.matchOperator('=')) {
                initializer = this.parseVariableInitializer();
            }
            fields.push({
                type: ASTNodeType.FieldDecl,
                varType,
                name: currentName.value,
                initializer,
                modifiers,
                loc: locationFrom(currentName),
            });
            if (!this.matchSymbol(',')) {
                break;
            }
            currentName = this.consumeIdentifier('Expected field name after comma');
        } while (true);
        this.consumeSymbol(';', 'Expected ; after field declaration');
        return fields;
    }

    parseParameterList(): Parameter[] {
        this.consumeSymbol('(', 'Expected ( before parameter list');
        const parameters = this.parseParameters();
        this.consumeSymbol(')', 'Expected ) after parameter list');
        return parameters;
    }

    /** Comma-separated parameters up to (not including) `)`; only the last may be varargs. */
    parseParameters(): Parameter[] {
        const parameters: Parameter[] = [];
        if (this.checkSymbol(')')) return parameters;
        do {
            const parameterToken = this.peek();
            const parameter = this.parseParameter();
            if (parameters.some(previous => previous.isVarargs)) {
                throw new HamsterParserError('Varargs parameter must be last', parameterToken);
            }
            parameters.push(parameter);
        } while (this.matchSymbol(','));
        return parameters;
    }

    /** `...` after a parameter type marks a varargs parameter (`int... values`). */
    matchVarargsEllipsis(): boolean {
        if (!(this.checkSymbol('.') && this.checkNextSymbol('.'))) return false;
        this.advance();
        this.advance();
        this.consumeSymbol('.', 'Expected ... in varargs parameter');
        return true;
    }

    parseThrowsClause(): void {
        if (!this.matchKeyword('throws')) {
            return;
        }
        do {
            this.consumeQualifiedName('Expected exception type after throws');
        } while (this.matchSymbol(','));
    }

    parseFunction(requireMain: boolean): FunctionDeclaration {
        this.skipModifiers();
        const typeParameters = this.parseTypeParameters();
        const returnToken = this.consumeTypeName(true);
        const nameToken = this.consumeIdentifier('Expected function name');
        if (requireMain) {
            if (returnToken.value !== 'void' || nameToken.value !== 'main') {
                throw new HamsterParserError('First function must be void main()', nameToken);
            }
        }
        this.consumeSymbol('(', 'Expected ( after function name');
        const parameters = this.parseParameters();
        this.consumeSymbol(')', 'Expected ) after parameter list');
        const body = this.parseBlock();
        return {
            type: ASTNodeType.FunctionDecl,
            name: nameToken.value,
            returnType: returnToken.value,
            typeParameters,
            parameters,
            body,
            loc: locationFrom(nameToken),
        };
    }

    parseParameter(): Parameter {
        this.skipModifiers();
        const typeToken = this.consumeTypeName(false);

        // Accept both `Type[] name` and `Type name[]` parameter forms.
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in parameter type');
        }
        const isVarargs = this.matchVarargsEllipsis();

        const nameToken = this.consumeIdentifier('Expected parameter name');
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in parameter type');
        }
        return {
            type: ASTNodeType.Parameter,
            name: nameToken.value,
            paramType: typeToken.value,
            isVarargs,
            loc: locationFrom(nameToken),
        };
    }

    parseBlock(): BlockStatement {
        const lbrace = this.consumeSymbol('{', 'Expected { to start block');
        const statements: Statement[] = [];
        while (!this.checkSymbol('}') && !this.isAtEnd()) {
            try {
                statements.push(this.parseStatement());
            } catch (error) {
                if (!this.captureError(error)) {
                    throw error;
                }
                this.synchronizeStatement();
            }
        }
        this.consumeSymbol('}', 'Expected } to close block');
        return {
            type: ASTNodeType.Block,
            statements,
            loc: locationFrom(lbrace),
        };
    }

    parseStatement(): Statement {
        if (this.matchSymbol(';')) {
            return {
                type: ASTNodeType.Block,
                statements: [],
                loc: locationFrom(this.previous()),
            };
        }
        if (this.checkSymbol('{')) {
            return this.parseBlock();
        }
        if (this.checkKeyword('if')) {
            return this.parseIfStatement();
        }
        if (this.checkKeyword('do')) {
            return this.parseDoWhileStatement();
        }
        if (this.checkKeyword('while')) {
            return this.parseWhileStatement();
        }
        if (this.checkKeyword('for')) {
            return this.parseForStatement();
        }
        if (this.checkKeyword('switch')) {
            return this.parseSwitchStatement();
        }
        if (this.checkKeyword('try')) {
            return this.parseTryStatement();
        }
        if (this.checkKeyword('throw')) {
            return this.parseThrowStatement();
        }
        if (this.checkKeyword('break')) {
            return this.parseBreakStatement();
        }
        if (this.checkKeyword('continue')) {
            return this.parseContinueStatement();
        }
        if (this.checkKeyword('return')) {
            return this.parseReturnStatement();
        }
        if (this.checkKeyword('synchronized') && this.checkNextSymbol('(')) {
            return this.parseSynchronizedStatement();
        }
        if (this.isTypeKeywordAhead()) {
            return this.parseVariableDeclaration();
        }
        if (this.isAssignmentAhead()) {
            return this.parseAssignmentStatement();
        }
        return this.parseExpressionStatement();
    }

    parseDoWhileStatement(): DoWhileStatement {
        const doToken = this.consumeKeyword('do', 'Expected do');
        const body = this.parseBreakableStatement();
        this.consumeKeyword('while', 'Expected while after do-body');
        this.consumeSymbol('(', 'Expected ( after while');
        const test = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after condition');
        this.consumeSymbol(';', 'Expected ; after do-while');
        return {
            type: ASTNodeType.DoWhileStatement,
            test,
            body,
            loc: locationFrom(doToken),
        };
    }

    parseIfStatement(): IfStatement {
        const ifToken = this.consumeKeyword('if', 'Expected if');
        this.consumeSymbol('(', 'Expected ( after if');
        const test = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after condition');
        const consequent = this.parseStatement();
        let alternate: Statement | null = null;
        if (this.matchKeyword('else')) {
            alternate = this.parseStatement();
        }
        return {
            type: ASTNodeType.IfStatement,
            test,
            consequent,
            alternate,
            loc: locationFrom(ifToken),
        };
    }

    parseWhileStatement(): WhileStatement {
        const whileToken = this.consumeKeyword('while', 'Expected while');
        this.consumeSymbol('(', 'Expected ( after while');
        const test = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after condition');
        const body = this.parseBreakableStatement();
        return {
            type: ASTNodeType.WhileStatement,
            test,
            body,
            loc: locationFrom(whileToken),
        };
    }

    parseReturnStatement(): ReturnStatement {
        const returnToken = this.consumeKeyword('return', 'Expected return');
        let argument: Expression | null = null;
        if (!this.checkSymbol(';')) {
            argument = this.parseExpression();
        }
        this.consumeSymbol(';', 'Expected ; after return');
        return {
            type: ASTNodeType.ReturnStatement,
            argument,
            loc: locationFrom(returnToken),
        };
    }

    parseSwitchStatement(): SwitchStatement {
        const switchToken = this.consumeKeyword('switch', 'Expected switch');
        this.consumeSymbol('(', 'Expected ( after switch');
        const discriminant = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after switch expression');
        this.consumeSymbol('{', 'Expected { to start switch');

        const cases: SwitchCase[] = [];
        let hasDefault = false;
        this.breakableDepth += 1;
        try {
            while (!this.checkSymbol('}') && !this.isAtEnd()) {
                let test: Expression | null = null;
                let clauseToken: Token;
                if (this.matchKeyword('case')) {
                    clauseToken = this.previous();
                    test = this.parseExpression();
                } else if (this.matchKeyword('default')) {
                    clauseToken = this.previous();
                    if (hasDefault) {
                        throw new HamsterParserError('Switch may only contain one default clause', clauseToken);
                    }
                    hasDefault = true;
                } else {
                    throw new HamsterParserError('Expected case or default in switch', this.peek());
                }
                this.consumeSymbol(':', 'Expected : after switch label');
                const statements: Statement[] = [];
                while (!this.checkKeyword('case') &&
                       !this.checkKeyword('default') &&
                       !this.checkSymbol('}') &&
                       !this.isAtEnd()) {
                    try {
                        statements.push(this.parseStatement());
                    } catch (error) {
                        if (!this.captureError(error)) {
                            throw error;
                        }
                        this.synchronizeStatement(true);
                    }
                }
                cases.push({
                    type: ASTNodeType.SwitchCase,
                    test,
                    statements,
                    loc: locationFrom(clauseToken),
                });
            }
        } finally {
            this.breakableDepth -= 1;
        }
        this.consumeSymbol('}', 'Expected } to close switch');
        return {
            type: ASTNodeType.SwitchStatement,
            discriminant,
            cases,
            loc: locationFrom(switchToken),
        };
    }

    parseTryStatement(): TryStatement {
        const tryToken = this.consumeKeyword('try', 'Expected try');
        const block = this.parseBlock();
        const handlers: CatchClause[] = [];
        while (this.checkKeyword('catch')) {
            handlers.push(this.parseCatchClause());
        }
        const finalizer = this.matchKeyword('finally') ? this.parseBlock() : null;
        if (handlers.length === 0 && !finalizer) {
            throw new HamsterParserError('Expected catch or finally after try block', tryToken);
        }
        return {
            type: ASTNodeType.TryStatement,
            block,
            handlers,
            finalizer,
            loc: locationFrom(tryToken),
        };
    }

    parseCatchClause(): CatchClause {
        const catchToken = this.consumeKeyword('catch', 'Expected catch');
        this.consumeSymbol('(', 'Expected ( after catch');
        this.parseModifiers();
        const typeToken = this.consumeTypeName(false);
        const parameter = this.consumeIdentifier('Expected catch parameter name');
        this.consumeSymbol(')', 'Expected ) after catch parameter');
        return {
            type: ASTNodeType.CatchClause,
            paramType: typeToken.value,
            paramName: parameter.value,
            body: this.parseBlock(),
            loc: locationFrom(catchToken),
        };
    }

    parseSynchronizedStatement(): SynchronizedStatement {
        const synchronizedToken = this.consumeKeyword('synchronized', 'Expected synchronized');
        this.consumeSymbol('(', 'Expected ( after synchronized');
        const lock = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after synchronized lock');
        return {
            type: ASTNodeType.SynchronizedStatement,
            lock,
            body: this.parseBlock(),
            loc: locationFrom(synchronizedToken),
        };
    }

    parseThrowStatement(): ThrowStatement {
        const throwToken = this.consumeKeyword('throw', 'Expected throw');
        const argument = this.parseExpression();
        this.consumeSymbol(';', 'Expected ; after throw');
        return {
            type: ASTNodeType.ThrowStatement,
            argument,
            loc: locationFrom(throwToken),
        };
    }

    parseBreakStatement(): BreakStatement {
        const breakToken = this.consumeKeyword('break', 'Expected break');
        if (this.breakableDepth === 0) {
            throw new HamsterParserError('break is only valid inside a loop or switch', breakToken);
        }
        this.consumeSymbol(';', 'Expected ; after break');
        return {
            type: ASTNodeType.BreakStatement,
            loc: locationFrom(breakToken),
        };
    }

    parseContinueStatement(): ContinueStatement {
        const continueToken = this.consumeKeyword('continue', 'Expected continue');
        if (this.loopDepth === 0) {
            throw new HamsterParserError('continue is only valid inside a loop', continueToken);
        }
        this.consumeSymbol(';', 'Expected ; after continue');
        return {
            type: ASTNodeType.ContinueStatement,
            loc: locationFrom(continueToken),
        };
    }

    /** Parses a loop body, where both `break` and `continue` are allowed. */
    parseBreakableStatement(): Statement {
        this.breakableDepth += 1;
        this.loopDepth += 1;
        try {
            return this.parseStatement();
        } finally {
            this.breakableDepth -= 1;
            this.loopDepth -= 1;
        }
    }

    parseForStatement(): BlockStatement | WhileStatement | ForEachStatement {
        const forToken = this.consumeKeyword('for', 'Expected for');
        this.consumeSymbol('(', 'Expected ( after for');

        let initializer: VariableDeclaration | VariableDeclarationGroup | AssignmentStatement | ExpressionStatement | null = null;
        if (!this.checkSymbol(';')) {
            if (this.isTypeKeywordAhead()) {
                const forEachHeader = this.tryParseForEachHeader();
                if (forEachHeader) {
                    return this.parseForEachRest(forToken, forEachHeader);
                }
                initializer = this.parseForVariableDeclaration();
            } else if (this.isAssignmentAhead()) {
                initializer = this.parseForAssignment();
            } else {
                const expr = this.parseExpression();
                initializer = {
                    type: ASTNodeType.ExpressionStmt,
                    expression: expr,
                    loc: expr.loc,
                };
            }
        }
        this.consumeSymbol(';', 'Expected ; after for-loop initializer');

        let test: Expression | null = null;
        if (!this.checkSymbol(';')) {
            test = this.parseExpression();
        }
        this.consumeSymbol(';', 'Expected ; after for-loop condition');

        let update: AssignmentStatement | ExpressionStatement | null = null;
        if (!this.checkSymbol(')')) {
            if (this.isAssignmentAhead()) {
                update = this.parseForAssignment();
            } else {
                const expr = this.parseExpression();
                update = {
                    type: ASTNodeType.ExpressionStmt,
                    expression: expr,
                    loc: expr.loc,
                };
            }
        }
        this.consumeSymbol(')', 'Expected ) after for-loop update');

        const body = this.parseBreakableStatement();

        // The update stays separate from the body so that `continue` still runs it.
        const whileNode: WhileStatement = {
            type: ASTNodeType.WhileStatement,
            test: test || {
                type: ASTNodeType.Literal,
                value: true,
                literalType: 'boolean',
                loc: locationFrom(forToken),
            },
            body,
            update,
            loc: locationFrom(forToken),
        };

        if (!initializer) {
            return whileNode;
        }

        return {
            type: ASTNodeType.Block,
            statements: [initializer, whileNode],
            loc: locationFrom(forToken),
        };
    }

    parseForVariableDeclaration(): VariableDeclaration | VariableDeclarationGroup {
        this.skipModifiers();
        const typeToken = this.consumeTypeName(false);
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in variable type');
        }
        const nameToken = this.consumeIdentifier('Expected variable name');
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in variable name declarator');
        }
        return this.parseVariableDeclarators(typeToken, nameToken);
    }

    /** `Type name :` after `for (`; consumes it and returns the header, or rolls back and returns null. */
    tryParseForEachHeader(): ForEachHeader | null {
        const checkpoint = this.current;
        this.skipModifiers();
        const typeToken = this.consumeTypeName(false);
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in variable type');
        }
        const nameToken = this.consumeIdentifier('Expected variable name');
        if (this.matchSymbol(':')) {
            return { typeToken, nameToken };
        }
        this.current = checkpoint;
        return null;
    }

    parseForEachRest(forToken: Token, { typeToken, nameToken }: ForEachHeader): ForEachStatement {
        const iterable = this.parseExpression();
        this.consumeSymbol(')', 'Expected ) after for-each expression');
        return {
            type: ASTNodeType.ForEachStatement,
            varType: typeToken.value,
            name: nameToken.value,
            iterable,
            body: this.parseBreakableStatement(),
            loc: locationFrom(forToken),
        };
    }

    /**
     * Declarators after the type, starting at the first name: `a = 1, b[] = { 2 }`.
     * One declarator yields a VariableDeclaration; several yield a
     * VariableDeclarationGroup, whose declarations run in order in the current scope.
     */
    parseVariableDeclarators(
        typeToken: TextToken,
        firstNameToken: TextToken
    ): VariableDeclaration | VariableDeclarationGroup {
        const declarations: VariableDeclaration[] = [];
        let nameToken = firstNameToken;
        while (true) {
            while (this.matchSymbol('[')) {
                this.consumeSymbol(']', 'Expected ] after [ in variable name declarator');
            }
            const initializer = this.matchOperator('=') ? this.parseVariableInitializer() : null;
            declarations.push({
                type: ASTNodeType.VariableDecl,
                varType: typeToken.value,
                name: nameToken.value,
                initializer,
                loc: locationFrom(nameToken),
            });
            if (!this.matchSymbol(',')) break;
            nameToken = this.consumeIdentifier('Expected variable name after comma');
        }
        if (declarations.length === 1) return declarations[0];
        return {
            type: ASTNodeType.VariableDeclarationGroup,
            declarations,
            loc: declarations[0].loc,
        };
    }

    parseForAssignment(): AssignmentStatement {
        const target = this.parseAssignableExpression();
        const operator = this.consumeAssignmentOperator();
        const value = this.parseExpression();
        return {
            type: ASTNodeType.Assignment,
            name: target.type === ASTNodeType.Identifier ? target.name : null,
            target,
            operator: operator.value,
            value,
            loc: target.loc,
        };
    }

    parseVariableDeclaration(): VariableDeclaration | VariableDeclarationGroup {
        this.skipModifiers();
        const typeToken = this.consumeTypeName(false);
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in variable type');
        }
        const nameToken = this.consumeIdentifier('Expected variable name');
        const declaration = this.parseVariableDeclarators(typeToken, nameToken);
        this.consumeSymbol(';', 'Expected ; after variable declaration');
        return declaration;
    }

    parseAssignmentStatement(): AssignmentStatement {
        const target = this.parseAssignableExpression();
        const operator = this.consumeAssignmentOperator();
        const value = this.parseExpression();
        this.consumeSymbol(';', 'Expected ; after assignment');
        return {
            type: ASTNodeType.Assignment,
            name: target.type === ASTNodeType.Identifier ? target.name : null,
            target,
            operator: operator.value,
            value,
            loc: target.loc,
        };
    }

    consumeAssignmentOperator(): TextToken {
        if (this.matchOperator('=') || this.matchOperator('+=') || this.matchOperator('-=')) {
            return this.previous() as TextToken;
        }
        throw new HamsterParserError('Expected =, +=, or -= in assignment', this.peek());
    }

    parseExpressionStatement(): ExpressionStatement {
        const expr = this.parseExpression();
        this.consumeSymbol(';', 'Expected ; after expression');
        return {
            type: ASTNodeType.ExpressionStmt,
            expression: expr,
            loc: expr.loc,
        };
    }

    parseExpression(): Expression {
        return this.parseConditional();
    }

    parseConditional(): Expression {
        const test = this.parseLogicalOr();
        if (!this.matchSymbol('?')) {
            return test;
        }
        const consequent = this.parseExpression();
        this.consumeSymbol(':', 'Expected : in conditional expression');
        const alternate = this.parseExpression();
        return {
            type: ASTNodeType.ConditionalExpression,
            test,
            consequent,
            alternate,
            loc: test.loc,
        };
    }

    parseLogicalOr(): Expression {
        let expr = this.parseLogicalAnd();
        while (this.matchOperator('||')) {
            const operator = this.previous() as TextToken;
            const right = this.parseLogicalAnd();
            expr = makeBinary(operator, expr, right);
        }
        return expr;
    }

    parseLogicalAnd(): Expression {
        let expr = this.parseEquality();
        while (this.matchOperator('&&')) {
            const operator = this.previous() as TextToken;
            const right = this.parseEquality();
            expr = makeBinary(operator, expr, right);
        }
        return expr;
    }

    parseEquality(): Expression {
        let expr = this.parseRelational();
        while (this.matchOperator('==') || this.matchOperator('!=')) {
            const operator = this.previous() as TextToken;
            const right = this.parseRelational();
            expr = makeBinary(operator, expr, right);
        }
        return expr;
    }

    parseRelational(): Expression {
        let expr = this.parseAdditive();
        while (true) {
            if (this.matchKeyword('instanceof')) {
                expr = this.parseInstanceofRest(expr, this.previous());
                continue;
            }
            if (this.matchOperator('<') || this.matchOperator('>') ||
                this.matchOperator('<=') || this.matchOperator('>=')) {
                const operator = this.previous() as TextToken;
                const right = this.parseAdditive();
                expr = makeBinary(operator, expr, right);
                continue;
            }
            return expr;
        }
    }

    parseInstanceofRest(argument: Expression, instanceofToken: Token): InstanceofExpression {
        let targetType: string;
        if (this.isPrimitiveTypeKeywordAhead()) {
            const primitiveToken = this.advance() as TextToken;
            if (!this.checkSymbol('[')) {
                throw new HamsterParserError('instanceof requires a reference type', primitiveToken);
            }
            targetType = primitiveToken.value;
        } else {
            targetType = this.consumeQualifiedName('Expected type name after instanceof');
        }
        let arrayDimensions = 0;
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in instanceof type');
            arrayDimensions += 1;
        }
        return {
            type: ASTNodeType.InstanceofExpression,
            argument,
            targetType,
            arrayDimensions,
            loc: locationFrom(instanceofToken),
        };
    }

    parseAdditive(): Expression {
        let expr = this.parseMultiplicative();
        while (this.matchOperator('+') || this.matchOperator('-')) {
            const operator = this.previous() as TextToken;
            const right = this.parseMultiplicative();
            expr = makeBinary(operator, expr, right);
        }
        return expr;
    }

    parseMultiplicative(): Expression {
        let expr = this.parseUnary();
        while (this.matchOperator('*') || this.matchOperator('/') || this.matchOperator('%')) {
            const operator = this.previous() as TextToken;
            const right = this.parseUnary();
            expr = makeBinary(operator, expr, right);
        }
        return expr;
    }

    parseUnary(): Expression {
        if (this.matchOperator('++') || this.matchOperator('--')) {
            const operator = this.previous() as TextToken;
            const argument = this.parseUnary();
            this.ensureAssignableUpdateTarget(argument, operator);
            return {
                type: ASTNodeType.PrefixExpression,
                operator: operator.value,
                argument,
                loc: locationFrom(operator),
            };
        }
        if (this.isCastAhead()) {
            return this.parseCastExpression();
        }
        if (this.matchOperator('!') || this.matchOperator('-')) {
            const operator = this.previous() as TextToken;
            const argument = this.parseUnary();
            return {
                type: ASTNodeType.UnaryExpression,
                operator: operator.value,
                argument,
                loc: locationFrom(operator),
            };
        }
        return this.parsePostfix();
    }

    parsePostfix(): Expression {
        let expr = this.parsePrimary();
        while (true) {
            if (this.matchSymbol('(')) {
                const args: Expression[] = [];
                if (!this.checkSymbol(')')) {
                    do {
                        args.push(this.parseExpression());
                    } while (this.matchSymbol(','));
                }
                this.consumeSymbol(')', 'Expected ) to close argument list');
                expr = {
                    type: ASTNodeType.CallExpression,
                    callee: expr,
                    arguments: args,
                    loc: expr.loc,
                };
                continue;
            }
            if (this.matchSymbol('.')) {
                if (this.matchKeyword('class')) {
                    expr = this.makeClassLiteral(expr, this.previous());
                    continue;
                }
                const property = this.consumeIdentifier('Expected member name after .');
                expr = {
                    type: ASTNodeType.MemberExpression,
                    object: expr,
                    property: property.value,
                    loc: expr.loc,
                };
                continue;
            }
            if (this.matchSymbol('[')) {
                const index = this.parseExpression();
                this.consumeSymbol(']', 'Expected ] after index expression');
                expr = {
                    type: ASTNodeType.IndexExpression,
                    object: expr,
                    index,
                    loc: expr.loc,
                };
                continue;
            }
            break;
        }
        if (this.matchOperator('++') || this.matchOperator('--')) {
            const operator = this.previous() as TextToken;
            this.ensureAssignableUpdateTarget(expr, operator);
            expr = {
                type: ASTNodeType.PostfixExpression,
                operator: operator.value,
                argument: expr,
                loc: locationFrom(operator),
            };
        }
        return expr;
    }

    parseArrayCreationRest(newToken: Token, elementTypeToken: TextToken): NewExpression {
        if (!this.checkSymbol('[')) {
            throw new HamsterParserError(
                `Expected array dimension after new ${elementTypeToken.value}`,
                this.peek()
            );
        }
        const callee: Identifier = {
            type: ASTNodeType.Identifier,
            name: elementTypeToken.value,
            loc: locationFrom(elementTypeToken),
        };
        return this.parseArrayDimensionsRest(newToken, callee);
    }

    parseArrayDimensionsRest(newToken: Token, callee: Identifier | MemberExpression): NewExpression {
        const dimensions: (Expression | null)[] = [];
        while (this.matchSymbol('[')) {
            dimensions.push(this.checkSymbol(']') ? null : this.parseExpression());
            this.consumeSymbol(']', 'Expected ] after array dimension');
        }
        let initializer: ArrayInitializer | null = null;
        if (this.checkSymbol('{')) {
            if (dimensions.some(dimension => dimension !== null)) {
                throw new HamsterParserError('Array initializer not allowed with explicit dimensions', this.peek());
            }
            initializer = this.parseArrayInitializer();
        }
        return {
            type: ASTNodeType.NewExpression,
            callee,
            arguments: [],
            dimensions,
            initializer,
            loc: locationFrom(newToken),
        };
    }

    parseVariableInitializer(): VariableInitializer {
        return this.checkSymbol('{') ? this.parseArrayInitializer() : this.parseExpression();
    }

    /** `{ a, { b, c }, }`: Java allows a trailing comma and an empty initializer. */
    parseArrayInitializer(): ArrayInitializer {
        const lbrace = this.consumeSymbol('{', 'Expected { to start array initializer');
        const elements: VariableInitializer[] = [];
        while (!this.checkSymbol('}') && !this.isAtEnd()) {
            elements.push(this.parseVariableInitializer());
            if (!this.matchSymbol(',')) break;
        }
        this.consumeSymbol('}', 'Expected } to close array initializer');
        return {
            type: ASTNodeType.ArrayInitializer,
            elements,
            loc: locationFrom(lbrace),
        };
    }

    /**
     * Detects `(Type) operand` without consuming tokens. Primitive casts are
     * unambiguous; for `(Name) ...` Java only treats it as a cast when the
     * next token can start an operand that isn't `+`/`-`, otherwise
     * `(a) + b` would be misread as casting `+b` to type `a`.
     */
    isCastAhead(): boolean {
        if (!this.checkSymbol('(')) return false;
        let idx = this.current + 1;
        const firstToken = this.tokens[idx];
        const isPrimitiveCast = isPrimitiveTypeToken(firstToken);
        if (isPrimitiveCast) {
            idx += 1;
        } else if (firstToken?.type === TokenType.IDENTIFIER) {
            idx += 1;
            while (isSymbolToken(this.tokens[idx], '.') &&
                   this.tokens[idx + 1]?.type === TokenType.IDENTIFIER) {
                idx += 2;
            }
            idx = this.indexAfterTypeArguments(idx);
        } else {
            return false;
        }
        while (isSymbolToken(this.tokens[idx], '[') && isSymbolToken(this.tokens[idx + 1], ']')) {
            idx += 2;
        }
        if (!isSymbolToken(this.tokens[idx], ')')) return false;
        return isPrimitiveCast || canStartReferenceCastOperand(this.tokens[idx + 1]);
    }

    parseCastExpression(): CastExpression {
        const lparen = this.consumeSymbol('(', 'Expected ( to start cast');
        let targetType = (this.advance() as TextToken).value;
        while (this.matchSymbol('.')) {
            targetType += '.' + this.consumeIdentifier('Expected type name after .').value;
        }
        this.skipTypeArguments();
        let arrayDimensions = 0;
        while (this.matchSymbol('[')) {
            this.consumeSymbol(']', 'Expected ] after [ in cast type');
            arrayDimensions += 1;
        }
        this.consumeSymbol(')', 'Expected ) after cast type');
        return {
            type: ASTNodeType.CastExpression,
            targetType,
            arrayDimensions,
            argument: this.parseUnary(),
            loc: locationFrom(lparen),
        };
    }

    isPrimitiveTypeKeywordAhead(): boolean {
        return isPrimitiveTypeToken(this.peek());
    }

    /**
     * Returns the index just past a balanced `<…>` type-argument list starting
     * at `index`, or -1 if the tokens there are not one. Only type tokens may
     * appear inside, so a comparison such as `a < b)` is never mistaken for
     * type arguments. The lexer has no shift operators, so `>>` closing two
     * levels arrives as two `>` tokens. The empty diamond `<>` is only valid
     * after `new`.
     */
    scanTypeArgumentsEnd(index: number, allowsDiamond = false): number {
        if (!isOperatorToken(this.tokens[index], '<')) return -1;
        if (isOperatorToken(this.tokens[index + 1], '>')) {
            return allowsDiamond ? index + 2 : -1;
        }
        let depth = 0;
        for (let idx = index; idx < this.tokens.length; idx++) {
            const token = this.tokens[idx];
            if (isOperatorToken(token, '<')) {
                if (isOperatorToken(this.tokens[idx + 1], '>')) return -1;
                depth += 1;
            } else if (isOperatorToken(token, '>')) {
                depth -= 1;
                if (depth === 0) return idx + 1;
            } else if (!isTypeArgumentToken(token)) {
                return -1;
            }
        }
        return -1;
    }

    /** Index after optional type arguments at `index`; `index` itself when there are none. */
    indexAfterTypeArguments(index: number): number {
        const end = this.scanTypeArgumentsEnd(index);
        return end >= 0 ? end : index;
    }

    /** Consumes type arguments if present; they are erased (research D2). */
    skipTypeArguments(allowsDiamond = false): boolean {
        const end = this.scanTypeArgumentsEnd(this.current, allowsDiamond);
        if (end < 0) return false;
        this.current = end;
        return true;
    }

    /** Parses `<T, U extends Bound>` if present and returns the declared names (empty when not generic). */
    parseTypeParameters(): string[] {
        if (!this.matchOperator('<')) return [];
        const names: string[] = [];
        do {
            names.push(this.consumeIdentifier('Expected type parameter name').value);
            if (this.matchKeyword('extends')) {
                this.consumeTypeName(false);
                while (this.matchSymbol('[')) {
                    this.consumeSymbol(']', 'Expected ] after [ in type parameter bound');
                }
            }
        } while (this.matchSymbol(','));
        this.consumeOperator('>', 'Expected > to close type parameters');
        return names;
    }

    /** `Name.class` / `pkg.Name.class`, resolved by simple name like other type references. */
    makeClassLiteral(typeExpression: Expression, classToken: Token): ClassLiteral {
        const qualifiedName = qualifiedNameOf(typeExpression);
        if (!qualifiedName) {
            throw new HamsterParserError('Expected type name before .class', classToken);
        }
        return {
            type: ASTNodeType.ClassLiteral,
            typeName: simpleTypeName(qualifiedName),
            loc: typeExpression.loc,
        };
    }

    ensureAssignableUpdateTarget(argument: Expression, operator: TextToken): asserts argument is UpdateTarget {
        if (argument.type === ASTNodeType.Identifier ||
            argument.type === ASTNodeType.MemberExpression ||
            argument.type === ASTNodeType.IndexExpression) {
            return;
        }
        throw new HamsterParserError(
            `Operator ${operator.value} requires an assignable target`,
            operator
        );
    }

    parsePrimary(): Expression {
        if (this.matchToken(TokenType.INTEGER)) {
            const token = this.previous();
            return {
                type: ASTNodeType.Literal,
                value: Number(token.value),
                literalType: 'int',
                loc: locationFrom(token),
            };
        }
        if (this.matchToken(TokenType.BOOLEAN)) {
            const token = this.previous();
            return {
                type: ASTNodeType.Literal,
                value: token.value as boolean,
                literalType: 'boolean',
                loc: locationFrom(token),
            };
        }
        if (this.matchToken(TokenType.STRING)) {
            const token = this.previous() as TextToken;
            return {
                type: ASTNodeType.Literal,
                value: token.value,
                literalType: 'string',
                loc: locationFrom(token),
            };
        }
        if (this.matchToken(TokenType.CHAR)) {
            const token = this.previous() as TextToken;
            return {
                type: ASTNodeType.Literal,
                value: token.value,
                literalType: 'char',
                loc: locationFrom(token),
            };
        }
        if (this.matchToken(TokenType.NULL)) {
            const token = this.previous();
            return {
                type: ASTNodeType.Literal,
                value: null,
                literalType: 'null',
                loc: locationFrom(token),
            };
        }
        if (this.matchKeyword('this')) {
            const token = this.previous();
            return {
                type: ASTNodeType.ThisExpression,
                loc: locationFrom(token),
            };
        }
        if (this.matchKeyword('super')) {
            const token = this.previous();
            return {
                type: ASTNodeType.SuperExpression,
                loc: locationFrom(token),
            };
        }
        if (this.matchKeyword('new')) {
            const newToken = this.previous();
            if (this.isPrimitiveTypeKeywordAhead()) {
                return this.parseArrayCreationRest(newToken, this.advance() as TextToken);
            }
            const ctorName = this.consumeIdentifier('Expected constructor/type name after new');
            let callee: Identifier | MemberExpression = {
                type: ASTNodeType.Identifier,
                name: ctorName.value,
                loc: locationFrom(ctorName),
            };
            while (this.matchSymbol('.')) {
                const member = this.consumeIdentifier('Expected member name after .');
                callee = {
                    type: ASTNodeType.MemberExpression,
                    object: callee,
                    property: member.value,
                    loc: callee.loc,
                };
            }
            this.skipTypeArguments(true);

            if (this.matchSymbol('(')) {
                const args: Expression[] = [];
                if (!this.checkSymbol(')')) {
                    do {
                        args.push(this.parseExpression());
                    } while (this.matchSymbol(','));
                }
                this.consumeSymbol(')', 'Expected ) after constructor arguments');
                return {
                    type: ASTNodeType.NewExpression,
                    callee,
                    arguments: args,
                    dimensions: [],
                    initializer: null,
                    loc: locationFrom(newToken),
                };
            }

            if (this.checkSymbol('[')) {
                return this.parseArrayDimensionsRest(newToken, callee);
            }

            throw new HamsterParserError('Expected constructor call or array dimension after new', this.peek());
        }
        if (this.matchToken(TokenType.IDENTIFIER)) {
            const identifier = this.previous() as TextToken;
            return {
                type: ASTNodeType.Identifier,
                name: identifier.value,
                loc: locationFrom(identifier),
            };
        }
        if (this.matchSymbol('(')) {
            const expr = this.parseExpression();
            this.consumeSymbol(')', 'Expected ) after expression');
            return expr;
        }
        throw new HamsterParserError('Unexpected token in expression', this.peek());
    }

    isAssignmentAhead(): boolean {
        if (!this.checkToken(TokenType.IDENTIFIER) &&
            !this.checkKeyword('this') &&
            !this.checkKeyword('super')) return false;
        let idx = this.current + 1;
        while (idx < this.tokens.length) {
            const token = this.tokens[idx];
            if (token.type === TokenType.SYMBOL && token.value === '.') {
                if (this.tokens[idx + 1]?.type !== TokenType.IDENTIFIER) return false;
                idx += 2;
                continue;
            }
            if (token.type === TokenType.SYMBOL && token.value === '[') {
                let depth = 1;
                idx += 1;
                while (idx < this.tokens.length && depth > 0) {
                    const t = this.tokens[idx];
                    if (t.type === TokenType.SYMBOL && t.value === '[') depth += 1;
                    if (t.type === TokenType.SYMBOL && t.value === ']') depth -= 1;
                    idx += 1;
                }
                if (depth !== 0) return false;
                continue;
            }
            return token.type === TokenType.OPERATOR &&
                (token.value === '=' || token.value === '+=' || token.value === '-=');
        }
        return false;
    }

    /** Whether a local variable declaration starts here, including `final int x` (the one modifier locals allow). */
    isTypeKeywordAhead(): boolean {
        let start = this.current;
        while (this.tokens[start]?.type === TokenType.KEYWORD && this.tokens[start].value === LOCAL_VARIABLE_MODIFIER) {
            start++;
        }
        const typeToken = this.tokens[start];
        if (typeToken?.type === TokenType.KEYWORD && (typeToken.value === 'int' || typeToken.value === 'boolean')) {
            return true;
        }
        if (typeToken?.type === TokenType.IDENTIFIER) {
            let idx = this.indexAfterTypeArguments(this.indexAfterQualifiedName(start));
            while (idx < this.tokens.length && this.tokens[idx]?.type === TokenType.SYMBOL && this.tokens[idx].value === '[') {
                if (this.tokens[idx + 1]?.type !== TokenType.SYMBOL || this.tokens[idx + 1]?.value !== ']') {
                    return false;
                }
                idx += 2;
            }
            if (this.tokens[idx]?.type === TokenType.IDENTIFIER) {
                return true;
            }
        }
        return false;
    }

    consumeTypeName(allowVoid: boolean): TextToken {
        if (allowVoid && this.checkKeyword('void')) {
            return this.advance() as TextToken;
        }
        if (this.checkKeyword('int') || this.checkKeyword('boolean')) {
            return this.advance() as TextToken;
        }
        if (this.checkToken(TokenType.IDENTIFIER)) {
            const typeToken = this.consumeQualifiedTypeName();
            this.skipTypeArguments();
            return typeToken;
        }
        throw new HamsterParserError('Expected type keyword', this.peek());
    }

    /**
     * `a.b.Type` in a type position: returns the last segment's token, so types
     * resolve by simple name (the class model has no packages).
     */
    consumeQualifiedTypeName(): TextToken {
        let typeToken = this.consumeIdentifier('Expected type name');
        while (this.checkSymbol('.') && this.peekNext()?.type === TokenType.IDENTIFIER) {
            this.advance();
            typeToken = this.advance() as TextToken;
        }
        return typeToken;
    }

    /** Index after `Name(.Name)*` starting at the identifier at `index`. */
    indexAfterQualifiedName(index: number): number {
        let idx = index + 1;
        while (isSymbolToken(this.tokens[idx], '.') && this.tokens[idx + 1]?.type === TokenType.IDENTIFIER) {
            idx += 2;
        }
        return idx;
    }

    parseAssignableExpression(): AssignmentTarget {
        let target: AssignmentTarget;
        if (this.matchKeyword('this')) {
            const token = this.previous();
            target = {
                type: ASTNodeType.ThisExpression,
                loc: locationFrom(token),
            };
        } else if (this.matchKeyword('super')) {
            const token = this.previous();
            target = {
                type: ASTNodeType.SuperExpression,
                loc: locationFrom(token),
            };
        } else {
            const identifier = this.consumeIdentifier('Expected assignment target');
            target = {
                type: ASTNodeType.Identifier,
                name: identifier.value,
                loc: locationFrom(identifier),
            };
        }

        while (true) {
            if (this.matchSymbol('.')) {
                const property = this.consumeIdentifier('Expected member name after .');
                target = {
                    type: ASTNodeType.MemberExpression,
                    object: target,
                    property: property.value,
                    loc: target.loc,
                };
                continue;
            }
            if (this.matchSymbol('[')) {
                const index = this.parseExpression();
                this.consumeSymbol(']', 'Expected ] after index expression');
                target = {
                    type: ASTNodeType.IndexExpression,
                    object: target,
                    index,
                    loc: target.loc,
                };
                continue;
            }
            break;
        }

        return target;
    }

    skipModifiers(): void {
        this.parseModifiers();
    }

    parseModifiers(): string[] {
        const modifiers: string[] = [];
        while (this.isModifierToken(this.peek())) {
            modifiers.push((this.advance() as TextToken).value);
        }
        return modifiers;
    }

    isModifierToken(token: Token | undefined): boolean {
        return token?.type === TokenType.KEYWORD && MODIFIER_KEYWORDS.has(token.value);
    }

    consumeQualifiedName(message: string): string {
        const first = this.consumeIdentifier(message);
        let name = first.value;
        while (this.matchSymbol('.')) {
            name += '.' + this.consumeIdentifier(message).value;
        }
        this.skipTypeArguments();
        return name;
    }

    checkNextSymbol(symbol: string): boolean {
        const token = this.tokens[this.current + 1];
        return token?.type === TokenType.SYMBOL && token.value === symbol;
    }

    tryParseGlobalVariable(): VariableDeclaration | VariableDeclarationGroup | null {
        const checkpoint = this.current;
        try {
            this.skipModifiers();
            if (!this.isTypeKeywordAhead()) {
                this.current = checkpoint;
                return null;
            }
            const typeToken = this.consumeTypeName(false);
            while (this.matchSymbol('[')) {
                this.consumeSymbol(']', 'Expected ] after [ in variable type');
            }
            const nameToken = this.consumeIdentifier('Expected variable name');
            // Must be followed by '=', ',', '[' or ';' — not '(' (that would be a function)
            if (this.checkSymbol('(')) {
                this.current = checkpoint;
                return null;
            }
            const declaration = this.parseVariableDeclarators(typeToken, nameToken);
            this.consumeSymbol(';', 'Expected ; after variable declaration');
            return declaration;
        } catch (error) {
            // Known gaps are definitive answers, not reasons to try another parse.
            if ((error as HamsterLanguageError | undefined)?.unsupportedConstruct) throw error;
            this.current = checkpoint;
            return null;
        }
    }

    /** `[modifiers] enum Name {` at `index`; `enum` is not a keyword in this lexer. */
    isEnumDeclarationAt(index: number): boolean {
        let idx = index;
        while (this.isModifierToken(this.tokens[idx])) {
            idx += 1;
        }
        const keyword = this.tokens[idx];
        return keyword?.type === TokenType.IDENTIFIER && keyword.value === 'enum' &&
            this.tokens[idx + 1]?.type === TokenType.IDENTIFIER &&
            isSymbolToken(this.tokens[idx + 2], '{');
    }

    /**
     * A constant-only enum (`enum Name { A, B, }`), represented as a class
     * declaration with `isEnum` so static access, `instanceof`, and nesting reuse
     * the class machinery. Constructors, constant bodies, and members are a
     * tagged known gap.
     */
    parseEnumDeclaration(): ClassDeclaration {
        const modifiers = this.parseModifiers();
        const enumToken = this.advance();
        const nameToken = this.consumeIdentifier('Expected enum name');
        this.consumeSymbol('{', 'Expected { to start enum body');
        const enumConstants: string[] = [];
        while (!this.checkSymbol('}') && !this.checkSymbol(';')) {
            const constantToken = this.consumeIdentifier('Expected enum constant name');
            if (this.checkSymbol('(') || this.checkSymbol('{')) {
                throw unsupportedConstructError(UnsupportedConstruct.EnumBody, this.peek());
            }
            enumConstants.push(constantToken.value);
            if (!this.matchSymbol(',')) break;
        }
        if (this.matchSymbol(';') && !this.checkSymbol('}')) {
            throw unsupportedConstructError(UnsupportedConstruct.EnumBody, this.peek());
        }
        this.consumeSymbol('}', 'Expected } to close enum body');
        return {
            type: ASTNodeType.ClassDecl,
            name: nameToken.value,
            isEnum: true,
            enumConstants,
            typeParameters: [],
            superClass: null,
            interfaces: [],
            modifiers,
            fields: [],
            constructors: [],
            methods: [],
            nestedClasses: [],
            initializerBlocks: [],
            loc: locationFrom(enumToken),
        };
    }

    isFunctionAhead(): boolean {
        let idx = this.current;
        while (this.isModifierToken(this.tokens[idx])) {
            idx++;
        }
        // skip method type parameters (`<T> void f()`)
        idx = this.indexAfterTypeArguments(idx);
        // skip return type
        const typeToken = this.tokens[idx];
        if (!typeToken) return false;
        if (typeToken.type === TokenType.KEYWORD && (typeToken.value === 'void' || typeToken.value === 'int' || typeToken.value === 'boolean')) {
            idx++;
        } else if (typeToken.type === TokenType.IDENTIFIER) {
            idx = this.indexAfterTypeArguments(this.indexAfterQualifiedName(idx));
        } else {
            return false;
        }
        // skip array brackets on type
        while (idx < this.tokens.length && this.tokens[idx]?.type === TokenType.SYMBOL && this.tokens[idx].value === '[') {
            if (this.tokens[idx + 1]?.type !== TokenType.SYMBOL || this.tokens[idx + 1]?.value !== ']') break;
            idx += 2;
        }
        // expect identifier (name)
        if (!this.tokens[idx] || this.tokens[idx].type !== TokenType.IDENTIFIER) return false;
        idx++;
        // expect '(' → it's a function
        return this.tokens[idx]?.type === TokenType.SYMBOL && this.tokens[idx].value === '(';
    }

    tryParseFunction(allowModifiers: boolean): FunctionDeclaration | null {
        const checkpoint = this.current;
        try {
            if (allowModifiers) {
                this.skipModifiers();
            }
            const typeParameters = this.parseTypeParameters();
            const returnType = this.consumeTypeName(true);
            const nameToken = this.consumeIdentifier('Expected function name');
            if (!this.checkSymbol('(')) {
                this.current = checkpoint;
                return null;
            }
            this.consumeSymbol('(', 'Expected ( after function name');
            const parameters = this.parseParameters();
            this.consumeSymbol(')', 'Expected ) after parameter list');
            const body = this.parseBlock();
            return {
                type: ASTNodeType.FunctionDecl,
                name: nameToken.value,
                returnType: returnType.value,
                typeParameters,
                parameters,
                body,
                loc: locationFrom(nameToken),
            };
        } catch (error) {
            // Known gaps are definitive answers, not reasons to try another parse.
            if ((error as HamsterLanguageError | undefined)?.unsupportedConstruct) throw error;
            this.current = checkpoint;
            return null;
        }
    }

    skipUntilSymbol(symbol: string): void {
        while (!this.isAtEnd() && !this.checkSymbol(symbol)) {
            this.advance();
        }
        if (this.matchSymbol(symbol)) {
            return;
        }
    }

    captureError(error: unknown): boolean {
        if (!this.errors || !(error instanceof HamsterParserError)) {
            return false;
        }
        if (!this.errors.some(existing => haveSameDiagnostic(existing, error))) {
            this.errors.push(error);
        }
        return true;
    }

    synchronizeStatement(stopsAtSwitchClause = false): void {
        let nestedBlockDepth = 0;
        while (!this.isAtEnd()) {
            if (nestedBlockDepth === 0) {
                if (this.checkSymbol('}')) {
                    return;
                }
                if (stopsAtSwitchClause &&
                    (this.checkKeyword('case') || this.checkKeyword('default'))) {
                    return;
                }
            }
            const token = this.advance();
            if (token.value === '{') {
                nestedBlockDepth += 1;
            } else if (token.value === '}') {
                nestedBlockDepth -= 1;
                if (nestedBlockDepth === 0) {
                    return;
                }
            } else if (token.value === ';' && nestedBlockDepth === 0) {
                return;
            }
        }
    }

    synchronizeTopLevel(): void {
        let nestedBlockDepth = 0;
        while (!this.isAtEnd()) {
            const token = this.advance();
            if (token.value === '{') {
                nestedBlockDepth += 1;
                continue;
            }
            if (token.value === '}') {
                if (nestedBlockDepth > 0) {
                    nestedBlockDepth -= 1;
                }
                if (nestedBlockDepth === 0) {
                    this.skipTopLevelSeparators();
                    return;
                }
                continue;
            }
            if (token.value === ';' && nestedBlockDepth === 0) {
                this.skipTopLevelSeparators();
                return;
            }
        }
    }

    skipTopLevelSeparators(): void {
        while (this.checkSymbol(';') || this.checkSymbol('}')) {
            this.advance();
        }
    }

    consumeIdentifier(message: string): TextToken {
        if (this.checkToken(TokenType.IDENTIFIER)) {
            return this.advance() as TextToken;
        }
        throw new HamsterParserError(message, this.peek());
    }

    consumeSymbol(symbol: string, message: string): TextToken {
        if (this.matchSymbol(symbol)) {
            return this.previous() as TextToken;
        }
        throw new HamsterParserError(message, this.peek());
    }

    consumeOperator(op: string, message: string): TextToken {
        if (this.matchOperator(op)) {
            return this.previous() as TextToken;
        }
        throw new HamsterParserError(message, this.peek());
    }

    consumeKeyword(value: string, message: string): TextToken {
        if (this.matchKeyword(value)) {
            return this.previous() as TextToken;
        }
        throw new HamsterParserError(message, this.peek());
    }

    matchKeyword(value: string): boolean {
        if (this.checkKeyword(value)) {
            this.advance();
            return true;
        }
        return false;
    }

    matchSymbol(symbol: string): boolean {
        if (this.checkSymbol(symbol)) {
            this.advance();
            return true;
        }
        return false;
    }

    matchOperator(value: string): boolean {
        if (this.checkOperator(value)) {
            this.advance();
            return true;
        }
        return false;
    }

    matchToken(type: TokenTypeName): boolean {
        if (this.checkToken(type)) {
            this.advance();
            return true;
        }
        return false;
    }

    checkKeyword(value: string): boolean {
        const token = this.peek();
        return token.type === TokenType.KEYWORD && token.value === value;
    }

    checkSymbol(symbol: string): boolean {
        const token = this.peek();
        return token.type === TokenType.SYMBOL && token.value === symbol;
    }

    checkOperator(value: string): boolean {
        const token = this.peek();
        return token.type === TokenType.OPERATOR && token.value === value;
    }

    checkToken(type: TokenTypeName): boolean {
        const token = this.peek();
        return token.type === type;
    }

    peek(): Token {
        return this.tokens[this.current];
    }

    peekNext(): Token {
        if (this.current + 1 >= this.tokens.length) {
            return this.tokens[this.tokens.length - 1];
        }
        return this.tokens[this.current + 1];
    }

    previous(): Token {
        return this.tokens[this.current - 1];
    }

    advance(): Token {
        if (!this.isAtEnd()) {
            this.current += 1;
        }
        return this.previous();
    }

    isAtEnd(): boolean {
        return this.peek().type === TokenType.EOF;
    }
}

interface ForEachHeader {
    typeToken: TextToken;
    nameToken: TextToken;
}

function makeBinary(operatorToken: TextToken, left: Expression, right: Expression): BinaryExpression {
    return {
        type: ASTNodeType.BinaryExpression,
        operator: operatorToken.value,
        left,
        right,
        loc: locationFrom(operatorToken),
    };
}

const PRIMITIVE_TYPE_KEYWORDS = new Set<TokenValue>(['int', 'boolean']);

const LOCAL_VARIABLE_MODIFIER = 'final';
const MODIFIER_KEYWORDS = new Set<TokenValue>([
    'public', 'private', 'protected', 'static', 'final', 'abstract', 'synchronized',
]);

const REFERENCE_CAST_OPERAND_KEYWORDS = new Set<TokenValue>(['this', 'super', 'new']);

function isPrimitiveTypeToken(token: Token | undefined): boolean {
    return token?.type === TokenType.KEYWORD && PRIMITIVE_TYPE_KEYWORDS.has(token.value);
}

function isSymbolToken(token: Token | undefined, symbol: string): boolean {
    return token?.type === TokenType.SYMBOL && token.value === symbol;
}

function isOperatorToken(token: Token | undefined, operator: string): boolean {
    return token?.type === TokenType.OPERATOR && token.value === operator;
}

const TYPE_ARGUMENT_SYMBOLS = new Set<TokenValue>(['.', ',', '?', '[', ']']);

const TYPE_ARGUMENT_KEYWORDS = new Set<TokenValue>(['extends', 'super', 'int', 'boolean']);

/** Tokens that may appear between the angle brackets of a type-argument list (besides nested `<`/`>`). */
function isTypeArgumentToken(token: Token | undefined): boolean {
    switch (token?.type) {
        case TokenType.IDENTIFIER:
            return true;
        case TokenType.SYMBOL:
            return TYPE_ARGUMENT_SYMBOLS.has(token.value);
        case TokenType.KEYWORD:
            return TYPE_ARGUMENT_KEYWORDS.has(token.value);
        default:
            return false;
    }
}

function canStartReferenceCastOperand(token: Token | undefined): boolean {
    if (!token) return false;
    switch (token.type) {
        case TokenType.IDENTIFIER:
        case TokenType.INTEGER:
        case TokenType.STRING:
        case TokenType.CHAR:
        case TokenType.BOOLEAN:
        case TokenType.NULL:
            return true;
        case TokenType.KEYWORD:
            return REFERENCE_CAST_OPERAND_KEYWORDS.has(token.value);
        case TokenType.SYMBOL:
            return token.value === '(';
        case TokenType.OPERATOR:
            return token.value === '!';
        default:
            return false;
    }
}

/** `a.b.C` for an Identifier/MemberExpression chain, otherwise null. */
function qualifiedNameOf(node: Expression): string | null {
    if (node?.type === ASTNodeType.Identifier) return node.name;
    if (node?.type === ASTNodeType.MemberExpression) {
        const objectName = qualifiedNameOf(node.object);
        return objectName ? objectName + '.' + node.property : null;
    }
    return null;
}

function simpleTypeName(typeName: string): string {
    return typeName.slice(typeName.lastIndexOf('.') + 1);
}

function declarationsOf(node: VariableDeclaration | VariableDeclarationGroup): VariableDeclaration[] {
    return node.type === ASTNodeType.VariableDeclarationGroup ? node.declarations : [node];
}

function collectClassMethods(declaration: ClassLikeDeclaration): FunctionDeclaration[] {
    const methods = [...(declaration.methods || [])];
    for (const nested of declaration.nestedClasses || []) {
        methods.push(...collectClassMethods(nested));
    }
    return methods;
}

function locationFrom(token: TokenLocation): SourceLocation {
    return { line: token.line, column: token.column };
}

function isLanguageError(error: unknown): error is HamsterParserError | HamsterLexerError {
    return error instanceof HamsterParserError || error instanceof HamsterLexerError;
}

function haveSameDiagnostic(left: HamsterLanguageError, right: HamsterParserError): boolean {
    const leftLocation = left.token || left;
    const rightLocation = right.token || right;
    return left.name === right.name &&
        left.message === right.message &&
        leftLocation.line === rightLocation.line &&
        leftLocation.column === rightLocation.column;
}
