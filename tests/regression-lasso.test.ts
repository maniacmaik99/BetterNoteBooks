import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LassoManager, LassoManagerCallbacks } from '../src/engine/lasso-manager';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { NotebookPage, PageImage, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';

// Characterization tests: what the lasso does today, as the page canvas uses it.

const stroke = (id: string, pts: [number, number][], over: Partial<Stroke> = {}): Stroke => ({
	id,
	points: pts.map(([x, y], i) => ({ x, y, pressure: 0.5, time: i })),
	style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 },
	...over,
});

const image = (id: string, x: number, y: number, over: Partial<PageImage> = {}): PageImage => ({
	id,
	src: 'data:',
	x,
	y,
	width: 40,
	height: 40,
	...over,
});

/** A lasso around the box 50..250 x 50..250. */
const AROUND: [number, number][] = [
	[50, 50],
	[250, 50],
	[250, 250],
	[50, 250],
	[50, 60],
];

interface Rig {
	engine: NotebookEngine;
	page: NotebookPage;
	lasso: LassoManager;
	log: string[];
	redraws: unknown[];
}

/** Wires the manager like the page canvas does: beginEdit snapshots, endEdit commits one undo step. */
function rig(strokes: Stroke[], images: PageImage[]): Rig {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.strokes.push(...strokes);
	page.images.push(...images);
	const log: string[] = [];
	const redraws: unknown[] = [];
	let depth = 0;
	let snap: ReturnType<NotebookEngine['snapshotPage']> = null;
	const callbacks: LassoManagerCallbacks = {
		requestRedraw: (r) => redraws.push(r),
		renderImages: () => {},
		beginEdit: () => {
			log.push('begin');
			if (depth++ === 0) snap = engine.snapshotPage(page.id);
		},
		endEdit: () => {
			log.push('end');
			if (--depth === 0 && snap) engine.commitPageEdit(snap);
		},
		getColors: () => ['#ff0000', '#00ff00'],
		getCanvasPoint: () => ({ x: 0, y: 0 }),
	};
	const lasso = new LassoManager(new FakeElement() as unknown as HTMLElement, page, callbacks);
	return { engine, page, lasso, log, redraws };
}

function select(r: Rig): boolean {
	r.lasso.startDrawing(AROUND[0]![0], AROUND[0]![1]);
	for (const [x, y] of AROUND.slice(1)) r.lasso.updateDrawing(x, y, 'freehand');
	return r.lasso.finishDrawing('freehand');
}

const undoSteps = (e: NotebookEngine): number => {
	let n = 0;
	while (e.canUndo()) {
		e.undo();
		n++;
	}
	return n;
};

describe('regression: lasso selection', () => {
	beforeEach(() => {
		LassoManager.clipboard = null;
	});

	it('selects strokes and images inside a freehand loop and leaves outside ones alone', () => {
		const r = rig(
			[stroke('in', [[100, 100], [200, 200]]), stroke('out', [[400, 400], [500, 500]])],
			[image('imgIn', 120, 120), image('imgOut', 600, 600)],
		);
		assert.equal(select(r), true);
		const sel = r.lasso.getActiveSelection()!;
		assert.deepEqual(sel.strokes.map((s) => s.id), ['in']);
		assert.deepEqual(sel.images.map((i) => i.id), ['imgIn']);
		assert.equal(r.lasso.hasActiveSelection(), true);
	});

	it('returns false and selects nothing when the loop is empty', () => {
		const r = rig([stroke('out', [[400, 400], [500, 500]])], []);
		assert.equal(select(r), false);
		assert.equal(r.lasso.hasActiveSelection(), false);
	});

	it('does not select locked strokes or locked images', () => {
		const r = rig(
			[stroke('free', [[100, 100], [150, 150]]), stroke('locked', [[100, 200], [150, 220]], { isLocked: true })],
			[image('freeImg', 120, 120), image('lockedImg', 160, 160, { isLocked: true })],
		);
		select(r);
		const sel = r.lasso.getActiveSelection()!;
		assert.deepEqual(sel.strokes.map((s) => s.id), ['free']);
		assert.deepEqual(sel.images.map((i) => i.id), ['freeImg']);
	});

	it('selects a rotated image by its turned outline', () => {
		const r = rig([], [image('turned', 100, 100, { rotation: Math.PI / 4 })]);
		assert.equal(select(r), true);
		assert.equal(r.lasso.getActiveSelection()!.images[0]!.id, 'turned');
	});

	it('pads the selection box by 8 around the content', () => {
		const r = rig([stroke('a', [[100, 100], [200, 200]], { style: { color: '#000', width: 0, tool: 'pen', smoothing: 0 } })], []);
		select(r);
		const b = r.lasso.getActiveSelection()!.bbox;
		assert.deepEqual(b, { minX: 92, minY: 92, maxX: 208, maxY: 208 });
	});

	it('hit-tests the four corner handles and the selection box', () => {
		const r = rig([stroke('a', [[100, 100], [200, 200]], { style: { color: '#000', width: 0, tool: 'pen', smoothing: 0 } })], []);
		select(r);
		assert.equal(r.lasso.hitTestCornerHandle(92, 92), 'tl');
		assert.equal(r.lasso.hitTestCornerHandle(208, 92), 'tr');
		assert.equal(r.lasso.hitTestCornerHandle(208, 208), 'br');
		assert.equal(r.lasso.hitTestCornerHandle(92, 208), 'bl');
		assert.equal(r.lasso.hitTestCornerHandle(150, 150), null);
		assert.equal(r.lasso.isPointInsideSelection(150, 150), true);
		assert.equal(r.lasso.isPointInsideSelection(400, 400), false);
	});
});

