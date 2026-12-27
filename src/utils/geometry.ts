import { rotatePoint } from './rotation';
import {
	Point,
	Stroke,
	BoundingBox,
	PageFormat,
	PageOrientation,
	PAGE_FORMAT_DIMENSIONS,
	GeometricShape,
	NotebookPage,
	PageDimensions,
} from '../types';

/**
 * Linearly interpolates between two numeric values.
 */
export function lerp(start: number, end: number, t: number): number {
	return start + (end - start) * t;
}

/**
 * Calculates the midpoint between two coordinate points.
 */
export function getMidPoint(
	p1: { x: number; y: number },
	p2: { x: number; y: number },
): { x: number; y: number } {
	return {
		x: (p1.x + p2.x) / 2,
		y: (p1.y + p2.y) / 2,
	};
}

/**
 * Calculates Euclidean distance between two points.
 */
export function getDistance(
	p1: { x: number; y: number },
	p2: { x: number; y: number },
): number {
	return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

/**
 * Calculates dynamic stroke width from stylus pressure.
 */
export function computeTargetWidth(
	baseWidth: number,
	pressure: number,
	isPen: boolean,
	sensitivity = 2.0,
): number {
	if (!isPen || pressure === 0.5) {
		return baseWidth;
	}

	// Stylus with real pressure:
	// If pressure drops to 0 during rapid motion while stylus is down, treat as light pressure
	// instead of jumping to heavy baseWidth
	const effectivePressure = pressure <= 0 ? 0.08 : pressure;
	const clampedPressure = Math.max(0.08, Math.min(1.0, effectivePressure));
	const dynamicFactor = Math.pow(clampedPressure, 0.85) * sensitivity;
	const minWidth = Math.max(0.6, baseWidth * 0.35);
	const maxWidth = baseWidth * 2.5;

	return Math.max(minWidth, Math.min(maxWidth, baseWidth * dynamicFactor));
}

/**
 * Computes axis-aligned bounding box for a series of stroke points.
 * Used for ultra-fast spatial culling on low-end hardware.
 */
export function computeBoundingBox(
	points: Point[],
	padding = 4,
): BoundingBox {
	if (points.length === 0) {
		return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	}

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const p of points) {
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
	}

	return {
		minX: minX - padding,
		minY: minY - padding,
		maxX: maxX + padding,
		maxY: maxY + padding,
	};
}

/**
 * Calculates squared shortest distance from point (px, py) to line segment (x1, y1)-(x2, y2).
 * Eliminates Math.hypot/sqrt for ultra-fast collision/hit testing.
 */
export function distanceToSegmentSquared(
	px: number,
	py: number,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): number {
	const dx = x2 - x1;
	const dy = y2 - y1;
	const lenSq = dx * dx + dy * dy;

	if (lenSq === 0) {
		const dpx = px - x1;
		const dpy = py - y1;
		return dpx * dpx + dpy * dpy;
	}

	const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
	const projX = x1 + t * dx;
	const projY = y1 + t * dy;
	const dpx = px - projX;
	const dpy = py - projY;

	return dpx * dpx + dpy * dpy;
}

/**
 * Calculates the shortest distance from point (px, py) to line segment (x1, y1)-(x2, y2).
 */
export function distanceToSegment(
	px: number,
	py: number,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
): number {
	return Math.sqrt(distanceToSegmentSquared(px, py, x1, y1, x2, y2));
}

/**
 * Computes accurate bounding box for a geometric shape.
 */
