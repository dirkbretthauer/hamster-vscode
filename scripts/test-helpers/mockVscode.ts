/**
 * Minimal, filesystem-backed stand-in for the `vscode` module, covering only
 * the surface the tested host modules use (`Uri`, `workspace.fs`,
 * `workspace.saveAll`, `EventEmitter`, and the edit types). Tests replace
 * `workspace.applyEdit`/`onDidChangeTextDocument`/`findFiles` and
 * `window.createWebviewPanel`/`showSaveDialog`/`showWarningMessage` with fakes. Lets the host
 * modules be unit tested against a real temp directory without a full
 * Extension Host.
 */
import fs from 'node:fs';
import path from 'node:path';
import type * as vscodeTypes from 'vscode';

/** The mock's URIs carry only what the host modules read, so they stand in for real ones. */
function makeUri(fsPath: string): vscodeTypes.Uri {
    const uri = {
        fsPath,
        path: fsPath.split(path.sep).join('/'),
        toString() {
            return 'file://' + this.path;
        },
    };
    return uri as unknown as vscodeTypes.Uri;
}

const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 };

class EventEmitter<T> {
    listeners = new Set<(value: T) => void>();
    event = (listener: (value: T) => void) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value: T) {
        this.listeners.forEach(listener => listener(value));
    }
    dispose() {
        this.listeners.clear();
    }
}

class Position {
    line: number;
    character: number;
    constructor(line: number, character: number) {
        this.line = line;
        this.character = character;
    }
}

class Range {
    start: Position;
    end: Position;
    constructor(start: Position, end: Position) {
        this.start = start;
        this.end = end;
    }
}

class WorkspaceEdit {
    replacements: { uri: vscodeTypes.Uri; range: Range; newText: string }[] = [];
    replace(uri: vscodeTypes.Uri, range: Range, newText: string) {
        this.replacements.push({ uri, range, newText });
    }
}

class ThemeColor {
    id: string;
    constructor(id: string) {
        this.id = id;
    }
}

const vscode = {
    EventEmitter,
    QuickPickItemKind: { Separator: -1, Default: 0 },
    ThemeColor,
    ViewColumn: { Beside: -2 },
    Position,
    Range,
    WorkspaceEdit,
    TextDocumentChangeReason: { Undo: 1, Redo: 2 },
    window: {
        errors: [] as string[],
        showErrorMessage(message: string) {
            this.errors.push(message);
        },
        infos: [] as string[],
        showInformationMessage(message: string) {
            this.infos.push(message);
        },
        /** Replaced by tests that save files; the default cancels. */
        showSaveDialog: async (_options?: vscodeTypes.SaveDialogOptions): Promise<vscodeTypes.Uri | undefined> => undefined,
        /** Replaced by tests that pick from a list; the default cancels. */
        showQuickPick: async <T>(_items: readonly T[], _options?: unknown): Promise<T | undefined> => undefined,
        /** Replaced by tests that choose a folder; the default cancels. */
        showOpenDialog: async (_options?: vscodeTypes.OpenDialogOptions): Promise<vscodeTypes.Uri[] | undefined> => undefined,
        shownDocuments: [] as vscodeTypes.Uri[],
        async showTextDocument(uri: vscodeTypes.Uri) {
            this.shownDocuments.push(uri);
        },
        /** Replaced by tests that answer questions; the default dismisses them. */
        showWarningMessage: async (_message: string, ..._rest: unknown[]): Promise<string | undefined> => undefined,
        createTextEditorDecorationType: () => ({ dispose() {} }),
        /** Replaced by tests that open a webview panel. */
        createWebviewPanel: (): vscodeTypes.WebviewPanel => {
            throw new Error('createWebviewPanel is not mocked');
        },
    },
    FileType,
    commands: {
        /** Handlers by command id, so tests run the commands an extension registered. */
        registered: new Map<string, (...args: unknown[]) => unknown>(),
        executed: [] as string[],
        registerCommand(id: string, handler: (...args: unknown[]) => unknown) {
            this.registered.set(id, handler);
            return { dispose: () => this.registered.delete(id) };
        },
        async executeCommand(id: string) {
            this.executed.push(id);
        },
    },
    Uri: {
        file: (p: string) => makeUri(p),
        parse: (value: string) => makeUri(decodeURIComponent(new URL(value).pathname)),
        joinPath: (base: vscodeTypes.Uri, ...segments: string[]) => makeUri(path.join(base.fsPath, ...segments)),
    },
    workspace: {
        textDocuments: [] as vscodeTypes.TextDocument[],
        /** Replaced by tests that open a folder. */
        workspaceFolders: undefined as { uri: vscodeTypes.Uri }[] | undefined,
        /** Replaced by tests that edit documents. */
        applyEdit: async (_edit: WorkspaceEdit): Promise<boolean> => true,
        /** Replaced by tests that change documents. */
        onDidChangeTextDocument: new EventEmitter<vscodeTypes.TextDocumentChangeEvent>().event,
        /** Replaced by tests that list workspace files. */
        findFiles: async (): Promise<vscodeTypes.Uri[]> => [],
        asRelativePath: (uri: vscodeTypes.Uri) => uri.fsPath,
        /** Replaced by tests that change files on disk. */
        createFileSystemWatcher: () => ({
            onDidCreate: new EventEmitter<vscodeTypes.Uri>().event,
            onDidChange: new EventEmitter<vscodeTypes.Uri>().event,
            onDidDelete: new EventEmitter<vscodeTypes.Uri>().event,
            dispose() {},
        }),
        async saveAll() {
            return true;
        },
        fs: {
            async readFile(uri: vscodeTypes.Uri) {
                return new Uint8Array(fs.readFileSync(uri.fsPath));
            },
            async stat(uri: vscodeTypes.Uri) {
                const stats = fs.statSync(uri.fsPath);
                return { type: stats.isDirectory() ? FileType.Directory : FileType.File, size: stats.size };
            },
            async writeFile(uri: vscodeTypes.Uri, content: Uint8Array) {
                fs.writeFileSync(uri.fsPath, content);
            },
            async createDirectory(uri: vscodeTypes.Uri) {
                fs.mkdirSync(uri.fsPath, { recursive: true });
            },
            async readDirectory(uri: vscodeTypes.Uri): Promise<[string, number][]> {
                const entries = fs.readdirSync(uri.fsPath, { withFileTypes: true });
                return entries.map(entry => [
                    entry.name,
                    entry.isDirectory() ? FileType.Directory : FileType.File,
                ]);
            },
        },
    },
};

export default vscode;
