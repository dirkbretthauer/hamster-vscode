import * as vscode from 'vscode';
import { HamsterPanel, type HamsterPanelOptions, stepHighlightDecorationType } from './hamsterPanel';
import { HamsterDiagnostics } from './diagnostics';
import { TerrainEditorProvider } from './terrainEditor';
import { HamsterDebugSession, HamsterDebugConfigurationProvider } from './hamsterDebugSession';
import { type TerrainFile, listTerrainFiles, readTerrainFile, resolveTerrain } from './terrainResolver';
import { resolveHamsterClassSources } from './hamsterClassResolver';
import { createKeyedDebouncer } from './utils';
import { registerPuzzleCommands } from './puzzles';
import type { PuzzleTask } from './webviewProtocol';

/** Edits closer together than this reparse a program and reload it in the simulator once. */
const DOCUMENT_CHANGE_DELAY_MS = 300;

let currentPanel: HamsterPanel | undefined;
let panelCreationPromise: Promise<HamsterPanel> | undefined;
let diagnostics: HamsterDiagnostics;
/** The task of the puzzle in the active program editor; a simulator opened later starts with it. */
let currentTask: PuzzleTask | undefined;

export function activate(context: vscode.ExtensionContext) {
    diagnostics = new HamsterDiagnostics();
    context.subscriptions.push(diagnostics);
    context.subscriptions.push(stepHighlightDecorationType);

    const documentChanges = createKeyedDebouncer<vscode.TextDocument>(DOCUMENT_CHANGE_DELAY_MS, document => {
        if (document.isClosed) return;
        diagnostics.update(document).catch(err => console.error('diagnostics update failed:', err));
        currentPanel?.sendProgram(document.getText(), document.uri)
            .catch(err => console.error('sendProgram failed:', err));
    });
    context.subscriptions.push(documentChanges);

    context.subscriptions.push(
        vscode.commands.registerCommand('hamster.openSimulator', async () => {
            const existed = !!currentPanel;
            try {
                const panel = await ensurePanel(context);
                if (existed) {
                    panel.reveal();
                }
            } catch (err) {
                vscode.window.showErrorMessage(`Failed to open Hamster simulator: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.compile', async () => {
            try {
                const panel = await ensurePanel(context);
                await panel.saveAllAndRunCommand('compile');
            } catch (err) {
                vscode.window.showErrorMessage(`Failed to open Hamster simulator: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.run', async () => {
            try {
                const panel = await ensurePanel(context);
                await panel.saveAllAndRunCommand('run');
            } catch (err) {
                vscode.window.showErrorMessage(`Failed to open Hamster simulator: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.step', async () => {
            try {
                const panel = await ensurePanel(context);
                await panel.saveAllAndRunCommand('step');
            } catch (err) {
                vscode.window.showErrorMessage(`Failed to open Hamster simulator: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.loadTerrainInSimulator', async (terrainUri?: vscode.Uri) => {
            try {
                await loadTerrainInSimulator(context, terrainUri);
            } catch (err) {
                vscode.window.showErrorMessage(`Hamster: Could not load the terrain: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.useAutomaticTerrain', async () => {
            if (!currentPanel?.isTerrainPinned) {
                vscode.window.showInformationMessage('Hamster: The simulator already uses the terrain that belongs to the program.');
                return;
            }
            try {
                if (!await currentPanel.confirmDiscardTerrainEdits()) return;
                await currentPanel.useAutomaticTerrain();
            } catch (err) {
                vscode.window.showErrorMessage(`Hamster: Could not load the program's terrain: ${err}`);
            }
        }),

        vscode.commands.registerCommand('hamster.saveTerrain', () => requestTerrainSave(false)),
        vscode.commands.registerCommand('hamster.saveTerrainAs', () => requestTerrainSave(true)),

        vscode.commands.registerCommand('hamster.stop', () => {
            currentPanel?.postCommand('stop');
        }),

        vscode.commands.registerCommand('hamster.reset', () => {
            currentPanel?.postCommand('reset');
        }),

        vscode.workspace.onDidChangeTextDocument(e => {
            if (e.document.languageId === 'hamster') documentChanges.schedule(e.document.uri.toString(), e.document);
        }),

        vscode.workspace.onDidOpenTextDocument(doc => {
            if (doc.languageId === 'hamster') {
                diagnostics.update(doc).catch(err => console.error('diagnostics update failed:', err));
            }
        }),

        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (!editor) return;
            if (editor.document.languageId === 'hamster') {
                diagnostics.update(editor.document).catch(err => console.error('diagnostics update failed:', err));
                if (currentPanel) {
                    currentPanel.sendProgram(editor.document.getText(), editor.document.uri)
                        .catch(err => console.error('sendProgram failed:', err));
                    currentPanel.sendTerrain(editor.document.uri).catch(err => console.error('sendTerrain failed:', err));
                }
            }
        }),
    );

    registerPuzzleCommands(context, task => {
        currentTask = task;
        currentPanel?.sendTask(task);
    });

    // Register custom editor for .ter files
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            TerrainEditorProvider.viewType,
            new TerrainEditorProvider(context),
        )
    );

    // Register Hamster debugger
    context.subscriptions.push(
        vscode.debug.registerDebugConfigurationProvider('hamster', new HamsterDebugConfigurationProvider()),
        vscode.debug.registerDebugAdapterDescriptorFactory('hamster', {
            createDebugAdapterDescriptor: () => {
                const session = new HamsterDebugSession({
                    ensurePanel: () => ensurePanel(context),
                });
                return new vscode.DebugAdapterInlineImplementation(session);
            },
        }),
    );

    // Run diagnostics on already-open .ham files
    Promise.all(
        vscode.workspace.textDocuments
            .filter(doc => doc.languageId === 'hamster')
            .map(doc => diagnostics.update(doc))
    ).catch(err => console.error('initial diagnostics failed:', err));
}

/**
 * Loads a `.ter` file into the simulator and pins it there. Without a URI (from the Command
 * Palette), asks for one of the workspace's terrain files.
 */
async function loadTerrainInSimulator(context: vscode.ExtensionContext, terrainUri: vscode.Uri | undefined) {
    const uri = terrainUri ?? await pickTerrainFile();
    if (!uri) return;
    const terrain = await readTerrainFile(uri);
    if (!currentPanel && !panelCreationPromise) {
        await ensurePanel(context, terrain);
        return;
    }
    const panel = await ensurePanel(context);
    if (!await panel.confirmDiscardTerrainEdits()) return;
    panel.pinTerrain(terrain);
    panel.reveal();
}

/** Saves the simulator's territory; the simulator decides whether it may, as for its Save buttons. */
function requestTerrainSave(saveAs: boolean) {
    if (!currentPanel) {
        vscode.window.showInformationMessage('Hamster: Open the simulator to save its terrain.');
        return;
    }
    currentPanel.requestTerrainSave(saveAs);
}

/** Asks for one of the workspace's `.ter` files, those next to the active program first. */
async function pickTerrainFile(): Promise<vscode.Uri | undefined> {
    const editor = vscode.window.activeTextEditor;
    const programUri = editor?.document.languageId === 'hamster' ? editor.document.uri : undefined;
    const files = await listTerrainFiles(programUri);
    if (files.length === 0) {
        vscode.window.showInformationMessage('Hamster: The workspace contains no .ter terrain files.');
        return undefined;
    }
    const items = files.map(({ uri, label, isNextToProgram }) => ({
        uri, label, description: isNextToProgram ? 'next to the program' : undefined,
    }));
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Terrain to load into the Hamster simulator' });
    return picked?.uri;
}

/** Opens the simulator for the active program, with `pinnedTerrain` in place of the program's terrain if given. */
async function createPanel(context: vscode.ExtensionContext, pinnedTerrain?: TerrainFile): Promise<HamsterPanel> {
    const options: HamsterPanelOptions = { initialTask: currentTask };
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.languageId === 'hamster') {
        options.initialProgram = editor.document.getText();
        options.initialProgramUri = editor.document.uri;
        options.initialClassSources = await resolveHamsterClassSources(editor.document.uri);
        if (!pinnedTerrain) options.initialTerrain = await resolveTerrain(editor.document.uri);
    }
    if (pinnedTerrain) {
        options.initialTerrain = pinnedTerrain;
        options.pinInitialTerrain = true;
    }
    return HamsterPanel.create(context, options);
}

// Serializes panel creation so concurrent commands share a single in-flight
// creation and never spawn more than one webview panel.
function ensurePanel(context: vscode.ExtensionContext, pinnedTerrain?: TerrainFile): Promise<HamsterPanel> {
    if (currentPanel) {
        const editor = vscode.window.activeTextEditor;
        if (editor && editor.document.languageId === 'hamster') {
            currentPanel.sendProgram(editor.document.getText(), editor.document.uri)
                .catch(err => console.error('sendProgram failed:', err));
            currentPanel.sendTerrain(editor.document.uri).catch(err => console.error('sendTerrain failed:', err));
        }
        return Promise.resolve(currentPanel);
    }
    if (!panelCreationPromise) {
        panelCreationPromise = createPanel(context, pinnedTerrain)
            .then(panel => {
                currentPanel = panel;
                panel.onDidDispose(() => { currentPanel = undefined; });
                return panel;
            })
            .finally(() => { panelCreationPromise = undefined; });
    }
    return panelCreationPromise;
}

export function deactivate() {}
