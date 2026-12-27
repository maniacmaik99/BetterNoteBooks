import { normalizeAngle } from './rotation';

/** How angles snap, in degrees. */
export interface AngleSnap {
	enabled: boolean;
	/** Angles that are caught: every multiple of this. */
	step: number;
	/** How close one has to come. Everything in between stays free. */
	range: number;
}

/** The angle settings as stored by the plugin. */
export function angleSnapOf(st: { angleSnapEnabled?: boolean; angleSnapStep?: number; angleSnapRange?: number }): AngleSnap {
	return {
		enabled: st.angleSnapEnabled ?? DEFAULT_ANGLE_SNAP.enabled,
		step: st.angleSnapStep ?? DEFAULT_ANGLE_SNAP.step,
		range: st.angleSnapRange ?? DEFAULT_ANGLE_SNAP.range,
	};
}

export const ANGLE_STEPS = [15, 30, 45, 90] as const;
export const DEFAULT_ANGLE_SNAP: AngleSnap = { enabled: true, step: 45, range: 3 };
export const MAX_ANGLE_RANGE = 10;

type P = { x: number; y: number };

/** An angle to show, and whether it was caught. */
export interface SnappedPoint extends P {
	/** Degrees. */
	angle: number;
	snapped: boolean;
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

/** The widest catch range for a step: at least a third of the way between two angles stays free. */
export const maxRangeFor = (step: number): number => Math.min(MAX_ANGLE_RANGE, step / 3);

/** The multiple of the step that `d` (degrees) is caught by, or null. */
function caught(d: number, s: AngleSnap): number | null {
	if (!s.enabled) return null;
	const target = Math.round(d / s.step) * s.step;
	return Math.abs(d - target) <= Math.min(s.range, maxRangeFor(s.step)) + 1e-9 ? target : null;
}

/** Snaps a turn (radians); the result is in (-π, π]. */
export function snapAngle(a: number, s: AngleSnap = DEFAULT_ANGLE_SNAP): number {
	const n = normalizeAngle(a);
	const target = caught(deg(n), s);
	return target === null ? n : target === 0 ? 0 : normalizeAngle(rad(target));
}

/** Slope of the line from a to b as on a set square: 0 level, 90 upright, counted anticlockwise, below 180. */
export function lineAngle(a: P, b: P): number {
	const d = (deg(Math.atan2(a.y - b.y, b.x - a.x)) + 360) % 180;
	return d > 179.95 ? 0 : d;
}

/** The angle at `at` between the lines to a and b, 0 to 180. */
export function cornerAngle(at: P, a: P, b: P): number {
	const ax = a.x - at.x;
	const ay = a.y - at.y;
	const bx = b.x - at.x;
	const by = b.y - at.y;
	return deg(Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)));
}

/** The direction (unit vector) that the line from `from` to `p` is caught by, or null. */
function caughtDirection(from: P, p: P, s: AngleSnap): P | null {
	if (dist(from, p) < 1) return null;
	const target = caught(deg(Math.atan2(p.y - from.y, p.x - from.x)), s);
	if (target === null) return null;
	const round = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v);
	return { x: round(Math.cos(rad(target))), y: round(Math.sin(rad(target))) };
}

/** The point of the line through `from` along `dir` that is closest to p. */
function ontoRay(from: P, dir: P, p: P): P {
	const along = (p.x - from.x) * dir.x + (p.y - from.y) * dir.y;
	return { x: from.x + dir.x * along, y: from.y + dir.y * along };
}

/** The free end of a line that starts at `fixed`. */
export function snapLineEnd(fixed: P, p: P, s: AngleSnap): SnappedPoint {
	const dir = caughtDirection(fixed, p, s);
	const at = dir ? ontoRay(fixed, dir, p) : p;
	return { x: at.x, y: at.y, angle: lineAngle(fixed, at), snapped: dir !== null };
}

/**
 * A corner dragged between its two neighbours. Its sides are caught when they come close to a
 * snap direction on the page; otherwise the angle in the corner itself is (a right angle in a
 * triangle that stands askew).
 */
export function snapCorner(p: P, a: P, b: P, s: AngleSnap): SnappedPoint {
	const at = snapSides(p, a, b, s) ?? snapInside(p, a, b, s);
	const q = at ?? p;
	return { x: q.x, y: q.y, angle: cornerAngle(q, a, b), snapped: at !== null };
}

function snapSides(p: P, a: P, b: P, s: AngleSnap): P | null {
	const da = caughtDirection(a, p, s);
	const db = caughtDirection(b, p, s);
	if (!da || !db) return da ? ontoRay(a, da, p) : db ? ontoRay(b, db, p) : null;
	const onA = ontoRay(a, da, p);
	const onB = ontoRay(b, db, p);
	const nearest = dist(onA, p) <= dist(onB, p) ? onA : onB;
	const cross = da.x * db.y - da.y * db.x;
	if (Math.abs(cross) < 1e-6) return nearest;
	// Both sides at once: where the two directions meet, unless that is far away
	const t = ((b.x - a.x) * db.y - (b.y - a.y) * db.x) / cross;
	const both = { x: a.x + da.x * t, y: a.y + da.y * t };
	return dist(both, p) <= 2 * (dist(onA, p) + dist(onB, p)) + 1 ? both : nearest;
}

/** All points that see a and b under the same angle lie on a circle through both. */
function snapInside(p: P, a: P, b: P, s: AngleSnap): P | null {
	const c = dist(a, b);
	if (c < 1 || dist(p, a) < 1 || dist(p, b) < 1) return null;
	const target = caught(cornerAngle(p, a, b), s);
	if (target === null || target <= 0 || target >= 180) return null;
	const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
	let n = { x: -(b.y - a.y) / c, y: (b.x - a.x) / c };
	if ((p.x - m.x) * n.x + (p.y - m.y) * n.y < 0) n = { x: -n.x, y: -n.y };
	const h = c / 2 / Math.tan(rad(target));
	const centre = { x: m.x + n.x * h, y: m.y + n.y * h };
	const r = c / 2 / Math.sin(rad(target));
	const d = dist(p, centre);
	if (d < 1) return null;
	return { x: centre.x + ((p.x - centre.x) * r) / d, y: centre.y + ((p.y - centre.y) * r) / d };
}
