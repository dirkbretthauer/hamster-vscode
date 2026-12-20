/**
 * Headless end-to-end harness for the Hamster simulator.
 *
 * Runs a real `.ham` program on a real `.ter` terrain through the real parser,
 * runner, scheduler, simulator engine, runtime adapter and the webview's
 * `ProgramSession`, then reports what happened in the terrain. Everything
 * below `src/webview/simulator/` is DOM-free, so the whole stack runs under
 * plain Node.
 *
 * Used by `test/simulationIntegration.test.ts`; also importable from a script
 * to sweep a folder of programs (e.g. the reference corpus).
 *
 * Not covered here: canvas rendering, the DAP wire protocol, and anything
 * needing the `vscode` API — those still require the Extension Development Host.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectProgramType, ProgramType } from '../../lang/hamster-parser.ts';
import { formatUncaughtError, RunnerPause } from '../../lang/hamster-runner.ts';
import type { StepResult } from '../../lang/hamster-scheduler.ts';
import { serializeTerrainFile } from '../../lang/hamster-terrain.ts';
import { createSimulatorEngine } from '../../src/webview/simulator/engine.ts';
import { createHamsterRuntime } from '../../src/webview/simulator/runtime.ts';
import { createProgramSession } from '../../src/webview/simulator/session.ts';

/** Direction constants, matching `lang/hamster-terrain.ts`. */
export const DIR_NORTH = 0, DIR_EAST = 1, DIR_SOUTH = 2, DIR_WEST = 3;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** mulberry32 — deterministic selection so the suite is reliable under FR-010's varied scheduling. */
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

/**
 * Build a `.ter` file. `rows` are the terrain lines (`#` wall, `*` corn,
 * `^>v<` hamster), `corn` lists the pile sizes in row-major order of the
 * `*`/hamster cells, and `mouth` is the default hamster's starting grain.
 */
export function terrainFile(
    rows: string[], corn: number[] = [], mouth = 0, defaultAt: [number, number] | null = null,
) {
    const width = Math.max(...rows.map(row => row.length));
    const padded = rows.map(row => row.padEnd(width, ' '));
    const lines = [String(width), String(rows.length), ...padded, ...corn.map(String), String(mouth)];
    if (defaultAt) lines.push(`@default ${defaultAt[0]} ${defaultAt[1]}`);
    return lines.join('\n') + '\n';
}

/**
 * Find the `.ter` that belongs to a `.ham`, using the same policy as the
 * extension's own `src/terrainResolver.ts`: prefer the file with the matching
 * basename, otherwise the folder's single `.ter`, otherwise none.
 */
function resolveTerrainFor(programPath: string, encoding: BufferEncoding) {
    const dir = path.dirname(programPath);
    const exact = path.join(dir, path.basename(programPath, '.ham') + '.ter');
    if (fs.existsSync(exact)) return fs.readFileSync(exact, encoding);
    const candidates = fs.readdirSync(dir).filter(name => name.endsWith('.ter'));
    if (candidates.length === 1) return fs.readFileSync(path.join(dir, candidates[0]), encoding);
    return undefined;
}

/**
 * Collect the `/*class*\/` programs below the entry file's folder, matching
 * `src/hamsterClassResolver.ts`. Sorted by path so the result is deterministic.
 */
function discoverClassModules(programPath: string, encoding: BufferEncoding) {
    const root = path.dirname(programPath);
    const found: { full: string; source: string }[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            if (!entry.name.toLowerCase().endsWith('.ham')) continue;
            if (path.resolve(full) === path.resolve(programPath)) continue;
            const source = fs.readFileSync(full, encoding);
            if (detectProgramType(source) === ProgramType.Class) found.push({ full, source });
        }
    };
    walk(root);
    return found.sort((a, b) => a.full.localeCompare(b.full)).map(entry => entry.source);
}

export interface SimulationOptions {
    /** A `.ham` file to load. */
    programPath?: string;
    /** Inline `.ham` source; wins over `programPath`. */
    program?: string;
    /** A `.ter` file to load. */
    terrainPath?: string;
    /** Inline `.ter` text; wins over `terrainPath`. */
    terrain?: string;
    /** Inline class sources; suppresses auto-discovery. */
    classModules?: string[];
    /** Answers fed to `liesZahl`/`liesZeichenkette`. */
    inputs?: (string | number)[];
    /** Scheduling seed. */
    seed?: number;
    maxSteps?: number;
    /** `latin1` for the reference corpus. */
    encoding?: BufferEncoding;
    /** Wall-clock start of the simulation clock (epoch ms). */
    now?: () => number;
    /**
     * Stop like the Stop button after this many steps, for programs that never
     * end on their own (e.g. a repeating non-daemon `Timer`).
     */
    stopAfterSteps?: number;
}

