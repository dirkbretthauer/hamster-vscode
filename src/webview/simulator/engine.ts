/**
 * Simulator terrain + hamster state machine and built-in Hamster API
 * (`vor`, `nimm`, ...), moved out of `hamsterPanel.ts`'s inline script.
 * Mirrors the terrain editor's engine (`../terrainEditor/engine.ts`) but
 * additionally tracks run/debug `state`, the instruction log, and terminal
 * input needed to actually execute `.ham` programs.
 */
import { parseTerrainFile, serializeTerrainFile } from '../../../lang/hamster-terrain.ts';
import {
    DX, DY, makeTerrain, cloneState, insideTerrain, isWallAt, findHamster, type Terrain,
} from '../shared/terrainEngineState.ts';

export interface SimulatorState {
    /** 0 while editing, 1 once `start` began a run. */
    state: number;
    terrain: Terrain;
    terminal: { needsInput: boolean; prompt: string; output: string[] };
}

/** One instruction log line; see `createSimulatorEngine`. */
export interface LogEntry {
    hamsterId: number | null;
    text: string;
    written?: string;
}

/** What an instruction log line shows after ` : `. */
export type LoggedResult = string | number | boolean;

/** The built-in Hamster API the runtime adapter and debugger call. */
export type SimulatorEngine = ReturnType<typeof createSimulatorEngine>['engine'];

/** "Auto" colour: the simulator picks the default; out-of-range colours fall back to it. */
const AUTO_HAMSTER_COLOR = -1;
const MAX_HAMSTER_COLOR = 9;

/**
 * Tags an `Error` with the Hamster exception type name the runner/debugger expect.
 * `tile` is the `{ row, col }` the exception reports through `getReihe`/`getSpalte`.
 */
export function hamsterError(type: string, message: string, tile?: { row: number; col: number }) {
    const error = new Error(message);
    error.hamsterExceptionType = type;
    if (tile) error.hamsterTile = tile;
    return error;
}

/** The reference's English text, `WallInFrontException (3, 5)`, which is its toString and has no message. */
function tileError(type: string, row: number, col: number) {
    return hamsterError(type, type + ' (' + row + ', ' + col + ')', { row, col });
}

/**
 * `renderCallback` is invoked after terrain init/load/reset, mirroring the
 * inline render() calls the original webview script made at those same three
 * points (gameplay/editing ops render via the caller instead, exactly as before).
 *
 * `onLogEntry` receives every instruction log line as it happens, formatted like
 * the reference's log (`vor();`, `vornFrei() : true`, `vor() : WallInFrontException (1, 2)`).
 * `hamsterId` is null for lines the reference does not colour (`init`, territory
 * queries); `written` is the text of a `schreib` call.
 */
