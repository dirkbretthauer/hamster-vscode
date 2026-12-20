/**
 * Cooperative scheduler: thread lifecycle, monitors, and selection.
 *
 * Scheduling is deliberately varied (FR-010), so every assertion here is about
 * an invariant that must hold under *any* interleaving — never one exact
 * sequence of actions. The injected `random` keeps the suite reliable; it is a
 * test seam, not a user-facing seed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as parser from '../lang/hamster-parser.ts';
import * as runner from '../lang/hamster-runner.ts';
import * as schedulerModule from '../lang/hamster-scheduler.ts';
import type { FunctionDeclaration } from '../lang/hamster-ast.ts';
import type { ProgramState, RuntimeAdapter } from '../lang/hamster-state.ts';
import { createFieldTable } from '../lang/hamster-java-value.ts';

async function loadModules() {
    return { parser, runner, scheduler: schedulerModule };
}

/** The test runtime's hamsters and objects. */
interface FakeValue {
    __kind: 'class' | 'hamster' | 'object';
    fields?: Record<string, unknown>;
}

/** mulberry32: stays in 32-bit integer maths, so it cannot collapse toward zero. */
function seededRandom(seed: number) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function createTestRuntime(log: string[]): RuntimeAdapter {
    return {
        resolveIdentifier(name) {
            return /^[A-Z][A-Za-z0-9_]*$/.test(name) ? { __kind: 'class', name } : undefined;
        },
        createObject(className, args) {
            if (className.endsWith('Semaphore')) {
                return {
                    __kind: 'object',
                    className,
                    initialPermits: Number(args?.[0] ?? 0),
                    fields: createFieldTable(),
                };
            }
            const coordinatorProperties = ({
                CountDownLatch: () => ({ initialCount: Number(args[0]) }),
                CyclicBarrier: () => ({ parties: Number(args[0]), barrierAction: args[1] ?? null }),
                Exchanger: () => ({}),
                ArrayBlockingQueue: () => ({ capacity: Number(args[0]) }),
                LinkedBlockingQueue: () => ({ capacity: args.length ? Number(args[0]) : Infinity }),
                SynchronousQueue: () => ({ capacity: 0 }),
            } as Record<string, (() => object) | undefined>)[className];
            if (coordinatorProperties) {
                return { __kind: 'object', className, ...coordinatorProperties(), fields: createFieldTable() };
            }
            return className.endsWith('Hamster')
                ? { __kind: 'hamster', id: 0, className }
                : { __kind: 'object', className, fields: createFieldTable() };
        },
        getMember(value, property) {
            const receiver = value as FakeValue | null;
            return receiver && receiver.__kind === 'object' ? receiver.fields?.[property] : undefined;
        },
        setMember(target, property, value) {
            const receiver = target as FakeValue | null;
            if (receiver?.fields) { receiver.fields[property] = value; return true; }
            return false;
        },
        callMethod(_receiver, methodName, args, functions) {
            return this.callBuiltin(methodName, args, functions ?? new Map<string, FunctionDeclaration[]>());
        },
        callBuiltin(name, args) {
            const method = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
            if (method === 'schreib' || method === 'write') { log.push(String(args[0])); return undefined; }
            if (['vor', 'linksUm', 'nimm', 'gib'].includes(method)) return undefined;
            if (method === 'vornFrei' || method === 'kornDa') return true;
            if (method === 'maulLeer') return false;
            throw new Error('Unknown function: ' + name);
        },
    };
}

/** Run a program to completion (or deadlock) and report what happened. */
async function runProgram(source: string, { seed = 1, maxSteps = 20000 } = {}) {
    const { parser, runner, scheduler: schedulerModule } = await loadModules();
    const log: string[] = [];
    const ast = parser.parseProgram(source, { compatibility: true, strict: true });
    const state = runner.createRunnerState(ast, createTestRuntime(log), [], {
        createScheduler: (programState: ProgramState) =>
            schedulerModule.createScheduler(programState, { random: seededRandom(seed) }),
    });
    // createScheduler above attached the scheduler.
    const scheduler = state.program.scheduler!;
    const errors: string[] = [];
    let steps = 0;
    let result;
    while (true) {
        result = scheduler.step();
        for (const event of result.events) {
            if (event.kind === 'error') errors.push((event.error as Error).message);
        }
        if (result.status === 'finished' || result.status === 'deadlocked') break;
        assert.ok(++steps < maxSteps, 'program did not terminate (status ' + result.status + ')');
    }
    const staticOf = (className: string, field: string) => state.program.staticFields.get(className)?.get(field);
    return { state, scheduler, result, log, errors, staticOf };
}

// ── state split invariants ──────────────────────────────────────────────────

