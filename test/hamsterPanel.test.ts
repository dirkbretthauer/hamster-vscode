import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type * as vscodeTypes from 'vscode';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';
import type { HostToPanelMessage, PanelToHostMessage } from '../src/webviewProtocol.ts';

const { HamsterPanel } = loadHostModule<typeof import('../src/hamsterPanel.ts')>('src/hamsterPanel.ts');
const { resolveTerrain, readTerrainFile } = loadHostModule<typeof import('../src/terrainResolver.ts')>('src/terrainResolver.ts');

/**
 * A program folder with `maze.ham` and its `maze.ter`, `other.ham` without a terrain (a second
 * `.ter` file rules out the single-file fallback), and `hard.ter` in a separate folder. The
 * workspace's file search and relative paths cover this folder.
 */
function makeWorkspace() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-panel-'));
    fs.mkdirSync(path.join(dir, 'terrains'));
    fs.writeFileSync(path.join(dir, 'maze.ham'), 'void main() { }');
    fs.writeFileSync(path.join(dir, 'maze.ter'), 'MAZE');
    fs.writeFileSync(path.join(dir, 'other.ham'), 'void main() { }');
    fs.writeFileSync(path.join(dir, 'spare.ter'), 'SPARE');
    fs.writeFileSync(path.join(dir, 'terrains', 'hard.ter'), 'HARD');
    vscode.workspace.findFiles = async () => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter(name => name.endsWith('.ter'))
        .map(name => vscode.Uri.file(path.join(dir, name)));
    vscode.workspace.asRelativePath = uri => path.relative(dir, uri.fsPath).split(path.sep).join('/');
    return {
        dir,
        maze: vscode.Uri.file(path.join(dir, 'maze.ham')),
        mazeTerrain: vscode.Uri.file(path.join(dir, 'maze.ter')),
        other: vscode.Uri.file(path.join(dir, 'other.ham')),
        hardTerrain: vscode.Uri.file(path.join(dir, 'terrains', 'hard.ter')),
    };
}

/** Opens a panel for `programUri` the way `createPanel` does, recording what it posts to the webview. */
async function openPanel(programUri: vscodeTypes.Uri, pinnedTerrainUri?: vscodeTypes.Uri) {
    const posted: HostToPanelMessage[] = [];
    let sendToHost: (message: PanelToHostMessage) => void = () => {};
    const noDisposable = { dispose() {} };
    const webviewPanel = {
        webview: {
            html: '',
            cspSource: '',
            asWebviewUri: (uri: vscodeTypes.Uri) => uri,
            onDidReceiveMessage(listener: (message: PanelToHostMessage) => void) {
                sendToHost = listener;
                return noDisposable;
            },
            postMessage(message: HostToPanelMessage) {
                posted.push(message);
            },
        },
        onDidDispose: () => noDisposable,
    };
    // The fakes carry only the members the panel uses.
    vscode.window.createWebviewPanel = () => webviewPanel as unknown as vscodeTypes.WebviewPanel;
    const panel = await HamsterPanel.create(
        { extensionUri: vscode.Uri.file('/extension') } as vscodeTypes.ExtensionContext,
        pinnedTerrainUri
            ? { initialProgramUri: programUri, initialTerrain: await readTerrainFile(pinnedTerrainUri), pinInitialTerrain: true }
            : { initialProgramUri: programUri, initialTerrain: await resolveTerrain(programUri) },
    );
    /** Delivers a message from the webview and waits for the panel to answer it. */
    const fromWebview = async (message: PanelToHostMessage) => {
        sendToHost(message);
        await new Promise(resolve => setImmediate(resolve));
    };
    /** What the panel posted that changes the territory, leaving out terrain lists. */
    const terrainLoads = () => posted.filter(message => message.type === 'loadTerrain' || message.type === 'resetTerrain');
    const lastTerrainList = () => posted
        .filter((message): message is Extract<HostToPanelMessage, { type: 'terrainList' }> => message.type === 'terrainList')
        .at(-1);
    const saves = () => posted.filter(message => message.type === 'terrainSaved');
    return { panel, posted, fromWebview, terrainLoads, lastTerrainList, saves, html: () => webviewPanel.webview.html };
}

test('a pinned terrain stays when programs change and debug launches reload the terrain', async () => {
    const files = makeWorkspace();
    const { panel, terrainLoads } = await openPanel(files.maze);

    panel.pinTerrain(await readTerrainFile(files.hardTerrain));
    await panel.sendTerrain(files.other);
    await panel.sendTerrain(files.maze, { force: true });

    assert.deepEqual(terrainLoads(), [{ type: 'loadTerrain', terrain: 'HARD', source: { name: 'hard.ter', pinned: true } }]);
    assert.equal(panel.isTerrainPinned, true);
});

