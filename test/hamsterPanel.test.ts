import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type * as vscodeTypes from 'vscode';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';
import type { HostToPanelMessage } from '../src/webviewProtocol.ts';

const { HamsterPanel } = loadHostModule<typeof import('../src/hamsterPanel.ts')>('src/hamsterPanel.ts');
const { resolveTerrain, readTerrainFile } = loadHostModule<typeof import('../src/terrainResolver.ts')>('src/terrainResolver.ts');

/**
 * A program folder with `maze.ham` and its `maze.ter`, `other.ham` without a terrain (a second
 * `.ter` file rules out the single-file fallback), and `hard.ter` in a separate folder.
 */
function makeWorkspace() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-panel-'));
    fs.mkdirSync(path.join(dir, 'terrains'));
    fs.writeFileSync(path.join(dir, 'maze.ham'), 'void main() { }');
    fs.writeFileSync(path.join(dir, 'maze.ter'), 'MAZE');
    fs.writeFileSync(path.join(dir, 'other.ham'), 'void main() { }');
    fs.writeFileSync(path.join(dir, 'spare.ter'), 'SPARE');
    fs.writeFileSync(path.join(dir, 'terrains', 'hard.ter'), 'HARD');
    return {
        maze: vscode.Uri.file(path.join(dir, 'maze.ham')),
        other: vscode.Uri.file(path.join(dir, 'other.ham')),
        hardTerrain: vscode.Uri.file(path.join(dir, 'terrains', 'hard.ter')),
    };
}

/** Opens a panel for `programUri` the way `createPanel` does, recording what it posts to the webview. */
async function openPanel(programUri: vscodeTypes.Uri, pinnedTerrainUri?: vscodeTypes.Uri) {
    const posted: HostToPanelMessage[] = [];
    const noDisposable = { dispose() {} };
    const webviewPanel = {
        webview: {
            html: '',
            cspSource: '',
            asWebviewUri: (uri: vscodeTypes.Uri) => uri,
            onDidReceiveMessage: () => noDisposable,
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
    return { panel, posted, html: () => webviewPanel.webview.html };
}

test('a pinned terrain stays when programs change and debug launches reload the terrain', async () => {
    const files = makeWorkspace();
    const { panel, posted } = await openPanel(files.maze);

    panel.pinTerrain(await readTerrainFile(files.hardTerrain));
    await panel.sendTerrain(files.other);
    await panel.sendTerrain(files.maze, { force: true });

    assert.deepEqual(posted, [{ type: 'loadTerrain', terrain: 'HARD', source: { name: 'hard.ter', pinned: true } }]);
    assert.equal(panel.isTerrainPinned, true);
});

test('using the program\'s terrain again unpins and loads the current program\'s .ter file', async () => {
    const files = makeWorkspace();
    const { panel, posted } = await openPanel(files.maze);
    panel.pinTerrain(await readTerrainFile(files.hardTerrain));
    posted.length = 0;

    await panel.useAutomaticTerrain();
    await panel.sendTerrain(files.maze);

    // The second call finds the same terrain loaded, so only the unpin reloads it.
    assert.deepEqual(posted, [{ type: 'loadTerrain', terrain: 'MAZE', source: { name: 'maze.ter', pinned: false } }]);
    assert.equal(panel.isTerrainPinned, false);
});

test('a panel opened to load a terrain keeps it pinned and names it in the page', async () => {
    const files = makeWorkspace();
    const { panel, posted, html } = await openPanel(files.maze, files.hardTerrain);

    await panel.sendTerrain(files.maze, { force: true });

    assert.deepEqual(posted, []);
    assert.match(html(), /data-terrain="HARD"/);
    assert.match(html(), /data-terrain-source="\{&quot;name&quot;:&quot;hard.ter&quot;,&quot;pinned&quot;:true\}"/);
});

test('without a pin, the program\'s terrain reloads only when forced or changed', async () => {
    const files = makeWorkspace();
    const { panel, posted } = await openPanel(files.maze);

    await panel.sendTerrain(files.maze);
    await panel.sendTerrain(files.maze, { force: true });
    await panel.sendTerrain(files.other);

    assert.deepEqual(posted, [
        { type: 'loadTerrain', terrain: 'MAZE', source: { name: 'maze.ter', pinned: false } },
        { type: 'resetTerrain' },
    ]);
});
