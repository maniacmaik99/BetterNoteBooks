import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { snapCircle, dragEllipseHandle, scaleEllipse, CIRCLE_SNAP_RATIO } from '../src/utils/ellipse-edit';
import { recognizeShape } from '../src/utils/shape-recognizer';
import { GeometricShape, Point } from '../src/types';

function ellipse(rx: number, ry: number): GeometricShape {
	return {
		type: 'circle',
		isClosed: true,
		center: { x: 100, y: 100 },
		radiusX: rx,
		radiusY: ry,
		handles: [
			{ id: 'h_center', x: 100, y: 100, role: 'corner' },
			{ id: 'h_rad_x', x: 100 + rx, y: 100, role: 'radius' },
			{ id: 'h_rad_y', x: 100, y: 100 + ry, role: 'radius' },
		],
	};
}

function handle(shape: GeometricShape, id: string) {
	return shape.handles.find((h) => h.id === id)!;
}

describe('ellipse editing', () => {
	it('snaps to a circle only within the snap ratio', () => {
		assert.equal(CIRCLE_SNAP_RATIO, 0.08);
		assert.deepEqual(snapCircle(100, 95), { rx: 97.5, ry: 97.5 });
		assert.deepEqual(snapCircle(100, 80), { rx: 100, ry: 80 });
	});

	it('the right handle changes the width only', () => {
		const s = ellipse(50, 50);
		dragEllipseHandle(s, 'h_rad_x', 220, 130);
		assert.equal(s.radiusX, 120);
		assert.equal(s.radiusY, 50);
		assert.deepEqual({ x: handle(s, 'h_rad_x').x, y: handle(s, 'h_rad_x').y }, { x: 220, y: 100 });
		assert.deepEqual({ x: handle(s, 'h_rad_y').x, y: handle(s, 'h_rad_y').y }, { x: 100, y: 150 });
	});

	it('the bottom handle changes the height only', () => {
		const s = ellipse(80, 40);
		dragEllipseHandle(s, 'h_rad_y', 10, 130);
		assert.equal(s.radiusX, 80);
		assert.equal(s.radiusY, 30);
	});

	it('a drag across the centre keeps a positive radius', () => {
		const s = ellipse(80, 40);
		dragEllipseHandle(s, 'h_rad_x', 40, 100);
		assert.equal(s.radiusX, 60);
		dragEllipseHandle(s, 'h_rad_x', 97, 100);
		assert.equal(s.radiusX, 8);
	});

	it('a handle dragged near round snaps to a circle', () => {
		const s = ellipse(80, 40);
		dragEllipseHandle(s, 'h_rad_y', 100, 178);
		assert.equal(s.radiusX, 79);
		assert.equal(s.radiusY, 79);
		assert.equal(handle(s, 'h_rad_y').y, 179);
	});

	it('scaling keeps the proportions', () => {
		const s = ellipse(80, 40);
		scaleEllipse(s, 80, 40, 1.5);
		assert.equal(s.radiusX, 120);
		assert.equal(s.radiusY, 60);
		assert.equal(handle(s, 'h_rad_x').x, 220);
		assert.equal(handle(s, 'h_rad_y').y, 160);
	});
});

function drawnEllipse(rx: number, ry: number): Point[] {
	const pts: Point[] = [];
	for (let i = 0; i <= 48; i++) {
		const a = (i / 48) * Math.PI * 2;
		pts.push({ x: 200 + rx * Math.cos(a), y: 200 + ry * Math.sin(a), pressure: 0.5, time: i * 10 });
	}
	return pts;
}

describe('recognizer and ellipses', () => {
	it('keeps an ellipse with 15 % difference', () => {
		const s = recognizeShape(drawnEllipse(100, 85));
		assert.equal(s?.type, 'circle');
		assert.ok(Math.abs((s!.radiusX ?? 0) - (s!.radiusY ?? 0)) > 10);
	});

	it('rounds a shape with 5 % difference', () => {
		const s = recognizeShape(drawnEllipse(100, 95));
		assert.equal(s?.type, 'circle');
		assert.equal(s!.radiusX, s!.radiusY);
	});
});
