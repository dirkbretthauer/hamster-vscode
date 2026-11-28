/**
 * Simulator terrain + hamster state machine and built-in Hamster API
 * (`vor`, `nimm`, ...), moved out of `hamsterPanel.ts`'s inline script.
 * Mirrors the terrain editor's engine (`../terrainEditor/engine.js`) but
 * additionally tracks run/debug `state`, the instruction log, and terminal
 * input needed to actually execute `.ham` programs.
 */
import {
    DX, DY, makeTerrain, cloneState, insideTerrain, isWallAt, findHamster,
} from '../shared/terrainEngineState.js';

/** "Auto" colour: the simulator picks the default; out-of-range colours fall back to it. */
const AUTO_HAMSTER_COLOR = -1;
const MAX_HAMSTER_COLOR = 9;

/**
 * Tags an `Error` with the Hamster exception type name the runner/debugger expect.
 * `tile` is the `{ row, col }` the exception reports through `getReihe`/`getSpalte`.
 */
export function hamsterError(type, message, tile) {
    const error = new Error(message);
    error.hamsterExceptionType = type;
    if (tile) error.hamsterTile = tile;
    return error;
}

/** The reference's English text, `WallInFrontException (3, 5)`, which is its toString and has no message. */
function tileError(type, row, col) {
    return hamsterError(type, type + ' (' + row + ', ' + col + ')', { row, col });
}

/**
 * @param {() => void} renderCallback invoked after terrain init/load/reset,
 *   mirroring the inline render() calls the original webview script made at
 *   those same three points (gameplay/editing ops render via the caller
 *   instead, exactly as before).
 */