test('using the program\'s terrain again unpins and loads the current program\'s .ter file', async () => {
    const files = makeWorkspace();
    const { panel, posted, terrainLoads } = await openPanel(files.maze);
    panel.pinTerrain(await readTerrainFile(files.hardTerrain));
    posted.length = 0;

    await panel.useAutomaticTerrain();
    await panel.sendTerrain(files.maze);

    // The second call finds the same terrain loaded, so only the unpin reloads it.
    assert.deepEqual(terrainLoads(), [{ type: 'loadTerrain', terrain: 'MAZE', source: { name: 'maze.ter', pinned: false } }]);
    assert.equal(panel.isTerrainPinned, false);
});

test('a panel opened to load a terrain keeps it pinned and names it in the page', async () => {
    const files = makeWorkspace();
    const { panel, terrainLoads, html } = await openPanel(files.maze, files.hardTerrain);

    await panel.sendTerrain(files.maze, { force: true });

    assert.deepEqual(terrainLoads(), []);
    assert.match(html(), /data-terrain="HARD"/);
    assert.match(html(), /data-terrain-source="\{&quot;name&quot;:&quot;hard.ter&quot;,&quot;pinned&quot;:true\}"/);
});

test('without a pin, the program\'s terrain reloads only when forced or changed', async () => {
    const files = makeWorkspace();
    const { panel, terrainLoads } = await openPanel(files.maze);

    await panel.sendTerrain(files.maze);
    await panel.sendTerrain(files.maze, { force: true });
    await panel.sendTerrain(files.other);

    assert.deepEqual(terrainLoads(), [
        { type: 'loadTerrain', terrain: 'MAZE', source: { name: 'maze.ter', pinned: false } },
        { type: 'resetTerrain' },
    ]);
});

test('the terrain list puts the program\'s folder first, and a choice from it pins that terrain', async () => {
    const files = makeWorkspace();
    const { fromWebview, terrainLoads, lastTerrainList } = await openPanel(files.maze);

    await fromWebview({ type: 'requestTerrainList' });
    const list = lastTerrainList();
    assert.deepEqual(list?.items.map(item => [item.label, item.isNextToProgram]), [
        ['maze.ter', true],
        ['spare.ter', true],
        ['terrains/hard.ter', false],
    ]);
    assert.equal(list?.selectedId, null);

    await fromWebview({ type: 'selectTerrain', id: list?.items[2].id ?? '' });
    assert.deepEqual(terrainLoads(), [{ type: 'loadTerrain', terrain: 'HARD', source: { name: 'hard.ter', pinned: true } }]);
    assert.equal(lastTerrainList()?.selectedId, files.hardTerrain.toString());
});

test('the picker cannot load a file the host did not list', async () => {
    const files = makeWorkspace();
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-outside-')), 'secret.ter');
    fs.writeFileSync(outside, 'OUTSIDE');
    const { fromWebview, terrainLoads } = await openPanel(files.maze);
    await fromWebview({ type: 'requestTerrainList' });

    await fromWebview({ type: 'selectTerrain', id: vscode.Uri.file(outside).toString() });

    assert.deepEqual(terrainLoads(), []);
});

test('choosing the program\'s terrain unpins, and reloads it even when nothing was pinned', async () => {
    const files = makeWorkspace();
    const { panel, fromWebview, terrainLoads, lastTerrainList } = await openPanel(files.maze, files.hardTerrain);

    await fromWebview({ type: 'selectTerrain', id: null });
    await fromWebview({ type: 'selectTerrain', id: null });

    const mazeLoad = { type: 'loadTerrain', terrain: 'MAZE', source: { name: 'maze.ter', pinned: false } };
    assert.deepEqual(terrainLoads(), [mazeLoad, mazeLoad]);
    assert.equal(panel.isTerrainPinned, false);
    assert.equal(lastTerrainList()?.selectedId, null);
});

const read = (uri: vscodeTypes.Uri) => fs.readFileSync(uri.fsPath, 'utf8');

/** Answers the save dialog with `uri`, recording the file it proposed. */
function answerSaveDialog(uri: vscodeTypes.Uri | undefined) {
    const proposed: (vscodeTypes.Uri | undefined)[] = [];
    vscode.window.showSaveDialog = async (options?: vscodeTypes.SaveDialogOptions) => {
        proposed.push(options?.defaultUri);
        return uri;
    };
    return proposed;
}

test('Save writes the program\'s terrain file and keeps following the program', async () => {
    const files = makeWorkspace();
    const proposed = answerSaveDialog(undefined);
    const { panel, fromWebview, terrainLoads, saves } = await openPanel(files.maze);

    await fromWebview({ type: 'saveTerrain', content: 'EDITED', saveAs: false });
    await panel.sendTerrain(files.maze);

    assert.equal(read(files.mazeTerrain), 'EDITED');
    assert.deepEqual(saves(), [{ type: 'terrainSaved', source: { name: 'maze.ter', pinned: false } }]);
    assert.equal(panel.isTerrainPinned, false);
    assert.deepEqual(terrainLoads(), [], 'the saved file is what the simulator shows, so focusing the program keeps it');
    assert.deepEqual(proposed, [], 'Save writes without asking');
});

