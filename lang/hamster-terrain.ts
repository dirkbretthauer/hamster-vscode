/**
 * Parsing and serialization for the Hamster `.ter` terrain file format.
 *
 * Shared between the simulator webview (hamsterPanel.ts) and the terrain
 * editor webview (terrainEditor.ts) so both read/write terrain data the
 * same way. Pure, DOM-free logic so it can also be unit tested directly.
 *
 * File layout, as read and written by the reference simulator
 * (`de/hamster/simulation/model/Terrain.java`):
 *   line 1:        width
 *   line 2:        height
 *   next h lines:  one row per terrain line, at least `width` characters:
 *                  ` ` floor, `#` wall, `*` corn pile, `^>v<` hamster facing
 *                  north/east/south/west (its tile may hold corn too)
 *   next N lines:  corn amount for each `*`/hamster cell, in row-major order
 *   next line:     the default hamster's mouth (corn) count
 * Every line is terminated, with CRLF or LF; the reference writes the
 * platform's line ending and all its sample files use CRLF.
 *
 * Extension (not in the reference, which keeps only the last hamster cell):
 * every hamster cell is loaded as a hamster, and when there is more than one,
 * an extra `@default <x> <y>` line after the mouth count selects the default
 * hamster (otherwise the last hamster cell is the default, as in the reference).
 */

const DIR_NORTH = 0;
const DIR_EAST = 1;
const DIR_SOUTH = 2;
const DIR_WEST = 3;

const DIR_CHARS = ['^', '>', 'v', '<'];
const CHAR_TO_DIR: Record<string, number> = { '^': DIR_NORTH, '>': DIR_EAST, 'v': DIR_SOUTH, '<': DIR_WEST };
const FLOOR_CHAR = ' ';
const WALL_CHAR = '#';
const CORN_CHAR = '*';

/** A hamster as the file stores it; `dir` is 0 north, 1 east, 2 south, 3 west. */
export interface TerrainHamster {
    x: number;
    y: number;
    dir: number;
    mouth: number;
}

export interface ParsedTerrain {
    width: number;
    height: number;
    /** `height x width`, 1 for a wall. */
    walls: number[][];
    /** `height x width` grain counts. */
    corn: number[][];
    defaultHamster: TerrainHamster;
    additionalHamsters: (TerrainHamster & { color: number })[];
    lineEnding: '\r\n' | '\n';
}

/** What `serializeTerrainFile` writes; the default hamster has `id === -1`. */
export interface TerrainToSerialize {
    width: number;
    height: number;
    walls: ArrayLike<number | boolean>[];
    corn: ArrayLike<number>[];
    hamsters: (TerrainHamster & { id: number })[];
}

/** A malformed `.ter` file. `line` is the 1-based line the problem was found on. */
export class TerrainFormatError extends Error {
    override line: number;

    constructor(message: string, line: number) {
        super('Territory error: ' + message + ' (line ' + line + ')');
        this.name = 'TerrainFormatError';
        this.line = line;
    }
}

/** Reads the non-negative integer on 0-based line `index`, or throws naming `what`. */
function readCount(lines: string[], index: number, what: string, isPositive = false): number {
    const text = (lines[index] ?? '').trim();
    const value = /^\d+$/.test(text) ? Number(text) : NaN;
    if (Number.isNaN(value) || (isPositive && value < 1)) {
        const found = index < lines.length ? '"' + text + '"' : 'end of file';
        throw new TerrainFormatError('expected ' + what + ', found ' + found, index + 1);
    }
    return value;
}

function normalizeDir(dir: number): number {
    return ((dir % 4) + 4) % 4;
}

/**
 * Parses `.ter` source text into
 * `{ width, height, walls, corn, defaultHamster, additionalHamsters, lineEnding }`,
 * where `walls`/`corn` are `height x width` arrays, `defaultHamster` is
 * `{x, y, dir, mouth}`, `additionalHamsters` is an array of
 * `{x, y, dir, mouth, color}`, and `lineEnding` is `'\r\n'` or `'\n'`,
 * whichever the file uses.
 *
 * Throws `TerrainFormatError` for an invalid size, a short row, an unknown
 * tile character, or a missing or non-numeric count, where the reference
 * fails with "Territory error." too.
 */
