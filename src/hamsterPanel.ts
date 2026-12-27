import * as vscode from 'vscode';
import { buildSimulatorHtml } from './simulatorHtml';
import { createKeyedDebouncer, getNonce, getWebviewSimulatorScriptUri } from './utils';
import {
    type TerrainFile, listTerrainFiles, readTerrainFile, resolveTerrain, terrainFileName, writeTerrainFile,
} from './terrainResolver';
import { resolveHamsterClassSources } from './hamsterClassResolver';
import {
    type DebugHostToPanelMessage,
    type DebugPanelToHostMessage,
    type HostToPanelMessage,
    type PuzzleTask,
    type SimulatorCommand,
    type TerrainSource,
    isDebugMessage,
    isDebugPanelToHostMessage,
    isPanelToHostMessage,
} from './webviewProtocol';

/** Changes to the shown terrain's file closer together than this reload it once. */
const TERRAIN_FILE_CHANGE_DELAY_MS = 300;

export interface HamsterPanelOptions {
    initialTerrain?: TerrainFile;
    /** Pins `initialTerrain`, as when the panel opens to load a chosen `.ter` file. */
    pinInitialTerrain?: boolean;
    initialProgram?: string;
    initialClassSources?: string[];
    initialProgramUri?: vscode.Uri;
    initialTask?: PuzzleTask;
}

export class HamsterPanel {
    private disposables: vscode.Disposable[] = [];
    private _onDidDispose = new vscode.EventEmitter<void>();
    public readonly onDidDispose = this._onDidDispose.event;
    private _onDidReceiveDebugMessage = new vscode.EventEmitter<DebugPanelToHostMessage>();
    public readonly onDidReceiveDebugMessage = this._onDidReceiveDebugMessage.event;
    /** URI of the program currently loaded or being debugged, used to resolve the right editor to highlight. */
    private _programUri: vscode.Uri | undefined;
    private _programLoadVersion = 0;
    /**
     * The program and `.ter` text the simulator's territory was last loaded for.
     * Focusing the program again must not reload an unchanged file: that would
     * discard edits made in the simulator and stop a running program.
     */
    private _loadedTerrainKey: string | undefined;
    /** The `.ter` file the user loaded on purpose; while set, programs no longer pick the terrain. */
    private _pinnedTerrainUri: vscode.Uri | undefined;
    /** The program's `.ter` file last loaded while nothing was pinned; Save writes to it. */
    private _automaticTerrainUri: vscode.Uri | undefined;
    /** Whether the webview reports territory edits that no file has. */
    private _isTerrainEdited = false;
    /** Coalesces a burst of changes to the shown terrain's file into one reload. */
    private _terrainFileChanges = createKeyedDebouncer<void>(TERRAIN_FILE_CHANGE_DELAY_MS, () => {
        this.reloadChangedTerrain().catch(err => console.error('reloadChangedTerrain failed:', err));
    });
    /** Whether the question about reloading over unsaved simulator edits is showing. */
    private _isAskingToReload = false;
    /** The files of the terrain list last sent to the webview, by id: the only ones it may select. */
    private _terrainListUris = new Map<string, vscode.Uri>();
    private _terrainListVersion = 0;
    /** Editors that currently carry the step highlight decoration, so it can be cleared from all of them. */
    private _decoratedEditors = new Set<vscode.TextEditor>();
    private context: vscode.ExtensionContext;
    private panel: vscode.WebviewPanel;
    private options: HamsterPanelOptions;
    private constructor(
        context: vscode.ExtensionContext,
        panel: vscode.WebviewPanel,
        options: HamsterPanelOptions = {},
    ) {
        this.context = context;
        this.panel = panel;
        this.options = options;
        this._programUri = options.initialProgramUri;
        if (options.pinInitialTerrain) {
            this._pinnedTerrainUri = options.initialTerrain?.uri;
            this._loadedTerrainKey = terrainKey(undefined, options.initialTerrain);
        } else if (options.initialProgramUri) {
            this._loadedTerrainKey = terrainKey(options.initialProgramUri, options.initialTerrain);
            this._automaticTerrainUri = options.initialTerrain?.uri;
        }
        this.panel.webview.onDidReceiveMessage(
            msg => this.handleMessage(msg),
            null,
            this.disposables
        );

        const terrainWatcher = vscode.workspace.createFileSystemWatcher('**/*.ter');
        this.disposables.push(
            terrainWatcher,
            this._terrainFileChanges,
            terrainWatcher.onDidCreate(() => this.terrainFilesChanged()),
            terrainWatcher.onDidDelete(() => this.terrainFilesChanged()),
            terrainWatcher.onDidChange(uri => {
                if (this.isShownTerrain(uri)) this._terrainFileChanges.schedule('terrain', undefined);
            }),
            // Edits in an open document, such as the terrain editor's, before they are saved.
            vscode.workspace.onDidChangeTextDocument(event => {
                if (event.contentChanges.length > 0 && this.isShownTerrain(event.document.uri)) {
                    this._terrainFileChanges.schedule('terrain', undefined);
                }
            }),
        );

        this.panel.onDidDispose(() => {
            this.cleanUp();
            this._onDidDispose.fire();
        }, null, this.disposables);
    }

