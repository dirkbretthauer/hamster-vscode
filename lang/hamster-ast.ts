/** The AST the parser produces: plain objects `{ type, ...fields, loc }`, one interface per node. */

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