export function computeShapeBoundingBox(
	shape: GeometricShape,
	strokeWidth = 2.5,
): BoundingBox {
	const pad = strokeWidth + 14;
	const b = shapeOutlineBox(shape);
	return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

/** The drawn outline of a shape (turned included), without padding. */
export function shapeOutlineBox(shape: GeometricShape): BoundingBox {
	const pad = 0;
	if (shape.type === 'circle' && shape.center) {
		const rx = shape.radiusX ?? 30;
		const ry = shape.radiusY ?? rx;
		// Half extents of the turned ellipse
		const cos = Math.cos(shape.rotation ?? 0);
		const sin = Math.sin(shape.rotation ?? 0);
		const hx = Math.sqrt(rx * rx * cos * cos + ry * ry * sin * sin);
		const hy = Math.sqrt(rx * rx * sin * sin + ry * ry * cos * cos);
		return {
			minX: shape.center.x - hx - pad,
			minY: shape.center.y - hy - pad,
			maxX: shape.center.x + hx + pad,
			maxY: shape.center.y + hy + pad,
		};
	}
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	// A bent line bulges past its handles: bound the drawn curve as well
	const start = shape.type === 'line' ? shape.handles.find((h) => h.role === 'start') : undefined;
	const end = shape.type === 'line' ? shape.handles.find((h) => h.role === 'end') : undefined;
	const curve =
		start && end ? lineShapePoints(start, shape.handles.find((h) => h.role === 'mid'), end) : [];
	for (const h of [...shape.handles, ...curve]) {
		if (h.x < minX) minX = h.x;
		if (h.x > maxX) maxX = h.x;
		if (h.y < minY) minY = h.y;
		if (h.y > maxY) maxY = h.y;
	}
	if (minX === Infinity) {
		return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	}
	return {
		minX: minX - pad,
		minY: minY - pad,
		maxX: maxX + pad,
		maxY: maxY + pad,
	};
}

/**
 * Checks if point (x, y) is inside a polygon using ray-casting.
 */
export function isPointInPolygon(
	corners: { x: number; y: number }[],
	x: number,
	y: number,
): boolean {
	let inside = false;
	for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
		const xi = corners[i]!.x;
		const yi = corners[i]!.y;
		const xj = corners[j]!.x;
		const yj = corners[j]!.y;
		const intersect =
			yi > y !== yj > y && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
		if (intersect) inside = !inside;
	}
	return inside;
}

/**
 * The polyline a line shape is drawn along: straight, or the quadratic curve
 * through the mid handle (control point 2*mid - chord middle, as rendered).
 */
export function lineShapePoints(
	start: { x: number; y: number },
	mid: { x: number; y: number } | undefined,
	end: { x: number; y: number },
	segments = 24,
): { x: number; y: number }[] {
	const chordX = (start.x + end.x) / 2;
	const chordY = (start.y + end.y) / 2;
	if (!mid || Math.hypot(mid.x - chordX, mid.y - chordY) < 4) {
		return [
			{ x: start.x, y: start.y },
			{ x: end.x, y: end.y },
		];
	}
	const cx = 2 * mid.x - chordX;
	const cy = 2 * mid.y - chordY;
	const pts: { x: number; y: number }[] = [];
	for (let i = 0; i <= segments; i++) {
		const t = i / segments;
		const u = 1 - t;
		pts.push({
			x: u * u * start.x + 2 * u * t * cx + t * t * end.x,
			y: u * u * start.y + 2 * u * t * cy + t * t * end.y,
		});
	}
	return pts;
}

/**
 * High-performance stroke hit-testing for vector eraser and shape selection.
 * Supports freehand strokes, lines, arcs, circles, rectangles, and polygons.
 */
export function isPointNearStroke(
	stroke: Stroke,
	x: number,
	y: number,
	eraserRadius: number,
): boolean {
	const threshold = eraserRadius + stroke.style.width / 2;
	const thresholdSq = threshold * threshold;

	// 1. Fast AABB culling
	const bbox = stroke.bbox;
	if (bbox) {
		if (
			x < bbox.minX - threshold ||
			x > bbox.maxX + threshold ||
			y < bbox.minY - threshold ||
			y > bbox.maxY + threshold
		) {
			return false;
		}
	}

	// 2. Geometric Shape check
	if (stroke.shape) {
		const shape = stroke.shape;
		if (shape.type === 'circle' && shape.center) {
			const rx = (shape.radiusX ?? 30) + threshold;
			const ry = (shape.radiusY ?? shape.radiusX ?? 30) + threshold;
			// In the ellipse's own frame
			const local = rotatePoint({ x, y }, shape.center, -(shape.rotation ?? 0));
			const dx = (local.x - shape.center.x) / rx;
			const dy = (local.y - shape.center.y) / ry;
			// Touches the outline OR inside the ellipse
			return dx * dx + dy * dy <= 1;
		} else if (shape.type === 'line') {
			const start = shape.handles.find((h) => h.role === 'start');
			const end = shape.handles.find((h) => h.role === 'end');
			const mid = shape.handles.find((h) => h.role === 'mid');
			if (start && end) {
				const pts = lineShapePoints(start, mid, end);
				for (let i = 0; i < pts.length - 1; i++) {
					const a = pts[i]!;
					const b = pts[i + 1]!;
					if (distanceToSegmentSquared(x, y, a.x, a.y, b.x, b.y) <= thresholdSq) return true;
				}
			}
			return false;
		} else {
			// Triangle, Rectangle, Quad, Polygon
			const corners = shape.handles.filter((h) => h.role === 'corner');
			// Check inside polygon
			if (corners.length >= 3 && isPointInPolygon(corners, x, y)) {
				return true;
			}
			// Check edges
			for (let i = 0; i < corners.length; i++) {
				const nextIdx = (i + 1) % corners.length;
				if (nextIdx === 0 && !shape.isClosed) continue;
				const c1 = corners[i];
				const c2 = corners[nextIdx];
				if (c1 && c2 && distanceToSegmentSquared(x, y, c1.x, c1.y, c2.x, c2.y) <= thresholdSq) {
					return true;
				}
			}
			return false;
		}
	}

	// 3. Raw vector stroke check
	const pts = stroke.points;
	if (pts.length === 0) return false;

	if (pts.length === 1) {
		const first = pts[0];
		if (!first) return false;
		const dpx = x - first.x;
		const dpy = y - first.y;
		return dpx * dpx + dpy * dpy <= thresholdSq;
	}

	for (let i = 0; i < pts.length - 1; i++) {
		const p1 = pts[i];
		const p2 = pts[i + 1];
		if (!p1 || !p2) continue;

		if (distanceToSegmentSquared(x, y, p1.x, p1.y, p2.x, p2.y) <= thresholdSq) {
			return true;
		}
	}

	return false;
}

