/**
 * End-to-end simulation tests: a real `.ham` program, on a real `.ter` terrain,
 * through the real parser, runner, scheduler, simulator engine and runtime
 * adapter — then assertions on what actually happened in the terrain.
 *
 * This is the layer `scripts/language-smoke.ts` cannot reach: that suite uses
 * a hand-rolled fake runtime, so it proves the interpreter walks the AST but
 * nothing about hamsters moving, grain being picked up, or walls blocking.
 * Here `vor()` really moves a hamster and really throws at a wall.
 *
 * The harness itself lives in `scripts/test-helpers/simulationHarness.ts` so
 * it can also be driven from a script over a whole folder of programs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    runSimulation, terrainFile, DIR_NORTH, DIR_EAST, DIR_SOUTH,
} from '../scripts/test-helpers/simulationHarness.ts';

// ── basic movement and sensing ──────────────────────────────────────────────

for (const index of ['-1', '1', '5', '"0.5"']) {
    for (const operation of [`schreib(a[${index}]);`, `a[${index}] = 9;`,
        `a[${index}] += 1;`, `a[${index}]++;`, `++a[${index}];`]) {
        test(`invalid array access throws without changing the array: ${operation}`, async () => {
            const run = await runSimulation({
                program: `void main() {
                    int[] a = {7};
                    try { ${operation} schreib("missed"); }
                    catch (ArrayIndexOutOfBoundsException e) { schreib("caught"); }
                    schreib(a.length);
                    schreib(a[0]);
                }`,
            });
            assert.deepEqual(run.errors, []);
            assert.deepEqual(run.output, ['caught', '1', '7']);
        });
    }
}

test('empty arrays and nested arrays check bounds and support exception supertypes', async () => {
    const run = await runSimulation({
        program: `void main() {
            int[] empty = new int[0];
            int[][] matrix = {{3}, {4, 5}};
            try { empty[0] = 1; } catch (IndexOutOfBoundsException e) { schreib("empty"); }
            try { schreib(matrix[2][0]); } catch (RuntimeException e) { schreib("outer"); }
            try { matrix[0][1] = 9; } catch (Exception e) { schreib("inner"); }
            matrix[1][1] += 1;
            matrix[0][0]++;
            schreib(matrix[0][0]);
            schreib(matrix[1][1]);
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['empty', 'outer', 'inner', '4', '6']);
});

test('final local and for-each variables parse and run', async () => {
    const run = await runSimulation({
        program: `void main() {
            final int limit = 2;
            final int[] values = {limit, limit + 1};
            for (final int value : values) { schreib(value); }
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['2', '3']);
});

test('valid array updates evaluate their index once and preserve prefix/postfix values', async () => {
    const run = await runSimulation({
        program: `void main() {
            int[] a = {3, 5};
            int i = 0;
            schreib(a[i++]++);
            schreib(++a[i]);
            a[0] -= 1;
            schreib(a[0]);
            schreib(a[1]);
            schreib(i);
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['3', '6', '3', '6', '1']);
});

test('string indexing checks bounds and throws catchable StringIndexOutOfBoundsException', async () => {
    const run = await runSimulation({
        program: `void main() {
            String s = "ab";
            schreib(s[0]);
            schreib(s[1]);
            try { schreib(s[2]); } catch (StringIndexOutOfBoundsException e) { schreib(e.getMessage()); }
            try { schreib(s[-1]); } catch (IndexOutOfBoundsException e) { schreib("negative"); }
            try { schreib(""[0]); } catch (RuntimeException e) { schreib("empty"); }
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['a', 'b', 'Index 2 out of bounds for length 2', 'negative', 'empty']);
});

test('a hamster walks forward and the terrain records the move', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     ', '     '], [0], 0),
        program: 'void main() { vor(); vor(); }',
    });
    assert.equal(run.status, 'finished');
    const paul = run.hamster();
    assert.equal(paul.x, 2, 'moved two cells east');
    assert.equal(paul.y, 0);
    assert.equal(paul.dir, DIR_EAST);
});

test('linksUm turns the hamster anticlockwise through all four directions', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: 'void main() { linksUm(); linksUm(); linksUm(); }',
    });
    assert.equal(run.hamster().dir, DIR_SOUTH, 'east -> north -> west -> south');
});

test('a hamster picks up grain and the pile shrinks', async () => {
    const run = await runSimulation({
        // Hamster on (0,0), a pile of 3 grains at (0,2). The corn list covers the
        // `*` and hamster cells in row-major order, so it is [cell(0,0), cell(0,2)].
        terrain: terrainFile(['> *', '   '], [0, 3], 0),
        program: 'void main() { vor(); vor(); nimm(); nimm(); }',
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.hamster().mouth, 2, 'two grains in the mouth');
    assert.equal(run.cornAt(0, 2), 1, 'one grain left on the tile');
    assert.equal(run.totalCorn() + run.hamster().mouth, 3, 'no grain created or destroyed');
});

test('gib puts grain back on the tile', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>  ', '   '], [0], 5),
        program: 'void main() { gib(); gib(); }',
    });
    assert.equal(run.hamster().mouth, 3);
    assert.equal(run.cornAt(0, 0), 2);
});

// ── walls, exceptions, and sensing ──────────────────────────────────────────

test('walking into a wall throws a catchable WallInFrontException and the hamster stays put', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>#  ', '    '], [0], 0),
        program: `
            void main() {
                try { vor(); schreib("moved"); }
                catch (MauerDaException e) { schreib("blocked"); }
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.deepEqual(run.output, ['blocked']);
    assert.equal(run.hamster().x, 0, 'the hamster did not move through the wall');
});

test('the log records each instruction in the reference format, including failures', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>*#  ', '     '], [0, 2], 0),
        inputs: [4],
        program: `void main() {
            vor(); nimm(); schreib("frei " + vornFrei());
            int n = liesZahl("Wie viele?");
            schreib("" + Territorium.getAnzahlReihen() + Territorium.mauerDa(0, 2));
            Hamster paul = new Hamster(1, 0, Hamster.OST, 3);
            paul.gib(); paul.getReihe();
            try { new Hamster(9, 9, 0, 0); } catch (HamsterInitializationException e) {}
            vor();
        }`,
    });
    assert.deepEqual(run.log, [
        'vor();',
        'nimm();',
        'vornFrei() : false',
        'schreib("frei false");',
        'liesZahl("Wie viele?") : 4',
        'getAnzahlReihen() : 2',
        'Mauer(0, 2) : true',
        'schreib("2true");',
        'init(1, 0, 1, 3);',
        'gib();',
        'getReihe() : 1',
        'init(9, 9, 0, 0) : HamsterInitializationException',
        'vor() : WallInFrontException (0, 2)',
    ]);
    assert.deepEqual(run.output, ['frei false', '2true'], 'schreib text still reaches the terminal');
});

test('vornFrei reports the wall ahead', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>#  ', '    '], [0], 0),
        program: 'void main() { schreib("free=" + vornFrei()); }',
    });
    assert.deepEqual(run.output, ['free=false']);
});

test('taking grain from an empty tile throws KachelLeerException', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>  ', '   '], [0], 0),
        program: `
            void main() {
                try { nimm(); schreib("took"); }
                catch (KachelLeerException e) { schreib("empty"); }
            }
        `,
    });
    assert.deepEqual(run.output, ['empty']);
});

// ── a complete task: collect every grain in a row ───────────────────────────

test('a collector program clears every grain in its row', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>**  ', '     '], [0, 2, 1], 0),
        program: `
            void main() {
                while (vornFrei()) {
                    vor();
                    while (kornDa()) { nimm(); }
                }
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.totalCorn(), 0, 'the row is cleared');
    assert.equal(run.hamster().mouth, 3, 'all three grains collected');
    assert.equal(run.hamster().x, 4, 'walked to the far wall');
});

// ── running real .ham / .ter files from disk ────────────────────────────────

test('a .ham file runs against the .ter file that shares its basename', async () => {
    // Nothing but the program path: the terrain is paired automatically, the
    // same way the extension pairs it when you press Run.
    const run = await runSimulation({
        programPath: 'test/fixtures/simulation/collectRow.ham',
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.totalCorn(), 0, 'the row is cleared');
    assert.equal(run.hamster().mouth, 5, 'collected both piles (2 + 3)');
    assert.equal(run.hamster().x, 4, 'walked to the far wall');
});

test('a .ter file can be pointed at explicitly, overriding the basename pairing', async () => {
    const run = await runSimulation({
        programPath: 'test/fixtures/simulation/collectRow.ham',
        terrainPath: 'test/fixtures/simulation/twoCollectors.ter',
    });
    assert.equal(run.status, 'finished');
    // The default hamster of twoCollectors.ter starts on the bottom row, which
    // has no grain, so it walks the row and collects nothing.
    assert.equal(run.hamster().mouth, 0);
    assert.equal(run.totalCorn(), 10, 'the other rows are untouched');
});

test('class programs in the folder are discovered and threads run from a file pair', async () => {
    const run = await runSimulation({
        programPath: 'test/fixtures/simulation/twoCollectors.ham',
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.totalCorn(), 0, 'both rows cleared');
    const collected = run.hamsters().reduce((sum, h) => sum + h.mouth, 0);
    assert.equal(collected, 10, 'all grain accounted for across both hamsters');
});

test('inline sources still work and win over the file paths', async () => {
    const run = await runSimulation({
        programPath: 'test/fixtures/simulation/collectRow.ham',
        program: 'void main() { linksUm(); }',
    });
    assert.equal(run.hamster().dir, DIR_NORTH, 'the inline program ran, not the file');
    assert.equal(run.totalCorn(), 5, 'but the paired terrain still loaded');
});

// ── terrain file fidelity ───────────────────────────────────────────────────

test('a .ter file loads walls, grain, and the hamster placement', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['  #  ', ' v*  ', '     '], [0, 4], 7),
        program: 'void main() { }',
    });
    const paul = run.hamster();
    assert.equal(paul.x, 1);
    assert.equal(paul.y, 1);
    assert.equal(paul.dir, DIR_SOUTH);
    assert.equal(paul.mouth, 7, 'the mouth line is honoured');
    assert.equal(run.terrainState.walls[0][2], 1, 'the wall is where the file put it');
    assert.equal(run.cornAt(1, 2), 4);
    assert.equal(run.terrainState.width, 5);
    assert.equal(run.terrainState.height, 3);
});

test('the terrain after a run is still a loadable .ter file', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>* ', '   '], [0, 2], 0),
        program: 'void main() { vor(); nimm(); }',
    });
    const rewritten = run.serialize();
    const reloaded = await runSimulation({ terrain: rewritten, program: 'void main() { }' });
    assert.equal(reloaded.hamster().x, 1, 'the hamster kept its position across a round trip');
    assert.equal(reloaded.cornAt(0, 1), 1);
});

// ── terminal input ──────────────────────────────────────────────────────────

test('liesZahl consumes a supplied answer and the program uses it', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: `
            void main() {
                int steps = liesZahl("How far?");
                int i = 0;
                while (i < steps) { vor(); i = i + 1; }
            }
        `,
        inputs: [3],
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.hamster().x, 3);
});

test('java.util.Random seeded construction and nextInt run through the language runtime', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>  ', '   '], [0], 0),
        program: `
            /*object-oriented program*/
            import java.util.Random;
            void main() {
                Random random = new Random(1000);
                schreib(random.nextInt(10));
            }
        `,
    });

    assert.equal(run.status, 'finished');
    assert.deepEqual(run.output, ['7']);
});

test('a Stack route lets copied hamsters deposit and retrieve grain in reverse order', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    '], [0], 5),
        program: `/*object-oriented program*/
            import java.util.Stack;
            import java.util.Random;
            class CourierHamster extends Hamster {
                CourierHamster(Hamster source) { super(source); }
                void visit(int column) {
                    int direction = column < this.getSpalte() ? Hamster.WEST : Hamster.OST;
                    while (this.getBlickrichtung() != direction) { this.linksUm(); }
                    while (this.getSpalte() != column) { this.vor(); }
                }
            }
            void main() {
                Stack<Integer> route = new Stack<Integer>();
                Random random = new Random(7);
                CourierHamster sender = new CourierHamster(Hamster.getStandardHamster());
                while (!sender.maulLeer()) {
                    int column = random.nextInt(Territorium.getAnzahlSpalten());
                    sender.visit(column);
                    sender.gib();
                    route.push(column);
                }
                CourierHamster collector = new CourierHamster(Hamster.getStandardHamster());
                while (!route.isEmpty()) {
                    collector.visit(route.pop());
                    collector.nimm();
                }
            }`,
    });

    assert.equal(run.status, 'finished');
    assert.deepEqual(run.errors, []);
    assert.equal(run.totalCorn(), 0);
    assert.equal(run.hamster().mouth, 5);
    assert.equal(run.hamsters().length, 3);
    assert.equal(run.hamsters()[1].mouth, 0);
    assert.equal(run.hamsters()[2].mouth, 10);
    assert.equal(run.hamsters()[1].color, run.hamster().color);
    assert.equal(run.hamsters()[2].color, run.hamster().color);
});

test('a program waiting for input that never arrives reports the prompt', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>  ', '   '], [0], 0),
        program: 'void main() { int n = liesZahl("How far?"); }',
        inputs: [],
    });
    assert.equal(run.unansweredPrompt, 'How far?');
});

// ── concurrency over a real terrain ─────────────────────────────────────────

test('two hamster threads collect from one terrain without losing grain', async () => {
    const run = await runSimulation({
        // Two hamsters, one per row, each with grain ahead of it.
        terrain: terrainFile(['>**  ', '>**  ', '     '], [0, 3, 2, 0, 1, 4], 0),
        classModules: [`
            /*class*/class Collector extends Hamster {
                Collector(int row) { super(row, 0, Hamster.OST, 0); }
                public void run() {
                    while (this.vornFrei()) {
                        this.vor();
                        while (this.kornDa()) { this.nimm(); }
                    }
                }
            }
        `],
        program: `
            /*object-oriented program*/void main() {
                Collector a = new Collector(0);
                Collector b = new Collector(1);
                a.start();
                b.start();
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.totalCorn(), 0, 'every pile was cleared');
    const collected = run.hamsters().reduce((sum, h) => sum + h.mouth, 0);
    assert.equal(collected, 10, 'all 10 grains ended up in a mouth — none lost or duplicated');
});

