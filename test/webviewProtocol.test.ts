import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';

const {
    isDebugMessage,
    isPanelToHostMessage,
    isTerrainEditorToHostMessage,
    isHostToPanelMessage,
    isHostToTerrainEditorMessage,
    isSimulatorCommand,
} = loadHostModule<typeof import('../src/webviewProtocol.ts')>('src/webviewProtocol.ts');

test('isDebugMessage accepts any dbg:* prefixed message, valid or not', () => {
    assert.equal(isDebugMessage({ type: 'dbg:stopped', reason: 'step' }), true);
    assert.equal(isDebugMessage({ type: 'dbg:bogus' }), true);
    assert.equal(isDebugMessage({ type: 'error' }), false);
    assert.equal(isDebugMessage(null), false);
    assert.equal(isDebugMessage('dbg:stopped'), false);
    assert.equal(isDebugMessage(undefined), false);
});

test('isPanelToHostMessage accepts well-formed simulator-webview messages', () => {
    assert.equal(isPanelToHostMessage({ type: 'error', message: 'oops' }), true);
    assert.equal(isPanelToHostMessage({ type: 'info', message: 'ok' }), true);
    assert.equal(isPanelToHostMessage({ type: 'commandRequest', command: 'compile' }), true);
    assert.equal(isPanelToHostMessage({ type: 'commandRequest', command: 'run' }), true);
    assert.equal(isPanelToHostMessage({ type: 'commandRequest', command: 'step' }), true);
    assert.equal(isPanelToHostMessage({ type: 'highlightLine', line: 3 }), true);
    assert.equal(isPanelToHostMessage({ type: 'showSolution', puzzleId: 'corn-row' }), true);
    assert.equal(isPanelToHostMessage({ type: 'showSolution' }), false);
    assert.equal(isPanelToHostMessage({ type: 'showSolution', puzzleId: 3 }), false);
    assert.equal(isPanelToHostMessage({ type: 'requestTerrainList' }), true);
    assert.equal(isPanelToHostMessage({ type: 'selectTerrain', id: 'file:///maze.ter' }), true);
    assert.equal(isPanelToHostMessage({ type: 'selectTerrain', id: null }), true, 'null chooses the program\'s terrain');
    assert.equal(isPanelToHostMessage({ type: 'clearHighlight' }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:stopped', reason: 'breakpoint', threadId: 1, line: 2 }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:terminated' }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:output', output: 'hi' }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:output', output: 'hi', threadId: 3 }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:stackTrace', requestId: 1, threadId: 1, frames: [] }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:scopes', requestId: 1, scopes: [] }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:variables', requestId: 1, variables: [] }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:evaluate', requestId: 1, result: '42' }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:evaluate', requestId: 1, error: 'bad expr' }), true);
    // Multi-threaded debugging messages (003-cooperative-threads).
    assert.equal(isPanelToHostMessage({ type: 'dbg:threadStarted', threadId: 2, name: 'FrissHamster' }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:threadExited', threadId: 2 }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:threads', requestId: 1, threads: [] }), true);
    assert.equal(isPanelToHostMessage({
        type: 'dbg:threads',
        requestId: 1,
        threads: [{ id: 1, name: 'main', status: 'runnable' }],
    }), true);
    assert.equal(isPanelToHostMessage({
        type: 'dbg:threads',
        requestId: 1,
        threads: [{ id: 2, name: 'Paul', status: 'waiting', detail: 'suspended in wait()' }],
    }), true);
});

test('isPanelToHostMessage rejects thread messages missing or mistyping a threadId', () => {
    assert.equal(isPanelToHostMessage({ type: 'dbg:stopped', reason: 'step' }), false, 'threadId required');
    assert.equal(isPanelToHostMessage({ type: 'dbg:stopped', reason: 'step', threadId: '1' }), false);
    assert.equal(isPanelToHostMessage({ type: 'dbg:stackTrace', requestId: 1, frames: [] }), false, 'threadId required');
    assert.equal(isPanelToHostMessage({ type: 'dbg:threadStarted', threadId: 2 }), false, 'name required');
    assert.equal(isPanelToHostMessage({ type: 'dbg:threadStarted', name: 'Paul' }), false, 'threadId required');
    assert.equal(isPanelToHostMessage({ type: 'dbg:threadExited' }), false);
    assert.equal(isPanelToHostMessage({ type: 'dbg:threads', requestId: 1 }), false, 'threads array required');
    assert.equal(isPanelToHostMessage({ type: 'dbg:threads', requestId: 1, threads: 'nope' }), false);
    assert.equal(isPanelToHostMessage({
        type: 'dbg:threads', requestId: 1, threads: [{ id: 1, name: 'main' }],
    }), false, 'status required on each thread');
    assert.equal(isPanelToHostMessage({
        type: 'dbg:threads', requestId: 1, threads: [{ id: '1', name: 'main', status: 'runnable' }],
    }), false, 'id must be a number');
    assert.equal(isPanelToHostMessage({
        type: 'dbg:threads', requestId: 1, threads: [{ id: 1, name: 'main', status: 'runnable', detail: 7 }],
    }), false, 'detail must be a string when present');
    assert.equal(isPanelToHostMessage({ type: 'dbg:output', output: 'hi', threadId: 'x' }), false);
});

