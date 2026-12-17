/**
 * UI bootstrap and event wiring for the terrain editor webview: paint/drag
 * tool handlers, undo-friendly stroke coalescing, and `.ter` serialization,
 * moved out of `terrainEditor.ts`'s inline script. Delegates terrain state
 * and rendering to `./engine.js` / `./renderer.js`.
 */
import { createTerrainEditorEngine } from './engine.js';
import { createTerrainEditorRenderer } from './renderer.js';
import { eventToCell, updateHoverText, readCornAmount } from '../shared/terrainHitTest.js';

/** The reference's New-territory dialog default. */
const NEW_TERRAIN_WIDTH = 10;
const NEW_TERRAIN_HEIGHT = 10;

export function bootstrap() {
    const vscodeApi = acquireVsCodeApi();
    const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('terrain'));
    const ctx = canvas.getContext('2d');
    const mouthInput = /** @type {HTMLInputElement} */ (document.getElementById('hamster-mouth'));
    const loadErrorEl = document.getElementById('load-error');
    const canvasContainer = document.getElementById('canvas-container');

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
    let loadError = null;
    function setLoadError(message) {
        loadError = message;
        loadErrorEl.textContent = message
            ? message + '. Fix it in the text editor (Reopen Editor With… → Text Editor), or press New to replace it.'
            : '';
        loadErrorEl.hidden = !message;
        canvasContainer.hidden = Boolean(message);
    }

    /** An empty document is a new file and gets a new terrain; anything else must parse. */
    function loadDocument(text) {
        if (!text || !text.trim()) {
            initEngine(NEW_TERRAIN_WIDTH, NEW_TERRAIN_HEIGHT);
            setLoadError(null);
            return;
        }
        try {
            engine.loadTerrain(text);
            setLoadError(null);
        } catch (e) {
            setLoadError(e.message || String(e));
        }
    }

    // ── Init from embedded data ──
    loadDocument(initialTerrain);

    // ── External document changes ──
    window.addEventListener('message', event => {
        if (event.data.type === 'loadTerrain') loadDocument(event.data.terrain);
    });
    // The embedded terrain is stale when VS Code rebuilds a hidden editor; the host answers with the document.
    vscodeApi.postMessage({ type: 'ready' });

    // ── Terrain editing ──
    let currentTool = 'wall';
    let isDragging = false;
    let lastPaintCell = null;
    const toolButtons = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-tool]'));
    const cornInput = /** @type {HTMLInputElement} */ (document.getElementById('corn-amount'));
    const hoverInfo = document.getElementById('hover-info');

    toolButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            currentTool = btn.dataset.tool;
            toolButtons.forEach(b => b.classList.toggle('active', b === btn));
        });
    });

    document.getElementById('btn-new-terrain').addEventListener('click', () => {
        const w = parseInt(/** @type {HTMLInputElement} */ (document.getElementById('ter-w')).value, 10);
        const h = parseInt(/** @type {HTMLInputElement} */ (document.getElementById('ter-h')).value, 10);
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

    function applyTool(cell) {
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