/** CSS px per PDF point (96 dpi vs. 72 dpi). */
const PX_PER_PT = 1 / 0.75;

/** Longest page side that is still shown, in CSS px; the longest a PDF page can have is 19200. */
const MAX_PAGE_SIDE = 50_000;

/** Whether a page size from a file or PDF can be shown at all. */
export function isUsableSize(size: PageDimensions | null | undefined): size is PageDimensions {
	const ok = (side: unknown) => typeof side === 'number' && side >= 1 && side <= MAX_PAGE_SIDE;
	return !!size && ok(size.width) && ok(size.height);
}

/** Size of a page: its own size if it has one (PDF pages), else its format. */
export function pageDimensions(page: Pick<NotebookPage, 'format' | 'orientation' | 'size'>): PageDimensions {
	if (page.size) return { width: page.size.width, height: page.size.height };
	return getPageDimensions(page.format, page.orientation);
}

/** Displayed size in CSS px of a PDF page from its CropBox (pt) and rotation. */
export function pdfPageSize(view: [number, number, number, number], rotate: number): PageDimensions {
	const w = Math.round(Math.abs(view[2] - view[0]) * PX_PER_PT);
	const h = Math.round(Math.abs(view[3] - view[1]) * PX_PER_PT);
	const quarterTurns = (((Math.round(rotate / 90) % 4) + 4) % 4);
	return quarterTurns % 2 === 1 ? { width: h, height: w } : { width: w, height: h };
}

/** Format and orientation nearest to a size (for code that still reads them). */
export function closestFormat(size: PageDimensions): { format: PageFormat; orientation: PageOrientation } {
	const orientation: PageOrientation = size.width > size.height ? 'landscape' : 'portrait';
	let best: PageFormat = 'a4';
	let bestDist = Infinity;
	for (const format of Object.keys(PAGE_FORMAT_DIMENSIONS) as PageFormat[]) {
		const d = getPageDimensions(format, orientation);
		const dist = (d.width - size.width) ** 2 + (d.height - size.height) ** 2;
		if (dist < bestDist) {
			bestDist = dist;
			best = format;
		}
	}
	return { format: best, orientation };
}

/** Size for a page added after `prev`: a PDF page's size carries over, so notes fit next to a slide. */
export function newPageSize(prev: NotebookPage | undefined): PageDimensions | undefined {
	return prev?.pdf && prev.size ? { width: prev.size.width, height: prev.size.height } : undefined;
}

/**
 * Computes CSS pixel dimensions for a given page format and orientation.
 */
export function getPageDimensions(
	format: PageFormat,
	orientation: PageOrientation,
): { width: number; height: number } {
	// Own keys only: the format comes from the file and may be "constructor"
	const known = Object.prototype.hasOwnProperty.call(PAGE_FORMAT_DIMENSIONS, format);
	const base = PAGE_FORMAT_DIMENSIONS[known ? format : 'a4'];
	if (orientation === 'landscape') {
		return { width: base.height, height: base.width };
	}
	return { width: base.width, height: base.height };
}

/**
 * Hit test for selecting geometric shapes: returns true if point is on the border or inside a closed shape.
 */
export function isPointInsideOrNearShape(
	stroke: Stroke,
	x: number,
	y: number,
	tolerance = 14,
): boolean {
	return isPointNearStroke(stroke, x, y, tolerance);
}
