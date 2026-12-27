import { BoundingBox, EraserMode, Point, Stroke } from '../types';
import { computeBoundingBox, computeShapeBoundingBox, distanceToSegmentSquared, isPointInPolygon, isPointNearStroke } from './geometry';
import { shapeOutline } from './lasso-geometry';
import { strokeBoundsPadding, unionRect } from '../engine/stroke-renderer';

/** Whether something covers a point, so the eraser must not reach what lies there. */
type Hidden = (x: number, y: number) => boolean;

let idCounter = 0;
export function newStrokeId(): string {
	idCounter = (idCounter + 1) % 1_000_000;
	return `stroke_${Date.now()}_${idCounter}_${Math.random().toString(36).substring(2, 6)}`;
}

/** The most steps along one segment: enough for any page, and a point absurdly far away cannot freeze the app. */
const MAX_STEPS = 4000;

/** The part of a segment within `reach` of (x, y), as steps from..to of n (one more on each side). */
function stepsNear(a: { x: number; y: number }, b: { x: number; y: number }, x: number, y: number, reach: number, n: number): [number, number] {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len = Math.hypot(dx, dy);
	if (!(len > 0)) return [0, n];
	const at = ((x - a.x) * (dx / len) + (y - a.y) * (dy / len)) / len;
	const half = reach / len;
	return [Math.max(0, Math.floor((at - half) * n) - 1), Math.min(n, Math.ceil((at + half) * n) + 1)];
}

/**
 * Inserts interpolated points where a segment passes the eraser, so a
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
		const [from, to] = stepsNear(a, b, x, y, reach, n);
		for (let k = Math.max(1, from); k <= Math.min(n - 1, to); k++) {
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
 * remaining pieces (possibly empty). Hidden parts stay. Never mutates the input stroke.
 */
export function eraseFromStroke(stroke: Stroke, x: number, y: number, radius: number, hidden?: Hidden): Stroke[] | null {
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
		if (dx * dx + dy * dy > cutSq || hidden?.(p.x, p.y)) {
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

/** Whether the eraser touches a part of a shape that one can see. */
function touchesShape(stroke: Stroke, x: number, y: number, radius: number, hidden: Hidden): boolean {
	if (!isPointNearStroke(stroke, x, y, radius)) return false;
	const line = shapeOutline(stroke.shape!);
	// Inside a closed shape that lies open counts as touching it, as without a cover
	if (!hidden(x, y) && stroke.shape!.isClosed && isPointInPolygon(line, x, y)) return true;
	const reach = radius + stroke.style.width / 2;
	for (let i = 1; i < line.length; i++) {
		const a = line[i - 1]!;
		const b = line[i]!;
		const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
		const [from, to] = stepsNear(a, b, x, y, reach, n);
		for (let k = from; k <= to; k++) {
			const px = a.x + ((b.x - a.x) * k) / n;
			const py = a.y + ((b.y - a.y) * k) / n;
			if (Math.hypot(px - x, py - y) <= reach && !hidden(px, py)) return true;
		}
	}
	return false;
}

/** The hidden parts of a freehand stroke, for the eraser that takes whole strokes. */
function hiddenParts(stroke: Stroke, hidden: Hidden): Stroke[] {
	const pts = stroke.points;
	const parts: Point[][] = [];
	let cur: Point[] = [];
	const visit = (p: Point) => {
		if (hidden(p.x, p.y)) cur.push(p);
		else if (cur.length > 0) {
			parts.push(cur);
			cur = [];
		}
	};
	pts.forEach((a, i) => {
		visit(a);
		const b = pts[i + 1];
		if (!b) return;
		const n = Math.min(MAX_STEPS, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
		// Points in between only matter where the cover begins or ends
		if (n < 2) return;
		for (let k = 1; k < n; k++) {
			const f = k / n;
			visit({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, pressure: a.pressure + (b.pressure - a.pressure) * f, time: a.time + (b.time - a.time) * f });
		}
	});
	if (cur.length > 0) parts.push(cur);
	return parts
		.filter((seg) => seg.length >= 2)
		.map((seg) => ({ id: newStrokeId(), points: seg, style: { ...stroke.style }, bbox: computeBoundingBox(seg, strokeBoundsPadding(stroke.style)) }));
}

/** One step of the eraser over a list of strokes; null when it touches none. */
export function eraseStrokes(
	strokes: Stroke[],
	x: number,
	y: number,
	radius: number,
	mode: EraserMode,
	hidden?: Hidden,
): { next: Stroke[]; dirty: BoundingBox } | null {
	let next: Stroke[] | null = null;
	let dirty: BoundingBox | null = null;
	strokes.forEach((stroke, i) => {
		let left: Stroke[] | null = null;
		if (!stroke.isLocked && !stroke.shape?.isLocked) {
			if (stroke.shape) {
				if (hidden ? touchesShape(stroke, x, y, radius, hidden) : isPointNearStroke(stroke, x, y, radius)) left = [];
			} else if (mode === 'precision') {
				left = eraseFromStroke(stroke, x, y, radius, hidden);
			} else if (!hidden) {
				if (isPointNearStroke(stroke, x, y, radius)) left = [];
			} else if (eraseFromStroke(stroke, x, y, radius, hidden)) {
				left = hiddenParts(stroke, hidden);
			}
		}
		if (left === null) {
			next?.push(stroke);
			return;
		}
		next ??= strokes.slice(0, i);
		next.push(...left);
		const box =
			stroke.bbox ??
			(stroke.shape
				? computeShapeBoundingBox(stroke.shape, stroke.style.width)
				: computeBoundingBox(stroke.points, strokeBoundsPadding(stroke.style)));
		dirty = unionRect(dirty, box);
	});
	return next && dirty ? { next, dirty } : null;
}
