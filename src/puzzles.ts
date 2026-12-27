import * as vscode from 'vscode';
import { type Catalog, type PlacedPuzzle, type Puzzle, PuzzleProgress, filesToCopy, findPuzzle, parseCatalog } from './puzzleCatalog';
import { firstHeading, parseMarkdown } from './webview/simulator/markdown';
import type { PuzzleTask } from './webviewProtocol';

const PUZZLES_FOLDER = 'puzzles';
const MANIFEST_FILE = 'manifest.json';
/** Folder in the learner's workspace that holds one subfolder per copied puzzle. */
const COPY_ROOT_FOLDER = 'hamster-puzzles';

const OPEN_EXISTING = 'Open existing';
const OVERWRITE = 'Overwrite';
const NEXT_PUZZLE = 'Next puzzle';
const OPEN_LIST = 'Open list';
const RESET = 'Reset';
const SHOW_SOLUTION = 'Lösung anzeigen';
/** Solutions open from the extension through this scheme, which makes them read-only and leaves the workspace untouched. */
const SOLUTION_SCHEME = 'hamster-solution';
const STATUS_BAR_PRIORITY = 100;

interface PuzzleQuickPickItem extends vscode.QuickPickItem {
    puzzleId?: string;
}

export interface PuzzleContext {
    extensionUri: vscode.Uri;
    progress: PuzzleProgress;
    /** Called after the learner's progress changed, so the status bar and context keys follow. */
    onProgressChanged: () => Promise<void>;
}

/**
 * Registers the puzzle commands. `onTaskChanged` is told the task of the puzzle in the active
 * program editor whenever it changes, and `undefined` when a program that is no puzzle is active.
 */
