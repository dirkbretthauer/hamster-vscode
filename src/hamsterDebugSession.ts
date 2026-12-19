import * as vscode from 'vscode';
import type { DebugProtocol } from '@vscode/debugprotocol';
import {
    collectExecutableLines,
    findExecutableLineAtOrAfter,
    parseProgram,
} from '../lang/hamster-parser.ts';
import type { HamsterPanel } from './hamsterPanel';
import { resolveTerrain } from './terrainResolver';
import { resolveHamsterClassSources } from './hamsterClassResolver';
import type { DebugHostToPanelMessage, DebugPanelToHostMessage } from './webviewProtocol';

/** The DAP thread a request targets; thread 1 (main) when the client omits it. */
function threadIdOf(args: { threadId?: number } | undefined): number {
    const threadId = args?.threadId;
    return typeof threadId === 'number' && threadId > 0 ? threadId : 1;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The launch configuration fields this adapter reads; see `contributes.debuggers` in package.json. */
interface HamsterLaunchArguments extends DebugProtocol.LaunchRequestArguments {
    program?: string;
    stopOnEntry?: boolean;
}

/** Distributes `Omit` across a union so each member keeps only its own extra fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A request the panel answers, before the adapter assigns its request id. */
type PanelRequest = DistributiveOmit<Extract<DebugHostToPanelMessage, { requestId: number }>, 'requestId'>;
type PanelReply = Extract<DebugPanelToHostMessage, { requestId: number }>;
/** The panel answers each request with a message of the same type. */
type ReplyTo<Request extends PanelRequest> = Extract<PanelReply, { type: Request['type'] }>;

interface PendingRequest {
    type: PanelRequest['type'];
    resolve: (reply: PanelReply) => void;
    reject: (reason: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

export interface DebugSessionDeps {
    ensurePanel: () => Promise<HamsterPanel>;
}

/**
 * Inline VS Code debug adapter for Hamster (.ham) programs.
 *
 * The runner itself lives inside the simulator webview.  This adapter
 * translates Debug Adapter Protocol (DAP) requests into `dbg:*`
 * messages posted to the webview, and translates `dbg:*` events from
 * the webview back into DAP events/responses.
 */
export class HamsterDebugSession implements vscode.DebugAdapter {
    private readonly _emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
    public readonly onDidSendMessage = this._emitter.event;

    private _seq = 1;
    private _nextRequestId = 1;
    private _pending = new Map<number, PendingRequest>();
    private _panel: HamsterPanel | undefined;
    private _panelListener: vscode.Disposable | undefined;
    private _panelDisposeListener: vscode.Disposable | undefined;
    private _terminated = false;
    private _stopOnEntry = true;
    private _breakpointsBySource = new Map<string, number[]>();
    private _breakpointQueue: Promise<void> = Promise.resolve();
    private _programPath: string | undefined;
    private _programSource: string | undefined;

    private readonly deps: DebugSessionDeps;

    constructor(deps: DebugSessionDeps) {
        this.deps = deps;
    }

    // ── vscode.DebugAdapter ─────────────────────────────────────────────────
    handleMessage(message: vscode.DebugProtocolMessage): void {
        // VS Code passes DAP messages through untyped; only requests need an answer.
        const protocolMessage = message as DebugProtocol.ProtocolMessage;
        if (protocolMessage?.type !== 'request') return;
        const request = protocolMessage as DebugProtocol.Request;
        this.dispatchRequest(request).catch(error => {
            this.sendErrorResponse(request, errorMessage(error));
        });
    }

    dispose(): void {
        this._panelListener?.dispose();
        this._panelDisposeListener?.dispose();
        this.rejectAllPending(new Error('Debug session disposed.'));
        this._emitter.dispose();
    }

    private rejectAllPending(reason: Error): void {
        this._pending.forEach(p => {
            clearTimeout(p.timer);
            p.reject(reason);
        });
        this._pending.clear();
    }

    // ── DAP helpers ─────────────────────────────────────────────────────────
    private send(message: DistributiveOmit<DebugProtocol.Response | DebugProtocol.Event, 'seq'>): void {
        this._emitter.fire({ ...message, seq: this._seq++ });
    }

    /** Answers `request`; the type argument names the DAP response, which types its body. */
    private sendResponse<Response extends DebugProtocol.Response>(
        request: DebugProtocol.Request,
        body?: Response['body'],
    ): void {
        this.send({
            type: 'response',
            request_seq: request.seq,
            success: true,
            command: request.command,
            body,
        });
    }

    private sendErrorResponse(request: DebugProtocol.Request, message: string): void {
        const body: DebugProtocol.ErrorResponse['body'] = { error: { id: 1, format: message, showUser: true } };
        this.send({
            type: 'response',
            request_seq: request.seq,
            success: false,
            command: request.command,
            message,
            body,
        });
    }

    /** Sends a DAP event; the type argument names the event, which types its body. */
    private sendEvent<Event extends DebugProtocol.Event>(event: Event['event'], body?: Event['body']): void {
        this.send({ type: 'event', event, body });
    }

    private terminate(): void {
        if (this._terminated) return;
        this._terminated = true;
        this.sendEvent<DebugProtocol.TerminatedEvent>('terminated');
    }

    // ── Panel bridge ────────────────────────────────────────────────────────
    private toPanel(msg: DebugHostToPanelMessage): void {
        if (!this._panel) return;
        this._panel.postDebug(msg);
    }

    private requestFromPanel<Request extends PanelRequest>(message: Request, timeoutMs = 5000): Promise<ReplyTo<Request>> {
        const requestId = this._nextRequestId++;
        return new Promise<ReplyTo<Request>>((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this._pending.has(requestId)) {
                    this._pending.delete(requestId);
                    reject(new Error(`Timeout waiting for ${message.type}`));
                }
            }, timeoutMs);
            this._pending.set(requestId, {
                type: message.type,
                // handlePanelMessage only resolves a reply whose type matches the request.
                resolve: reply => resolve(reply as ReplyTo<Request>),
                reject,
                timer,
            });
            this.toPanel({ ...message, requestId } as DebugHostToPanelMessage);
        });
    }

    private handlePanelMessage = (msg: DebugPanelToHostMessage): void => {
        switch (msg.type) {
            case 'dbg:stopped':
                this.sendEvent<DebugProtocol.StoppedEvent>('stopped', {
                    reason: msg.reason || 'step',
                    threadId: msg.threadId,
                    // Execution is cooperative: only one hamster is ever
                    // mid-action, so stopping really does stop them all.
                    allThreadsStopped: true,
                    text: msg.text,
                });
                return;
            case 'dbg:threadStarted':
                this.sendEvent<DebugProtocol.ThreadEvent>('thread', { reason: 'started', threadId: msg.threadId });
                return;
            case 'dbg:threadExited':
                this.sendEvent<DebugProtocol.ThreadEvent>('thread', { reason: 'exited', threadId: msg.threadId });
                return;
            case 'dbg:terminated':
                this.terminate();
                return;
            case 'dbg:output':
                this.sendEvent<DebugProtocol.OutputEvent>('output', {
                    category: msg.category || 'stdout',
                    output: msg.output,
                });
                return;
            case 'dbg:threads':
            case 'dbg:stackTrace':
            case 'dbg:scopes':
            case 'dbg:variables':
            case 'dbg:evaluate': {
                const pending = this._pending.get(msg.requestId);
                if (!pending) return;
                this._pending.delete(msg.requestId);
                clearTimeout(pending.timer);
                if (pending.type === msg.type) {
                    pending.resolve(msg);
                } else {
                    pending.reject(new Error(`Expected a ${pending.type} reply, got ${msg.type}`));
                }
                return;
            }
        }
    };

    // ── DAP dispatch ────────────────────────────────────────────────────────
    // DAP requests are not a discriminated union, so each case names its request type.
    private async dispatchRequest(request: DebugProtocol.Request): Promise<void> {
        switch (request.command) {
            case 'initialize':
                this.sendResponse<DebugProtocol.InitializeResponse>(request, {
                    supportsConfigurationDoneRequest: true,
                    supportsEvaluateForHovers: true,
                    supportsTerminateRequest: true,
                    supportsRestartRequest: false,
                    supportsSetVariable: false,
                    supportsBreakpointLocationsRequest: false,
                });
                this.sendEvent<DebugProtocol.InitializedEvent>('initialized');
                return;

            case 'launch':
                await this.handleLaunch(request as DebugProtocol.LaunchRequest);
                return;

            case 'configurationDone':
                this.sendResponse<DebugProtocol.ConfigurationDoneResponse>(request);
                return;

            case 'setBreakpoints':
                await this.enqueueSetBreakpoints(request as DebugProtocol.SetBreakpointsRequest);
                return;

            case 'threads':
                await this.handleThreads(request as DebugProtocol.ThreadsRequest);
                return;

            case 'stackTrace':
                await this.handleStackTrace(request as DebugProtocol.StackTraceRequest);
                return;

            case 'scopes':
                await this.handleScopes(request as DebugProtocol.ScopesRequest);
                return;

            case 'variables':
                await this.handleVariables(request as DebugProtocol.VariablesRequest);
                return;

            case 'continue':
                this.sendResponse<DebugProtocol.ContinueResponse>(request, { allThreadsContinued: true });
                this.toPanel({ type: 'dbg:continue' });
                return;

            case 'next':
                this.sendResponse<DebugProtocol.NextResponse>(request);
                this.toPanel({ type: 'dbg:next', threadId: threadIdOf((request as DebugProtocol.NextRequest).arguments) });
                return;

            case 'stepIn':
                this.sendResponse<DebugProtocol.StepInResponse>(request);
                this.toPanel({ type: 'dbg:stepIn', threadId: threadIdOf((request as DebugProtocol.StepInRequest).arguments) });
                return;

            case 'stepOut':
                this.sendResponse<DebugProtocol.StepOutResponse>(request);
                this.toPanel({ type: 'dbg:stepOut', threadId: threadIdOf((request as DebugProtocol.StepOutRequest).arguments) });
                return;

            case 'pause':
                this.sendResponse<DebugProtocol.PauseResponse>(request);
                this.toPanel({ type: 'dbg:pause' });
                return;

            case 'evaluate':
                await this.handleEvaluate(request as DebugProtocol.EvaluateRequest);
                return;

            case 'disconnect':
            case 'terminate':
                this.toPanel({ type: 'dbg:disconnect' });
                this.sendResponse(request);
                this.terminate();
                return;

            default:
                this.sendErrorResponse(request, `Unsupported DAP command: ${request.command}`);
        }
    }

    /** Fails the launch request and ends the session. */
    private failLaunch(request: DebugProtocol.LaunchRequest, message: string): void {
        this.sendErrorResponse(request, message);
        this.sendEvent<DebugProtocol.TerminatedEvent>('terminated');
    }

    private async handleLaunch(request: DebugProtocol.LaunchRequest): Promise<void> {
        const args: HamsterLaunchArguments = request.arguments || {};
        const programPath = args.program;
        if (!programPath) {
            this.failLaunch(request, 'Missing "program" in launch configuration.');
            return;
        }
        this._programPath = programPath;
        this._stopOnEntry = args.stopOnEntry !== false;

        try {
            if (!await vscode.workspace.saveAll()) {
                this.failLaunch(request, 'Debug launch cancelled because files were not saved.');
                return;
            }
        } catch (error) {
            this.failLaunch(request, `Cannot save workspace files: ${errorMessage(error)}`);
            return;
        }

        let source: string;
        const fileUri = vscode.Uri.file(programPath);
        try {
            source = await this.loadSource(programPath);
        } catch (error) {
            this.failLaunch(request, `Cannot read program "${programPath}": ${errorMessage(error)}`);
            return;
        }
        this._programSource = source;
        const classSources = await resolveHamsterClassSources(fileUri);

        // Resolve the matching terrain file (.ter) next to the .ham file, if any.
        const terrain = await resolveTerrain(fileUri);

        // Ensure the simulator panel exists and wire up the message bridge.
        try {
            this._panel = await this.deps.ensurePanel();
        } catch (error) {
            this.failLaunch(request, `Cannot open Hamster simulator: ${errorMessage(error)}`);
            return;
        }
        this._panelListener = this._panel.onDidReceiveDebugMessage(this.handlePanelMessage);
        this._panelDisposeListener = this._panel.onDidDispose(() => {
            this.rejectAllPending(new Error('Hamster simulator panel closed.'));
            this.terminate();
        });
        this._panel.reveal();
        this._panel.setProgramUri(fileUri);

        if (terrain) {
            this._panel.sendTerrainContent(terrain);
        } else {
            this._panel.resetTerrain();
        }

        // Collect breakpoints already registered for this source (if any).
        const bps = this._breakpointsBySource.get(this.normalizePath(programPath)) || [];

        this.sendResponse<DebugProtocol.LaunchResponse>(request);
        this.toPanel({
            type: 'dbg:launch',
            source,
            classSources,
            stopOnEntry: this._stopOnEntry,
            breakpoints: bps,
        });
    }

    private enqueueSetBreakpoints(request: DebugProtocol.SetBreakpointsRequest): Promise<void> {
        const operation = this._breakpointQueue.then(() => this.handleSetBreakpoints(request));
        // Keep the queue usable after a failed request; dispatchRequest still observes the failure.
        this._breakpointQueue = operation.then(() => undefined, () => undefined);
        return operation;
    }

    private async handleSetBreakpoints(request: DebugProtocol.SetBreakpointsRequest): Promise<void> {
        const args = request.arguments || {};
        const sourcePath = args.source?.path;
        const inputBps = args.breakpoints || [];
        const requestedLines = inputBps.map(b => b.line | 0);
        let executableLines: number[] = [];
        let verificationError: string | undefined;

        if (!sourcePath) {
            verificationError = 'Breakpoint source has no file path.';
        } else {
            try {
                const normalizedSourcePath = this.normalizePath(sourcePath);
                const isRunningProgram = this._programPath &&
                    normalizedSourcePath === this.normalizePath(this._programPath);
                const source = isRunningProgram && this._programSource !== undefined
                    ? this._programSource
                    : await this.loadSource(sourcePath, normalizedSourcePath);
                const ast = parseProgram(source);
                executableLines = collectExecutableLines(ast);
                if (executableLines.length === 0) {
                    verificationError = 'The program contains no executable statements.';
                }
            } catch (error) {
                verificationError = `Cannot verify breakpoints: ${errorMessage(error)}`;
            }
        }

        const breakpoints = requestedLines.map((requestedLine): DebugProtocol.Breakpoint => {
            if (requestedLine <= 0) {
                return {
                    verified: false,
                    line: requestedLine,
                    message: 'Breakpoint line must be positive.',
                };
            }
            if (verificationError) {
                return { verified: false, line: requestedLine, message: verificationError };
            }
            const line = findExecutableLineAtOrAfter(requestedLine, executableLines);
            if (line === null) {
                return {
                    verified: false,
                    line: requestedLine,
                    message: `No executable statement at or after line ${requestedLine}.`,
                };
            }
            return {
                verified: true,
                line,
                message: line === requestedLine
                    ? undefined
                    : `Breakpoint moved from line ${requestedLine} to executable line ${line}.`,
            };
        });
        const lines = [...new Set(
            breakpoints
                .filter(breakpoint => breakpoint.verified)
                // Every verified breakpoint has the line it moved to.
                .map(breakpoint => breakpoint.line!)
        )];
        const shouldUpdateActiveBreakpoints = inputBps.length === 0 || !verificationError;
        if (sourcePath && shouldUpdateActiveBreakpoints) {
            this._breakpointsBySource.set(this.normalizePath(sourcePath), lines);
        }
        // Forward to the webview if this matches the program we're debugging.
        if (shouldUpdateActiveBreakpoints && this._programPath && sourcePath &&
            this.normalizePath(sourcePath) === this.normalizePath(this._programPath)) {
            this.toPanel({ type: 'dbg:setBreakpoints', lines });
        }
        this.sendResponse<DebugProtocol.SetBreakpointsResponse>(request, {
            breakpoints,
        });
    }

    /**
     * Loads source text for a `.ham` file, preferring the matching open
     * `TextDocument` (so unsaved edits are honored) and falling back to disk.
     * Used by both launch and breakpoint verification so they always agree
     * on the executed/verified source.
     */
    private async loadSource(
        sourcePath: string,
        normalizedSourcePath: string = this.normalizePath(sourcePath)
    ): Promise<string> {
        const openDocument = vscode.workspace.textDocuments.find(document =>
            this.normalizePath(document.uri.fsPath) === normalizedSourcePath
        );
        if (openDocument) {
            return openDocument.getText();
        }
        const data = await vscode.workspace.fs.readFile(vscode.Uri.file(sourcePath));
        return new TextDecoder('utf-8').decode(data);
    }

    private async handleThreads(request: DebugProtocol.ThreadsRequest): Promise<void> {
        try {
            const reply = await this.requestFromPanel({ type: 'dbg:threads' });
            const threads = reply.threads.map((thread): DebugProtocol.Thread => ({
                id: thread.id,
                // Surfacing why a hamster is stopped is the whole point of
                // listing blocked threads, so it goes in the visible name.
                name: thread.detail ? `${thread.name} (${thread.detail})` : thread.name,
            }));
            this.sendResponse<DebugProtocol.ThreadsResponse>(request, {
                threads: threads.length > 0 ? threads : [{ id: 1, name: 'main' }],
            });
        } catch (error) {
            this.sendErrorResponse(request, errorMessage(error));
        }
    }

    private async handleStackTrace(request: DebugProtocol.StackTraceRequest): Promise<void> {
        try {
            const reply = await this.requestFromPanel({
                type: 'dbg:stackTrace', threadId: threadIdOf(request.arguments),
            });
            const sourcePath = this._programPath;
            const source: DebugProtocol.Source | undefined = sourcePath
                ? { name: sourcePath.split(/[\\/]/).pop(), path: sourcePath }
                : undefined;
            const stackFrames = reply.frames.map(({ id, name, line, column }): DebugProtocol.StackFrame => ({
                id, name, line, column, source,
            }));
            this.sendResponse<DebugProtocol.StackTraceResponse>(request, { stackFrames, totalFrames: stackFrames.length });
        } catch (error) {
            this.sendErrorResponse(request, errorMessage(error));
        }
    }

    private async handleScopes(request: DebugProtocol.ScopesRequest): Promise<void> {
        try {
            const frameId = request.arguments?.frameId | 0;
            const reply = await this.requestFromPanel({ type: 'dbg:scopes', frameId });
            this.sendResponse<DebugProtocol.ScopesResponse>(request, { scopes: reply.scopes });
        } catch (error) {
            this.sendErrorResponse(request, errorMessage(error));
        }
    }

    private async handleVariables(request: DebugProtocol.VariablesRequest): Promise<void> {
        try {
            const variablesReference = request.arguments?.variablesReference | 0;
            const reply = await this.requestFromPanel({ type: 'dbg:variables', variablesReference });
            this.sendResponse<DebugProtocol.VariablesResponse>(request, { variables: reply.variables });
        } catch (error) {
            this.sendErrorResponse(request, errorMessage(error));
        }
    }

    private async handleEvaluate(request: DebugProtocol.EvaluateRequest): Promise<void> {
        try {
            const expression = String(request.arguments?.expression ?? '');
            const frameId = request.arguments?.frameId;
            const reply = await this.requestFromPanel({ type: 'dbg:evaluate', expression, frameId });
            if (reply.error) {
                throw new Error(reply.error);
            }
            this.sendResponse<DebugProtocol.EvaluateResponse>(request, { result: reply.result ?? '', variablesReference: 0 });
        } catch (error) {
            this.sendErrorResponse(request, errorMessage(error));
        }
    }

    // ── Misc helpers ────────────────────────────────────────────────────────
    private normalizePath(p: string): string {
        return p.replace(/\\/g, '/').toLowerCase();
    }
}

/**
 * Debug configuration provider — fills in defaults when the user
 * presses F5 without a launch.json (or with an empty entry).
 */
export class HamsterDebugConfigurationProvider implements vscode.DebugConfigurationProvider {
    resolveDebugConfiguration(
        _folder: vscode.WorkspaceFolder | undefined,
        config: vscode.DebugConfiguration,
        _token?: vscode.CancellationToken,
    ): vscode.ProviderResult<vscode.DebugConfiguration> {
        if (!config.type && !config.request && !config.name) {
            const editor = vscode.window.activeTextEditor;
            if (editor && editor.document.languageId === 'hamster') {
                config.type = 'hamster';
                config.name = 'Run Hamster Program';
                config.request = 'launch';
                config.program = editor.document.uri.fsPath;
                config.stopOnEntry = true;
            }
        }
        if (!config.program) {
            const editor = vscode.window.activeTextEditor;
            if (editor && editor.document.languageId === 'hamster') {
                config.program = editor.document.uri.fsPath;
            }
        }
        if (!config.program) {
            return vscode.window.showInformationMessage('Cannot find a Hamster program to debug.').then(() => undefined);
        }
        return config;
    }
}