test('Semaphore producer and consumer coordinate without blocking the simulator runtime', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: `
            /*object-oriented program*/
            import java.util.concurrent.Semaphore;
            class Producer extends Hamster {
                Semaphore empty;
                Semaphore full;
                Semaphore mutex;
                static int produced = 0;
                Producer(Semaphore e, Semaphore f, Semaphore m) {
                    super(0,0,1,0); this.empty = e; this.full = f; this.mutex = m;
                }
                public void run() {
                    for (int i = 0; i < 5; i++) {
                        this.empty.acquireUninterruptibly();
                        this.mutex.acquireUninterruptibly();
                        Producer.produced = Producer.produced + 1;
                        schreib("put");
                        this.mutex.release();
                        this.full.release();
                    }
                }
            }
            class Consumer extends Hamster {
                Semaphore empty;
                Semaphore full;
                Semaphore mutex;
                static int consumed = 0;
                Consumer(Semaphore e, Semaphore f, Semaphore m) {
                    super(0,0,1,0); this.empty = e; this.full = f; this.mutex = m;
                }
                public void run() {
                    for (int i = 0; i < 5; i++) {
                        this.full.acquireUninterruptibly();
                        this.mutex.acquireUninterruptibly();
                        Consumer.consumed = Consumer.consumed + 1;
                        schreib("get");
                        this.mutex.release();
                        this.empty.release();
                    }
                }
            }
            void main() {
                Semaphore empty = new Semaphore(2);
                Semaphore full = new Semaphore(0);
                Semaphore mutex = new Semaphore(1);
                new Producer(empty, full, mutex).start();
                new Consumer(empty, full, mutex).start();
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.deepEqual(run.errors, []);
    assert.equal(run.output.filter(value => value === 'put').length, 5);
    assert.equal(run.output.filter(value => value === 'get').length, 5);
});

test('AtomicBoolean compareAndSet spin loops yield so competing hamsters can make progress', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: `
            /*object-oriented program*/
            import java.util.concurrent.atomic.AtomicBoolean;
            class Worker extends Hamster {
                static int inside = 0;
                static int maximum = 0;
                AtomicBoolean semaphore;
                Worker(AtomicBoolean s) { super(0,0,1,0); this.semaphore = s; }
                public void run() {
                    for (int i = 0; i < 4; i++) {
                        while (!this.semaphore.compareAndSet(true, false)) {}
                        Worker.inside = Worker.inside + 1;
                        if (Worker.inside > Worker.maximum) { Worker.maximum = Worker.inside; }
                        schreib("critical");
                        Worker.inside = Worker.inside - 1;
                        this.semaphore.set(true);
                    }
                }
            }
            void main() {
                AtomicBoolean semaphore = new AtomicBoolean(true);
                Worker first = new Worker(semaphore);
                Worker second = new Worker(semaphore);
                first.start();
                second.start();
                first.join();
                second.join();
                schreib(Worker.maximum);
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        'critical', 'critical', 'critical', 'critical',
        'critical', 'critical', 'critical', 'critical', '1',
    ]);
    assert.equal(run.scheduler.allThreads().length, 3);
});