export function createSimulatorEngine(renderCallback?: () => void, onLogEntry?: (entry: LogEntry) => void) {
    const render = renderCallback || (() => {});
    const emitLogEntry = onLogEntry || (() => {});
    // Null until `initEngine`; every operation below runs after it.
    let engineState: SimulatorState | null = null;
    let snapshot: SimulatorState | null = null;
    /** The loaded file's line ending, so saving it back keeps it. */
    let lineEnding: '\r\n' | '\n' = '\n';
    let nextId = 0;
    /** Hamster id → value typed for it. Per hamster, so only the asking one blocks. */
    const pendingInput = new Map<number, string>();
    let askingHamsterId: number | null = null;

    function inside(x: number, y: number) {
        return insideTerrain(engineState!.terrain, x, y);
    }
    function isWall(x: number, y: number) {
        return isWallAt(engineState!.terrain, x, y);
    }
    function getHamster(id: number) {
        const h = findHamster(engineState!.terrain, id);
        if (!h) throw hamsterError('HamsterNotInitializedException', 'Hamster not initialised');
        return h;
    }
    /** Logs one instruction: `call;` when it returns nothing, else `call : result`. */
    function logInstruction(hamsterId: number | null, call: string, result?: LoggedResult, written?: string) {
        const text = result === undefined ? call + ';' : call + ' : ' + result;
        emitLogEntry(written === undefined ? { hamsterId, text } : { hamsterId, text, written });
    }

    /**
     * Runs a hamster command and logs it, with its result when `logsResult`,
     * or with the failure it throws. Look the hamster up before calling this:
     * like the reference, a call on an uninitialized hamster is not logged.
     */
    function logged<T extends LoggedResult | void>(
        hamsterId: number, call: string, action: () => T, logsResult = false,
    ): T {
        let result: T;
        try {
            result = action();
        } catch (error) {
            const failure = error as Error;
            if (failure.hamsterExceptionType) {
                logInstruction(hamsterId, call, failure.message);
                if (failure.hamsterId === undefined) failure.hamsterId = hamsterId;
            }
            throw error;
        }
        logInstruction(hamsterId, call, logsResult ? result as LoggedResult : undefined);
        return result;
    }

    function initEngine(w: number, h: number) {
        engineState = {
            state: 0,
            terrain: makeTerrain(Math.max(1, w | 0), Math.max(1, h | 0)),
            terminal: { needsInput: false, prompt: '', output: [] },
        };
        snapshot = null;
        lineEnding = '\n';
        nextId = 0;
        pendingInput.clear();
        askingHamsterId = null;
        render();
        return engineState;
    }

    function createValidatedHamster(row: number, col: number, dir: number, mouth: number, color: number) {
        if (!Number.isInteger(row) || !Number.isInteger(col) || !inside(col, row)) {
            throw hamsterError('HamsterInitializationException', 'Hamster position (' + row + '/' + col + ') is outside the territory');
        }
        if (isWall(col, row)) {
            throw hamsterError('HamsterInitializationException', 'Hamster position (' + row + '/' + col + ') is a wall');
        }
        if (!Number.isInteger(dir) || dir < 0 || dir > 3) {
            throw hamsterError('HamsterInitializationException', 'Invalid hamster direction ' + dir);
        }
        if (!Number.isInteger(mouth) || mouth < 0) {
            throw hamsterError('HamsterInitializationException', 'Invalid number of grains ' + mouth);
        }
        const id = nextId++;
        const isValidColor = Number.isInteger(color) && color >= AUTO_HAMSTER_COLOR && color <= MAX_HAMSTER_COLOR;
        engineState!.terrain.hamsters.push({
            id, x: col, y: row, dir, mouth, color: isValidColor ? color : AUTO_HAMSTER_COLOR,
        });
        return id;
    }

    const engine = {
        init: (w: number, h: number) => initEngine(w, h),
        loadTerrain(terString: string) {
            // Throws TerrainFormatError before touching the current terrain.
            const parsed = parseTerrainFile(terString);
            initEngine(parsed.width, parsed.height);
            lineEnding = parsed.lineEnding;
            for (let row = 0; row < parsed.height; row++) {
                for (let col = 0; col < parsed.width; col++) {
                    engineState!.terrain.walls[row][col] = parsed.walls[row][col];
                    engineState!.terrain.corn[row][col] = parsed.corn[row][col];
                }
            }
            const def = getHamster(-1);
            def.x = parsed.defaultHamster.x;
            def.y = parsed.defaultHamster.y;
            def.dir = parsed.defaultHamster.dir;
            def.mouth = parsed.defaultHamster.mouth;
            for (const hamster of parsed.additionalHamsters) {
                const id = nextId++;
                engineState!.terrain.hamsters.push({
                    id, x: hamster.x, y: hamster.y, dir: hamster.dir, mouth: hamster.mouth, color: hamster.color,
                });
            }
            render();
            return cloneState(engineState!);
        },
        start() { snapshot = cloneState(engineState!); engineState!.state = 1; return cloneState(engineState!); },
        /** Like the reference's `SimulationModel.reset`, restores the territory saved by `start` once. */
        reset() {
            if (snapshot) engineState = cloneState(snapshot);
            snapshot = null;
            engineState!.state = 0;
            render();
            return cloneState(engineState!);
        },
        hasRunSnapshot() { return snapshot !== null; },
        vor(id = -1) {
            const h = getHamster(id);
            logged(id, 'vor()', () => {
                const nx = h.x + DX[h.dir];
                const ny = h.y + DY[h.dir];
                if (isWall(nx, ny)) throw tileError('WallInFrontException', ny, nx);
                h.x = nx; h.y = ny;
            });
            return cloneState(engineState!);
        },
        linksUm(id = -1) {
            const h = getHamster(id);
            logged(id, 'linksUm()', () => { h.dir = (h.dir + 3) % 4; });
            return cloneState(engineState!);
        },
        nimm(id = -1) {
            const h = getHamster(id);
            logged(id, 'nimm()', () => {
                const c = engineState!.terrain.corn[h.y][h.x];
                if (c <= 0) throw tileError('TileEmptyException', h.y, h.x);
                engineState!.terrain.corn[h.y][h.x] = c - 1; h.mouth += 1;
            });
            return cloneState(engineState!);
        },
        gib(id = -1) {
            const h = getHamster(id);
            logged(id, 'gib()', () => {
                if (h.mouth <= 0) throw hamsterError('MouthEmptyException', 'MouthEmptyException');
                engineState!.terrain.corn[h.y][h.x] += 1; h.mouth -= 1;
            });
            return cloneState(engineState!);
        },
        vornFrei(id = -1) {
            const h = getHamster(id);
            return logged(id, 'vornFrei()', () => !isWall(h.x + DX[h.dir], h.y + DY[h.dir]), true);
        },
        kornDa(id = -1) {
            const h = getHamster(id);
            return logged(id, 'kornDa()', () => engineState!.terrain.corn[h.y][h.x] > 0, true);
        },
        maulLeer(id = -1) { const h = getHamster(id); return logged(id, 'maulLeer()', () => h.mouth === 0, true); },
        getReihe(id = -1) { const h = getHamster(id); return logged(id, 'getReihe()', () => h.y, true); },
        getSpalte(id = -1) { const h = getHamster(id); return logged(id, 'getSpalte()', () => h.x, true); },
        getBlickrichtung(id = -1) { const h = getHamster(id); return logged(id, 'getBlickrichtung()', () => h.dir, true); },
        getAnzahlKoerner(id = -1) { const h = getHamster(id); return logged(id, 'getAnzahlKoerner()', () => h.mouth, true); },
        getColor(id = -1) { return getHamster(id).color; },
        schreib(id: number, text: string) {
            getHamster(id);
            logInstruction(id, 'schreib("' + text + '")', undefined, text);
        },
        logInstruction,
        createHamster(row: number, col: number, dir: number, mouth: number, color = AUTO_HAMSTER_COLOR) {
            // The reference logs `init` uncoloured and names only the exception type on failure.
            const call = 'init(' + row + ', ' + col + ', ' + dir + ', ' + mouth + ')';
            try {
                const id = createValidatedHamster(row, col, dir, mouth, color);
                logInstruction(null, call);
                return id;
            } catch (error) {
                const failure = error as Error;
                if (failure.hamsterExceptionType) logInstruction(null, call, failure.hamsterExceptionType);
                throw error;
            }
        },
        getState() { return cloneState(engineState!); },
        provideInput(val: unknown) {
            // Hand the value to whichever hamster asked for it. `askingHamsterId`
            // is null only when nothing is waiting, in which case the value is
            // parked under the default hamster.
            pendingInput.set(askingHamsterId ?? -1, String(val));
            askingHamsterId = null;
            engineState!.terminal.needsInput = false;
            engineState!.terminal.prompt = '';
            engineState!.terminal.output.push(String(val));
        },
        readInt(hid = -1, prompt: unknown = '') {
            if (pendingInput.has(hid)) {
                const v = pendingInput.get(hid)!;
                pendingInput.delete(hid);
                const n = parseInt(v, 10);
                return Number.isNaN(n) ? 0 : n;
            }
            askingHamsterId = hid;
            engineState!.terminal.needsInput = true;
            engineState!.terminal.prompt = String(prompt || 'Enter number:');
            return 0;
        },
        readString(hid = -1, prompt: unknown = '') {
            if (pendingInput.has(hid)) {
                const v = pendingInput.get(hid)!;
                pendingInput.delete(hid);
                return v;
            }
            askingHamsterId = hid;
            engineState!.terminal.needsInput = true;
            engineState!.terminal.prompt = String(prompt || 'Enter text:');
            return '';
        },
        setWall(col: number, row: number, value: number) {
            if (!inside(col, row)) return cloneState(engineState!);
            if (value && engineState!.terrain.hamsters.some(h => h.x === col && h.y === row)) return cloneState(engineState!);
            engineState!.terrain.walls[row][col] = value ? 1 : 0;
            if (value) engineState!.terrain.corn[row][col] = 0;
            return cloneState(engineState!);
        },
        /** Walls keep no grain, so they are skipped, as in the reference's `SimulationController.setCorn`. */
        setCorn(col: number, row: number, count: number) {
            if (inside(col, row) && !isWall(col, row)) engineState!.terrain.corn[row][col] = Math.max(0, count | 0);
            return cloneState(engineState!);
        },
        setDefaultHamster(col: number, row: number, dir?: number | null) {
            if (!inside(col, row)) throw new Error('Position outside terrain');
            if (engineState!.terrain.walls[row][col]) throw new Error('Cannot place hamster on a wall');
            const h = getHamster(-1);
            h.x = col; h.y = row;
            if (dir != null && !Number.isNaN(dir)) h.dir = ((dir % 4) + 4) % 4;
            return cloneState(engineState!);
        },
        rotateDefaultHamster(turns: number) {
            const h = getHamster(-1);
            const d = (turns | 0);
            h.dir = ((h.dir + d) % 4 + 4) % 4;
            return cloneState(engineState!);
        },
        setDefaultHamsterMouth(count: string | number) {
            const numericCount = Number(count);
            getHamster(-1).mouth = Number.isFinite(numericCount) ? Math.max(0, Math.trunc(numericCount)) : 0;
            return cloneState(engineState!);
        },
    };

    return {
        engine,
        initEngine,
        inside,
        isWall,
        getHamster,
        /** Live (non-cloned) state reference, read directly by the renderer/runtime/debugger. */
        getEngineState: () => engineState,
        /** The territory as `.ter` text. */
        terrainToTer: () => (engineState ? serializeTerrainFile(engineState.terrain, lineEnding) : ''),
    };
}
