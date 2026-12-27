import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type * as vscodeTypes from 'vscode';
import { loadHostModule, repoRoot } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';
import { PuzzleProgress } from '../src/puzzleCatalog.ts';
import type { PuzzleTask } from '../src/webviewProtocol.ts';

const { registerPuzzleCommands } = loadHostModule<typeof import('../src/puzzles.ts')>('src/puzzles.ts');

const FIXTURE_ROOT = path.join(repoRoot, 'test', 'fixtures');
const FIXTURE_EXAMPLES = path.join(FIXTURE_ROOT, 'puzzles');

interface QuickPickItem { label: string; kind?: number; puzzleId?: string }

function makeMemento() {
    const values = new Map<string, unknown>();
    return {
        get: <T>(key: string) => values.get(key) as T | undefined,
        update: async (key: string, value: unknown) => { values.set(key, value); },
    };
}

/** Registers the commands against the fixture pack with a fresh workspace folder and progress. */
function setUp(options: { workspace?: boolean } = {}) {
    const tasks: (PuzzleTask | undefined)[] = [];
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-puzzles-'));
    const memento = makeMemento();
    vscode.workspace.workspaceFolders = options.workspace === false ? undefined : [{ uri: vscode.Uri.file(workspaceDir) }];
    vscode.window.errors.length = 0;
    vscode.window.infos.length = 0;
    vscode.window.infoAnswer = undefined;
    vscode.window.activeTextEditor = undefined;
    vscode.window.statusBarItems.length = 0;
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
    registerPuzzleCommands(context, task => tasks.push(task));
    const command = (id: string) => vscode.commands.registered.get(id)!;
    return { workspaceDir, memento, tasks, openPuzzle: command('hamster.openPuzzle'), command };
}

function pickByLabel(label: string) {
    vscode.window.showQuickPick = (async (items: readonly QuickPickItem[]) =>
        items.find(item => item.label === label)) as typeof vscode.window.showQuickPick;
}

function copiedFile(workspaceDir: string, ...segments: string[]) {
    return path.join(workspaceDir, 'hamster-puzzles', ...segments);
}

test('the Quick Pick lists the levels as separators with their puzzles in order', async () => {
    const { openPuzzle } = setUp();
    let shown: QuickPickItem[] = [];
    vscode.window.showQuickPick = (async (items: readonly QuickPickItem[]) => { shown = [...items]; }) as typeof vscode.window.showQuickPick;

    await openPuzzle();

    assert.deepEqual(shown.map(item => [item.label, item.kind === vscode.QuickPickItemKind.Separator]), [
        ['Level 1 · Basics', true],
        ['Move to the corn', false],
        ['Corn row', false],
        ['Level 2 · Classes', true],
        ['Two collectors', false],
    ]);
});

test('picking an puzzle copies all its files byte for byte into its own folder and opens it', async () => {
    const { workspaceDir, openPuzzle, memento } = setUp();
    pickByLabel('Two collectors');

    await openPuzzle();

    for (const file of ['start.ham', 'start.ter', 'Collector.ham']) {
        assert.deepEqual(
            fs.readFileSync(copiedFile(workspaceDir, 'two-collectors', file)),
            fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'two-collectors', file)),
        );
    }
    assert.deepEqual(vscode.window.shownDocuments.map(uri => uri.fsPath), [copiedFile(workspaceDir, 'two-collectors', 'start.ham')]);
    assert.deepEqual(vscode.commands.executed, ['hamster.openSimulator']);
    const progress = new PuzzleProgress(memento);
    assert.equal(progress.puzzleForUri(vscode.window.shownDocuments[0].toString()), 'two-collectors');
});

test('an puzzle without a terrain copies only its program', async () => {
    const { workspaceDir, openPuzzle } = setUp();
    pickByLabel('Corn row');

    await openPuzzle();

    assert.deepEqual(fs.readdirSync(copiedFile(workspaceDir, 'corn-row')), ['start.ham']);
});

test('dismissing the overwrite question writes nothing and opens nothing', async () => {
    const { workspaceDir, openPuzzle } = setUp();
    const program = copiedFile(workspaceDir, 'corn-row', 'start.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    pickByLabel('Corn row');

    await openPuzzle();

    assert.equal(fs.readFileSync(program, 'utf8'), 'MY EDITS');
    assert.deepEqual(vscode.window.shownDocuments, []);
    assert.deepEqual(vscode.commands.executed, []);
});

test('Open existing keeps the learner\'s edits and still writes missing files', async () => {
    const { workspaceDir, openPuzzle } = setUp();
    const program = copiedFile(workspaceDir, 'move-to-corn', 'start.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Open existing');
    pickByLabel('Move to the corn');

    await openPuzzle();

    assert.equal(fs.readFileSync(program, 'utf8'), 'MY EDITS');
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'move-to-corn', 'start.ter')), true);
    assert.equal(vscode.window.shownDocuments.length, 1);
});