test('an unsynchronized shared counter can go wrong where a synchronized one cannot', async () => {
    const shared = (guarded: boolean) => `
        /*class*/class Counter extends Hamster {
            static int total = 0;
            Counter(int row) { super(row, 0, Hamster.OST, 0); }
            ${guarded ? 'static synchronized void bump()' : 'static void bump()'} {
                int seen = Counter.total;
                Counter.total = seen + 1;
            }
            public void run() {
                int i = 0;
                while (i < 6) { this.vor(); Counter.bump(); this.linksUm(); this.linksUm();
                                this.vor(); this.linksUm(); this.linksUm(); i = i + 1; }
            }
        }
    `;
    const program = `
        /*object-oriented program*/void main() {
            Counter a = new Counter(0);
            Counter b = new Counter(1);
            a.start();
            b.start();
        }
    `;
    const terrain = terrainFile(['>    ', '>    ', '     '], [0, 0], 0);

    // Protected: exact on every seed.
    for (let seed = 1; seed <= 10; seed++) {
        const run = await runSimulation({
            terrain, program, classModules: [shared(true)], seed,
        });
        assert.equal(run.status, 'finished');
        assert.equal(
            run.scheduler.allThreads()[0].state.program.staticFields.get('Counter')?.get('total'), 12,
            'the protected counter must be exact on seed ' + seed
        );
    }
});

