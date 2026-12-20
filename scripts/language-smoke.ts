import assert from 'node:assert/strict';
import * as parser from '../lang/hamster-parser.ts';
import type { HamsterLanguageError, TokenLocation } from '../lang/hamster-lexer.ts';
import type { AstNode, ParseOptions } from '../lang/hamster-parser.ts';
import * as runner from '../lang/hamster-runner.ts';
import type { RuntimeAdapter } from '../lang/hamster-state.ts';
import { createFieldTable } from '../lang/hamster-java-value.ts';

type NodeOfType<K extends AstNode['type']> = Extract<AstNode, { type: K }>;

/** Checks that `node` is a `type` node, and narrows it for the checks that follow. */
function asNode<K extends AstNode['type']>(node: AstNode | null | undefined, type: K): NodeOfType<K> {
    assert.equal(node?.type, type);
    return node as NodeOfType<K>;
}

/** Walks an AST and returns the first `type` node satisfying `predicate`, for asserting on nested shapes. */
function findNode<K extends AstNode['type']>(
    root: unknown, type: K, predicate: (node: NodeOfType<K>) => boolean = () => true,
): NodeOfType<K> {
    const found = searchNode(root, node => node.type === type && predicate(node as NodeOfType<K>));
    assert.ok(found, `expected a ${type} node`);
    return found as NodeOfType<K>;
}

function searchNode(node: unknown, predicate: (node: AstNode) => boolean): AstNode | null {
    if (!node || typeof node !== 'object') return null;
    if ('type' in node && predicate(node as AstNode)) return node as AstNode;
    for (const value of Object.values(node)) {
        const children: unknown[] = Array.isArray(value) ? value : [value];
        for (const child of children) {
            const found = searchNode(child, predicate);
            if (found) return found;
        }
    }
    return null;
}

/** The token an error points at; the parser stores the whole token, with its text. */
function tokenOf(error: HamsterLanguageError): TokenLocation & { value?: unknown } {
    assert.ok(error.token, 'expected the error to point at a token');
    return error.token;
}

/** The fake hamsters, classes and objects `createRuntime` hands the runner. */
interface FakeValue {
    __kind: 'class' | 'hamster' | 'object';
    name?: string;
    id?: number | null;
    className?: string;
}

function createRuntime(failures = new Set<string>()): RuntimeAdapter {
    const failureTypes = new Map([
        ['vor', 'WallInFrontException'],
        ['nimm', 'TileEmptyException'],
        ['gib', 'MouthEmptyException'],
    ]);
    function throwFailure(name: string) {
        const error = new Error('runtime failure from ' + name);
        error.hamsterExceptionType = failureTypes.get(name);
        throw error;
    }
    return {
        resolveIdentifier(name) {
            if (name === 'Hamster') return { __kind: 'class', name };
            return undefined;
        },
        callBuiltin(name) {
            if (failures.has(name)) {
                throwFailure(name);
            }
            return undefined;
        },
        callMethod(value, name) {
            const receiver = value as FakeValue | null;
            if (failures.has(name)) {
                throwFailure(name);
            }
            if (receiver?.__kind === 'class' && name === 'getStandardHamster') {
                return { __kind: 'hamster', id: -1, className: 'Hamster' };
            }
            if (receiver?.__kind === 'hamster' && (name === 'init' || name === 'initialisiere')) {
                receiver.id = 0;
                return undefined;
            }
            if (receiver?.__kind === 'hamster' && name === 'linksUm') return undefined;
            if (receiver?.__kind === 'object' && receiver.className === 'Widget' &&
                name === 'doThing') return undefined;
            throw new Error('Unsupported method call: ' + name);
        },
        createObject(className) {
            if (className.endsWith('Hamster')) {
                return { __kind: 'hamster', id: null, className };
            }
            return {
                __kind: 'object',
                className,
                fields: createFieldTable(),
            };
        },
    };
}

function runProgram(source: string, runtime: RuntimeAdapter = createRuntime()) {
    const ast = parser.parseProgram(source, { compatibility: true, strict: true });
    const state = runner.createRunnerState(ast, runtime);
    let steps = 0;
    while (runner.executeRunnerStep(state)) {
        assert.ok(++steps < 1000, 'program did not terminate');
    }
    return state;
}

