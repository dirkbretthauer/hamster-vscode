/**
 * The bundled puzzle pack: its manifest, the order the puzzles are played in, and the
 * learner's local progress through them. Pure logic with no `vscode` import, so the commands in
 * `puzzles.ts`, the unit tests and a later sidebar view all use the same rules.
 */

export interface Puzzle {
    id: string;
    /** The original puzzle's name, as the learner sees it. */
    name: string;
    /** Folder under `puzzles/` that holds the files. */
    folder: string;
    /** The German task text in Markdown; shown in the simulator, never copied. */
    task: string;
    /** The empty starter program the learner edits. */
    start: string;
    /** The solution program; shown on request, never copied. */
    solution: string;
    /** The territory; shares its base name with `start` so the simulator pairs them. */
    terrain?: string;
    /** Further class programs the starter uses, copied beside it. */
    sources: string[];
    description?: string;
}

/** The files copied into the learner's workspace: the starter, its terrain and its class sources. */
export function filesToCopy(puzzle: Puzzle): string[] {
    return [puzzle.start, ...(puzzle.terrain ? [puzzle.terrain] : []), ...puzzle.sources];
}

export interface Level {
    id: string;
    title: string;
    puzzles: Puzzle[];
}

export interface Catalog {
    levels: Level[];
}

/** An puzzle together with where it sits in the pack. */
export interface PlacedPuzzle {
    puzzle: Puzzle;
    level: Level;
    /** 1-based, as shown to the learner. */
    levelNumber: number;
}

const MANIFEST_VERSION = 2;
const TASK_EXTENSION = '.md';
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PROGRAM_EXTENSION = '.ham';
const TERRAIN_EXTENSION = '.ter';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, field: string, where: string): string {
    const value = record[field];
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`Puzzle manifest: ${where} needs a non-empty "${field}"`);
    }
    return value;
}

function requireId(record: Record<string, unknown>, where: string, seenIds: Set<string>): string {
    const id = requireString(record, 'id', where);
    if (!ID_PATTERN.test(id)) throw new Error(`Puzzle manifest: "${id}" is not a valid id (use lower-case words joined by "-")`);
    if (seenIds.has(id)) throw new Error(`Puzzle manifest: id "${id}" is used more than once`);
    seenIds.add(id);
    return id;
}

/** A name that stays inside its folder: no separators, no `.` or `..`. */
function requireFileName(value: unknown, where: string): string {
    if (typeof value !== 'string' || value === '' || value === '.' || value === '..' || /[\\/]/.test(value)) {
        throw new Error(`Puzzle manifest: ${where} has an invalid file name ${JSON.stringify(value)}`);
    }
    return value;
}

/** A folder path below `puzzles/`: one or more names joined by "/", each staying inside its parent. */
function requireFolderPath(value: unknown, where: string): string {
    if (typeof value !== 'string') throw new Error(`Puzzle manifest: ${where} has an invalid folder ${JSON.stringify(value)}`);
    value.split('/').forEach(segment => requireFileName(segment, where));
    return value;
}

function baseName(file: string): string {
    return file.slice(0, file.lastIndexOf('.'));
}

function requireTypedFile(record: Record<string, unknown>, field: string, id: string, extension: string): string {
    const file = requireFileName(record[field], `puzzle "${id}" ${field}`);
    if (!file.endsWith(extension)) throw new Error(`Puzzle manifest: the ${field} of puzzle "${id}" must be a ${extension} file`);
    return file;
}

function parsePuzzle(raw: unknown, seenIds: Set<string>): Puzzle {
    if (!isRecord(raw)) throw new Error('Puzzle manifest: an puzzle must be an object');
    const id = requireId(raw, 'an puzzle', seenIds);
    const name = requireString(raw, 'name', `puzzle "${id}"`);
    const folder = raw.folder === undefined ? id : requireFolderPath(raw.folder, `puzzle "${id}" folder`);
    const task = requireTypedFile(raw, 'task', id, TASK_EXTENSION);
    const start = requireTypedFile(raw, 'start', id, PROGRAM_EXTENSION);
    const solution = requireTypedFile(raw, 'solution', id, PROGRAM_EXTENSION);
    const terrain = raw.terrain === undefined ? undefined : requireTypedFile(raw, 'terrain', id, TERRAIN_EXTENSION);
    if (terrain && baseName(terrain) !== baseName(start)) {
        throw new Error(`Puzzle manifest: the terrain of puzzle "${id}" must have the same base name as its start program`);
    }
    const rawSources = raw.sources === undefined ? [] : raw.sources;
    if (!Array.isArray(rawSources)) throw new Error(`Puzzle manifest: "sources" of puzzle "${id}" must be a list`);
    const sources = rawSources.map(file => requireFileName(file, `puzzle "${id}" sources`));
    if (sources.some(file => !file.endsWith(PROGRAM_EXTENSION))) {
        throw new Error(`Puzzle manifest: the sources of puzzle "${id}" must be ${PROGRAM_EXTENSION} programs`);
    }
    const description = typeof raw.description === 'string' ? raw.description : undefined;
    return { id, name, folder, task, start, solution, terrain, sources, description };
}

function parseLevel(raw: unknown, seenIds: Set<string>): Level {
    if (!isRecord(raw)) throw new Error('Puzzle manifest: a level must be an object');
    const id = requireId(raw, 'a level', seenIds);
    const title = requireString(raw, 'title', `level "${id}"`);
    if (!Array.isArray(raw.puzzles) || raw.puzzles.length === 0) {
        throw new Error(`Puzzle manifest: level "${id}" has no puzzles`);
    }
    return { id, title, puzzles: raw.puzzles.map(puzzle => parsePuzzle(puzzle, seenIds)) };
}

