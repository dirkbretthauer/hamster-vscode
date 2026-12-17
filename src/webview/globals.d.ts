/**
 * Globals the webview scripts read. `langBundleEntry.js` copies every export of
 * the language modules onto `window`, and VS Code provides `acquireVsCodeApi`.
 */
type Parser = typeof import('../../lang/hamster-parser.js');
type Semantics = typeof import('../../lang/hamster-semantics.js');
type Runner = typeof import('../../lang/hamster-runner.js');
type Scheduler = typeof import('../../lang/hamster-scheduler.js');
type Terrain = typeof import('../../lang/hamster-terrain.js');

interface VsCodeApi {
    postMessage(message: unknown): void;
    getState(): unknown;
    setState(state: unknown): void;
}

declare global {
    var acquireVsCodeApi: () => VsCodeApi;
    var parseProgram: Parser['parseProgram'];
    var parseExpression: Parser['parseExpression'];
    var collectDiagnostics: Semantics['collectDiagnostics'];
    var createRunnerState: Runner['createRunnerState'];
    var evaluateExpression: Runner['evaluateExpression'];
    var formatUncaughtError: Runner['formatUncaughtError'];
    var RunnerPause: Runner['RunnerPause'];
    var createScheduler: Scheduler['createScheduler'];
    var STEPS_PER_MILLISECOND: Scheduler['STEPS_PER_MILLISECOND'];
    var parseTerrainFile: Terrain['parseTerrainFile'];
    var serializeTerrainFile: Terrain['serializeTerrainFile'];
}

export type { VsCodeApi };