    static async create(
        context: vscode.ExtensionContext,
        options: HamsterPanelOptions = {},
    ): Promise<HamsterPanel> {
        const panel = vscode.window.createWebviewPanel(
            'hamsterSimulator',
            'Hamster Simulator',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview'),
                    vscode.Uri.joinPath(context.extensionUri, 'assets'),
                ],
            }
        );

        const instance = new HamsterPanel(context, panel, options);
        instance.panel.webview.html = instance.getHtmlContent();
        return instance;
    }

    reveal() {
        this.panel.reveal(vscode.ViewColumn.Beside);
    }

    async sendProgram(source: string, uri?: vscode.Uri) {
        const loadVersion = ++this._programLoadVersion;
        const classSources = uri ? await resolveHamsterClassSources(uri) : [];
        if (loadVersion !== this._programLoadVersion) return;
        this.setProgramUri(uri);
        this.post({ type: 'loadProgram', source, classSources });
    }

    /**
     * Records the URI of the program currently loaded or debugged, so step
     * highlighting always targets the matching editor. Switching to a
     * different program clears any highlight left on the previous one.
     */
    setProgramUri(uri: vscode.Uri | undefined) {
        if (this._programUri?.toString() === uri?.toString()) return;
        this._programUri = uri;
        this.clearHighlight();
        // The terrains next to the program head the list.
        this.refreshTerrainList();
    }

    /**
     * Loads the program's `.ter` file (or the default territory) unless a terrain is pinned or,
     * without `force`, the same terrain is already loaded unchanged.
     */
    async sendTerrain(hamUri: vscode.Uri, { force = false } = {}) {
        if (this._pinnedTerrainUri) return;
        const terrain = await resolveTerrain(hamUri);
        // The user may have pinned a terrain while this one was being read.
        if (this._pinnedTerrainUri) return;
        const key = terrainKey(hamUri, terrain);
        if (!force && key === this._loadedTerrainKey) return;
        this._loadedTerrainKey = key;
        this._automaticTerrainUri = terrain?.uri;
        if (terrain) {
            this.post({ type: 'loadTerrain', terrain: terrain.content, source: terrainSource(terrain, false) });
        } else {
            this.post({ type: 'resetTerrain' });
        }
    }

    /** Loads a terrain the user chose and keeps it while programs change. */
    pinTerrain(terrain: TerrainFile) {
        this._pinnedTerrainUri = terrain.uri;
        this._loadedTerrainKey = terrainKey(undefined, terrain);
        this.post({ type: 'loadTerrain', terrain: terrain.content, source: terrainSource(terrain, true) });
        this.refreshTerrainList();
    }

    /** Unpins the terrain, so the current program's `.ter` file (or the default territory) applies again. */
    async useAutomaticTerrain() {
        this._pinnedTerrainUri = undefined;
        if (this._programUri) {
            await this.sendTerrain(this._programUri, { force: true });
        } else {
            this._loadedTerrainKey = undefined;
            this.post({ type: 'resetTerrain' });
        }
        this.refreshTerrainList();
    }

    get isTerrainPinned() {
        return this._pinnedTerrainUri !== undefined;
    }

    /**
     * Asks before a terrain the user chose replaces territory edits that no file has.
     * Resolves to whether to go ahead.
     */
    async confirmDiscardTerrainEdits(): Promise<boolean> {
        if (!this._isTerrainEdited) return true;
        const discard = 'Discard Changes';
        const answer = await vscode.window.showWarningMessage(
            'The simulator\'s territory has changes that are not saved to a file. Discard them?',
            { modal: true }, discard);
        return answer === discard;
    }

    /** Asks the webview to save its territory; it refuses while a program runs or its territory can still be reset. */
    requestTerrainSave(saveAs: boolean) {
        this.post({ type: 'requestTerrainSave', saveAs });
    }

    /**
     * Writes the webview's territory to the file it came from, or with `saveAs` (or without a file)
     * to one the user picks. A file other than the program's own terrain is pinned afterwards.
     */
    private async saveTerrain(content: string, saveAs: boolean) {
        const currentUri = this._pinnedTerrainUri ?? this._automaticTerrainUri;
        const uri = saveAs || !currentUri ? await this.askTerrainSaveUri(currentUri) : currentUri;
        if (!uri) return;
        await writeTerrainFile(uri, content);
        const terrain = { uri, content };
        const isProgramTerrain = !this._pinnedTerrainUri && uri.toString() === this._automaticTerrainUri?.toString();
        if (isProgramTerrain) {
            // Focusing the program again must not reload the file just saved.
            if (this._programUri) this._loadedTerrainKey = terrainKey(this._programUri, terrain);
            this.post({ type: 'terrainSaved', source: terrainSource(terrain, false) });
            return;
        }
        this._pinnedTerrainUri = uri;
        this._loadedTerrainKey = terrainKey(undefined, terrain);
        this.post({ type: 'terrainSaved', source: terrainSource(terrain, true) });
        this.refreshTerrainList();
    }

    private async askTerrainSaveUri(currentUri: vscode.Uri | undefined) {
        const programUri = this._programUri;
        const defaultUri = currentUri ?? (programUri &&
            vscode.Uri.joinPath(programUri, '..', terrainFileName(programUri).replace(/\.ham$/, '') + '.ter'));
        return vscode.window.showSaveDialog({
            defaultUri,
            filters: { 'Hamster terrain': ['ter'] },
            saveLabel: 'Save Terrain',
        });
    }

    private isShownTerrain(uri: vscode.Uri) {
        return uri.toString() === (this._pinnedTerrainUri ?? this._automaticTerrainUri)?.toString();
    }

    private terrainFilesChanged() {
        this.refreshTerrainList();
        // A new or deleted file can change which file is the program's terrain, e.g. a second one
        // in the folder ends the single-file fallback.
        if (!this._pinnedTerrainUri) this._terrainFileChanges.schedule('terrain', undefined);
    }

    /**
     * Reloads the shown terrain after its file changed on disk or in an editor, or, while nothing is
     * pinned, after another file became the program's terrain. A deleted file leaves its terrain in
     * the simulator, and unsaved simulator edits are replaced only if the user agrees. The webview
     * holds the reload while a program runs.
     */
    private async reloadChangedTerrain() {
        const pinnedUri = this._pinnedTerrainUri;
        const programUri = this._programUri;
        let terrain: TerrainFile | undefined;
        if (pinnedUri) {
            terrain = await readTerrainFile(pinnedUri).catch(() => undefined);
        } else if (programUri) {
            terrain = await resolveTerrain(programUri);
        }
        if (!terrain || pinnedUri !== this._pinnedTerrainUri || programUri !== this._programUri) return;
        const key = terrainKey(pinnedUri ? undefined : programUri, terrain);
        // Also ignores the change events of the simulator's own Save.
        if (key === this._loadedTerrainKey) return;
        if (this._isTerrainEdited && !await this.askToReloadChangedTerrain(terrain)) return;
        this._loadedTerrainKey = key;
        if (!pinnedUri) this._automaticTerrainUri = terrain.uri;
        this.post({
            type: 'loadTerrain', terrain: terrain.content, source: terrainSource(terrain, !!pinnedUri), isFileChange: true,
        });
    }

    private async askToReloadChangedTerrain(terrain: TerrainFile) {
        // A later change asks again once this question is answered.
        if (this._isAskingToReload) return false;
        this._isAskingToReload = true;
        try {
            const reload = 'Reload';
            const answer = await vscode.window.showWarningMessage(
                `Hamster: ${terrainFileName(terrain.uri)} changed. Reload it in the simulator and discard the simulator's unsaved changes?`,
                reload);
            return answer === reload;
        } finally {
            this._isAskingToReload = false;
        }
    }

    /** Sends the terrain picker the workspace's `.ter` files and which one is pinned. */
    async sendTerrainList() {
        const version = ++this._terrainListVersion;
        const files = await listTerrainFiles(this._programUri);
        if (version !== this._terrainListVersion) return;
        const pinned = this._pinnedTerrainUri;
        // A pinned file outside the workspace, or one just deleted, must still show as selected.
        if (pinned && !files.some(file => file.uri.toString() === pinned.toString())) {
            const isDeleted = await vscode.workspace.fs.stat(pinned).then(() => false, () => true);
            if (version !== this._terrainListVersion) return;
            const label = vscode.workspace.asRelativePath(pinned) + (isDeleted ? ' (deleted)' : '');
            files.push({ uri: pinned, label, isNextToProgram: false });
        }
        this._terrainListUris = new Map(files.map(file => [file.uri.toString(), file.uri]));
        this.post({
            type: 'terrainList',
            items: files.map(({ uri, label, isNextToProgram }) => ({ id: uri.toString(), label, isNextToProgram })),
            selectedId: pinned?.toString() ?? null,
        });
    }

    private refreshTerrainList() {
        this.sendTerrainList().catch(err => console.error('sendTerrainList failed:', err));
    }

    /** Applies the terrain picker's choice; ids not in the list last sent are ignored. */
    private async selectTerrain(id: string | null) {
        const uri = id === null ? undefined : this._terrainListUris.get(id);
        // Both put the picker back on the terrain that is still loaded.
        if ((id !== null && !uri) || !await this.confirmDiscardTerrainEdits()) {
            this.refreshTerrainList();
            return;
        }
        // Choosing the program's terrain reloads it even when nothing is pinned, e.g. to drop a New territory.
        if (!uri) {
            await this.useAutomaticTerrain();
            return;
        }
        try {
            this.pinTerrain(await readTerrainFile(uri));
        } catch (error) {
            vscode.window.showErrorMessage(`Hamster: Could not load the terrain: ${error}`);
            // Puts the picker back on the terrain that is still loaded.
            this.refreshTerrainList();
        }
    }

    /** Shows the task of the active puzzle above the territory, or hides the panel with `undefined`. */
    sendTask(task: PuzzleTask | undefined) {
        this.post(task ? { type: 'showTask', ...task } : { type: 'clearTask' });
    }

    postCommand(command: SimulatorCommand) {
        this.post({ type: 'command', command });
    }

    async saveAllAndRunCommand(command: Extract<SimulatorCommand, 'compile' | 'run' | 'step'>) {
        const saved = await vscode.workspace.saveAll();
        if (!saved) {
            vscode.window.showInformationMessage('Hamster: Operation cancelled because workspace files were not saved.');
            return;
        }

        if (this._programUri) {
            const document = await vscode.workspace.openTextDocument(this._programUri);
            await this.sendProgram(document.getText(), this._programUri);
        }
        this.postCommand(command);
    }

    postDebug(msg: DebugHostToPanelMessage) {
        this.post(msg);
    }

    /** Sends a typed message to the simulator webview. */
    private post(msg: HostToPanelMessage) {
        this.panel.webview.postMessage(msg);
    }

    private handleMessage(msg: unknown) {
        if (!isPanelToHostMessage(msg)) {
            const kind = isDebugMessage(msg) ? 'debug message' : 'message';
            console.error(`Hamster: ignoring malformed ${kind} from simulator webview:`, msg);
            return;
        }
        if (isDebugPanelToHostMessage(msg)) {
            this._onDidReceiveDebugMessage.fire(msg);
            return;
        }
        switch (msg.type) {
            case 'commandRequest':
                this.saveAllAndRunCommand(msg.command).catch(error => {
                    vscode.window.showErrorMessage(`Hamster: Could not save files before running: ${error}`);
                });
                break;
            case 'error':
                vscode.window.showErrorMessage(`Hamster: ${msg.message}`);
                break;
            case 'info':
                vscode.window.showInformationMessage(`Hamster: ${msg.message}`);
                break;
            case 'highlightLine':
                this.highlightLine(msg.line);
                break;
            case 'clearHighlight':
                this.clearHighlight();
                break;
            case 'requestTerrainList':
                this.refreshTerrainList();
                break;
            case 'saveTerrain':
                this.saveTerrain(msg.content, msg.saveAs).catch(error => {
                    vscode.window.showErrorMessage(`Hamster: Could not save the terrain: ${error}`);
                });
                break;
            case 'terrainEdited':
                this._isTerrainEdited = msg.isEdited;
                break;
            case 'showSolution':
                // The command checks that this is the puzzle in the active editor.
                void vscode.commands.executeCommand('hamster.showPuzzleSolution', msg.puzzleId);
                break;
            case 'selectTerrain':
                this.selectTerrain(msg.id).catch(error => {
                    vscode.window.showErrorMessage(`Hamster: Could not load the terrain: ${error}`);
                });
                break;
        }
    }

    private findHamsterEditor(): vscode.TextEditor | undefined {
        if (this._programUri) {
            const programUriString = this._programUri.toString();
            return vscode.window.visibleTextEditors.find(e =>
                e.document.languageId === 'hamster' && e.document.uri.toString() === programUriString
            );
        }
        return vscode.window.visibleTextEditors.find(e => e.document.languageId === 'hamster');
    }

    private highlightLine(line: number) {
        const editor = this.findHamsterEditor();
        if (!editor) return;
        const range = new vscode.Range(line - 1, 0, line - 1, 1000);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        editor.setDecorations(stepHighlight, [{ range }]);
        this._decoratedEditors.add(editor);
    }

    /** Clears the step decoration from every editor it may have been applied to. */
    private clearHighlight() {
        this._decoratedEditors.forEach(editor => editor.setDecorations(stepHighlight, []));
        this._decoratedEditors.clear();
    }

    private getHtmlContent(): string {
        const webview = this.panel.webview;
        const assetsUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.context.extensionUri, 'assets')
        );
        const simulatorScriptUri = getWebviewSimulatorScriptUri(webview, this.context.extensionUri);
        const nonce = getNonce();
        return buildSimulatorHtml({
            cspSource: webview.cspSource,
            nonce,
            simulatorScriptUri: simulatorScriptUri.toString(),
            assetsUri: assetsUri.toString(),
            terrain: this.options.initialTerrain?.content ?? '',
            terrainSource: this.options.initialTerrain &&
                terrainSource(this.options.initialTerrain, !!this.options.pinInitialTerrain),
            program: this.options.initialProgram || '',
            classSources: this.options.initialClassSources || [],
            task: this.options.initialTask,
        });
    }

    dispose() {
        this.panel.dispose();
    }

    private cleanUp() {
        this.clearHighlight();
        while (this.disposables.length) {
            this.disposables.pop()?.dispose();
        }
    }
}

/** Identifies a loaded terrain: the program it was loaded for (none when pinned), its file and its text. */
function terrainKey(hamUri: vscode.Uri | undefined, terrain: TerrainFile | undefined): string {
    return (hamUri?.toString() ?? 'pinned') + '\n' + (terrain ? terrain.uri.toString() + '\n' + terrain.content : '');
}

function terrainSource(terrain: TerrainFile, pinned: boolean): TerrainSource {
    return { name: terrainFileName(terrain.uri), pinned };
}

/**
 * Decoration used to highlight the line currently being executed. Owned at
 * module scope (one decoration type shared by all panels); the extension
 * disposes it on deactivation via `stepHighlightDecorationType`.
 */
export const stepHighlightDecorationType = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    isWholeLine: true,
});
const stepHighlight = stepHighlightDecorationType;