test('Overwrite replaces the learner\'s copy with the shipped program', async () => {
    const { workspaceDir, openPuzzle } = setUp();
    const program = copiedFile(workspaceDir, 'corn-row', 'start.ham');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, 'MY EDITS');
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Overwrite');
    pickByLabel('Corn row');

    await openPuzzle();

    assert.equal(fs.readFileSync(program, 'utf8'), fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'corn-row', 'start.ham'), 'utf8'));
});

test('without an open folder the learner chooses the destination, and cancelling writes nothing', async () => {
    const { openPuzzle } = setUp({ workspace: false });
    const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-puzzles-dest-'));
    pickByLabel('Corn row');

    await openPuzzle();
    assert.deepEqual(fs.readdirSync(chosen), []);
    assert.deepEqual(vscode.window.shownDocuments, []);

    vscode.window.showOpenDialog = async () => [vscode.Uri.file(chosen)];
    await openPuzzle();
    assert.equal(fs.existsSync(copiedFile(chosen, 'corn-row', 'start.ham')), true);
});

test('a failing copy shows an error and leaves the progress unchanged', async () => {
    const { workspaceDir, openPuzzle, memento } = setUp();
    // A file where the puzzle's folder must go makes the copy fail.
    fs.writeFileSync(path.join(workspaceDir, 'hamster-puzzles'), 'not a folder');
    pickByLabel('Corn row');

    await openPuzzle();

    assert.equal(vscode.window.errors.length, 1);
    assert.match(vscode.window.errors[0], /Could not open the puzzle/);
    assert.equal(memento.get('hamster.puzzles.progress'), undefined);
    assert.deepEqual(vscode.window.shownDocuments, []);
});

test('an puzzle id argument opens that puzzle without the list', async () => {
    const { workspaceDir, openPuzzle } = setUp();
    vscode.window.showQuickPick = (async () => { throw new Error('the list must not open'); });

    await openPuzzle('corn-row');
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'corn-row', 'start.ham')), true);

    await openPuzzle('no-such-puzzle');
    assert.match(vscode.window.errors[0], /no-such-puzzle/);
});

/** Opens the puzzle by id and waits for the commands it triggers to settle. */
async function openById(openPuzzle: (id: string) => unknown, id: string) {
    await openPuzzle(id);
}

const statusText = () => vscode.window.statusBarItems.at(-1)?.text;

test('Next Puzzle before any start opens the first puzzle, then follows level by level', async () => {
    const { workspaceDir, command } = setUp();
    const next = command('hamster.nextPuzzle');

    await next();
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'move-to-corn', 'start.ham')), true);
    await next();
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'corn-row', 'start.ham')), true);
    await next();
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'two-collectors', 'start.ham')), true);
    assert.equal(statusText(), '$(mortar-board) Level 2 · 0/1');
});

test('after the last puzzle Next Puzzle says all are complete and Open list shows the list', async () => {
    const { command } = setUp();
    await openById(command('hamster.openPuzzle'), 'two-collectors');
    vscode.commands.executed.length = 0;
    vscode.window.infoAnswer = 'Open list';

    await command('hamster.nextPuzzle')();

    assert.deepEqual(vscode.window.infos, ['Hamster: All puzzles are complete.']);
    assert.deepEqual(vscode.commands.executed, ['hamster.openPuzzle']);
});

test('Mark as done counts in the status bar and offers the next puzzle', async () => {
    const { workspaceDir, command } = setUp();
    await openById(command('hamster.openPuzzle'), 'move-to-corn');
    assert.equal(statusText(), '$(mortar-board) Level 1 · 0/2');
    assert.equal(vscode.commands.contextKeys['hamster.puzzleActive'], true);
    assert.equal(vscode.commands.contextKeys['hamster.puzzleDone'], false);

    vscode.window.infoAnswer = 'Next puzzle';
    await command('hamster.markPuzzleDone')();

    assert.equal(statusText(), '$(mortar-board) Level 1 · 1/2');
    assert.equal(vscode.commands.contextKeys['hamster.puzzleDone'], true);
    assert.equal(vscode.commands.executed.at(-1), 'hamster.nextPuzzle');
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'corn-row', 'start.ham')), false, 'the mocked command does not run');
});

