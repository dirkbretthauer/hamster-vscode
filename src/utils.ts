import * as vscode from 'vscode';

export function getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

/**
 * URI of the bundled simulator webview script (engine, runtime adapter,
 * debugger controller, renderer, and UI bootstrap) built from
 * `src/webview/simulator/index.ts` into `dist/webview/hamster-simulator.js`.
 * Loaded by `hamsterPanel.ts`'s webview via a `<script src>` tag.
 */
export function getWebviewSimulatorScriptUri(webview: vscode.Webview, extensionUri: vscode.Uri): vscode.Uri {
    return webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'hamster-simulator.js')
    );
}

/**
 * URI of the bundled terrain editor webview script (engine, renderer, and
 * UI bootstrap) built from `src/webview/terrainEditor/index.ts` into
 * `dist/webview/hamster-terrain-editor.js`. Loaded by `terrainEditor.ts`'s
 * webview via a `<script src>` tag.
 */
export function getWebviewTerrainEditorScriptUri(webview: vscode.Webview, extensionUri: vscode.Uri): vscode.Uri {
    return webview.asWebviewUri(
        vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'hamster-terrain-editor.js')
    );
}

/**
 * Runs `update` for a key once `delayMs` pass without another `schedule` for
 * that key, so a burst of edits to one document is handled once. Each key
 * waits on its own timer.
 */
export function createKeyedDebouncer<Value>(delayMs: number, update: (value: Value) => void) {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    return {
        schedule(key: string, value: Value): void {
            clearTimeout(timers.get(key));
            timers.set(key, setTimeout(() => {
                timers.delete(key);
                update(value);
            }, delayMs));
        },
        dispose(): void {
            timers.forEach(timer => clearTimeout(timer));
            timers.clear();
        },
    };
}