/**
 * Run a program to completion against a real engine and report what happened.
 *
 * Source can come from disk or from inline strings:
 *
 *   runSimulation({ programPath: 'test/fixtures/simulation/collectRow.ham' })
 *   runSimulation({ program: 'void main() { vor(); }', terrain: terrainFile([...]) })
 *
 * With `programPath` and nothing else, the `.ter` is paired by basename and any
 * `/*class*\/` programs in the folder are loaded as class modules — exactly what
 * the extension does when you press Run on a `.ham` file.
 *
 * See `SimulationOptions` for the options.
 */
export async function runSimulation({
    programPath, program, terrainPath, terrain, classModules, inputs = [],
    seed = 1, maxSteps = 100000, encoding = 'utf8', now, stopAfterSteps,
}: SimulationOptions) {

    if (program === undefined) {
        if (!programPath) throw new Error('runSimulation needs either `program` or `programPath`');
        program = fs.readFileSync(path.resolve(root, programPath), encoding);
    }
    const resolvedProgramPath = programPath ? path.resolve(root, programPath) : null;

    if (terrain === undefined) {
        if (terrainPath) terrain = fs.readFileSync(path.resolve(root, terrainPath), encoding);
        else if (resolvedProgramPath) terrain = resolveTerrainFor(resolvedProgramPath, encoding);
    }

    if (classModules === undefined) {
        classModules = resolvedProgramPath
            ? discoverClassModules(resolvedProgramPath, encoding)
            : [];
    }

    const output: string[] = [];
    /** The instruction log lines the simulator shows, e.g. `vor();` and `vornFrei() : true`. */
    const log: string[] = [];
    // `output` keeps what the program writes (`schreib` text and `System.out`), in order.
    const { engine, initEngine, getEngineState } = createSimulatorEngine(undefined, entry => {
        log.push(entry.text);
        if (entry.written !== undefined) output.push(entry.written);
    });
    if (terrain) engine.loadTerrain(terrain); else initEngine(5, 5);

    const pending = [...inputs];

    // Mirrors the webview's own readTerminalValue (src/webview/simulator/index.ts),
    // including the RunnerPause it raises when no value is available yet.
    function readTerminalValue(kind: 'number' | 'string', hamsterId: number, prompt: unknown) {
        const engineState = getEngineState()!;
        const value = kind === 'number'
            ? engine.readInt(hamsterId, prompt)
            : engine.readString(hamsterId, prompt);
        if (engineState.terminal.needsInput) {
            throw new RunnerPause(engineState.terminal.prompt);
        }
        return value;
    }

    const hamsterRuntime = createHamsterRuntime({
        engine,
        getEngineState,
        appendLog: text => output.push(String(text)),
        readTerminalValue,
    });

    // The webview's own ProgramSession, with a seeded scheduler.
    const session = createProgramSession({
        runtime: hamsterRuntime,
        schedulerOptions: { random: seededRandom(seed), now },
    });
    session.load(program, classModules);
    session.start();
    // A started program always has a scheduler.
    const scheduler = session.scheduler()!;

    engine.start();

    const errors: string[] = [];
    let steps = 0;
    let status: StepResult['status'] | 'stopped';
    let report: string | undefined;
    let unansweredPrompt: string | null = null;
    while (true) {
        const result = session.step();
        status = result.status;
        for (const event of result.events) {
            // As the simulator log shows it: the exception text plus its `at` lines.
            if (event.kind === 'error') errors.push(formatUncaughtError(event.error));
        }
        if (result.status === 'needsInput') {
            if (pending.length === 0) { unansweredPrompt = result.message; break; }
            engine.provideInput(pending.shift()!);
            session.releaseInputThread();
        }
        if (result.status === 'deadlocked') report = result.report;
        if (result.status === 'finished' || result.status === 'deadlocked') break;
        ++steps;
        if (stopAfterSteps !== undefined && steps >= stopAfterSteps) {
            status = 'stopped';
            break;
        }
        if (steps >= maxSteps) {
            throw new Error(
                `simulation did not terminate within ${maxSteps} steps (status ${result.status})`);
        }
    }

    const engineState = getEngineState()!;
    return {
        status,
        report,
        errors,
        output,
        log,
        unansweredPrompt,
        scheduler,
        engine,
        terrainState: engineState.terrain,
        /** The default hamster, or one by id; throws when there is no such hamster. */
        hamster: (id = -1) => {
            const hamster = engineState.terrain.hamsters.find(h => h.id === id);
            if (!hamster) throw new Error(`no hamster with id ${id}`);
            return hamster;
        },
        hamsters: () => engineState.terrain.hamsters,
        cornAt: (row: number, col: number) => engineState.terrain.corn[row][col],
        totalCorn: () => engineState.terrain.corn
            .reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0),
        serialize: () => serializeTerrainFile({
            width: engineState.terrain.width,
            height: engineState.terrain.height,
            walls: engineState.terrain.walls,
            corn: engineState.terrain.corn,
            hamsters: engineState.terrain.hamsters,
        }),
    };
}
