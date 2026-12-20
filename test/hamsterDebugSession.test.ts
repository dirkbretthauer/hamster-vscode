import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { DebugProtocol } from '@vscode/debugprotocol';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';
import type { HamsterPanel } from '../src/hamsterPanel.ts';
import type { DebugHostToPanelMessage, DebugPanelToHostMessage, DebugThreadInfo } from '../src/webviewProtocol.ts';

const { HamsterDebugSession } = loadHostModule<typeof import('../src/hamsterDebugSession.ts')>('src/hamsterDebugSession.ts');

const RESPONSE_DEADLINE_MS = 1000;

/** The webview's answer to one kind of request, without the `type` and `requestId` every answer carries. */
type Replies = {
    [Type in DebugHostToPanelMessage['type']]?: (message: Extract<DebugHostToPanelMessage, { type: Type }>) => object;
};

/** A simulator panel whose webview answers `dbg:threads`, and `replies` for other requests, as `debugger.ts` does. */
function createFakePanel(threads: DebugThreadInfo[], replies: Replies = {}): HamsterPanel {
    let deliverToHost: (message: DebugPanelToHostMessage) => void = () => {};
    const noDisposable = { dispose() {} };
    return {
        onDidReceiveDebugMessage(listener: (message: DebugPanelToHostMessage) => void) {
            deliverToHost = listener;
            return noDisposable;
        },
        onDidDispose: () => noDisposable,
        reveal() {},
        setProgramUri() {},
        resetTerrain() {},
        sendTerrainContent() {},
        postDebug(message: DebugHostToPanelMessage) {
            if (message.type === 'dbg:threads') {
                deliverToHost({ type: 'dbg:threads', requestId: message.requestId, threads });
                return;
            }
            const reply = replies[message.type] as ((message: DebugHostToPanelMessage) => object) | undefined;
            if (reply && 'requestId' in message) {
                // The reply supplies the rest of the answer this request type expects.
                deliverToHost({ ...reply(message), type: message.type, requestId: message.requestId } as DebugPanelToHostMessage);
            }
        },
        // The debug session uses only the members above.
    } as unknown as HamsterPanel;
}

function startSession(panel: HamsterPanel) {
    const session = new HamsterDebugSession({ ensurePanel: async () => panel });
    const responses = new Map<number, DebugProtocol.Response>();
    const waiting = new Map<number, (response: DebugProtocol.Response) => void>();
    session.onDidSendMessage(sent => {
        const message = sent as DebugProtocol.ProtocolMessage;
        if (message.type !== 'response') return;
        const response = message as DebugProtocol.Response;
        responses.set(response.request_seq, response);
        waiting.get(response.request_seq)?.(response);
    });
    let seq = 0;
    const request = (command: string, args?: object): Promise<DebugProtocol.Response> => {
        seq += 1;
        const requestSeq = seq;
        session.handleMessage({ type: 'request', seq: requestSeq, command, arguments: args });
        const answered = responses.get(requestSeq);
        if (answered) return Promise.resolve(answered);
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
        { id: 1, name: 'main', status: 'runnable' },
        { id: 2, name: 'Paul', status: 'blocked', detail: 'blocked' },
    ]);
    const { session, request } = startSession(panel);
    try {
        assert.equal((await request('launch', { program })).success, true);
        const response = await request('threads');
        assert.equal(response.success, true, response.message);
        assert.deepEqual((response as DebugProtocol.ThreadsResponse).body.threads, [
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
        assert.deepEqual((scopes as DebugProtocol.ScopesResponse).body.scopes, [{ name: 'Locals', variablesReference: 1002001, expensive: false }]);
        const variables = await request('variables', { variablesReference: 1002001 });
        assert.deepEqual((variables as DebugProtocol.VariablesResponse).body.variables, [{ name: 'ref', value: '1002001', variablesReference: 0 }]);

        const evaluated = await request('evaluate', { expression: 'n', frameId: 2001 });
        assert.deepEqual(evaluated.body, { result: '42', variablesReference: 0 });
        const failed = await request('evaluate', { expression: 'bad', frameId: 2001 });
        assert.equal(failed.success, false);
        assert.equal(failed.message, 'Unknown variable: bad');
    } finally {
        session.dispose();
    }
});
