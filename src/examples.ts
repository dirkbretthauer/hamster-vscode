import * as vscode from 'vscode';
import { type Catalog, type Example, ExampleProgress, findExample, parseCatalog } from './exampleCatalog';

const EXAMPLES_FOLDER = 'examples';
const MANIFEST_FILE = 'manifest.json';
/** Folder in the learner's workspace that holds one subfolder per copied example. */
const COPY_ROOT_FOLDER = 'hamster-examples';

const OPEN_EXISTING = 'Open existing';
const OVERWRITE = 'Overwrite';

interface ExampleQuickPickItem extends vscode.QuickPickItem {
    exampleId?: string;
}

export interface ExampleContext {
    extensionUri: vscode.Uri;
    progress: ExampleProgress;
}

export function registerExampleCommands(context: vscode.ExtensionContext) {
    const examples: ExampleContext = {
        extensionUri: context.extensionUri,
        progress: new ExampleProgress(context.globalState),
    };
    let catalog: Promise<Catalog> | undefined;
    const loadCatalog = () => catalog ??= readCatalog(examples.extensionUri);

    context.subscriptions.push(
        vscode.commands.registerCommand('hamster.openExample', async (exampleId?: string) => {
            try {
                await openExampleCommand(examples, await loadCatalog(), exampleId);
            } catch (err) {
                vscode.window.showErrorMessage(`Hamster: Could not open the example: ${err}`);
            }
        }),
    );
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
    const items = buildQuickPickItems(catalog);
    if (items.length === 0) {
        vscode.window.showInformationMessage('Hamster: This version of the extension contains no examples.');
        return;
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Example to open in the Hamster simulator' });
    if (!picked?.exampleId) return;
    const placed = findExample(catalog, picked.exampleId);
    if (placed) await openExample(examples, placed.example);
}

/** One separator per level, followed by its examples in play order. */
function buildQuickPickItems(catalog: Catalog): ExampleQuickPickItem[] {
    return catalog.levels.flatMap(level => [
        { label: level.title, kind: vscode.QuickPickItemKind.Separator },
        ...level.examples.map(example => ({
            label: example.name,
            description: example.description,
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
