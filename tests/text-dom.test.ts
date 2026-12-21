import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	blocksToHtml,
	deleteRange,
	domFromPos,
	isCanonical,
	MiniNode,
	posFromDom,
	readBlocks,
	sliceBlocks,
	spliceBlocks,
	structureKey,
} from '../src/text/text-dom';
import { defaultStyle } from '../src/text/presets';
import { PageText, TextBlock } from '../src/types';

interface TNode extends MiniNode {
	childNodes: TNode[];
	attrs: Record<string, string>;
}

function el(name: string, attrs: Record<string, string> = {}, kids: TNode[] = []): TNode {
	return {
		nodeType: 1,
		nodeName: name.toUpperCase(),
		get textContent() {
			return kids.map((k) => k.textContent).join('');
		},
		childNodes: kids,
		attrs,
		getAttribute: (n) => attrs[n] ?? null,
	};
}

function txt(text: string): TNode {
	return { nodeType: 3, nodeName: '#text', textContent: text, childNodes: [], attrs: {} };
}

function decode(s: string): string {
	return s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

/** Just enough HTML parsing for what blocksToHtml writes. */
function parse(html: string): TNode {
	const root = el('div');
	const stack: TNode[] = [root];
	const re = /<(\/?)([a-z0-9]+)((?:\s+[a-z-]+="[^"]*")*)\s*>|([^<]+)/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html))) {
		const top = stack[stack.length - 1]!;
		if (m[4] !== undefined) {
			top.childNodes.push(txt(decode(m[4])));
		} else if (m[1]) {
			stack.pop();
		} else {
			const attrs: Record<string, string> = {};
			for (const a of m[3]!.matchAll(/([a-z-]+)="([^"]*)"/gi)) attrs[a[1]!] = decode(a[2]!);
			const node = el(m[2]!, attrs);
			top.childNodes.push(node);
			if (m[2]!.toLowerCase() !== 'br') stack.push(node);
		}
	}
	return root;
}

const box: PageText = {
	id: 't',
	x: 0,
	y: 0,
	width: 300,
	blocks: [],
	fontFamily: 'default',
	fontSize: 12,
	color: '#111111',
	style: defaultStyle(),
};
const D = 'DefaultFont, sans-serif';

const sample: TextBlock[] = [
	{ type: 'h', level: 1, runs: [{ text: 'Title' }] },
	{ type: 'h', level: 3, align: 'center', runs: [{ text: 'Sub' }] },
	{
		type: 'p',
		align: 'justify',
		runs: [
			{ text: 'plain ' },
			{ text: 'bold', bold: true },
			{ text: 'it', italic: true, underline: true },
			{ text: 'st', strike: true },
			{ text: 'red', color: '#ff0000', highlight: '#ffff00' },
			{ text: 'big', font: 'times', size: 18 },
			{ text: 'a\nb' },
		],
	},
	{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'one' }] },
	{ type: 'li', list: 'number', indent: 2, runs: [{ text: 'two' }] },
	{ type: 'li', list: 'check', indent: 1, checked: true, align: 'right', runs: [{ text: 'done' }] },
	{ type: 'p', runs: [{ text: '' }] },
	{ type: 'p', runs: [{ text: 'end\n', bold: true }] },
];

