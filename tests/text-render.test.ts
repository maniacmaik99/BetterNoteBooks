import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { drawTextBox, drawTextLayer, textBoxBounds } from '../src/text/text-render';
import { layoutText, Measure } from '../src/text/text-layout';
import { defaultStyle } from '../src/text/presets';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { NotebookPage, PageText, Stroke, TextBlock, TextRun } from '../src/types';
import { Call, installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

const D = 'DefaultFont, sans-serif';
const measure: Measure = (text, font) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.5;

function box(runs: TextRun[], over: Partial<PageText> = {}, block: Partial<TextBlock> = {}): PageText {
	return {
		id: 't',
		x: 10,
		y: 20,
		width: 300,
		blocks: [{ type: 'p', runs, ...block } as TextBlock],
		fontFamily: 'default',
		fontSize: 12,
		color: '#111111',
		style: { ...defaultStyle(), padding: 4, borderWidth: 0 },
		...over,
	};
}

function draw(b: PageText) {
	const rec = recordingContext();
	drawTextBox(rec.ctx, b, layoutText(b, measure, D));
	return rec;
}

const texts = (calls: Call[]) => calls.filter((c) => c.op === 'fillText');

describe('drawTextBox', () => {
	it('draws each run with its own font and colour', () => {
		const { calls } = draw(box([{ text: 'plain ' }, { text: 'bold', bold: true, color: '#ff0000' }]));
		const [a, b] = texts(calls);
		assert.equal(a!.args[0], 'plain ');
		assert.equal(a!.fillStyle, '#111111');
		assert.equal(a!.font, `16px ${D}`);
		assert.equal(b!.args[0], 'bold');
		assert.equal(b!.fillStyle, '#ff0000');
		assert.equal(b!.font, `bold 16px ${D}`);
		// Absolute position: content origin plus run x
		assert.equal(a!.args[1], 4);
		assert.equal(b!.args[1], 4 + 6 * 8);
	});

	it('fills a highlight before the run text', () => {
		const { calls } = draw(box([{ text: 'mark', highlight: '#ffff00' }]));
		const hl = calls.findIndex((c) => c.op === 'fillRect' && c.fillStyle === '#ffff00');
		const txt = calls.findIndex((c) => c.op === 'fillText');
		assert.ok(hl >= 0 && hl < txt);
	});

	it('underlines below the baseline', () => {
		const b = box([{ text: 'under', underline: true }]);
		const layout = layoutText(b, measure, D);
		const rec = recordingContext();
		drawTextBox(rec.ctx, b, layout);
		const baseline = layout.contentY + layout.lines[0]!.baseline;
		const strokeAt = rec.calls.findIndex((c) => c.op === 'stroke' && c.strokeStyle === '#111111');
		assert.ok(strokeAt > 0);
		const move = rec.calls.slice(0, strokeAt).filter((c) => c.op === 'moveTo').pop()!;
		assert.ok((move.args[1] as number) > baseline);
	});

	it('strikes through above the baseline', () => {
		const b = box([{ text: 'gone', strike: true }]);
		const layout = layoutText(b, measure, D);
		const rec = recordingContext();
		drawTextBox(rec.ctx, b, layout);
		const baseline = layout.contentY + layout.lines[0]!.baseline;
		const strokeAt = rec.calls.findIndex((c) => c.op === 'stroke' && c.strokeStyle === '#111111');
		const move = rec.calls.slice(0, strokeAt).filter((c) => c.op === 'moveTo').pop()!;
		assert.ok((move.args[1] as number) < baseline);
	});

	it('fills the background with its opacity before the text', () => {
		const { calls } = draw(box([{ text: 'x' }], { style: { ...defaultStyle(), background: '#ff0000', backgroundOpacity: 0.5 } }));
		const bg = calls.findIndex((c) => c.op === 'fill' && c.fillStyle === '#ff0000' && c.globalAlpha === 0.5);
		const txt = calls.findIndex((c) => c.op === 'fillText');
		assert.ok(bg >= 0 && bg < txt);
		assert.equal(calls[txt]!.globalAlpha, 1);
	});

	it('draws the border in its colour and width', () => {
		const { calls } = draw(box([{ text: 'x' }], { style: { ...defaultStyle(), borderColor: '#00ff00', borderWidth: 2 } }));
		const border = calls.find((c) => c.op === 'stroke' && c.strokeStyle === '#00ff00');
		assert.equal(border?.lineWidth, 2);
	});

	it('rotates about the box centre', () => {
		const b = box([{ text: 'x' }], { rotation: Math.PI / 2 });
		const layout = layoutText(b, measure, D);
		const rec = recordingContext();
		drawTextBox(rec.ctx, b, layout);
		const translate = rec.calls.find((c) => c.op === 'translate')!;
		assert.deepEqual(translate.args, [b.x + layout.width / 2, b.y + layout.height / 2]);
		const rotate = rec.calls.find((c) => c.op === 'rotate')!;
		assert.equal(rotate.args[0], Math.PI / 2);
		assert.ok(rec.calls.indexOf(translate) < rec.calls.indexOf(rotate));
	});

	it('draws list markers', () => {
		const { calls } = draw(box([{ text: 'item' }], {}, { type: 'li', list: 'bullet', indent: 0 } as Partial<TextBlock>));
		assert.deepEqual(
			texts(calls).map((c) => c.args[0]),
			['item', '•'],
		);
		const checked = draw(box([{ text: 'done' }], {}, { type: 'li', list: 'check', indent: 0, checked: true } as Partial<TextBlock>));
		// The square and the tick
		assert.equal(checked.calls.filter((c) => c.op === 'stroke').length, 2);
	});
});

describe('drawTextLayer', () => {
	const a = box([{ text: 'behind' }], { id: 'a' });
	const b = box([{ text: 'front' }], { id: 'b', layer: 'front' });
	const c = box([{ text: 'editing' }], { id: 'c', layer: 'front' });

	it('draws only its layer and skips the box being edited', () => {
		const rec = recordingContext();
		drawTextLayer(rec.ctx, [a, b, c], 'front', measure, D, 'c');
		assert.deepEqual(
			texts(rec.calls).map((x) => x.args[0]),
			['front'],
		);
		const behind = recordingContext();
		drawTextLayer(behind.ctx, [a, b, c], 'behind', measure, D);
		assert.deepEqual(
			texts(behind.calls).map((x) => x.args[0]),
			['behind'],
		);
	});

	it('leaves out boxes outside the area', () => {
		const rec = recordingContext();
		drawTextLayer(rec.ctx, [a], 'behind', measure, D, undefined, { minX: 500, minY: 500, maxX: 600, maxY: 600 });
		assert.equal(rec.calls.length, 0);
	});

	it('bounds cover a rotated box', () => {
		const r = box([{ text: 'x' }], { x: 0, y: 0, width: 100, rotation: Math.PI / 2 });
		const layout = layoutText(r, measure, D);
		const bounds = textBoxBounds(r, layout);
		assert.ok(Math.abs(bounds.maxX - bounds.minX - layout.height) < 1e-9);
		assert.ok(Math.abs(bounds.maxY - bounds.minY - 100) < 1e-9);
	});
});

describe('drawWholePage with text', () => {
	const INK = '#112233';
	const MARKER = '#ffee00';
	const stroke = (tool: 'pen' | 'highlighter', color: string): Stroke => ({
		id: tool,
		points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 30, pressure: 0.5, time: i })),
		style: { color, width: 3, tool, smoothing: 0 },
	});
	const page: NotebookPage = {
		id: 'p',
		pageNumber: 1,
		title: '',
		format: 'a4',
		orientation: 'portrait',
		background: 'blank',
		strokes: [stroke('pen', INK), stroke('highlighter', MARKER)],
		images: [],
		texts: [box([{ text: 'front' }], { id: 'f', layer: 'front' }), box([{ text: 'behind' }], { id: 'b' })],
	};

	it('puts text behind under the highlighter and text in front over the ink', () => {
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, page, 1, () => null, false);
		const out: string[] = [];
		for (const c of rec.calls) {
			let l: string | null = null;
			if (c.op === 'fillText') l = `text:${String(c.args[0])}`;
			else if ((c.op === 'stroke' || c.op === 'fill') && (c.strokeStyle === INK || c.fillStyle === INK)) l = 'ink';
			else if ((c.op === 'stroke' || c.op === 'fill') && (c.strokeStyle === MARKER || c.fillStyle === MARKER)) l = 'highlighter';
			if (l && out[out.length - 1] !== l) out.push(l);
		}
		assert.deepEqual(out, ['text:behind', 'highlighter', 'ink', 'text:front']);
	});
});

