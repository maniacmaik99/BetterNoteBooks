import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	applyMark,
	blockInfo,
	blockText,
	deleteBackward,
	deleteForward,
	effectiveAlign,
	indent,
	insertText,
	isEmpty,
	listNumbers,
	marksAt,
	normalize,
	outdent,
	setAlign,
	setBlockType,
	setMarks,
	splitBlock,
} from '../src/text/text-model';
import { TextBlock } from '../src/types';

const p = (...runs: TextBlock['runs']): TextBlock => ({ type: 'p', runs });
const range = (b: number, s: number, e: number, eb = b) => ({
	start: { block: b, offset: s },
	end: { block: eb, offset: e },
});

describe('text-model marks', () => {
	it('applies bold to a range', () => {
		const out = applyMark([p({ text: 'Hello world' })], range(0, 6, 11), { bold: true });
		assert.deepEqual(out[0]!.runs, [{ text: 'Hello ' }, { text: 'world', bold: true }]);
	});

	it('toggles bold off when already set everywhere', () => {
		const once = applyMark([p({ text: 'Hello world' })], range(0, 6, 11), { bold: true });
		const twice = applyMark(once, range(0, 6, 11), { bold: true });
		assert.deepEqual(twice[0]!.runs, [{ text: 'Hello world' }]);
	});

	it('sets bold everywhere when only partly bold', () => {
		const blocks = [p({ text: 'ab', bold: true }, { text: 'cd' })];
		const out = applyMark(blocks, range(0, 0, 4), { bold: true });
		assert.deepEqual(out[0]!.runs, [{ text: 'abcd', bold: true }]);
	});

	it('applies a size to a single letter', () => {
		const out = applyMark([p({ text: 'abc' })], range(0, 1, 2), { size: 20 });
		assert.deepEqual(out[0]!.runs, [{ text: 'a' }, { text: 'b', size: 20 }, { text: 'c' }]);
	});

	it('clears a colour with undefined', () => {
		const blocks = [p({ text: 'abc', color: '#f00' })];
		const out = applyMark(blocks, range(0, 0, 3), { color: undefined });
		assert.deepEqual(out[0]!.runs, [{ text: 'abc' }]);
	});

	it('sets a value property even if already set elsewhere', () => {
		const blocks = [p({ text: 'ab', color: '#f00' }, { text: 'cd' })];
		const out = applyMark(blocks, range(0, 0, 4), { color: '#f00' });
		assert.deepEqual(out[0]!.runs, [{ text: 'abcd', color: '#f00' }]);
	});

	it('works across blocks and does not mutate the input', () => {
		const blocks = [p({ text: 'ab' }), p({ text: 'cd' })];
		const copy = JSON.parse(JSON.stringify(blocks));
		const out = applyMark(blocks, range(0, 1, 1, 1), { italic: true });
		assert.deepEqual(out[0]!.runs, [{ text: 'a' }, { text: 'b', italic: true }]);
		assert.deepEqual(out[1]!.runs, [{ text: 'c', italic: true }, { text: 'd' }]);
		assert.deepEqual(blocks, copy);
	});

	it('marksAt reports mixed', () => {
		const blocks = [p({ text: 'ab', bold: true }, { text: 'cd' })];
		const m = marksAt(blocks, range(0, 0, 4));
		assert.equal(m.bold, 'mixed');
		assert.equal(m.italic, undefined);
	});

	it('marksAt returns the common value', () => {
		const blocks = [p({ text: 'ab', color: '#f00' }, { text: 'cd', color: '#f00' })];
		assert.equal(marksAt(blocks, range(0, 0, 4)).color, '#f00');
	});

	it('marksAt for a caret uses the character before it', () => {
		const blocks = [p({ text: 'ab' }, { text: 'cd', color: '#0f0' }, { text: 'ef' })];
		assert.equal(marksAt(blocks, range(0, 4, 4)).color, '#0f0');
		assert.equal(marksAt(blocks, range(0, 2, 2)).color, undefined);
	});
});

