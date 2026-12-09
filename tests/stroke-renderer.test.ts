import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	pressureFactor,
	smoothPoint,
	buildStrokeOutline,
	usesVariableWidth,
	rectsIntersect,
	unionRect,
} from '../src/engine/stroke-renderer';
import { Point, Stroke } from '../src/types';

const pt = (x: number, y: number, pressure = 0.5): Point => ({ x, y, pressure, time: 0 });

describe('stroke-renderer', () => {
	it('maps medium pressure to roughly the base width at sensitivity 1', () => {
		assert.ok(Math.abs(pressureFactor(0.5, 1) - 1.0) < 1e-9);
		assert.ok(pressureFactor(0, 1) < pressureFactor(1, 1));
		// higher sensitivity widens light strokes
		assert.ok(pressureFactor(0.3, 3) > pressureFactor(0.3, 1));
		// garbage input is clamped instead of producing NaN
		assert.ok(Number.isFinite(pressureFactor(Number.NaN, 2)));
		assert.ok(pressureFactor(5, 1) <= 1.7 + 1e-9);
	});

	it('smooths input toward the raw point without overshooting', () => {
		const out = smoothPoint(pt(0, 0), pt(10, 0), 0.5);
		assert.equal(out.x, 5);
		assert.equal(smoothPoint(pt(0, 0), pt(10, 0), 0).x, 10);
		// capped: even 1.0 still moves toward the target
		assert.ok(smoothPoint(pt(0, 0), pt(10, 0), 1).x > 0);
	});

	it('builds a symmetric outline around a straight horizontal stroke', () => {
		const outline = buildStrokeOutline([pt(0, 10), pt(10, 10), pt(20, 10)], 4, 1)!;
		assert.ok(outline);
		for (let i = 0; i < 3; i++) {
			const l = outline.left[i]!;
			const r = outline.right[i]!;
			assert.ok(Math.abs(l.y - 10 - (10 - r.y)) < 1e-9, 'edges are symmetric');
			assert.ok(Math.abs(Math.abs(l.y - 10) - 2) < 1e-9, 'radius = width/2 at pressure 0.5');
		}
		assert.equal(outline.end.x, 20);
		assert.equal(outline.start.r, 2);
	});

	it('gets wider where pressure is higher', () => {
		const outline = buildStrokeOutline([pt(0, 0, 0.1), pt(10, 0, 0.1), pt(20, 0, 1), pt(30, 0, 1)], 4, 1)!;
		const w = (i: number) => outline.left[i]!.y - outline.right[i]!.y;
		assert.ok(Math.abs(w(3)) > Math.abs(w(0)));
	});

	it('survives repeated points without NaN', () => {
		const outline = buildStrokeOutline([pt(5, 5), pt(5, 5), pt(5, 5)], 3, 1)!;
		for (const p of [...outline.left, ...outline.right]) {
			assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
		}
	});

	it('only uses variable width for solid pen strokes with stored sensitivity', () => {
		const base: Stroke = {
			id: 's',
			points: [pt(0, 0), pt(1, 1)],
			style: { color: '#000', width: 2, tool: 'pen', smoothing: 0, pressureSensitivity: 2 },
		};
		assert.equal(usesVariableWidth(base), true);
		assert.equal(usesVariableWidth({ ...base, style: { ...base.style, pressureSensitivity: undefined } }), false);
		assert.equal(usesVariableWidth({ ...base, style: { ...base.style, dashStyle: 'dashed' } }), false);
		assert.equal(usesVariableWidth({ ...base, style: { ...base.style, tool: 'highlighter' } }), false);
	});

	it('computes rect intersection and union', () => {
		const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
		assert.equal(rectsIntersect(a, { minX: 5, minY: 5, maxX: 20, maxY: 20 }), true);
		assert.equal(rectsIntersect(a, { minX: 11, minY: 0, maxX: 20, maxY: 10 }), false);
		assert.deepEqual(unionRect(null, a), a);
		assert.deepEqual(unionRect(a, { minX: -5, minY: 2, maxX: 3, maxY: 30 }), { minX: -5, minY: 0, maxX: 10, maxY: 30 });
	});
});
