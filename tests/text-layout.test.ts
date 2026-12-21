import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hitTestBox, layoutText, Measure } from '../src/text/text-layout';
import { cssFont, fontStack, ptToPx } from '../src/text/fonts';
import { defaultStyle } from '../src/text/presets';
import { PageText, TextBlock } from '../src/types';

const D = 'DefaultFont, sans-serif';
const measure: Measure = (text, font) => {
	const px = Number(/([\d.]+)px/.exec(font)![1]);
	return text.length * px * 0.5;
};

function box(blocks: TextBlock[], over: Partial<PageText> = {}): PageText {
	return {
		id: 't',
		x: 0,
		y: 0,
		width: 108,
		blocks,
		fontFamily: 'default',
		fontSize: 12,
		color: '#000',
		style: { ...defaultStyle(), padding: 4, borderWidth: 0 },
		...over,
	};
}
const p = (text: string, extra: Partial<TextBlock> = {}): TextBlock =>
	({ type: 'p', runs: [{ text }], ...extra }) as TextBlock;

describe('layoutText', () => {
	it('wraps at spaces', () => {
		// content width 100, 8px per char: "aaaa bbbb" = 72, + " cccc" = 112 > 100
		const l = layoutText(box([p('aaaa bbbb cccc')]), measure, D);
		assert.equal(l.lines.length, 2);
		assert.equal(l.lines[1]!.runs[0]!.text, 'cccc');
	});

	it('breaks a too-long word by character', () => {
		const l = layoutText(box([p('abcdefghijklmnopqrstuvwxyz')]), measure, D);
		assert.ok(l.lines.length >= 2);
		assert.equal(l.lines.map((x) => x.runs.map((r) => r.text).join('')).join(''), 'abcdefghijklmnopqrstuvwxyz');
		for (const line of l.lines) assert.ok(line.runs.reduce((s, r) => s + r.width, 0) <= 100);
	});

	it('keeps a word whole across format runs', () => {
		// "un"+"believable" = 12 chars = 96px > 60 content; each piece fits alone, "unbelievable" does not fit with "x "
		const b: TextBlock = { type: 'p', runs: [{ text: 'xx un' }, { text: 'believ', bold: true }, { text: 'able' }] };
		const l = layoutText(box([b]), measure, D);
		const texts = l.lines.map((x) => x.runs.map((r) => r.text).join(''));
		assert.deepEqual(texts, ['xx', 'unbelievable']);
	});

	const lineTexts = (b: TextBlock) =>
		layoutText(box([b]), measure, D).lines.map((x) => x.runs.map((r) => r.text).join(''));

	it('breaks after a hyphen inside a word, keeping the hyphen on the first line', () => {
		assert.deepEqual(lineTexts(p('xx E-Mail-Adresse')), ['xx E-Mail-', 'Adresse']);
	});

	it('does not break after a hyphen before a digit or at the start of a word', () => {
		assert.deepEqual(lineTexts(p('xxxxxxxxx ab-12')), ['xxxxxxxxx', 'ab-12']);
		assert.deepEqual(lineTexts(p('xxxxxxxxx -abc')), ['xxxxxxxxx', '-abc']);
	});

	it('breaks between CJK characters', () => {
		assert.deepEqual(lineTexts(p('ab 中文中文中文中文中文')), ['ab 中文中文中文中文中', '文']);
	});

	it('breaks between Latin and CJK', () => {
		assert.deepEqual(lineTexts(p('xx abcdefghi漢字')), ['xx abcdefghi', '漢字']);
	});

	it('does not break before CJK closing punctuation', () => {
		assert.deepEqual(lineTexts(p('ab 中文中文中文中文中。')), ['ab 中文中文中文中文', '中。']);
	});

	it('finds a hyphen break across format runs', () => {
		const b: TextBlock = { type: 'p', runs: [{ text: 'xx E-' }, { text: 'Mail-', bold: true }, { text: 'Adresse' }] };
		assert.deepEqual(lineTexts(b), ['xx E-Mail-', 'Adresse']);
	});

	it('forced line break inside a run', () => {
		const l = layoutText(box([p('ab\ncd')]), measure, D);
		assert.equal(l.lines.length, 2);
	});

	it('mixed sizes share a baseline and use 1.35 x the largest', () => {
		const b: TextBlock = { type: 'p', runs: [{ text: 'a' }, { text: 'b', size: 24 }] };
		const l = layoutText(box([b]), measure, D);
		const line = l.lines[0]!;
		assert.ok(Math.abs(line.height - 1.35 * 32) < 1e-9);
		assert.equal(line.runs.length, 2);
		assert.equal(l.lines.length, 1);
	});

	it('h1 is 1.6x and bold', () => {
		const b: TextBlock = { type: 'h', level: 1, runs: [{ text: 'T' }] };
		const l = layoutText(box([b]), measure, D);
		assert.match(l.lines[0]!.runs[0]!.font, /bold 25\.6px/);
	});

	it('centre alignment', () => {
		const l = layoutText(box([p('abcd', { align: 'center' })]), measure, D);
		const w = 4 * 8;
		assert.equal(l.lines[0]!.runs[0]!.x, (100 - w) / 2);
	});

	it('justify widens spaces except on the last line', () => {
		const l = layoutText(box([p('aaaa bbbb cccc', { align: 'justify' })]), measure, D);
		const first = l.lines[0]!;
		const last = first.runs[first.runs.length - 1]!;
		assert.ok(Math.abs(last.x + last.width - 100) < 1e-9);
		assert.equal(l.lines[1]!.runs[0]!.x, 0);
	});

	it('list items hang behind their marker', () => {
		const li: TextBlock = { type: 'li', list: 'bullet', indent: 1, runs: [{ text: 'x' }] };
		const l = layoutText(box([li]), measure, D);
		assert.equal(l.lines[0]!.runs[0]!.x, 1.5 * 16 * 2);
		assert.equal(l.markers[0]!.kind, 'bullet');
	});

	it('numbers the second item "2."', () => {
		const li = (t: string): TextBlock => ({ type: 'li', list: 'number', indent: 0, runs: [{ text: t }] });
		const l = layoutText(box([li('a'), li('b')]), measure, D);
		assert.equal(l.markers[1]!.label, '2.');
	});

	it('rtl block is right-aligned', () => {
		const l = layoutText(box([p('مرحبا')]), measure, D);
		assert.equal(l.lines[0]!.rtl, true);
		const r = l.lines[0]!.runs[0]!;
		assert.ok(Math.abs(r.x + r.width - 100) < 1e-9);
	});

	it('height includes padding and border', () => {
		const b = box([p('a')], { style: { ...defaultStyle(), padding: 4, borderWidth: 1 } });
		const l = layoutText(b, measure, D);
		assert.equal(l.height, l.lines[0]!.height + 10);
		assert.equal(l.contentX, 5);
	});
});