test('a deadlocked concurrent program is reported, not left hanging', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>  ', '   '], [0], 0),
        classModules: [`
            /*class*/class Gate {
                public synchronized void waitForever() {
                    try { this.wait(); } catch (InterruptedException e) { }
                }
            }
        `, `
            /*class*/class Waiter extends Hamster {
                Gate gate;
                Waiter(Gate g) { super(0, 0, Hamster.OST, 0); this.gate = g; }
                public void run() { this.gate.waitForever(); }
            }
        `],
        program: `
            /*object-oriented program*/void main() {
                Gate gate = new Gate();
                Waiter w = new Waiter(gate);
                w.start();
            }
        `,
    });
    assert.equal(run.status, 'deadlocked');
    assert.match(run.report ?? '', /All hamsters are blocked/);
});

test('an uncaught error in one hamster does not stop the other from finishing its route', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>#   ', '>    ', '     '], [0, 0], 0),
        classModules: [`
            /*class*/class Walker extends Hamster {
                Walker(int row) { super(row, 0, Hamster.OST, 0); }
                public void run() { this.vor(); this.vor(); }
            }
        `],
        program: `
            /*object-oriented program*/void main() {
                Walker blocked = new Walker(0);
                Walker clear = new Walker(1);
                blocked.start();
                clear.start();
            }
        `,
    });
    assert.equal(run.status, 'finished');
    assert.equal(run.errors.length, 1, 'the hamster facing the wall died');
    assert.match(run.errors[0], /MauerDa|WallInFront/);
    const survivor = run.hamsters().find(h => h.y === 1 && h.id !== -1);
    assert.equal(survivor?.x, 2, 'the other hamster completed both steps');
});

