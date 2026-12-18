/**
 * Canvas renderer for the simulator webview: terrain grid/corn (shared with
 * the terrain editor via `../shared/terrainCanvasRenderer.ts`) plus hamster
 * sprites tinted per hamster color, with a colored-circle fallback until the
 * sprite image has loaded. Also owns the zoom level.
 */
import { drawTerrainBase, drawMouthBubble, drawHamsterFallback } from '../shared/terrainCanvasRenderer.ts';
import { DIRECTION_ARROWS, type Hamster } from '../shared/terrainEngineState.ts';
import type { SimulatorState } from './engine.ts';

export const DEFAULT_CELL_SIZE = 32;
/** Like the reference, zooming out stops at 4 px and zooming in has no limit. */
const MIN_CELL_SIZE = 4;
export const ZOOM_STEP = 4;

/** The reference's `Utils.COLORS`: blue, red, green, yellow, cyan, magenta, orange, pink, gray, white. */
const HAMSTER_RGB = [
    [0, 0, 255], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 255, 255],
    [255, 0, 255], [255, 200, 0], [255, 175, 175], [128, 128, 128], [255, 255, 255],
];
const MAX_COLOR_INDEX = HAMSTER_RGB.length - 1;
/** Java's `Color.darker()` factor. */
const DARKER_FACTOR = 0.7;

/**
 * The colour a hamster is drawn and logged in, as the reference's
 * `SimulationPanel.drawHamster` picks it: an auto-coloured (-1) hamster uses
 * the colour after its id (the first created hamster is red), and colours
 * above white clamp to white. The default hamster is blue.
 */
export function hamsterColorIndex(hamster: Pick<Hamster, 'id' | 'color'>) {
    const color = Math.trunc(Number(hamster.color));
    const index = Number.isFinite(color) && color >= 0 ? color : hamster.id + 1;
    return Math.min(Math.max(index, 0), MAX_COLOR_INDEX);
}

/**
 * CSS colour of a hamster's log lines, as in the reference's `LogPanel`: its
 * drawing colour made darker, except blue, which stays as it is.
 */
export function hamsterLogColor(hamster: Pick<Hamster, 'id' | 'color'>) {
    const index = hamsterColorIndex(hamster);
    const rgb = index === 0 ? HAMSTER_RGB[0] : HAMSTER_RGB[index].map(channel => Math.floor(channel * DARKER_FACTOR));
    return 'rgb(' + rgb.join(', ') + ')';
}

interface SimulatorRendererDeps {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    /** Webview URI of the `assets/` folder, for sprite images. */
    assetsUri: string | null;
    getEngineState: () => SimulatorState | null;
    /** The hamster whose thread runs now. */
    getActiveHamsterId?: () => number | null;
    zoomValueEl: HTMLElement;
    zoomOutButton: HTMLButtonElement;
    /** Mirrors the default hamster's mouth content. */
    mouthInput: HTMLInputElement;
}

export function createSimulatorRenderer(
    { canvas, ctx, assetsUri, getEngineState, getActiveHamsterId, zoomValueEl, zoomOutButton, mouthInput }: SimulatorRendererDeps,
) {
    let cellSize = DEFAULT_CELL_SIZE;
    const tintedSprites = new Map<string, HTMLCanvasElement | HTMLImageElement>();
    const spriteNames = ['hamsternorth.png', 'hamstereast.png', 'hamstersouth.png', 'hamsterwest.png'];
    const sprites = spriteNames.map(name => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = assetsUri + '/' + name;
        img.onload = () => {
            tintedSprites.clear();
            render();
        };
        return img;
    });

    function getTintedSprite(sprite: HTMLImageElement, dir: number, colorIndex: number) {
        const cacheKey = dir + ':' + colorIndex;
        const cached = tintedSprites.get(cacheKey);
        if (cached) return cached;

        try {
            const [red, green, blue] = HAMSTER_RGB[colorIndex];
            const tinted = document.createElement('canvas');
            tinted.width = sprite.naturalWidth;
            tinted.height = sprite.naturalHeight;
            const tintedContext = tinted.getContext('2d');
            if (!tintedContext) throw new Error('Could not create a canvas context for sprite tinting.');
            tintedContext.drawImage(sprite, 0, 0);
            const imageData = tintedContext.getImageData(0, 0, tinted.width, tinted.height);
            const pixels = imageData.data;
            // The reference's `ColorFilter`: each channel is the colour masked by
            // the pixel's blue channel, so the black outline stays black.
            for (let i = 0; i < pixels.length; i += 4) {
                const mask = pixels[i + 2];
                pixels[i] = red & mask;
                pixels[i + 1] = green & mask;
                pixels[i + 2] = blue & mask;
            }
            tintedContext.putImageData(imageData, 0, 0);
            tintedSprites.set(cacheKey, tinted);
            return tinted;
        } catch (error) {
            console.error('Failed to tint hamster sprite; using the original sprite.', error);
            tintedSprites.set(cacheKey, sprite);
            return sprite;
        }
    }

    /**
     * Ring around the hamster that performed the most recent action, so a
     * student watching several hamsters can tell which one just acted.
     */
    function drawActiveMarker(h: Hamster) {
        const x = h.x * cellSize, y = h.y * cellSize;
        const inset = Math.max(1, Math.floor(cellSize * 0.04));
        ctx.save();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2, Math.floor(cellSize * 0.06));
        ctx.setLineDash([Math.max(3, cellSize * 0.18), Math.max(2, cellSize * 0.1)]);
        ctx.strokeRect(x + inset, y + inset, cellSize - inset * 2, cellSize - inset * 2);
        ctx.restore();
    }

    function drawHamster(h: Hamster) {
        const dir = ((h.dir % 4) + 4) % 4;
        const sprite = sprites[dir];
        const colorIndex = hamsterColorIndex(h);
        if (sprite && sprite.complete && sprite.naturalWidth > 0) {
            const x = h.x * cellSize, y = h.y * cellSize, pad = Math.max(1, Math.floor(cellSize * 0.08));
            ctx.drawImage(getTintedSprite(sprite, dir, colorIndex), x + pad, y + pad, cellSize - pad * 2, cellSize - pad * 2);
            if (h.mouth > 0) {
                drawMouthBubble(ctx, x + cellSize * 0.78, y + cellSize * 0.22, cellSize, h.mouth);
            }
            return;
        }
        drawHamsterFallback(ctx, h, cellSize, 'rgb(' + HAMSTER_RGB[colorIndex].join(', ') + ')', DIRECTION_ARROWS[dir]);
    }

    function render() {
        const state = getEngineState();
        if (!state) return;
        const defaultHamster = state.terrain.hamsters.find(h => h.id === -1);
        if (defaultHamster && document.activeElement !== mouthInput) mouthInput.value = String(defaultHamster.mouth);
        drawTerrainBase(ctx, canvas, state.terrain, cellSize);
        const activeId = typeof getActiveHamsterId === 'function' ? getActiveHamsterId() : null;
        for (const h of state.terrain.hamsters) {
            drawHamster(h);
            if (activeId != null && h.id === activeId) drawActiveMarker(h);
        }
    }

    function setZoom(nextCellSize: number) {
        cellSize = Math.max(MIN_CELL_SIZE, nextCellSize);
        zoomValueEl.textContent = cellSize + ' px';
        zoomOutButton.disabled = cellSize === MIN_CELL_SIZE;
        render();
    }

    return {
        render,
        setZoom,
        getCellSize: () => cellSize,
    };
}
