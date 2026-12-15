import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { placeFloatingBar } from '../src/utils/floating-bar';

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
