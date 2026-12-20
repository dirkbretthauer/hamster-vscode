import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebuggerController } from '../src/webview/simulator/debugger.ts';
import type { PanelToHostMessage } from '../src/webviewProtocol.ts';
import { createFieldTable } from '../lang/hamster-java-value.ts';

const GLOBALS_REFERENCE = 1;

type DebuggerDeps = Parameters<typeof createDebuggerController>[0];

async function createController(globals: Map<string, unknown>) {
    const messages: PanelToHostMessage[] = [];
    const noop = () => {};
    // Listing variables reads only the program's globals and posts its answer.
    const controller = createDebuggerController({
        vscodeApi: { postMessage: (message: PanelToHostMessage) => messages.push(message) } as unknown as DebuggerDeps['vscodeApi'],
        engine: {} as DebuggerDeps['engine'], render: noop,
        session: { mainState: () => ({ scopes: [globals] }) } as unknown as DebuggerDeps['session'],
        compileProgram: () => false, appendLog: noop, setStatus: noop,
        requestTerminalInput: noop, cancelTerminalInput: noop,
        clearLog: noop, getSpeedMs: () => 0,
    });
    const variables = (reference: number) => {
        controller.sendVariables(messages.length, reference);
        const answer = messages.at(-1);
        if (answer?.type !== 'dbg:variables') throw new Error('expected a dbg:variables answer');
        return answer.variables;
    };
    return { variables };
}

function hamsterObject(className: string, fields: Record<string, unknown>) {
    return { __kind: 'object', __className: className, fields: Object.assign(createFieldTable(), fields) };
}

test('arrays and objects expand into their elements and fields', async () => {
    const counter = hamsterObject('Counter', { total: 7, history: [4, 5] });
    const { variables } = await createController(new Map<string, unknown>([
        ['grid', [[1, 2], [3]]], ['counter', counter], ['n', 3],
    ]));

    const [grid, counterVar, n] = variables(GLOBALS_REFERENCE);
    assert.deepEqual([grid.value, counterVar.value, n.value], ['Array(2)', 'Counter', '3']);
    assert.equal(n.variablesReference, 0);

    const rows = variables(grid.variablesReference);
    assert.deepEqual(rows.map(row => [row.name, row.value]), [['0', 'Array(2)'], ['1', 'Array(1)']]);
    assert.deepEqual(variables(rows[0].variablesReference).map(cell => [cell.name, cell.value]),
        [['0', '1'], ['1', '2']]);

    const fields = variables(counterVar.variablesReference);
    assert.deepEqual(fields.map(field => [field.name, field.value]), [['total', '7'], ['history', 'Array(2)']]);
    assert.deepEqual(variables(fields[1].variablesReference).map(item => item.value), ['4', '5']);
});

test('the same value always gets the same reference, distinct values distinct ones', async () => {
    const shared = [1];
    const { variables } = await createController(new Map<string, unknown>([['a', shared], ['b', shared], ['c', [1]]]));
    const [a, b, c] = variables(GLOBALS_REFERENCE);
    assert.equal(a.variablesReference, b.variablesReference);
    assert.notEqual(a.variablesReference, c.variablesReference);
});

test('an unknown child reference yields no variables instead of throwing', async () => {
    const { variables } = await createController(new Map());
    assert.deepEqual(variables(123456789), []);
});

test('library collections and user subclasses of them expand into fields and elements', async () => {
    const store = {
        __kind: 'collection', __className: 'AktionsSpeicher', className: 'java.util.Vector',
        collectionType: 'list', values: ['links', 'vor'], entries: [],
        fields: Object.assign(createFieldTable(), { maxAktionen: 5 }),
    };
    const map = {
        __kind: 'collection', className: 'HashMap', collectionType: 'map', values: [],
        entries: [{ key: 7, value: 'seven' }], fields: createFieldTable(),
    };
    const { variables } = await createController(new Map<string, unknown>([['store', store], ['map', map]]));

    const [storeVar, mapVar] = variables(GLOBALS_REFERENCE);
    assert.deepEqual([storeVar.value, mapVar.value], ['AktionsSpeicher(size=2)', 'HashMap(size=1)']);
    assert.deepEqual(variables(storeVar.variablesReference).map(child => [child.name, child.value]),
        [['maxAktionen', '5'], ['[0]', '"links"'], ['[1]', '"vor"']]);
    assert.deepEqual(variables(mapVar.variablesReference).map(child => [child.name, child.value]),
        [['7', '"seven"']]);
});
