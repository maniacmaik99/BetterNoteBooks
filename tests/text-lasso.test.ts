import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LassoManager, LassoManagerCallbacks } from '../src/engine/lasso-manager';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { layoutText, Layout, Measure } from '../src/text/text-layout';
import { defaultStyle } from '../src/text/presets';
import {
	recolorTextBox,
	rotateTextBox,
	scaleTextBox,
	selectableTexts,
	textCenterInPolygon,
} from '../src/utils/lasso-geometry';
import { NotebookPage, PageText, TextRun } from '../src/types';
import { FakeElement } from './helpers/fake-dom';

const STACK = 'sans-serif';
const measure: Measure = (text, font) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.5;
const layoutOf = (t: PageText): Layout => layoutText(t, measure, STACK);

function box(id: string, x: number, y: number, over: Partial<PageText> = {}, runs?: TextRun[]): PageText {
	return {
		id,
		x,
		y,
		width: 100,
		blocks: [{ type: 'p', runs: runs ?? [{ text: 'Hi' }] }],
		fontFamily: 'default',
		fontSize: 12,
		color: '#000000',
		style: defaultStyle(),
		...over,
	};
}

const SQUARE = [
	{ x: 0, y: 0 },
	{ x: 300, y: 0 },
	{ x: 300, y: 300 },
	{ x: 0, y: 300 },
];

describe('text lasso geometry', () => {
	it('scaleTextBox doubles width and distance from the origin, never sizes', () => {
		const b = box('a', 50, 30, { width: 100, fontSize: 14 }, [{ text: 'x', size: 20 }]);
		const s = scaleTextBox(b, 2, 2, { x: 10, y: 10 });
		assert.equal(s.width, 200);
		assert.equal(s.x, 90);
		assert.equal(s.y, 50);
		assert.equal(s.fontSize, 14);
		assert.equal((s.blocks[0]!.runs[0] as TextRun).size, 20);
		assert.notEqual(s, b, 'a new object');
		assert.equal(b.width, 100, 'the original stays');
	});

	it('scaleTextBox keeps a minimum width', () => {
		const s = scaleTextBox(box('a', 0, 0), 0.05, 1, { x: 0, y: 0 });
		assert.ok(s.width >= 40);
	});

	it('textCenterInPolygon checks the centre', () => {
		const b = box('a', 100, 100);
		assert.equal(textCenterInPolygon(b, layoutOf(b), SQUARE), true);
		const out = box('b', 280, 100);
		assert.equal(textCenterInPolygon(out, layoutOf(out), SQUARE), false, 'centre at x=330');
	});

	it('selectableTexts drops locked boxes', () => {
		const texts = [box('a', 0, 0), box('b', 0, 0, { isLocked: true })];
		assert.deepEqual(selectableTexts(texts).map((t) => t.id), ['a']);
	});

	it('recolour sets color, removes run colours and keeps highlights', () => {
		const b = box('a', 0, 0, {}, [
			{ text: 'r', color: '#ff0000' },
			{ text: 'h', color: '#00ff00', highlight: '#ffff00' },
		]);
		const c = recolorTextBox(b, '#123456');
		assert.equal(c.color, '#123456');
		const runs = c.blocks[0]!.runs;
		assert.equal(runs[0]!.color, undefined);
		assert.equal('color' in runs[1]!, false);
		assert.equal(runs[1]!.highlight, '#ffff00');
		assert.equal(b.blocks[0]!.runs[0]!.color, '#ff0000', 'the original stays');
	});

	it('rotateTextBox turns the centre about the pivot and adds to rotation', () => {
		const b = box('a', 100, 100, { rotation: 0.1 });
		const l = layoutOf(b);
		const r = rotateTextBox(b, l, { x: 100 + l.width / 2, y: 100 + l.height / 2 }, Math.PI / 2);
		assert.ok(Math.abs(r.x - 100) < 1e-9 && Math.abs(r.y - 100) < 1e-9, 'pivot at its centre: stays');
		assert.ok(Math.abs(r.rotation! - (0.1 + Math.PI / 2)) < 1e-9);
		const b2 = box('b', 0, 0, { width: 60 });
		const l2 = layoutOf(b2);
		const r2 = rotateTextBox(b2, l2, { x: 0, y: 0 }, Math.PI);
		// the centre (30, h/2) turns to (-30, -h/2): top-left (-60, -h)
		assert.ok(Math.abs(r2.x + 60) < 1e-9);
		assert.ok(Math.abs(r2.y + l2.height) < 1e-9);
	});
});

