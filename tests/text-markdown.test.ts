import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyShortcuts, fromMarkdown, toMarkdown } from '../src/text/markdown';
import { TextBlock } from '../src/types';

const SAMPLE = '# T\n- a\n  - b\n1. c\n- [x] d\nplain **bold** *it*';

describe('markdown', () => {
	it('fromMarkdown converts blocks and inline marks', () => {
		assert.deepEqual(fromMarkdown(SAMPLE), [
			{ type: 'h', level: 1, runs: [{ text: 'T' }] },
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'a' }] },
			{ type: 'li', list: 'bullet', indent: 1, runs: [{ text: 'b' }] },
			{ type: 'li', list: 'number', indent: 0, runs: [{ text: 'c' }] },
			{ type: 'li', list: 'check', indent: 0, checked: true, runs: [{ text: 'd' }] },
			{
				type: 'p',
				runs: [
					{ text: 'plain ' },
					{ text: 'bold', bold: true },
					{ text: ' ' },
					{ text: 'it', italic: true },
				],
			},
		]);
	});

	it('an unclosed marker stays literal', () => {
		assert.deepEqual(fromMarkdown('**x'), [{ type: 'p', runs: [{ text: '**x' }] }]);
		assert.deepEqual(fromMarkdown('a * b'), [{ type: 'p', runs: [{ text: 'a * b' }] }]);
	});

	it('unchecked checkbox and empty lines', () => {
		const out = fromMarkdown('- [ ] t\n\nx');
		assert.deepEqual(out[0], { type: 'li', list: 'check', indent: 0, checked: false, runs: [{ text: 't' }] });
		assert.deepEqual(out[1], { type: 'p', runs: [{ text: '' }] });
	});

	it('round trips', () => {
		assert.equal(toMarkdown(fromMarkdown(SAMPLE)), SAMPLE);
		const bi = '***both*** and **b**';
		assert.equal(toMarkdown(fromMarkdown(bi)), bi);
	});
});

describe('applyShortcuts', () => {
	const p = (text: string): TextBlock => ({ type: 'p', runs: [{ text }] });

	it('# makes a heading', () => {
		const r = applyShortcuts([p('# ')], { block: 0, offset: 2 })!;
		assert.deepEqual(r.blocks, [{ type: 'h', level: 1, runs: [{ text: '' }] }]);
		assert.deepEqual(r.pos, { block: 0, offset: 0 });
		const h3 = applyShortcuts([p('### x')], { block: 0, offset: 4 })!;
		assert.deepEqual(h3.blocks, [{ type: 'h', level: 3, runs: [{ text: 'x' }] }]);
	});

	it('list shortcuts', () => {
		const cb = applyShortcuts([p('- [ ] ')], { block: 0, offset: 6 })!;
		assert.deepEqual(cb.blocks[0], { type: 'li', list: 'check', indent: 0, checked: false, runs: [{ text: '' }] });
		const num = applyShortcuts([p('1. ')], { block: 0, offset: 3 })!;
		assert.deepEqual(num.blocks[0], { type: 'li', list: 'number', indent: 0, runs: [{ text: '' }] });
		const bu = applyShortcuts([p('* ')], { block: 0, offset: 2 })!;
		assert.equal((bu.blocks[0] as { list: string }).list, 'bullet');
	});

	it('[ ] after a bullet turns it into a checkbox', () => {
		const bullet: TextBlock = { type: 'li', list: 'bullet', indent: 1, runs: [{ text: '[ ] ' }] };
		const r = applyShortcuts([bullet], { block: 0, offset: 4 })!;
		assert.deepEqual(r.blocks[0], { type: 'li', list: 'check', indent: 1, checked: false, runs: [{ text: '' }] });
	});

	it('**word** becomes bold', () => {
		const r = applyShortcuts([p('see **word**')], { block: 0, offset: 12 })!;
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'see ' }, { text: 'word', bold: true }]);
		assert.deepEqual(r.pos, { block: 0, offset: 8 });
	});

	it('*it* becomes italic', () => {
		const r = applyShortcuts([p('*it*')], { block: 0, offset: 4 })!;
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'it', italic: true }]);
		assert.deepEqual(r.pos, { block: 0, offset: 2 });
	});

	it('does nothing for spaced asterisks or half-typed bold', () => {
		assert.equal(applyShortcuts([p('a * b')], { block: 0, offset: 5 }), null);
		assert.equal(applyShortcuts([p('a * b *')], { block: 0, offset: 7 }), null);
		assert.equal(applyShortcuts([p('**word*')], { block: 0, offset: 7 }), null);
		assert.equal(applyShortcuts([p('plain')], { block: 0, offset: 5 }), null);
	});
});

