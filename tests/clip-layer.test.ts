import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClipLayer } from '../src/engine/clip-layer';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { PageClip, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';

const stroke = (id: string, x: number, y: number, over: Partial<Stroke> = {}): Stroke => ({
	id,
	points: [{ x, y, pressure: 0.5, time: 0 }, { x: x + 40, y, pressure: 0.5, time: 1 }],
	style: { color: '#000', width: 2, tool: 'pen', smoothing: 0 },
	...over,
});

function rig(always = true) {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.strokes = [stroke('in', 120, 150), stroke('locked', 120, 170, { isLocked: true }), stroke('out', 500, 500)];
	const root = new FakeElement();
	const links: PageClip[] = [];
	let visible = { minX: 0, minY: 0, maxX: 794, maxY: 1123 };
	let depth = 0;
	let snap: ReturnType<NotebookEngine['snapshotPage']> = null;
	const layer = new ClipLayer(root as unknown as HTMLElement, page, {
		dims: () => ({ width: 794, height: 1123 }),
		beginEdit: () => { if (depth++ === 0) snap = engine.snapshotPage(page.id); },
		endEdit: () => { if (--depth === 0 && snap) engine.commitPageEdit(snap); },
		toPage: (e) => ({ x: e.clientX, y: e.clientY }),
		requestRedraw: () => {},
		renderImages: () => {},
		layoutOf: () => ({ width: 0, height: 0 }) as never,
		copyLink: (c) => links.push(c),
		rename: (_c, done) => done('Trick'),
		onSelect: () => {},
		visibleArea: () => visible,
	});
	layer.setAlwaysShown(always);
	layer.setLassoActive(true);
	const fire = (el: FakeElement, type: string, x = 0, y = 0) =>
		(el.listeners.get(type) ?? []).slice().forEach((f) => f({ clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: 'pen', stopPropagation() {}, preventDefault() {} }));
	const one = (cls: string) => root.findAll(cls)[0]!;
	const bar = (icon: string) => root.findAll('betternotebook-lasso-action-btn').find((b) => b.dataset.action === icon)!;
	const undoSteps = () => { let n = 0; while (engine.undo()) n++; return n; };
	return { view: (v: typeof visible) => { visible = v; }, engine, page, root, layer, links, fire, one, bar, undoSteps, open: () => depth, points: (id: string) => page.strokes.find((s) => s.id === id)!.points[0]! };
}
const RECT = { minX: 100, minY: 100, maxX: 300, maxY: 200 };

describe('excerpt frames', () => {
	it('creates a frame in one step, copies its link and selects it', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		assert.deepEqual(r.page.clips?.map(({ x, y, width, height }) => [x, y, width, height]), [[100, 100, 200, 100]]);
		assert.equal(r.page.clips![0]!.name, 'Excerpt 1');
		assert.equal(r.links.length, 1);
		assert.equal(r.root.findAll('betternotebook-clip-bar').length, 1);
		assert.equal(r.undoSteps(), 1);
	});

	it('copies the link again instead of stacking a second frame on the same spot', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		r.layer.createFrom(RECT);
		assert.equal(r.page.clips!.length, 1);
		assert.equal(r.links[1]!.id, r.links[0]!.id);
	});

	it('numbers new frames without reusing a name on the page', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		r.layer.createFrom({ ...RECT, minY: 300, maxY: 400 });
		assert.deepEqual(r.page.clips!.map((c) => c.name), ['Excerpt 1', 'Excerpt 2']);
	});

	it('moves frame and contents together in one step; locked and outside items stay', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		const before = r.page.strokes[0]!;
		const label = r.one('betternotebook-clip-label');
		r.fire(label, 'pointerdown', 110, 90);
		r.fire(label, 'pointermove', 130, 100);
		r.fire(label, 'pointermove', 160, 120);
		r.fire(label, 'pointerup', 160, 120);
		assert.deepEqual([r.page.clips![0]!.x, r.page.clips![0]!.y], [150, 130]);
		assert.deepEqual([r.points('in').x, r.points('in').y], [170, 180]);
		assert.equal(r.points('locked').x, 120);
		assert.equal(r.points('out').x, 500);
		assert.equal(before.points[0]!.x, 120, 'the history keeps the original');
		assert.equal(r.undoSteps(), 2);
		assert.equal(r.points('in').x, 120);
	});

	it('stops at the page edge without pushing the contents on', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		const label = r.one('betternotebook-clip-label');
		r.fire(label, 'pointerdown', 110, 90);
		r.fire(label, 'pointermove', -900, 90);
		r.fire(label, 'pointerup', -900, 90);
		assert.equal(r.page.clips![0]!.x, 0);
		assert.equal(r.points('in').x, 20);
	});

	it('closes the undo step when the drag is cancelled or the tool changes', () => {
		for (const end of ['cancel', 'tool'] as const) {
			const r = rig();
			r.layer.createFrom(RECT);
			const label = r.one('betternotebook-clip-label');
			r.fire(label, 'pointerdown', 110, 90);
			r.fire(label, 'pointermove', 140, 90);
			if (end === 'cancel') r.fire(label, 'pointercancel');
			else r.layer.setLassoActive(false);
			assert.equal(r.open(), 0, end);
			assert.equal(r.undoSteps(), 2, end);
		}
	});

	it('a tap on the label selects without an undo step', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		r.layer.select(null);
		assert.equal(r.root.findAll('betternotebook-clip-bar').length, 0);
		const label = r.one('betternotebook-clip-label');
		r.fire(label, 'pointerdown', 110, 90);
		r.fire(label, 'pointerup', 110, 90);
		assert.equal(r.root.findAll('betternotebook-clip-bar').length, 1);
		assert.equal(r.undoSteps(), 1);
	});

	it('resizes the area and leaves the handwriting alone', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		const handle = r.root.findAll('role-br')[0]!;
		r.fire(handle, 'pointerdown', 300, 200);
		r.fire(handle, 'pointermove', 400, 260);
		r.fire(handle, 'pointerup', 400, 260);
		assert.deepEqual([r.page.clips![0]!.width, r.page.clips![0]!.height], [300, 160]);
		assert.equal(r.points('in').x, 120);
		assert.equal(r.undoSteps(), 2);
	});

	it('renames, copies the link and removes; the ink stays', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		r.fire(r.bar('rename'), 'click');
		assert.equal(r.page.clips![0]!.name, 'Trick');
		assert.equal(r.links[0]!.name, 'Excerpt 1');
		r.fire(r.bar('copy'), 'click');
		assert.equal(r.links.length, 2);
		r.fire(r.bar('remove'), 'click');
		assert.deepEqual(r.page.clips, []);
		assert.equal(r.page.strokes.length, 3);
		assert.equal(r.root.findAll('betternotebook-clip-frame').length, 0);
		assert.equal(r.undoSteps(), 3);
	});

	it('undo of "create" also takes its bar and handles away', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		r.engine.undo();
		r.layer.render();
		for (const cls of ['betternotebook-clip-frame', 'betternotebook-clip-bar', 'betternotebook-lasso-handle']) assert.equal(r.root.findAll(cls).length, 0, cls);
	});

	it('undo in the middle of a drag leaves no step open and keeps redo', () => {
		for (const part of ['label', 'handle'] as const) {
			const r = rig();
			r.layer.createFrom(RECT);
			const el = part === 'label' ? r.one('betternotebook-clip-label') : r.root.findAll('role-br')[0]!;
			r.fire(el, 'pointerdown', 300, 200);
			r.fire(el, 'pointermove', 340, 230);
			r.layer.finishGesture();
			assert.equal(r.open(), 0, part);
			r.engine.undo();
			r.layer.render();
			assert.equal(r.page.clips!.length, 1);
			assert.deepEqual([r.page.clips![0]!.x, r.page.clips![0]!.width], [100, 200]);
			assert.equal(r.engine.canRedo(), true);
		}
	});

	it('rebuilding the frames during a drag closes its step', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		const label = r.one('betternotebook-clip-label');
		r.fire(label, 'pointerdown', 110, 90);
		r.fire(label, 'pointermove', 140, 90);
		r.layer.render();
		assert.equal(r.open(), 0);
	});

	it('a second pointer cannot take over a drag', () => {
		const r = rig();
		r.layer.createFrom(RECT);
		const label = r.one('betternotebook-clip-label');
		r.fire(label, 'pointerdown', 110, 90);
		r.fire(label, 'pointermove', 140, 90);
		r.fire(r.root.findAll('role-br')[0]!, 'pointerdown', 330, 200);
		r.fire(label, 'pointerup', 140, 90);
		assert.equal(r.open(), 0);
		assert.equal(r.undoSteps(), 2);
	});

	it('hides a frame that is no longer on the page and never frames other content', () => {
		const r = rig();
		r.page.clips = [{ id: 'off', name: 'Off', x: 100, y: 1200, width: 200, height: 100 }];
		r.layer.render();
		assert.equal(r.root.findAll('betternotebook-clip-frame').length, 0);
		r.layer.createFrom({ minX: 700, minY: 100, maxX: 1100, maxY: 200 });
		const c = r.page.clips[1]!;
		assert.deepEqual([c.x, c.width], [700, 94]);
	});

	it('keeps the bar inside the visible part of the page and lets it wrap', () => {
		const r = rig();
		r.view({ minX: 0, minY: 0, maxX: 90, maxY: 1000 });
		r.layer.setZoom(0.5);
		r.layer.createFrom(RECT);
		const bar = r.one('betternotebook-clip-bar');
		assert.equal(bar.style.maxWidth, '29px', '90 page px at 50 % are 45 px on screen, less the margins');
		r.view({ minX: 0, minY: 0, maxX: 794, maxY: 1123 });
		r.layer.setZoom(1);
		// 100 px wide in the fake DOM: next to the left edge it stops at margin + half its width
		r.page.clips = [{ ...r.page.clips![0]!, x: 0, width: 30 }];
		r.layer.refreshBar();
		assert.equal(bar.style.left, '58px');
	});

	it('shows frames always, or only with the lasso', () => {
		const r = rig(false);
		r.layer.createFrom(RECT);
		const root = r.one('betternotebook-clip-overlay');
		assert.equal(root.hasClass('is-shown'), true);
		assert.equal(root.hasClass('is-interactive'), true);
		r.layer.setLassoActive(false);
		assert.equal(root.hasClass('is-shown'), false);
		assert.equal(root.hasClass('is-interactive'), false);
		assert.equal(r.root.findAll('betternotebook-clip-bar').length, 0);
		r.layer.setAlwaysShown(true);
		assert.equal(root.hasClass('is-shown'), true);
		assert.equal(root.hasClass('is-interactive'), false, 'the pen must write through the frame');
	});
});
