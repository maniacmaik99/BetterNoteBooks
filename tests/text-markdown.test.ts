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
