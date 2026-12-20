import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadHostModule } from '../scripts/test-helpers/loadHostModule.ts';
import vscode from '../scripts/test-helpers/mockVscode.ts';

const { resolveHamsterClassSources } = loadHostModule<typeof import('../src/hamsterClassResolver.ts')>('src/hamsterClassResolver.ts');

function makeTempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'hamster-class-resolver-'));
}

test('resolveHamsterClassSources finds nested standalone class programs only', async () => {
    const root = makeTempDir();
    const nested = path.join(root, 'helpers', 'nested');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'main.ham'), '/*object-oriented program*/ void main() {}');
    fs.writeFileSync(path.join(root, 'Helper.ham'), '/*class*/ class Helper {}');
    fs.writeFileSync(path.join(nested, 'More.ham'), '/*class*/ class More {}');
    fs.writeFileSync(path.join(nested, 'OtherProgram.ham'), 'void main() {}');
    fs.writeFileSync(path.join(root, 'node_modules', 'Ignored.ham'), '/*class*/ class Ignored {}');

    const sources = await resolveHamsterClassSources(vscode.Uri.file(path.join(root, 'main.ham')));

    assert.deepEqual(sources, [
        '/*class*/ class Helper {}',
        '/*class*/ class More {}',
    ]);
});