test('Save writes a pinned terrain back to its own file', async () => {
    const files = makeWorkspace();
    const { fromWebview, saves } = await openPanel(files.maze, files.hardTerrain);

    await fromWebview({ type: 'saveTerrain', content: 'HARDER', saveAs: false });

    assert.equal(read(files.hardTerrain), 'HARDER');
    assert.equal(read(files.mazeTerrain), 'MAZE');
    assert.deepEqual(saves(), [{ type: 'terrainSaved', source: { name: 'hard.ter', pinned: true } }]);
});

test('Save As writes the file the user picks and pins it; cancelling writes nothing', async () => {
    const files = makeWorkspace();
    const chosen = vscode.Uri.file(path.join(files.dir, 'terrains', 'copy.ter'));
    const { panel, fromWebview, terrainLoads, saves, lastTerrainList } = await openPanel(files.maze);

    answerSaveDialog(undefined);
    await fromWebview({ type: 'saveTerrain', content: 'COPY', saveAs: true });
    assert.equal(fs.existsSync(chosen.fsPath), false);
    assert.deepEqual(saves(), []);

    const proposed = answerSaveDialog(chosen);
    await fromWebview({ type: 'saveTerrain', content: 'COPY', saveAs: true });
    await panel.sendTerrain(files.other);

    assert.equal(proposed[0]?.fsPath, files.mazeTerrain.fsPath, 'the dialog starts at the current terrain');
    assert.equal(read(chosen), 'COPY');
    assert.equal(read(files.mazeTerrain), 'MAZE');
    assert.deepEqual(saves(), [{ type: 'terrainSaved', source: { name: 'copy.ter', pinned: true } }]);
    assert.equal(lastTerrainList()?.selectedId, chosen.toString());
    assert.deepEqual(terrainLoads(), [], 'the pinned copy stays when the program changes');
});

test('Save without a terrain file asks for one, proposing a name next to the program', async () => {
    const files = makeWorkspace();
    const proposed = answerSaveDialog(undefined);
    const { fromWebview } = await openPanel(files.other);

    await fromWebview({ type: 'saveTerrain', content: 'NEW', saveAs: false });

    assert.equal(proposed[0]?.fsPath, path.join(files.dir, 'other.ter'));
});

test('Save edits and saves an open terrain document instead of writing the file behind it', async t => {
    const files = makeWorkspace();
    const edits: string[] = [];
    let saveCount = 0;
    // The panel reads only these members of the document.
    vscode.workspace.textDocuments = [{
        uri: files.mazeTerrain,
        getText: () => 'MAZE',
        lineCount: 1,
        lineAt: () => ({ range: { end: new vscode.Position(0, 4) } }),
        save: async () => { saveCount++; return true; },
    } as unknown as vscodeTypes.TextDocument];
    vscode.workspace.applyEdit = async edit => {
        edits.push(...edit.replacements.map(replacement => replacement.newText));
        return true;
    };
    t.after(() => { vscode.workspace.textDocuments = []; });
    const { fromWebview, saves } = await openPanel(files.maze);

    await fromWebview({ type: 'saveTerrain', content: 'EDITED', saveAs: false });

    assert.deepEqual(edits, ['EDITED']);
    assert.equal(saveCount, 1);
    assert.equal(read(files.mazeTerrain), 'MAZE', 'the document\'s save writes the file');
    assert.equal(saves().length, 1);
});

test('a chosen terrain asks before it replaces unsaved simulator edits', async () => {
    const files = makeWorkspace();
    const questions: string[] = [];
    let answer: string | undefined = 'Cancel';
    vscode.window.showWarningMessage = async (message: string) => {
        questions.push(message);
        return answer;
    };
    const { fromWebview, terrainLoads, lastTerrainList } = await openPanel(files.maze);
    await fromWebview({ type: 'requestTerrainList' });
    const hardId = lastTerrainList()?.items.find(item => item.label === 'terrains/hard.ter')?.id ?? '';

    await fromWebview({ type: 'terrainEdited', isEdited: true });
    await fromWebview({ type: 'selectTerrain', id: hardId });
    assert.equal(questions.length, 1);
    assert.deepEqual(terrainLoads(), [], 'dismissing the question keeps the edits');

    answer = 'Discard Changes';
    await fromWebview({ type: 'selectTerrain', id: hardId });
    assert.deepEqual(terrainLoads().map(message => message.type === 'loadTerrain' && message.terrain), ['HARD']);

    await fromWebview({ type: 'terrainEdited', isEdited: false });
    await fromWebview({ type: 'selectTerrain', id: null });
    assert.equal(questions.length, 2, 'without edits nothing is asked');
});
