/**
 * The one global the webview scripts read: VS Code provides `acquireVsCodeApi`.
 * `Outgoing` is the message union the webview may post to the extension host.
 */
interface VsCodeApi<Outgoing> {
    postMessage(message: Outgoing): void;
    getState(): unknown;
    setState(state: unknown): void;
}

declare global {
    var acquireVsCodeApi: <Outgoing>() => VsCodeApi<Outgoing>;
}

export type { VsCodeApi };
