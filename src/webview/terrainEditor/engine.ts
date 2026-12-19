/**
 * Terrain + hamster state machine for the terrain editor webview. Mirrors
 * the simulator's engine (`../simulator/engine.ts`) but only exposes the
 * editing operations the `.ter` editor needs (no run/debug state, no
 * built-in Hamster API for program execution).
 */
import { parseTerrainFile, serializeTerrainFile } from '../../../lang/hamster-terrain.ts';
import { makeTerrain, insideTerrain, type Terrain } from '../shared/terrainEngineState.ts';

export interface TerrainEditorState {
    state: number;
    terrain: Terrain;
    log: string[];
    terminal: { needsInput: boolean; prompt: string; output: string[] };
}

export function createTerrainEditorEngine(renderCallback?: () => void) {
    const render = renderCallback || (() => {});
    // The editing operations run only after `initEngine` or `loadTerrain` created the state.
    let engineState: TerrainEditorState | null = null;
    let nextId = 0;
    /** Written back on every save, so editing keeps the file's CRLF or LF. */
    let lineEnding: '\r\n' | '\n' = '\n';

    function inside(x: number, y: number) {
        return insideTerrain(engineState!.terrain, x, y);
    }
    function getHamster(id: number) {
        const h = engineState!.terrain.hamsters.find(x => x.id === id);
        if (!h) throw new Error('Hamster not initialised');
        return h;
    }

    function initEngine(w: number, h: number) {
        engineState = {
            state: 0,
            terrain: makeTerrain(Math.max(1, w | 0), Math.max(1, h | 0)),
            log: [],
            terminal: { needsInput: false, prompt: '', output: [] },
        };
        nextId = 0;
        render();
    }

    const engine = {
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
        },
        setWall(col: number, row: number, value: number) {
            if (!inside(col, row)) return;
            if (value && engineState!.terrain.hamsters.some(h => h.x === col && h.y === row)) return;
            engineState!.terrain.walls[row][col] = value ? 1 : 0;
            if (value) engineState!.terrain.corn[row][col] = 0;
        },
        setCorn(col: number, row: number, count: number) {
            if (inside(col, row)) engineState!.terrain.corn[row][col] = Math.max(0, count | 0);
        },
        setDefaultHamster(col: number, row: number) {
            if (!inside(col, row)) throw new Error('Outside terrain');
            if (engineState!.terrain.walls[row][col]) throw new Error('Cannot place on wall');
            if (engineState!.terrain.hamsters.some(h => h.id !== -1 && h.x === col && h.y === row)) {
                throw new Error('Cannot place on another hamster');
            }
            const h = getHamster(-1);
            h.x = col; h.y = row;
        },
        rotateDefaultHamster(turns: number) {
            const h = getHamster(-1);
            h.dir = ((h.dir + (turns | 0)) % 4 + 4) % 4;
        },
        setDefaultHamsterMouth(count: string | number) {
            const numericCount = Number(count);
            getHamster(-1).mouth = Number.isFinite(numericCount) ? Math.max(0, Math.trunc(numericCount)) : 0;
        },
        removeAdditionalHamster(col: number, row: number) {
            engineState!.terrain.hamsters = engineState!.terrain.hamsters.filter(
                h => h.id === -1 || h.x !== col || h.y !== row
            );
        },
    };

    return {
        engine,
        initEngine,
        getEngineState: () => engineState,
        terrainToTer: () => (engineState ? serializeTerrainFile(engineState!.terrain, lineEnding) : ''),
    };
}
