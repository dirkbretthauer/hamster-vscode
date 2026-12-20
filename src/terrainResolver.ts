import * as vscode from 'vscode';

/** A `.ter` file and the text the simulator loads from it. */
export interface TerrainFile {
    uri: vscode.Uri;
    content: string;
}

/**
 * Reads a `.ter` file, preferring an open document's text so unsaved edits,
 * such as those made in the terrain editor, are what the simulator shows.
 */
export async function readTerrainFile(uri: vscode.Uri): Promise<TerrainFile> {
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
    if (document) return { uri, content: document.getText() };
    const data = await vscode.workspace.fs.readFile(uri);
    return { uri, content: new TextDecoder('utf-8').decode(data) };
}

/**
 * Writes a `.ter` file. An open document gets the text as an edit and is then saved, so its
 * editors, such as the terrain editor, show the change and can undo it.
 */
export async function writeTerrainFile(uri: vscode.Uri, content: string): Promise<void> {
    const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
    if (!document) {
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
        return;
    }
    const edit = new vscode.WorkspaceEdit();
    const end = document.lineAt(document.lineCount - 1).range.end;
    edit.replace(uri, new vscode.Range(new vscode.Position(0, 0), end), content);
    if (!await vscode.workspace.applyEdit(edit) || !await document.save()) {
        throw new Error(`${terrainFileName(uri)} could not be written`);
    }
}

/**
 * Resolves the `.ter` terrain file associated with a `.ham` program file.
 *
 * Resolution policy (deterministic, same for normal runs and debug launches):
 * 1. Prefer the `.ter` file that shares the program's exact basename (e.g. `foo.ham` → `foo.ter`).
 * 2. Otherwise, if the program's folder contains exactly one `.ter` file, use that file.
 *    This avoids depending on directory-listing order when multiple candidates exist.
 * 3. Otherwise, no terrain is associated with the program (returns `undefined`), and callers
 *    should reset the simulator to its default terrain rather than keep a stale one.
 */
export async function resolveTerrain(hamUri: vscode.Uri): Promise<TerrainFile | undefined> {
    const dirUri = vscode.Uri.joinPath(hamUri, '..');
    const uriPath = hamUri.path;
    const lastSlash = uriPath.lastIndexOf('/');
    const fileName = uriPath.substring(lastSlash + 1);
    const baseName = fileName.endsWith('.ham') ? fileName.slice(0, -4) : fileName;

    try {
        return await readTerrainFile(vscode.Uri.joinPath(dirUri, baseName + '.ter'));
    } catch { /* no exact match, fall through to the unambiguous folder fallback */ }

    try {
        const entries = await vscode.workspace.fs.readDirectory(dirUri);
        const terEntries = entries.filter(([name]) => name.endsWith('.ter'));
        if (terEntries.length === 1) {
            return await readTerrainFile(vscode.Uri.joinPath(dirUri, terEntries[0][0]));
        }
    } catch { /* directory listing failed, e.g. folder doesn't exist */ }

    return undefined;
}

/** The file name of a terrain, as the simulator shows it. */
export function terrainFileName(uri: vscode.Uri): string {
    return uri.path.substring(uri.path.lastIndexOf('/') + 1);
}

/** A workspace `.ter` file as the terrain pickers list it. */
export interface TerrainListEntry {
    uri: vscode.Uri;
    /** The workspace-relative path. */
    label: string;
    isNextToProgram: boolean;
}

/** Lists the workspace's `.ter` files, those in the program's folder first, each group by path. */
export async function listTerrainFiles(programUri: vscode.Uri | undefined): Promise<TerrainListEntry[]> {
    const files = await vscode.workspace.findFiles('**/*.ter', '**/node_modules/**');
    const programFolder = programUri && vscode.Uri.joinPath(programUri, '..').toString();
    return files
        .map(uri => ({
            uri,
            label: vscode.workspace.asRelativePath(uri),
            isNextToProgram: vscode.Uri.joinPath(uri, '..').toString() === programFolder,
        }))
        .sort((a, b) => Number(b.isNextToProgram) - Number(a.isNextToProgram) || a.label.localeCompare(b.label));
}