describe('hitTestBox', () => {
	it('respects rotation', () => {
		const t = box([p('a')], { x: 0, y: 0, width: 200, rotation: Math.PI / 2 });
		const lay = () => layoutText(t, measure, D);
		const h = lay().height;
		const cx = 100;
		const cy = h / 2;
		// rotated 90deg: occupies x in cx +- h/2, y in cy +- 100
		assert.equal(hitTestBox([t], cx, cy + 90, lay), t);
		assert.equal(hitTestBox([t], 5, 5, lay), null);
	});

	it('front box wins over later back box and later over earlier', () => {
		const a = box([p('a')], { id: 'a', layer: 'front' });
		const b = box([p('b')], { id: 'b' });
		const c = box([p('c')], { id: 'c' });
		const lay = (t: PageText) => layoutText(t, measure, D);
		assert.equal(hitTestBox([a, b, c], 10, 10, lay)?.id, 'a');
		assert.equal(hitTestBox([b, c], 10, 10, lay)?.id, 'c');
	});
});

describe('fonts', () => {
	it('stacks', () => {
		assert.ok(fontStack('arial', D).includes('Liberation Sans'));
		assert.equal(fontStack('nope', D), D);
		assert.equal(fontStack('default', D), D);
		assert.equal(ptToPx(12), 16);
	});
	it('cssFont', () => {
		const b = box([]);
		assert.equal(cssFont({ text: '', italic: true, bold: true }, b, 1, D), `italic bold 16px ${D}`);
		assert.equal(cssFont({ text: '' }, b, 1.6, D), `bold 25.6px ${D}`);
	});
});
