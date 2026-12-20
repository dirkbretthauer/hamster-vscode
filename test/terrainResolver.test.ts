import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';
import type * as vscodeTypes from 'vscode';


const { resolveTerrain } = loadHostModule<typeof import('../src/terrainResolver.ts')>('src/terrainResolver.ts');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-terrain-resolver-'));
}

test('resolveTerrain prefers the .ter file with the same basename as the program', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'foo.ham'), '// program');
    fs.writeFileSync(path.join(dir, 'foo.ter'), 'EXACT MATCH');
    fs.writeFileSync(path.join(dir, 'other.ter'), 'SHOULD NOT BE USED');

    const result = await resolveTerrain(vscode.Uri.file(path.join(dir, 'foo.ham')));
    assert.equal(result?.content, 'EXACT MATCH');
    assert.equal(result?.uri.fsPath, path.join(dir, 'foo.ter'));
});

test('resolveTerrain falls back to the single .ter file in the folder', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'foo.ham'), '// program');
    fs.writeFileSync(path.join(dir, 'unrelated.ter'), 'UNAMBIGUOUS FALLBACK');

    const result = await resolveTerrain(vscode.Uri.file(path.join(dir, 'foo.ham')));
    assert.equal(result?.content, 'UNAMBIGUOUS FALLBACK');
    assert.equal(result?.uri.fsPath, path.join(dir, 'unrelated.ter'));
});

test('resolveTerrain returns undefined when multiple .ter files are ambiguous and none matches exactly', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'foo.ham'), '// program');
    fs.writeFileSync(path.join(dir, 'a.ter'), 'A');
    fs.writeFileSync(path.join(dir, 'b.ter'), 'B');

    const result = await resolveTerrain(vscode.Uri.file(path.join(dir, 'foo.ham')));
    assert.equal(result, undefined);
});

test('resolveTerrain returns undefined when no .ter file exists', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'foo.ham'), '// program');

    const result = await resolveTerrain(vscode.Uri.file(path.join(dir, 'foo.ham')));
    assert.equal(result, undefined);
});

test('resolveTerrain returns undefined when the program folder does not exist', async () => {
    const missingDir = path.join(makeTempDir(), 'does-not-exist');
    const result = await resolveTerrain(vscode.Uri.file(path.join(missingDir, 'foo.ham')));
    assert.equal(result, undefined);
});

test('resolveTerrain reads an open terrain document, including its unsaved edits', async t => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'foo.ham'), '// program');
    fs.writeFileSync(path.join(dir, 'foo.ter'), 'SAVED');
    const terrainUri = vscode.Uri.file(path.join(dir, 'foo.ter'));
    // The resolver reads only the document's URI and text.
    vscode.workspace.textDocuments = [{ uri: terrainUri, getText: () => 'UNSAVED' } as unknown as vscodeTypes.TextDocument];
    t.after(() => { vscode.workspace.textDocuments = []; });

    const result = await resolveTerrain(vscode.Uri.file(path.join(dir, 'foo.ham')));
    assert.equal(result?.content, 'UNSAVED');
});
