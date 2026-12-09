import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { eraseFromStroke } from '../src/utils/eraser';
import { computeBoundingBox } from '../src/utils/geometry';
import { Point, Stroke } from '../src/types';

function line(points: [number, number][], width = 2): Stroke {
	const pts: Point[] = points.map(([x, y], i) => ({ x, y, pressure: 0.5, time: i }));
	return {
		id: 'orig',
		points: pts,
		style: { color: '#000', width, tool: 'pen', smoothing: 0 },
		bbox: computeBoundingBox(pts, width),
	};
}

describe('precision eraser', () => {
	it('returns null when the eraser is far away', () => {
		assert.equal(eraseFromStroke(line([[0, 0], [100, 0]]), 50, 80, 10), null);
	});

	it('cuts a long two-point segment in the middle', () => {
		// Only two points, 200px apart: the old implementation could not cut this
		const pieces = eraseFromStroke(line([[0, 0], [200, 0]]), 100, 0, 10)!;
		assert.equal(pieces.length, 2);
		const left = pieces[0]!.points;
		const right = pieces[1]!.points;
		assert.ok(left[left.length - 1]!.x < 100 - 10);
		assert.ok(right[0]!.x > 100 + 10);
		assert.equal(left[0]!.x, 0);
		assert.equal(right[right.length - 1]!.x, 200);
	});

	it('does not mutate the original stroke', () => {
		const s = line([[0, 0], [200, 0]]);
		const before = JSON.stringify(s);
		eraseFromStroke(s, 100, 0, 10);
		assert.equal(JSON.stringify(s), before);
	});

	it('removes a stroke completely when it lies inside the eraser', () => {
		const pieces = eraseFromStroke(line([[0, 0], [3, 0], [6, 0]]), 3, 0, 20)!;
		assert.deepEqual(pieces, []);
	});

	it('gives pieces fresh ids and bounding boxes', () => {
		const pieces = eraseFromStroke(line([[0, 0], [200, 0]]), 100, 0, 10)!;
		assert.notEqual(pieces[0]!.id, 'orig');
		assert.notEqual(pieces[0]!.id, pieces[1]!.id);
		assert.ok(pieces[1]!.bbox!.minX > 100);
	});
});
