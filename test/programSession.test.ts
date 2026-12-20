import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgramSession } from '../src/webview/simulator/session.ts';

async function createSession() {
    const { createSimulatorEngine } = await import('../src/webview/simulator/engine.ts');
    const { createHamsterRuntime } = await import('../src/webview/simulator/runtime.ts');
    const { engine, initEngine, getEngineState } = createSimulatorEngine();
    initEngine(5, 5);
    const runtime = createHamsterRuntime({
        engine, getEngineState, appendLog: () => {}, readTerminalValue: () => 0,
    });
    return createProgramSession({ runtime });
}

const nextTimerTurn = () => new Promise(resolve => setTimeout(resolve, 5));

test('reloading the loaded program reports no change, so a paused program keeps running', async () => {
    const session = await createSession();
    assert.equal(session.load('void main() {}', ['class A {}']), true);
    assert.equal(session.load('void main() {}', ['class A {}']), false);
    assert.equal(session.load('void main() {}', ['class B {}']), true);
    assert.equal(session.load('void main() { }', ['class B {}']), true);
});

test('a scheduled tick replaces the pending one, so two drivers never step at once', async () => {
    const session = await createSession();
    const ran: string[] = [];
    session.scheduleTick(() => ran.push('toolbar'), 0);
    session.scheduleTick(() => ran.push('debugger'), 0);
    assert.equal(session.isTicking(), true);
    await nextTimerTurn();
    assert.deepEqual(ran, ['debugger']);
    assert.equal(session.isTicking(), false);

    session.scheduleTick(() => ran.push('cancelled'), 0);
    session.cancelTick();
    await nextTimerTurn();
    assert.deepEqual(ran, ['debugger']);
});

test('start compiles the program, stop discards it and its pending tick', async () => {
    const session = await createSession();
    session.load('void main() {\n  linksUm();\n  linksUm();\n}', []);
    session.start();
    assert.equal(session.isStarted(), true);
    assert.equal(session.step().status, 'progressed');

    let ticked = false;
    session.scheduleTick(() => { ticked = true; }, 0);
    session.stop();
    await nextTimerTurn();
    assert.equal(ticked, false);
    assert.equal(session.isStarted(), false);
    assert.equal(session.scheduler(), null);
    assert.equal(session.mainState(), null);
});

test('start throws the compile error and leaves no program running', async () => {
    const session = await createSession();
    session.load('void main() {\n  int x = 1;\n}', []);
    session.start();
    session.load('void main() {\n  vor(\n}', []);
    assert.throws(() => session.start());
    assert.equal(session.isStarted(), false);
    assert.equal(session.mainState(), null);
});