describe('applyShortcuts: marks for what is typed next', () => {
	const at = (offset: number) => ({ block: 0, offset });

	it('after **fett** the text goes on without bold', () => {
		const r = applyShortcuts([{ type: 'p', runs: [{ text: 'Das ist **fett**' }] }], at(16))!;
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'Das ist ' }, { text: 'fett', bold: true }]);
		assert.ok(r.marks && 'bold' in r.marks);
		assert.equal(r.marks.bold, undefined);
	});

	it('after *kursiv* following bold text, neither bold nor italic go on', () => {
		const r = applyShortcuts(
			[{ type: 'p', runs: [{ text: 'a ' }, { text: 'fett', bold: true }, { text: ' und *kursiv*' }] }],
			at(19),
		)!;
		assert.deepEqual(r.blocks[0]!.runs.at(-1), { text: 'kursiv', italic: true });
		assert.ok(r.marks && 'italic' in r.marks);
		assert.equal(r.marks.italic, undefined);
	});

	it('inside bold text, *x* keeps bold going and ends only the italic', () => {
		const r = applyShortcuts([{ type: 'p', runs: [{ text: 'a *x*', bold: true }] }], at(5))!;
		assert.deepEqual(r.marks, { italic: undefined });
		assert.deepEqual(r.blocks[0]!.runs.at(-1), { text: 'x', bold: true, italic: true });
	});

	it('line-start shortcuts give no marks', () => {
		assert.equal(applyShortcuts([{ type: 'p', runs: [{ text: '# ' }] }], at(2))!.marks, undefined);
	});
});

describe('Markdown: literal asterisks and intraword italics', () => {
	const typed = (text: string) => applyShortcuts([{ type: 'p', runs: [{ text }] }], { block: 0, offset: text.length });

	it('typing 2*3*4 does not italicise the 3', () => {
		assert.equal(typed('2*3*'), null);
		assert.equal(typed('a*b*'), null);
	});

	it('an opening * after a space, punctuation or the line start still makes italics', () => {
		assert.deepEqual(typed('x *it*')!.blocks[0]!.runs, [{ text: 'x ' }, { text: 'it', italic: true }]);
		assert.deepEqual(typed('(*it*')!.blocks[0]!.runs, [{ text: '(' }, { text: 'it', italic: true }]);
		assert.deepEqual(typed('*it*')!.blocks[0]!.runs, [{ text: 'it', italic: true }]);
	});

	it('toMarkdown escapes * and \\, fromMarkdown reads them back', () => {
		const blocks: TextBlock[] = [
			{ type: 'p', runs: [{ text: '2*3*4 C:\\dir ' }, { text: 'a**b\\', bold: true }, { text: ' ' }, { text: '*x*', italic: true }] },
		];
		const md = toMarkdown(blocks);
		assert.equal(md, '2\\*3\\*4 C:\\\\dir **a\\*\\*b\\\\** *\\*x\\**');
		assert.deepEqual(fromMarkdown(md), blocks);
	});

	it('pasted Markdown keeps a backslash that escapes nothing', () => {
		assert.deepEqual(fromMarkdown('C:\\dir'), [{ type: 'p', runs: [{ text: 'C:\\dir' }] }]);
	});
});
