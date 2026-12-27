import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { itemsInClip } from '../src/clips/page-clips';
import { ClipLayer } from '../src/engine/clip-layer';
import { LassoManager } from '../src/engine/lasso-manager';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { createTape } from '../src/tape/page-tapes';
import { DEFAULT_LASSO_FILTER, LassoFilterSettings, PageTape, Point, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';

const p = (x: number, y: number): Point => ({ x, y, pressure: 0.5, time: 0 });
const pen = (id: string, points: Point[]): Stroke => ({ id, points, style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 } });
/** 200 px long, 40 px high, with writing on it. */
const strip = (y = 100): PageTape => ({ ...createTape([p(100, y), p(300, y)], 40, '#FDE9A9'), strokes: [pen('ink', [p(150, y), p(200, y)])] });

function rig(strokes: Stroke[], tapes: PageTape[] | undefined) {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.strokes = strokes;
	if (tapes) page.tapes = tapes;
	const root = new FakeElement();
	let depth = 0;
	let rendered = 0;
	let snap: ReturnType<NotebookEngine['snapshotPage']> = null;
	const host = {
		beginEdit: () => { if (depth++ === 0) snap = engine.snapshotPage(page.id); },
		endEdit: () => { if (--depth === 0 && snap) engine.commitPageEdit(snap); },
		requestRedraw: () => {},
		renderImages: () => {},
		renderTapes: () => { rendered++; },
	};
	const lasso = new LassoManager(root as unknown as HTMLElement, page, {
		...host,
		getColors: () => ['#111111'],
		getTapeColors: () => ['#F8C8DC', '#BFDDF5'],
		getCanvasPoint: () => ({ x: 0, y: 0 }),
	});
	const select = (filter: LassoFilterSettings = DEFAULT_LASSO_FILTER, to = { x: 400, y: 200 }) => {
		lasso.startDrawing(50, 50);
		lasso.updateDrawing(to.x, to.y, 'rectangle');
		return lasso.finishDrawing('rectangle', filter);
	};
	/** Opens the colour popup and picks its first colour. */
	const pickColour = () => {
		const click = (el: FakeElement) => el.listeners.get('click')!.forEach((f) => f({ stopPropagation() {} }));
		click(root.findAll('betternotebook-lasso-action-btn')[0]!);
		const swatches = root.findAll('betternotebook-lasso-color-swatch');
		click(swatches[0]!);
		return swatches.length;
	};
	return { engine, page, root, host, lasso, select, pickColour, rendered: () => rendered };
}
const only = (over: Partial<LassoFilterSettings>): LassoFilterSettings => ({
	all: false, handwriting: false, highlighter: false, shapes: false, images: false, texts: false, tapes: false, ...over,
});

