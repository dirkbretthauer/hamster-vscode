import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { collectDiagnostics } from '../lang/hamster-semantics.ts';
import {
    type Catalog,
    ExampleProgress,
    flattenCatalog,
    nextAfter,
    parseCatalog,
    PROGRESS_KEY,
} from '../src/exampleCatalog.ts';

function manifest(levels: unknown[]) {
    return { version: 1, levels };
}

function example(id: string, files: string[] = [`${id}.ham`]) {
    return { id, name: `Name of ${id}`, files };
}

const catalog: Catalog = parseCatalog(manifest([
    { id: 'basics', title: 'Level 1', examples: [example('a'), example('b')] },
    { id: 'loops', title: 'Level 2', examples: [example('c')] },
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
    assert.equal(catalog.levels[0].examples[0].folder, 'a');
    assert.deepEqual(parseCatalog(manifest([])).levels, []);
});

test('parseCatalog accepts a folder path with spaces and rejects one that leaves examples/', () => {
    const withFolder = (folder: string) => manifest([{ id: 'lvl', title: 'T', examples: [{ ...example('a'), folder }] }]);
    assert.equal(parseCatalog(withFolder('kapitel 7/beispielprogramm 1')).levels[0].examples[0].folder, 'kapitel 7/beispielprogramm 1');
    for (const bad of ['../x', 'a/../b', '/abs', 'a//b', 'a\\\\b', '']) {
        assert.throws(() => parseCatalog(withFolder(bad)), /Example manifest/, bad);
    }
});

test('parseCatalog rejects each invalid manifest', () => {
    const level = (examples: unknown[], id = 'lvl') => ({ id, title: 'T', examples });
    const invalid: [string, unknown][] = [
        ['wrong version', { version: 2, levels: [] }],
        ['duplicate example id', manifest([level([example('a'), example('a')])])],
        ['example id equal to a level id', manifest([level([example('lvl')])])],
        ['empty level', manifest([level([])])],
        ['id with capitals', manifest([level([example('Bad_Id')])])],
        ['first file is not a program', manifest([level([example('a', ['a.ter', 'a.ham'])])])],
        ['path separator in a file name', manifest([level([example('a', ['a.ham', 'sub/b.ham'])])])],
        ['backslash in a file name', manifest([level([example('a', ['a.ham', 'sub\\b.ham'])])])],
        ['parent folder as a file name', manifest([level([example('a', ['a.ham', '..'])])])],
        ['two terrains', manifest([level([example('a', ['a.ham', 'a.ter', 'b.ter'])])])],
        ['empty file list', manifest([level([example('a', [])])])],
    ];
    for (const [name, json] of invalid) {
        assert.throws(() => parseCatalog(json), /Example manifest/, name);
    }
});

test('nextAfter crosses a level boundary and ends after the last example', () => {
    assert.equal(nextAfter(catalog, 'a')?.example.id, 'b');
    const crossing = nextAfter(catalog, 'b');
    assert.equal(crossing?.example.id, 'c');
    assert.equal(crossing?.levelNumber, 2);
    assert.equal(nextAfter(catalog, 'c'), undefined);
    assert.equal(nextAfter(catalog, 'unknown'), undefined);
    assert.deepEqual(flattenCatalog(catalog).map(placed => placed.example.id), ['a', 'b', 'c']);
});

test('progress survives a new ExampleProgress over the same store and marking twice keeps one entry', async () => {
    const store = makeStore();
    const first = new ExampleProgress(store);
    await first.markDone('a');
    await first.markDone('a');
    await first.setCurrent('b');

    const second = new ExampleProgress(store);
    assert.equal(second.isDone('a'), true);
    assert.equal(second.isDone('b'), false);
    assert.deepEqual((store.values.get(PROGRESS_KEY) as { done: string[] }).done, ['a']);
    assert.equal(second.currentExample(catalog)?.example.id, 'b');
});

test('nextExample starts at the first example and then follows the current one', async () => {
    const progress = new ExampleProgress(makeStore());
    assert.equal(progress.nextExample(catalog)?.example.id, 'a');
    await progress.setCurrent('b');
    assert.equal(progress.nextExample(catalog)?.example.id, 'c');
    await progress.setCurrent('c');
    assert.equal(progress.nextExample(catalog), undefined);
});

test('markNotDone removes the mark and reset keeps the recorded copies', async () => {
    const progress = new ExampleProgress(makeStore());
    await progress.markDone('a');
    await progress.markDone('b');
    await progress.markNotDone('a');
    await progress.recordCopy('file:///ws/b.ham', 'b');
    await progress.setCurrent('b');
    assert.equal(progress.isDone('a'), false);
    assert.equal(progress.isDone('b'), true);

    await progress.reset();
    assert.equal(progress.isDone('b'), false);
    assert.equal(progress.nextExample(catalog)?.example.id, 'a');
    assert.equal(progress.exampleForUri('file:///ws/b.ham'), 'b');
});

test('a progress record of an unknown version reads as empty and is not overwritten by reading', () => {
    const future = { version: 2, done: ['a'], copies: {} };
    const store = makeStore(future);
    const progress = new ExampleProgress(store);
    assert.equal(progress.isDone('a'), false);
    assert.equal(progress.currentExample(catalog)?.example.id, 'a');
    assert.equal(store.values.get(PROGRESS_KEY), future);
});

test('level progress counts only the current level and ignores ids no longer in the catalog', async () => {
    const progress = new ExampleProgress(makeStore());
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
    const progress = new ExampleProgress(makeStore());
    await progress.markDone('c');
    const reordered = parseCatalog(manifest([
        { id: 'loops', title: 'Level 1', examples: [example('c')] },
        { id: 'basics', title: 'Level 2', examples: [example('b'), example('a')] },
    ]));
    assert.equal(progress.isDone('c'), true);
    assert.equal(progress.levelProgress(reordered)?.done, 1);
});

test('hasStarted is true after opening or finishing an example and false again after a reset', async () => {
    const progress = new ExampleProgress(makeStore());
    assert.equal(progress.hasStarted(), false);
    await progress.setCurrent('a');
    assert.equal(progress.hasStarted(), true);
    await progress.reset();
    assert.equal(progress.hasStarted(), false);
    await progress.markDone('b');
    assert.equal(progress.hasStarted(), true);
});

const EXAMPLES_DIR = path.join(import.meta.dirname, '..', 'examples');

test('the shipped example pack lists existing files, lists every program and terrain, and its programs have no diagnostics', () => {
    const shipped = parseCatalog(JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'manifest.json'), 'utf8')));
    const listed = new Set<string>();
    const problems: string[] = [];
    for (const { example } of flattenCatalog(shipped)) {
        for (const file of example.files) {
            const filePath = path.join(EXAMPLES_DIR, example.folder, file);
            listed.add(path.resolve(filePath));
            if (!fs.existsSync(filePath)) {
                problems.push(`${example.id}: ${file} is listed but missing`);
            } else if (file.endsWith('.ham')) {
                const errors = collectDiagnostics(fs.readFileSync(filePath, 'utf8'));
                if (errors.length > 0) problems.push(`${example.id}: ${file}: ${errors[0].message}`);
            }
        }
    }
    const onDisk = (fs.readdirSync(EXAMPLES_DIR, { recursive: true, encoding: 'utf8' }))
        .filter(name => name.endsWith('.ham') || name.endsWith('.ter'))
        .map(name => path.resolve(EXAMPLES_DIR, name));
    for (const file of onDisk) {
        if (!listed.has(file)) problems.push(`${path.relative(EXAMPLES_DIR, file)} is not listed in the manifest`);
    }
    assert.deepEqual(problems, []);
});
