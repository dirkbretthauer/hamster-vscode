import * as vscode from 'vscode';
import { type Catalog, type Example, ExampleProgress, findExample, parseCatalog } from './exampleCatalog';

const EXAMPLES_FOLDER = 'examples';
const MANIFEST_FILE = 'manifest.json';
/** Folder in the learner's workspace that holds one subfolder per copied example. */
const COPY_ROOT_FOLDER = 'hamster-examples';

const OPEN_EXISTING = 'Open existing';
const OVERWRITE = 'Overwrite';
const NEXT_EXAMPLE = 'Next example';
const OPEN_LIST = 'Open list';
const RESET = 'Reset';
const STATUS_BAR_PRIORITY = 100;

interface ExampleQuickPickItem extends vscode.QuickPickItem {
    exampleId?: string;
}

export interface ExampleContext {
    extensionUri: vscode.Uri;
    progress: ExampleProgress;
    /** Called after the learner's progress changed, so the status bar and context keys follow. */
    onProgressChanged: () => Promise<void>;
}

export function registerExampleCommands(context: vscode.ExtensionContext) {
    const progress = new ExampleProgress(context.globalState);
    let catalog: Promise<Catalog> | undefined;
    const loadCatalog = () => catalog ??= readCatalog(context.extensionUri);
    let statusBar: vscode.StatusBarItem | undefined;

    /** Sets the editor-title context keys and, when asked, shows and updates the status bar item. */
    async function refreshUi(showStatusBar: boolean) {
        const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
        const activeId = activeUri ? progress.exampleForUri(activeUri) : undefined;
        // Learners who never opened an example cost no file read on editor changes.
        const loaded = showStatusBar || activeId !== undefined ? await loadCatalog() : undefined;
        const active = loaded && activeId ? findExample(loaded, activeId) : undefined;
        await vscode.commands.executeCommand('setContext', 'hamster.exampleActive', active !== undefined);
        await vscode.commands.executeCommand('setContext', 'hamster.exampleDone', active !== undefined && progress.isDone(active.example.id));
        if (!loaded || !showStatusBar) return;
        const levelProgress = progress.levelProgress(loaded);
        if (!levelProgress) return;
        if (!statusBar) {
            statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, STATUS_BAR_PRIORITY);
            statusBar.command = 'hamster.nextExample';
            context.subscriptions.push(statusBar);
        }
        statusBar.text = `$(mortar-board) Level ${levelProgress.levelNumber} · ${levelProgress.done}/${levelProgress.total}`;
        statusBar.tooltip = `${progress.currentExample(loaded)?.example.name ?? ''} - click for the next example`;
        statusBar.show();
    }

    const examples: ExampleContext = {
        extensionUri: context.extensionUri,
        progress,
        onProgressChanged: () => refreshUi(true),
    };

    function registerCommand(id: string, failure: string, handler: (...args: unknown[]) => Promise<void>) {
        context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
            try {
                await handler(...args);
            } catch (err) {
                vscode.window.showErrorMessage(`Hamster: ${failure}: ${err}`);
            }
        }));
    }

    registerCommand('hamster.openExample', 'Could not open the example', async exampleId => {
        await openExampleCommand(examples, await loadCatalog(), typeof exampleId === 'string' ? exampleId : undefined);
    });
    registerCommand('hamster.nextExample', 'Could not open the next example', async () => {
        await openNextExample(examples, await loadCatalog());
    });
    registerCommand('hamster.resetExampleProgress', 'Could not reset the progress', async () => {
        const choice = await vscode.window.showWarningMessage(
            'Reset your progress through the examples? Your copied files stay untouched.', { modal: true }, RESET);
        if (choice !== RESET) return;
        await progress.reset();
        await examples.onProgressChanged();
    });
    registerCommand('hamster.markExampleDone', 'Could not mark the example as done', async () => {
        const placed = await activeExample(examples, await loadCatalog());
        if (!placed) return;
        await progress.markDone(placed.example.id);
        await examples.onProgressChanged();
        const choice = await vscode.window.showInformationMessage(`Hamster: "${placed.example.name}" is done.`, NEXT_EXAMPLE);
        if (choice === NEXT_EXAMPLE) await vscode.commands.executeCommand('hamster.nextExample');
    });
    registerCommand('hamster.markExampleNotDone', 'Could not mark the example as not done', async () => {
        const placed = await activeExample(examples, await loadCatalog());
        if (!placed) return;
        await progress.markNotDone(placed.example.id);
        await examples.onProgressChanged();
    });

    const refreshQuietly = (showStatusBar: boolean) =>
        refreshUi(showStatusBar).catch(err => console.error('example status refresh failed:', err));
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => { void refreshQuietly(false); }));
    void refreshQuietly(progress.hasStarted());
}

/** The bundled example open in the active editor; tells the learner when there is none. */
async function activeExample(examples: ExampleContext, catalog: Catalog) {
    const uri = vscode.window.activeTextEditor?.document.uri.toString();
    const id = uri ? examples.progress.exampleForUri(uri) : undefined;
    const placed = id ? findExample(catalog, id) : undefined;
    if (!placed) vscode.window.showInformationMessage('Hamster: No bundled example is active in the editor.');
    return placed;
}