interface Rig {
	engine: NotebookEngine;
	page: NotebookPage;
	lasso: LassoManager;
	log: string[];
}

function rig(texts: PageText[]): Rig {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.texts = texts.slice();
	const log: string[] = [];
	let depth = 0;
	let snap: ReturnType<NotebookEngine['snapshotPage']> = null;
	const callbacks: LassoManagerCallbacks = {
		requestRedraw: () => {},
		renderImages: () => {},
		beginEdit: () => {
			log.push('begin');
			if (depth++ === 0) snap = engine.snapshotPage(page.id);
		},
		endEdit: () => {
			log.push('end');
			if (--depth === 0 && snap) engine.commitPageEdit(snap);
		},
		getColors: () => ['#ff0000'],
		getCanvasPoint: () => ({ x: 0, y: 0 }),
		textLayout: layoutOf,
	};
	const lasso = new LassoManager(new FakeElement() as unknown as HTMLElement, page, callbacks);
	return { engine, page, lasso, log };
}

function loop(r: Rig, pts: { x: number; y: number }[]): boolean {
	r.lasso.startDrawing(pts[0]!.x, pts[0]!.y);
	for (const p of pts.slice(1)) r.lasso.updateDrawing(p.x, p.y, 'freehand');
	r.lasso.updateDrawing(pts[0]!.x + 1, pts[0]!.y + 1, 'freehand');
	return r.lasso.finishDrawing('freehand');
}

function tap(r: Rig, x: number, y: number): boolean {
	r.lasso.startDrawing(x, y);
	r.lasso.updateDrawing(x + 1, y, 'freehand');
	return r.lasso.finishDrawing('freehand');
}

