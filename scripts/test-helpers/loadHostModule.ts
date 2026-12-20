/**
 * Loads an extension host module from `src/` for tests, without the webpack
 * build or a VS Code Extension Host. Host modules import their siblings
 * without an extension, as webpack resolves them, so they are transpiled to
 * CommonJS here instead of loaded natively. Their `require('vscode')` gets the
 * mock in `mockVscode.ts`; the test runner gives each test file its own
 * process, so neither hook leaks into other suites.
 */
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import vscodeMock from './mockVscode.ts';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const VSCODE_MOCK_ID = '\0hamster-vscode-mock';

/** The CommonJS loader internals this file patches; Node does not declare them. */
interface CommonJsLoader {
    _extensions: Record<string, (module: { _compile(code: string, fileName: string): void }, fileName: string) => void>;
    _resolveFilename: (request: string, ...rest: unknown[]) => string;
    _cache: Record<string, unknown>;
}
const loader = Module as unknown as CommonJsLoader;

function transpile(source: string, fileName: string) {
    return ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            esModuleInterop: true,
        },
        fileName,
    }).outputText;
}

loader._extensions['.ts'] = (module, fileName) => {
    module._compile(transpile(fs.readFileSync(fileName, 'utf8'), fileName), fileName);
};

const resolveFilename = loader._resolveFilename;
loader._resolveFilename = function (this: unknown, request, ...rest) {
    if (request === 'vscode') return VSCODE_MOCK_ID;
    return resolveFilename.call(this, request, ...rest);
};
loader._cache[VSCODE_MOCK_ID] = { id: VSCODE_MOCK_ID, filename: VSCODE_MOCK_ID, loaded: true, exports: vscodeMock };

const require = createRequire(import.meta.url);

/** Loads `src/...` relative to the repository root; `T` is `typeof import(...)` of the same file. */
export function loadHostModule<T>(relativeSrcPath: string): T {
    return require(path.resolve(repoRoot, relativeSrcPath)) as T;
}
