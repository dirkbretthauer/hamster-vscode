import { HamsterParserError, ASTNodeType, parseProgram, collectProgramErrors } from './hamster-parser.ts';
import type {
    AssignmentStatement, AstNode, CallExpression, ClassLikeDeclaration, ConstructorDeclaration,
    DoWhileStatement, Expression, ForEachStatement, FunctionDeclaration, HamsterLanguageError,
    Identifier, IfStatement, Literal, MemberExpression, ParseOptions, Program, SourceLocation,
    Statement, SwitchStatement, TryStatement, VariableDeclaration, WhileStatement,
} from './hamster-parser.ts';

/**
 * First semantic pass. It deliberately only reports mistakes that are certain
 * (typos in names, wrong argument counts for user functions, clashing literal
 * types) because the Java library surface the simulator accepts is open-ended
 * and a false red squiggle is worse than a missing one.
 */

const HAMSTER_BUILTIN_CALLS = new Set<string>([
    'vor', 'linksUm', 'rechtsUm', 'nimm', 'gib', 'vornFrei', 'kornDa', 'maulLeer',
    'move', 'turnLeft', 'pickGrain', 'putGrain', 'frontIsClear', 'grainAvailable', 'mouthEmpty',
    'getReihe', 'getSpalte', 'getBlickrichtung', 'getAnzahlKoerner', 'anzahlKoerner',
    'getRow', 'getColumn', 'getDirection', 'getNumberOfGrains', 'getColor', 'getFarbe',
    'createHamster', 'init', 'initialisiere',
    'getStandardHamster', 'getDefaultHamster', 'getAnzahlHamster', 'getNumberOfHamsters',
    'schreib', 'write', 'liesZahl', 'liesZeichenkette', 'liesString',
    'readInt', 'readNumber', 'readString',
]);

const INHERITED_OBJECT_METHODS = new Set<string>([
    'wait', 'notify', 'notifyAll', 'getClass', 'hashCode', 'equals', 'toString', 'clone',
]);
const IMPORT_OR_PACKAGE_PATTERN = /^\s*(?:import|package)\s/m;
const LENGTH_PSEUDO_FIELD = 'length';
const JAVA_PACKAGE_ROOTS = new Set<string>(['java', 'javax']);

const COMPATIBLE_TYPES_BY_LITERAL = Object.freeze({
    boolean: new Set<string>(['boolean', 'Boolean']),
    String: new Set<string>(['String']),
    int: new Set<string>(['int', 'long', 'short', 'byte', 'float', 'double', 'Integer', 'Long', 'Double', 'char']),
    char: new Set<string>(['char', 'Character', 'int', 'long', 'short', 'byte', 'float', 'double']),
});
const CHECKED_TARGET_TYPES = new Set<string>([
    'boolean', 'int', 'long', 'short', 'byte', 'float', 'double', 'char', 'String',
]);

type FunctionLike = FunctionDeclaration | ConstructorDeclaration;

interface ProgramContext {
    classes: ClassLikeDeclaration[];
    classNames: Set<string>;
    classByName: Map<string, ClassLikeDeclaration>;
    enclosingByClass: Map<ClassLikeDeclaration, ClassLikeDeclaration | null>;
    functionsByName: Map<string, FunctionDeclaration[]>;
    sharedNames: Set<string>;
    resolvesAllNames: boolean;
}

function semanticError(message: string, node: { loc?: SourceLocation } | null | undefined, length = 1): HamsterParserError {
    const loc = node?.loc ?? { line: 1, column: 1 };
    return new HamsterParserError(message, { line: loc.line, column: loc.column, length });
}

function isNode(value: unknown): value is AstNode {
    return value !== null && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}

function forEachChild(node: AstNode, visit: (child: AstNode) => void): void {
    for (const [key, value] of Object.entries(node)) {
        if (key === 'loc') continue;
        if (Array.isArray(value)) {
            value.forEach(item => isNode(item) && visit(item));
        } else if (isNode(value)) {
            visit(value);
        }
    }
}