describe('text-model blocks', () => {
	const li = (indentLevel: 0 | 1 | 2, text = 'x'): TextBlock => ({
		type: 'li',
		list: 'bullet',
		indent: indentLevel,
		runs: [{ text }],
	});

	it('splitBlock at the end of a li keeps list and indent', () => {
		const r = splitBlock([li(1, 'abc')], { block: 0, offset: 3 });
		assert.equal(r.blocks.length, 2);
		assert.deepEqual(r.blocks[1], { type: 'li', list: 'bullet', indent: 1, runs: [{ text: '' }] });
		assert.deepEqual(r.pos, { block: 1, offset: 0 });
	});

	it('splitBlock splits the text and runs in the middle', () => {
		const r = splitBlock([p({ text: 'ab', bold: true }, { text: 'cd' })], { block: 0, offset: 1 });
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'a', bold: true }]);
		assert.deepEqual(r.blocks[1]!.runs, [{ text: 'b', bold: true }, { text: 'cd' }]);
	});

	it('splitBlock on an empty li gives a p', () => {
		const r = splitBlock([li(0, '')], { block: 0, offset: 0 });
		assert.equal(r.blocks.length, 1);
		assert.equal(r.blocks[0]!.type, 'p');
		assert.deepEqual(r.pos, { block: 0, offset: 0 });
	});

	it('splitBlock at the end of a heading gives a p', () => {
		const h: TextBlock = { type: 'h', level: 2, runs: [{ text: 'T' }] };
		const r = splitBlock([h], { block: 0, offset: 1 });
		assert.equal(r.blocks[1]!.type, 'p');
	});

	it('deleteBackward at 0 of a heading gives a p with the same runs', () => {
		const h: TextBlock = { type: 'h', level: 1, runs: [{ text: 'T', bold: true }] };
		const r = deleteBackward([h], { block: 0, offset: 0 });
		assert.deepEqual(r.blocks, [{ type: 'p', runs: [{ text: 'T', bold: true }] }]);
	});

	it('deleteBackward at 0 of a p merges into the previous block', () => {
		const r = deleteBackward([p({ text: 'ab' }), p({ text: 'cd', bold: true })], {
			block: 1,
			offset: 0,
		});
		assert.equal(r.blocks.length, 1);
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'ab' }, { text: 'cd', bold: true }]);
		assert.deepEqual(r.pos, { block: 0, offset: 2 });
	});

	it('deleteBackward removes a character', () => {
		const r = deleteBackward([p({ text: 'abc' })], { block: 0, offset: 2 });
		assert.equal(blockText(r.blocks[0]!), 'ac');
		assert.deepEqual(r.pos, { block: 0, offset: 1 });
	});

	it('indent leaves a p unchanged and clamps li to 2', () => {
		const blocks = [p({ text: 'a' }), li(2)];
		const out = indent(blocks, range(0, 0, 0, 1));
		assert.deepEqual(out[0], blocks[0]);
		assert.equal((out[1] as { indent: number }).indent, 2);
		const down = outdent([li(0)], range(0, 0, 0));
		assert.equal((down[0] as { indent: number }).indent, 0);
		const up = indent([li(0)], range(0, 0, 0));
		assert.equal((up[0] as { indent: number }).indent, 1);
	});

	it('setBlockType and setAlign keep runs', () => {
		const blocks = [p({ text: 'a', bold: true })];
		const h = setBlockType(blocks, range(0, 0, 0), { type: 'h', level: 2 });
		assert.deepEqual(h, [{ type: 'h', level: 2, runs: [{ text: 'a', bold: true }] }]);
		const l = setBlockType(h, range(0, 0, 0), { type: 'li', list: 'check' });
		assert.deepEqual(l[0], { type: 'li', list: 'check', indent: 0, runs: [{ text: 'a', bold: true }] });
		const c = setAlign(l, range(0, 0, 0), 'center');
		assert.equal(c[0]!.align, 'center');
		assert.equal('align' in setAlign(c, range(0, 0, 0), undefined)[0]!, false);
	});

	it('listNumbers numbers consecutive number items', () => {
		const n = (): TextBlock => ({ type: 'li', list: 'number', indent: 0, runs: [{ text: '' }] });
		assert.deepEqual(listNumbers([n(), n(), p({ text: '' }), n()]), [1, 2, null, 1]);
	});

	it('listNumbers continues past deeper items and restarts after shallower ones', () => {
		const mk = (list: 'number' | 'bullet', i: 0 | 1 | 2): TextBlock => ({
			type: 'li',
			list,
			indent: i,
			runs: [{ text: '' }],
		});
		const blocks = [mk('number', 0), mk('number', 1), mk('number', 1), mk('number', 0), mk('number', 1)];
		assert.deepEqual(listNumbers(blocks), [1, 1, 2, 2, 1]);
		assert.deepEqual(listNumbers([mk('number', 0), mk('bullet', 0), mk('number', 0)]), [1, null, 1]);
	});
});

describe('text-model editing', () => {
	it('normalize merges equal runs and drops empty ones', () => {
		const out = normalize([p({ text: 'a', bold: true }, { text: 'b', bold: true }, { text: '' })]);
		assert.deepEqual(out[0]!.runs, [{ text: 'ab', bold: true }]);
	});

	it('normalize keeps one empty run and an empty list becomes a p', () => {
		assert.deepEqual(normalize([p({ text: '' })])[0]!.runs, [{ text: '' }]);
		assert.deepEqual(normalize([]), [{ type: 'p', runs: [{ text: '' }] }]);
	});

	it('insertText with marks in the middle of a plain run', () => {
		const r = insertText([p({ text: 'abcd' })], { block: 0, offset: 2 }, 'X', { italic: true });
		assert.deepEqual(r.blocks[0]!.runs, [
			{ text: 'ab' },
			{ text: 'X', italic: true },
			{ text: 'cd' },
		]);
		assert.deepEqual(r.pos, { block: 0, offset: 3 });
	});

	it('insertText without marks merges into the plain run', () => {
		const r = insertText([p({ text: 'abcd' })], { block: 0, offset: 2 }, 'X', {});
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'abXcd' }]);
	});

	it('isEmpty', () => {
		assert.equal(isEmpty([p({ text: '' })]), true);
		assert.equal(isEmpty([p({ text: '' }), p({ text: 'a' })]), false);
	});
});

