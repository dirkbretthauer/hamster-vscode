/**
 * Shared message protocols exchanged across the extension host / webview
 * boundaries (simulator panel, debug adapter bridge, terrain editor).
 *
 * Every message a webview sends to the extension host is untrusted input:
 * a compromised or buggy webview could post arbitrary JSON. The type guards
 * below narrow `unknown` payloads before any field is read, so malformed or
 * unknown messages are rejected instead of silently mutating editor state.
 *
 * The other direction is validated too: the webviews check what the host
 * posts before acting on it, so the two sides cannot drift apart silently.
 */
import type { DebugProtocol } from '@vscode/debugprotocol';

export type SimulatorCommand = 'compile' | 'run' | 'step' | 'stop' | 'reset';

const SIMULATOR_COMMANDS: readonly SimulatorCommand[] = ['compile', 'run', 'step', 'stop', 'reset'];

// ── Extension host → simulator webview ──────────────────────────────────────

export type DebugHostToPanelMessage =
    | { type: 'dbg:launch'; source: string; classSources: string[]; stopOnEntry: boolean; breakpoints: number[] }
    | { type: 'dbg:setBreakpoints'; lines: number[] }
    | { type: 'dbg:continue' }
    // Stepping advances the thread the user has selected; `frameId` and
    // `variablesReference` already encode their thread, so those need no id.
    | { type: 'dbg:next'; threadId: number }
    | { type: 'dbg:stepIn'; threadId: number }
    | { type: 'dbg:stepOut'; threadId: number }
    | { type: 'dbg:pause' }
    | { type: 'dbg:stackTrace'; requestId: number; threadId: number }
    | { type: 'dbg:threads'; requestId: number }
    | { type: 'dbg:scopes'; requestId: number; frameId: number }
    | { type: 'dbg:variables'; requestId: number; variablesReference: number }
    | { type: 'dbg:evaluate'; requestId: number; expression: string; frameId: number | undefined }
    | { type: 'dbg:disconnect' };

/** One live hamster thread, as reported to the debugger's thread list. */
export interface DebugThreadInfo {
    id: number;
    name: string;
    status: string;
    /** What the thread is waiting for, when it is not runnable. */
    detail?: string;
}

/** Where the simulator's terrain came from, shown next to the terrain tools. */
export interface TerrainSource {
    /** The `.ter` file name. */
    name: string;
    /** Pinned terrains stay when the program changes; others follow the program's `.ter` file. */
    pinned: boolean;
}

/** A `.ter` file the simulator's terrain picker offers. */
export interface TerrainListItem {
    /** Opaque to the webview; the host accepts only ids from the list it sent last. */
    id: string;
    /** The workspace-relative path. */
    label: string;
    isNextToProgram: boolean;
}

/** The task of the puzzle whose program is open: what the simulator shows above the territory. */
export interface PuzzleTask {
    puzzleId: string;
    title: string;
    /** Markdown, rendered by the webview as inert text. */
    markdown: string;
}

export type HostToPanelMessage =
    | { type: 'loadProgram'; source: string; classSources: string[] }
    /**
     * `isFileChange` marks a reload because the terrain's file changed, not because the user chose a
     * terrain; the webview holds it until a running program ends.
     */
    | { type: 'loadTerrain'; terrain: string; source: TerrainSource; isFileChange?: boolean }
    /** `selectedId` is the pinned terrain's id, or null while the program's terrain applies. */
    | { type: 'terrainList'; items: TerrainListItem[]; selectedId: string | null }
    /** Asks the webview to save its territory, as its Save buttons do; it may refuse while a program has run. */
    | { type: 'requestTerrainSave'; saveAs: boolean }
    /** The territory was written to `source`'s file, so it has no unsaved edits. */
    | { type: 'terrainSaved'; source: TerrainSource }
    | { type: 'resetTerrain' }
    | ({ type: 'showTask' } & PuzzleTask)
    | { type: 'clearTask' }
    | { type: 'command'; command: SimulatorCommand }
    | DebugHostToPanelMessage;

// ── Simulator webview → extension host ──────────────────────────────────────

/** A stack frame as the webview reports it; the debug adapter adds its source. */
export type DebugStackFrame = Pick<DebugProtocol.StackFrame, 'id' | 'name' | 'line' | 'column'>;
export type DebugScope = Pick<DebugProtocol.Scope, 'name' | 'variablesReference' | 'expensive'>;
export type DebugVariable = Pick<DebugProtocol.Variable, 'name' | 'value' | 'variablesReference'>;

