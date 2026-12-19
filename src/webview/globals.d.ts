/** The one global the webview scripts read: VS Code provides `acquireVsCodeApi`. */
interface VsCodeApi {
    postMessage(message: unknown): void;
    getState(): unknown;
    setState(state: unknown): void;
}

declare global {
    var acquireVsCodeApi: () => VsCodeApi;
}

export type { VsCodeApi };
