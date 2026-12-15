import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { placeFloatingBar, pageAreaInView } from '../src/utils/floating-bar';

const visible = { minX: 0, minY: 500, maxX: 800, maxY: 1100 };
const base = { barWidth: 300, barHeight: 34, visible, margin: 14, gap: 14 };

describe('placeFloatingBar', () => {
	it('sits above the shape when there is room', () => {
		const p = placeFloatingBar({ ...base, box: { minX: 300, minY: 700, maxX: 500, maxY: 800 } });
		assert.deepEqual(p, { x: 400, y: 686, below: false });
	});

	it('goes below when the visible top is too close', () => {
		const p = placeFloatingBar({ ...base, box: { minX: 300, minY: 520, maxX: 500, maxY: 600 } });
		assert.deepEqual(p, { x: 400, y: 614, below: true });
	});

	it('is clamped left and right inside the visible area', () => {
		const left = placeFloatingBar({ ...base, box: { minX: 0, minY: 700, maxX: 20, maxY: 800 } });
		assert.equal(left.x, 164);
		const right = placeFloatingBar({ ...base, box: { minX: 780, minY: 700, maxX: 800, maxY: 800 } });
		assert.equal(right.x, 636);
	});

	it('follows a horizontally scrolled view', () => {
		const p = placeFloatingBar({
			...base,
			visible: { minX: 400, minY: 500, maxX: 900, maxY: 1100 },
			box: { minX: 380, minY: 700, maxX: 440, maxY: 800 },
		});
		assert.equal(p.x, 564);
	});

	it('a bar wider than the view is centred in the view', () => {
		const p = placeFloatingBar({
			...base,
			visible: { minX: 100, minY: 500, maxX: 300, maxY: 1100 },
			box: { minX: 100, minY: 700, maxX: 150, maxY: 800 },
		});
		assert.equal(p.x, 200);
	});

	it('is pinned at the visible top when neither above nor below fits', () => {
		const p = placeFloatingBar({ ...base, box: { minX: 300, minY: 480, maxX: 500, maxY: 1090 } });
		assert.deepEqual(p, { x: 400, y: 514, below: true });
	});

	it('stays at the shape when the shape is scrolled out of view', () => {
		const p = placeFloatingBar({ ...base, box: { minX: 300, minY: 100, maxX: 500, maxY: 200 } });
		assert.deepEqual(p, { x: 400, y: 86, below: false });
	});
});

describe('pageAreaInView', () => {
	it('leaves out the scrollbars of the scroll container', () => {
		// container at (0,0) 800x600 with a 15 px scrollbar right and bottom; page drawn at 1:1 from (0,-200)
		const area = pageAreaInView(
			{ left: 0, top: 0, clientLeft: 0, clientTop: 0, clientWidth: 785, clientHeight: 585 },
			{ left: 0, top: -200, width: 816, height: 1056 },
			816,
			1056,
		);
		assert.deepEqual(area, { minX: 0, minY: 200, maxX: 785, maxY: 785 });
	});

	it('maps a zoomed page back to page px', () => {
		const area = pageAreaInView(
			{ left: 0, top: 0, clientLeft: 0, clientTop: 0, clientWidth: 800, clientHeight: 600 },
			{ left: -400, top: 0, width: 1632, height: 2112 },
			816,
			1056,
		);
		assert.deepEqual(area, { minX: 200, minY: 0, maxX: 600, maxY: 300 });
	});
});
