import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collectDiagnostics } from '../lang/hamster-semantics.ts';
import {
    type Catalog,
    PuzzleProgress,
    flattenCatalog,
    nextAfter,
    parseCatalog,
    PROGRESS_KEY,
} from '../src/puzzleCatalog.ts';

function manifest(levels: unknown[]) {
    return { version: 1, levels };
}

function puzzle(id: string, files: string[] = [`${id}.ham`]) {
    return { id, name: `Name of ${id}`, files };
}

const catalog: Catalog = parseCatalog(manifest([
    { id: 'basics', title: 'Level 1', puzzles: [puzzle('a'), puzzle('b')] },
    { id: 'loops', title: 'Level 2', puzzles: [puzzle('c')] },
]));

function makeStore(initial?: unknown) {
    const values = new Map<string, unknown>();
    if (initial !== undefined) values.set(PROGRESS_KEY, initial);
    return {
        values,
        get: <T>(key: string) => values.get(key) as T | undefined,
        update: async (key: string, value: unknown) => { values.set(key, value); },
    };
}

test('parseCatalog defaults the folder to the id and accepts an empty pack', () => {
    assert.equal(catalog.levels[0].puzzles[0].folder, 'a');
    assert.deepEqual(parseCatalog(manifest([])).levels, []);
});

test('parseCatalog accepts a folder path with spaces and rejects one that leaves puzzles/', () => {
    const withFolder = (folder: string) => manifest([{ id: 'lvl', title: 'T', puzzles: [{ ...puzzle('a'), folder }] }]);
    assert.equal(parseCatalog(withFolder('kapitel 7/beispielprogramm 1')).levels[0].puzzles[0].folder, 'kapitel 7/beispielprogramm 1');
    for (const bad of ['../x', 'a/../b', '/abs', 'a//b', 'a\\\\b', '']) {
        assert.throws(() => parseCatalog(withFolder(bad)), /Puzzle manifest/, bad);
    }
});

test('parseCatalog rejects each invalid manifest', () => {
    const level = (puzzles: unknown[], id = 'lvl') => ({ id, title: 'T', puzzles });
    const invalid: [string, unknown][] = [
        ['wrong version', { version: 2, levels: [] }],
        ['duplicate puzzle id', manifest([level([puzzle('a'), puzzle('a')])])],
        ['puzzle id equal to a level id', manifest([level([puzzle('lvl')])])],
        ['empty level', manifest([level([])])],
        ['id with capitals', manifest([level([puzzle('Bad_Id')])])],
        ['first file is not a program', manifest([level([puzzle('a', ['a.ter', 'a.ham'])])])],
        ['path separator in a file name', manifest([level([puzzle('a', ['a.ham', 'sub/b.ham'])])])],
        ['backslash in a file name', manifest([level([puzzle('a', ['a.ham', 'sub\\b.ham'])])])],
        ['parent folder as a file name', manifest([level([puzzle('a', ['a.ham', '..'])])])],
        ['two terrains', manifest([level([puzzle('a', ['a.ham', 'a.ter', 'b.ter'])])])],
        ['empty file list', manifest([level([puzzle('a', [])])])],
    ];
    for (const [name, json] of invalid) {
        assert.throws(() => parseCatalog(json), /Puzzle manifest/, name);
    }
});

test('nextAfter crosses a level boundary and ends after the last puzzle', () => {
    assert.equal(nextAfter(catalog, 'a')?.puzzle.id, 'b');
    const crossing = nextAfter(catalog, 'b');
    assert.equal(crossing?.puzzle.id, 'c');
    assert.equal(crossing?.levelNumber, 2);
    assert.equal(nextAfter(catalog, 'c'), undefined);
    assert.equal(nextAfter(catalog, 'unknown'), undefined);
    assert.deepEqual(flattenCatalog(catalog).map(placed => placed.puzzle.id), ['a', 'b', 'c']);
});

test('progress survives a new PuzzleProgress over the same store and marking twice keeps one entry', async () => {
    const store = makeStore();
    const first = new PuzzleProgress(store);
    await first.markDone('a');
    await first.markDone('a');
    await first.setCurrent('b');

    const second = new PuzzleProgress(store);
    assert.equal(second.isDone('a'), true);
    assert.equal(second.isDone('b'), false);
    assert.deepEqual((store.values.get(PROGRESS_KEY) as { done: string[] }).done, ['a']);
    assert.equal(second.currentPuzzle(catalog)?.puzzle.id, 'b');
});

