'use strict';
require('../scripts/test-helpers/registerVscodeMock.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { loadTsModule } = require('../scripts/test-helpers/loadTs.cjs');
const { HamsterDebugSession } = loadTsModule('src/hamsterDebugSession.ts');

const RESPONSE_DEADLINE_MS = 1000;

/** A simulator panel whose webview answers `dbg:threads`, and `replies` for other requests, as `debugger.ts` does. */
function createFakePanel(threads, replies = {}) {
    let deliverToHost = () => {};
    const noDisposable = { dispose() {} };
    return {
        onDidReceiveDebugMessage(listener) {
            deliverToHost = listener;
            return noDisposable;
        },
        onDidDispose: () => noDisposable,
        reveal() {},
        setProgramUri() {},
        resetTerrain() {},
        sendTerrainContent() {},
        postDebug(message) {
            if (message.type === 'dbg:threads') {
                deliverToHost({ type: 'dbg:threads', requestId: message.requestId, threads });
            } else if (replies[message.type]) {
                deliverToHost({ ...replies[message.type](message), type: message.type, requestId: message.requestId });
            }
        },
    };
}

function startSession(panel) {
    const session = new HamsterDebugSession({ ensurePanel: async () => panel });
    const responses = new Map();
    const waiting = new Map();
    session.onDidSendMessage(message => {
        if (message.type !== 'response') return;
        responses.set(message.request_seq, message);
        waiting.get(message.request_seq)?.(message);
    });
    let seq = 0;
    const request = (command, args) => {
        seq += 1;
        const requestSeq = seq;
        session.handleMessage({ type: 'request', seq: requestSeq, command, arguments: args });
        if (responses.has(requestSeq)) return Promise.resolve(responses.get(requestSeq));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new Error(`no ${command} response within ${RESPONSE_DEADLINE_MS} ms`)),
                RESPONSE_DEADLINE_MS
            );
            waiting.set(requestSeq, response => {
                clearTimeout(timer);
                resolve(response);
            });
        });
    };
    return { session, request };
}

test('threads lists the webview hamsters, naming why a blocked one waits', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-debug-session-'));
    const program = path.join(directory, 'main.ham');
    fs.writeFileSync(program, 'void main() { vor(); }');
    const panel = createFakePanel([
        { id: 1, name: 'main' },
        { id: 2, name: 'Paul', detail: 'blocked' },
    ]);
    const { session, request } = startSession(panel);
    try {
        assert.equal((await request('launch', { program })).success, true);
        const response = await request('threads');
        assert.equal(response.success, true, response.message);
        assert.deepEqual(response.body.threads, [
            { id: 1, name: 'main' },
            { id: 2, name: 'Paul (blocked)' },
        ]);
    } finally {
        session.dispose();
    }
});

test('stack trace, scopes, variables and evaluate answer with the webview replies', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-debug-session-'));
    const program = path.join(directory, 'main.ham');
    fs.writeFileSync(program, 'void main() { vor(); }');
    const panel = createFakePanel([], {
        'dbg:stackTrace': message => ({
            threadId: message.threadId,
            frames: [{ id: message.threadId * 1000 + 1, name: 'main', line: 1, column: 15 }],
        }),
        'dbg:scopes': message => ({
            scopes: [{ name: 'Locals', variablesReference: 1000000 + message.frameId, expensive: false }],
        }),
        'dbg:variables': message => ({
            variables: [{ name: 'ref', value: String(message.variablesReference), variablesReference: 0 }],
        }),
        'dbg:evaluate': message => (message.expression === 'bad' ? { error: 'Unknown variable: bad' } : { result: '42' }),
    });
    const { session, request } = startSession(panel);
    try {
        assert.equal((await request('launch', { program })).success, true);

        const stackTrace = await request('stackTrace', { threadId: 2 });
        assert.deepEqual(stackTrace.body, {
            stackFrames: [{ id: 2001, name: 'main', line: 1, column: 15, source: { name: 'main.ham', path: program } }],
            totalFrames: 1,
        });
        const scopes = await request('scopes', { frameId: 2001 });
        assert.deepEqual(scopes.body.scopes, [{ name: 'Locals', variablesReference: 1002001, expensive: false }]);
        const variables = await request('variables', { variablesReference: 1002001 });
        assert.deepEqual(variables.body.variables, [{ name: 'ref', value: '1002001', variablesReference: 0 }]);

        const evaluated = await request('evaluate', { expression: 'n', frameId: 2001 });
        assert.deepEqual(evaluated.body, { result: '42', variablesReference: 0 });
        const failed = await request('evaluate', { expression: 'bad', frameId: 2001 });
        assert.equal(failed.success, false);
        assert.equal(failed.message, 'Unknown variable: bad');
    } finally {
        session.dispose();
    }
});