function walk(node: AstNode, visit: (node: AstNode) => void): void {
    visit(node);
    forEachChild(node, child => walk(child, visit));
}

function flattenClasses(
    classes: ClassLikeDeclaration[] | undefined,
    enclosing: ClassLikeDeclaration | null = null,
    enclosingByClass = new Map<ClassLikeDeclaration, ClassLikeDeclaration | null>()
): { classes: ClassLikeDeclaration[]; enclosingByClass: Map<ClassLikeDeclaration, ClassLikeDeclaration | null> } {
    const result: ClassLikeDeclaration[] = [];
    for (const declaration of classes ?? []) {
        enclosingByClass.set(declaration, enclosing);
        const nested = flattenClasses(declaration.nestedClasses, declaration, enclosingByClass);
        result.push(declaration, ...nested.classes);
    }
    return { classes: result, enclosingByClass };
}

function acceptsArgumentCount(fn: FunctionDeclaration, count: number): boolean {
    const parameters = fn.parameters ?? [];
    const hasVarargs = parameters.some(parameter => parameter.isVarargs);
    return hasVarargs ? count >= parameters.length - 1 : count === parameters.length;
}

function collectDeclaredNames(root: AstNode): Set<string> {
    const names = new Set<string>();
    walk(root, node => {
        switch (node.type) {
            case ASTNodeType.VariableDecl:
            case ASTNodeType.Parameter:
            case ASTNodeType.ForEachStatement:
                names.add(node.name);
                break;
            case ASTNodeType.CatchClause:
                names.add(node.paramName);
                break;
            default:
        }
    });
    return names;
}

function packageQualifierRoot(memberExpression: MemberExpression): Identifier | null {
    let hasClassSegment = false;
    let current: Expression = memberExpression;
    while (current?.type === ASTNodeType.MemberExpression) {
        hasClassSegment ||= looksLikeTypeName(current.property);
        current = current.object;
    }
    return hasClassSegment && current?.type === ASTNodeType.Identifier ? current : null;
}

// `new int[3]` and `foo()` carry a type/function name in an Identifier node, not a variable read.
function collectNameOnlyIdentifiers(root: AstNode): Set<AstNode> {
    const nameOnly = new Set<AstNode>();
    walk(root, node => {
        const isNameHolder = node.type === ASTNodeType.CallExpression ||
            node.type === ASTNodeType.NewExpression;
        if (isNameHolder && node.callee) nameOnly.add(node.callee);
        // `reversi.Regeln.check()`, `de.hamster.Hamster`: a lowercase root followed by a path
        // containing a class name is a package path.
        if (node.type === ASTNodeType.MemberExpression) {
            const root = packageQualifierRoot(node);
            if (root) nameOnly.add(root);
        }
    });
    return nameOnly;
}

function buildProgramContext(ast: Program): Omit<ProgramContext, 'resolvesAllNames'> {
    const { classes, enclosingByClass } = flattenClasses(ast.classes);
    const classByName = new Map<string, ClassLikeDeclaration>();
    for (const declaration of classes) {
        if (!classByName.has(declaration.name)) classByName.set(declaration.name, declaration);
    }
    const classNames = new Set(classes.map(declaration => declaration.name));
    const functionsByName = new Map<string, FunctionDeclaration[]>();
    for (const fn of ast.functions ?? []) {
        if (!functionsByName.has(fn.name)) functionsByName.set(fn.name, []);
        functionsByName.get(fn.name)!.push(fn); // created just above
    }
    const sharedNames = new Set((ast.globals ?? []).map(declaration => declaration.name));
    for (const declaration of classes) {
        (declaration.fields ?? []).forEach(field => sharedNames.add(field.name));
        (declaration.enumConstants ?? []).forEach(constant => sharedNames.add(constant));
    }
    return { classes, classNames, classByName, enclosingByClass, functionsByName, sharedNames };
}