export function registerPuzzleCommands(
    context: vscode.ExtensionContext,
    onTaskChanged: (task: PuzzleTask | undefined) => void = () => {},
) {
    const progress = new PuzzleProgress(context.globalState);
    let catalog: Promise<Catalog> | undefined;
    const loadCatalog = () => catalog ??= readCatalog(context.extensionUri);
    let statusBar: vscode.StatusBarItem | undefined;
    let shownTaskId: string | undefined;

    /**
     * Reports the active puzzle's task. Moving focus to a webview or a file that is no program
     * leaves the task alone, so clicking the simulator does not hide it.
     */
    async function refreshTask(active: PlacedPuzzle | undefined) {
        const editor = vscode.window.activeTextEditor;
        if (editor?.document.languageId !== 'hamster') return;
        // Looking at a solution leaves the task of the puzzle it belongs to showing.
        if (editor.document.uri.scheme === SOLUTION_SCHEME) return;
        if (active?.puzzle.id === shownTaskId) return;
        shownTaskId = active?.puzzle.id;
        onTaskChanged(active ? await readTask(context.extensionUri, active.puzzle) : undefined);
    }

    /** Sets the editor-title context keys and, when asked, shows and updates the status bar item. */
    async function refreshUi(showStatusBar: boolean) {
        const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
        const activeId = activeUri ? progress.puzzleForUri(activeUri) : undefined;
        // Learners who never opened an puzzle cost no file read on editor changes.
        const loaded = showStatusBar || activeId !== undefined ? await loadCatalog() : undefined;
        const active = loaded && activeId ? findPuzzle(loaded, activeId) : undefined;
        await refreshTask(active);
        await vscode.commands.executeCommand('setContext', 'hamster.puzzleActive', active !== undefined);
        await vscode.commands.executeCommand('setContext', 'hamster.puzzleDone', active !== undefined && progress.isDone(active.puzzle.id));
        if (!loaded || !showStatusBar) return;
        const levelProgress = progress.levelProgress(loaded);
        if (!levelProgress) return;
        if (!statusBar) {
            statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, STATUS_BAR_PRIORITY);
            statusBar.command = 'hamster.nextPuzzle';
            context.subscriptions.push(statusBar);
        }
        statusBar.text = `$(mortar-board) Level ${levelProgress.levelNumber} · ${levelProgress.done}/${levelProgress.total}`;
        statusBar.tooltip = `${progress.currentPuzzle(loaded)?.puzzle.name ?? ''} - click for the next puzzle`;
        statusBar.show();
    }

    const puzzles: PuzzleContext = {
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

    registerCommand('hamster.openPuzzle', 'Could not open the puzzle', async puzzleId => {
        await openPuzzleCommand(puzzles, await loadCatalog(), typeof puzzleId === 'string' ? puzzleId : undefined);
    });
    registerCommand('hamster.nextPuzzle', 'Could not open the next puzzle', async () => {
        await openNextPuzzle(puzzles, await loadCatalog());
    });
    registerCommand('hamster.resetPuzzleProgress', 'Could not reset the progress', async () => {
        const choice = await vscode.window.showWarningMessage(
            'Reset your progress through the puzzles? Your copied files stay untouched.', { modal: true }, RESET);
        if (choice !== RESET) return;
        await progress.reset();
        await puzzles.onProgressChanged();
    });
    context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SOLUTION_SCHEME, {
        async provideTextDocumentContent(uri) {
            const placed = findPuzzle(await loadCatalog(), uri.path.split('/')[1] ?? '');
            if (!placed) throw new Error(`There is no solution at ${uri.path}`);
            return readText(vscode.Uri.joinPath(context.extensionUri, PUZZLES_FOLDER, placed.puzzle.folder, placed.puzzle.solution));
        },
    }));
    registerCommand('hamster.showPuzzleSolution', 'Could not show the solution', async requestedId => {
        const catalog = await loadCatalog();
        // A request from the simulator names the puzzle it shows. VS Code reports no active editor
        // while the simulator has focus, so that request is checked against the task shown, and
        // one for any other puzzle is stale.
        const placed = typeof requestedId === 'string'
            ? (requestedId === shownTaskId ? findPuzzle(catalog, requestedId) : undefined)
            : await activePuzzle(puzzles, catalog);
        if (!placed) return;
        const choice = await vscode.window.showWarningMessage(
            'Möchtest du die Lösung wirklich ansehen?', { modal: true }, SHOW_SOLUTION);
        if (choice !== SHOW_SOLUTION) return;
        const uri = vscode.Uri.parse(`${SOLUTION_SCHEME}:/${placed.puzzle.id}/${placed.puzzle.solution}`);
        const document = await vscode.languages.setTextDocumentLanguage(await vscode.workspace.openTextDocument(uri), 'hamster');
        await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true, preserveFocus: true });
    });
    registerCommand('hamster.markPuzzleDone', 'Could not mark the puzzle as done', async () => {
        const placed = await activePuzzle(puzzles, await loadCatalog());
        if (!placed) return;
        await progress.markDone(placed.puzzle.id);
        await puzzles.onProgressChanged();
        const choice = await vscode.window.showInformationMessage(`Hamster: "${placed.puzzle.name}" is done.`, NEXT_PUZZLE);
        if (choice === NEXT_PUZZLE) await vscode.commands.executeCommand('hamster.nextPuzzle');
    });
    registerCommand('hamster.markPuzzleNotDone', 'Could not mark the puzzle as not done', async () => {
        const placed = await activePuzzle(puzzles, await loadCatalog());
        if (!placed) return;
        await progress.markNotDone(placed.puzzle.id);
        await puzzles.onProgressChanged();
    });

    const refreshQuietly = (showStatusBar: boolean) =>
        refreshUi(showStatusBar).catch(err => console.error('puzzle status refresh failed:', err));
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => { void refreshQuietly(false); }));
    void refreshQuietly(progress.hasStarted());
}

/** The bundled puzzle open in the active editor; tells the learner when there is none. */
async function activePuzzle(puzzles: PuzzleContext, catalog: Catalog) {
    const uri = vscode.window.activeTextEditor?.document.uri.toString();
    const id = uri ? puzzles.progress.puzzleForUri(uri) : undefined;
    const placed = id ? findPuzzle(catalog, id) : undefined;
    if (!placed) vscode.window.showInformationMessage('Hamster: No bundled puzzle is active in the editor.');
    return placed;
}

async function openNextPuzzle(puzzles: PuzzleContext, catalog: Catalog) {
    const next = puzzles.progress.nextPuzzle(catalog);
    if (next) {
        await openPuzzle(puzzles, next.puzzle);
        return;
    }
    const choice = await vscode.window.showInformationMessage('Hamster: All puzzles are complete.', OPEN_LIST);
    if (choice === OPEN_LIST) await vscode.commands.executeCommand('hamster.openPuzzle');
}

async function readText(uri: vscode.Uri): Promise<string> {
    return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
}

/** The task text of `puzzle`, read from the extension; its title is the first heading, else the puzzle's name. */
async function readTask(extensionUri: vscode.Uri, puzzle: Puzzle): Promise<PuzzleTask> {
    const markdown = await readText(vscode.Uri.joinPath(extensionUri, PUZZLES_FOLDER, puzzle.folder, puzzle.task));
    return { puzzleId: puzzle.id, title: firstHeading(parseMarkdown(markdown)) ?? puzzle.name, markdown };
}