describe('regression: lasso edits (each is one undo step)', () => {
	beforeEach(() => {
		LassoManager.clipboard = null;
	});

	const base = () =>
		rig([stroke('in', [[100, 100], [200, 200]]), stroke('out', [[400, 400], [500, 500]])], [image('img', 120, 120)]);

	it('drag moves strokes and images by the drag delta, as one step', () => {
		const r = base();
		select(r);
		r.lasso.startDragging(150, 150);
		r.lasso.updateDragging(160, 155);
		r.lasso.updateDragging(180, 170); // total delta 30, 20
		r.lasso.finishDragging();

		const moved = r.page.strokes.find((s) => s.id === 'in')!;
		assert.deepEqual(moved.points.map((p) => [p.x, p.y]), [[130, 120], [230, 220]]);
		const img = r.page.images[0]!;
		assert.deepEqual([img.x, img.y], [150, 140]);
		const untouched = r.page.strokes.find((s) => s.id === 'out')!;
		assert.deepEqual(untouched.points.map((p) => [p.x, p.y]), [[400, 400], [500, 500]]);
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		// undo restores the exact original positions (copy-on-write)
		assert.deepEqual(r.page.strokes.find((s) => s.id === 'in')!.points.map((p) => [p.x, p.y]), [[100, 100], [200, 200]]);
		assert.deepEqual([r.page.images[0]!.x, r.page.images[0]!.y], [120, 120]);
	});

	it('drag keeps the selection box in step with the content', () => {
		const r = base();
		select(r);
		const before = { ...r.lasso.getActiveSelection()!.bbox };
		r.lasso.startDragging(0, 0);
		r.lasso.updateDragging(10, 20);
		r.lasso.finishDragging();
		const after = r.lasso.getActiveSelection()!.bbox;
		assert.equal(after.minX, before.minX + 10);
		assert.equal(after.minY, before.minY + 20);
	});

	it('delete removes exactly the selection, as one step', () => {
		const r = base();
		select(r);
		r.lasso.deleteSelection();
		assert.deepEqual(r.page.strokes.map((s) => s.id), ['out']);
		assert.deepEqual(r.page.images, []);
		assert.equal(r.lasso.hasActiveSelection(), false);
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		assert.deepEqual(r.page.strokes.map((s) => s.id), ['in', 'out']);
		assert.equal(r.page.images.length, 1);
	});

	it('copy then paste adds copies with new ids at the target centre, as one step', () => {
		const r = base();
		select(r);
		r.lasso.copySelectionToClipboard();
		assert.equal(LassoManager.hasClipboardContent(), true);
		assert.deepEqual(r.log, [], 'copying changes nothing on the page');
		assert.equal(r.page.strokes.length, 2);

		// Clipboard content spans 100..200 / 120..160; paste centred on (500, 500)
		assert.equal(r.lasso.pasteClipboard({ x: 500, y: 500 }), true);
		assert.equal(r.page.strokes.length, 3);
		assert.equal(r.page.images.length, 2);
		const pasted = r.page.strokes[2]!;
		assert.ok(!['in', 'out'].includes(pasted.id));
		assert.ok(r.page.images[1]!.id !== 'img');
		const xs = pasted.points.map((p) => p.x);
		const ys = pasted.points.map((p) => p.y);
		// the pasted group is centred on the target (strokes and image together)
		const pastedImg = r.page.images[1]!;
		const minX = Math.min(...xs, pastedImg.x);
		const maxX = Math.max(...xs, pastedImg.x + pastedImg.width);
		const minY = Math.min(...ys, pastedImg.y);
		const maxY = Math.max(...ys, pastedImg.y + pastedImg.height);
		assert.ok(Math.abs((minX + maxX) / 2 - 500) < 3, `centre x ${(minX + maxX) / 2}`);
		assert.ok(Math.abs((minY + maxY) / 2 - 500) < 3, `centre y ${(minY + maxY) / 2}`);
		// the originals stay where they were
		assert.deepEqual(r.page.strokes[0]!.points.map((p) => p.x), [100, 200]);
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		assert.equal(r.page.strokes.length, 2);
	});

	it('paste without a clipboard does nothing', () => {
		const r = base();
		assert.equal(r.lasso.pasteClipboard(), false);
		assert.deepEqual(r.log, []);
	});

	it('paste without a target offsets by 30, 30', () => {
		const r = base();
		select(r);
		r.lasso.copySelectionToClipboard();
		r.lasso.pasteClipboard();
		assert.deepEqual(r.page.strokes[2]!.points.map((p) => [p.x, p.y]), [[130, 130], [230, 230]]);
	});

	it('duplicate offsets the copies by 30, 30 and selects them, as one step', () => {
		const r = base();
		select(r);
		r.lasso.duplicateSelection();
		assert.equal(r.page.strokes.length, 3);
		assert.equal(r.page.images.length, 2);
		const copy = r.page.strokes[2]!;
		assert.notEqual(copy.id, 'in');
		assert.deepEqual(copy.points.map((p) => [p.x, p.y]), [[130, 130], [230, 230]]);
		assert.deepEqual([r.page.images[1]!.x, r.page.images[1]!.y], [150, 150]);
		assert.deepEqual(r.lasso.getActiveSelection()!.strokes.map((s) => s.id), [copy.id]);
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
	});

	it('duplicates are unlocked and carry style', () => {
		const r = rig([stroke('a', [[100, 100], [150, 150]], { style: { color: '#123456', width: 5, tool: 'pen', smoothing: 0 } })], []);
		select(r);
		r.lasso.duplicateSelection();
		assert.equal(r.page.strokes[1]!.style.color, '#123456');
		assert.equal(r.page.strokes[1]!.isLocked, false);
	});

	it('recolour changes stroke colours of the selection only, as one step', () => {
		const r = base();
		select(r);
		(r.lasso as unknown as { applyColorToSelection(c: string): void }).applyColorToSelection('#ff0000');
		assert.equal(r.page.strokes.find((s) => s.id === 'in')!.style.color, '#ff0000');
		assert.equal(r.page.strokes.find((s) => s.id === 'out')!.style.color, '#000000');
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		assert.equal(r.page.strokes.find((s) => s.id === 'in')!.style.color, '#000000');
	});

	it('recolour also recolours the fill of filled shapes', () => {
		const shape: Stroke = {
			id: 'sh',
			points: [],
			style: { color: '#000000', width: 2, tool: 'shape', smoothing: 0 },
			shape: {
				type: 'rectangle',
				isClosed: true,
				hasFill: true,
				fillColor: '#000000',
				handles: [
					{ id: 'a', x: 100, y: 100, role: 'corner' },
					{ id: 'b', x: 200, y: 100, role: 'corner' },
					{ id: 'c', x: 200, y: 200, role: 'corner' },
					{ id: 'd', x: 100, y: 200, role: 'corner' },
				],
			},
		};
		const r = rig([shape], []);
		assert.equal(select(r), true);
		(r.lasso as unknown as { applyColorToSelection(c: string): void }).applyColorToSelection('#00ff00');
		assert.equal(r.page.strokes[0]!.shape!.fillColor, '#00ff00');
	});

	it('corner-handle scaling scales strokes and images about the opposite corner, as one step', () => {
		const r = rig(
			[stroke('a', [[100, 100], [200, 200]], { style: { color: '#000', width: 0, tool: 'pen', smoothing: 0 } })],
			[image('img', 100, 100, { width: 100, height: 100 })],
		);
		select(r);
		// box 92..208 (116 wide); dragging 'br' keeps the top-left corner (92, 92) fixed
		r.lasso.startScaling('br');
		r.lasso.updateScaling(92 + 2 * 116, 92 + 2 * 116); // factor 2
		r.lasso.finishScaling();

		const s = r.page.strokes[0]!;
		assert.deepEqual(s.points.map((p) => [p.x, p.y]), [[108, 108], [308, 308]]);
		const img = r.page.images[0]!;
		assert.deepEqual([img.x, img.y, img.width, img.height], [108, 108, 200, 200]);
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		assert.deepEqual(r.page.strokes[0]!.points.map((p) => [p.x, p.y]), [[100, 100], [200, 200]]);
	});

	it('scaling from the top-left handle keeps the bottom-right corner fixed', () => {
		const r = rig([stroke('a', [[100, 100], [200, 200]], { style: { color: '#000', width: 0, tool: 'pen', smoothing: 0 } })], []);
		select(r);
		r.lasso.startScaling('tl');
		r.lasso.updateScaling(208 - 58, 208 - 58); // half the 116 box
		r.lasso.finishScaling();
		const pts = r.page.strokes[0]!.points;
		assert.deepEqual(pts.map((p) => [p.x, p.y]), [[154, 154], [204, 204]]);
	});

	it('rotation turns strokes and images about the selection centre, as one step', () => {
		const r = rig(
			[stroke('a', [[100, 150], [200, 150]], { style: { color: '#000', width: 0, tool: 'pen', smoothing: 0 } })],
			[],
		);
		select(r);
		// box 92..208 x 142..158, centre (150, 150)
		assert.equal(r.lasso.startRotating(), true);
		const shown = r.lasso.updateRotating(Math.PI / 2);
		r.lasso.finishRotating();
		assert.ok(Math.abs(shown - Math.PI / 2) < 1e-9);
		const pts = r.page.strokes[0]!.points;
		assert.ok(Math.abs(pts[0]!.x - 150) < 1e-6 && Math.abs(pts[0]!.y - 100) < 1e-6, JSON.stringify(pts));
		assert.ok(Math.abs(pts[1]!.x - 150) < 1e-6 && Math.abs(pts[1]!.y - 200) < 1e-6, JSON.stringify(pts));
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(undoSteps(r.engine), 1);
		assert.deepEqual(r.page.strokes[0]!.points.map((p) => [p.x, p.y]), [[100, 150], [200, 150]]);
	});

	it('rotation turns an image about the centre and records its angle', () => {
		const r = rig([], [image('img', 130, 130, { width: 40, height: 40 })]);
		select(r);
		r.lasso.startRotating();
		r.lasso.updateRotating(Math.PI / 2);
		r.lasso.finishRotating();
		const img = r.page.images[0]!;
		assert.ok(Math.abs((img.rotation ?? 0) - Math.PI / 2) < 1e-9);
		// a single image rotates in place about its own centre
		assert.ok(Math.abs(img.x + img.width / 2 - 150) < 1e-6);
		assert.ok(Math.abs(img.y + img.height / 2 - 150) < 1e-6);
	});

	it('an edit without a selection does nothing', () => {
		const r = base();
		r.lasso.deleteSelection();
		r.lasso.duplicateSelection();
		r.lasso.startDragging(0, 0);
		assert.equal(r.lasso.startRotating(), false);
		assert.deepEqual(r.log, []);
		assert.equal(r.engine.canUndo(), false);
	});

	it('clearing the selection mid-drag closes the open undo step', () => {
		const r = base();
		select(r);
		r.lasso.startDragging(0, 0);
		r.lasso.updateDragging(5, 5);
		r.lasso.clearSelection();
		assert.deepEqual(r.log, ['begin', 'end']);
		assert.equal(r.lasso.hasActiveSelection(), false);
	});
});