test('isPanelToHostMessage rejects malformed or unknown simulator-webview messages', () => {
    assert.equal(isPanelToHostMessage(null), false);
    assert.equal(isPanelToHostMessage(undefined), false);
    assert.equal(isPanelToHostMessage('error'), false);
    assert.equal(isPanelToHostMessage({}), false);
    assert.equal(isPanelToHostMessage({ type: 'selectTerrain' }), false, 'id required, null is not the same as missing');
    assert.equal(isPanelToHostMessage({ type: 'selectTerrain', id: 3 }), false);
    assert.equal(isPanelToHostMessage({ type: 'error' }), false, 'missing message field');
    assert.equal(isPanelToHostMessage({ type: 'commandRequest', command: 'stop' }), false);
    assert.equal(isPanelToHostMessage({ type: 'commandRequest' }), false);
    assert.equal(isPanelToHostMessage({ type: 'error', message: 42 }), false, 'wrong message type');
    assert.equal(isPanelToHostMessage({ type: 'highlightLine', line: '3' }), false, 'line must be a number');
    assert.equal(isPanelToHostMessage({ type: 'dbg:stackTrace', requestId: 1, frames: 'nope' }), false);
    assert.equal(isPanelToHostMessage({ type: 'dbg:evaluate', requestId: 1, result: 42 }), false);
    assert.equal(isPanelToHostMessage({ type: 'notARealType' }), false);
    assert.equal(isPanelToHostMessage({ type: '__proto__' }), false);
});

