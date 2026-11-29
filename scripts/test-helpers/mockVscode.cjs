'use strict';
/**
 * Minimal, filesystem-backed stand-in for the `vscode` module, covering only
 * the surface the tested host modules use (`Uri.file`/`Uri.joinPath`,
 * `workspace.fs.readFile`/`readDirectory`, `workspace.saveAll`, and
 * `EventEmitter`). Lets them be unit tested against a real temp directory
 * without a full Extension Host.
 */
const fs = require('node:fs');
const path = require('node:path');

function makeUri(fsPath) {
    return {
        fsPath,
        path: fsPath.split(path.sep).join('/'),
        toString() {
            return 'file://' + this.path;
        },
    };
}

const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

class EventEmitter {
    listeners = new Set();
    event = listener => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value) {
        this.listeners.forEach(listener => listener(value));
    }
    dispose() {
        this.listeners.clear();
    }
}

const vscode = {
    EventEmitter,
    FileType,
    Uri: {
        file: p => makeUri(p),
        joinPath: (base, ...segments) => makeUri(path.join(base.fsPath, ...segments)),
    },
    workspace: {
        textDocuments: [],
        async saveAll() {
            return true;
        },
        fs: {
            async readFile(uri) {
                return new Uint8Array(fs.readFileSync(uri.fsPath));
            },
            async readDirectory(uri) {
                const entries = fs.readdirSync(uri.fsPath, { withFileTypes: true });
                return entries.map(entry => [
                    entry.name,
                    entry.isDirectory() ? FileType.Directory : FileType.File,
                ]);
            },
        },
    },
};

module.exports = vscode;