export type DebugPanelToHostMessage =
    | { type: 'dbg:stopped'; reason: string; threadId: number; line?: number; column?: number; text?: string }
    /** The whole program ended — never a single thread. */
    | { type: 'dbg:terminated' }
    | { type: 'dbg:threadStarted'; threadId: number; name: string }
    | { type: 'dbg:threadExited'; threadId: number }
    | { type: 'dbg:threads'; requestId: number; threads: DebugThreadInfo[] }
    | { type: 'dbg:output'; category?: string; output: string; threadId?: number }
    | { type: 'dbg:stackTrace'; requestId: number; threadId: number; frames: DebugStackFrame[] }
    | { type: 'dbg:scopes'; requestId: number; scopes: DebugScope[] }
    | { type: 'dbg:variables'; requestId: number; variables: DebugVariable[] }
    | { type: 'dbg:evaluate'; requestId: number; result?: string; error?: string };

export type PanelToHostMessage =
    | { type: 'error'; message: string }
    | { type: 'info'; message: string }
    | { type: 'commandRequest'; command: Extract<SimulatorCommand, 'compile' | 'run' | 'step'> }
    | { type: 'highlightLine'; line: number }
    | { type: 'clearHighlight' }
    | { type: 'requestTerrainList' }
    /** Pins the terrain with this id from the last `terrainList`, or with null goes back to the program's terrain. */
    | { type: 'selectTerrain'; id: string | null }
    /** The territory as `.ter` text; without `saveAs`, for the file it came from. */
    | { type: 'saveTerrain'; content: string; saveAs: boolean }
    /** Whether the territory has edits made in the simulator that no file has. */
    | { type: 'terrainEdited'; isEdited: boolean }
    /** The learner asks to see the solution of the puzzle whose task the panel shows. */
    | { type: 'showSolution'; puzzleId: string }
    | DebugPanelToHostMessage;

const DEBUG_MESSAGE_PREFIX = 'dbg:';

// ── Validation ──────────────────────────────────────────────────────────────

type MessageFields = Record<string, unknown>;

/**
 * One validator per message type. The mapped type makes a message type without a
 * validator a compile error, so the guards cannot fall behind the unions above.
 */
type MessageValidators<Message extends { type: string }> = {
    readonly [Type in Message['type']]: (message: MessageFields) => boolean;
};

function isRecord(value: unknown): value is MessageFields {
    return typeof value === 'object' && value !== null;
}

function createMessageGuard<Message extends { type: string }>(validators: MessageValidators<Message>) {
    return (value: unknown): value is Message => {
        if (!isRecord(value) || typeof value.type !== 'string') return false;
        // `hasOwn` keeps inherited names such as `__proto__` or `toString` from counting as types.
        if (!Object.hasOwn(validators, value.type)) return false;
        return validators[value.type as Message['type']](value);
    };
}

const isNumber = (value: unknown): value is number => typeof value === 'number';
const isString = (value: unknown): value is string => typeof value === 'string';
const isOptional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const isArrayOf = (value: unknown, check: (element: unknown) => boolean) => Array.isArray(value) && value.every(check);
const always = () => true;

/** Narrows a raw webview payload to a `dbg:*` message without validating its extra fields. */
export function isDebugMessage(value: unknown): value is { type: string } & MessageFields {
    return isRecord(value) && typeof value.type === 'string' && value.type.startsWith(DEBUG_MESSAGE_PREFIX);
}

/** Splits a validated simulator message into the debug adapter's share and the panel's. */
export function isDebugPanelToHostMessage(message: PanelToHostMessage): message is DebugPanelToHostMessage {
    return message.type.startsWith(DEBUG_MESSAGE_PREFIX);
}

function isDebugThreadInfo(value: unknown): value is DebugThreadInfo {
    return isRecord(value) && isNumber(value.id) && isString(value.name) && isString(value.status) &&
        isOptional(value.detail, isString);
}

function isDebugStackFrame(value: unknown): value is DebugStackFrame {
    return isRecord(value) && isNumber(value.id) && isString(value.name) && isNumber(value.line) &&
        isNumber(value.column);
}

function isDebugScope(value: unknown): value is DebugScope {
    return isRecord(value) && isString(value.name) && isNumber(value.variablesReference) &&
        typeof value.expensive === 'boolean';
}

function isDebugVariable(value: unknown): value is DebugVariable {
    return isRecord(value) && isString(value.name) && isString(value.value) && isNumber(value.variablesReference);
}

function isTerrainSource(value: unknown): value is TerrainSource {
    return isRecord(value) && isString(value.name) && typeof value.pinned === 'boolean';
}

function isTerrainListItem(value: unknown): value is TerrainListItem {
    return isRecord(value) && isString(value.id) && isString(value.label) && typeof value.isNextToProgram === 'boolean';
}

const hasThreadId = (message: MessageFields) => isNumber(message.threadId);
const hasRequestId = (message: MessageFields) => isNumber(message.requestId);