test('isPanelToHostMessage checks each stack frame, scope and variable a debugger reply carries', () => {
    const frame = { id: 1001, name: 'main', line: 3, column: 5 };
    const scope = { name: 'Locals', variablesReference: 1001001, expensive: false };
    const variable = { name: 'n', value: '3', variablesReference: 0 };
    assert.equal(isPanelToHostMessage({ type: 'dbg:stackTrace', requestId: 1, threadId: 1, frames: [frame] }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:scopes', requestId: 1, scopes: [scope] }), true);
    assert.equal(isPanelToHostMessage({ type: 'dbg:variables', requestId: 1, variables: [variable] }), true);

    assert.equal(isPanelToHostMessage({
        type: 'dbg:stackTrace', requestId: 1, threadId: 1, frames: [frame, { id: 2, name: 'run', column: 1 }],
    }), false, 'every frame needs a line');
    assert.equal(isPanelToHostMessage({
        type: 'dbg:scopes', requestId: 1, scopes: [{ name: 'Locals', variablesReference: 1 }],
    }), false, 'expensive required');
    assert.equal(isPanelToHostMessage({
        type: 'dbg:variables', requestId: 1, variables: [{ name: 'n', value: 3, variablesReference: 0 }],
    }), false, 'the value is the formatted text');
    assert.equal(isPanelToHostMessage({
        type: 'dbg:stopped', reason: 'step', threadId: 1, line: '2',
    }), false, 'line must be a number when present');
});

test('isHostToPanelMessage accepts what the extension host posts to the simulator webview', () => {
    assert.equal(isHostToPanelMessage({ type: 'loadProgram', source: 'void main() {}', classSources: [] }), true);
    assert.equal(isHostToPanelMessage({
        type: 'loadTerrain', terrain: '10\n8\n', source: { name: 'maze.ter', pinned: true },
    }), true);
    assert.equal(isHostToPanelMessage({ type: 'resetTerrain' }), true);
    assert.equal(isHostToPanelMessage({
        type: 'terrainList', items: [{ id: 'file:///maze.ter', label: 'maze.ter', isNextToProgram: true }], selectedId: null,
    }), true);
    assert.equal(isHostToPanelMessage({ type: 'command', command: 'stop' }), true);
    assert.equal(isHostToPanelMessage({
        type: 'dbg:launch', source: 'void main() {}', classSources: ['class A {}'], stopOnEntry: true, breakpoints: [2],
    }), true);
    assert.equal(isHostToPanelMessage({ type: 'dbg:setBreakpoints', lines: [] }), true);
    assert.equal(isHostToPanelMessage({ type: 'dbg:next', threadId: 2 }), true);
    assert.equal(isHostToPanelMessage({ type: 'dbg:stackTrace', requestId: 4, threadId: 1 }), true);
    assert.equal(isHostToPanelMessage({ type: 'dbg:evaluate', requestId: 5, expression: 'n' }), true, 'frameId optional');
    assert.equal(isHostToPanelMessage({ type: 'dbg:evaluate', requestId: 5, expression: 'n', frameId: 1001 }), true);
    assert.equal(isHostToPanelMessage({ type: 'dbg:disconnect' }), true);
});

test('isHostToPanelMessage rejects malformed or unknown host messages', () => {
    assert.equal(isHostToPanelMessage(null), false);
    assert.equal(isHostToPanelMessage({ type: 'loadProgram', source: 'x' }), false, 'classSources required');
    assert.equal(isHostToPanelMessage({ type: 'loadProgram', source: 'x', classSources: [1] }), false);
    assert.equal(isHostToPanelMessage({ type: 'command', command: 'launch' }), false);
    assert.equal(isHostToPanelMessage({ type: 'loadTerrain', terrain: 'x' }), false, 'source required');
    assert.equal(isHostToPanelMessage({ type: 'terrainList', items: [] }), false, 'selectedId required');
    assert.equal(isHostToPanelMessage({
        type: 'terrainList', items: [{ id: 'file:///maze.ter', label: 'maze.ter' }], selectedId: null,
    }), false, 'each item says whether it is next to the program');
    assert.equal(isHostToPanelMessage({
        type: 'loadTerrain', terrain: 'x', source: { name: 'maze.ter', pinned: 'yes' },
    }), false);
    assert.equal(isHostToPanelMessage({
        type: 'dbg:launch', source: 'x', classSources: [], stopOnEntry: 'yes', breakpoints: [],
    }), false);
    assert.equal(isHostToPanelMessage({ type: 'dbg:setBreakpoints', lines: ['2'] }), false);
    assert.equal(isHostToPanelMessage({ type: 'dbg:stepIn' }), false, 'threadId required');
    assert.equal(isHostToPanelMessage({ type: 'dbg:evaluate', requestId: 5, expression: 'n', frameId: '1' }), false);
    assert.equal(isHostToPanelMessage({ type: 'dbg:stopped', reason: 'step', threadId: 1 }), false, 'a panel-to-host type');
    assert.equal(isHostToPanelMessage({ type: 'toString' }), false);
    assert.equal(isHostToPanelMessage({ type: '__proto__' }), false);
});

test('isHostToTerrainEditorMessage accepts only a well-formed loadTerrain', () => {
    assert.equal(isHostToTerrainEditorMessage({ type: 'loadTerrain', terrain: '' }), true);
    assert.equal(isHostToTerrainEditorMessage({ type: 'loadTerrain' }), false);
    assert.equal(isHostToTerrainEditorMessage({ type: 'ready' }), false);
});

test('isTerrainEditorToHostMessage accepts ready and well-formed terrainChanged payloads', () => {
    assert.equal(isTerrainEditorToHostMessage({ type: 'ready' }), true);
    assert.equal(isTerrainEditorToHostMessage({ type: 'terrainChanged', content: '10\n8\n' }), true);
    assert.equal(isTerrainEditorToHostMessage({ type: 'terrainChanged', content: '' }), true);
});

test('isTerrainEditorToHostMessage rejects malformed or unknown terrain-editor messages', () => {
    assert.equal(isTerrainEditorToHostMessage(null), false);
    assert.equal(isTerrainEditorToHostMessage({}), false);
    assert.equal(isTerrainEditorToHostMessage({ type: 'terrainChanged' }), false, 'missing content');
    assert.equal(isTerrainEditorToHostMessage({ type: 'terrainChanged', content: 123 }), false, 'content must be a string');
    assert.equal(isTerrainEditorToHostMessage({ type: 'loadTerrain', terrain: 'x' }), false, 'wrong type');
});

test('isSimulatorCommand accepts only the known simulator commands', () => {
    for (const command of ['compile', 'run', 'step', 'stop', 'reset']) {
        assert.equal(isSimulatorCommand(command), true);
    }
    assert.equal(isSimulatorCommand('launch'), false);
    assert.equal(isSimulatorCommand(''), false);
    assert.equal(isSimulatorCommand(42), false);
    assert.equal(isSimulatorCommand(null), false);
});