export function createSimulatorEngine(renderCallback) {
    const render = renderCallback || (() => {});
    let engineState = null;
    let snapshot = null;
    let nextId = 0;
    /** Hamster id → value typed for it. Per hamster, so only the asking one blocks. */
    const pendingInput = new Map();
    let askingHamsterId = null;

    function inside(x, y) {
        return insideTerrain(engineState.terrain, x, y);
    }
    function isWall(x, y) {
        return isWallAt(engineState.terrain, x, y);
    }
    function getHamster(id) {
        const h = findHamster(engineState.terrain, id);
        if (!h) throw hamsterError('HamsterNotInitializedException', 'Hamster not initialised');
        return h;
    }
    function engineLog(msg) {
        engineState.log.push(msg);
        if (engineState.log.length > 200) engineState.log = engineState.log.slice(-200);
    }

    function initEngine(w, h) {
        engineState = {
            state: 0,
            terrain: makeTerrain(Math.max(1, w | 0), Math.max(1, h | 0)),
            log: [],
            terminal: { needsInput: false, prompt: '', output: [] },
        };
        snapshot = null;
        nextId = 0;
        pendingInput.clear();
        askingHamsterId = null;
        render();
        return engineState;
    }

    const engine = {
        init: (w, h) => initEngine(w, h),
        loadTerrain(terString) {
            const parsed = parseTerrainFile(terString);
            if (!parsed) { initEngine(1, 1); return cloneState(engineState); }
            initEngine(parsed.width, parsed.height);
            for (let row = 0; row < parsed.height; row++) {
                for (let col = 0; col < parsed.width; col++) {
                    engineState.terrain.walls[row][col] = parsed.walls[row][col];
                    engineState.terrain.corn[row][col] = parsed.corn[row][col];
                }
            }
            const def = getHamster(-1);
            def.x = parsed.defaultHamster.x;
            def.y = parsed.defaultHamster.y;
            def.dir = parsed.defaultHamster.dir;
            def.mouth = parsed.defaultHamster.mouth;
            for (const hamster of parsed.additionalHamsters) {
                const id = nextId++;
                engineState.terrain.hamsters.push({
                    id, x: hamster.x, y: hamster.y, dir: hamster.dir, mouth: hamster.mouth, color: hamster.color,
                });
            }
            render();
            return cloneState(engineState);
        },
        start() { snapshot = cloneState(engineState); engineState.state = 1; return cloneState(engineState); },
        reset() { if (snapshot) engineState = cloneState(snapshot); engineState.state = 0; render(); return cloneState(engineState); },
        vor(id = -1) {
            const h = getHamster(id);
            const nx = h.x + DX[h.dir];
            const ny = h.y + DY[h.dir];
            if (isWall(nx, ny)) throw tileError('WallInFrontException', ny, nx);
            h.x = nx; h.y = ny; engineLog('[H' + id + '] vor()'); return cloneState(engineState);
        },
        linksUm(id = -1) { const h = getHamster(id); h.dir = (h.dir + 3) % 4; engineLog('[H' + id + '] linksUm()'); return cloneState(engineState); },
        nimm(id = -1) {
            const h = getHamster(id);
            const c = engineState.terrain.corn[h.y][h.x];
            if (c <= 0) throw tileError('TileEmptyException', h.y, h.x);
            engineState.terrain.corn[h.y][h.x] = c - 1; h.mouth += 1; engineLog('[H' + id + '] nimm()'); return cloneState(engineState);
        },
        gib(id = -1) {
            const h = getHamster(id);
            if (h.mouth <= 0) throw hamsterError('MouthEmptyException', 'MouthEmptyException');
            engineState.terrain.corn[h.y][h.x] += 1; h.mouth -= 1; engineLog('[H' + id + '] gib()'); return cloneState(engineState);
        },
        vornFrei(id = -1) { const h = getHamster(id); return !isWall(h.x + DX[h.dir], h.y + DY[h.dir]); },
        kornDa(id = -1) { return engineState.terrain.corn[getHamster(id).y][getHamster(id).x] > 0; },
        maulLeer(id = -1) { return getHamster(id).mouth === 0; },
        getReihe(id = -1) { return getHamster(id).y; },
        getSpalte(id = -1) { return getHamster(id).x; },
        getBlickrichtung(id = -1) { return getHamster(id).dir; },
        getAnzahlKoerner(id = -1) { return getHamster(id).mouth; },
        getColor(id = -1) { return getHamster(id).color; },
        createHamster(row, col, dir, mouth, color = AUTO_HAMSTER_COLOR) {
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
            engineState.terrain.hamsters.push({
                id, x: col, y: row, dir, mouth, color: isValidColor ? color : AUTO_HAMSTER_COLOR,
            });
            return id;
        },
        getState() { return cloneState(engineState); },
        provideInput(val) {
            // Hand the value to whichever hamster asked for it. `askingHamsterId`
            // is null only when nothing is waiting, in which case the value is
            // parked under the default hamster.
            pendingInput.set(askingHamsterId ?? -1, String(val));
            askingHamsterId = null;
            engineState.terminal.needsInput = false;
            engineState.terminal.prompt = '';
            engineState.terminal.output.push(String(val));
        },
        readInt(hid = -1, prompt = '') {
            if (pendingInput.has(hid)) {
                const v = pendingInput.get(hid);
                pendingInput.delete(hid);
                const n = parseInt(v, 10);
                return Number.isNaN(n) ? 0 : n;
            }
            askingHamsterId = hid;
            engineState.terminal.needsInput = true;
            engineState.terminal.prompt = String(prompt || 'Enter number:');
            return 0;
        },
        readString(hid = -1, prompt = '') {
            if (pendingInput.has(hid)) {
                const v = pendingInput.get(hid);
                pendingInput.delete(hid);
                return v;
            }
            askingHamsterId = hid;
            engineState.terminal.needsInput = true;
            engineState.terminal.prompt = String(prompt || 'Enter text:');
            return '';
        },
        setWall(col, row, value) {
            if (!inside(col, row)) return cloneState(engineState);
            if (value && engineState.terrain.hamsters.some(h => h.x === col && h.y === row)) return cloneState(engineState);
            engineState.terrain.walls[row][col] = value ? 1 : 0;
            if (value) engineState.terrain.corn[row][col] = 0;
            return cloneState(engineState);
        },
        setCorn(col, row, count) {
            if (inside(col, row)) engineState.terrain.corn[row][col] = Math.max(0, count | 0);
            return cloneState(engineState);
        },
        setDefaultHamster(col, row, dir) {
            if (!inside(col, row)) throw new Error('Position outside terrain');
            if (engineState.terrain.walls[row][col]) throw new Error('Cannot place hamster on a wall');
            const h = getHamster(-1);
            h.x = col; h.y = row;
            if (dir != null && !Number.isNaN(dir)) h.dir = ((dir % 4) + 4) % 4;
            return cloneState(engineState);
        },
        rotateDefaultHamster(turns) {
            const h = getHamster(-1);
            const d = (turns | 0);
            h.dir = ((h.dir + d) % 4 + 4) % 4;
            return cloneState(engineState);
        },
    };

    return {
        engine,
        initEngine,
        engineLog,
        inside,
        isWall,
        getHamster,
        /** Live (non-cloned) state reference, read directly by the renderer/runtime/debugger. */
        getEngineState: () => engineState,
    };
}