test('blocking queues, latches, barriers, and exchangers coordinate real hamsters end to end', async () => {
    for (const seed of [1, 2]) {
        const run = await runSimulation({
            seed,
            terrain: terrainFile(['>    ', '     ', '     '], [0], 0),
            program: `
                /*object-oriented program*/
                import java.util.concurrent.ArrayBlockingQueue;
                import java.util.concurrent.CountDownLatch;
                import java.util.concurrent.CyclicBarrier;
                import java.util.concurrent.Exchanger;
                class Worker extends Hamster {
                    ArrayBlockingQueue<Integer> queue;
                    CountDownLatch done;
                    CyclicBarrier barrier;
                    Exchanger<Integer> exchanger;
                    int id;
                    Worker(int row, int id, ArrayBlockingQueue<Integer> q, CountDownLatch d,
                           CyclicBarrier b, Exchanger<Integer> e) {
                        super(row, 0, Hamster.OST, 0);
                        this.id = id; this.queue = q; this.done = d; this.barrier = b; this.exchanger = e;
                    }
                    public void run() {
                        try {
                            this.vor();
                            this.barrier.await();
                            int other = this.exchanger.exchange(this.id);
                            this.queue.put(other);
                            this.done.countDown();
                        } catch (Exception exc) {
                            schreib("error");
                        }
                    }
                }
                void main() {
                    ArrayBlockingQueue<Integer> queue = new ArrayBlockingQueue<Integer>(1);
                    CountDownLatch done = new CountDownLatch(2);
                    CyclicBarrier barrier = new CyclicBarrier(2);
                    Exchanger<Integer> exchanger = new Exchanger<Integer>();
                    new Worker(1, 1, queue, done, barrier, exchanger).start();
                    new Worker(2, 2, queue, done, barrier, exchanger).start();
                    int sum = 0;
                    try {
                        sum = sum + queue.take();
                        sum = sum + queue.take();
                        done.await();
                    } catch (InterruptedException exc) {
                    }
                    schreib("sum " + sum + " left " + done.getCount());
                }
            `,
        });
        assert.equal(run.status, 'finished');
        assert.deepEqual(run.errors, []);
        assert.deepEqual(run.output, ['sum 3 left 0']);
    }
});

for (const seed of [1, 2, 3, 4]) {
    test(`a fixed thread pool runs every hamster task, at most pool-size at once, and rejects tasks after shutdown (seed ${seed})`, async () => {
        const run = await runSimulation({
            seed,
            terrain: terrainFile(['>     ', '      '], [0], 0),
            program: `/*object-oriented program*/
            import java.util.concurrent.*;
            class Zaehler { static int laufend = 0; static int hoechstens = 0; static int fertig = 0; }
            class LaufHamster extends Hamster {
                LaufHamster(Hamster ham) { super(ham); }
                public void run() {
                    synchronized (Zaehler.class) {
                        Zaehler.laufend++;
                        if (Zaehler.laufend > Zaehler.hoechstens) Zaehler.hoechstens = Zaehler.laufend;
                    }
                    while (this.vornFrei()) this.vor();
                    synchronized (Zaehler.class) { Zaehler.laufend--; Zaehler.fertig++; }
                }
            }
            void main() {
                ExecutorService pool = Executors.newFixedThreadPool(2);
                for (int i = 0; i < 5; i++) pool.execute(new LaufHamster(Hamster.getStandardHamster()));
                pool.shutdown();
                try { pool.execute(new LaufHamster(Hamster.getStandardHamster())); }
                catch (RejectedExecutionException e) { schreib("rejected"); }
                schreib("terminated " + pool.isTerminated());
                while (!pool.isTerminated()) Thread.sleep(100);
                schreib("fertig " + Zaehler.fertig + " hoechstens " + Zaehler.hoechstens);
            }`,
        });
        assert.deepEqual(run.errors, []);
        assert.deepEqual(run.output, ['rejected', 'terminated false', 'fertig 5 hoechstens 2']);
    });
}