describe('drawTextBox: highlight like a CSS background', () => {
	it('covers the font ascent to descent, not the whole line', () => {
		const b = box([{ text: 'mark', highlight: '#ffff00' }]);
		const layout = layoutText(b, measure, D);
		const rec = recordingContext();
		drawTextBox(rec.ctx, b, layout);
		const hl = rec.calls.find((c) => c.op === 'fillRect' && c.fillStyle === '#ffff00')!;
		const line = layout.lines[0]!;
		const baseline = layout.contentY + line.baseline;
		// fallback metrics: ascent 0.8, descent 0.2 of 16 px
		assert.ok(Math.abs((hl.args[1] as number) - (baseline - 12.8)) < 1e-9);
		assert.ok(Math.abs((hl.args[3] as number) - 16) < 1e-9);
	});
});

describe('drawTextLayer: partial redraws and broken boxes', () => {
	const many = (n: number) => box([{ text: Array.from({ length: n }, (_, i) => `line${i}`).join('\n') }], { x: 0, y: 0 });

	it('draws only the lines of a box that lie in the redrawn area', () => {
		const b = many(40);
		const all = recordingContext();
		drawTextLayer(all.ctx, [b], 'behind', measure, D);
		assert.equal(texts(all.calls).length, 40);
		const part = recordingContext();
		// lines are 21.6 px tall from y = 4: this area touches lines 4 (90.4–112) and 5 only
		drawTextLayer(part.ctx, [b], 'behind', measure, D, undefined, { minX: 0, minY: 100, maxX: 50, maxY: 115 });
		assert.deepEqual(texts(part.calls).map((c) => c.args[0]), ['line4', 'line5']);
	});

	it('culls the lines of a turned box in its own coordinates', () => {
		const b = { ...many(40), rotation: Math.PI };
		const layout = layoutText(b, measure, D);
		const part = recordingContext();
		// turned half a turn: the page top shows the box's last lines
		drawTextLayer(part.ctx, [b], 'behind', measure, D, undefined, { minX: 0, minY: 0, maxX: 300, maxY: 10 });
		const drawn = texts(part.calls).map((c) => c.args[0]);
		assert.ok(drawn.length >= 1 && drawn.length <= 2, String(drawn));
		assert.ok(drawn.includes('line39'));
		assert.ok(layout.height > 800);
	});

	it('skips a box that cannot be laid out and draws the others', () => {
		const broken = { ...box([{ text: 'x' }]), id: 'bad', blocks: null } as unknown as PageText;
		const good = box([{ text: 'ok' }], { id: 'good' });
		const rec = recordingContext();
		const error = console.error;
		console.error = () => {};
		try {
			assert.doesNotThrow(() => drawTextLayer(rec.ctx, [broken, good], 'behind', measure, D));
		} finally {
			console.error = error;
		}
		assert.deepEqual(texts(rec.calls).map((c) => c.args[0]), ['ok']);
		const saves = rec.calls.filter((c) => c.op === 'save').length;
		assert.equal(saves, rec.calls.filter((c) => c.op === 'restore').length);
	});
});