describe('text-dom', () => {
	it('round-trips every mark and block type', () => {
		const root = parse(blocksToHtml(sample, box, D));
		assert.deepEqual(readBlocks(root), sample);
		assert.equal(isCanonical(root), true);
	});

	it('writes the layout metrics as inline CSS', () => {
		const html = blocksToHtml(sample, box, D);
		// 12 pt = 16 px; H1 ×1.6 = 25.6 px; line height 1.35 × size
		assert.match(html, /font: bold 25\.6px DefaultFont, sans-serif; line-height: 34\.56px/);
		assert.match(html, /line-height: 21\.6px/);
		// Paragraph gap 0.4 × 25.6
		assert.match(html, /margin-bottom: 10\.24px/);
		// List indent (indent + 1) × 1.5 em at 16 px
		assert.match(html, /--bn-text-indent: 24px/);
		assert.match(html, /--bn-text-indent: 72px/);
		assert.match(html, /dir="auto"/);
		assert.match(html, /text-decoration: underline/);
		assert.match(html, /background-color: #ffff00/);
	});

	it('reads a bare text node in a block as a plain run', () => {
		const root = el('div', {}, [el('div', { 'data-type': 'p' }, [txt('Hi')])]);
		assert.deepEqual(readBlocks(root), [{ type: 'p', runs: [{ text: 'Hi' }] }]);
		assert.equal(isCanonical(root), false);
	});

	it('gives text nodes the marks of their nearest span', () => {
		const root = el('div', {}, [
			el('div', { 'data-type': 'p' }, [el('span', { 'data-b': '1', style: '' }, [el('i', {}, [txt('x')])])]),
		]);
		assert.deepEqual(readBlocks(root), [{ type: 'p', runs: [{ text: 'x', bold: true }] }]);
	});

	it('flattens a <b> without data attributes to plain text', () => {
		const root = el('div', {}, [el('div', { 'data-type': 'p' }, [txt('a'), el('b', {}, [txt('b')]), txt('c')])]);
		assert.deepEqual(readBlocks(root), [
			{ type: 'p', runs: [{ text: 'abc' }] },
		]);
	});

	it('reads <br> as a soft break and drops the trailing placeholder', () => {
		const root = el('div', {}, [
			el('div', { 'data-type': 'p' }, [txt('a'), el('br'), txt('b'), el('br')]),
			el('div', { 'data-type': 'p' }, [el('br')]),
		]);
		assert.deepEqual(readBlocks(root), [
			{ type: 'p', runs: [{ text: 'a\nb' }] },
			{ type: 'p', runs: [{ text: '' }] },
		]);
	});

	it('escapes markup in text and attributes', () => {
		const blocks: TextBlock[] = [
			{ type: 'p', runs: [{ text: '<script>alert(1)</script>', color: '"><img src=x>' }] },
		];
		const html = blocksToHtml(blocks, box, D);
		assert.ok(!html.includes('<script>'));
		assert.ok(!html.includes('<img'));
		assert.match(html, /&lt;script&gt;/);
		// An unsafe colour stays in the data but never reaches the CSS.
		assert.ok(!/color: "/.test(html));
		assert.deepEqual(readBlocks(parse(html)), blocks);
	});

	it('keeps invalid model values out of the inline CSS', () => {
		const evil = 'left; background: url(x)';
		const blocks = [
			{ type: 'p', align: evil, runs: [{ text: 'a', size: 'x; color: red' }] },
			{ type: 'li', list: 'bullet', indent: '0; color: red', runs: [{ text: 'b', size: -3, font: '"><b>x' }] },
			{ type: 'h', level: 1, runs: [{ text: 'c', size: Infinity }] },
		] as unknown as TextBlock[];
		const html = blocksToHtml(blocks, { ...box, fontSize: 'y' as unknown as number }, D);
		assert.ok(!html.includes('url('), html);
		assert.ok(!html.includes('NaN'), html);
		assert.ok(!html.includes('Infinity'), html);
		assert.ok(!/color: red/.test(html), html);
		assert.ok(!html.includes('<b>'), html);
		// Invalid sizes fall back to the 12 pt default (16 px), the indent to 0.
		assert.match(html, /font: 16px DefaultFont/);
		assert.match(html, /--bn-text-indent: 24px/);
		const back = readBlocks(parse(html));
		assert.equal(back[0]!.align, undefined);
		assert.equal(back[0]!.runs[0]!.size, undefined);
	});

	it('round-trips a caret inside the second span of the second block', () => {
		const blocks: TextBlock[] = [
			{ type: 'p', runs: [{ text: 'first' }] },
			{ type: 'p', runs: [{ text: 'ab' }, { text: 'cde', bold: true }] },
		];
		const root = parse(blocksToHtml(blocks, box, D));
		const pos = { block: 1, offset: 4 };
		const dom = domFromPos(root, pos);
		assert.equal(dom.node.textContent, 'cde');
		assert.equal(dom.offset, 2);
		assert.deepEqual(posFromDom(root, dom.node, dom.offset), pos);
	});

	it('maps positions around soft breaks and in empty blocks', () => {
		const blocks: TextBlock[] = [
			{ type: 'p', runs: [{ text: 'a\n' }] },
			{ type: 'p', runs: [{ text: '' }] },
			{ type: 'p', runs: [{ text: 'x\ny' }] },
		];
		const root = parse(blocksToHtml(blocks, box, D));
		for (const pos of [
			{ block: 0, offset: 0 },
			{ block: 0, offset: 1 },
			{ block: 0, offset: 2 },
			{ block: 1, offset: 0 },
			{ block: 2, offset: 2 },
			{ block: 2, offset: 3 },
		]) {
			const dom = domFromPos(root, pos);
			assert.deepEqual(posFromDom(root, dom.node, dom.offset), pos, JSON.stringify(pos));
		}
		// The root itself as the container
		assert.deepEqual(posFromDom(root, root, 1), { block: 1, offset: 0 });
		assert.deepEqual(posFromDom(root, root, 3), { block: 2, offset: 3 });
	});

	it('deletes, slices and splices ranges', () => {
		const blocks: TextBlock[] = [
			{ type: 'h', level: 2, runs: [{ text: 'Head' }] },
			{ type: 'p', runs: [{ text: 'body', bold: true }] },
		];
		const range = { start: { block: 0, offset: 2 }, end: { block: 1, offset: 2 } };
		assert.deepEqual(deleteRange(blocks, range), {
			blocks: [{ type: 'h', level: 2, runs: [{ text: 'He' }, { text: 'dy', bold: true }] }],
			pos: { block: 0, offset: 2 },
		});
		assert.deepEqual(sliceBlocks(blocks, range), [
			{ type: 'h', level: 2, runs: [{ text: 'ad' }] },
			{ type: 'p', runs: [{ text: 'bo', bold: true }] },
		]);
		const caret = { start: { block: 1, offset: 2 }, end: { block: 1, offset: 2 } };
		const one = spliceBlocks(blocks, caret, [{ type: 'p', runs: [{ text: 'XY' }] }]);
		assert.deepEqual(one.blocks[1], { type: 'p', runs: [{ text: 'bo', bold: true }, { text: 'XY' }, { text: 'dy', bold: true }] });
		assert.deepEqual(one.pos, { block: 1, offset: 4 });
		const two = spliceBlocks(blocks, caret, [
			{ type: 'p', runs: [{ text: 'X' }] },
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'Y' }] },
		]);
		assert.deepEqual(two.blocks.slice(1), [
			{ type: 'p', runs: [{ text: 'bo', bold: true }, { text: 'X' }] },
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'Y' }, { text: 'dy', bold: true }] },
		]);
		assert.deepEqual(two.pos, { block: 2, offset: 1 });
	});

	it('changes the structure key only with structure, not text', () => {
		const a: TextBlock[] = [{ type: 'p', runs: [{ text: 'ab', bold: true }] }];
		const b: TextBlock[] = [{ type: 'p', runs: [{ text: 'abc', bold: true }] }];
		const c: TextBlock[] = [{ type: 'h', level: 1, runs: [{ text: 'ab', bold: true }] }];
		assert.equal(structureKey(a), structureKey(b));
		assert.notEqual(structureKey(a), structureKey(c));
	});
});