function inheritsFromUnknownType(declaration: ClassLikeDeclaration, context: ProgramContext): boolean {
    const visited = new Set<ClassLikeDeclaration>();
    let current: ClassLikeDeclaration | undefined = declaration;
    while (current && !visited.has(current)) {
        visited.add(current);
        if ((current.interfaces ?? []).some(name => !context.classNames.has(name))) return true;
        const superClass = current.superClass;
        if (!superClass || superClass === 'Hamster') return false;
        if (!context.classNames.has(superClass)) return true;
        current = context.classByName.get(superClass);
    }
    return false;
}

// Members inherited from library supertypes (directly, via a user class chain, or through an
// enclosing class) are invisible to this pass.
function mayInheritUnknownMembers(declaration: ClassLikeDeclaration | undefined, context: ProgramContext): boolean {
    for (let scope: ClassLikeDeclaration | null | undefined = declaration; scope; scope = context.enclosingByClass.get(scope)) {
        if (inheritsFromUnknownType(scope, context)) return true;
    }
    return false;
}

// The node location is the class keyword, not the name, so the keyword is underlined.
function declarationKeywordLength(declaration: ClassLikeDeclaration): number {
    if (declaration.isEnum) return 'enum'.length;
    return declaration.type === ASTNodeType.InterfaceDecl ? 'interface'.length : 'class'.length;
}

function checkDuplicatesWithinScope(declarations: ClassLikeDeclaration[] | undefined, errors: HamsterLanguageError[]): void {
    const seen = new Set<string>();
    for (const declaration of declarations ?? []) {
        if (seen.has(declaration.name)) {
            errors.push(semanticError(
                `Duplicate class '${declaration.name}'`, declaration, declarationKeywordLength(declaration)
            ));
        }
        seen.add(declaration.name);
        checkDuplicatesWithinScope(declaration.nestedClasses, errors);
    }
}

function describeExpectedArguments(candidates: FunctionDeclaration[]): string {
    const descriptions = candidates.map(fn => {
        const parameters = fn.parameters ?? [];
        return parameters.some(parameter => parameter.isVarargs)
            ? `at least ${parameters.length - 1}`
            : String(parameters.length);
    });
    return [...new Set(descriptions)].join(' or ') + ' argument(s)';
}

function checkCall(
    node: CallExpression,
    context: ProgramContext,
    errors: HamsterLanguageError[],
    ownerDeclaration: ClassLikeDeclaration | undefined
): void {
    const callee = node.callee;
    if (callee?.type !== ASTNodeType.Identifier) return;
    const name = callee.name;
    const candidates = context.functionsByName.get(name);
    const isBuiltin = HAMSTER_BUILTIN_CALLS.has(name) || INHERITED_OBJECT_METHODS.has(name);
    if (!candidates) {
        if (isBuiltin || !context.resolvesAllNames || mayInheritUnknownMembers(ownerDeclaration, context)) {
            return;
        }
        errors.push(semanticError(`Unknown function '${name}'`, callee, name.length));
        return;
    }
    if (isBuiltin || mayInheritUnknownMembers(ownerDeclaration, context) ||
        candidates.some(fn => acceptsArgumentCount(fn, node.arguments.length))) return;
    errors.push(semanticError(
        `Function '${name}' expects ${describeExpectedArguments(candidates)} but got ${node.arguments.length}`,
        callee,
        name.length
    ));
}

function looksLikeTypeName(name: string): boolean {
    return /^[A-Z]/.test(name);
}

