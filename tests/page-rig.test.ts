import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ink, near, pageRig, picture, rectShape } from './helpers/page-rig';

describe('page rig: a page used like in Obsidian', () => {
	it('pen writes, undo removes, redo brings it back', () => {
		const r = pageRig();
		r.drag([[100, 100], [200, 120]]);
		assert.equal(r.strokes.length, 1);
		assert.ok(near(r.strokes[0]!.points.at(-1)!.x, 200));
		r.undo();
		assert.equal(r.strokes.length, 0);
		r.redo();
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 1);
	});
	it('holding the pen straightens a line', () => {
		const r = pageRig();
		r.down([100, 100]);
		for (let i = 1; i <= 10; i++) r.move([100 + i * 20, 100 + (i % 2)]);
		r.win.wait(500);
		r.up([300, 100]);
		assert.equal(r.strokes[0]!.shape?.type, 'line');
	});
	it('eraser, lasso, finger long press, image and shape all react', () => {
		const e = pageRig({ tool: 'eraser', page: { strokes: [ink([[100, 100], [200, 100]])] } });
		e.drag([[150, 80], [150, 120]]);
		assert.equal(e.strokes.length, 2);
		const l = pageRig({ tool: 'lasso', page: { strokes: [ink([[100, 100], [200, 100]])] }, style: { lassoMode: 'rectangle' } });
		l.drag([[80, 80], [220, 120]]);
		assert.equal(l.lasso.getActiveSelection()?.strokes.length, 1);
		const f = pageRig();
		f.down([300, 300], { device: 'touch' });
		f.win.wait(600);
		assert.equal(f.log.radial.length, 1);
		const i = pageRig({ page: { images: [picture(100, 100)] } });
		i.drag([[150, 140], [190, 160]], { device: 'mouse' });
		assert.equal(i.page.images[0]!.x, 140);
		const s = pageRig({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		s.tap([150, 100], { device: 'touch' });
		assert.ok(s.find('betternotebook-shape-handle').length > 0);
	});
	it('a removed page leaves no listener in the window', () => {
		const r = pageRig();
		r.destroy();
		assert.equal(r.win.listenerCount(), 0);
	});
});