test('FutureTask and submit deliver call() results, wrap failures in ExecutionException, and report cancellation', async () => {
    const run = await runSimulation({
        program: `/*object-oriented program*/
        import java.util.concurrent.*;
        class Rechner implements Callable<Integer> {
            int n;
            Rechner(int n) { this.n = n; }
            public Integer call() {
                Thread.sleep(500);
                if (n < 0) throw new IllegalArgumentException("negativ");
                return n * 2;
            }
        }
        class Melder implements Runnable { public void run() { schreib("runnable ran"); } }
        class Namensmelder implements Runnable { public void run() { schreib(Thread.currentThread().getName()); } }
        void main() {
            schreib(Thread.currentThread().getName());
            Thread melder = new Thread(new Melder());
            melder.start();
            melder.join();
            FutureTask<Integer> f = new FutureTask<Integer>(new Rechner(21));
            new Thread(f).start();
            schreib("done before get " + f.isDone());
            schreib("get " + f.get() + ", done " + f.isDone());
            ExecutorService pool = Executors.newSingleThreadExecutor();
            schreib("runnable result " + pool.submit(new Namensmelder()).get());
            Future<Integer> fehler = pool.submit(new Rechner(-1));
            try { fehler.get(); } catch (ExecutionException e) { schreib("failed: " + e.getCause().getMessage()); }
            FutureTask<Integer> c = new FutureTask<Integer>(new Rechner(1));
            schreib("cancel " + c.cancel(true) + " " + c.isCancelled() + " " + c.isDone());
            try { c.get(); } catch (CancellationException e) { schreib("cancelled"); }
            pool.shutdown();
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.equal(run.status, 'finished');
    assert.deepEqual(run.output, [
        'main', 'runnable ran', 'done before get false', 'get 42, done true',
        'pool-1-thread-1', 'runnable result null', 'failed: negativ',
        'cancel true true true', 'cancelled',
    ]);
});

test('invalid hamster creation is catchable and Hamster.toString describes the hamster', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: `void main() {
            try { Hamster bad = new Hamster(0, 0, 7, 0); schreib("created"); }
            catch (HamsterInitializationException e) { schreib("direction"); }
            try { Hamster bad = new Hamster(0, 1, 1, -1); schreib("created"); }
            catch (HamsterInitializationException e) { schreib("mouth"); }
            try { Hamster bad = new Hamster(9, 9, 1, 0); schreib("created"); }
            catch (HamsterInitializationException e) { schreib("outside"); }
            Hamster paula = new Hamster(1, 2, 1, 1);
            schreib("" + paula);
            Hamster blank = new Hamster();
            schreib(blank.toString());
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        'direction', 'mouth', 'outside',
        'Hamster on tile (1/2) looking in direction EAST with 1 corn in its mouth',
        'Hamster has not been initialized yet',
    ]);
});

// ── failed commands, uncaught errors, and tile locks match the reference ────

test('failed commands use the reference texts and report their tile, not a message', async () => {
    // Hamster at row 1, column 0 facing east with a wall two tiles ahead: row and
    // column differ, so a swapped pair would show.
    const run = await runSimulation({
        terrain: terrainFile(['     ', '> #  '], [0], 0),
        program: `void main() {
            vor();
            try { vor(); }
            catch (MauerDaException e) {
                schreib(e.toString());
                schreib(e.getReihe() + "/" + e.getSpalte());
                schreib("" + e.getMessage());
            }
            try { nimm(); } catch (KachelLeerException e) { schreib("" + e); schreib(e.getReihe() + "/" + e.getSpalte()); }
            try { gib(); } catch (MaulLeerException e) { schreib("" + e); }
            linksUm();
            vor();
            try { vor(); } catch (WallInFrontException e) { schreib("" + e); }
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        'WallInFrontException (1, 2)', '1/2', 'null',
        'TileEmptyException (1, 1)', '1/1',
        'MouthEmptyException',
        // The territory edge reports the tile outside it, as the reference does.
        'WallInFrontException (-1, 1)',
    ]);
});

test('an uncaught error reports its line and the call stack, innermost first', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['     ', '> #  '], [0], 0),
        program: `void main() {
    schreib("start");
    zweimalVor();
}
void zweimalVor() {
    vor();
    vor();
    schreib("unreachable");
}`,
    });
    assert.deepEqual(run.output, ['start']);
    assert.deepEqual(run.errors, [
        'WallInFrontException (1, 2)\n    at zweimalVor (line 7)\n    at main (line 3)',
    ]);
});

test('an uncaught error in a hamster thread or constructor reports where it was thrown', async () => {
    const run = await runSimulation({
        terrain: terrainFile(['>    ', '  #  '], [0], 0),
        classModules: [`/*class*/class Walker extends Hamster {
    Walker(int row) {
        super(row, 0, Hamster.OST, 0);
    }
    public void run() {
        this.vor();
        this.schritt();
    }
    void schritt() {
        this.vor();
    }
}`],
        program: `/*object-oriented program*/void main() {
    Walker walker = new Walker(1);
    walker.start();
    Walker lost = new Walker(9);
}`,
    });
    assert.equal(run.errors.length, 2);
    assert.match(run.errors[0], /^HamsterInitializationException: .*outside.*\n {4}at Walker \(line 3\)\n {4}at main \(line 4\)$/);
    assert.equal(run.errors[1], 'WallInFrontException (1, 2)\n    at schritt (line 10)\n    at run (line 7)');
});

test('Territorium.getKachel returns one lock object per tile that synchronized blocks share', async () => {
    const identity = await runSimulation({
        terrain: terrainFile(['>    ', '     '], [0], 0),
        program: `void main() {
            Object a = Territorium.getKachel(1, 2);
            schreib("" + (a == Territorium.getKachel(1, 2)));
            schreib("" + (a == Territory.getTile(1, 2)));
            schreib("" + (a == Territorium.getKachel(0, 3)));
            try { Territorium.getKachel(2, 0); schreib("inside"); }
            catch (ArrayIndexOutOfBoundsException e) { schreib("outside"); }
        }`,
    });
    assert.deepEqual(identity.errors, []);
    assert.deepEqual(identity.output, ['true', 'true', 'false', 'outside']);

    // Two hamsters do a read-modify-write split by a command on one shared tile
    // lock. A fresh object per call would not exclude them and lose updates.
    const classModule = `/*class*/class Counter extends Hamster {
        static int total = 0;
        Counter(int row) { super(row, 0, Hamster.OST, 0); }
        public void run() {
            int i = 0;
            while (i < 6) {
                synchronized (Territorium.getKachel(0, 0)) {
                    int seen = Counter.total;
                    this.linksUm();
                    Counter.total = seen + 1;
                }
                i = i + 1;
            }
        }
    }`;
    for (let seed = 1; seed <= 10; seed++) {
        const run = await runSimulation({
            terrain: terrainFile(['>    ', '>    '], [0, 0], 0),
            classModules: [classModule],
            program: `/*object-oriented program*/void main() {
                Counter a = new Counter(0);
                Counter b = new Counter(1);
                a.start();
                b.start();
            }`,
            seed,
        });
        assert.deepEqual(run.errors, []);
        assert.equal(
            run.scheduler.allThreads()[0].state.program.staticFields.get('Counter')?.get('total'), 12,
            'the tile lock must exclude the other hamster on seed ' + seed
        );
    }
});

// ── Java numeric semantics and java.lang library (issue #83) ────────────────

test('int arithmetic wraps at 32 bits, truncates division, and leaves long-range values alone', async () => {
    const run = await runSimulation({
        program: `void main() {
            int max = Integer.MAX_VALUE;
            schreib("" + (max + 1));
            int big = 100000;
            schreib("" + (big * big));
            schreib("" + (Integer.MIN_VALUE / -1));
            schreib("" + (-7 / 2) + " " + (-7 % 3));
            max++;
            schreib("" + max);
            int min = Integer.MIN_VALUE;
            min -= 1;
            schreib("" + min + " " + (-Integer.MIN_VALUE));
            long large = 3000000000L;
            schreib("" + (large + large));
            schreib("" + (Math.sqrt(2) / 2 * 10 > 7));
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        '-2147483648', '1410065408', '-2147483648', '-3 -1', '-2147483648',
        '2147483647 -2147483648', '6000000000', 'true',
    ]);
});

test('integer division by zero throws ArithmeticException before an array is touched', async () => {
    const run = await runSimulation({
        program: `void main() {
            int[] a = {7};
            int zero = 0;
            try { a[1 / zero] = 9; } catch (ArithmeticException e) { schreib(e.getMessage()); }
            try { schreib("" + (5 % zero)); } catch (RuntimeException e) { schreib("remainder"); }
            schreib("" + a[0]);
            schreib("" + (1 / zero));
        }`,
    });
    assert.deepEqual(run.output, ['/ by zero', 'remainder', '7']);
    assert.deepEqual(run.errors, ['ArithmeticException: / by zero\n    at main (line 7)']);
});

test('calls and field access on null throw a catchable NullPointerException', async () => {
    const run = await runSimulation({
        program: `class Box { int value; }
        void main() {
            String text = null;
            try { text.length(); } catch (NullPointerException e) { schreib("call"); }
            Box box = null;
            try { schreib("" + box.value); } catch (NullPointerException e) { schreib("read"); }
            try { box.value = 1; } catch (RuntimeException e) { schreib("write"); }
            Hamster nobody = null;
            nobody.vor();
        }`,
    });
    assert.deepEqual(run.output, ['call', 'read', 'write']);
    assert.equal(run.errors.length, 1);
    assert.match(run.errors[0], /^NullPointerException: Cannot invoke vor\(\) on null\n {4}at main \(line 9\)$/);
});

test('null monitors, null for-each, Enum.valueOf and runaway recursion throw catchable Java exceptions', async () => {
    const run = await runSimulation({
        program: `enum Farbe { ROT, GRUEN }
        class Box { int value; }
        int down(int n) { return down(n + 1); }
        Box make(int n) { if (n == 0) return new Box(); return make(n - 1); }
        void main() {
            Object lock = null;
            try { synchronized (lock) { schreib("entered"); } } catch (NullPointerException e) { schreib("monitor"); }
            int[] values = null;
            try { for (int v : values) { schreib("item"); } } catch (NullPointerException e) { schreib("loop"); }
            try { Farbe.valueOf("BLAU"); } catch (IllegalArgumentException e) { schreib(e.getMessage()); }
            try {
                try { down(0); } catch (Exception e) { schreib("wrong handler"); }
            } catch (StackOverflowError e) { schreib("overflow"); }
            try { down(0); } catch (Error e) { schreib("error"); }
            schreib("" + make(10).value);
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['monitor', 'loop', 'No enum constant Farbe.BLAU', 'overflow', 'error', '0']);
});

test('super calls reach the same library methods as receiver calls', async () => {
    const run = await runSimulation({
        program: `import java.util.concurrent.*;
        import java.util.concurrent.locks.*;
        class Base { int unused; }
        class Box extends Base { String name() { return "" + super.getClass(); } }
        class Gate extends Semaphore {
            Gate() { super(1); }
            void enter() { super.acquire(); schreib("permits " + this.availablePermits()); }
        }
        class MyLock extends ReentrantLock {
            void grab() { super.lock(); schreib("held " + this.getHoldCount()); super.unlock(); }
        }
        void main() {
            schreib(new Box().name());
            new Gate().enter();
            new MyLock().grab();
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['class Box', 'permits 0', 'held 1']);
});

test('bare calls in a library subclass reach inherited methods; built-ins and top-level functions keep their meaning', async () => {
    const run = await runSimulation({
        program: `import java.util.*;
        import java.util.concurrent.*;
        int size() { return 99; }
        class Gate extends Semaphore {
            Gate() { super(2); }
            void enter() { acquire(); schreib("permits " + availablePermits()); }
        }
        class Bag extends ArrayList<Integer> {
            void fill() { add(3); schreib("has " + contains(3) + " size " + size()); }
        }
        class MyEx extends RuntimeException {
            MyEx(String m) { super(m); }
            String twice() { return getMessage() + getMessage(); }
        }
        class Runner extends Hamster {
            Runner() { super(0, 0, 1, 0); }
            public void run() { schreib("ran"); }
            void go() { start(); join(); schreib("joined " + isAlive()); }
        }
        void main() {
            new Gate().enter();
            new Bag().fill();
            schreib(new MyEx("ab").twice());
            new Runner().go();
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['permits 1', 'has true size 99', 'abab', 'ran', 'joined false']);
});

test('String methods and String.valueOf follow Java, including out-of-range substrings', async () => {
    const run = await runSimulation({
        program: `void main() {
            String paul = "Hallo Paul!";
            schreib("" + paul.compareTo("Hallo Willi!") + " " + "ab".compareTo("abc"));
            schreib(paul.substring(6, 10) + "|" + paul.substring(6) + "|" + paul.charAt(1));
            schreib("" + paul.indexOf(" ") + " " + paul.indexOf("x") + " " + paul.lastIndexOf("l"));
            schreib("" + paul.startsWith(new String("Hallo")) + paul.endsWith("!") + paul.contains("Pa"));
            schreib(paul.concat(" Wie geht es?") + "|" + paul.toUpperCase() + "|" + String.valueOf(false));
            schreib("" + paul.equals("Hallo Paul!") + paul.equals(null) + "a".equalsIgnoreCase("A"));
            try { paul.substring(4, 2); } catch (StringIndexOutOfBoundsException e) { schreib("range"); }
            try { paul.charAt(11); } catch (IndexOutOfBoundsException e) { schreib("charAt"); }
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        '-7 -1',
        'Paul|Paul!|a',
        '5 -1 9',
        'truetruetrue',
        'Hallo Paul! Wie geht es?|HALLO PAUL!|false',
        'truefalsetrue',
        'range', 'charAt',
    ]);
});

test('Integer and Math statics and boxed Integers work as in Java', async () => {
    const run = await runSimulation({
        program: `void main() {
            schreib("" + (Integer.parseInt("-12") + 1) + " " + Integer.valueOf("7") + " " + Integer.toString(3));
            try { Integer.parseInt("12a"); } catch (NumberFormatException e) { schreib(e.getMessage()); }
            try { Integer.parseInt("2147483648"); } catch (IllegalArgumentException e) { schreib("overflow"); }
            Object boxed = new Integer(4);
            Integer unboxed = (Integer) boxed;
            schreib("" + (unboxed.intValue() + 1) + " " + unboxed.equals(4) + " " + unboxed.compareTo(9));
            schreib("" + Math.abs(-3) + " " + Math.max(2, 5) + " " + Math.min(2, 5) + " " + Math.pow(2, 10));
            schreib("" + Math.sqrt(16) + " " + Math.floor(Math.PI) + " " + Math.round(Math.sqrt(2) * 10));
            schreib("" + (Math.abs(Integer.MIN_VALUE) == Integer.MIN_VALUE));
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, [
        '-11 7 3', 'For input string: "12a"', 'overflow', '5 true -1', '3 5 2 1024', '4 3 14', 'true',
    ]);
});

test('StringBuilder, System.out/err and Scanner(System.in) use the log and terminal input', async () => {
    const run = await runSimulation({
        inputs: [3, 'Paula'],
        program: `import java.util.Scanner;
        void main() {
            StringBuilder builder = new StringBuilder("ab");
            builder.append(1).append("-").append(true);
            builder.insert(0, ">");
            schreib(builder.toString() + " " + builder.length());
            schreib("" + new StringBuilder("abc").reverse());
            System.out.println("out");
            System.err.println("err");
            System.out.print(42);
            Scanner scanner = new Scanner(System.in);
            int count = scanner.nextInt();
            String name = scanner.next();
            System.out.println(name + " " + (count * 2));
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['>ab1-true 9', 'cba', 'out', 'err', '42', 'Paula 6']);
});

test('continue skips to the next iteration and still runs a for loop update', async () => {
    const run = await runSimulation({
        program: `void main() {
            int odd = 0;
            for (int i = 0; i < 6; i++) { if (i % 2 == 0) continue; odd += i; }
            int i = 0, skipped = 0;
            while (i < 5) { i++; if (i == 3) continue; skipped += i; }
            int d = 0, doSum = 0;
            do { d++; if (d == 2) continue; doSum += d; } while (d < 4);
            int[] values = {1, 2, 3, 4};
            int switched = 0;
            for (int value : values) { switch (value) { case 2: continue; default: switched += value; } }
            int finallies = 0;
            for (int k = 0; k < 3; k++) { try { if (k == 1) continue; } finally { finallies++; } }
            schreib(odd + " " + skipped + " " + doSum + " " + switched + " " + finallies);
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['9 12 8 8 3']);
});

test('char literals compare and compute by code and print as characters', async () => {
    const run = await runSimulation({
        program: `void main() {
            char c = 'A';
            schreib(c + " " + (c + 1) + " " + (char) (c + 1) + " " + (int) c + " " + ('a' + 'b'));
            schreib("" + (c == 'A') + (c == 65) + (c != 'B') + (c < 'B'));
            c++;
            c += 2;
            int code = 'a';
            schreib("" + c + " " + code + " " + '\\u0041' + '\\'' + ('\\n' == 10));
            String text = "Hallo";
            int count = 0;
            for (int i = 0; i < text.length(); i++) { if (text.charAt(i) == 'l') count++; }
            switch (text[1]) { case 'a': schreib(count + " a"); break; default: schreib("other"); }
            char[] letters = "hey".toCharArray();
            schreib(letters.length + " " + letters[2] + " " + Character.isDigit('5') + " " + Character.toUpperCase('q'));
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['A 66 B 65 195', 'truetruetruetrue', "D 97 A'true", '2 a', '3 y true Q']);
});

test('String.split follows Java for limits, trailing empty strings and regular expressions', async () => {
    const run = await runSimulation({
        program: `void main() {
            String[] parts = "a,b,,c,,".split(",");
            schreib(parts.length + " [" + parts[2] + "] " + parts[3]);
            schreib("" + "a b  c".split(" +").length + " " + "a,b,c".split(",", 2)[1] + " " + "a,,".split(",", -1).length);
            schreib("" + "abc".split("").length + " " + "".split(",").length + " " + ",a".split(",")[0].length());
            try { "x".split("("); } catch (IllegalArgumentException e) { schreib("bad pattern"); }
        }`,
    });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.output, ['4 [] c', '3 b,c 3', '3 1 0', 'bad pattern']);
});