function checkIdentifier(
    node: Identifier,
    declared: Set<string>,
    context: ProgramContext,
    errors: HamsterLanguageError[],
    ownerDeclaration: ClassLikeDeclaration | undefined
): void {
    const name = node.name;
    if (declared.has(name) || context.sharedNames.has(name) ||
        name === LENGTH_PSEUDO_FIELD || JAVA_PACKAGE_ROOTS.has(name)) return;
    if (looksLikeTypeName(name) || context.classNames.has(name) ||
        mayInheritUnknownMembers(ownerDeclaration, context)) return;
    errors.push(semanticError(`Unknown variable '${name}'`, node, name.length));
}

function literalKind(literal: Literal): keyof typeof COMPATIBLE_TYPES_BY_LITERAL | null {
    if (literal.literalType === 'boolean') return 'boolean';
    if (literal.literalType === 'int') return 'int';
    if (literal.literalType === 'string') return 'String';
    if (literal.literalType === 'char') return 'char';
    return null;
}

// Source text is not kept on the node; escapes and radix make this an approximation.
function approximateLiteralLength(literal: Literal): number {
    const quote = ({ string: '"', char: "'" } as Partial<Record<Literal['literalType'], string>>)[literal.literalType];
    const text = quote ? quote + literal.value + quote : String(literal.value);
    return Math.max(1, text.length);
}

function checkDeclarationInitializer(node: VariableDeclaration, errors: HamsterLanguageError[]): void {
    const initializer = node.initializer;
    if (initializer?.type !== ASTNodeType.Literal || !CHECKED_TARGET_TYPES.has(node.varType)) {
        return;
    }
    const kind = literalKind(initializer);
    if (!kind || COMPATIBLE_TYPES_BY_LITERAL[kind].has(node.varType)) return;
    errors.push(semanticError(
        `Type mismatch: cannot convert ${kind} to ${node.varType}`,
        initializer,
        approximateLiteralLength(initializer)
    ));
}

// ── Definite assignment and missing return (JLS 14.22 and 16) ──────────────
//
// The flow state is the set of local variable declarations definitely assigned
// at a point, or UNREACHABLE where control cannot get to. Like the rest of this
// pass it may miss an error javac reports, but must never report one javac
// does not: where it is unsure, it counts a variable as assigned or a point as
// unreachable.

const UNREACHABLE = null;
/** Bound to parameters, catch and for-each variables, which are always assigned. */
const ALWAYS_ASSIGNED = Symbol('alwaysAssigned');
const SHORT_CIRCUIT_OPERATORS = new Set<string>(['&&', '||']);
const CONSTANT_EXPRESSION_NODES = new Set<string>([
    ASTNodeType.Literal, ASTNodeType.BinaryExpression, ASTNodeType.UnaryExpression,
    ASTNodeType.ConditionalExpression, ASTNodeType.CastExpression,
    ASTNodeType.Identifier, ASTNodeType.MemberExpression,
]);

/** The definitely assigned locals at a reachable point. */
type AssignedSet = Set<VariableDeclaration>;
type FlowState = AssignedSet | typeof UNREACHABLE;
type Binding = VariableDeclaration | typeof ALWAYS_ASSIGNED;

function intersect(left: FlowState, right: FlowState): FlowState {
    if (left === UNREACHABLE) return right;
    if (right === UNREACHABLE) return left;
    return new Set([...left].filter(declaration => right.has(declaration)));
}

function union(left: FlowState, right: FlowState): FlowState {
    if (left === UNREACHABLE || right === UNREACHABLE) return UNREACHABLE;
    return new Set([...left, ...right]);
}

function isLiteral(expression: Expression | null | undefined, value: unknown): boolean {
    return expression?.type === ASTNodeType.Literal && expression.value === value;
}

function intersectAll(state: FlowState, otherStates: FlowState[]): FlowState {
    for (const other of otherStates) state = intersect(state, other);
    return state;
}

class FlowAnalysis {
    errors: HamsterLanguageError[];
    scopes: Map<string, Binding>[];
    breakTargets: FlowState[][];
    continueTargets: FlowState[][];
    reported: Set<VariableDeclaration>;
    reassigned: Set<VariableDeclaration>;