async function openNextExample(examples: ExampleContext, catalog: Catalog) {
    const next = examples.progress.nextExample(catalog);
    if (next) {
        await openExample(examples, next.example);
        return;
    }
    const choice = await vscode.window.showInformationMessage('Hamster: All examples are complete.', OPEN_LIST);
    if (choice === OPEN_LIST) await vscode.commands.executeCommand('hamster.openExample');
}

async function readCatalog(extensionUri: vscode.Uri): Promise<Catalog> {
    const data = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extensionUri, EXAMPLES_FOLDER, MANIFEST_FILE));
    return parseCatalog(JSON.parse(new TextDecoder('utf-8').decode(data)));
}

/** Opens `exampleId` when given, otherwise the one the learner picks from the list. */
async function openExampleCommand(examples: ExampleContext, catalog: Catalog, exampleId: string | undefined) {
    if (typeof exampleId === 'string') {
        const placed = findExample(catalog, exampleId);
        if (!placed) throw new Error(`There is no example "${exampleId}"`);
        await openExample(examples, placed.example);
        return;
    }
    const items = buildQuickPickItems(catalog, examples.progress);
    if (items.length === 0) {
        vscode.window.showInformationMessage('Hamster: This version of the extension contains no examples.');
        return;
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Example to open in the Hamster simulator' });
    if (!picked?.exampleId) return;
    const placed = findExample(catalog, picked.exampleId);
    if (placed) await openExample(examples, placed.example);
}

/** One separator per level, followed by its examples in play order, finished ones checked and the current one marked. */
function buildQuickPickItems(catalog: Catalog, progress: ExampleProgress): ExampleQuickPickItem[] {
    const currentId = progress.hasStarted() ? progress.currentExample(catalog)?.example.id : undefined;
    return catalog.levels.flatMap(level => [
        { label: level.title, kind: vscode.QuickPickItemKind.Separator },
        ...level.examples.map(example => ({
            label: progress.isDone(example.id) ? `$(check) ${example.name}` : example.name,
            description: [example.description, example.id === currentId ? 'current' : undefined].filter(Boolean).join(' · '),
            exampleId: example.id,
        })),
    ]);
}

/**
 * Copies the example into the learner's workspace, opens its program and the simulator. Exported
 * so a later sidebar view opens examples the same way.
 */
export async function openExample(examples: ExampleContext, example: Example): Promise<void> {
    const destination = await pickDestination();
    if (!destination) return;
    const targetFolder = vscode.Uri.joinPath(destination, COPY_ROOT_FOLDER, example.folder);
    const filesToWrite = await chooseFilesToWrite(targetFolder, example);
    if (!filesToWrite) return;
    await copyFiles(examples.extensionUri, targetFolder, example, filesToWrite);

    const programUri = vscode.Uri.joinPath(targetFolder, example.files[0]);
    await examples.progress.setCurrent(example.id);
    await examples.progress.recordCopy(programUri.toString(), example.id);
    await vscode.window.showTextDocument(programUri);
    await examples.onProgressChanged();
    await vscode.commands.executeCommand('hamster.openSimulator');
}

/** The first workspace folder, or one the learner chooses when no folder is open. */
async function pickDestination(): Promise<vscode.Uri | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder) return folder.uri;
    const picked = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Copy example here',
    });
    return picked?.[0];
}

/**
 * The files to write into `targetFolder`: all of them, or only the missing ones when the learner
 * keeps what is already there. `undefined` means the learner cancelled.
 */
async function chooseFilesToWrite(targetFolder: vscode.Uri, example: Example): Promise<string[] | undefined> {
    const existing = await filterExisting(targetFolder, example.files);
    if (existing.length === 0) return example.files;
    const choice = await vscode.window.showWarningMessage(
        `"${example.name}" is already in your workspace (${existing.join(', ')}). Overwriting replaces your changes.`,
        { modal: true },
        OPEN_EXISTING,
        OVERWRITE,
    );
    if (choice === OVERWRITE) return example.files;
    if (choice === OPEN_EXISTING) return example.files.filter(file => !existing.includes(file));
    return undefined;
}

async function filterExisting(folder: vscode.Uri, files: string[]): Promise<string[]> {
    const found = await Promise.all(files.map(async file => {
        try {
            await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, file));
            return true;
        } catch {
            return false;
        }
    }));
    return files.filter((_, index) => found[index]);
}

/** Reads every source first, so a missing file fails before anything is written. */
async function copyFiles(extensionUri: vscode.Uri, targetFolder: vscode.Uri, example: Example, files: string[]) {
    const sourceFolder = vscode.Uri.joinPath(extensionUri, EXAMPLES_FOLDER, example.folder);
    const contents = await Promise.all(files.map(file => vscode.workspace.fs.readFile(vscode.Uri.joinPath(sourceFolder, file))));
    await vscode.workspace.fs.createDirectory(targetFolder);
    await Promise.all(files.map((file, index) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(targetFolder, file), contents[index])));
}
