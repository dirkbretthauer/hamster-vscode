'use strict';
/**
 * Loads a TypeScript source file from `src/` as a CommonJS module for tests,
 * without going through the webpack/ts-loader production build. Keeps the
 * unit tests fast and independent of a full extension host.
 */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const repoRoot = path.resolve(__dirname, '..', '..');

function transpile(source, fileName) {
    return ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            esModuleInterop: true,
        },
        fileName,
    }).outputText;
}

// Lets a loaded module import sibling `src/*.ts` files by extensionless path, as webpack resolves them.
Module._extensions['.ts'] = (mod, fileName) => {
    mod._compile(transpile(fs.readFileSync(fileName, 'utf8'), fileName), fileName);
};

function loadTsModule(relativeSrcPath) {
    return require(path.resolve(repoRoot, relativeSrcPath));
}

module.exports = { loadTsModule, repoRoot };