    constructor(errors: HamsterLanguageError[]) {
        this.errors = errors;
        this.scopes = [new Map()];
        /** One entry per enclosing loop or switch: the states at its `break`s. */
        this.breakTargets = [];
        /** One entry per enclosing loop: the states at its `continue`s. */
        this.continueTargets = [];
        this.reported = new Set();
        /** Locals assigned after their declaration, which therefore are not `final`. */
        this.reassigned = new Set();
    }

    inScope<Result>(action: () => Result): Result {
        this.scopes.push(new Map());
        try {
            return action();
        } finally {
            this.scopes.pop();
        }
    }

    bind(name: string, declaration: Binding): void {
        this.scopes[this.scopes.length - 1].set(name, declaration);
    }

    resolve(name: string): Binding | undefined {
        for (let index = this.scopes.length - 1; index >= 0; index--) {
            if (this.scopes[index].has(name)) return this.scopes[index].get(name);
        }
        return undefined;
    }

    use(identifier: Identifier, state: AssignedSet): void {
        const declaration = this.resolve(identifier.name);
        if (!declaration || declaration === ALWAYS_ASSIGNED) return;
        if (state.has(declaration) || this.reported.has(declaration)) return;
        this.reported.add(declaration);
        this.errors.push(semanticError(
            `Variable '${identifier.name}' might not have been initialized`, identifier, identifier.name.length
        ));
    }

    assign(name: string, state: FlowState): FlowState {
        const declaration = this.resolve(name);
        if (!declaration || declaration === ALWAYS_ASSIGNED) return state;
        this.reassigned.add(declaration);
        return new Set(state).add(declaration);
    }

    /**
     * Whether javac might fold the expression to a constant. `final` is not kept in the AST,
     * so any field and any local with a constant initializer might be a constant variable.
     */
    mayBeConstant(expression: AstNode, known = new Map<VariableDeclaration, boolean>()): boolean {
        let mayBeConstant = true;
        walk(expression, node => {
            const isConstantNode = CONSTANT_EXPRESSION_NODES.has(node.type) &&
                (node.type !== ASTNodeType.Identifier || this.mayBeConstantVariable(node.name, known));
            mayBeConstant &&= isConstantNode;
        });
        return mayBeConstant;
    }

    /** `known` answers each declaration once per query, which also ends cycles such as `int a = a;`. */
    mayBeConstantVariable(name: string, known: Map<VariableDeclaration, boolean>): boolean {
        const declaration = this.resolve(name);
        if (!declaration) return true;
        if (declaration === ALWAYS_ASSIGNED || this.reassigned.has(declaration) || !declaration.initializer) {
            return false;
        }
        if (!known.has(declaration)) {
            known.set(declaration, true);
            known.set(declaration, this.mayBeConstant(declaration.initializer, known));
        }
        return known.get(declaration)!; // set above
    }

    /** Runs a loop or switch body; returns the body's state and the states at its `break`s. */
    withBreakTarget(action: () => FlowState): { state: FlowState; breakStates: FlowState[] } {
        const breakStates: FlowState[] = [];
        this.breakTargets.push(breakStates);
        try {
            return { state: action(), breakStates };
        } finally {
            this.breakTargets.pop();
        }
    }

    /** Runs a loop body; also returns the states at its `continue`s. */
    withLoopTargets(action: () => FlowState): { state: FlowState; breakStates: FlowState[]; continueStates: FlowState[] } {
        const continueStates: FlowState[] = [];
        this.continueTargets.push(continueStates);
        try {
            return { ...this.withBreakTarget(action), continueStates };
        } finally {
            this.continueTargets.pop();
        }
    }