describe('lasso with study tape', () => {
	beforeEach(() => { LassoManager.clipboard = null; });

	it('selects a strip like a stroke; the filter separates it from the content', () => {
		const r = rig([pen('s', [p(100, 100), p(300, 100)])], [strip(), strip(600)]);
		assert.equal(r.select(), true);
		assert.deepEqual([r.lasso.getActiveSelection()!.strokes.length, r.lasso.getActiveSelection()!.tapes.length], [1, 1]);
		r.select(only({ tapes: true }));
		assert.deepEqual([r.lasso.getActiveSelection()!.strokes.length, r.lasso.getActiveSelection()!.tapes.length], [0, 1]);
		r.select(only({ handwriting: true }));
		assert.deepEqual([r.lasso.getActiveSelection()!.strokes.length, r.lasso.getActiveSelection()!.tapes.length], [1, 0]);
		// A filter saved before 1.11 has no such field
		const old = only({ handwriting: true });
		delete old.tapes;
		r.select(old);
		assert.equal(r.lasso.getActiveSelection()!.tapes.length, 1);
		assert.equal(r.select(DEFAULT_LASSO_FILTER, { x: 180, y: 200 }), false, 'less than 60 % inside');
	});

	it('moves a strip with its writing in one undo step and keeps its id', () => {
		const t = strip();
		const r = rig([], [t]);
		r.select();
		r.lasso.startDragging(200, 100);
		r.lasso.updateDragging(210, 120);
		r.lasso.updateDragging(230, 150);
		r.lasso.finishDragging();
		const now = r.page.tapes![0]!;
		assert.deepEqual([now.id, now.points[0]!.x, now.points[0]!.y, now.strokes[0]!.points[0]!.x], [t.id, 130, 150, 180]);
		assert.equal(t.points[0]!.x, 100, 'the history keeps the original');
		assert.ok(r.rendered() >= 2);
		r.engine.undo();
		assert.equal(r.page.tapes![0], t);
		assert.equal(r.engine.canUndo(), false);
	});

	it('scales and turns from the start each time, without drift', () => {
		const t = strip();
		const r = rig([], [t]);
		r.select();
		const b = { ...r.lasso.getActiveSelection()!.bbox };
		r.lasso.startScaling('br');
		r.lasso.updateScaling(b.maxX + 300, b.maxY + 300);
		assert.ok(r.page.tapes![0]!.points[1]!.x > 350);
		r.lasso.updateScaling(b.maxX, b.maxY);
		r.lasso.finishScaling();
		const back = r.page.tapes![0]!;
		assert.ok(Math.abs(back.points[1]!.x - 300) < 1e-6 && Math.abs(back.width - 40) < 1e-6);

		r.lasso.startRotating();
		for (const a of [0.4, 1.1, Math.PI / 2]) r.lasso.updateRotating(a);
		assert.ok(Math.abs(r.page.tapes![0]!.points[0]!.x - r.page.tapes![0]!.points[1]!.x) < 1e-6);
		r.lasso.updateRotating(0);
		r.lasso.finishRotating();
		assert.ok(Math.abs(r.page.tapes![0]!.points[1]!.x - 300) < 1e-6);
		assert.deepEqual([t.points[1]!.x, t.width], [300, 40]);
	});

	it('duplicates, copies, pastes and deletes', () => {
		const t = strip();
		const r = rig([], [t]);
		r.select();
		r.lasso.duplicateSelection();
		assert.equal(r.page.tapes!.length, 2);
		assert.notEqual(r.page.tapes![1]!.id, t.id);
		assert.equal(r.page.tapes![1]!.points[0]!.x, 130);
		assert.equal(r.lasso.getActiveSelection()!.tapes[0], r.page.tapes![1]);
		r.lasso.copySelectionToClipboard();
		assert.equal(LassoManager.clipboardCount(), 1);
		assert.equal(LassoManager.hasClipboardContent(), true);
		r.lasso.deleteSelection();
		assert.deepEqual(r.page.tapes, [t]);

		const other = rig([], undefined);
		assert.equal(other.lasso.pasteClipboard({ x: 400, y: 500 }), true);
		other.lasso.pasteClipboard({ x: 400, y: 500 });
		const [a, b] = other.page.tapes!;
		assert.deepEqual([a!.points[0]!.x, a!.points[0]!.y], [300, 500]);
		assert.notEqual(a!.id, b!.id);
		assert.equal(other.rendered(), 2);
	});

	it('pastes a clipboard from before study tape', () => {
		LassoManager.clipboard = { strokes: [pen('s', [p(0, 0), p(20, 0)])], images: [] };
		const r = rig([], undefined);
		assert.equal(r.lasso.pasteClipboard(), true);
		assert.equal(r.page.strokes.length, 1);
		assert.equal('tapes' in r.page, false);
	});

	it('offers tape colours for strips alone, pen colours for a mixed selection', () => {
		const t = strip();
		const r = rig([], [t]);
		r.select();
		assert.equal(r.pickColour(), 2);
		assert.deepEqual([r.page.tapes![0]!.color, r.page.tapes![0]!.strokes[0]!.style.color], ['#F8C8DC', '#000000']);
		r.engine.undo();
		assert.equal(r.page.tapes![0], t);

		const mixed = rig([pen('s', [p(100, 100), p(300, 100)])], [strip()]);
		mixed.select();
		assert.equal(mixed.pickColour(), 1);
		assert.deepEqual([mixed.page.strokes[0]!.style.color, mixed.page.tapes![0]!.color], ['#111111', '#FDE9A9']);
	});
});

describe('excerpt frames with study tape', () => {
	it('a dragged frame takes the strips whose centre is inside', () => {
		const inside = strip(150);
		const outside = strip(600);
		const r = rig([], [inside, outside]);
		const clip = { id: 'a', name: 'a', x: 90, y: 100, width: 250, height: 100 };
		r.page.clips = [clip];
		assert.deepEqual(itemsInClip(r.page, clip, () => ({ width: 0, height: 0 }) as never).tapes, [inside]);

		const root = new FakeElement();
		const layer = new ClipLayer(root as unknown as HTMLElement, r.page, {
			...r.host,
			dims: () => ({ width: 794, height: 1123 }),
			toPage: (e) => ({ x: e.clientX, y: e.clientY }),
			layoutOf: () => ({ width: 0, height: 0 }) as never,
			copyLink: () => {},
			rename: () => {},
			onSelect: () => {},
			visibleArea: () => ({ minX: 0, minY: 0, maxX: 794, maxY: 1123 }),
		});
		layer.setLassoActive(true);
		const label = root.findAll('betternotebook-clip-label')[0]!;
		const fire = (type: string, x: number, y: number) =>
			(label.listeners.get(type) ?? []).slice().forEach((f) => f({ clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: 'pen', stopPropagation() {}, preventDefault() {} }));
		fire('pointerdown', 100, 95);
		fire('pointermove', 120, 105);
		fire('pointermove', 130, 115);
		fire('pointerup', 130, 115);
		assert.deepEqual([r.page.tapes![0]!.points[0]!.x, r.page.tapes![0]!.points[0]!.y, r.page.tapes![0]!.id], [130, 170, inside.id]);
		assert.equal(r.page.tapes![1], outside);
		assert.ok(r.rendered() >= 1);
		r.engine.undo();
		assert.equal(r.page.tapes![0], inside);
		assert.equal(r.engine.canUndo(), false);
	});
});