/** Validates a message the simulator webview posts to the extension host. */
export const isPanelToHostMessage = createMessageGuard<PanelToHostMessage>({
    'error': message => isString(message.message),
    'info': message => isString(message.message),
    'commandRequest': message => message.command === 'compile' || message.command === 'run' || message.command === 'step',
    'highlightLine': message => isNumber(message.line),
    'clearHighlight': always,
    'requestTerrainList': always,
    'selectTerrain': message => message.id === null || isString(message.id),
    'saveTerrain': message => isString(message.content) && typeof message.saveAs === 'boolean',
    'terrainEdited': message => typeof message.isEdited === 'boolean',
    'showSolution': message => isString(message.puzzleId),
    'dbg:stopped': message => isString(message.reason) && hasThreadId(message) &&
        isOptional(message.line, isNumber) && isOptional(message.column, isNumber) && isOptional(message.text, isString),
    'dbg:terminated': always,
    'dbg:threadStarted': message => hasThreadId(message) && isString(message.name),
    'dbg:threadExited': hasThreadId,
    'dbg:threads': message => hasRequestId(message) && isArrayOf(message.threads, isDebugThreadInfo),
    'dbg:output': message => isString(message.output) && isOptional(message.category, isString) &&
        isOptional(message.threadId, isNumber),
    'dbg:stackTrace': message => hasRequestId(message) && hasThreadId(message) &&
        isArrayOf(message.frames, isDebugStackFrame),
    'dbg:scopes': message => hasRequestId(message) && isArrayOf(message.scopes, isDebugScope),
    'dbg:variables': message => hasRequestId(message) && isArrayOf(message.variables, isDebugVariable),
    'dbg:evaluate': message => hasRequestId(message) && isOptional(message.result, isString) &&
        isOptional(message.error, isString),
});

export function isPuzzleTask(value: MessageFields): boolean {
    return isString(value.puzzleId) && isString(value.title) && isString(value.markdown);
}

/** Validates a message the extension host posts to the simulator webview. */
export const isHostToPanelMessage = createMessageGuard<HostToPanelMessage>({
    'loadProgram': message => isString(message.source) && isArrayOf(message.classSources, isString),
    'loadTerrain': message => isString(message.terrain) && isTerrainSource(message.source) &&
        isOptional(message.isFileChange, value => typeof value === 'boolean'),
    'resetTerrain': always,
    'showTask': message => isPuzzleTask(message),
    'clearTask': always,
    'terrainList': message => isArrayOf(message.items, isTerrainListItem) &&
        (message.selectedId === null || isString(message.selectedId)),
    'requestTerrainSave': message => typeof message.saveAs === 'boolean',
    'terrainSaved': message => isTerrainSource(message.source),
    'command': message => isSimulatorCommand(message.command),
    'dbg:launch': message => isString(message.source) && isArrayOf(message.classSources, isString) &&
        typeof message.stopOnEntry === 'boolean' && isArrayOf(message.breakpoints, isNumber),
    'dbg:setBreakpoints': message => isArrayOf(message.lines, isNumber),
    'dbg:continue': always,
    'dbg:next': hasThreadId,
    'dbg:stepIn': hasThreadId,
    'dbg:stepOut': hasThreadId,
    'dbg:pause': always,
    'dbg:stackTrace': message => hasRequestId(message) && hasThreadId(message),
    'dbg:threads': hasRequestId,
    'dbg:scopes': message => hasRequestId(message) && isNumber(message.frameId),
    'dbg:variables': message => hasRequestId(message) && isNumber(message.variablesReference),
    'dbg:evaluate': message => hasRequestId(message) && isString(message.expression) &&
        isOptional(message.frameId, isNumber),
    'dbg:disconnect': always,
});

// ── Terrain editor webview ↔ extension host ──────────────────────────────────

export type HostToTerrainEditorMessage = { type: 'loadTerrain'; terrain: string };

export type TerrainEditorToHostMessage =
    | { type: 'ready' }
    | { type: 'terrainChanged'; content: string };

/** Validates a message the terrain editor webview posts to the extension host. */
export const isTerrainEditorToHostMessage = createMessageGuard<TerrainEditorToHostMessage>({
    'ready': always,
    'terrainChanged': message => isString(message.content),
});

/** Validates a message the extension host posts to the terrain editor webview. */
export const isHostToTerrainEditorMessage = createMessageGuard<HostToTerrainEditorMessage>({
    'loadTerrain': message => isString(message.terrain),
});

export function isSimulatorCommand(value: unknown): value is SimulatorCommand {
    return typeof value === 'string' && (SIMULATOR_COMMANDS as readonly string[]).includes(value);
}