    expression(node: AstNode | null | undefined, state: FlowState): FlowState {
        if (state === UNREACHABLE || !isNode(node)) return state;
        switch (node.type) {
            case ASTNodeType.Identifier:
                this.use(node, state);
                return state;
            case ASTNodeType.Assignment:
                return this.assignment(node, state);
            case ASTNodeType.CallExpression:
                // A bare callee is a function name, not a variable read.
                if (node.callee?.type !== ASTNodeType.Identifier) state = this.expression(node.callee, state);
                return this.expressions(node.arguments, state);
            case ASTNodeType.NewExpression:
                state = this.expressions(node.arguments, state);
                state = this.expressions(node.dimensions, state);
                return this.expression(node.initializer, state);
            case ASTNodeType.PrefixExpression:
            case ASTNodeType.PostfixExpression:
                state = this.expression(node.argument, state);
                if (node.argument?.type === ASTNodeType.Identifier) this.assign(node.argument.name, state);
                return state;
            case ASTNodeType.ConditionalExpression: {
                state = this.expression(node.test, state);
                return intersect(this.expression(node.consequent, state), this.expression(node.alternate, state));
            }
            case ASTNodeType.BinaryExpression:
                // The right operand of && and || may not run; counting its assignments anyway errs towards silence.
                if (SHORT_CIRCUIT_OPERATORS.has(node.operator)) {
                    return this.expression(node.right, this.expression(node.left, state));
                }
                break;
            default:
        }
        forEachChild(node, child => { state = this.expression(child, state); });
        return state;
    }

    expressions(nodes: (Expression | null)[] | undefined, state: FlowState): FlowState {
        for (const node of nodes ?? []) state = this.expression(node, state);
        return state;
    }

    assignment(node: AssignmentStatement, state: AssignedSet): FlowState {
        const target = node.target;
        if (target?.type !== ASTNodeType.Identifier) {
            return this.expression(node.value, this.expression(target, state));
        }
        // `x += 1` reads x first; `x = x + 1` reads it in the value.
        if (node.operator !== '=') this.use(target, state);
        return this.assign(target.name, this.expression(node.value, state));
    }

    statements(nodes: Statement[] | undefined, state: FlowState): FlowState {
        for (const node of nodes ?? []) state = this.statement(node, state);
        return state;
    }

    statement(node: Statement | null | undefined, state: FlowState): FlowState {
        if (state === UNREACHABLE || !isNode(node)) return state;
        switch (node.type) {
            case ASTNodeType.Block:
                return this.inScope(() => this.statements(node.statements, state));
            case ASTNodeType.VariableDeclarationGroup:
                return this.statements(node.declarations, state);
            case ASTNodeType.VariableDecl:
                // A local is in scope in its own initializer, so `int a = a;` reads the unassigned local.
                this.bind(node.name, node);
                state = this.expression(node.initializer, state);
                return node.initializer ? new Set(state).add(node) : state;
            case ASTNodeType.Assignment:
                return this.assignment(node, state);
            case ASTNodeType.ExpressionStmt:
                return this.expression(node.expression, state);
            case ASTNodeType.IfStatement:
                return this.ifStatement(node, state);
            case ASTNodeType.WhileStatement:
                return this.whileStatement(node, state);
            case ASTNodeType.DoWhileStatement:
                return this.doWhileStatement(node, state);
            case ASTNodeType.ForEachStatement:
                return this.forEachStatement(node, state);
            case ASTNodeType.SwitchStatement:
                return this.switchStatement(node, state);
            case ASTNodeType.TryStatement:
                return this.tryStatement(node, state);
            case ASTNodeType.SynchronizedStatement:
                return this.statement(node.body, this.expression(node.lock, state));
            case ASTNodeType.BreakStatement:
                this.breakTargets[this.breakTargets.length - 1]?.push(state);
                return UNREACHABLE;
            case ASTNodeType.ContinueStatement:
                this.continueTargets[this.continueTargets.length - 1]?.push(state);
                return UNREACHABLE;
            case ASTNodeType.ReturnStatement:
            case ASTNodeType.ThrowStatement:
                this.expression(node.argument, state);
                return UNREACHABLE;
            default:
                // Not modelled (e.g. a local class): treat what follows as unreachable, which reports nothing.
                return UNREACHABLE;
        }
    }