test('marking done twice and Mark as not done toggle without error', async () => {
    const { command } = setUp();
    await openById(command('hamster.openPuzzle'), 'corn-row');

    await command('hamster.markPuzzleDone')();
    await command('hamster.markPuzzleDone')();
    assert.equal(statusText(), '$(mortar-board) Level 1 · 1/2');

    await command('hamster.markPuzzleNotDone')();
    assert.equal(statusText(), '$(mortar-board) Level 1 · 0/2');
    assert.equal(vscode.commands.contextKeys['hamster.puzzleDone'], false);
    assert.deepEqual(vscode.window.errors, []);
});

test('Mark as done on a file that is not a copied puzzle changes nothing', async () => {
    const { workspaceDir, command, memento } = setUp();
    vscode.window.activeTextEditor = { document: { uri: vscode.Uri.file(path.join(workspaceDir, 'mine.ham')), languageId: 'hamster' } };

    await command('hamster.markPuzzleDone')();

    assert.deepEqual(vscode.window.infos, ['Hamster: No bundled puzzle is active in the editor.']);
    assert.equal(memento.get('hamster.puzzles.progress'), undefined);
    assert.equal(vscode.window.statusBarItems.length, 0);
});

test('the status bar item stays hidden until an puzzle is opened or marked', async () => {
    const { command } = setUp();
    assert.equal(vscode.window.statusBarItems.length, 0);

    await openById(command('hamster.openPuzzle'), 'corn-row');

    assert.equal(vscode.window.statusBarItems.length, 1);
    assert.equal(vscode.window.statusBarItems[0].visible, true);
    assert.equal(vscode.window.statusBarItems[0].command, 'hamster.nextPuzzle');
});

test('the list checks finished puzzles and marks the current one', async () => {
    const { command } = setUp();
    await command('hamster.openPuzzle')('move-to-corn');
    await command('hamster.markPuzzleDone')();
    await command('hamster.openPuzzle')('two-collectors');
    let shown: QuickPickItem[] = [];
    vscode.window.showQuickPick = (async (items: readonly QuickPickItem[]) => { shown = [...items]; }) as typeof vscode.window.showQuickPick;

    await command('hamster.openPuzzle')();

    const entries = shown.filter(item => item.puzzleId).map(item => [item.label, (item as { description?: string }).description]);
    assert.deepEqual(entries, [
        ['$(check) Move to the corn', ''],
        ['Corn row', 'while and kornDa()'],
        ['Two collectors', 'current'],
    ]);
});

test('opening a later puzzle from the list makes it the position Next Puzzle continues from', async () => {
    const { workspaceDir, command } = setUp();
    await command('hamster.openPuzzle')('corn-row');

    await command('hamster.nextPuzzle')();

    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'two-collectors', 'start.ham')), true);
    assert.equal(fs.existsSync(copiedFile(workspaceDir, 'move-to-corn', 'start.ham')), false);
});

test('Reset Puzzle Progress clears marks only after confirmation', async () => {
    const { command } = setUp();
    await command('hamster.openPuzzle')('move-to-corn');
    await command('hamster.markPuzzleDone')();
    assert.equal(statusText(), '$(mortar-board) Level 1 · 1/2');

    await command('hamster.resetPuzzleProgress')();
    assert.equal(statusText(), '$(mortar-board) Level 1 · 1/2', 'dismissing the confirmation changes nothing');

    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Reset');
    await command('hamster.resetPuzzleProgress')();
    assert.equal(statusText(), '$(mortar-board) Level 1 · 0/2');
    assert.equal(vscode.commands.contextKeys['hamster.puzzleDone'], false);
});

test('progress survives a restart: a new registration over the same store sees the marks', async () => {
    const { command, memento } = setUp();
    await command('hamster.openPuzzle')('move-to-corn');
    await command('hamster.markPuzzleDone')();
    vscode.window.statusBarItems.length = 0;
    const context = {
        extensionUri: vscode.Uri.file(FIXTURE_ROOT),
        globalState: memento,
        subscriptions: [] as { dispose(): void }[],
    } as unknown as vscodeTypes.ExtensionContext;

    registerPuzzleCommands(context);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(statusText(), '$(mortar-board) Level 1 · 1/2');
});

test('opening a puzzle copies the starter, terrain and sources but neither the task nor the solution', async () => {
    const { workspaceDir, openPuzzle } = setUp();

    await openPuzzle('two-collectors');

    assert.deepEqual(fs.readdirSync(copiedFile(workspaceDir, 'two-collectors')).sort(), ['Collector.ham', 'start.ham', 'start.ter']);
});

