import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTerrainFile, serializeTerrainFile, TerrainFormatError } from '../lang/hamster-terrain.ts';

type ParsedTerrain = ReturnType<typeof parseTerrainFile>;

/** Builds the `hamsters` array shape `serializeTerrainFile` expects from a parsed terrain. */
function hamstersFromParsed(parsed: ParsedTerrain) {
    return [
        { id: -1, ...parsed.defaultHamster },
        ...parsed.additionalHamsters.map((h, i) => ({ id: i, ...h })),
    ];
}

/** Asserts that `text` is rejected with a TerrainFormatError on 1-based `line`. */
function assertTerrainError(text: string, line: number, pattern: RegExp) {
    assert.throws(() => parseTerrainFile(text), error =>
        error instanceof TerrainFormatError && error.line === line && pattern.test(error.message));
}

test('parseTerrainFile rejects a missing or invalid width or height', () => {
    assertTerrainError('', 1, /width/);
    assertTerrainError('not-a-number\n8\n', 1, /width.*"not-a-number"/);
    assertTerrainError('0\n8\n', 1, /width/);
    assertTerrainError('3\n-1\n', 2, /height/);
});

test('parseTerrainFile rejects unknown tiles, short rows and missing counts with their line', () => {
    // Like the reference's "Territory error.", instead of loading a default terrain.
    assertTerrainError('3\n2\n# x\n   \n0\n', 3, /unknown tile character "x" in row 0, column 2/);
    assertTerrainError('3\n2\n#  \n \n0\n', 4, /row 1 has fewer than 3 tiles/);
    assertTerrainError('3\n1\n*> \n4\n', 5, /grain count of tile \(0, 1\), found end of file/);
    assertTerrainError('3\n1\n>  \n0\nzwei\n', 5, /default hamster's grain count, found "zwei"/);
});

test('parseTerrainFile reads walls, corn piles and the default hamster', () => {
    // Every '*' or hamster cell consumes one corn-amount line, in row-major order.
    const ter = [
        '3', '2',
        '#* ',
        ' >#',
        '1', // corn amount for the '*' cell at (row0, col1)
        '0', // corn amount for the hamster cell at (row1, col1)
        '2', // default hamster mouth count
    ].join('\n');

    const parsed = parseTerrainFile(ter);
    assert.equal(parsed.width, 3);
    assert.equal(parsed.height, 2);
    assert.deepEqual(parsed.walls, [[1, 0, 0], [0, 0, 1]]);
    assert.deepEqual(parsed.corn, [[0, 1, 0], [0, 0, 0]]);
    assert.deepEqual(parsed.defaultHamster, { x: 1, y: 1, dir: 1, mouth: 2 });
    assert.deepEqual(parsed.additionalHamsters, []);
});

test('parseTerrainFile selects the @default-marked hamster among several and preserves the rest', () => {
    const ter = [
        '4', '1',
        '^ v<',
        '0', // corn amount for the '^' cell
        '0', // corn amount for the 'v' cell
        '0', // corn amount for the '<' cell
        '5', // default hamster mouth
        '@default 3 0', // the '<' hamster (col 3, row 0) is the default
    ].join('\n');

    const parsed = parseTerrainFile(ter);
    assert.deepEqual(parsed.defaultHamster, { x: 3, y: 0, dir: 3, mouth: 5 });
    assert.equal(parsed.additionalHamsters.length, 2);
    assert.deepEqual(
        parsed.additionalHamsters.map(h => ({ x: h.x, y: h.y, dir: h.dir })),
        [{ x: 0, y: 0, dir: 0 }, { x: 2, y: 0, dir: 2 }],
    );
});

test('serializeTerrainFile(parseTerrainFile(x)) round-trips walls, corn, direction and mouth count', () => {
    const original = ['2', '2', '#*', ' >', '3', '0', '4'].join('\n') + '\n';
    const parsed = parseTerrainFile(original);
    const serialized = serializeTerrainFile({
        width: parsed.width,
        height: parsed.height,
        walls: parsed.walls,
        corn: parsed.corn,
        hamsters: hamstersFromParsed(parsed),
    });
    assert.equal(serialized, original);
});

test('round-trip preserves multiple hamsters and emits an @default line', () => {
    const original = ['3', '1', '^ <', '0', '7', '5', '@default 2 0'].join('\n') + '\n';
    const parsed = parseTerrainFile(original);
    const serialized = serializeTerrainFile({
        width: parsed.width,
        height: parsed.height,
        walls: parsed.walls,
        corn: parsed.corn,
        hamsters: hamstersFromParsed(parsed),
    });
    assert.equal(serialized, original);
});

test('serializeTerrainFile omits the @default line when there is only one hamster', () => {
    const serialized = serializeTerrainFile({
        width: 2, height: 1,
        walls: [[0, 0]], corn: [[0, 0]],
        hamsters: [{ id: -1, x: 0, y: 0, dir: 1, mouth: 0 }],
    });
    assert.equal(serialized, '2\n1\n> \n0\n0\n');
});

// `feld1.ter` from the reference sample programs (band 1, chapter 11), which ships with CRLF.
const FELD1_LINES = [
    '13', '6',
    '#############',
    '#    *** * *#',
    '#* * * * *  #',
    '#           #',
    '#>  *   *   #',
    '#############',
    '3', '3', '3', '6', '2', '1', '1', '1', '5', '3', '3', '4', '1',
    '0',
];

for (const [name, lineEnding] of [['CRLF', '\r\n'], ['LF', '\n']]) {
    test(`feld1.ter with ${name} line endings parses and serializes back byte for byte`, () => {
        const original = FELD1_LINES.map(line => line + lineEnding).join('');
        const parsed = parseTerrainFile(original);
        assert.equal(parsed.lineEnding, lineEnding);
        assert.deepEqual(parsed.defaultHamster, { x: 1, y: 4, dir: 1, mouth: 0 });
        // Row-major order: the hamster tile (row 4, column 1) takes the 14th count.
        assert.equal(parsed.corn[4][1], 3);
        assert.equal(parsed.corn[4][8], 1);
        assert.equal(parsed.corn[1][5], 3);
        const serialized = serializeTerrainFile({ ...parsed, hamsters: hamstersFromParsed(parsed) }, parsed.lineEnding);
        assert.equal(serialized, original);
    });
}

test('serializeTerrainFile writes a hamster standing on a wall as the hamster, like the reference', () => {
    const serialized = serializeTerrainFile({
        width: 2, height: 1,
        walls: [[1, 1]], corn: [[0, 0]],
        hamsters: [{ id: -1, x: 1, y: 0, dir: 3, mouth: 2 }],
    });
    assert.equal(serialized, '2\n1\n#<\n0\n2\n');
});
