/**
 * UI bootstrap and event wiring for the simulator webview: DOM lookups,
 * toolbar buttons, terrain-edit tool handlers, terminal input, zoom/speed
 * controls, and the `window.addEventListener('message', ...)` dispatch from
 * the extension host (`../../hamsterPanel.ts`). Delegates to the engine,
 * runtime adapter, renderer, and debugger controller modules for everything
 * else.
 */
import { createSimulatorEngine, type LogEntry } from './engine.ts';
import { createHamsterRuntime } from './runtime.ts';
import { createSimulatorRenderer, hamsterLogColor, DEFAULT_CELL_SIZE, ZOOM_STEP } from './renderer.ts';
import { createDebuggerController } from './debugger.ts';
import { eventToCell, updateHoverText, readCornAmount, type Cell } from '../shared/terrainHitTest.ts';
import type { StepResult } from '../../../lang/hamster-scheduler.ts';
import type { SchedulerThread, ThreadState } from '../../../lang/hamster-state.ts';
import type { HostToPanelMessage } from '../../webviewProtocol.ts';

/** Like the reference's log, drop the oldest lines once the text exceeds this many characters. */
const LOG_CHARACTER_LIMIT = 20000;

/** The reference's delay slider: 0 to 1000 ms after each hamster command, inverted so right is fast. */
const MAX_COMMAND_DELAY_MS = 1000;

/** Size of the territory the reference simulator starts with (`SimulationModel`). */
const STARTUP_TERRAIN_WIDTH = 14;
const STARTUP_TERRAIN_HEIGHT = 10;