(async () => {
    function parses(source: string, options: ParseOptions = {}) {
        return parser.parseProgram(source, { strict: true, ...options });
    }

    function parseFails(source: string, pattern: RegExp) {
        let caught: HamsterLanguageError | null = null;
        try {
            parser.parseProgram(source, { strict: true });
        } catch (error) {
            caught = error as HamsterLanguageError;
        }
        assert.ok(caught, 'expected a parse error for: ' + source);
        assert.match(caught.message, pattern);
        return caught;
    }

    assert.equal(
        parser.detectProgramType('void main() {}'),
        parser.ProgramType.Imperative
    );
    assert.equal(
        parser.detectProgramType('/*object-oriented program*/void main() {}'),
        parser.ProgramType.ObjectOriented
    );
    assert.equal(
        parser.detectProgramType('\uFEFF/*class*/class TestHamster extends Hamster {}'),
        parser.ProgramType.Class
    );
    assert.equal(
        parser.detectProgramType('/*python program*/vor()'),
        parser.ProgramType.Python
    );

    const imperativeProgram = parser.parseProgram(`
        /*imperative program*/
        void main() {
            vor();
        }
    `);
    assert.equal(imperativeProgram.programType, parser.ProgramType.Imperative);

    const objectProgram = parser.parseProgram(`
        /*object-oriented program*/
        class Helper {}
        void main() {
            Hamster hamster = new Hamster();
        }
    `);
    assert.equal(objectProgram.programType, parser.ProgramType.ObjectOriented);
    assert.equal(objectProgram.classes.length, 1);

    const classProgram = parser.parseProgram(`
        /*class*/
        class TestHamster extends Hamster {
            void turn() {
                linksUm();
            }
        }
    `, { strict: true });
    assert.equal(classProgram.programType, parser.ProgramType.Class);
    assert.equal(classProgram.classes.length, 1);
    assert.throws(
        () => parser.parseProgram('/*object-oriented program*/class Helper {}', { strict: true }),
        /Program must define void main/
    );
    assert.throws(
        () => parser.parseProgram('class Helper {}', { strict: true }),
        /Program must define void main/
    );
    assert.throws(
        () => parser.parseProgram('/*python program*/vor()'),
        /Program type 'python' is not supported/
    );
    assert.throws(
        () => parser.parseProgram('/*functional program*/void main() {}'),
        /Unsupported program type marker 'functional program'/
    );

    const helperBeforeMain = parser.parseProgram(`
        void helper() {
            vor();
        }
        void main() {
            helper();
        }
    `, { strict: true });
    assert.equal(helperBeforeMain.functions[0].name, 'helper');
    assert.deepEqual(helperBeforeMain.classes, []);

    const separateClassProgram = parser.parseProgram(`
        int result = 0;
        void main() {
            result = Helper.result();
        }
    `, { strict: true });
    const helperClassModule = parser.parseProgram(`
        /*class*/
        class Helper {
            static int result() {
                return 42;
            }
        }
    `, { strict: true });
    const separateClassState = runner.createRunnerState(
        separateClassProgram,
        createRuntime(),
        [helperClassModule]
    );
    assert.deepEqual(separateClassProgram.classes, []);
    assert.equal(separateClassState.ast, separateClassProgram);
    while (runner.executeRunnerStep(separateClassState)) { /* run to the end */ }
    assert.equal(separateClassState.scopes[0].get('result'), 42);

    const lazyInitializationProgram = parser.parseProgram(`
        int result = 0;
        void main() {
            result = Child.readChild();
            result = result + Child.readChild();
            Constructed instance = new Constructed();
        }
    `, { strict: true });
    const lazyClassSources = [
        `/*class*/ class Base {
            static int value = markBase();
        }`,
        `/*class*/ class Child extends Base {
            static int childValue = markChild();
            static int readChild() { return childValue; }
        }`,
        `/*class*/ class Constructed {
            static int value = markConstructed();
            Constructed() {}
        }`,
        `/*class*/ class Unused {
            static int value = markUnused();
        }`,
    ].map(source => parser.parseProgram(source, { requireMain: false, strict: true }));
    const initializationOrder: string[] = [];
    const lazyRuntime = createRuntime();
    const lazyCallBuiltin = lazyRuntime.callBuiltin.bind(lazyRuntime);
    lazyRuntime.callBuiltin = (name, args, functions) => {
        if (name.startsWith('mark')) {
            initializationOrder.push(name);
            return 10;
        }
        return lazyCallBuiltin(name, args, functions);
    };
    const lazyInitializationState = runner.createRunnerState(
        lazyInitializationProgram,
        lazyRuntime,
        lazyClassSources
    );
    while (runner.executeRunnerStep(lazyInitializationState)) { /* run to the end */ }
    assert.deepEqual(initializationOrder, ['markBase', 'markChild', 'markConstructed']);
    assert.equal(lazyInitializationState.scopes[0].get('result'), 20);
    assert.equal(lazyInitializationState.classInitialization.get('Unused')?.status, 'uninitialized');

    const incompleteProgram = parser.parseProgram('int result = 1;', {
        requireMain: false,
    });
    assert.equal(incompleteProgram.globals.length, 1);

    const expressionProgram = parser.parseProgram(`
        int doubled(int value) {
            return value * 2;
        }
        void main() {}
    `, { strict: true });
    const expressionState = runner.createRunnerState(expressionProgram, createRuntime());
    expressionState.scopes.push(new Map<string, unknown>([['value', 4], ['items', [2, 3, 5]]]));
    expressionState.frames.push({
        name: 'main',
        scopeIndex: 1,
        loc: { line: 5, column: 9 },
        callerLoc: null,
        className: null,
    });
    assert.equal(
        runner.evaluateExpression(
            parser.parseExpression('doubled(value) + items[1]'),
            expressionState,
            1
        ),
        11
    );
    assert.equal(
        runner.evaluateExpression(
            parser.parseExpression('value > 3 && items.length == 3'),
            expressionState,
            1
        ),
        true
    );
    expressionState.scopes.push(new Map([['value', 9]]));
    expressionState.frames.push({
        name: 'doubled',
        scopeIndex: 2,
        loc: { line: 2, column: 9 },
        callerLoc: null,
        className: null,
    });
    assert.equal(
        runner.evaluateExpression(parser.parseExpression('value'), expressionState, 1),
        4
    );
    assert.equal(
        runner.evaluateExpression(parser.parseExpression('value'), expressionState, 2),
        9
    );
    assert.throws(
        () => runner.evaluateExpression(parser.parseExpression('value++'), expressionState, 1),
        /only supports read-only expressions/
    );
    assert.equal(expressionState.scopes[1].get('value'), 4);
    assert.throws(
        () => parser.parseExpression('value trailing'),
        /Unexpected token after expression/
    );

    const isolatedEvaluationProgram = parser.parseProgram(`
        int counter = 1;
        int increment() {
            counter++;
            return counter;
        }
        int moveAndRead() {
            vor();
            return counter;
        }
        int waitForValue() {
            return waitValue();
        }
        int loopForever() {
            while (true) {}
            return 0;
        }
        void main() {}
    `, { strict: true });
    let runtimeCalls = 0;
    const isolatedRuntime = createRuntime();
    isolatedRuntime.callBuiltin = name => {
        runtimeCalls += 1;
        if (name === 'waitValue') {
            throw new runner.RunnerPause('value needed');
        }
        return undefined;
    };
    const isolatedState = runner.createRunnerState(isolatedEvaluationProgram, isolatedRuntime);
    isolatedState.frames.push({ name: 'main', scopeIndex: 1, loc: { line: 17, column: 9 }, callerLoc: null, className: null });
    isolatedState.scopes.push(new Map());
    assert.equal(
        runner.evaluateExpression(parser.parseExpression('increment()'), isolatedState),
        2
    );
    assert.equal(isolatedState.scopes[0].get('counter'), 1);
    assert.throws(
        () => runner.evaluateExpression(parser.parseExpression('moveAndRead()'), isolatedState),
        /cannot execute hamster instructions/
    );
    assert.equal(runtimeCalls, 0);
    const frameCount = isolatedState.frames.length;
    const scopeCount = isolatedState.scopes.length;
    assert.throws(
        () => runner.evaluateExpression(parser.parseExpression('waitForValue()'), isolatedState),
        /cannot request terminal input/
    );
    assert.equal(isolatedState.frames.length, frameCount);
    assert.equal(isolatedState.scopes.length, scopeCount);
    assert.throws(
        () => runner.evaluateExpression(parser.parseExpression('loopForever()'), isolatedState),
        /exceeded the step limit/
    );

    const syntaxErrors = parser.collectProgramErrors(`
        void main() {
            int first = ;
            int second = ;
        }
    `, { requireMain: false });
    assert.equal(syntaxErrors.length, 2);
    assert.equal(tokenOf(syntaxErrors[0]).value, ';');
    assert.equal(tokenOf(syntaxErrors[0]).length, 1);
    assert.equal(tokenOf(syntaxErrors[1]).value, ';');

    const tokenLengthError = parser.collectProgramErrors(
        'void main() { int value duplicate; }',
        { requireMain: false }
    );
    assert.equal(tokenOf(tokenLengthError[0]).value, 'duplicate');
    assert.equal(tokenOf(tokenLengthError[0]).length, 'duplicate'.length);

    const lexerErrors = parser.collectProgramErrors(`
        void main() {
            @
            #
        }
    `, { requireMain: false });
    assert.equal(lexerErrors.filter(error => error.name === 'HamsterLexerError').length, 2);

    const switchErrors = parser.collectProgramErrors(`
        void main() {
            switch (1) {
                case 0:
                    int value = ;
                    break;
            }
            vor();
        }
    `, { requireMain: false });
    assert.equal(switchErrors.length, 1);
    assert.match(switchErrors[0].message, /Unexpected token in expression/);

    const unterminatedStringErrors = parser.collectProgramErrors(`
        void main() {
            String value = "unterminated
            int second = ;
        }
    `, { requireMain: false });
    assert.equal(
        unterminatedStringErrors.filter(error => error.name === 'HamsterLexerError').length,
        1
    );
    assert.ok(unterminatedStringErrors.some(error => error.token?.line === 4));

    const malformedFunctionErrors = parser.collectProgramErrors(`
        void main( {
            vor();
        }
        void helper( {
            linksUm();
        }
    `, { requireMain: false });
    assert.equal(malformedFunctionErrors.length, 2);
    assert.ok(malformedFunctionErrors.every(error => /Expected type keyword/.test(error.message)));

    assert.throws(
        () => parser.parseProgram(`
            void main() {
                int first = ;
                int second = ;
            }
        `, { requireMain: false, strict: true }),
        (error: HamsterLanguageError) => error.token?.line === 3
    );

    assert.deepEqual(
        parser.collectProgramErrors('void main() { vor(); }', { requireMain: false }),
        []
    );

    const breakpointAst = parser.parseProgram([
        'void main() {',
        '    // comment',
        '    int grains = 0;',
        '    if (grains == 0) {',
        '        vor();',
        '    }',
        '}',
    ].join('\n'));
    assert.deepEqual(parser.collectExecutableLines(breakpointAst), [3, 4, 5]);
    assert.equal(parser.findExecutableLineAtOrAfter(1, [3, 4, 5]), 3);
    assert.equal(parser.findExecutableLineAtOrAfter(4, [3, 4, 5]), 4);
    assert.equal(parser.findExecutableLineAtOrAfter(6, [3, 4, 5]), null);

    const classBreakpointAst = parser.parseProgram([
        '/*class*/',
        'class Outer {',
        '    int field = 1;',
        '    void run() {',
        '        linksUm();',
        '    }',
        '    class Inner {',
        '        void nested() {',
        '            vor();',
        '        }',
        '    }',
        '}',
    ].join('\n'));
    assert.deepEqual(parser.collectExecutableLines(classBreakpointAst), [5, 9]);

    const switchState = runProgram(`
        int result = 0;
        void main() {
            int i = 0;
            while (i < 2) {
                switch (i) {
                    case 0:
                        result = result + 1;
                        break;
                    default:
                        result = result + 10;
                }
                result = result + 100;
                i = i + 1;
            }
            switch (2) {
                case 1:
                    result = result + 1000;
                case 2:
                    result = result + 2;
                case 3:
                    result = result + 3;
                    break;
                default:
                    result = result + 1000;
            }
            switch (2) {
                default:
                    result = result + 1000;
                case 2:
                    result = result + 5;
                    break;
            }
        }
    `);
    assert.equal(switchState.scopes[0].get('result'), 221);

    const runtimeObjectState = runProgram(`
        int calls = 0;
        void main() {
            Hamster hamster = new Hamster();
            hamster.init(0, 0, 0, 0);
            hamster.linksUm();
            Hamster standard = Hamster.getStandardHamster();
            standard.linksUm();
            Widget widget = new Widget();
            widget.doThing();
            calls = 4;
        }
    `);
    assert.equal(runtimeObjectState.scopes[0].get('calls'), 4);

    const exceptionState = runProgram(`
        class CustomException extends HamsterException {
            CustomException(String message) {
                super(message);
            }
        }
        class WrappedException extends HamsterException {
            WrappedException(String message) {
                super(message);
            }
            String getMessage() {
                return "wrapped: " + super.getMessage();
            }
        }
        String wrappedMessage = "";
        int aliasCaught = 0;
        int customCaught = 0;
        int valueCaught = 0;
        int crossCallCaught = 0;
        String customMessage = "";
        void fail() {
            throw new CustomException("custom");
        }
        void main() {
            try {
                throw new WallInFrontException();
            } catch (MauerDaException error) {
                aliasCaught = 1;
            }
            try {
                throw new CustomException("custom");
            } catch (HamsterException error) {
                customCaught = 1;
                customMessage = error.getMessage();
            }
            try {
                throw "user value";
            } catch (String error) {
                valueCaught = 1;
            }
            try {
                fail();
            } catch (HamsterException error) {
                crossCallCaught = 1;
            }
            try {
                throw new WrappedException("boom");
            } catch (WrappedException error) {
                wrappedMessage = error.getMessage();
            }
        }
    `);
    assert.equal(exceptionState.scopes[0].get('wrappedMessage'), 'wrapped: boom');
    assert.equal(exceptionState.scopes[0].get('aliasCaught'), 1);
    assert.equal(exceptionState.scopes[0].get('customCaught'), 1);
    assert.equal(exceptionState.scopes[0].get('valueCaught'), 1);
    assert.equal(exceptionState.scopes[0].get('crossCallCaught'), 1);
    assert.equal(exceptionState.scopes[0].get('customMessage'), 'custom');
    assert.equal(exceptionState.scopes.length, 1);

    const builtinState = runProgram(
        `
            int failures = 0;
            String message = "";
            String getMessageResult = "";
            void main() {
                try { vor(); } catch (MauerDaException error) {
                    failures = failures + 1;
                    message = error.toString();
                    getMessageResult = error.getMessage();
                }
                try { nimm(); } catch (KachelLeerException error) {
                    failures = failures + 1;
                }
                try { gib(); } catch (MaulLeerException error) {
                    failures = failures + 1;
                }
            }
        `,
        createRuntime(new Set(['vor', 'nimm', 'gib']))
    );
    assert.equal(builtinState.scopes[0].get('failures'), 3);
    assert.match(String(builtinState.scopes[0].get('message')), /runtime failure from vor/);
    // Like the reference, a failed hamster command carries no message, only its toString text.
    assert.equal(builtinState.scopes[0].get('getMessageResult'), null);

    assert.throws(
        () => runProgram(`
            void main() {
                String text = "not a hamster";
                try {
                    text.vor();
                } catch (MauerDaException error) {
                    return;
                }
            }
        `),
        /Unsupported method call: vor/
    );

    const loopState = runProgram(`
        int loopResult = 0;
        void main() {
            while (true) {
                loopResult = loopResult + 1;
                break;
                loopResult = 100;
            }
            for (int i = 0; i < 5; i++) {
                if (i == 2) break;
                loopResult = loopResult + i;
            }
            while (true) {
                try {
                    throw "stop";
                } catch (String error) {
                    break;
                }
            }
        }
    `);
    assert.equal(loopState.scopes[0].get('loopResult'), 2);

    const inheritedBuiltinState = runProgram(
        `
            class TestHamster extends Hamster {
                void trigger() {
                    try { vor(); } catch (WallInFrontException error) {
                        inheritedCaught = 1;
                    }
                }
            }
            int inheritedCaught = 0;
            void main() {
                TestHamster hamster = new TestHamster();
                hamster.trigger();
            }
        `,
        createRuntime(new Set(['vor']))
    );
    assert.equal(inheritedBuiltinState.scopes[0].get('inheritedCaught'), 1);

    assert.throws(
        () => runProgram(`
            void main() {
                throw new MouthEmptyException("empty");
            }
        `),
        error => error instanceof runner.HamsterLanguageException &&
            error.name === 'MouthEmptyException' &&
            error.message.includes('empty')
    );

    let inputAttempts = 0;
    const pauseRuntime = createRuntime();
    pauseRuntime.callBuiltin = name => {
        if (name === 'readInt' && inputAttempts++ === 0) {
            throw new runner.RunnerPause('number needed');
        }
        return 7;
    };
    const pauseAst = parser.parseProgram(`
        int value = 0;
        void main() { value = readInt(); }
    `, { compatibility: true, strict: true });
    const pauseState = runner.createRunnerState(pauseAst, pauseRuntime);
    assert.equal(runner.executeRunnerStep(pauseState), true);
    assert.throws(
        () => runner.executeRunnerStep(pauseState),
        error => error instanceof runner.RunnerPause && error.message === 'number needed'
    );
    while (runner.executeRunnerStep(pauseState)) { /* run to the end */ }
    assert.equal(pauseState.scopes[0].get('value'), 7);

    assert.throws(
        () => parser.parseProgram('void main() { break; }'),
        /break is only valid inside a loop or switch/
    );
    // ── try with multiple catch clauses and finally (US1, T009) ──
    const multiCatchTry = findNode(parses('void main() { try {} catch (A a) {} catch (B b) {} }'), parser.ASTNodeType.TryStatement);
    assert.equal(multiCatchTry.handlers.length, 2);
    assert.ok(multiCatchTry.handlers.every(handler => handler.type === parser.ASTNodeType.CatchClause));
    assert.deepEqual(multiCatchTry.handlers.map(handler => handler.paramType), ['A', 'B']);
    assert.deepEqual(multiCatchTry.handlers.map(handler => handler.paramName), ['a', 'b']);
    assert.equal(multiCatchTry.finalizer, null);
    const catchFinallyTry = findNode(parses('void main() { try {} catch (A a) {} finally {} }'), parser.ASTNodeType.TryStatement);
    assert.equal(catchFinallyTry.handlers.length, 1);
    assert.equal(catchFinallyTry.finalizer?.type, parser.ASTNodeType.Block);
    const finallyOnlyTry = findNode(parses('void main() { try {} finally {} }'), parser.ASTNodeType.TryStatement);
    assert.equal(finallyOnlyTry.handlers.length, 0);
    assert.equal(finallyOnlyTry.finalizer?.type, parser.ASTNodeType.Block);
    parses('void main() { try {} catch (final A a) {} }');
    parseFails('void main() { try {} }', /Expected catch or finally after try block/);
    assert.deepEqual(parser.collectExecutableLines(parses([
        'void main() {',
        '    try {',
        '        vor();',
        '    } catch (A a) {',
        '        linksUm();',
        '    } catch (B b) {',
        '        nimm();',
        '    } finally {',
        '        gib();',
        '    }',
        '}',
    ].join('\n'))), [2, 3, 5, 7, 9]);

    const arrayState = runProgram(`
        int[] counts = null;
        boolean[][] visited = null;
        int[][] jagged = null;
        String[] names = null;
        int total = 0;
        void main() {
            counts = new int[3];
            visited = new boolean[2][3];
            jagged = new int[2][];
            names = new String[2];
            counts[1] = counts[1] + 5;
            visited[1][2] = true;
            jagged[0] = new int[1];
            total = counts[0] + counts[1] + jagged[0][0];
        }
    `);
    assert.deepEqual(arrayState.scopes[0].get('counts'), [0, 5, 0]);
    assert.deepEqual(arrayState.scopes[0].get('visited'), [[false, false, false], [false, false, true]]);
    assert.deepEqual(arrayState.scopes[0].get('jagged'), [[0], null]);
    assert.deepEqual(arrayState.scopes[0].get('names'), [null, null]);
    assert.equal(arrayState.scopes[0].get('total'), 5);
    assert.throws(
        () => parser.parseProgram('void main() { int x = new int; }'),
        /Expected array dimension after new int/
    );

    assert.equal(parser.parseExpression('(a) + b').type, parser.ASTNodeType.BinaryExpression);
    assert.equal(parser.parseExpression('(a) - 1').type, parser.ASTNodeType.BinaryExpression);
    assert.equal(parser.parseExpression('(int) -x').type, parser.ASTNodeType.CastExpression);
    assert.equal(asNode(parser.parseExpression('(a.b.Type[]) x'), 'CastExpression').targetType, 'a.b.Type');
    assert.equal(parser.parseExpression('((Base) b).value()').type, parser.ASTNodeType.CallExpression);

    const castRuntime = createRuntime();
    // Mirrors the webview runtime, which resolves capitalized names to class references.
    castRuntime.resolveIdentifier = name => (name === 'Math' ? { __kind: 'class', name } : undefined);
    castRuntime.callMethod = (receiver, name) => {
        if ((receiver as FakeValue | null)?.name === 'Math' && name === 'random') return 0.75;
        throw new Error('Unsupported method call: ' + name);
    };
    const castState = runProgram(`
        interface Marker {}
        class Base {
            int value() { return 1; }
        }
        class Derived extends Base implements Marker {
            int value() { return 2; }
        }
        class Other {}
        int randomValue = 0;
        int negativeValue = 0;
        int derivedValue = 0;
        int castCaught = 0;
        boolean interfaceCast = false;
        boolean nullCast = false;
        void main() {
            randomValue = (int) (Math.random() * 4);
            negativeValue = (int) -(Math.random() * 4);
            Base base = new Derived();
            derivedValue = ((Derived) base).value() + ((Base) base).value();
            Marker marker = (Marker) base;
            interfaceCast = marker == base;
            Object unknown = (Integer) base;
            Other none = (Other) null;
            nullCast = none == null;
            try {
                Other other = (Other) base;
            } catch (ClassCastException error) {
                castCaught = 1;
            }
        }
    `, castRuntime);
    assert.equal(castState.scopes[0].get('randomValue'), 3);
    assert.equal(castState.scopes[0].get('negativeValue'), -3);
    assert.equal(castState.scopes[0].get('derivedValue'), 4);
    assert.equal(castState.scopes[0].get('interfaceCast'), true);
    assert.equal(castState.scopes[0].get('nullCast'), true);
    assert.equal(castState.scopes[0].get('castCaught'), 1);

    // ── Generics (US1, T007) ──
    const genericLocalProgram = parses(`
        void main() {
            Speicher<Integer> k = new Speicher<Integer>();
        }
    `);
    const genericLocal = findNode(genericLocalProgram, 'VariableDeclaration', node => node.name === 'k');
    assert.equal(genericLocal.varType, 'Speicher');
    assert.equal(asNode(asNode(genericLocal.initializer, 'NewExpression').callee, 'Identifier').name, 'Speicher');
    const genericClassProgram = parses(`
        /*class*/
        class Pair<K, V> {
            private Array<Pair<K, V>> entries;
            Pair<K, V> get(Array<? super T> a, Box<?> b, Box<? extends Hamster> c) { return null; }
            public static <T> void replace(Array<? super T> array, T obj) {}
            Object convert(Object obj) { return (Speicher<Integer>) obj; }
            Object make() { return new Box<>(); }
        }
        class Box<T extends Hamster> {}
        class Summe implements Callable<Integer> {}
    `);
    const [pairClass, boxClass, summeClass] = genericClassProgram.classes;
    assert.deepEqual(pairClass.typeParameters, ['K', 'V']);
    assert.equal(pairClass.fields[0].varType, 'Array');
    const pairGet = pairClass.methods.find(method => method.name === 'get')!;
    assert.equal(pairGet.returnType, 'Pair');
    assert.deepEqual(pairGet.parameters.map(parameter => parameter.paramType), ['Array', 'Box', 'Box']);
    assert.deepEqual(pairGet.typeParameters, []);
    assert.deepEqual(pairClass.methods.find(method => method.name === 'replace')?.typeParameters, ['T']);
    assert.equal(findNode(pairClass, 'CastExpression').targetType, 'Speicher');
    assert.equal(asNode(findNode(pairClass, 'NewExpression').callee, 'Identifier').name, 'Box');
    assert.deepEqual(boxClass.typeParameters, ['T']);
    assert.deepEqual(summeClass.interfaces, ['Callable']);
    assert.deepEqual(summeClass.typeParameters, []);
    const genericInterface = parses('/*class*/public interface Callable<V> {}').classes[0];
    assert.equal(genericInterface.type, parser.ASTNodeType.InterfaceDecl);
    assert.deepEqual(genericInterface.typeParameters, ['V']);
    assert.equal(parses('Speicher<Integer> s = null; void main() {}').globals[0].varType, 'Speicher');
    parseFails('void main() { Speicher<> k = null; }', /Unexpected token in expression/);
    assert.equal(parser.parseExpression('a < b').type, parser.ASTNodeType.BinaryExpression);
    assert.equal(asNode(parser.parseExpression('i < n && j > m'), 'BinaryExpression').operator, '&&');
    assert.equal(asNode(parser.parseExpression('x < y == z'), 'BinaryExpression').operator, '==');

    // ── synchronized (US1, T008) ──
    const synchronizedProgram = parses([
        '/*class*/',
        'class Lager {',
        '    synchronized static void f() {}',
        '    public synchronized void g() {}',
        '    synchronized void put(ErzeugerHamster ham) {}',
        '    void aufStabWarten() {',
        '        synchronized (Territorium.getKachel(this.getReihe(),',
        '                this.getSpalte())) {',
        '            vor();',
        '        }',
        '    }',
        '}',
    ].join('\n'));
    const lagerMethods = synchronizedProgram.classes[0].methods;
    assert.equal(lagerMethods.length, 4);
    assert.ok(['synchronized', 'static'].every(modifier => lagerMethods[0].modifiers?.includes(modifier)));
    assert.ok(lagerMethods[1].modifiers?.includes('synchronized'));
    const synchronizedBlock = findNode(lagerMethods[3], parser.ASTNodeType.SynchronizedStatement);
    assert.ok(synchronizedBlock, 'synchronized block should parse to a SynchronizedStatement');
    assert.equal(synchronizedBlock.lock.type, parser.ASTNodeType.CallExpression);
    assert.deepEqual(parser.collectExecutableLines(synchronizedProgram), [7, 9]);

    // ── instanceof (US1, T010) ──
    const simpleInstanceof = asNode(parser.parseExpression('h instanceof BeuteHamster'), 'InstanceofExpression');
    assert.equal(simpleInstanceof.type, parser.ASTNodeType.InstanceofExpression);
    assert.equal(simpleInstanceof.targetType, 'BeuteHamster');
    assert.equal(simpleInstanceof.arrayDimensions, 0);
    const instanceofAnd = asNode(parser.parseExpression('a instanceof B && c'), 'BinaryExpression');
    assert.equal(instanceofAnd.operator, '&&');
    assert.equal(instanceofAnd.left.type, parser.ASTNodeType.InstanceofExpression);
    assert.equal(parser.parseExpression('!(a instanceof B)').type, parser.ASTNodeType.UnaryExpression);
    const arrayInstanceof = asNode(parser.parseExpression('x instanceof pkg.Foo[]'), 'InstanceofExpression');
    assert.equal(arrayInstanceof.targetType, 'pkg.Foo');
    assert.equal(arrayInstanceof.arrayDimensions, 1);
    assert.equal(asNode(parser.parseExpression('x instanceof Box<T>'), 'InstanceofExpression').targetType, 'Box');
    assert.equal(asNode(parser.parseExpression('x instanceof int[]'), 'InstanceofExpression').targetType, 'int');
    assert.throws(() => parser.parseExpression('x instanceof int'), /instanceof requires a reference type/);
    parses('void main() { if (hamster[i] instanceof BeuteHamster) { vor(); } }');

    // ── Array initializers (US1, T011) ──
    const isInitializer = (node: AstNode | null | undefined) => node?.type === parser.ASTNodeType.ArrayInitializer;
    /** The array initializer of the local or field `name`. */
    const initializerOf = (source: string, name: string) => {
        const declaration = searchNode(parses(source), node => 'name' in node && node.name === name && 'initializer' in node);
        return asNode((declaration as { initializer?: AstNode | null } | null)?.initializer, 'ArrayInitializer');
    };
    assert.equal(initializerOf('void main() { int[] a = { 1, 2, 3 }; }', 'a').elements.length, 3);
    assert.equal(initializerOf('void main() { int[] e = {}; }', 'e').elements.length, 0);
    assert.equal(initializerOf('void main() { int[] t = { 1, 2, }; }', 't').elements.length, 2);
    const nestedInitializer = initializerOf('void main() { int[][] m = { { 1, 2 }, { 3 } }; }', 'm');
    assert.ok(nestedInitializer.elements.every(isInitializer));
    assert.ok(isInitializer(initializerOf(
        '/*class*/ class Semaphor { private boolean[] kritisch = { false, false }; }',
        'kritisch'
    )));
    assert.ok(isInitializer(parses('boolean[] g = { true }; void main() {}').globals[0].initializer));
    assert.ok(isInitializer(initializerOf('void main() { for (int[] r = { 1 }; false;) {} }', 'r')));
    const newWithInitializer = findNode(parses('void main() { int[] n = new int[] { 1, 2 }; }'),
        parser.ASTNodeType.NewExpression);
    assert.deepEqual(newWithInitializer.dimensions, [null]);
    assert.equal(newWithInitializer.initializer?.elements.length, 2);
    const newNestedInitializer = findNode(parses('void main() { int[][] n = new int[][] { { 1 }, { 2 } }; }'),
        parser.ASTNodeType.NewExpression);
    assert.deepEqual(newNestedInitializer.dimensions, [null, null]);
    assert.ok(newNestedInitializer.initializer?.elements.every(isInitializer));
    assert.equal(findNode(parses('void main() { int[] s = new int[2]; }'),
        parser.ASTNodeType.NewExpression).initializer, null);
    parseFails('void main() { int[] a = new int[3] { 1 }; }', /Array initializer not allowed with explicit dimensions/);

    // ── Diagnostics stay precise around the new constructs (US1, T012) ──
    const errorsAt = (lines: string[]) => parser.collectProgramErrors(lines.join('\n'), { requireMain: false });
    assert.ok(errorsAt([
        'void main() {',
        '    try {',
        '        vor();',
        '    } finally {',
        '        gib();',
        '}',
    ]).length > 0, 'missing } after finally block must be reported');
    for (const brokenLine of ['    Speicher<Integer k;', '    try {} catch () {}', '    synchronized () {}']) {
        const errors = errorsAt(['void main() {', brokenLine, '}']);
        assert.ok(errors.some(error => error.token?.line === 2), 'expected an error on line 2 for: ' + brokenLine);
    }

    // ── Runtime: multiple catch clauses (US2, T021) ──
    const multiCatchState = runProgram(`
        int specific = 0;
        int second = 0;
        int general = 0;
        void main() {
            try { throw new KachelLeerException("x"); }
            catch (KachelLeerException e) { specific = specific + 1; }
            catch (HamsterException e) { general = general + 100; }
            try { throw new MauerDaException("x"); }
            catch (KachelLeerException e) { specific = specific + 100; }
            catch (MauerDaException e) { second = second + 1; }
            try { throw new KachelLeerException("x"); }
            catch (HamsterException e) { general = general + 1; }
            catch (KachelLeerException e) { specific = specific + 100; }
        }
    `);
    assert.equal(multiCatchState.scopes[0].get('specific'), 1);
    assert.equal(multiCatchState.scopes[0].get('second'), 1);
    assert.equal(multiCatchState.scopes[0].get('general'), 1);
    assert.throws(
        () => runProgram(`
            void main() {
                try { throw new MauerDaException("w"); }
                catch (KachelLeerException e) {}
                catch (MaulLeerException e) {}
            }
        `),
        error => error instanceof runner.HamsterLanguageException && error.name === 'MauerDaException'
    );

    // ── Runtime: finally on every exit path (US2, T022, T028) ──
    const finallyState = runProgram(`
        int count = 0;
        int caughtAt = 0;
        int returned = 0;
        int loops = 0;
        int overridden = 0;
        int replaced = 0;
        String order = "";
        int returnFromTry() {
            try { return 7; } finally { count = count + 1; }
        }
        int finallyOverrides() {
            try { return 1; } finally { return 2; }
        }
        void main() {
            try { vor(); } finally { count = count + 1; }
            try { throw new HamsterException("a"); }
            catch (HamsterException e) { caughtAt = count; }
            finally { count = count + 1; }
            returned = returnFromTry();
            while (true) {
                try { loops = loops + 1; break; } finally { count = count + 1; }
            }
            overridden = finallyOverrides();
            try {
                try { throw new HamsterException("inner"); }
                finally { throw new MauerDaException("replacement"); }
            } catch (MauerDaException e) { replaced = replaced + 1; }
            try {
                try { count = count + 0; }
                finally { throw new MauerDaException("after normal"); }
            } catch (MauerDaException e) { replaced = replaced + 1; }
            try {} finally { count = count + 1; }
            try {
                try { throw new HamsterException("nested"); }
                finally { order = order + "inner"; }
            } catch (HamsterException e) { order = order + "-catch"; }
            finally { order = order + "-outer"; }
        }
    `);
    const finallyGlobals = finallyState.scopes[0];
    assert.equal(finallyGlobals.get('count'), 5);
    assert.equal(finallyGlobals.get('caughtAt'), 1);
    assert.equal(finallyGlobals.get('returned'), 7);
    assert.equal(finallyGlobals.get('loops'), 1);
    assert.equal(finallyGlobals.get('overridden'), 2);
    assert.equal(finallyGlobals.get('replaced'), 2);
    assert.equal(finallyGlobals.get('order'), 'inner-catch-outer');
    assert.equal(finallyState.scopes.length, 1);
    const uncaughtFinallyState = runner.createRunnerState(parses(`
        int count = 0;
        void main() {
            try { throw new MauerDaException("u"); } finally { count = count + 1; }
        }
    `), createRuntime());
    assert.throws(
        () => { while (runner.executeRunnerStep(uncaughtFinallyState)) { /* run to the end */ } },
        error => error instanceof runner.HamsterLanguageException && error.name === 'MauerDaException'
    );
    assert.equal(uncaughtFinallyState.scopes[0].get('count'), 1);

    // ── Known gaps: out-of-scope constructs report a targeted, tagged error (US4, T036) ──
    const knownGapCases: [string, string, RegExp][] = [
        ['/*object-oriented program*/enum E { A(1) } void main() {}', 'enum-body', /Enums with constructors, fields, or methods are not supported/],
        ['/*class*/ class C { enum E { A; void f() {} } }', 'enum-body', /Enums with constructors, fields, or methods are not supported/],
        ['/*class*/ enum E { A { } }', 'enum-body', /Enums with constructors, fields, or methods are not supported/],
    ];
    for (const [source, code, pattern] of knownGapCases) {
        const error = parseFails(source, pattern);
        assert.equal(error.unsupportedConstruct, code, 'unsupportedConstruct for: ' + source);
        const diagnostics = parser.collectProgramErrors(source, { requireMain: false });
        assert.ok(
            diagnostics.some(diagnostic => diagnostic.unsupportedConstruct === code &&
                (diagnostic.token?.line ?? diagnostic.line) === 1 &&
                (diagnostic.token?.column ?? diagnostic.column ?? 0) > 0),
            'expected a located diagnostic for: ' + source
        );
    }
    assert.equal(parses('/*class*/ class C { int a = 1, b = 2; }').classes[0].fields.length, 2);

    // instanceof is read-only, so debugger hover/watch evaluation allows it (US2, T026).
    assert.equal(
        runner.evaluateExpression(parser.parseExpression('value instanceof Object'), expressionState, 1),
        true
    );
    assert.equal(
        runner.evaluateExpression(parser.parseExpression('items instanceof int[]'), expressionState, 1),
        true
    );

    // ── Runtime: instanceof (US2, T023) ──
    const instanceofState = runProgram(`
        interface Marker {}
        class Base {}
        class Derived extends Base implements Marker {}
        class Other {}
        class MyHamster extends Hamster {}
        boolean[] results = null;
        void main() {
            Base derived = new Derived();
            Base base = new Base();
            Base nothing = null;
            results = new boolean[12];
            results[0] = derived instanceof Base;
            results[1] = derived instanceof Derived;
            results[2] = derived instanceof Marker;
            results[3] = base instanceof Derived;
            results[4] = derived instanceof Other;
            results[5] = nothing instanceof Base;
            results[6] = "text" instanceof String;
            results[7] = derived instanceof Object;
            results[8] = Hamster.getStandardHamster() instanceof Hamster;
            results[9] = new MyHamster() instanceof Hamster;
            results[10] = new int[2] instanceof int[];
            results[11] = new int[2] instanceof Base;
        }
    `);
    assert.deepEqual(instanceofState.scopes[0].get('results'), [
        true, true, true, false, false, false, true, true, true, true, true, false,
    ]);

    // ── Runtime: array initializers (US2, T024) ──
    const initializerState = runProgram(`
        class Semaphor {
            boolean[] kritisch = { false, false };
            boolean[] get() { return kritisch; }
        }
        int[] flat = null;
        int[][] nested = null;
        int[] empty = null;
        int[] ordered = null;
        int[] fromNew = null;
        int[][] fromNewNested = null;
        boolean[] fieldValue = null;
        boolean[] folded = { true, false };
        int counter = 0;
        int next() {
            counter = counter + 1;
            return counter;
        }
        void main() {
            int[] localFlat = { 1, 2, 3 };
            int[][] localNested = { { 1, 2 }, { 3 } };
            int[] localEmpty = {};
            int[] localOrdered = { next(), next() };
            flat = localFlat;
            nested = localNested;
            empty = localEmpty;
            ordered = localOrdered;
            fromNew = new int[] { 4, 5 };
            fromNewNested = new int[][] { { 1 }, { 2 } };
            fieldValue = new Semaphor().get();
        }
    `);
    const initializerGlobals = initializerState.scopes[0];
    assert.deepEqual(initializerGlobals.get('flat'), [1, 2, 3]);
    assert.deepEqual(initializerGlobals.get('nested'), [[1, 2], [3]]);
    assert.deepEqual(initializerGlobals.get('empty'), []);
    assert.deepEqual(initializerGlobals.get('ordered'), [1, 2]);
    assert.deepEqual(initializerGlobals.get('fromNew'), [4, 5]);
    assert.deepEqual(initializerGlobals.get('fromNewNested'), [[1], [2]]);
    assert.deepEqual(initializerGlobals.get('fieldValue'), [false, false]);
    assert.deepEqual(initializerGlobals.get('folded'), [true, false]);

    // ── Runtime: generics are erased (US3, T030) ──
    const genericRuntimeSource = `
        class Box<T> {
            T value;
            T empty;
            Box(T v) { value = v; }
            T get() { return value; }
            T getEmpty() { return empty; }
        }
        class Util {
            static <T> T first(Box<T> box) { return box.get(); }
        }
        int fromInt = 0;
        int fromStatic = 0;
        boolean emptyIsNull = false;
        void main() {
            Box<Integer> ints = new Box<Integer>(5);
            fromInt = ints.get();
            fromStatic = Util.first(ints);
            Box<Box<Integer>> boxes = new Box<Box<Integer>>(ints);
            emptyIsNull = boxes.getEmpty() == null;
        }
    `;
    let erasedRuntimeSource = genericRuntimeSource;
    while (/<[^<>]*>/.test(erasedRuntimeSource)) {
        erasedRuntimeSource = erasedRuntimeSource.replace(/<[^<>]*>/g, '');
    }
    const genericResults = ['fromInt', 'fromStatic', 'emptyIsNull']
        .map(name => runProgram(genericRuntimeSource).scopes[0].get(name));
    const erasedResults = ['fromInt', 'fromStatic', 'emptyIsNull']
        .map(name => runProgram(erasedRuntimeSource).scopes[0].get(name));
    assert.deepEqual(genericResults, [5, 5, true]);
    assert.deepEqual(genericResults, erasedResults);

    // ── Runtime: synchronized (US3, T031) ──
    const synchronizedState = runProgram(`
        class Counter {
            synchronized void inc() { methodCalls = methodCalls + 1; }
        }
        int locks = 0;
        int bodies = 0;
        int fromReturn = 0;
        int afterBreak = 0;
        int methodCalls = 0;
        Object lock() {
            locks = locks + 1;
            return new Object();
        }
        int guarded() {
            synchronized (lock()) { return 42; }
        }
        void main() {
            for (int i = 0; i < 3; i++) {
                synchronized (lock()) { bodies = bodies + 1; }
            }
            fromReturn = guarded();
            while (true) {
                synchronized (lock()) { break; }
            }
            afterBreak = 1;
            new Counter().inc();
        }
    `);
    const synchronizedGlobals = synchronizedState.scopes[0];
    assert.equal(synchronizedGlobals.get('locks'), 5);
    assert.equal(synchronizedGlobals.get('bodies'), 3);
    assert.equal(synchronizedGlobals.get('fromReturn'), 42);
    assert.equal(synchronizedGlobals.get('afterBreak'), 1);
    assert.equal(synchronizedGlobals.get('methodCalls'), 1);
    assert.throws(
        () => runProgram('void main() { synchronized (null) {} }'),
        error => error instanceof runner.HamsterLanguageException && error.name === 'NullPointerException'
    );

    // ── long literals (002, T003) ──
    parses('void main() { int x = 0L; }');
    const longLiteral = parser.parseExpression('9223372036854775807L');
    assert.equal(longLiteral.type, parser.ASTNodeType.Literal);
    // Long.MAX_VALUE, which a number can only hold rounded.
    // eslint-disable-next-line no-loss-of-precision
    assert.equal(longLiteral.value, 9223372036854775807);
    assert.equal(asNode(parser.parseExpression('7l'), 'Literal').value, 7);
    assert.equal(runProgram(`
        int x = 0;
        void main() { x = 5L + 1; }
    `).scopes[0].get('x'), 6);

    // ── Several declarators in one declaration (002, T005) ──
    const declarationGroup = findNode(parses('void main() { MeinHamster paul = null, willi = null; }'),
        parser.ASTNodeType.VariableDeclarationGroup);
    assert.deepEqual(declarationGroup.declarations.map(declaration => declaration.name), ['paul', 'willi']);
    assert.ok(declarationGroup.declarations.every(declaration => declaration.varType === 'MeinHamster'));
    assert.deepEqual(parses('int a = 1, b = 2; void main() {}').globals.map(global => global.name), ['a', 'b']);
    const declaratorState = runProgram(`
        int second = 0;
        int loops = 0;
        void main() {
            int a = 1, b = a + 1;
            second = b;
            for (int i = 0, j = 3; i < j; i++) {
                loops = loops + 1;
            }
        }
    `);
    assert.equal(declaratorState.scopes[0].get('second'), 2);
    assert.equal(declaratorState.scopes[0].get('loops'), 3);
    assert.deepEqual(parser.collectExecutableLines(parses([
        'void main() {',
        '    int a = 1,',
        '        b = 2;',
        '}',
    ].join('\n'))), [2, 3]);

    // ── Qualified type names resolve by simple name (002, T008) ──
    const qualifiedLocal = findNode(parses('void main() { reversi.ReversiHamster paul = null; }'),
        parser.ASTNodeType.VariableDecl);
    assert.equal(qualifiedLocal.varType, 'ReversiHamster');
    const qualifiedClass = parses(`
        /*class*/
        class C extends pkg.Base implements pkg.Marker, other.Named<T> {
            java.util.Calendar calendar;
            a.b.Box make(a.b.Box box) { return box; }
        }
    `).classes[0];
    assert.equal(qualifiedClass.fields[0].varType, 'Calendar');
    assert.equal(qualifiedClass.methods[0].returnType, 'Box');
    assert.equal(qualifiedClass.methods[0].parameters[0].paramType, 'Box');
    assert.equal(qualifiedClass.superClass, 'Base');
    assert.deepEqual(qualifiedClass.interfaces, ['Marker', 'Named']);
    assert.equal(findNode(parses('void main() { Territorium.getAnzahlReihen(); }'),
        parser.ASTNodeType.ExpressionStmt).expression.type, parser.ASTNodeType.CallExpression);
    assert.equal(findNode(parses('void main() { a.b = 1; }'),
        parser.ASTNodeType.Assignment).target.type, parser.ASTNodeType.MemberExpression);
    const qualifiedState = runProgram(`
        class Box {
            int value;
            Box(int v) { value = v; }
            int get() { return value; }
        }
        class Outer {
            class Inner {
                int answer() { return 42; }
            }
        }
        int result = 0;
        int nested = 0;
        void main() {
            pkg.Box b = new pkg.Box(4);
            result = b.get();
            Outer.Inner inner = new Outer.Inner();
            nested = inner.answer();
        }
    `);
    assert.equal(qualifiedState.scopes[0].get('result'), 4);
    assert.equal(qualifiedState.scopes[0].get('nested'), 42);

    // ── Class literals and getClass() (002, T011) ──
    assert.equal(findNode(parses('void main() { Object o = Hamster.class; }'), parser.ASTNodeType.ClassLiteral).typeName, 'Hamster');
    assert.equal(asNode(parser.parseExpression('pkg.Foo.class'), 'ClassLiteral').typeName, 'Foo');
    const classLiteralState = runProgram(`
        class Foo {}
        class Bar {}
        boolean same = false;
        boolean fooMatches = false;
        boolean barMatches = true;
        boolean missingSame = false;
        int locked = 0;
        void main() {
            same = Foo.class == Foo.class;
            fooMatches = new Foo().getClass() == Foo.class;
            barMatches = new Bar().getClass() == Foo.class;
            missingSame = Missing.class == Missing.class;
            synchronized (Foo.class) { locked = locked + 1; }
        }
    `);
    const classLiteralGlobals = classLiteralState.scopes[0];
    assert.equal(classLiteralGlobals.get('same'), true);
    assert.equal(classLiteralGlobals.get('fooMatches'), true);
    assert.equal(classLiteralGlobals.get('barMatches'), false);
    assert.equal(classLiteralGlobals.get('missingSame'), true);
    assert.equal(classLiteralGlobals.get('locked'), 1);
    parseFails('void main() { Object o = (a + b).class; }', /Expected type name before \.class/);

    // ── for-each loops over arrays and runtime collections (002, T014) ──
    const forEachNode = findNode(parses('/*class*/ class C { Belegung[] belegungen; void f() { for (Belegung b : this.belegungen) {} } }'),
        parser.ASTNodeType.ForEachStatement);
    assert.equal(forEachNode.varType, 'Belegung');
    assert.equal(forEachNode.name, 'b');
    assert.equal(forEachNode.iterable.type, parser.ASTNodeType.MemberExpression);
    const forEachState = runProgram(`
        int sum = 0;
        int firstOnly = 0;
        int found = 0;
        int nestedSum = 0;
        int findFirstAbove(int[] values, int limit) {
            for (int value : values) {
                if (value > limit) return value;
            }
            return -1;
        }
        void main() {
            int[] xs = { 1, 2, 3 };
            for (int x : xs) { sum = sum + x; }
            for (int x : xs) { firstOnly = firstOnly + x; break; }
            found = findFirstAbove(xs, 1);
            int[][] grid = { { 1, 2 }, { 3 } };
            for (int[] row : grid) {
                for (int cell : row) { nestedSum = nestedSum + cell; }
            }
        }
    `);
    const forEachGlobals = forEachState.scopes[0];
    assert.equal(forEachGlobals.get('sum'), 6);
    assert.equal(forEachGlobals.get('firstOnly'), 1);
    assert.equal(forEachGlobals.get('found'), 2);
    assert.equal(forEachGlobals.get('nestedSum'), 6);
    assert.equal(forEachState.scopes.length, 1);
    assert.throws(
        () => runProgram('void main() { int[] xs = null; for (int x : xs) {} }'),
        /Cannot iterate over null/
    );
    assert.throws(
        () => runProgram('void main() { for (Object value : new HashMap()) {} }'),
        /for-each over HashMap is not supported \(arrays and collections only\)/
    );
    assert.deepEqual(parser.collectExecutableLines(parses([
        'void main() {',
        '    for (int x : xs) {',
        '        vor();',
        '    }',
        '}',
    ].join('\n'))), [2, 3]);
    assert.ok(parser.collectProgramErrors('void main() {\n    for (int x : ) {}\n}', { requireMain: false })
        .some(error => error.token?.line === 2), 'malformed for-each must report a located error');

    // ── varargs parameters (002, T017) ──
    const varargsParameter = parses('/*class*/ class C { void f(int first, int... rest) {} }')
        .classes[0].methods[0].parameters;
    assert.deepEqual(varargsParameter.map(parameter => parameter.isVarargs), [false, true]);
    const addAllMethod = parses(`
        /*class*/public class Arrays {
            public static <T> void addAll(Array<? super T> array,
                    T... elements) {
                for (T element : elements) {
                    array.add(element);
                }
            }
        }
    `).classes[0].methods[0];
    assert.equal(addAllMethod.parameters[1].isVarargs, true);
    assert.equal(addAllMethod.parameters[1].paramType, 'T');
    parseFails('void f(int... a, int b) {} void main() {}', /Varargs parameter must be last/);
    parseFails('/*class*/ class C { void f(int... a, int b) {} }', /Varargs parameter must be last/);
    const varargsState = runProgram(`
        class Box {
            int count = 0;
            int total = 0;
            void add(int value) {
                count = count + 1;
                total = total + value;
            }
        }
        class Arrays {
            static void addAll(Box box, int... elements) {
                for (int element : elements) {
                    box.add(element);
                }
            }
        }
        class Bag {
            int size;
            Bag(int... items) { size = items.length; }
        }
        int none = -1;
        int one = -1;
        int many = -1;
        int passedArray = -1;
        int exact = -1;
        int packed = -1;
        int packedNone = -1;
        int boxCount = -1;
        int boxTotal = -1;
        int bagSize = -1;
        int emptyBagSize = -1;
        int sum(int... values) {
            int total = 0;
            for (int value : values) { total = total + value; }
            return total;
        }
        int pick(int value) { return 1; }
        int pick(int... values) { return 2; }
        void main() {
            none = sum();
            one = sum(1);
            many = sum(1, 2, 3);
            passedArray = sum(new int[] { 4, 5 });
            exact = pick(5);
            packed = pick(5, 6);
            packedNone = pick();
            Box box = new Box();
            Arrays.addAll(box, 1, 2);
            boxCount = box.count;
            boxTotal = box.total;
            bagSize = new Bag(7, 8, 9).size;
            emptyBagSize = new Bag().size;
        }
    `);
    const varargsGlobals = varargsState.scopes[0];
    assert.deepEqual(
        ['none', 'one', 'many', 'passedArray', 'exact', 'packed', 'packedNone',
            'boxCount', 'boxTotal', 'bagSize', 'emptyBagSize'].map(name => varargsGlobals.get(name)),
        [0, 1, 6, 9, 1, 2, 2, 2, 3, 3, 0]
    );

    // ── Constant-only enums (002, T020) ──
    assert.equal(parser.UnsupportedConstruct.EnumBody, 'enum-body');
    const topLevelEnum = parses('/*object-oriented program*/enum Richtung { NORD, WEST, SUED, OST } void main() {}').classes[0];
    assert.equal(topLevelEnum.isEnum, true);
    assert.equal(topLevelEnum.name, 'Richtung');
    assert.deepEqual(topLevelEnum.enumConstants, ['NORD', 'WEST', 'SUED', 'OST']);
    assert.deepEqual(parses('/*class*/ enum E { A, B, }').classes[0].enumConstants, ['A', 'B']);
    assert.deepEqual(parses('/*class*/ public enum E { A, B; }').classes[0].enumConstants, ['A', 'B']);
    assert.deepEqual(parses('/*class*/ enum E {}').classes[0].enumConstants, []);
    const nestedEnum = parses('/*class*/ class C { enum Farbe { ROT, BLAU } }').classes[0].nestedClasses[0];
    assert.equal(nestedEnum.isEnum, true);
    parseFails('/*object-oriented program*/enum E { , } void main() {}', /Expected enum constant name/);
    const enumState = runProgram(`
        enum Richtung { NORD, WEST, SUED, OST }
        class Kompass {
            Richtung richtung;
            Kompass(Richtung r) { richtung = r; }
            boolean zeigtNachWesten() { return richtung == Richtung.WEST; }
        }
        boolean sameConstant = false;
        boolean different = false;
        String name = "";
        int ordinal = -1;
        String text = "";
        String concatenated = "";
        int count = -1;
        String order = "";
        boolean freshCopy = false;
        boolean fromValueOf = false;
        int compared = 0;
        boolean westward = false;
        int switched = -1;
        boolean isRichtung = false;
        boolean equalsCheck = false;
        void main() {
            Richtung r = Richtung.OST;
            sameConstant = r == Richtung.OST;
            different = r != Richtung.WEST;
            name = r.name();
            ordinal = r.ordinal();
            text = r.toString();
            concatenated = "" + r;
            Richtung[] all = Richtung.values();
            count = all.length;
            for (Richtung each : all) { order = order + each.name() + ","; }
            all[0] = null;
            freshCopy = Richtung.values()[0] == Richtung.NORD;
            fromValueOf = Richtung.valueOf("SUED") == Richtung.SUED;
            compared = Richtung.NORD.compareTo(Richtung.SUED);
            westward = new Kompass(Richtung.WEST).zeigtNachWesten();
            switch (r) {
                case NORD: switched = 0; break;
                case OST: switched = 3; break;
                default: switched = 9;
            }
            isRichtung = r instanceof Richtung;
            equalsCheck = r.equals(Richtung.OST);
        }
    `);
    const enumGlobals = enumState.scopes[0];
    assert.deepEqual(
        ['sameConstant', 'different', 'name', 'ordinal', 'text', 'concatenated', 'count', 'order',
            'freshCopy', 'fromValueOf', 'compared', 'westward', 'switched', 'isRichtung', 'equalsCheck']
            .map(globalName => enumGlobals.get(globalName)),
        [true, true, 'OST', 3, 'OST', 'OST', 4, 'NORD,WEST,SUED,OST,', true, true, -2, true, 3, true, true]
    );
    assert.throws(
        () => runProgram('enum Richtung { NORD } void main() { Richtung r = Richtung.valueOf("X"); }'),
        /No enum constant Richtung\.X/
    );
    assert.throws(
        () => runProgram('enum Richtung { NORD } void main() { Object r = new Richtung(); }'),
        /Cannot instantiate enum Richtung/
    );
    const enumModuleState = runner.createRunnerState(
        parses('int position = -1; void main() { position = Farbe.BLAU.ordinal(); }'),
        createRuntime(),
        [parser.parseProgram('/*class*/ public enum Farbe { ROT, BLAU }', { requireMain: false, strict: true })]
    );
    while (runner.executeRunnerStep(enumModuleState)) { /* run to the end */ }
    assert.equal(enumModuleState.scopes[0].get('position'), 1);

    // ── program/thread state split (003-cooperative-threads, T016) ──────────
    // The split must be invisible to single-threaded programs: `createRunnerState`
    // still returns a usable thread state, globals still live in `scopes[0]`, and
    // that Map is the one shared globals scope on the program state.
    const splitState = runner.createRunnerState(
        parses('int total = 0; void main() { total = 7; }'),
        createRuntime()
    );
    while (runner.executeRunnerStep(splitState)) { /* run to the end */ }
    assert.equal(splitState.scopes[0].get('total'), 7);
    assert.equal(splitState.scopes[0], splitState.programState.globalScope,
        'scopes[0] must be the shared globals Map, not a copy');
    assert.equal(splitState.staticFields, splitState.programState.staticFields);
    assert.equal(splitState.programState.scheduler, null,
        'no scheduler is attached unless the caller injects one');

    // A program that starts no hamster behaves exactly as before, including the
    // runaway-loop guard, which is now a per-thread progress budget.
    assert.throws(
        () => {
            const spinState = runner.createRunnerState(
                parses('void main() { int i = 0; while (true) { i = i + 1; } }'),
                createRuntime()
            );
            while (runner.executeRunnerStep(spinState)) { /* run to the end */ }
        },
        /Loop iteration limit exceeded/
    );

    console.log('Language smoke checks passed');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