test('nextPuzzle starts at the first puzzle and then follows the current one', async () => {
    const progress = new PuzzleProgress(makeStore());
    assert.equal(progress.nextPuzzle(catalog)?.puzzle.id, 'a');
    await progress.setCurrent('b');
    assert.equal(progress.nextPuzzle(catalog)?.puzzle.id, 'c');
    await progress.setCurrent('c');
    assert.equal(progress.nextPuzzle(catalog), undefined);
});

test('markNotDone removes the mark and reset keeps the recorded copies', async () => {
    const progress = new PuzzleProgress(makeStore());
    await progress.markDone('a');
    await progress.markDone('b');
    await progress.markNotDone('a');
    await progress.recordCopy('file:///ws/b.ham', 'b');
    await progress.setCurrent('b');
    assert.equal(progress.isDone('a'), false);
    assert.equal(progress.isDone('b'), true);

    await progress.reset();
    assert.equal(progress.isDone('b'), false);
    assert.equal(progress.nextPuzzle(catalog)?.puzzle.id, 'a');
    assert.equal(progress.puzzleForUri('file:///ws/b.ham'), 'b');
});

test('a progress record of an unknown version reads as empty and is not overwritten by reading', () => {
    const future = { version: 2, done: ['a'], copies: {} };
    const store = makeStore(future);
    const progress = new PuzzleProgress(store);
    assert.equal(progress.isDone('a'), false);
    assert.equal(progress.currentPuzzle(catalog)?.puzzle.id, 'a');
    assert.equal(store.values.get(PROGRESS_KEY), future);
});

test('level progress counts only the current level and ignores ids no longer in the catalog', async () => {
    const progress = new PuzzleProgress(makeStore());
    await progress.markDone('a');
    await progress.markDone('removed-later');
    await progress.markDone('c');
    assert.deepEqual(
        { done: progress.levelProgress(catalog)?.done, total: progress.levelProgress(catalog)?.total },
        { done: 1, total: 2 },
    );
    await progress.setCurrent('c');
    const level2 = progress.levelProgress(catalog);
    assert.deepEqual([level2?.levelNumber, level2?.done, level2?.total], [2, 1, 1]);
});

test('done marks stay when the catalog is reordered, because they are keyed by id', async () => {
    const progress = new PuzzleProgress(makeStore());
    await progress.markDone('c');
    const reordered = parseCatalog(manifest([
        { id: 'loops', title: 'Level 1', puzzles: [puzzle('c')] },
        { id: 'basics', title: 'Level 2', puzzles: [puzzle('b'), puzzle('a')] },
    ]));
    assert.equal(progress.isDone('c'), true);
    assert.equal(progress.levelProgress(reordered)?.done, 1);
});

test('hasStarted is true after opening or finishing an puzzle and false again after a reset', async () => {
    const progress = new PuzzleProgress(makeStore());
    assert.equal(progress.hasStarted(), false);
    await progress.setCurrent('a');
    assert.equal(progress.hasStarted(), true);
    await progress.reset();
    assert.equal(progress.hasStarted(), false);
    await progress.markDone('b');
    assert.equal(progress.hasStarted(), true);
});

const PUZZLES_DIR = path.join(import.meta.dirname, '..', 'puzzles');

test('the shipped puzzle pack lists existing files, lists every program and terrain, and its programs have no diagnostics', () => {
    const shipped = parseCatalog(JSON.parse(fs.readFileSync(path.join(PUZZLES_DIR, 'manifest.json'), 'utf8')));
    const listed = new Set<string>();
    const problems: string[] = [];
    for (const { puzzle } of flattenCatalog(shipped)) {
        for (const file of puzzle.files) {
            const filePath = path.join(PUZZLES_DIR, puzzle.folder, file);
            listed.add(path.resolve(filePath));
            if (!fs.existsSync(filePath)) {
                problems.push(`${puzzle.id}: ${file} is listed but missing`);
            } else if (file.endsWith('.ham')) {
                const errors = collectDiagnostics(fs.readFileSync(filePath, 'utf8'));
                if (errors.length > 0) problems.push(`${puzzle.id}: ${file}: ${errors[0].message}`);
            }
        }
    }
    const onDisk = (fs.readdirSync(PUZZLES_DIR, { recursive: true, encoding: 'utf8' }))
        .filter(name => name.endsWith('.ham') || name.endsWith('.ter'))
        .map(name => path.resolve(PUZZLES_DIR, name));
    for (const file of onDisk) {
        if (!listed.has(file)) problems.push(`${path.relative(PUZZLES_DIR, file)} is not listed in the manifest`);
    }
    assert.deepEqual(problems, []);
});