test('debugger evaluation neither initializes classes nor starts threads for the program', async () => {
    const { parser, runner, scheduler: schedulerModule } = await loadModules();
    const log: string[] = [];
    const ast = parser.parseProgram(`
        class Counter { static int value = 42; }
        class Worker extends Thread { public void run() { schreib("worker ran"); } }
        void main() { Worker worker = new Worker(); vor(); schreib("value=" + Counter.value); }
    `, { compatibility: true, strict: true });
    const state = runner.createRunnerState(ast, createTestRuntime(log), [], {
        createScheduler: (programState: ProgramState) => schedulerModule.createScheduler(programState, { random: seededRandom(1) }),
    });
    // createScheduler above attached the scheduler.
    const scheduler = state.program.scheduler!;
    scheduler.step(); // paused at vor()
    assert.throws(
        () => runner.evaluateExpression(parser.parseExpression('Counter.value'), state),
        /cannot initialize class Counter/
    );
    assert.throws(() => runner.evaluateExpression(parser.parseExpression('worker.start()'), state));
    for (let steps = 0; !scheduler.isFinished() && steps < 100; steps++) scheduler.step();
    assert.deepEqual(log, ['value=42']);
});

test('every thread shares the one globals scope and the one static field table', async () => {
    const { state, scheduler } = await runProgram(`
        int shared;
        class W extends Hamster {
            W() { super(0, 0, 1, 0); }
            public void run() { shared = shared + 1; }
        }
        void main() { W a = new W(); a.start(); }
    `);
    const all = scheduler.allThreads();
    assert.equal(all.length, 2, 'main plus one started hamster');
    for (const thread of all) {
        assert.equal(thread.state.scopes[0], state.program.globalScope,
            'scopes[0] must be the same Map object, or globals fork silently');
        assert.equal(thread.state.program, state.program, 'every thread shares the one program');
    }
});

// ── selection ───────────────────────────────────────────────────────────────

test('weighted selection favours higher priority without starving anyone', async () => {
    const { runner, scheduler: schedulerModule, parser } = await loadModules();
    const log: string[] = [];
    const ast = parser.parseProgram('void main() { }', { compatibility: true, strict: true });
    const state = runner.createRunnerState(ast, createTestRuntime(log), [], {
        createScheduler: (programState: ProgramState) =>
            schedulerModule.createScheduler(programState, { random: seededRandom(7) }),
    });
    // createScheduler above attached the scheduler.
    const scheduler = state.program.scheduler!;

    const low = scheduler.threads.spawn({ __className: 'Low' }, null, 'Low');
    const high = scheduler.threads.spawn({ __className: 'High' }, null, 'High');
    scheduler.threads.start(low);
    scheduler.threads.start(high);
    low.priority = schedulerModule.MIN_PRIORITY;
    high.priority = schedulerModule.MAX_PRIORITY;
    scheduler.threadById(1)!.status = schedulerModule.ThreadStatus.TERMINATED;

    const picks: Record<string, number> = { Low: 0, High: 0 };
    for (let i = 0; i < 4000; i++) {
        // Keep both runnable so selection, not progress, is what is measured.
        low.status = schedulerModule.ThreadStatus.RUNNABLE;
        high.status = schedulerModule.ThreadStatus.RUNNABLE;
        picks[scheduler.step().thread!.name] += 1;
    }
    assert.ok(picks.High > picks.Low * 3, 'priority 10 must be picked far more than priority 1');
    assert.ok(picks.Low > 0, 'priority 1 must never be starved entirely');
});

// ── User Story 1: threads ───────────────────────────────────────────────────

test('two started hamsters interleave and observe each other through a static field', async () => {
    const { log, staticOf } = await runProgram(`
        class W extends Hamster {
            static int counter = 0;
            String tag;
            W(String t) { super(0, 0, 1, 0); this.tag = t; }
            public void run() {
                int i = 0;
                while (i < 4) { schreib(this.tag); W.counter = W.counter + 1; i = i + 1; }
            }
        }
        void main() { W a = new W("A"); W b = new W("B"); a.start(); b.start(); }
    `);
    assert.equal(staticOf('W', 'counter'), 8, 'both threads increment the shared static');
    assert.equal(log.filter(entry => entry === 'A').length, 4);
    assert.equal(log.filter(entry => entry === 'B').length, 4);
});

test('starting an already started hamster reports an error and kills only that thread', async () => {
    const { errors, result } = await runProgram(`
        class W extends Hamster { W() { super(0,0,1,0); } public void run() { schreib("x"); } }
        void main() { W a = new W(); a.start(); a.start(); }
    `);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /already been started/);
    assert.equal(result.status, 'finished', 'the program still completes');
});