export function parseTerrainFile(text: string): ParsedTerrain {
    const source = String(text);
    const lines = source.split(/\r?\n/);
    // The terminator after the last line does not start another line.
    if (lines[lines.length - 1] === '') lines.pop();
    const width = readCount(lines, 0, 'a positive width', true);
    const height = readCount(lines, 1, 'a positive height', true);

    const walls = Array.from({ length: height }, () => new Array<number>(width).fill(0));
    const corn = Array.from({ length: height }, () => new Array<number>(width).fill(0));
    const cornCells: [number, number][] = [];
    const hamsterCells: { x: number; y: number; dir: number }[] = [];

    for (let row = 0; row < height; row++) {
        const lineIndex = row + 2;
        const line = lines[lineIndex];
        if (line === undefined || line.length < width) {
            throw new TerrainFormatError('row ' + row + ' has fewer than ' + width + ' tiles', lineIndex + 1);
        }
        for (let col = 0; col < width; col++) {
            const c = line[col];
            if (c === WALL_CHAR) {
                walls[row][col] = 1;
            } else if (c === CORN_CHAR) {
                cornCells.push([row, col]);
            } else if (c in CHAR_TO_DIR) {
                cornCells.push([row, col]);
                hamsterCells.push({ x: col, y: row, dir: CHAR_TO_DIR[c] });
            } else if (c !== FLOOR_CHAR) {
                throw new TerrainFormatError(
                    'unknown tile character "' + c + '" in row ' + row + ', column ' + col, lineIndex + 1);
            }
        }
    }

    const base = 2 + height;
    for (let i = 0; i < cornCells.length; i++) {
        const [row, col] = cornCells[i];
        corn[row][col] = readCount(lines, base + i, 'the grain count of tile (' + row + ', ' + col + ')');
    }

    const mouthLine = base + cornCells.length;
    const mouth = readCount(lines, mouthLine, "the default hamster's grain count");
    const defaultMetadata = /^@default\s+(\d+)\s+(\d+)\s*$/.exec(lines[mouthLine + 1] || '');
    const metadataX = defaultMetadata ? parseInt(defaultMetadata[1], 10) : -1;
    const metadataY = defaultMetadata ? parseInt(defaultMetadata[2], 10) : -1;

    let defaultIndex = hamsterCells.findIndex(h => h.x === metadataX && h.y === metadataY);
    if (defaultIndex < 0) defaultIndex = hamsterCells.length - 1;

    let defaultHamster = { x: 0, y: 0, dir: DIR_EAST, mouth };
    const additionalHamsters: ParsedTerrain['additionalHamsters'] = [];
    if (defaultIndex >= 0) {
        const def = hamsterCells[defaultIndex];
        defaultHamster = { x: def.x, y: def.y, dir: def.dir, mouth };
        for (let i = 0; i < hamsterCells.length; i++) {
            if (i === defaultIndex) continue;
            const h = hamsterCells[i];
            additionalHamsters.push({ x: h.x, y: h.y, dir: h.dir, mouth: 0, color: 0 });
        }
    }

    const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
    return { width, height, walls, corn, defaultHamster, additionalHamsters, lineEnding };
}

/**
 * Serializes terrain state back to `.ter` text, terminating every line with
 * `lineEnding` (pass the loaded file's `lineEnding` to keep it).
 *
 * `hamsters` must include the default hamster (identified by `id === -1`)
 * and any additional hamsters, each `{x, y, dir, mouth, id}`. Like the
 * reference, a hamster standing on a wall is written as the hamster.
 */
export function serializeTerrainFile(
    { width, height, walls, corn, hamsters }: TerrainToSerialize,
    lineEnding = '\n',
): string {
    const defaultHamster = hamsters.find(h => h.id === -1) || { x: 0, y: 0, dir: DIR_EAST, mouth: 0 };
    const lines: string[] = [];
    const cornPositions: { x: number; y: number }[] = [];

    for (let row = 0; row < height; row++) {
        let line = '';
        for (let col = 0; col < width; col++) {
            const hamster = hamsters.find(h => h.x === col && h.y === row);
            const cornAmount = corn[row][col] || 0;
            if (hamster) {
                line += DIR_CHARS[normalizeDir(hamster.dir)] || '>';
                cornPositions.push({ x: col, y: row });
            } else if (walls[row][col]) {
                line += WALL_CHAR;
            } else if (cornAmount > 0) {
                line += CORN_CHAR;
                cornPositions.push({ x: col, y: row });
            } else {
                line += FLOOR_CHAR;
            }
        }
        lines.push(line);
    }

    const result = [
        String(width),
        String(height),
        ...lines,
        ...cornPositions.map(p => String(corn[p.y][p.x] || 0)),
        String(defaultHamster.mouth || 0),
    ];
    if (hamsters.length > 1) {
        result.push('@default ' + defaultHamster.x + ' ' + defaultHamster.y);
    }
    return result.map(line => line + lineEnding).join('');
}
