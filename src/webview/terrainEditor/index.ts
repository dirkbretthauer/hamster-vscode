/**
 * UI bootstrap and event wiring for the terrain editor webview: paint/drag
 * tool handlers, undo-friendly stroke coalescing, and `.ter` serialization,
 * moved out of `terrainEditor.ts`'s inline script. Delegates terrain state
 * and rendering to `./engine.ts` / `./renderer.ts`.
 */
import { createTerrainEditorEngine } from './engine.ts';
import { createTerrainEditorRenderer } from './renderer.ts';
import { eventToCell, updateHoverText, readCornAmount, type Cell } from '../shared/terrainHitTest.ts';
import { isHostToTerrainEditorMessage, type TerrainEditorToHostMessage } from '../../webviewProtocol.ts';

/** The reference's New-territory dialog default. */
const NEW_TERRAIN_WIDTH = 10;
const NEW_TERRAIN_HEIGHT = 10;

export function bootstrap() {
    const vscodeApi = acquireVsCodeApi<TerrainEditorToHostMessage>();
    // The HTML shell in `terrainEditor.ts` always has these elements.
    const canvas = document.getElementById('terrain') as HTMLCanvasElement;
    const ctx = canvas.getContext('2d')!;
    const mouthInput = document.getElementById('hamster-mouth') as HTMLInputElement | null;
    const loadErrorEl = document.getElementById('load-error')!;
    const canvasContainer = document.getElementById('canvas-container')!;

    const initialDataEl = document.getElementById('initial-data');
    const assetsUri = initialDataEl ? initialDataEl.getAttribute('data-assets-uri') : '';
    const initialTerrain = initialDataEl ? initialDataEl.getAttribute('data-terrain') : null;

    const { engine, initEngine, getEngineState, terrainToTer } = createTerrainEditorEngine(() => renderer.render());
    const renderer = createTerrainEditorRenderer({ canvas, ctx, assetsUri, getEngineState, mouthInput });

    function notifyChanged() {
        vscodeApi.postMessage({ type: 'terrainChanged', content: terrainToTer() });
    }

    /**
     * Set while the document is not a valid `.ter` file. Editing is blocked
     * then, so a stray click cannot overwrite the user's file with a default
     * terrain; only New replaces it deliberately.
     */
    let loadError: string | null = null;
    function setLoadError(message: string | null) {
        loadError = message;
        loadErrorEl.textContent = message
            ? message + '. Fix it in the text editor (Reopen Editor With… → Text Editor), or press New to replace it.'
            : '';
        loadErrorEl.hidden = !message;
        canvasContainer.hidden = Boolean(message);
    }

    /** An empty document is a new file and gets a new terrain; anything else must parse. */
    function loadDocument(text: string | null) {
        if (!text || !text.trim()) {
            initEngine(NEW_TERRAIN_WIDTH, NEW_TERRAIN_HEIGHT);
            setLoadError(null);
            return;
        }
        try {
            engine.loadTerrain(text);
            setLoadError(null);
        } catch (e) {
            setLoadError((e as Error).message || String(e));
        }
    }

    // ── Init from embedded data ──
    loadDocument(initialTerrain);

    // ── External document changes ──
    window.addEventListener('message', event => {
        const msg: unknown = event.data;
        if (!isHostToTerrainEditorMessage(msg)) {
            console.error('Hamster: ignoring malformed message from the extension host:', msg);
            return;
        }
        loadDocument(msg.terrain);
    });
    // The embedded terrain is stale when VS Code rebuilds a hidden editor; the host answers with the document.
    vscodeApi.postMessage({ type: 'ready' });

    // ── Terrain editing ──
    let currentTool: string | undefined = 'wall';
    let isDragging = false;
    let lastPaintCell: Cell | null = null;
    const toolButtons = document.querySelectorAll<HTMLElement>('[data-tool]');
    const cornInput = document.getElementById('corn-amount') as HTMLInputElement | null;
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
        initEngine(w, h);
        setLoadError(null);
        notifyChanged();
    });

    mouthInput?.addEventListener('change', () => {
        if (loadError) return;
        engine.setDefaultHamsterMouth(mouthInput.value);
        renderer.render();
        notifyChanged();
    });

    // Coalesce every cell painted during a single pointer-down drag into one
    // persisted change, sent when the stroke ends (pointer up/leave).
    let strokeDirty = false;
    function endStroke() {
        isDragging = false; lastPaintCell = null;
        if (strokeDirty) { strokeDirty = false; notifyChanged(); }
    }

    function applyTool(cell: Cell | null) {
        if (loadError) return;
        let changed = false;
        try {
            switch (currentTool) {
                case 'wall':
                    if (!cell) return;
                    engine.setWall(cell.x, cell.y, 1); changed = true; break;
                case 'erase':
                    if (!cell) return;
                    engine.setWall(cell.x, cell.y, 0);
                    engine.setCorn(cell.x, cell.y, 0);
                    engine.removeAdditionalHamster(cell.x, cell.y);
                    changed = true; break;
                case 'corn':
                    if (!cell) return;
                    engine.setWall(cell.x, cell.y, 0);
                    engine.setCorn(cell.x, cell.y, readCornAmount(cornInput));
                    changed = true; break;
                case 'hamster':
                    if (!cell) return;
                    engine.setDefaultHamster(cell.x, cell.y); changed = true; break;
                case 'rotate':
                    engine.rotateDefaultHamster(1); changed = true; break;
            }
        } catch (err) { return; }
        if (changed) { renderer.render(); lastPaintCell = cell || null; strokeDirty = true; }
    }

    canvas.addEventListener('mousedown', evt => {
        const cell = eventToCell(evt, canvas, getEngineState()?.terrain);
        if (currentTool !== 'rotate' && !cell) return;
        isDragging = true; lastPaintCell = null;
        applyTool(cell);
    });
    canvas.addEventListener('mousemove', evt => {
        const cell = eventToCell(evt, canvas, getEngineState()?.terrain);
        updateHoverText(hoverInfo, getEngineState()?.terrain, cell);
        if (!isDragging) return;
        if (currentTool !== 'rotate' && cell && lastPaintCell && lastPaintCell.x === cell.x && lastPaintCell.y === cell.y) return;
        applyTool(cell);
    });
    canvas.addEventListener('mouseleave', () => { updateHoverText(hoverInfo, null, null); if (isDragging) endStroke(); });
    window.addEventListener('mouseup', () => { if (isDragging) endStroke(); });
}

bootstrap();