describe('blockInfo (formatting bar: paragraph type and alignment)', () => {
	const blocks: TextBlock[] = [
		{ type: 'h', level: 2, align: 'center', runs: [{ text: 'Title' }] },
		{ type: 'li', list: 'check', indent: 0, runs: [{ text: 'a' }] },
		{ type: 'li', list: 'check', indent: 1, align: 'center', runs: [{ text: 'b' }] },
		{ type: 'p', runs: [{ text: 'c' }] },
	];
	const at = (block: number, offset = 0) => ({ block, offset });

	it('names the caret block', () => {
		assert.deepEqual(blockInfo(blocks, { start: at(0, 2), end: at(0, 2) }), { kind: 'h2', align: 'center', rtl: false });
		assert.deepEqual(blockInfo(blocks, { start: at(3), end: at(3) }), { kind: 'p', align: undefined, rtl: false });
	});

	it('is mixed across different blocks, in either direction', () => {
		assert.deepEqual(blockInfo(blocks, { start: at(1), end: at(2, 1) }), { kind: 'check', align: 'mixed', rtl: false });
		assert.deepEqual(blockInfo(blocks, { start: at(3, 1), end: at(2) }), { kind: 'mixed', align: 'mixed', rtl: false });
		assert.deepEqual(blockInfo(blocks, { start: at(0), end: at(2) }), { kind: 'mixed', align: 'mixed', rtl: false });
	});
});

describe('text model: setMarks (composed text gets the pending marks)', () => {
	it('sets flags and values exactly and clears keys given as null', () => {
		const blocks: TextBlock[] = [{ type: 'p', runs: [{ text: 'ab', italic: true }, { text: 'cd', bold: true, italic: true }] }];
		const out = setMarks(blocks, { start: { block: 0, offset: 1 }, end: { block: 0, offset: 3 } }, { bold: true, italic: null, color: '#f00' });
		assert.deepEqual(out[0]!.runs, [
			{ text: 'a', italic: true },
			{ text: 'bc', bold: true, color: '#f00' },
			{ text: 'd', bold: true, italic: true },
		]);
	});

	it('a collapsed range changes nothing', () => {
		const blocks: TextBlock[] = [{ type: 'p', runs: [{ text: 'ab' }] }];
		assert.equal(setMarks(blocks, { start: { block: 0, offset: 1 }, end: { block: 0, offset: 1 } }, { bold: true }), blocks);
	});
});

describe('text model: deleteForward', () => {
	it('removes the character after the caret (a surrogate pair whole)', () => {
		const r = deleteForward([{ type: 'p', runs: [{ text: 'a😀b' }] }], { block: 0, offset: 1 });
		assert.deepEqual(r.blocks[0]!.runs, [{ text: 'ab' }]);
		assert.deepEqual(r.pos, { block: 0, offset: 1 });
	});

	it('at the end of a block joins the next one; this block keeps its type and the marks stay', () => {
		const blocks: TextBlock[] = [
			{ type: 'h', level: 2, runs: [{ text: 'Title' }] },
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'item', bold: true }] },
			{ type: 'p', runs: [{ text: 'z' }] },
		];
		const r = deleteForward(blocks, { block: 0, offset: 5 });
		assert.deepEqual(r.blocks, [
			{ type: 'h', level: 2, runs: [{ text: 'Title' }, { text: 'item', bold: true }] },
			{ type: 'p', runs: [{ text: 'z' }] },
		]);
		assert.deepEqual(r.pos, { block: 0, offset: 5 });
	});

	it('at the end of the last block does nothing', () => {
		const blocks: TextBlock[] = [{ type: 'p', runs: [{ text: 'a' }] }];
		assert.equal(deleteForward(blocks, { block: 0, offset: 1 }).blocks, blocks);
	});
});

describe('text model: effective alignment', () => {
	it('is the block align, or the start of the text direction', () => {
		assert.equal(effectiveAlign(undefined, false), 'left');
		assert.equal(effectiveAlign(undefined, true), 'right');
		assert.equal(effectiveAlign('center', true), 'center');
	});
});

describe('text model: blockInfo direction', () => {
	it('reports a right-to-left first block, so the bar can show its effective alignment', () => {
		const sel = { start: { block: 0, offset: 0 }, end: { block: 0, offset: 0 } };
		assert.equal(blockInfo([{ type: 'p', runs: [{ text: 'مرحبا' }] }], sel).rtl, true);
		assert.equal(blockInfo([{ type: 'p', runs: [{ text: 'hello' }] }], sel).rtl, false);
	});
});