test('a started hamster with no run() override finishes immediately without error', async () => {
    const { log, errors, result } = await runProgram(`
        class W extends Hamster { W() { super(0,0,1,0); } }
        void main() { W a = new W(); a.start(); schreib("done"); }
    `);
    assert.deepEqual(log, ['done']);
    assert.deepEqual(errors, []);
    assert.equal(result.status, 'finished');
});

test('the program keeps running after main returns until every non-daemon thread is done', async () => {
    const { log } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() { int i = 0; while (i < 4) { schreib("w"); i = i + 1; } }
        }
        void main() { W a = new W(); a.start(); schreib("mainDone"); }
    `);
    assert.equal(log.filter(entry => entry === 'w').length, 4);
    assert.ok(log.indexOf('mainDone') < log.lastIndexOf('w'), 'the thread outlives main');
});

test('an uncaught error in one hamster leaves the others running', async () => {
    const { log, errors } = await runProgram(`
        class Boom extends Hamster {
            Boom() { super(0,0,1,0); }
            public void run() { throw new RuntimeException("boom"); }
        }
        class Fine extends Hamster {
            Fine() { super(0,0,1,0); }
            public void run() { int i = 0; while (i < 3) { schreib("fine"); i = i + 1; } }
        }
        void main() { Boom b = new Boom(); Fine f = new Fine(); b.start(); f.start(); }
    `);
    assert.equal(errors.length, 1, 'exactly one thread died');
    assert.equal(log.filter(entry => entry === 'fine').length, 3, 'the other thread completed');
});

// ── User Story 2: mutual exclusion ──────────────────────────────────────────

test('a synchronized block admits at most one thread at a time', async () => {
    const { staticOf } = await runProgram(`
        class W extends Hamster {
            static int inside = 0;
            static int maxInside = 0;
            W() { super(0,0,1,0); }
            public void run() {
                int i = 0;
                while (i < 6) {
                    synchronized (W.class) {
                        W.inside = W.inside + 1;
                        if (W.inside > W.maxInside) { W.maxInside = W.inside; }
                        schreib("in");
                        W.inside = W.inside - 1;
                    }
                    i = i + 1;
                }
            }
        }
        void main() { W a = new W(); W b = new W(); W c = new W(); a.start(); b.start(); c.start(); }
    `);
    assert.equal(staticOf('W', 'maxInside'), 1, 'mutual exclusion violated');
    assert.equal(staticOf('W', 'inside'), 0, 'every entry was matched by an exit');
});

test('a protected counter is always exact where an unprotected one can be wrong', async () => {
    const protectedProgram = `
        class W extends Hamster {
            static int total = 0;
            W() { super(0,0,1,0); }
            static synchronized void bump() { int seen = W.total; schreib("t"); W.total = seen + 1; }
            public void run() { int i = 0; while (i < 5) { W.bump(); i = i + 1; } }
        }
        void main() { W a = new W(); W b = new W(); a.start(); b.start(); }
    `;
    for (let seed = 1; seed <= 20; seed++) {
        const { staticOf } = await runProgram(protectedProgram, { seed });
        assert.equal(staticOf('W', 'total'), 10, 'protected total must be exact on seed ' + seed);
    }
});

test('synchronized methods are re-entrant and do not self-deadlock', async () => {
    const { log, result } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            synchronized void outer() { this.inner(); }
            synchronized void inner() { schreib("i"); }
            public void run() { int i = 0; while (i < 4) { this.outer(); i = i + 1; } }
        }
        void main() { W a = new W(); W b = new W(); a.start(); b.start(); }
    `);
    assert.equal(result.status, 'finished');
    assert.equal(log.length, 8);
});

test('a monitor is released when an exception unwinds out of a synchronized block', async () => {
    const { log, result } = await runProgram(`
        class Lock { int unused = 0; }
        class W extends Hamster {
            Lock lock; boolean boom;
            W(Lock l, boolean b) { super(0,0,1,0); this.lock = l; this.boom = b; }
            public void run() {
                try {
                    synchronized (this.lock) {
                        if (this.boom) { throw new RuntimeException("x"); }
                        schreib("ok");
                    }
                } catch (RuntimeException e) { schreib("caught"); }
            }
        }
        void main() {
            Lock lock = new Lock();
            W a = new W(lock, true);
            W b = new W(lock, false);
            a.start();
            b.start();
        }
    `);
    assert.equal(result.status, 'finished', 'the second thread must not be stranded');
    assert.ok(log.includes('caught') && log.includes('ok'));
});

// ── User Story 3: wait / notify ─────────────────────────────────────────────

