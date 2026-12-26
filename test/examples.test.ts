import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type * as vscodeTypes from 'vscode';
import { loadHostModule, repoRoot } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';
import { ExampleProgress } from '../src/exampleCatalog.ts';

const { registerExampleCommands } = loadHostModule<typeof import('../src/examples.ts')>('src/examples.ts');

const FIXTURE_ROOT = path.join(repoRoot, 'test', 'fixtures');
const FIXTURE_EXAMPLES = path.join(FIXTURE_ROOT, 'examples');

interface QuickPickItem { label: string; kind?: number; exampleId?: string }

function makeMemento() {
    const values = new Map<string, unknown>();
    return {
        get: <T>(key: string) => values.get(key) as T | undefined,
        update: async (key: string, value: unknown) => { values.set(key, value); },
    };
}

/** Registers the commands against the fixture pack with a fresh workspace folder and progress. */
function setUp(options: { workspace?: boolean } = {}) {
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-examples-'));
    const memento = makeMemento();
    vscode.workspace.workspaceFolders = options.workspace === false ? undefined : [{ uri: vscode.Uri.file(workspaceDir) }];
    vscode.window.errors.length = 0;
    vscode.window.infos.length = 0;
    vscode.window.shownDocuments.length = 0;
    vscode.commands.executed.length = 0;
    vscode.window.showQuickPick = async () => undefined;
    vscode.window.showOpenDialog = async () => undefined;
    vscode.window.showWarningMessage = async () => undefined;
    const context = {
        extensionUri: vscode.Uri.file(FIXTURE_ROOT),
        globalState: memento,
        subscriptions: [] as { dispose(): void }[],
    } as unknown as vscodeTypes.ExtensionContext;
    registerExampleCommands(context);
    const openExample = vscode.commands.registered.get('hamster.openExample')!;
    return { workspaceDir, memento, openExample };
}

function pickByLabel(label: string) {
    vscode.window.showQuickPick = (async (items: readonly QuickPickItem[]) =>
        items.find(item => item.label === label)) as typeof vscode.window.showQuickPick;
}

function copiedFile(workspaceDir: string, ...segments: string[]) {
    return path.join(workspaceDir, 'hamster-examples', ...segments);
}

test('the Quick Pick lists the levels as separators with their examples in order', async () => {
    const { openExample } = setUp();
    let shown: QuickPickItem[] = [];
    vscode.window.showQuickPick = (async (items: readonly QuickPickItem[]) => { shown = [...items]; }) as typeof vscode.window.showQuickPick;

    await openExample();

    assert.deepEqual(shown.map(item => [item.label, item.kind === vscode.QuickPickItemKind.Separator]), [
        ['Level 1 · Basics', true],
        ['Move to the corn', false],
        ['Corn row', false],
        ['Level 2 · Classes', true],
        ['Two collectors', false],
    ]);
});

test('picking an example copies all its files byte for byte into its own folder and opens it', async () => {
    const { workspaceDir, openExample, memento } = setUp();
    pickByLabel('Two collectors');

    await openExample();

    for (const file of ['TwoCollectors.ham', 'TwoCollectors.ter', 'Collector.ham']) {
        assert.deepEqual(
            fs.readFileSync(copiedFile(workspaceDir, 'two-collectors', file)),
            fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'two-collectors', file)),
        );
    }
    assert.deepEqual(vscode.window.shownDocuments.map(uri => uri.fsPath), [copiedFile(workspaceDir, 'two-collectors', 'TwoCollectors.ham')]);
    assert.deepEqual(vscode.commands.executed, ['hamster.openSimulator']);
    const progress = new ExampleProgress(memento);
    assert.equal(progress.exampleForUri(vscode.window.shownDocuments[0].toString()), 'two-collectors');
});

test('an example without a terrain copies only its program', async () => {
    const { workspaceDir, openExample } = setUp();
    pickByLabel('Corn row');

    await openExample();

    assert.deepEqual(fs.readdirSync(copiedFile(workspaceDir, 'corn-row')), ['CornRow.ham']);
});

test('dismissing the overwrite question writes nothing and opens nothing', async () => {
    const { workspaceDir, openExample } = setUp();
    const program = copiedFile(workspaceDir, 'corn-row', 'CornRow.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    pickByLabel('Corn row');

    await openExample();

    assert.equal(fs.readFileSync(program, 'utf8'), 'MY EDITS');
    assert.deepEqual(vscode.window.shownDocuments, []);
    assert.deepEqual(vscode.commands.executed, []);
});

test('Open existing keeps the learner\'s edits and still writes missing files', async () => {
    const { workspaceDir, openExample } = setUp();
    const program = copiedFile(workspaceDir, 'move-to-corn', 'MoveToCorn.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Open existing');
    pickByLabel('Move to the corn');

    await openExample();

    assert.equal(fs.readFileSync(program, 'utf8'), 'MY EDITS');
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'move-to-corn', 'MoveToCorn.ter')), true);
    assert.equal(vscode.window.shownDocuments.length, 1);
});

test('Overwrite replaces the learner\'s copy with the shipped program', async () => {
    const { workspaceDir, openExample } = setUp();
    const program = copiedFile(workspaceDir, 'corn-row', 'CornRow.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Overwrite');
    pickByLabel('Corn row');

    await openExample();

    assert.equal(fs.readFileSync(program, 'utf8'), fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'corn-row', 'CornRow.ham'), 'utf8'));
});

test('without an open folder the learner chooses the destination, and cancelling writes nothing', async () => {
    const { openExample } = setUp({ workspace: false });
    const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-examples-dest-'));
    pickByLabel('Corn row');

    await openExample();
    assert.deepEqual(fs.readdirSync(chosen), []);
    assert.deepEqual(vscode.window.shownDocuments, []);

    vscode.window.showOpenDialog = async () => [vscode.Uri.file(chosen)];
    await openExample();
    assert.equal(fs.existsSync(copiedFile(chosen, 'corn-row', 'CornRow.ham')), true);
});

test('a failing copy shows an error and leaves the progress unchanged', async () => {
    const { workspaceDir, openExample, memento } = setUp();
    // A file where the example's folder must go makes the copy fail.
    fs.writeFileSync(path.join(workspaceDir, 'hamster-examples'), 'not a folder');
    pickByLabel('Corn row');

    await openExample();

    assert.equal(vscode.window.errors.length, 1);
    assert.match(vscode.window.errors[0], /Could not open the example/);
    assert.equal(memento.get('hamster.examples.progress'), undefined);
    assert.deepEqual(vscode.window.shownDocuments, []);
});

test('an example id argument opens that example without the list', async () => {
    const { workspaceDir, openExample } = setUp();
    vscode.window.showQuickPick = (async () => { throw new Error('the list must not open'); });

    await openExample('corn-row');
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'corn-row', 'CornRow.ham')), true);

    await openExample('no-such-example');
    assert.match(vscode.window.errors[0], /no-such-example/);
});
