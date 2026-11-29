'use strict';
const vscode = require('../scripts/test-helpers/registerVscodeMock.cjs');

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { loadTsModule } = require('../scripts/test-helpers/loadTs.cjs');
const { TerrainEditorProvider } = loadTsModule('src/terrainEditor.ts');

const BLANK = '2\n1\n  \n';
const WALL = '2\n1\n# \n';
const CORN = '2\n1\n*1\n';

/**
 * Opens the terrain editor on a fake `.ter` document. `applyEdit` behaves like VS Code: it
 * resolves after the document changed and its change event fired, a tick later.
 */
async function openEditor(initialText) {
    const documentChanges = new vscode.EventEmitter();
    vscode.workspace.onDidChangeTextDocument = documentChanges.event;
    const document = {
        uri: vscode.Uri.file('/terrains/field.ter'),
        text: initialText,
        getText() { return this.text; },
        get lineCount() { return this.text.split('\n').length; },
        lineAt: () => ({ range: { end: new vscode.Position(0, 0) } }),
    };
    const changeDocument = (text, reason) => {
        document.text = text;
        documentChanges.fire({ document, contentChanges: [{ text }], reason });
    };
    vscode.workspace.applyEdit = async edit => {
        await Promise.resolve();
        changeDocument(edit.replacements[0].newText, undefined);
        return true;
    };

    const posted = [];
    let sendToHost = () => {};
    const noDisposable = { dispose() {} };
    const panel = {
        webview: {
            asWebviewUri: uri => uri,
            cspSource: '',
            onDidReceiveMessage(listener) {
                sendToHost = listener;
                return noDisposable;
            },
            postMessage(message) {
                posted.push(message.terrain);
            },
        },
        onDidDispose: () => noDisposable,
    };
    const provider = new TerrainEditorProvider({ extensionUri: vscode.Uri.file('/extension') });
    await provider.resolveCustomTextEditor(document, panel, {});
    const settle = () => new Promise(resolve => setImmediate(resolve));
    return { document, posted, changeDocument, settle, sendToHost: message => sendToHost(message) };
}

test('a rebuilt webview gets the current document, not the text it was opened with', async () => {
    const editor = await openEditor(BLANK);
    editor.sendToHost({ type: 'terrainChanged', content: WALL });
    await editor.settle();
    editor.sendToHost({ type: 'ready' });
    assert.deepEqual(editor.posted, [WALL]);
});

test('webview edits are not echoed back, but undo and redo always reach the webview', async () => {
    const editor = await openEditor(BLANK);
    editor.sendToHost({ type: 'terrainChanged', content: WALL });
    await editor.settle();
    assert.deepEqual(editor.posted, []);
    editor.changeDocument(BLANK, vscode.TextDocumentChangeReason.Undo);
    editor.changeDocument(WALL, vscode.TextDocumentChangeReason.Redo);
    assert.deepEqual(editor.posted, [BLANK, WALL]);
});

test('two quick strokes land in order without reloading the older one into the webview', async () => {
    const editor = await openEditor(BLANK);
    editor.sendToHost({ type: 'terrainChanged', content: WALL });
    editor.sendToHost({ type: 'terrainChanged', content: CORN });
    await editor.settle();
    await editor.settle();
    assert.equal(editor.document.getText(), CORN);
    assert.deepEqual(editor.posted, []);
});