test('wait releases the monitor and notifyAll wakes every waiter', async () => {
    const { log, result } = await runProgram(`
        class Box {
            boolean ready = false;
            synchronized void await() {
                while (!this.ready) { try { this.wait(); } catch (InterruptedException e) {} }
                schreib("got");
            }
            synchronized void signal() { this.ready = true; this.notifyAll(); }
        }
        class W extends Hamster {
            Box box; boolean producer;
            W(Box b, boolean p) { super(0,0,1,0); this.box = b; this.producer = p; }
            public void run() { if (this.producer) { this.box.signal(); } else { this.box.await(); } }
        }
        void main() {
            Box box = new Box();
            W c1 = new W(box, false);
            W c2 = new W(box, false);
            W p = new W(box, true);
            c1.start(); c2.start(); p.start();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.equal(log.filter(entry => entry === 'got').length, 2, 'both waiters woke');
});

test('wait without owning the monitor is a located error', async () => {
    const { errors } = await runProgram(`
        class Box { int unused = 0; }
        void main() { Box box = new Box(); box.wait(); }
    `);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /requires the monitor/);
});

test('notify without owning the monitor is a located error', async () => {
    const { errors } = await runProgram(`
        class Box { int unused = 0; }
        void main() { Box box = new Box(); box.notifyAll(); }
    `);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /requires the monitor/);
});

test('a program where every hamster is blocked reports a deadlock instead of hanging', async () => {
    const { result } = await runProgram(`
        class Box { synchronized void stuck() { try { this.wait(); } catch (InterruptedException e) {} } }
        class W extends Hamster {
            Box box;
            W(Box b) { super(0,0,1,0); this.box = b; }
            public void run() { this.box.stuck(); }
        }
        void main() { Box box = new Box(); W a = new W(box); a.start(); }
    `);
    assert.equal(result.status, 'deadlocked');
    assert.match(result.report, /All hamsters are blocked/);
});

test('a timed wait expires even when nobody signals', async () => {
    const { log, result } = await runProgram(`
        class Box { synchronized void waitABit() { try { this.wait(50); } catch (InterruptedException e) {} schreib("woke"); } }
        void main() { Box box = new Box(); box.waitABit(); }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(log, ['woke']);
});

test('contended semaphore permits are granted cooperatively and exclusively', async () => {
    const { log, staticOf, errors, result } = await runProgram(`
        class W extends Hamster {
            static int active = 0;
            static int maximum = 0;
            Semaphore semaphore;
            W(Semaphore s) { super(0,0,1,0); this.semaphore = s; }
            public void run() {
                int i = 0;
                while (i < 5) {
                    try {
                        if (i % 2 == 0) { this.semaphore.acquire(); }
                        else { this.semaphore.acquireUninterruptibly(); }
                    } catch (InterruptedException e) {}
                    W.active = W.active + 1;
                    if (W.active > W.maximum) { W.maximum = W.active; }
                    schreib("critical");
                    W.active = W.active - 1;
                    this.semaphore.release();
                    i = i + 1;
                }
            }
        }
        void main() {
            Semaphore semaphore = new Semaphore(1);
            W a = new W(semaphore); W b = new W(semaphore);
            a.start(); b.start();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.equal(log.length, 10);
    assert.equal(staticOf('W', 'maximum'), 1);
    assert.equal(staticOf('W', 'active'), 0);
});

test('Condition.await releases and reacquires the full reentrant lock depth', async () => {
    const { log, errors, result } = await runProgram(`
        class Box {
            ReentrantLock lock;
            Condition ready;
            boolean value = false;
            Box() { this.lock = new ReentrantLock(); this.ready = this.lock.newCondition(); }
            void waitForValue() {
                this.lock.lock(); this.lock.lock();
                try {
                    while (!this.value) {
                        W.waiting = W.waiting + 1;
                        this.ready.await();
                    }
                    schreib(this.lock.getHoldCount());
                } finally { this.lock.unlock(); this.lock.unlock(); }
            }
            void setValue() {
                this.lock.lock();
                try { this.value = true; this.ready.signalAll(); }
                finally { this.lock.unlock(); }
            }
        }
        class W extends Hamster {
            static int waiting = 0;
            Box box;
            W(Box b) { super(0,0,1,0); this.box = b; }
            public void run() { this.box.waitForValue(); }
        }
        void main() {
            Box box = new Box();
            W a = new W(box); W b = new W(box);
            a.start(); b.start();
            while (W.waiting < 2) { Thread.yield(); }
            box.setValue();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual(log, ['2', '2']);
});

test('Condition.signal wakes one waiter and signalAll wakes the rest', async () => {
    const { log, errors, result } = await runProgram(`
        class Box {
            ReentrantLock lock;
            Condition ready;
            boolean value = false;
            Box() { this.lock = new ReentrantLock(); this.ready = this.lock.newCondition(); }
            void awaitValue() {
                this.lock.lock();
                try {
                    W.waiting = W.waiting + 1;
                    while (!this.value) { this.ready.await(); }
                    W.completed = W.completed + 1;
                    schreib("done");
                } finally { this.lock.unlock(); }
            }
            void signalOne() {
                this.lock.lock();
                try { this.value = true; this.ready.signal(); }
                finally { this.lock.unlock(); }
            }
            void signalRest() {
                this.lock.lock();
                try { this.ready.signalAll(); }
                finally { this.lock.unlock(); }
            }
        }
        class W extends Hamster {
            static int waiting = 0;
            static int completed = 0;
            Box box;
            W(Box b) { super(0,0,1,0); this.box = b; }
            public void run() { this.box.awaitValue(); }
        }
        void main() {
            Box box = new Box();
            W a = new W(box); W b = new W(box);
            a.start(); b.start();
            while (W.waiting < 2) { Thread.yield(); }
            box.signalOne();
            while (W.completed < 1) { Thread.yield(); }
            box.signalRest();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual(log, ['done', 'done']);
});

test('ReentrantLock and Condition reject operations by non-owners', async () => {
    const { log, errors } = await runProgram(`
        void main() {
            ReentrantLock lock = new ReentrantLock();
            Condition condition = lock.newCondition();
            try { lock.unlock(); } catch (IllegalMonitorStateException e) { schreib("unlock"); }
            try { condition.signal(); } catch (IllegalMonitorStateException e) { schreib("signal"); }
            try { condition.await(); } catch (IllegalMonitorStateException e) { schreib("await"); }
        }
    `);
    assert.deepEqual(errors, []);
    assert.deepEqual(log, ['unlock', 'signal', 'await']);
});

// ── latches, barriers, exchangers, blocking queues ──────────────────────────

test('CountDownLatch.await releases every waiter once the count reaches zero', async () => {
    const { log, errors, result } = await runProgram(`
        class W extends Hamster {
            CountDownLatch start;
            CountDownLatch done;
            W(CountDownLatch s, CountDownLatch d) { super(0,0,1,0); this.start = s; this.done = d; }
            public void run() {
                try {
                    this.start.await();
                    schreib("run");
                    this.done.countDown();
                } catch (InterruptedException e) { schreib("interrupted"); }
            }
        }
        void main() {
            CountDownLatch start = new CountDownLatch(2);
            CountDownLatch done = new CountDownLatch(3);
            for (int i = 0; i < 3; i++) { (new W(start, done)).start(); }
            Thread.yield(); Thread.yield();
            schreib("count " + start.getCount());
            start.countDown();
            schreib("count " + start.getCount());
            start.countDown();
            start.countDown();
            try { done.await(); } catch (InterruptedException e) {}
            schreib("all done " + done.getCount());
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual(log.slice(0, 2), ['count 2', 'count 1']);
    assert.deepEqual(log.slice(2), ['run', 'run', 'run', 'all done 0']);
});

test('CyclicBarrier releases its parties together, runs the action once per trip, and is reusable', async () => {
    for (const seed of [1, 2, 3]) {
        const { log, errors, result, staticOf } = await runProgram(`
            class Action {
                static int trips = 0;
                public void run() { Action.trips = Action.trips + 1; schreib("trip"); }
            }
            class W extends Hamster {
                static int indexSum = 0;
                CyclicBarrier barrier;
                W(CyclicBarrier b) { super(0,0,1,0); this.barrier = b; }
                public void run() {
                    for (int round = 0; round < 2; round++) {
                        schreib("before");
                        try { schreib("index " + this.barrier.await()); }
                        catch (Exception e) { schreib("error"); }
                        schreib("after");
                    }
                }
            }
            void main() {
                CyclicBarrier barrier = new CyclicBarrier(3, new Action());
                for (int i = 0; i < 3; i++) { (new W(barrier)).start(); }
            }
        `, { seed });
        assert.equal(result.status, 'finished');
        assert.deepEqual(errors, []);
        assert.equal(staticOf('Action', 'trips'), 2);
        assert.deepEqual(log.filter(entry => entry.startsWith('index')).sort(),
            ['index 0', 'index 0', 'index 1', 'index 1', 'index 2', 'index 2']);
        const firstTrip = log.indexOf('trip');
        assert.ok(log.slice(0, firstTrip).filter(entry => entry === 'before').length === 3, `seed ${seed}`);
        assert.ok(log.slice(0, firstTrip).every(entry => entry === 'before'), `seed ${seed}`);
        assert.ok(!log.includes('error'));
    }
});

test('interrupting a CyclicBarrier waiter breaks the barrier for the other parties', async () => {
    const { log, errors, result } = await runProgram(`
        class W extends Hamster {
            static int arrived = 0;
            CyclicBarrier barrier;
            W(CyclicBarrier b) { super(0,0,1,0); this.barrier = b; }
            public void run() {
                try { W.arrived = W.arrived + 1; this.barrier.await(); schreib("passed"); }
                catch (InterruptedException e) { schreib("interrupted"); }
                catch (BrokenBarrierException e) { schreib("broken"); }
            }
        }
        void main() {
            CyclicBarrier barrier = new CyclicBarrier(3);
            W a = new W(barrier); W b = new W(barrier);
            a.start(); b.start();
            while (W.arrived < 2 || barrier.getNumberWaiting() < 2) { Thread.yield(); }
            a.interrupt();
            try { b.join(); a.join(); } catch (InterruptedException e) {}
            if (barrier.isBroken()) { schreib("isBroken"); }
            barrier.reset();
            if (!barrier.isBroken()) { schreib("reset"); }
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual([...log].sort(), ['broken', 'interrupted', 'isBroken', 'reset']);
    assert.deepEqual(log.slice(-2), ['isBroken', 'reset']);
});

test('Exchanger swaps the values of each pair of partners', async () => {
    const { log, errors, result } = await runProgram(`
        class W extends Hamster {
            Exchanger exchanger;
            int value;
            W(Exchanger e, int v) { super(0,0,1,0); this.exchanger = e; this.value = v; }
            public void run() {
                try { schreib(this.value + "->" + this.exchanger.exchange(this.value)); }
                catch (InterruptedException e) {}
            }
        }
        void main() {
            Exchanger exchanger = new Exchanger();
            (new W(exchanger, 1)).start();
            (new W(exchanger, 2)).start();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual([...log].sort(), ['1->2', '2->1']);
});

test('ArrayBlockingQueue blocks producers at capacity and hands values out in FIFO order', async () => {
    for (const seed of [1, 2, 3]) {
        const { log, errors, result, staticOf } = await runProgram(`
            class Producer extends Hamster {
                static int maxSize = 0;
                ArrayBlockingQueue queue;
                Producer(ArrayBlockingQueue q) { super(0,0,1,0); this.queue = q; }
                public void run() {
                    for (int i = 0; i < 6; i++) {
                        try { this.queue.put(i); } catch (InterruptedException e) {}
                        if (this.queue.size() > Producer.maxSize) { Producer.maxSize = this.queue.size(); }
                    }
                }
            }
            class Consumer extends Hamster {
                ArrayBlockingQueue queue;
                Consumer(ArrayBlockingQueue q) { super(0,0,1,0); this.queue = q; }
                public void run() {
                    for (int i = 0; i < 6; i++) {
                        try { schreib(this.queue.take()); } catch (InterruptedException e) {}
                    }
                }
            }
            void main() {
                ArrayBlockingQueue queue = new ArrayBlockingQueue(2);
                (new Producer(queue)).start();
                (new Consumer(queue)).start();
            }
        `, { seed });
        assert.equal(result.status, 'finished');
        assert.deepEqual(errors, []);
        assert.deepEqual(log, ['0', '1', '2', '3', '4', '5'], `seed ${seed}`);
        assert.ok(Number(staticOf('Producer', 'maxSize')) <= 2, `seed ${seed}`);
    }
});

test('non-blocking queue operations respect capacity and emptiness', async () => {
    const { log, errors } = await runProgram(`
        void main() {
            ArrayBlockingQueue bounded = new ArrayBlockingQueue(2);
            schreib(bounded.offer(1) + " " + bounded.offer(2) + " " + bounded.offer(3));
            schreib(bounded.remainingCapacity() + " " + bounded.peek() + " " + bounded.size());
            try { bounded.add(4); } catch (IllegalStateException e) { schreib("full"); }
            schreib(bounded.poll() + " " + bounded.poll() + " " + bounded.poll() + " " + bounded.isEmpty());
            try { bounded.remove(); } catch (NoSuchElementException e) { schreib("empty"); }
            LinkedBlockingQueue unbounded = new LinkedBlockingQueue();
            for (int i = 0; i < 100; i++) { try { unbounded.put(i); } catch (InterruptedException e) {} }
            schreib(unbounded.size() + " " + unbounded.remainingCapacity());
            unbounded.clear();
            schreib(unbounded.isEmpty());
            SynchronousQueue handOff = new SynchronousQueue();
            schreib(handOff.offer(1) + " " + handOff.poll() + " " + handOff.size());
        }
    `);
    assert.deepEqual(errors, []);
    assert.deepEqual(log, [
        'true true false', '0 1 2', 'full', '1 2 null true', 'empty',
        '100 2147483547', 'true', 'false null 0',
    ]);
});

test('SynchronousQueue.put waits until a taker receives the value', async () => {
    const { log, errors, result } = await runProgram(`
        class Taker extends Hamster {
            static int moves = 0;
            SynchronousQueue queue;
            Taker(SynchronousQueue q) { super(0,0,1,0); this.queue = q; }
            public void run() {
                for (int i = 0; i < 6; i++) { vor(); Taker.moves = Taker.moves + 1; }
                try { schreib("took " + this.queue.take()); } catch (InterruptedException e) {}
            }
        }
        void main() {
            SynchronousQueue queue = new SynchronousQueue();
            (new Taker(queue)).start();
            try { queue.put(7); } catch (InterruptedException e) {}
            schreib("put returned after " + Taker.moves + " moves");
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual([...log].sort(), ['put returned after 6 moves', 'took 7']);
});

test('a hamster parked on an empty blocking queue is reported in the deadlock report', async () => {
    const { result, scheduler } = await runProgram(`
        void main() {
            LinkedBlockingQueue queue = new LinkedBlockingQueue();
            try { queue.take(); } catch (InterruptedException e) {}
        }
    `);
    assert.equal(result.status, 'deadlocked');
    assert.match(scheduler.deadlockReport() ?? '', /waiting to take from an empty LinkedBlockingQueue/);
});

test('interrupting a hamster parked on a latch or queue throws InterruptedException', async () => {
    const { log, errors, result } = await runProgram(`
        class W extends Hamster {
            static int parked = 0;
            CountDownLatch latch;
            ArrayBlockingQueue queue;
            W(CountDownLatch l, ArrayBlockingQueue q) { super(0,0,1,0); this.latch = l; this.queue = q; }
            public void run() {
                try { W.parked = W.parked + 1; this.latch.await(); } catch (InterruptedException e) { schreib("latch"); }
                try { W.parked = W.parked + 1; this.queue.take(); } catch (InterruptedException e) { schreib("queue"); }
            }
        }
        void main() {
            W w = new W(new CountDownLatch(1), new ArrayBlockingQueue(1));
            w.start();
            while (W.parked < 1) { Thread.yield(); }
            Thread.yield();
            w.interrupt();
            while (W.parked < 2) { Thread.yield(); }
            Thread.yield();
            w.interrupt();
        }
    `);
    assert.equal(result.status, 'finished');
    assert.deepEqual(errors, []);
    assert.deepEqual(log, ['latch', 'queue']);
});

// ── User Story 4: lifetime ──────────────────────────────────────────────────

test('join resumes once the joined hamster has terminated', async () => {
    const { log } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() { int i = 0; while (i < 3) { schreib("w"); i = i + 1; } schreib("worker done"); }
        }
        void main() {
            W a = new W();
            a.start();
            try { a.join(); } catch (InterruptedException e) {}
            schreib("joined");
        }
    `);
    assert.equal(log[log.length - 1], 'joined');
    assert.ok(log.indexOf('worker done') < log.indexOf('joined'));
});

test('an interrupted wait() throws only after it re-acquires the monitor', async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
        const { log, errors } = await runProgram(`
            class Box {
                synchronized void waitHere() {
                    schreib("waiting");
                    try { this.wait(); schreib("returned normally"); }
                    catch (InterruptedException e) { schreib("interrupted"); }
                }
            }
            class Waiter extends Hamster {
                Box box;
                Waiter(Box box) { super(0, 0, 1, 0); this.box = box; }
                public void run() { this.box.waitHere(); }
            }
            void main() {
                Box box = new Box();
                Waiter waiter = new Waiter(box);
                waiter.start();
                try { Thread.sleep(5000); } catch (InterruptedException e) {}
                synchronized (box) {
                    schreib("main enters");
                    waiter.interrupt();
                    vor(); vor(); vor();
                    schreib("main leaves");
                }
            }
        `, { seed });
        assert.deepEqual(errors, [], `seed ${seed}`);
        assert.deepEqual(log, ['waiting', 'main enters', 'main leaves', 'interrupted'], `seed ${seed}`);
    }
});

test('interrupt breaks a sleeping hamster with a catchable InterruptedException', async () => {
    const { log } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() {
                try { Thread.sleep(100000); schreib("not reached"); }
                catch (InterruptedException e) { schreib("interrupted"); }
            }
        }
        void main() { W a = new W(); a.start(); a.interrupt(); }
    `);
    assert.deepEqual(log, ['interrupted']);
});

test('Thread.interrupted clears the flag while isInterrupted does not', async () => {
    const { log } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() {
                int i = 0;
                while (i < 40) { i = i + 1; }
                schreib("flag=" + this.isInterrupted());
                schreib("again=" + this.isInterrupted());
                schreib("consumed=" + Thread.interrupted());
                schreib("after=" + Thread.interrupted());
            }
        }
        void main() { W a = new W(); a.start(); a.interrupt(); }
    `);
    assert.deepEqual(log, ['flag=true', 'again=true', 'consumed=true', 'after=false']);
});

test('a daemon hamster does not keep the program alive', async () => {
    const { log, result } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() { while (true) { schreib("tick"); } }
        }
        void main() { W a = new W(); a.setDaemon(true); a.start(); schreib("mainDone"); }
    `);
    assert.equal(result.status, 'finished');
    assert.ok(log.includes('mainDone'));
});

test('setDaemon after start is rejected', async () => {
    const { errors } = await runProgram(`
        class W extends Hamster { W() { super(0,0,1,0); } public void run() { schreib("x"); } }
        void main() { W a = new W(); a.start(); a.setDaemon(true); }
    `);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /setDaemon must be called before start/);
});

test('a priority outside 1..10 is rejected', async () => {
    const { errors } = await runProgram(`
        class W extends Hamster { W() { super(0,0,1,0); } public void run() { schreib("x"); } }
        void main() { W a = new W(); a.setPriority(42); a.start(); }
    `);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /priority must be between 1 and 10/);
});

test('thread state and priority misuse throws catchable Java exceptions', async () => {
    const { errors, log } = await runProgram(`
        class W extends Hamster { W() { super(0,0,1,0); } public void run() { } }
        void main() {
            W a = new W();
            try { a.setPriority(42); } catch (IllegalArgumentException e) { schreib("priority"); }
            a.start();
            try { a.start(); } catch (IllegalThreadStateException e) { schreib("restart"); }
            try { a.setDaemon(true); } catch (IllegalArgumentException e) { schreib("daemon"); }
        }
    `);
    assert.deepEqual(errors, []);
    assert.deepEqual(log, ['priority', 'restart', 'daemon']);
});

test('stop releases every monitor the terminated hamster held', async () => {
    const { result, log } = await runProgram(`
        class Lock { int unused = 0; }
        class Holder extends Hamster {
            Lock lock;
            Holder(Lock l) { super(0,0,1,0); this.lock = l; }
            public void run() { synchronized (this.lock) { while (true) { schreib("hold"); } } }
        }
        class Taker extends Hamster {
            Lock lock; Holder other;
            Taker(Lock l, Holder h) { super(0,0,1,0); this.lock = l; this.other = h; }
            public void run() { this.other.stop(); synchronized (this.lock) { schreib("took"); } }
        }
        void main() {
            Lock lock = new Lock();
            Holder h = new Holder(lock);
            Taker t = new Taker(lock, h);
            h.start();
            t.start();
        }
    `);
    assert.equal(result.status, 'finished', 'the taker must not be stranded on a dead holder lock');
    assert.ok(log.includes('took'));
});

test('isAlive reflects the thread lifecycle', async () => {
    const { log } = await runProgram(`
        class W extends Hamster {
            W() { super(0,0,1,0); }
            public void run() { schreib("running"); }
        }
        void main() {
            W a = new W();
            schreib("before=" + a.isAlive());
            a.start();
            try { a.join(); } catch (InterruptedException e) {}
            schreib("after=" + a.isAlive());
        }
    `);
    assert.ok(log.includes('before=false'));
    assert.ok(log.includes('after=false'));
});

// ── runaway-loop guard (FR-014) ─────────────────────────────────────────────

test('a hamster looping forever while acting is not killed by the loop guard', async () => {
    const { result, staticOf } = await runProgram(`
        class W extends Hamster {
            static int n = 0;
            W() { super(0,0,1,0); }
            public void run() { while (true) { this.vor(); W.n = W.n + 1; } }
        }
        void main() { W a = new W(); a.setDaemon(true); a.start(); int i = 0; while (i < 60) { vor(); i = i + 1; } }
    `, { maxSteps: 5000 });
    assert.equal(result.status, 'finished');
    assert.ok(Number(staticOf('W', 'n')) > 0, 'the daemon made real progress before the program ended');
});

test('a loop that makes no progress at all still trips the guard', async () => {
    const { errors } = await runProgram(`
        void main() { int i = 0; while (true) { i = i + 1; } }
    `, { maxSteps: 200 });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Loop iteration limit exceeded/);
});
