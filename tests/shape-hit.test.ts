import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPointNearStroke, lineShapePoints } from '../src/utils/geometry';
import { Stroke, GeometricShape } from '../src/types';

const style = { color: '#000', width: 2, tool: 'pen' as const, smoothing: 0.35 };

function strokeOf(shape: GeometricShape): Stroke {
	return { id: 's', points: [], style, shape };
}

describe('shape hit-testing', () => {
	// start (0,0), end (200,0), mid (100,100) → control (100,200)
	const curved: GeometricShape = {
		type: 'line',
		isClosed: false,
		handles: [
			{ id: 'a', x: 0, y: 0, role: 'start' },
			{ id: 'm', x: 100, y: 100, role: 'mid' },
			{ id: 'b', x: 200, y: 0, role: 'end' },
		],
	};

	it('lineShapePoints follows the drawn quadratic curve', () => {
		const pts = lineShapePoints({ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }, 4);
		assert.equal(pts.length, 5);
		assert.deepEqual(pts[1], { x: 50, y: 75 });
		assert.deepEqual(pts[2], { x: 100, y: 100 });
		assert.deepEqual(pts[4], { x: 200, y: 0 });
	});

	it('lineShapePoints is straight when the mid sits on the chord', () => {
		const pts = lineShapePoints({ x: 0, y: 0 }, { x: 101, y: 1 }, { x: 200, y: 0 });
		assert.equal(pts.length, 2);
	});

	it('a tap on the curve at a quarter of its length hits', () => {
		// curve point at t=0.25 is (50,75); the old straight pieces were ~17.7 px away
		assert.equal(isPointNearStroke(strokeOf(curved), 50, 75, 4), true);
	});

	it('a tap far inside the bend still misses', () => {
		assert.equal(isPointNearStroke(strokeOf(curved), 100, 30, 4), false);
	});

	const ellipse: GeometricShape = {
		type: 'circle',
		isClosed: true,
		center: { x: 100, y: 100 },
		radiusX: 80,
		radiusY: 20,
		handles: [],
	};

	it('an ellipse is hit inside its real outline', () => {
		assert.equal(isPointNearStroke(strokeOf(ellipse), 170, 100, 4), true);
		assert.equal(isPointNearStroke(strokeOf(ellipse), 100, 118, 4), true);
	});

	it('a point within the width but outside the height misses', () => {
		assert.equal(isPointNearStroke(strokeOf(ellipse), 100, 160, 4), false);
	});
});