    /**
     * For definite assignment javac skips the branch a constant condition rules out. When the
     * condition might be a constant of unknown value, either branch alone may decide.
     */
    ifStatement(node: IfStatement, state: FlowState): FlowState {
        state = this.expression(node.test, state);
        const consequent = this.statement(node.consequent, isLiteral(node.test, false) ? UNREACHABLE : state);
        const elsePath = isLiteral(node.test, true) ? UNREACHABLE : state;
        const alternate = node.alternate ? this.statement(node.alternate, elsePath) : elsePath;
        const isUnknownConstant = node.test?.type !== ASTNodeType.Literal && this.mayBeConstant(node.test);
        return isUnknownConstant ? union(consequent, alternate) : intersect(consequent, alternate);
    }

    /** After a loop: its normal exit (none if the condition may be constant `true`) and every `break`. */
    loopExit(test: Expression, exitState: FlowState, breakStates: FlowState[]): FlowState {
        let state = this.mayBeConstant(test) ? UNREACHABLE : exitState;
        for (const breakState of breakStates) state = intersect(state, breakState);
        return state;
    }

    whileStatement(node: WhileStatement, state: FlowState): FlowState {
        state = this.expression(node.test, state);
        const { state: afterBody, breakStates, continueStates } = this.withLoopTargets(() => this.statement(node.body, state));
        this.statement(node.update, intersectAll(afterBody, continueStates));
        return this.loopExit(node.test, state, breakStates);
    }

    doWhileStatement(node: DoWhileStatement, state: FlowState): FlowState {
        const { state: afterBody, breakStates, continueStates } = this.withLoopTargets(() => this.statement(node.body, state));
        const beforeTest = intersectAll(afterBody, continueStates);
        return this.loopExit(node.test, this.expression(node.test, beforeTest), breakStates);
    }

    forEachStatement(node: ForEachStatement, state: FlowState): FlowState {
        state = this.expression(node.iterable, state);
        const { breakStates } = this.withLoopTargets(() => this.inScope(() => {
            this.bind(node.name, ALWAYS_ASSIGNED);
            return this.statement(node.body, state);
        }));
        return intersectAll(state, breakStates);
    }

    /** A case group can be entered directly, so it starts from the state after the selector. */
    switchStatement(node: SwitchStatement, state: FlowState): FlowState {
        const selected = this.expression(node.discriminant, state);
        const cases = node.cases ?? [];
        const { state: afterLastGroup, breakStates } = this.withBreakTarget(() => this.inScope(() => {
            let groupState = selected;
            for (const switchCase of cases) groupState = this.statements(switchCase.statements, selected);
            return groupState;
        }));
        let exit = afterLastGroup;
        if (!cases.some(switchCase => switchCase.test === null)) exit = intersect(exit, selected);
        for (const breakState of breakStates) exit = intersect(exit, breakState);
        return exit;
    }

    /**
     * A catch can start before anything in the try ran. A finally runs before control leaves
     * the try, by falling through or by `break`/`continue`, so its assignments count on both paths.
     */
    tryStatement(node: TryStatement, state: FlowState): FlowState {
        const jumpTargets = [...this.breakTargets, ...this.continueTargets];
        const jumpsBefore = jumpTargets.map(jumpStates => jumpStates.length);
        let exit = this.statement(node.block, state);
        for (const handler of node.handlers ?? []) {
            exit = intersect(exit, this.inScope(() => {
                this.bind(handler.paramName, ALWAYS_ASSIGNED);
                return this.statement(handler.body, state);
            }));
        }
        if (!node.finalizer) return exit;
        const escapingJumps = jumpTargets.map((jumpStates, index) => jumpStates.splice(jumpsBefore[index]));
        const afterFinally = this.statement(node.finalizer, state);
        escapingJumps.forEach((jumpStates, index) => {
            const throughFinally = jumpStates.map(jumpState => union(jumpState, afterFinally));
            jumpTargets[index].push(...throughFinally.filter(jumpState => jumpState !== UNREACHABLE));
        });
        return union(exit, afterFinally);
    }
}