describe('lasso with text boxes', () => {
	beforeEach(() => {
		LassoManager.clipboard = null;
	});

	it('a freehand loop selects unlocked boxes whose centre lies inside', () => {
		const r = rig([box('in', 50, 50), box('out', 600, 600), box('locked', 60, 60, { isLocked: true })]);
		assert.equal(loop(r, SQUARE), true);
		assert.deepEqual(r.lasso.getActiveSelection()!.texts.map((t) => t.id), ['in']);
	});

	it('a rectangle selects boxes whose centre lies inside', () => {
		const r = rig([box('in', 50, 50), box('out', 250, 50)]);
		r.lasso.startDrawing(0, 0);
		r.lasso.updateDrawing(280, 200, 'rectangle');
		assert.equal(r.lasso.finishDrawing('rectangle'), true);
		assert.deepEqual(r.lasso.getActiveSelection()!.texts.map((t) => t.id), ['in']);
	});

	it('a tap on a box selects just that box; locked boxes are not selected', () => {
		const r = rig([box('under', 50, 50), box('top', 60, 55), box('locked', 400, 400, { isLocked: true })]);
		assert.equal(tap(r, 70, 60), true);
		assert.deepEqual(r.lasso.getActiveSelection()!.texts.map((t) => t.id), ['top']);
		assert.equal(tap(r, 410, 405), false);
		assert.equal(r.lasso.hasActiveSelection(), false);
	});

	const filtered = (filter: Parameters<LassoManager['finishDrawing']>[1]) => {
		const r = rig([box('in', 50, 50)]);
		r.lasso.startDrawing(0, 0);
		for (const p of SQUARE.slice(1)) r.lasso.updateDrawing(p.x, p.y, 'freehand');
		r.lasso.updateDrawing(1, 1, 'freehand');
		return { ok: r.lasso.finishDrawing('freehand', filter), r };
	};

	it('switching off the text box filter leaves boxes out', () => {
		const { ok } = filtered({ all: false, handwriting: true, highlighter: true, shapes: true, images: true, texts: false });
		assert.equal(ok, false);
	});

	it('switching off another filter (highlighter) still takes text boxes', () => {
		// Before 1.9.1 any filter dropped every text box: there was no row for them to switch back on
		const { ok, r } = filtered({ all: false, handwriting: true, highlighter: false, shapes: true, images: true, texts: true });
		assert.equal(ok, true);
		assert.deepEqual(r.lasso.getActiveSelection()!.texts.map((t) => t.id), ['in']);
	});

	it('filters saved before text boxes had a row count text boxes as on', () => {
		const { ok } = filtered({ all: false, handwriting: true, highlighter: false, shapes: true, images: true });
		assert.equal(ok, true);
	});

	it('moving replaces the box objects and is one undo step', () => {
		const original = box('a', 50, 50);
		const r = rig([original]);
		loop(r, SQUARE);
		r.lasso.startDragging(100, 100);
		r.lasso.updateDragging(110, 105);
		r.lasso.updateDragging(130, 120);
		r.lasso.finishDragging();
		const moved = r.page.texts![0]!;
		assert.notEqual(moved, original);
		assert.deepEqual([moved.x, moved.y], [80, 70]);
		assert.deepEqual([original.x, original.y], [50, 50]);
		assert.equal(r.lasso.getActiveSelection()!.texts[0], moved);
		assert.deepEqual(r.log, ['begin', 'end']);
		r.engine.undo();
		assert.equal(r.page.texts![0], original);
	});

	it('scaling changes position and width only', () => {
		const r = rig([box('a', 100, 100, { width: 100, fontSize: 12 })]);
		loop(r, SQUARE);
		const b = r.lasso.getActiveSelection()!.bbox;
		r.lasso.startScaling('br');
		r.lasso.updateScaling(b.minX + (b.maxX - b.minX) * 2, b.minY + (b.maxY - b.minY) * 2);
		r.lasso.finishScaling();
		const s = r.page.texts![0]!;
		assert.ok(Math.abs(s.width - 200) < 1e-6);
		assert.ok(Math.abs(s.x - (b.minX + (100 - b.minX) * 2)) < 1e-6);
		assert.equal(s.fontSize, 12);
		assert.equal(r.engine.canUndo(), true);
	});

	it('rotating adds to the rotation and turns about the selection centre', () => {
		const r = rig([box('a', 100, 100)]);
		loop(r, SQUARE);
		assert.equal(r.lasso.startRotating(), true);
		r.lasso.updateRotating(Math.PI / 2);
		r.lasso.finishRotating();
		const t = r.page.texts![0]!;
		assert.ok(Math.abs((t.rotation ?? 0) - Math.PI / 2) < 1e-9);
		// a lone box turns about its own centre
		assert.ok(Math.abs(t.x - 100) < 1e-6 && Math.abs(t.y - 100) < 1e-6);
	});

	it('recolour through the selection sets the box colour', () => {
		const r = rig([box('a', 50, 50, {}, [{ text: 'x', color: '#ff0000', highlight: '#ffff00' }])]);
		loop(r, SQUARE);
		(r.lasso as unknown as { applyColorToSelection(c: string): void }).applyColorToSelection('#0000ff');
		const t = r.page.texts![0]!;
		assert.equal(t.color, '#0000ff');
		assert.equal(t.blocks[0]!.runs[0]!.color, undefined);
		assert.equal(t.blocks[0]!.runs[0]!.highlight, '#ffff00');
	});

	it('delete removes selected boxes in one undo step', () => {
		const r = rig([box('in', 50, 50), box('out', 600, 600)]);
		loop(r, SQUARE);
		r.lasso.deleteSelection();
		assert.deepEqual(r.page.texts!.map((t) => t.id), ['out']);
		r.engine.undo();
		assert.deepEqual(r.page.texts!.map((t) => t.id), ['in', 'out']);
	});

	it('copy and paste and duplicate include boxes with new ids', () => {
		const r = rig([box('in', 50, 50, { isLocked: undefined })]);
		loop(r, SQUARE);
		r.lasso.copySelectionToClipboard();
		assert.equal(LassoManager.clipboard!.texts!.length, 1);
		assert.equal(LassoManager.hasClipboardContent(), true);
		r.lasso.pasteClipboard();
		assert.equal(r.page.texts!.length, 2);
		const pasted = r.page.texts![1]!;
		assert.notEqual(pasted.id, 'in');
		assert.deepEqual([pasted.x, pasted.y], [80, 80]);
		assert.deepEqual(r.lasso.getActiveSelection()!.texts, [pasted]);
		r.lasso.duplicateSelection();
		assert.equal(r.page.texts!.length, 3);
		assert.deepEqual([r.page.texts![2]!.x, r.page.texts![2]!.y], [110, 110]);
	});

	it('a clipboard without texts still pastes', () => {
		const r = rig([]);
		LassoManager.clipboard = {
			strokes: [
				{
					id: 's',
					points: [
						{ x: 10, y: 10 },
						{ x: 20, y: 20 },
					],
					style: { color: '#000', width: 2, tool: 'pen', smoothing: 0 },
				},
			],
			images: [],
		};
		assert.equal(r.lasso.pasteClipboard(), true);
		assert.equal(r.page.strokes.length, 1);
		assert.deepEqual(r.page.texts, []);
	});
});
