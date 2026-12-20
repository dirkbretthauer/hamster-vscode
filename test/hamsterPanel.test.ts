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
        maze: vscode.Uri.file(path.join(dir, 'maze.ham')),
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
    return { panel, posted, fromWebview, terrainLoads, lastTerrainList, html: () => webviewPanel.webview.html };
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
