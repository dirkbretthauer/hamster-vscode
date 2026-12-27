import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { collectDiagnostics } from '../lang/hamster-semantics.ts';
import type { PanelToHostMessage } from '../src/webviewProtocol.ts';

const messagesFor = (source: string) =>
    collectDiagnostics(source, { requireMain: false }).map(error => error.message.replace(/ \(line.*$/, ''));

test('reports unknown functions and variables with a location', () => {
    const errors = collectDiagnostics('void main() {\n  vro();\n  x = 1;\n}', { requireMain: false });
    assert.equal(errors.length, 2);
    assert.match(errors[0].message, /Unknown function 'vro'/);
    assert.equal(errors[0].token?.line, 2);
    assert.equal(errors[0].token?.length, 3);
    assert.match(errors[1].message, /Unknown variable 'x'/);
});

test('reports wrong argument counts for user functions', () => {
    assert.deepEqual(
        messagesFor('void f(int a, int b) {}\nvoid main() { f(1); }'),
        ["Function 'f' expects 2 argument(s) but got 1"]
    );
});

test('accepts varargs, overloads and hamster builtins', () => {
    assert.deepEqual(messagesFor(`
        void v(int... xs) {}
        void o(int a) {}
        void o(int a, int b) {}
        void main() { v(); v(1, 2, 3); o(1); o(1, 2); vor(); linksUm(); }
    `), []);
});

test('reports trivial literal type mismatches', () => {
    assert.deepEqual(
        messagesFor('void main() { int a = true; boolean b = 1; String s = 5; double d = 1; }'),
        [
            'Type mismatch: cannot convert boolean to int',
            'Type mismatch: cannot convert int to boolean',
            'Type mismatch: cannot convert int to String',
        ]
    );
});

test('reports duplicate classes', () => {
    assert.deepEqual(messagesFor('class A {}\nclass A {}\nvoid main() {}'), ["Duplicate class 'A'"]);
});

test('does not flag fields, enum constants, array length or Object methods', () => {
    assert.deepEqual(messagesFor(`
        enum Color { RED, GREEN }
        class Worker extends Hamster {
            int count;
            void run() { count = count + 1; vor(); wait(); }
        }
        void main() { int[] a = new int[2]; int n = a.length; Color c = Color.RED; }
    `), []);
});

test('skips unknown-name checks when imports may supply names', () => {
    assert.deepEqual(messagesFor('import other.Lib;\nvoid main() { helper(); }'), []);
    assert.deepEqual(messagesFor('void main() { reversi.Regeln.go(); }'), []);
});

test('syntax errors suppress the semantic pass', () => {
    const errors = collectDiagnostics('void main() { int a = ; vro(); }', { requireMain: false });
    assert.equal(errors.length, 1);
    assert.doesNotMatch(errors[0].message, /Unknown function/);
});

test('library members inherited through a class chain or enclosing class are not flagged', () => {
    assert.deepEqual(messagesFor(`
        class A extends Thread {}
        class B extends A { public void run() { start(); } }
        class W extends Thread { class Inner { void f() { start(); sleep(5); } } }
        class Z { void start(int x) {} }
        class V extends Thread { public void run() { start(); } }
        void main() {}
    `), []);
});

test('same-named nested classes in different outer classes are not duplicates', () => {
    assert.deepEqual(messagesFor('class A { class I {} }\nclass B { class I {} }\nvoid main() {}'), []);
});

test('lowercase class qualifiers, package paths and Hamster statics are accepted', () => {
    assert.deepEqual(messagesFor(`
        class util { static int n; }
        class M extends Hamster { void f() { int c = getAnzahlHamster(); } }
        void main() { int a = util.n; Hamster h = new de.hamster.debugger.model.Hamster(); }
    `), []);
});

test('varargs arity message and mismatch underline length', () => {
    assert.deepEqual(
        messagesFor('void v(int a, int... xs) {}\nvoid main() { v(); }'),
        ["Function 'v' expects at least 1 argument(s) but got 0"]
    );
    const [error] = collectDiagnostics('void main() { int a = "hello"; }', { requireMain: false });
    assert.equal(error.token?.length, '"hello"'.length);
});

test('reports a non-void method that can end without return', () => {
    const missing = (body: string) => messagesFor(`int f(int n) { ${body} }`);
    const error = ["Missing return statement in 'f'"];
    assert.deepEqual(missing('if (n > 0) { return 1; }'), error);
    assert.deepEqual(missing('while (true) { if (vornFrei()) break; }'), error);
    assert.deepEqual(missing('while (vornFrei()) { vor(); }'), error);
    assert.deepEqual(missing('switch (n) { case 1: return 1; case 2: return 2; }'), error);
    assert.deepEqual(missing('switch (n) { case 1: break; default: return 2; }'), error);
    assert.deepEqual(missing('try { return 1; } catch (Exception e) { vor(); }'), error);
    assert.deepEqual(missing('boolean weiter = true; while (weiter) { weiter = vornFrei(); }'), error);
    const located = collectDiagnostics('class A {\n  int get() { vor(); }\n}', { requireMain: false });
    assert.deepEqual([located[0].token?.line, located[0].token?.column, located[0].token?.length], [2, 7, 3]);
});

test('accepts every way a method body can avoid completing normally', () => {
    for (const body of [
        'if (n > 0) { return 1; } else { return 2; }',
        'while (true) { vor(); }',
        'for (;;) { vor(); }',
        'do { vor(); } while (true);',
        'switch (n) { case 1: return 1; default: return 2; }',
        'try { return 1; } catch (Exception e) { return 2; }',
        'try { vor(); } finally { return 1; }',
        'throw new RuntimeException("x");',
        // `ewig` may be final, which makes the loop endless for javac.
        'boolean ewig = true; while (ewig) { vor(); }',
    ]) {
        assert.deepEqual(messagesFor(`int f(int n) { ${body} }`), [], body);
    }
    assert.deepEqual(messagesFor('class A { int n; A() { n = 1; } void g() { } }'), []);
});

test('reports locals read before they are definitely assigned, once each', () => {
    const uninitialised = (body: string) => messagesFor(`void main() { int x; ${body} }`);
    const error = ["Variable 'x' might not have been initialized"];
    assert.deepEqual(uninitialised('if (vornFrei()) { x = 1; } schreib("" + x); schreib("" + x);'), error);
    assert.deepEqual(uninitialised('x += 1;'), error);
    assert.deepEqual(uninitialised('x = x + 1;'), error);
    assert.deepEqual(uninitialised('x++;'), error);
    assert.deepEqual(uninitialised('for (int i = 0; i < 3; i++) { x = i; } schreib("" + x);'), error);
    assert.deepEqual(uninitialised('switch (getReihe()) { case 1: x = 1; break; case 2: x = 2; } schreib("" + x);'), error);
    assert.deepEqual(uninitialised('try { x = 1; } catch (Exception e) { vor(); } schreib("" + x);'), error);
});

test('accepts locals assigned on every path that reaches the read', () => {
    for (const body of [
        'if (vornFrei()) { x = 1; } else { x = 2; } schreib("" + x);',
        'do { x = 1; } while (vornFrei()); schreib("" + x);',
        'while (true) { x = 1; break; } schreib("" + x);',
        'switch (getReihe()) { case 1: x = 1; break; default: x = 2; } schreib("" + x);',
        'try { x = 1; } catch (Exception e) { x = 2; } schreib("" + x);',
        'try { vor(); } finally { x = 1; } schreib("" + x);',
        'while (true) { try { break; } finally { x = 1; } } schreib("" + x);',
        'if (vornFrei()) { return; } else { x = 1; } schreib("" + x);',
    ]) {
        assert.deepEqual(messagesFor(`void main() { int x; ${body} }`), [], body);
    }
    // DEBUG may be a constant `true`, for which javac skips the empty else path.
    assert.deepEqual(messagesFor('boolean DEBUG = true;\nvoid main() { int x; if (DEBUG) { x = 1; } schreib("" + x); }'), []);
    assert.deepEqual(messagesFor('void f(int x) { schreib("" + x); }\nvoid main() { int[] a = {1}; for (int v : a) { f(v); } }'), []);
});

test('continue ends the path through the loop body without hiding later reads', () => {
    const uninitialised = ["Variable 'x' might not have been initialized"];
    assert.deepEqual(messagesFor('void main() { int x; do { if (vornFrei()) continue; x = 1; } while (x > 0); }'), uninitialised);
    assert.deepEqual(messagesFor('void main() { int x; do { x = 1; if (vornFrei()) continue; } while (x > 0); }'), []);
    assert.deepEqual(messagesFor('void main() { for (int i = 0; i < 3; i++) { if (i == 1) continue; vor(); } }'), []);
    assert.deepEqual(messagesFor("void main() { char c = 'a'; int n = 'b'; String s = 'c'; }"), [
        'Type mismatch: cannot convert char to String',
    ]);
    assert.deepEqual(messagesFor('void main() { continue; }'), ['continue is only valid inside a loop']);
    assert.deepEqual(
        messagesFor('void main() { switch (1) { default: continue; } }'),
        ['continue is only valid inside a loop']
    );
});

test('a local read in its own initializer is reported, not looped on', { timeout: 2000 }, () => {
    assert.deepEqual(
        messagesFor('void main() { int a = a; if (a > 0) { vor(); } }'),
        ["Variable 'a' might not have been initialized"]
    );
    let chain = 'int x0 = 1; ';
    for (let index = 1; index <= 30; index++) chain += `int x${index} = x${index - 1} + x${index - 1}; `;
    assert.deepEqual(messagesFor(`void main() { ${chain} while (x30 > 0) { vor(); } }`), []);
});

function moduleUrl(source: string) {
    return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

/** The parts of a DOM element the simulator's bootstrap touches. */
interface FakeElement {
    children: FakeElement[];
    textContent: string;
    [member: string]: unknown;
}

function fakeElement(): FakeElement {
    return {
        children: [] as FakeElement[],
        textContent: '',
        value: '',
        classList: { add() {}, remove() {}, toggle() {} },
        style: { setProperty() {} },
        addEventListener() {},
        getAttribute() { return null; },
        getContext() { return {}; },
        focus() {},
        appendChild(child: FakeElement) { this.children.push(child); },
        removeChild(child: FakeElement) { this.children.splice(this.children.indexOf(child), 1); },
        get firstChild() { return this.children[0] ?? null; },
        set innerHTML(_value: string) { this.children.length = 0; },
    };
}

test('the simulator compile command reports diagnostics without rejecting valid class modules', async () => {
    const savedGlobals = ['window', 'document', 'acquireVsCodeApi']
        .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    const elements = new Map<string, FakeElement>();
    const listeners = new Map<string, (event: { data: unknown }) => void>();
    const messages: PanelToHostMessage[] = [];
    Object.assign(globalThis, {
        document: {
            getElementById(id: string) {
                if (!elements.has(id)) elements.set(id, fakeElement());
                return elements.get(id);
            },
            createElement: fakeElement,
            querySelectorAll: () => [],
        },
        window: {
            addEventListener(type: string, listener: (event: { data: unknown }) => void) { listeners.set(type, listener); },
        },
        acquireVsCodeApi: () => ({ postMessage: (message: PanelToHostMessage) => messages.push(message) }),
    });

    try {
        // Counts runner setups by standing in for the runner module the simulator imports.
        const runnerUrl = JSON.stringify(new URL('../lang/hamster-runner.ts', import.meta.url).href);
        const countingRunnerUrl = moduleUrl(`
            import { createRunnerState as create } from ${runnerUrl};
            export * from ${runnerUrl};
            export const setups = { count: 0 };
            export function createRunnerState(...args) { setups.count++; return create(...args); }
        `);
        const { setups } = await import(countingRunnerUrl) as { setups: { count: number } };

        const stubUrl = moduleUrl(`
            export function createSimulatorEngine() {
                const state = { terminal: {}, terrain: { hamsters: [] } };
                return {
                    engine: { hasRunSnapshot: () => false },
                    initEngine() {},
                    getEngineState: () => state,
                };
            }
            export function createHamsterRuntime() { return { callBuiltin() {} }; }
            export function createSimulatorRenderer() {
                return { setZoom() {}, render() {}, getCellSize: () => 32 };
            }
            export function hamsterLogColor() {}
            export const DEFAULT_CELL_SIZE = 32, ZOOM_STEP = 4;
            export function createDebuggerController() { return { isActive: () => false, programStopped() {} }; }
            export function createTerrainPicker() { return { showLoaded() {}, showNewTerritory() {}, setList() {}, setEdited() {}, setReloadPending() {} }; }
            export function createTaskPanel() { return { show() {}, hide() {} }; }
            export function eventToCell() {}
            export function updateHoverText() {}
            export function readCornAmount() {}
        `);
        // A data: module resolves only absolute URLs, so the real language modules get theirs.
        const withLanguageUrls = (source: string) => source.replace(/'(?:\.\.\/)+(lang\/[\w-]+\.ts)'/g, (_, file: string) =>
            file === 'lang/hamster-runner.ts'
                ? JSON.stringify(countingRunnerUrl)
                : JSON.stringify(new URL('../' + file, import.meta.url).href));
        const readSimulatorModule = (file: string) => withLanguageUrls(stripTypeScriptTypes(readFileSync(
            new URL('../src/webview/simulator/' + file, import.meta.url), 'utf8')));
        const sessionUrl = moduleUrl(readSimulatorModule('session.ts'));
        let simulator = readSimulatorModule('index.ts').replace("'./session.ts'", JSON.stringify(sessionUrl));
        for (const specifier of [
            './engine.ts', './runtime.ts', './renderer.ts', './debugger.ts', './terrainPicker.ts', './taskPanel.ts',
            '../shared/terrainHitTest.ts',
        ]) {
            simulator = simulator.replace(`'${specifier}'`, JSON.stringify(stubUrl));
        }
        simulator = simulator.replace("'../../webviewProtocol.ts'",
            JSON.stringify(new URL('../src/webviewProtocol.ts', import.meta.url).href));
        await import(moduleUrl(simulator));
        const send = (message: unknown) => listeners.get('message')!({ data: message });
        const compile = (source: string, classSources: string[] = []) => {
            send({ type: 'loadProgram', source, classSources });
            messages.length = 0;
            setups.count = 0;
            send({ type: 'command', command: 'compile' });
            return {
                status: elements.get('status')!.textContent,
                log: elements.get('log')!.children.map(child => child.textContent),
                messages: [...messages],
                runnerSetups: setups.count,
            };
        };

        const semantic = compile('void main() {\n  int value = true;\n  missing();\n}');
        assert.equal(semantic.status, 'Compile failed (2 errors)');
        assert.match(semantic.log[0], /^Compile error: Type mismatch.*line 2/);
        assert.match(semantic.log[1], /Unknown function 'missing'.*line 3/);
        assert.ok(semantic.messages.some(message => message.type === 'highlightLine' && message.line === 2));
        assert.ok(semantic.messages.some(message =>
            message.type === 'error' && /^Compilation failed with 2 errors/.test(message.message)));
        assert.ok(!semantic.messages.some(message => message.type === 'info'));
        assert.equal(semantic.runnerSetups, 0);

        const syntax = compile('void main() {\n  int a = ;\n  int b = ;\n}');
        assert.equal(syntax.status, 'Compile failed (2 errors)');
        assert.equal(syntax.log.length, 2);
        assert.equal(syntax.runnerSetups, 0);

        const missingMain = compile('/*object-oriented program*/ class Helper {}');
        assert.match(missingMain.log[0], /must define void main/);
        assert.equal(missingMain.runnerSetups, 0);

        const classProgram = compile('/*class*/ class Helper { int value() { return 7; } }');
        assert.equal(classProgram.status, 'Compiled successfully');
        assert.equal(classProgram.runnerSetups, 0);

        const emptyClass = compile('/*class*/ void helper() {}');
        assert.match(emptyClass.log[0], /class program must declare a class/i);

        const valid = compile(
            'int shared = 7; void main() { Helper h = new Helper(); h.show(); }',
            ['/*class*/ class Helper { void show() { schreib(shared); } }']);
        assert.equal(valid.status, 'Compiled successfully');
        assert.equal(valid.runnerSetups, 1);
        assert.ok(valid.messages.some(message =>
            message.type === 'info' && /^Compilation successful/.test(message.message)));

        const badClass = compile(
            'void main() {}',
            ['/*class*/\nclass Helper { void show() { int value = ; } }']);
        assert.equal(badClass.status, 'Compile failed');
        assert.match(badClass.log[0], /^Compile error in a class program:.*line 2/i);
        assert.ok(badClass.messages.some(message =>
            message.type === 'error' && /^Compilation failed in a class program:/.test(message.message)));
        assert.ok(!badClass.messages.some(message => message.type === 'highlightLine'));
    } finally {
        for (const [name, descriptor] of savedGlobals) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete (globalThis as Record<string, unknown>)[name];
        }
    }
});
