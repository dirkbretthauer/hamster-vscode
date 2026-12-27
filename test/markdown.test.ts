import assert from 'node:assert/strict';
import test from 'node:test';
import { firstHeading, parseInlines, parseMarkdown } from '../src/webview/simulator/markdown.ts';

test('headings, paragraphs and lists become blocks, with a blank line ending each', () => {
    const blocks = parseMarkdown('# Titel\n\nErste Zeile\nzweite Zeile\n\n- eins\n- zwei\n\n1. a\n2. b\n');
    assert.deepEqual(blocks, [
        { kind: 'heading', level: 1, inlines: [{ kind: 'text', text: 'Titel' }] },
        { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Erste Zeile zweite Zeile' }] },
        { kind: 'list', ordered: false, items: [[{ kind: 'text', text: 'eins' }], [{ kind: 'text', text: 'zwei' }]] },
        { kind: 'list', ordered: true, items: [[{ kind: 'text', text: 'a' }], [{ kind: 'text', text: 'b' }]] },
    ]);
});

test('a bullet list directly followed by a numbered list is two lists', () => {
    const blocks = parseMarkdown('- a\n1. b');
    assert.deepEqual(blocks.map(block => block.kind === 'list' && block.ordered), [false, true]);
});

test('inline code, bold and italic are found and text around them is kept', () => {
    assert.deepEqual(parseInlines('Nutze `vor()` und **bold** oder *kursiv*!'), [
        { kind: 'text', text: 'Nutze ' },
        { kind: 'code', text: 'vor()' },
        { kind: 'text', text: ' und ' },
        { kind: 'bold', text: 'bold' },
        { kind: 'text', text: ' oder ' },
        { kind: 'italic', text: 'kursiv' },
        { kind: 'text', text: '!' },
    ]);
});

test('markup inside inline code stays literal', () => {
    assert.deepEqual(parseInlines('`**x**`'), [{ kind: 'code', text: '**x**' }]);
});

test('an unclosed marker stays text', () => {
    assert.deepEqual(parseInlines('a **b'), [{ kind: 'text', text: 'a **b' }]);
});

test('a fenced block keeps its lines and markup literally, and an unclosed one runs to the end', () => {
    assert.deepEqual(parseMarkdown('```\nwhile (vornFrei()) {\n  # kein Titel\n}\n```\nDanach'), [
        { kind: 'code', text: 'while (vornFrei()) {\n  # kein Titel\n}' },
        { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Danach' }] },
    ]);
    assert.deepEqual(parseMarkdown('```\nx\ny'), [{ kind: 'code', text: 'x\ny' }]);
});

test('raw HTML is plain text', () => {
    assert.deepEqual(parseMarkdown('<script>alert(1)</script>'), [
        { kind: 'paragraph', inlines: [{ kind: 'text', text: '<script>alert(1)</script>' }] },
    ]);
});

test('empty input has no blocks and firstHeading reads the level 1 heading only', () => {
    assert.deepEqual(parseMarkdown(''), []);
    assert.equal(firstHeading(parseMarkdown('## Unter\n# Haupt **fett**')), 'Haupt fett');
    assert.equal(firstHeading(parseMarkdown('Nur Text')), undefined);
});