async function readCatalog(extensionUri: vscode.Uri): Promise<Catalog> {
    const data = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(extensionUri, PUZZLES_FOLDER, MANIFEST_FILE));
    return parseCatalog(JSON.parse(new TextDecoder('utf-8').decode(data)));
}

/** Opens `puzzleId` when given, otherwise the one the learner picks from the list. */
async function openPuzzleCommand(puzzles: PuzzleContext, catalog: Catalog, puzzleId: string | undefined) {
    if (typeof puzzleId === 'string') {
        const placed = findPuzzle(catalog, puzzleId);
        if (!placed) throw new Error(`There is no puzzle "${puzzleId}"`);
        await openPuzzle(puzzles, placed.puzzle);
        return;
    }
    const items = buildQuickPickItems(catalog, puzzles.progress);
    if (items.length === 0) {
        vscode.window.showInformationMessage('Hamster: This version of the extension contains no puzzles.');
        return;
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Puzzle to open in the Hamster simulator' });
    if (!picked?.puzzleId) return;
    const placed = findPuzzle(catalog, picked.puzzleId);
    if (placed) await openPuzzle(puzzles, placed.puzzle);
}

/** One separator per level, followed by its puzzles in play order, finished ones checked and the current one marked. */
function buildQuickPickItems(catalog: Catalog, progress: PuzzleProgress): PuzzleQuickPickItem[] {
    const currentId = progress.hasStarted() ? progress.currentPuzzle(catalog)?.puzzle.id : undefined;
    return catalog.levels.flatMap(level => [
        { label: level.title, kind: vscode.QuickPickItemKind.Separator },
        ...level.puzzles.map(puzzle => ({
            label: progress.isDone(puzzle.id) ? `$(check) ${puzzle.name}` : puzzle.name,
            description: [puzzle.description, puzzle.id === currentId ? 'current' : undefined].filter(Boolean).join(' · '),
            puzzleId: puzzle.id,
        })),
    ]);
}

/**
 * Copies the puzzle into the learner's workspace, opens its program and the simulator. Exported
 * so a later sidebar view opens puzzles the same way.
 */
export async function openPuzzle(puzzles: PuzzleContext, puzzle: Puzzle): Promise<void> {
    const destination = await pickDestination();
    if (!destination) return;
    const targetFolder = vscode.Uri.joinPath(destination, COPY_ROOT_FOLDER, puzzle.folder);
    const filesToWrite = await chooseFilesToWrite(targetFolder, puzzle, filesToCopy(puzzle));
    if (!filesToWrite) return;
    await copyFiles(puzzles.extensionUri, targetFolder, puzzle, filesToWrite);

    const programUri = vscode.Uri.joinPath(targetFolder, puzzle.start);
    await puzzles.progress.setCurrent(puzzle.id);
    await puzzles.progress.recordCopy(programUri.toString(), puzzle.id);
    await vscode.window.showTextDocument(programUri);
    await puzzles.onProgressChanged();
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
        openLabel: 'Copy puzzle here',
    });
    return picked?.[0];
}

/**
 * The files to write into `targetFolder`: all of them, or only the missing ones when the learner
 * keeps what is already there. `undefined` means the learner cancelled.
 */
async function chooseFilesToWrite(targetFolder: vscode.Uri, puzzle: Puzzle, files: string[]): Promise<string[] | undefined> {
    const existing = await filterExisting(targetFolder, files);
    if (existing.length === 0) return files;
    const choice = await vscode.window.showWarningMessage(
        `"${puzzle.name}" is already in your workspace (${existing.join(', ')}). Overwriting replaces your changes.`,
        { modal: true },
        OPEN_EXISTING,
        OVERWRITE,
    );
    if (choice === OVERWRITE) return files;
    if (choice === OPEN_EXISTING) return files.filter(file => !existing.includes(file));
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
async function copyFiles(extensionUri: vscode.Uri, targetFolder: vscode.Uri, puzzle: Puzzle, files: string[]) {
    const sourceFolder = vscode.Uri.joinPath(extensionUri, PUZZLES_FOLDER, puzzle.folder);
    const contents = await Promise.all(files.map(file => vscode.workspace.fs.readFile(vscode.Uri.joinPath(sourceFolder, file))));
    await vscode.workspace.fs.createDirectory(targetFolder);
    await Promise.all(files.map((file, index) => vscode.workspace.fs.writeFile(vscode.Uri.joinPath(targetFolder, file), contents[index])));
}
