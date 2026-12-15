import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeShapeBoundingBox, isPointNearStroke } from '../src/utils/geometry';
import { drawGeometricShape } from '../src/engine/stroke-renderer';
import {
	isImageSelectedByLasso,
	rotateSelectedItems,
	scaleSelectedItems,
	computeCombinedBoundingBox,
} from '../src/utils/lasso-geometry';
import { imageCenter, rotateShapeAbout, shapeCenter } from '../src/utils/rotation';
import { GeometricShape, PageImage, Stroke } from '../src/types';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const style = { color: '#000', width: 2, tool: 'pen' as const, smoothing: 0 };

function ellipse(): GeometricShape {
	return { type: 'circle', isClosed: true, center: { x: 100, y: 100 }, radiusX: 80, radiusY: 10, rotation: Math.PI / 2, handles: [] };
}

describe('rotated ellipses', () => {
	it('bounds follow the rotation', () => {
		const b = computeShapeBoundingBox(ellipse(), 2);
		const pad = 2 + 14;
		near(b.maxX - b.minX, 20 + 2 * pad);
		near(b.maxY - b.minY, 160 + 2 * pad);
	});

	it('hit-testing follows the rotation', () => {
		const s: Stroke = { id: 's', points: [], style, shape: ellipse() };
		assert.equal(isPointNearStroke(s, 100, 175, 4), true);
		assert.equal(isPointNearStroke(s, 175, 100, 4), false);
	});

	it('is drawn with its rotation', () => {
		const calls: unknown[][] = [];
		const ctx = new Proxy({} as Record<string, unknown>, {
			get: (t, k) =>
				k in t
					? t[k as string]
					: (...args: unknown[]) => {
							if (k === 'ellipse') calls.push(args);
						},
			set: (t, k, v) => {
				t[k as string] = v;
				return true;
			},
		});
		drawGeometricShape(ctx as never, ellipse(), style);
		assert.equal(calls.length, 1);
		near(calls[0]![4] as number, Math.PI / 2);
	});
});

const image = (rotation?: number): PageImage => ({ id: 'i', src: '', x: 0, y: 0, width: 100, height: 50, rotation });

describe('lasso and rotation', () => {
	it('selects a rotated image by its rotated footprint', () => {
		// rotated π/2 the image covers x 25..75, y -25..75
		const lasso = [
			{ x: 20, y: -30 },
			{ x: 80, y: -30 },
			{ x: 80, y: 80 },
			{ x: 20, y: 80 },
		];
		assert.equal(isImageSelectedByLasso(image(Math.PI / 2), lasso, 'freehand' as never), true);
		const b = computeCombinedBoundingBox([], [image(Math.PI / 2)], 0)!;
		near(b.minY, -25);
		near(b.maxX, 75);
	});

	it('rotates strokes and images about a point', () => {
		const s: Stroke = { id: 's', points: [{ x: 10, y: 5, pressure: 0.5, time: 0 }], style };
		const i = image();
		rotateSelectedItems([s], [i], { x: 0, y: 0 }, Math.PI);
		near(s.points[0]!.x, -10);
		near(s.points[0]!.y, -5);
		near(imageCenter(i).x, -50);
		near(imageCenter(i).y, -25);
		near(i.rotation ?? 0, Math.PI);
	});

	it('non-uniform scaling keeps a rotated rectangle a rectangle', () => {
		const shape: GeometricShape = {
			type: 'rectangle',
			isClosed: true,
			handles: [
				{ id: 'a', x: 0, y: 0, role: 'corner' },
				{ id: 'b', x: 100, y: 0, role: 'corner' },
				{ id: 'c', x: 100, y: 100, role: 'corner' },
				{ id: 'd', x: 0, y: 100, role: 'corner' },
			],
		};
		rotateShapeAbout(shape, shapeCenter(shape), Math.PI / 4);
		const s: Stroke = { id: 's', points: [], style, shape };
		scaleSelectedItems([s], [], { x: 0, y: 0 }, 2, 1);
		const c = shapeCenter(shape);
		const d = shape.handles.map((h) => Math.hypot(h.x - c.x, h.y - c.y));
		for (const v of d) near(v, d[0]!);
		near(shape.rotation ?? 0, Math.PI / 4);
	});

	it('non-uniform scaling keeps a rotated image unskewed and its centre scaled', () => {
		const i = image(Math.PI / 2);
		scaleSelectedItems([], [i], { x: 0, y: 0 }, 4, 1);
		near(i.width, 200);
		near(i.height, 100);
		near(imageCenter(i).x, 200);
		near(imageCenter(i).y, 25);
	});
});
