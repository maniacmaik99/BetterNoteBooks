import { Point, Stroke } from '../types';
import { computeBoundingBox, distanceToSegmentSquared, isPointNearStroke } from './geometry';
import { strokeBoundsPadding } from '../engine/stroke-renderer';

let idCounter = 0;
function newStrokeId(): string {
	idCounter = (idCounter + 1) % 1_000_000;
	return `stroke_${Date.now()}_${idCounter}_${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Inserts interpolated points on segments that pass near the eraser, so a
 * stroke made of few, far-apart points can still be cut precisely.
 */
function densifyNear(points: Point[], x: number, y: number, reach: number, step: number): Point[] {
	const reachSq = reach * reach;
	const out: Point[] = [];
	for (let i = 0; i < points.length; i++) {
		const a = points[i]!;
		out.push(a);
		const b = points[i + 1];
		if (!b) break;
		const len = Math.hypot(b.x - a.x, b.y - a.y);
		if (len <= step) continue;
		if (distanceToSegmentSquared(x, y, a.x, a.y, b.x, b.y) > reachSq) continue;
		const n = Math.ceil(len / step);
		for (let k = 1; k < n; k++) {
			const t = k / n;
			out.push({
				x: a.x + (b.x - a.x) * t,
				y: a.y + (b.y - a.y) * t,
				pressure: a.pressure + (b.pressure - a.pressure) * t,
				time: a.time + (b.time - a.time) * t,
			});
		}
	}
	return out;
}

/**
 * Precision eraser for one freehand stroke.
 * Returns null when the eraser circle does not touch the stroke, otherwise the
 * remaining pieces (possibly empty). Never mutates the input stroke.
 */
export function eraseFromStroke(stroke: Stroke, x: number, y: number, radius: number): Stroke[] | null {
	if (!isPointNearStroke(stroke, x, y, radius)) return null;

	// Cut where the ink (not just the centre line) is inside the circle
	const cutRadius = radius + stroke.style.width / 2;
	const cutSq = cutRadius * cutRadius;
	const pts = densifyNear(stroke.points, x, y, cutRadius, Math.max(0.5, cutRadius / 3));

	const pieces: Point[][] = [];
	let cur: Point[] = [];
	let removedAny = false;
	for (const p of pts) {
		const dx = p.x - x;
		const dy = p.y - y;
		if (dx * dx + dy * dy > cutSq) {
			cur.push(p);
		} else {
			removedAny = true;
			if (cur.length > 0) {
				pieces.push(cur);
				cur = [];
			}
		}
	}
	if (cur.length > 0) pieces.push(cur);

	// Touched only by the outer edge of the stroke: leave it alone
	if (!removedAny) return null;

	return pieces
		.filter((seg) => seg.length >= 2 || (seg.length === 1 && stroke.points.length === 1))
		.map((seg) => ({
			id: newStrokeId(),
			points: seg,
			style: { ...stroke.style },
			bbox: computeBoundingBox(seg, strokeBoundsPadding(stroke.style)),
		}));
}