/**
 * Validates the parsed `puzzles/manifest.json`. Level and puzzle ids share one namespace so an
 * id never names two things.
 */
export function parseCatalog(json: unknown): Catalog {
    if (!isRecord(json) || json.version !== MANIFEST_VERSION || !Array.isArray(json.levels)) {
        throw new Error(`Puzzle manifest: expected { "version": ${MANIFEST_VERSION}, "levels": [...] }`);
    }
    const seenIds = new Set<string>();
    return { levels: json.levels.map(level => parseLevel(level, seenIds)) };
}

/** Every puzzle once, in the order the learner plays them. */
export function flattenCatalog(catalog: Catalog): PlacedPuzzle[] {
    return catalog.levels.flatMap((level, index) =>
        level.puzzles.map(puzzle => ({ puzzle, level, levelNumber: index + 1 })));
}

export function findPuzzle(catalog: Catalog, id: string): PlacedPuzzle | undefined {
    return flattenCatalog(catalog).find(placed => placed.puzzle.id === id);
}

/** The puzzle after `id`, crossing level boundaries; `undefined` after the last one or for an unknown id. */
export function nextAfter(catalog: Catalog, id: string): PlacedPuzzle | undefined {
    const all = flattenCatalog(catalog);
    const index = all.findIndex(placed => placed.puzzle.id === id);
    return index < 0 ? undefined : all[index + 1];
}

/** The learner's local record, stored as one JSON value. */
interface ProgressState {
    version: number;
    done: string[];
    current?: string;
    /** Program URI string to the id of the puzzle it was copied from. */
    copies: Record<string, string>;
}

/** The part of `vscode.Memento` the progress needs. */
export interface ProgressStore {
    get<T>(key: string): T | undefined;
    update(key: string, value: unknown): PromiseLike<void>;
}

export interface LevelProgress {
    level: Level;
    levelNumber: number;
    done: number;
    total: number;
}

export const PROGRESS_KEY = 'hamster.puzzles.progress';
const PROGRESS_VERSION = 1;

function emptyState(): ProgressState {
    return { version: PROGRESS_VERSION, done: [], copies: {} };
}

/** Progress is keyed by puzzle id, so reordering or renaming puzzles keeps it. */
export class PuzzleProgress {
    private readonly store: ProgressStore;

    constructor(store: ProgressStore) {
        this.store = store;
    }

    private read(): ProgressState {
        const stored = this.store.get<ProgressState>(PROGRESS_KEY);
        // A newer extension may have written a shape this one cannot read; treat it as empty
        // without touching it, so downgrading and upgrading again loses nothing.
        if (!stored || stored.version !== PROGRESS_VERSION) return emptyState();
        return { ...stored, done: [...stored.done], copies: { ...stored.copies } };
    }

    private async write(state: ProgressState): Promise<void> {
        await this.store.update(PROGRESS_KEY, state);
    }

    isDone(id: string): boolean {
        return this.read().done.includes(id);
    }

    async markDone(id: string): Promise<void> {
        const state = this.read();
        if (!state.done.includes(id)) state.done.push(id);
        await this.write(state);
    }

    async markNotDone(id: string): Promise<void> {
        const state = this.read();
        state.done = state.done.filter(doneId => doneId !== id);
        await this.write(state);
    }

    async setCurrent(id: string): Promise<void> {
        const state = this.read();
        state.current = id;
        await this.write(state);
    }

    async recordCopy(programUri: string, id: string): Promise<void> {
        const state = this.read();
        state.copies[programUri] = id;
        await this.write(state);
    }

    /** Whether the learner has opened or finished an puzzle since the last reset. */
    hasStarted(): boolean {
        const { current, done } = this.read();
        return current !== undefined || done.length > 0;
    }

    /** The id of the puzzle a program file was copied from, if any. */
    puzzleForUri(programUri: string): string | undefined {
        return this.read().copies[programUri];
    }

    /** Clears the done marks and the position; the recorded copies stay so open files still count as puzzles. */
    async reset(): Promise<void> {
        const state = this.read();
        state.done = [];
        delete state.current;
        await this.write(state);
    }

    /** The puzzle last opened, or the first one before any was. */
    currentPuzzle(catalog: Catalog): PlacedPuzzle | undefined {
        const { current } = this.read();
        return (current && findPuzzle(catalog, current)) || flattenCatalog(catalog)[0];
    }

    /** The puzzle to open next: the one after the current, the first before any was opened, `undefined` at the end. */
    nextPuzzle(catalog: Catalog): PlacedPuzzle | undefined {
        const { current } = this.read();
        if (!current || !findPuzzle(catalog, current)) return flattenCatalog(catalog)[0];
        return nextAfter(catalog, current);
    }

    /** How many puzzles of the current puzzle's level are done; ids no longer in the catalog do not count. */
    levelProgress(catalog: Catalog): LevelProgress | undefined {
        const placed = this.currentPuzzle(catalog);
        if (!placed) return undefined;
        const { done } = this.read();
        const { level, levelNumber } = placed;
        return {
            level,
            levelNumber,
            done: level.puzzles.filter(puzzle => done.includes(puzzle.id)).length,
            total: level.puzzles.length,
        };
    }
}
