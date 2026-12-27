/**
 * The puzzle task panel above the territory: shows a puzzle's title and its Markdown text.
 * Content is built from DOM nodes with `textContent` only, never `innerHTML`, so task text cannot
 * add markup or load anything.
 */
import type { PuzzleTask } from '../../webviewProtocol.ts';
import { type Block, type Inline, parseMarkdown } from './markdown.ts';

const INLINE_TAGS = { bold: 'strong', italic: 'em', code: 'code' } as const;

function renderInlines(parent: HTMLElement, inlines: Inline[]) {
    for (const inline of inlines) {
        if (inline.kind === 'text') {
            parent.append(document.createTextNode(inline.text));
            continue;
        }
        const element = document.createElement(INLINE_TAGS[inline.kind]);
        element.textContent = inline.text;
        parent.append(element);
    }
}

function renderBlock(block: Block): HTMLElement {
    switch (block.kind) {
        case 'heading': {
            const heading = document.createElement(`h${block.level}`);
            renderInlines(heading, block.inlines);
            return heading;
        }
        case 'paragraph': {
            const paragraph = document.createElement('p');
            renderInlines(paragraph, block.inlines);
            return paragraph;
        }
        case 'code': {
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            code.textContent = block.text;
            pre.append(code);
            return pre;
        }
        case 'list': {
            const list = document.createElement(block.ordered ? 'ol' : 'ul');
            for (const item of block.items) {
                const li = document.createElement('li');
                renderInlines(li, item);
                list.append(li);
            }
            return list;
        }
    }
}

export function createTaskPanel(root: HTMLElement, onShowSolution: (puzzleId: string) => void) {
    const toggle = root.querySelector<HTMLButtonElement>('#task-toggle')!;
    const title = root.querySelector<HTMLElement>('#task-title')!;
    const body = root.querySelector<HTMLElement>('#task-body')!;
    let shownPuzzleId: string | undefined;

    function setCollapsed(isCollapsed: boolean) {
        root.classList.toggle('collapsed', isCollapsed);
        toggle.setAttribute('aria-expanded', String(!isCollapsed));
    }
    root.querySelector('#task-solution')!.addEventListener('click', () => {
        if (shownPuzzleId !== undefined) onShowSolution(shownPuzzleId);
    });
    toggle.addEventListener('click', () => setCollapsed(!root.classList.contains('collapsed')));

    return {
        /** Shows the task; a different puzzle than before opens the panel again. */
        show(task: PuzzleTask) {
            if (task.puzzleId !== shownPuzzleId) setCollapsed(false);
            shownPuzzleId = task.puzzleId;
            title.textContent = task.title;
            const blocks = parseMarkdown(task.markdown);
            // The title bar already shows a leading level-1 heading.
            const first = blocks[0];
            if (first?.kind === 'heading' && first.level === 1) blocks.shift();
            body.replaceChildren(...blocks.map(renderBlock));
            root.hidden = false;
        },
        hide() {
            shownPuzzleId = undefined;
            root.hidden = true;
        },
    };
}