/**
 * Reports reads of local variables that are not definitely assigned and, for a
 * non-void method, a body that can complete without a `return`.
 */
function checkFlow(fn: FunctionLike, errors: HamsterLanguageError[]): void {
    const flow = new FlowAnalysis(errors);
    for (const parameter of fn.parameters ?? []) flow.bind(parameter.name, ALWAYS_ASSIGNED);
    const end = flow.statement(fn.body, new Set());
    const returnsValue = fn.type === ASTNodeType.FunctionDecl &&
        typeof fn.returnType === 'string' && fn.returnType !== 'void';
    if (returnsValue && end !== UNREACHABLE) {
        errors.push(semanticError(`Missing return statement in '${fn.name}'`, fn, fn.name.length));
    }
}

function analyzeFunction(
    fn: FunctionLike,
    context: ProgramContext,
    errors: HamsterLanguageError[],
    ownerDeclaration: ClassLikeDeclaration | undefined
): void {
    if (!fn.body) return;
    checkFlow(fn, errors);
    const checkNames = context.resolvesAllNames;
    const declared = collectDeclaredNames(fn);
    const nameOnly = collectNameOnlyIdentifiers(fn.body);
    walk(fn.body, node => {
        if (node.type === ASTNodeType.CallExpression) {
            checkCall(node, context, errors, ownerDeclaration);
        } else if (checkNames && node.type === ASTNodeType.Identifier && !nameOnly.has(node)) {
            checkIdentifier(node, declared, context, errors, ownerDeclaration);
        } else if (node.type === ASTNodeType.VariableDecl) {
            checkDeclarationInitializer(node, errors);
        }
    });
}

/**
 * @param options.resolvesAllNames set to false when names may come from other files
 *   (packages/imports), which disables the unknown-name checks.
 */
export function collectSemanticErrors(
    ast: Program,
    { resolvesAllNames = true }: { resolvesAllNames?: boolean } = {}
): HamsterLanguageError[] {
    const errors: HamsterLanguageError[] = [];
    const context: ProgramContext = { ...buildProgramContext(ast), resolvesAllNames };
    checkDuplicatesWithinScope(ast.classes, errors);
    const ownerByFunction = new Map<FunctionLike, ClassLikeDeclaration>();
    for (const declaration of context.classes) {
        [...(declaration.methods ?? []), ...(declaration.constructors ?? [])]
            .forEach(fn => ownerByFunction.set(fn, declaration));
    }
    const analyzed = new Set<FunctionLike>();
    const analyze = (fn: FunctionLike) => {
        if (analyzed.has(fn)) return;
        analyzed.add(fn);
        analyzeFunction(fn, context, errors, ownerByFunction.get(fn));
    };
    (ast.functions ?? []).forEach(analyze);
    for (const declaration of context.classes) {
        [...(declaration.methods ?? []), ...(declaration.constructors ?? [])].forEach(analyze);
    }
    return errors;
}

/** Syntax errors first; the semantic pass only runs on a program that parsed cleanly. */
export function collectDiagnostics(source: string, options: ParseOptions = {}): HamsterLanguageError[] {
    const syntaxErrors = collectProgramErrors(source, options);
    if (syntaxErrors.length > 0) return syntaxErrors;
    const ast = parseProgram(source, { ...options, strict: true });
    return collectSemanticErrors(ast, {
        resolvesAllNames: !IMPORT_OR_PACKAGE_PATTERN.test(source),
    });
}
