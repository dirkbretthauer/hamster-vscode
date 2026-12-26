/**
 * The bundled example pack: its manifest, the order the examples are played in, and the
 * learner's local progress through them. Pure logic with no `vscode` import, so the commands in
 * `examples.ts`, the unit tests and a later sidebar view all use the same rules.
 */

export interface Example {
    id: string;
    /** The original example's name, as the learner sees it. */
    name: string;
    /** Folder under `examples/` that holds the files; may be a path such as `kapitel 7/beispielprogramm 1`. */
    folder: string;
    /** File names inside `folder`; the first one is the `.ham` program. */
    files: string[];
    description?: string;
}

export interface Level {
    id: string;
    title: string;
    examples: Example[];
}

export interface Catalog {
    levels: Level[];
}

/** An example together with where it sits in the pack. */
export interface PlacedExample {
    example: Example;
    level: Level;
    /** 1-based, as shown to the learner. */
    levelNumber: number;
}

const MANIFEST_VERSION = 1;
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PROGRAM_EXTENSION = '.ham';
const TERRAIN_EXTENSION = '.ter';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, field: string, where: string): string {
    const value = record[field];
    if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`Example manifest: ${where} needs a non-empty "${field}"`);
    }
    return value;
}

function requireId(record: Record<string, unknown>, where: string, seenIds: Set<string>): string {
    const id = requireString(record, 'id', where);
    if (!ID_PATTERN.test(id)) throw new Error(`Example manifest: "${id}" is not a valid id (use lower-case words joined by "-")`);
    if (seenIds.has(id)) throw new Error(`Example manifest: id "${id}" is used more than once`);
    seenIds.add(id);
    return id;
}

/** A name that stays inside its folder: no separators, no `.` or `..`. */
function requireFileName(value: unknown, where: string): string {
    if (typeof value !== 'string' || value === '' || value === '.' || value === '..' || /[\\/]/.test(value)) {
        throw new Error(`Example manifest: ${where} has an invalid file name ${JSON.stringify(value)}`);
    }
    return value;
}

/** A folder path below `examples/`: one or more names joined by "/", each staying inside its parent. */
function requireFolderPath(value: unknown, where: string): string {
    if (typeof value !== 'string') throw new Error(`Example manifest: ${where} has an invalid folder ${JSON.stringify(value)}`);
    value.split('/').forEach(segment => requireFileName(segment, where));
    return value;
}

function parseExample(raw: unknown, seenIds: Set<string>): Example {
    if (!isRecord(raw)) throw new Error('Example manifest: an example must be an object');
    const id = requireId(raw, 'an example', seenIds);
    const name = requireString(raw, 'name', `example "${id}"`);
    const folder = raw.folder === undefined ? id : requireFolderPath(raw.folder, `example "${id}" folder`);
    if (!Array.isArray(raw.files) || raw.files.length === 0) {
        throw new Error(`Example manifest: example "${id}" needs a non-empty "files" list`);
    }
    const files = raw.files.map(file => requireFileName(file, `example "${id}"`));
    if (!files[0].endsWith(PROGRAM_EXTENSION)) {
        throw new Error(`Example manifest: the first file of example "${id}" must be a ${PROGRAM_EXTENSION} program`);
    }
    if (files.filter(file => file.endsWith(TERRAIN_EXTENSION)).length > 1) {
        throw new Error(`Example manifest: example "${id}" lists more than one ${TERRAIN_EXTENSION} terrain`);
    }
    const description = typeof raw.description === 'string' ? raw.description : undefined;
    return { id, name, folder, files, description };
}

function parseLevel(raw: unknown, seenIds: Set<string>): Level {
    if (!isRecord(raw)) throw new Error('Example manifest: a level must be an object');
    const id = requireId(raw, 'a level', seenIds);
    const title = requireString(raw, 'title', `level "${id}"`);
    if (!Array.isArray(raw.examples) || raw.examples.length === 0) {
        throw new Error(`Example manifest: level "${id}" has no examples`);
    }
    return { id, title, examples: raw.examples.map(example => parseExample(example, seenIds)) };
}

/**
 * Validates the parsed `examples/manifest.json`. Level and example ids share one namespace so an
 * id never names two things.
 */
export function parseCatalog(json: unknown): Catalog {
    if (!isRecord(json) || json.version !== MANIFEST_VERSION || !Array.isArray(json.levels)) {
        throw new Error(`Example manifest: expected { "version": ${MANIFEST_VERSION}, "levels": [...] }`);
    }
    const seenIds = new Set<string>();
    return { levels: json.levels.map(level => parseLevel(level, seenIds)) };
}

/** Every example once, in the order the learner plays them. */
export function flattenCatalog(catalog: Catalog): PlacedExample[] {
    return catalog.levels.flatMap((level, index) =>
        level.examples.map(example => ({ example, level, levelNumber: index + 1 })));
}

export function findExample(catalog: Catalog, id: string): PlacedExample | undefined {
    return flattenCatalog(catalog).find(placed => placed.example.id === id);
}

/** The example after `id`, crossing level boundaries; `undefined` after the last one or for an unknown id. */
export function nextAfter(catalog: Catalog, id: string): PlacedExample | undefined {
    const all = flattenCatalog(catalog);
    const index = all.findIndex(placed => placed.example.id === id);
    return index < 0 ? undefined : all[index + 1];
}

/** The learner's local record, stored as one JSON value. */
interface ProgressState {
    version: number;
    done: string[];
    current?: string;
    /** Program URI string to the id of the example it was copied from. */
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

export const PROGRESS_KEY = 'hamster.examples.progress';
const PROGRESS_VERSION = 1;

function emptyState(): ProgressState {
    return { version: PROGRESS_VERSION, done: [], copies: {} };
}

/** Progress is keyed by example id, so reordering or renaming examples keeps it. */
export class ExampleProgress {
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

    /** Whether the learner has opened or finished an example since the last reset. */
    hasStarted(): boolean {
        const { current, done } = this.read();
        return current !== undefined || done.length > 0;
    }

    /** The id of the example a program file was copied from, if any. */
    exampleForUri(programUri: string): string | undefined {
        return this.read().copies[programUri];
    }

    /** Clears the done marks and the position; the recorded copies stay so open files still count as examples. */
    async reset(): Promise<void> {
        const state = this.read();
        state.done = [];
        delete state.current;
        await this.write(state);
    }

    /** The example last opened, or the first one before any was. */
    currentExample(catalog: Catalog): PlacedExample | undefined {
        const { current } = this.read();
        return (current && findExample(catalog, current)) || flattenCatalog(catalog)[0];
    }

    /** The example to open next: the one after the current, the first before any was opened, `undefined` at the end. */
    nextExample(catalog: Catalog): PlacedExample | undefined {
        const { current } = this.read();
        if (!current || !findExample(catalog, current)) return flattenCatalog(catalog)[0];
        return nextAfter(catalog, current);
    }

    /** How many examples of the current example's level are done; ids no longer in the catalog do not count. */
    levelProgress(catalog: Catalog): LevelProgress | undefined {
        const placed = this.currentExample(catalog);
        if (!placed) return undefined;
        const { done } = this.read();
        const { level, levelNumber } = placed;
        return {
            level,
            levelNumber,
            done: level.examples.filter(example => done.includes(example.id)).length,
            total: level.examples.length,
        };
    }
}