export function bootstrap() {
    const vscodeApi = acquireVsCodeApi();
    // The HTML shell in `simulatorHtml.ts` always has these elements.
    const canvas = document.getElementById('terrain') as HTMLCanvasElement;
    const ctx = canvas.getContext('2d')!;
    const logEl = document.getElementById('log')!;
    const statusEl = document.getElementById('status')!;
    const terminalForm = document.getElementById('terminal-input')!;
    const terminalPrompt = document.getElementById('terminal-prompt')!;
    const terminalValue = document.getElementById('terminal-value') as HTMLInputElement;
    const speedInput = document.getElementById('speed') as HTMLInputElement;
    const zoomOutButton = document.getElementById('btn-zoom-out') as HTMLButtonElement;
    const zoomInButton = document.getElementById('btn-zoom-in')!;
    const zoomValue = document.getElementById('zoom-value')!;
    const resetButton = document.getElementById('btn-reset') as HTMLButtonElement;
    const mouthInput = document.getElementById('mouth-amount') as HTMLInputElement;

    const initialDataEl = document.getElementById('initial-data');
    const assetsUri = initialDataEl ? initialDataEl.getAttribute('data-assets-uri') : '';
    const initialTerrain = initialDataEl ? initialDataEl.getAttribute('data-terrain') : null;
    const initialProgram = initialDataEl ? initialDataEl.getAttribute('data-program') : null;
    let initialClassSources: string[] = [];
    try {
        initialClassSources = JSON.parse(initialDataEl?.getAttribute('data-class-sources') || '[]');
    } catch {}

    let runnerState: ThreadState | null = null;
    /** The program's scheduler, from whichever of the toolbar or the debugger started it. */
    const activeScheduler = () => runnerState?.programState?.scheduler ?? null;
    let currentSource = '';
    let currentClassSources = Array.isArray(initialClassSources) ? initialClassSources : [];
    let resumeAfterInput: (() => void) | null = null;
    /** The thread parked on terminal input, so only it blocks while others run. */
    let inputThread: SchedulerThread | null = null;
    let runTimerId: ReturnType<typeof setTimeout> | null = null;

    let logCharacterCount = 0;
    /** `color` is a hamster's log colour; error lines use the theme's error colour instead. */
    function appendLog(text: string, isError?: boolean, color?: string | null) {
        const div = document.createElement('div');
        div.textContent = text;
        if (isError) div.className = 'log-error';
        else if (color) { div.className = 'log-hamster'; div.style.setProperty('--hamster-color', color); }
        logEl.appendChild(div);
        logCharacterCount += div.textContent.length + 1;
        while (logCharacterCount > LOG_CHARACTER_LIMIT && logEl.firstChild !== div) {
            // The loop stops at `div`, so a first child is always there.
            logCharacterCount -= logEl.firstChild!.textContent!.length + 1;
            logEl.removeChild(logEl.firstChild!);
        }
        logEl.scrollTop = logEl.scrollHeight;
    }
    function clearLog() { logEl.innerHTML = ''; logCharacterCount = 0; }

    /** One instruction line, in the colour of the hamster that ran it (`init` and territory queries uncoloured). */
    function appendInstructionLog({ hamsterId, text }: LogEntry) {
        const hamster = hamsterId === null ? null : getEngineState()!.terrain.hamsters.find(h => h.id === hamsterId);
        appendLog(text, false, hamster ? hamsterLogColor(hamster) : null);
    }

    const { engine, initEngine, getEngineState } = createSimulatorEngine(() => renderer.render(), appendInstructionLog);
    const renderer = createSimulatorRenderer({
        canvas, ctx, assetsUri, getEngineState,
        getActiveHamsterId: () => {
            const thread = activeScheduler()?.current();
            const id = (thread?.hamster as { id?: unknown } | null | undefined)?.id;
            return typeof id === 'number' ? id : null;
        },
        zoomValueEl: zoomValue, zoomOutButton, mouthInput,
    });

    function readTerminalValue(kind: 'number' | 'string', hamsterId: number, prompt: unknown) {
        const engineState = getEngineState()!;
        const value = kind === 'number'
            ? engine.readInt(hamsterId, prompt)
            : engine.readString(hamsterId, prompt);
        if (engineState.terminal.needsInput) {
            throw new window.RunnerPause(engineState.terminal.prompt);
        }
        return value;
    }

    const runtime = createHamsterRuntime({ engine, getEngineState, appendLog, readTerminalValue });

    function requestTerminalInput(prompt: string | undefined, resume: () => void) {
        resumeAfterInput = resume;
        terminalPrompt.textContent = String(prompt || 'Input:');
        terminalValue.value = '';
        terminalForm.classList.add('visible');
        statusEl.textContent = 'Waiting for input';
        terminalValue.focus();
    }

    function cancelTerminalInput() {
        resumeAfterInput = null;
        activeScheduler()?.provideInput(inputThread);
        inputThread = null;
        terminalForm.classList.remove('visible');
        const engineState = getEngineState();
        if (engineState) {
            engineState.terminal.needsInput = false;
            engineState.terminal.prompt = '';
        }
    }

    function stopRunLoop() {
        if (runTimerId !== null) { clearTimeout(runTimerId); runTimerId = null; }
    }

    function commandDelayMs() {
        return MAX_COMMAND_DELAY_MS - parseInt(speedInput.value, 10);
    }

    /** Running, paused, or waiting for input: a program that has not ended. */
    function isProgramActive() {
        if (runTimerId !== null || resumeAfterInput) return true;
        const scheduler = activeScheduler();
        return Boolean(scheduler && !runnerState!.finished && !scheduler.isFinished());
    }

    /** As in the reference, Reset restores the territory saved at the last run start, and only once the program has ended. */
    function updateResetButton() {
        resetButton.disabled = !engine.hasRunSnapshot() || isProgramActive();
    }

    function parseClassModules() {
        return currentClassSources.map(source => {
            const moduleAst = window.parseProgram(source, { requireMain: false, strict: true });
            if (!moduleAst.classes?.length) {
                throw new Error('A discovered class program did not declare a class.');
            }
            return moduleAst;
        });
    }

    function compileProgram() {
        if (!currentSource) {
            vscodeApi.postMessage({ type: 'error', message: 'No program loaded. Open a .ham file first.' });
            return false;
        }
        if (!window.parseProgram) {
            vscodeApi.postMessage({ type: 'error', message: 'Language tools not loaded yet.' });
            return false;
        }
        runnerState = null;
        clearLog();
        try {
            const ast = window.parseProgram(currentSource);
            if (ast.programType === 'class') {
                throw new Error('Class programs cannot be run directly.');
            }
            runnerState = window.createRunnerState(ast, runtime, parseClassModules(), {
                createScheduler: window.createScheduler,
            });
            return true;
        } catch (e) {
            appendLog('Compile error: ' + ((e as Error).message || e), true);
            statusEl.textContent = 'Compile error';
            return false;
        }
    }

    const dbg = createDebuggerController({
        vscodeApi,
        engine,
        render: () => renderer.render(),
        getEngineState,
        getRunnerState: () => runnerState,
        setRunnerState: (state) => { runnerState = state; },
        compileProgram,
        appendLog,
        setStatus: (text) => { statusEl.textContent = text; updateResetButton(); },
        requestTerminalInput,
        cancelTerminalInput,
        stopRunLoop,
        clearLog,
        setCurrentSource: (source) => { currentSource = source; },
        getSpeedMs: commandDelayMs,
    });

    /**
     * The pause after a step: the speed delay after a hamster command, as in
     * the reference; the step's simulated time while every hamster sleeps,
     * so `sleep` lasts as long as in the reference; otherwise none.
     */
    function delayAfterStepMs(result: StepResult) {
        if (result.thread === null) return 1 / window.STEPS_PER_MILLISECOND;
        return result.instruction?.kind === 'instruction' ? commandDelayMs() : 0;
    }

    /** Runs one scheduler step; returns whether the program can continue and how long to wait before the next step. */
    function doStepInternal(resumeOnInput: () => void) {
        const scheduler = activeScheduler();
        if (!scheduler || scheduler.isFinished()) return { hasMore: false, delayMs: 0 };
        try {
            const result = scheduler.step();

            // An uncaught error kills only its own hamster; the rest keep going.
            for (const event of result.events) {
                if (event.kind === 'error') {
                    appendLog('Runtime error in ' + event.name + ': ' +
                        window.formatUncaughtError(event.error), true);
                }
            }

            renderer.render();
            // Send current line to extension for editor highlighting
            const loc = result.instruction?.loc;
            if (loc && loc.line) {
                vscodeApi.postMessage({ type: 'highlightLine', line: loc.line });
            }

            if (result.status === 'needsInput') {
                inputThread = result.thread;
                requestTerminalInput(result.message, resumeOnInput);
                return { hasMore: true, delayMs: 0 };
            }
            if (result.status === 'deadlocked') {
                appendLog(result.report || 'All hamsters are blocked', true);
                statusEl.textContent = 'Deadlocked';
                vscodeApi.postMessage({ type: 'clearHighlight' });
                return { hasMore: false, delayMs: 0 };
            }
            if (result.status === 'finished') {
                runnerState!.finished = true;
                vscodeApi.postMessage({ type: 'clearHighlight' });
                return { hasMore: false, delayMs: 0 };
            }
            return { hasMore: true, delayMs: delayAfterStepMs(result) };
        } catch (e) {
            appendLog('Runtime error: ' + ((e as Error).message || e), true);
            runnerState!.finished = true;
            vscodeApi.postMessage({ type: 'clearHighlight' });
            renderer.render();
            return { hasMore: false, delayMs: 0 };
        }
    }

    function doCompile() {
        doStop();
        runnerState = null;
        if (!currentSource) {
            statusEl.textContent = 'No program loaded';
            vscodeApi.postMessage({ type: 'error', message: 'No program loaded. Open a .ham file first.' });
            return;
        }
        if (!window.parseProgram || !window.collectDiagnostics) {
            statusEl.textContent = 'Language tools not loaded';
            vscodeApi.postMessage({ type: 'error', message: 'Language tools not loaded yet.' });
            return;
        }
        clearLog();
        try {
            const errors = window.collectDiagnostics(currentSource);
            if (errors.length > 0) {
                for (const error of errors) {
                    appendLog('Compile error: ' + (error.message || error), true);
                }
                statusEl.textContent = `Compile failed (${errors.length} ${errors.length === 1 ? 'error' : 'errors'})`;
                const firstLocatedError = errors.find(error =>
                    Number.isInteger(error.token?.line) || Number.isInteger(error.line));
                const line = firstLocatedError?.token?.line ?? firstLocatedError?.line;
                if (line !== undefined && line > 0) vscodeApi.postMessage({ type: 'highlightLine', line });
                vscodeApi.postMessage({
                    type: 'error',
                    message: `Compilation failed with ${errors.length} ${errors.length === 1 ? 'error' : 'errors'}. See the simulator log for details.`,
                });
                return;
            }
            const ast = window.parseProgram(currentSource, { strict: true });
            let classModules;
            try {
                classModules = parseClassModules();
            } catch (error) {
                const message = (error as Error).message || String(error);
                appendLog('Compile error in a class program: ' + message, true);
                statusEl.textContent = 'Compile failed';
                vscodeApi.postMessage({ type: 'error', message: 'Compilation failed in a class program: ' + message });
                return;
            }
            if (ast.programType === 'class') {
                if (!ast.classes?.length) throw new Error('A class program must declare a class.');
            } else {
                window.createRunnerState(ast, runtime, classModules);
            }
            appendLog('Compilation successful \u2013 no errors found.');
            statusEl.textContent = 'Compiled successfully';
            vscodeApi.postMessage({ type: 'info', message: 'Compilation successful \u2013 no errors found.' });
        } catch (e) {
            const msg = (e as Error).message || String(e);
            appendLog('Compile error: ' + msg, true);
            statusEl.textContent = 'Compile failed';
            const token = (e as { token?: { line?: number } | null }).token;
            if (token && token.line) {
                vscodeApi.postMessage({ type: 'highlightLine', line: token.line });
            }
            vscodeApi.postMessage({ type: 'error', message: 'Compile error: ' + msg });
        }
    }

    /** Starts the program, or continues it after Pause or Step. */
    function doRun() {
        if (runTimerId !== null) return;
        if (!activeScheduler() || activeScheduler()!.isFinished()) {
            if (!compileProgram()) return;
            engine.start();
        }
        statusEl.textContent = 'Running...';
        function tick() {
            const step = doStepInternal(() => {
                statusEl.textContent = 'Running...';
                runTimerId = setTimeout(tick, 0);
            });
            if (resumeAfterInput) {
                runTimerId = null;
                return;
            }
            if (step.hasMore) {
                runTimerId = setTimeout(tick, step.delayMs);
            } else {
                runTimerId = null;
                statusEl.textContent = 'Finished';
                updateResetButton();
            }
        }
        tick();
        updateResetButton();
    }

    /** Runs one step; during a run it pauses first, as the reference only steps a paused program. */
    function doStep() {
        stopRunLoop();
        if (!activeScheduler() || activeScheduler()!.isFinished()) {
            if (!compileProgram()) return;
            engine.start();
        }
        const step = doStepInternal(doStep);
        updateResetButton();
        if (resumeAfterInput) return;
        statusEl.textContent = step.hasMore ? 'Stepped' : 'Finished';
    }

    /** Halts the run loop but keeps the program, so Run or Step continues it. */
    function doPause() {
        if (runTimerId === null) return;
        stopRunLoop();
        statusEl.textContent = 'Paused';
    }

    /** Ends the program; the next Run starts it again on the current territory. */
    function doStop() {
        stopRunLoop();
        cancelTerminalInput();
        runnerState = null;
        vscodeApi.postMessage({ type: 'clearHighlight' });
        statusEl.textContent = 'Stopped';
        updateResetButton();
    }

    function doReset() {
        if (resetButton.disabled) return;
        engine.reset();
        statusEl.textContent = 'Reset';
        updateResetButton();
    }

    function handleCommand(cmd: string) {
        // The debug session owns the program; stepping it here would move it behind the debugger's back.
        if (dbg.isActive()) {
            statusEl.textContent = 'Debugging: use the debug toolbar';
            return;
        }
        switch (cmd) {
            case 'compile': doCompile(); break;
            case 'run': doRun(); break;
            case 'step': doStep(); break;
            case 'pause': doPause(); break;
            case 'stop': doStop(); break;
            case 'reset': doReset(); break;
        }
    }

    terminalForm.addEventListener('submit', event => {
        event.preventDefault();
        if (!resumeAfterInput) return;
        const resume = resumeAfterInput;
        engine.provideInput(terminalValue.value);
        // Unpark only the hamster that asked; the others were never blocked.
        activeScheduler()?.provideInput(inputThread);
        inputThread = null;
        resumeAfterInput = null;
        terminalForm.classList.remove('visible');
        resume();
    });

    document.getElementById('btn-compile')!.addEventListener('click', () =>
        vscodeApi.postMessage({ type: 'commandRequest', command: 'compile' })
    );
    document.getElementById('btn-run')!.addEventListener('click', () =>
        vscodeApi.postMessage({ type: 'commandRequest', command: 'run' })
    );
    document.getElementById('btn-step')!.addEventListener('click', () =>
        vscodeApi.postMessage({ type: 'commandRequest', command: 'step' })
    );
    document.getElementById('btn-pause')!.addEventListener('click', () => handleCommand('pause'));
    document.getElementById('btn-stop')!.addEventListener('click', () => handleCommand('stop'));
    document.getElementById('btn-reset')!.addEventListener('click', () => handleCommand('reset'));
    zoomOutButton.addEventListener('click', () => renderer.setZoom(renderer.getCellSize() - ZOOM_STEP));
    zoomInButton.addEventListener('click', () => renderer.setZoom(renderer.getCellSize() + ZOOM_STEP));
    renderer.setZoom(DEFAULT_CELL_SIZE);

    // ── Terrain editor toolbar (shares the terrain with the simulator engine) ──
    let currentTool: string | undefined = 'wall';
    let isDragging = false;
    let lastPaintCell: Cell | null = null;
    const toolButtons = document.querySelectorAll<HTMLElement>('[data-tool]');
    const cornInput = document.getElementById('corn-amount') as HTMLInputElement;
    const hoverInfo = document.getElementById('hover-info');

    toolButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            currentTool = btn.dataset.tool;
            toolButtons.forEach(b => b.classList.toggle('active', b === btn));
        });
    });

    document.getElementById('btn-new-terrain')!.addEventListener('click', () => {
        const w = parseInt((document.getElementById('ter-w') as HTMLInputElement).value, 10);
        const h = parseInt((document.getElementById('ter-h') as HTMLInputElement).value, 10);
        if (isNaN(w) || isNaN(h) || w < 1 || h < 1) return;
        doStop();
        initEngine(w, h);
        clearLog();
        statusEl.textContent = 'New terrain ' + w + '\u00d7' + h;
        updateResetButton();
    });

    document.getElementById('btn-turn')!.addEventListener('click', () => {
        engine.rotateDefaultHamster(-1);
        renderer.render();
    });

    mouthInput.addEventListener('change', () => {
        engine.setDefaultHamsterMouth(mouthInput.value);
        renderer.render();
    });

    /** Like the reference, the territory can be edited while a program runs. */
    function applyTool(cell: Cell | null) {
        if (!cell || !getEngineState()) return;
        let changed = null;
        try {
            switch (currentTool) {
                case 'wall':
                    changed = engine.setWall(cell.x, cell.y, 1); break;
                case 'erase':
                    engine.setWall(cell.x, cell.y, 0);
                    changed = engine.setCorn(cell.x, cell.y, 0); break;
                case 'corn':
                    changed = engine.setCorn(cell.x, cell.y, readCornAmount(cornInput)); break;
                case 'hamster':
                    changed = engine.setDefaultHamster(cell.x, cell.y); break;
            }
        } catch (err) {
            statusEl.textContent = (err as Error).message || 'Edit failed';
            return;
        }
        if (changed) { renderer.render(); lastPaintCell = cell; }
    }

    canvas.addEventListener('mousedown', evt => {
        const cell = eventToCell(evt, canvas, getEngineState()?.terrain);
        if (!cell) return;
        isDragging = true; lastPaintCell = null;
        applyTool(cell);
    });
    canvas.addEventListener('mousemove', evt => {
        const cell = eventToCell(evt, canvas, getEngineState()?.terrain);
        updateHoverText(hoverInfo, getEngineState()?.terrain, cell);
        if (!isDragging) return;
        if (cell && lastPaintCell && lastPaintCell.x === cell.x && lastPaintCell.y === cell.y) return;
        applyTool(cell);
    });
    canvas.addEventListener('mouseleave', () => { updateHoverText(hoverInfo, null, null); isDragging = false; lastPaintCell = null; });
    window.addEventListener('mouseup', () => { isDragging = false; lastPaintCell = null; });

    // ── Message handling from extension host ──
    window.addEventListener('message', event => {
        const msg = event.data as HostToPanelMessage;
        switch (msg.type) {
            case 'loadProgram': {
                const classSources = Array.isArray(msg.classSources) ? msg.classSources : [];
                // Run and Step send the saved program first; an unchanged one must not end a paused program.
                if (msg.source === currentSource && JSON.stringify(classSources) === JSON.stringify(currentClassSources)) break;
                doStop();
                currentSource = msg.source;
                currentClassSources = classSources;
                statusEl.textContent = 'Program loaded';
                break;
            }
            case 'loadTerrain':
                doStop();
                if (loadTerrainOrReport(msg.terrain)) statusEl.textContent = 'Terrain loaded';
                updateResetButton();
                break;
            case 'resetTerrain':
                doStop();
                initEngine(STARTUP_TERRAIN_WIDTH, STARTUP_TERRAIN_HEIGHT);
                statusEl.textContent = 'Terrain reset to default';
                updateResetButton();
                break;
            case 'command':
                handleCommand(msg.command);
                break;
            case 'dbg:launch':
                currentClassSources = Array.isArray(msg.classSources) ? msg.classSources : [];
                dbg.launch(msg);
                break;
            case 'dbg:setBreakpoints': dbg.setBreakpoints(msg.lines || []); break;
            case 'dbg:continue': dbg.continueRun(); break;
            case 'dbg:next': dbg.next(msg.threadId); break;
            case 'dbg:stepIn': dbg.stepIn('step', msg.threadId); break;
            case 'dbg:stepOut': dbg.stepOut(msg.threadId); break;
            case 'dbg:pause': dbg.pause(); break;
            case 'dbg:threads': dbg.sendThreads(msg.requestId); break;
            case 'dbg:stackTrace': dbg.sendStackTrace(msg.requestId, msg.threadId); break;
            case 'dbg:scopes': dbg.sendScopes(msg.requestId, msg.frameId); break;
            case 'dbg:variables': dbg.sendVariables(msg.requestId, msg.variablesReference); break;
            case 'dbg:evaluate': dbg.evaluate(msg.requestId, msg.expression, msg.frameId); break;
            case 'dbg:disconnect': dbg.disconnect(); break;
        }
    });

    /**
     * Loads `.ter` text; on a format error keeps the current terrain and
     * reports the error in the status bar and as a VS Code error message.
     */
    function loadTerrainOrReport(text: string) {
        try {
            engine.loadTerrain(text);
            return true;
        } catch (e) {
            const message = (e as Error).message || String(e);
            statusEl.textContent = message;
            vscodeApi.postMessage({ type: 'error', message: 'Could not load the terrain file. ' + message });
            return false;
        }
    }

    initEngine(STARTUP_TERRAIN_WIDTH, STARTUP_TERRAIN_HEIGHT);
    if (initialTerrain) loadTerrainOrReport(initialTerrain);
    if (initialProgram) {
        currentSource = initialProgram;
    }
}

bootstrap();
