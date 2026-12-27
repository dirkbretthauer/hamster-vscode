/**
 * The small Markdown subset puzzle tasks are written in, parsed into a tree the task panel turns
 * into DOM nodes. Raw HTML and every unsupported syntax stay plain text, so a task text can never
 * add markup, load a resource or run a script.
 */

export type Inline =
    | { kind: 'text'; text: string }
    | { kind: 'bold'; text: string }
    | { kind: 'italic'; text: string }
    | { kind: 'code'; text: string };

export type Block =
    | { kind: 'heading'; level: number; inlines: Inline[] }
    | { kind: 'paragraph'; inlines: Inline[] }
    | { kind: 'code'; text: string }
    | { kind: 'list'; ordered: boolean; items: Inline[][] };

const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const FENCE = '```';
/** Alternatives in order of precedence: code, bold, italic. The text between markers may not be empty. */
const INLINE_MARKUP = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g;

export function parseInlines(text: string): Inline[] {
    const inlines: Inline[] = [];
    let last = 0;
    for (const match of text.matchAll(INLINE_MARKUP)) {
        if (match.index > last) inlines.push({ kind: 'text', text: text.slice(last, match.index) });
        if (match[1] !== undefined) inlines.push({ kind: 'code', text: match[1] });
        else if (match[2] !== undefined) inlines.push({ kind: 'bold', text: match[2] });
        else inlines.push({ kind: 'italic', text: match[3] });
        last = match.index + match[0].length;
    }
    if (last < text.length) inlines.push({ kind: 'text', text: text.slice(last) });
    return inlines;
}

/** The text of the first level-1 heading, if any. */
export function firstHeading(blocks: Block[]): string | undefined {
    const heading = blocks.find(block => block.kind === 'heading' && block.level === 1);
    return heading?.kind === 'heading' ? heading.inlines.map(inline => inline.text).join('') : undefined;
}

export function parseMarkdown(markdown: string): Block[] {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const blocks: Block[] = [];
    let paragraph: string[] = [];
    let list: { ordered: boolean; items: Inline[][] } | undefined;

    const flushParagraph = () => {
        if (paragraph.length > 0) blocks.push({ kind: 'paragraph', inlines: parseInlines(paragraph.join(' ')) });
        paragraph = [];
    };
    const flushList = () => {
        if (list) blocks.push({ kind: 'list', ...list });
        list = undefined;
    };

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        if (line.trim().startsWith(FENCE)) {
            flushParagraph();
            flushList();
            const code: string[] = [];
            // An unclosed fence runs to the end of the text.
            for (index++; index < lines.length && !lines[index].trim().startsWith(FENCE); index++) code.push(lines[index]);
            blocks.push({ kind: 'code', text: code.join('\n') });
            continue;
        }
        const heading = HEADING.exec(line);
        const bullet = BULLET.exec(line);
        const numbered = NUMBERED.exec(line);
        const item = bullet ?? numbered;
        if (heading) {
            flushParagraph();
            flushList();
            blocks.push({ kind: 'heading', level: heading[1].length, inlines: parseInlines(heading[2]) });
        } else if (item) {
            flushParagraph();
            const ordered = !bullet;
            if (list && list.ordered !== ordered) flushList();
            list ??= { ordered, items: [] };
            list.items.push(parseInlines(item[1]));
        } else if (line.trim() === '') {
            flushParagraph();
            flushList();
        } else {
            flushList();
            paragraph.push(line.trim());
        }
    }
    flushParagraph();
    flushList();
    return blocks;
}