test('the task of the opened puzzle is reported with its heading as title, and only changes are reported', async () => {
    const { openPuzzle, tasks } = setUp();

    await openPuzzle('move-to-corn');
    assert.deepEqual(tasks, [{
        puzzleId: 'move-to-corn',
        title: 'Zu den Koernern',
        markdown: fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'move-to-corn', 'task.md'), 'utf8'),
    }]);

    await openPuzzle('move-to-corn');
    assert.equal(tasks.length, 1, 'the same puzzle is not reported again');
    await openPuzzle('corn-row');
    assert.equal(tasks.at(-1)?.puzzleId, 'corn-row');
});

test('a program that is no puzzle clears the task, but a missing or non-program editor leaves it', async () => {
    const { workspaceDir, openPuzzle, tasks, command } = setUp();
    await openPuzzle('corn-row');
    // Resetting progress refreshes the UI the way an editor change does.
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Reset');
    const refresh = () => command('hamster.resetPuzzleProgress')();

    vscode.window.activeTextEditor = undefined;
    await refresh();
    vscode.window.activeTextEditor = { document: { uri: vscode.Uri.file(path.join(workspaceDir, 'notes.txt')), languageId: 'plaintext' } };
    await refresh();
    assert.equal(tasks.length, 1);

    vscode.window.activeTextEditor = { document: { uri: vscode.Uri.file(path.join(workspaceDir, 'mine.ham')), languageId: 'hamster' } };
    await refresh();
    assert.deepEqual(tasks.map(task => task?.puzzleId), ['corn-row', undefined]);
});

const confirmSolution = () => {
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Lösung anzeigen');
};

test('declining the confirmation opens no solution', async () => {
    const { workspaceDir, openPuzzle, command, memento } = setUp();
    await openPuzzle('corn-row');
    vscode.window.shownDocuments.length = 0;
    const before = JSON.stringify(memento.get('hamster.puzzles.progress'));

    await command('hamster.showPuzzleSolution')();

    assert.deepEqual(vscode.window.shownDocuments, []);
    assert.deepEqual(fs.readdirSync(copiedFile(workspaceDir, 'corn-row')), ['start.ham']);
    assert.equal(JSON.stringify(memento.get('hamster.puzzles.progress')), before);
});

test('confirming opens the shipped solution from the extension, writes nothing and does not mark the puzzle done', async () => {
    const { workspaceDir, openPuzzle, command } = setUp();
    await openPuzzle('corn-row');
    vscode.window.shownDocuments.length = 0;
    confirmSolution();

    await command('hamster.showPuzzleSolution')();

    assert.equal(vscode.window.shownDocuments.length, 1);
    const shown = vscode.window.shownDocuments[0] as unknown as { scheme: string; path: string };
    assert.deepEqual([shown.scheme, shown.path], ['hamster-solution', '/corn-row/solution.ham']);
    const document = await vscode.workspace.openTextDocument(shown as never);
    assert.equal(document.getText(), fs.readFileSync(path.join(FIXTURE_EXAMPLES, 'corn-row', 'solution.ham'), 'utf8'));
    assert.deepEqual(fs.readdirSync(copiedFile(workspaceDir, 'corn-row')), ['start.ham']);
    assert.equal(vscode.commands.contextKeys['hamster.puzzleDone'], false);
});

test('a solution request for another puzzle than the active one, or without a puzzle, shows nothing', async () => {
    const { openPuzzle, command } = setUp();
    confirmSolution();
    await command('hamster.showPuzzleSolution')();
    assert.deepEqual(vscode.window.infos, ['Hamster: No bundled puzzle is active in the editor.']);

    await openPuzzle('corn-row');
    vscode.window.shownDocuments.length = 0;
    await command('hamster.showPuzzleSolution')('move-to-corn');
    assert.deepEqual(vscode.window.shownDocuments, []);
});

test('looking at a solution keeps the puzzle\'s task showing', async () => {
    const { openPuzzle, command, tasks } = setUp();
    await openPuzzle('corn-row');
    confirmSolution();

    await command('hamster.showPuzzleSolution')();
    vscode.window.showWarningMessage = async (_message: string, ...rest: unknown[]) => rest.find(item => item === 'Reset');
    await command('hamster.resetPuzzleProgress')();

    assert.deepEqual(tasks.map(task => task?.puzzleId), ['corn-row']);
});

test('a solution request from the simulator works while no editor is active, because the simulator has focus', async () => {
    const { openPuzzle, command } = setUp();
    await openPuzzle('corn-row');
    vscode.window.shownDocuments.length = 0;
    vscode.window.activeTextEditor = undefined;
    confirmSolution();

    await command('hamster.showPuzzleSolution')('corn-row');

    assert.equal(vscode.window.shownDocuments.length, 1);
    assert.deepEqual(vscode.window.infos, []);
});
