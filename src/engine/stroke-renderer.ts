import {
	BoundingBox,
	DashStyle,
	GeometricShape,
	PageBackground,
	Point,
	Stroke,
	StrokeStyle,
} from '../types';

/**
 * Stroke rendering shared by the page canvas and its live (in-progress) layer.
 *
 * Everything here is written for CPU-only (software) canvas rendering:
 * - freehand strokes are turned into a Path2D once and cached per stroke object,
 * - callers redraw only the region that changed (see `rectsIntersect`),
 * - the background pattern only iterates the lines/dots inside that region.
 */

// ----------------------------------------------------
// Pressure & smoothing (pure, unit-tested)
// ----------------------------------------------------

/** Lowest and highest width multiplier a pressure value can produce. */
const MIN_PRESSURE_FACTOR = 0.3;
const PRESSURE_FACTOR_RANGE = 1.4;

/**
 * Maps a pointer pressure (0..1) to a width multiplier.
 * The curve is calibrated so a typical pressure of 0.5 yields ~1.0 at
 * sensitivity 1; higher sensitivity makes light pressure produce wider lines.
 */
export function pressureFactor(pressure: number, sensitivity: number): number {
	const p = Math.max(0, Math.min(1, Number.isFinite(pressure) ? pressure : 0.5));
	const s = Math.max(0.1, sensitivity);
	const curve = (v: number) => MIN_PRESSURE_FACTOR + PRESSURE_FACTOR_RANGE * Math.pow(v, 1 / s);
	// Normalised so medium pressure (0.5) always draws the selected width
	return curve(p) / curve(0.5);
}

/**
 * Exponential smoothing of raw input. `smoothing` 0 = raw input,
 * 0.9 = heavy stabilisation. Capped so the line never lags too far behind.
 */
export function smoothPoint(prev: Point, raw: Point, smoothing: number): Point {
	const s = Math.max(0, Math.min(0.85, smoothing));
	const k = 1 - s;
	return {
		x: prev.x + (raw.x - prev.x) * k,
		y: prev.y + (raw.y - prev.y) * k,
		pressure: prev.pressure + (raw.pressure - prev.pressure) * k,
		time: raw.time,
	};
}

export interface OutlinePoint {
	x: number;
	y: number;
}

export interface StrokeOutline {
	left: OutlinePoint[];
	right: OutlinePoint[];
	/** Centre and radius of the round caps at both ends. */
	start: { x: number; y: number; r: number; angle: number };
	end: { x: number; y: number; r: number; angle: number };
}

/**
 * Builds the left/right edges of a variable-width stroke.
 * `angle` on the caps is the direction of the normal pointing to the left edge.
 */
export function buildStrokeOutline(
	points: Point[],
	baseWidth: number,
	sensitivity: number,
): StrokeOutline | null {
	const n = points.length;
	if (n < 2) return null;

	// Per-point radius, lightly smoothed so pressure noise does not make the edge wobble
	const raw = points.map((p) => (baseWidth * pressureFactor(p.pressure, sensitivity)) / 2);
	const radii = raw.map((r, i) => {
		const a = raw[i - 1] ?? r;
		const b = raw[i + 1] ?? r;
		return Math.max(0.25, r * 0.5 + (a + b) * 0.25);
	});

	const left: OutlinePoint[] = [];
	const right: OutlinePoint[] = [];
	let lastNx = 0;
	let lastNy = -1;

	for (let i = 0; i < n; i++) {
		const prev = points[Math.max(0, i - 1)]!;
		const next = points[Math.min(n - 1, i + 1)]!;
		let dx = next.x - prev.x;
		let dy = next.y - prev.y;
		const len = Math.hypot(dx, dy);
		let nx: number;
		let ny: number;
		if (len < 1e-6) {
			// Degenerate (repeated point): keep the previous normal
			nx = lastNx;
			ny = lastNy;
		} else {
			dx /= len;
			dy /= len;
			nx = -dy;
			ny = dx;
		}
		lastNx = nx;
		lastNy = ny;
		const p = points[i]!;
		const r = radii[i]!;
		left.push({ x: p.x + nx * r, y: p.y + ny * r });
		right.push({ x: p.x - nx * r, y: p.y - ny * r });
	}

	const first = points[0]!;
	const last = points[n - 1]!;
	const startAngle = Math.atan2(left[0]!.y - first.y, left[0]!.x - first.x);
	const endAngle = Math.atan2(left[n - 1]!.y - last.y, left[n - 1]!.x - last.x);

	return {
		left,
		right,
		start: { x: first.x, y: first.y, r: radii[0]!, angle: startAngle },
		end: { x: last.x, y: last.y, r: radii[n - 1]!, angle: endAngle },
	};
}

export function rectsIntersect(a: BoundingBox, b: BoundingBox): boolean {
	return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function unionRect(a: BoundingBox | null, b: BoundingBox): BoundingBox {
	if (!a) return { ...b };
	return {
		minX: Math.min(a.minX, b.minX),
		minY: Math.min(a.minY, b.minY),
		maxX: Math.max(a.maxX, b.maxX),
		maxY: Math.max(a.maxY, b.maxY),
	};
}

/** True when a stroke should be drawn with pressure-dependent width. */
export function usesVariableWidth(stroke: Stroke): boolean {
	const s = stroke.style;
	return (
		s.tool === 'pen' &&
		s.pressureSensitivity !== undefined &&
		(s.dashStyle ?? 'solid') === 'solid' &&
		stroke.points.length >= 2
	);
}

/**
 * Bounding-box padding for a stroke: half the widest possible line plus margin.
 * Pressure strokes can be up to ~2.6× the base width at full pressure.
 */
export function strokeBoundsPadding(style: StrokeStyle): number {
	return style.pressureSensitivity !== undefined ? style.width * 1.4 : style.width;
}

// ----------------------------------------------------
// Path cache
// ----------------------------------------------------

interface CachedPath {
	path: Path2D;
	fill: boolean;
	pointCount: number;
}

const pathCache = new WeakMap<Stroke, CachedPath>();

/** Must be called after a stroke's points were changed in place (lasso move/scale). */
export function invalidateStrokeCache(stroke: Stroke): void {
	pathCache.delete(stroke);
}

function buildCenterlinePath(points: Point[]): Path2D {
	const path = new Path2D();
	const first = points[0]!;
	path.moveTo(first.x, first.y);
	if (points.length === 2) {
		const second = points[1]!;
		path.lineTo(second.x, second.y);
		return path;
	}
	for (let i = 1; i < points.length - 1; i++) {
		const cur = points[i]!;
		const next = points[i + 1]!;
		path.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) / 2, (cur.y + next.y) / 2);
	}
	const last = points[points.length - 1]!;
	path.lineTo(last.x, last.y);
	return path;
}

function buildOutlinePath(outline: StrokeOutline): Path2D {
	const path = new Path2D();
	const { left, right, start, end } = outline;
	const n = left.length;

	path.moveTo(left[0]!.x, left[0]!.y);
	for (let i = 1; i < n - 1; i++) {
		const cur = left[i]!;
		const next = left[i + 1]!;
		path.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) / 2, (cur.y + next.y) / 2);
	}
	path.lineTo(left[n - 1]!.x, left[n - 1]!.y);

	// End cap: half circle from the left edge, round the tip (forward direction), to the right edge.
	// The left normal is the direction rotated +90°, so sweeping anticlockwise passes the tip.
	path.arc(end.x, end.y, end.r, end.angle, end.angle - Math.PI, true);

	path.lineTo(right[n - 1]!.x, right[n - 1]!.y);
	for (let i = n - 2; i > 0; i--) {
		const cur = right[i]!;
		const prev = right[i - 1]!;
		path.quadraticCurveTo(cur.x, cur.y, (cur.x + prev.x) / 2, (cur.y + prev.y) / 2);
	}
	path.lineTo(right[0]!.x, right[0]!.y);

	// Start cap: from the right edge, round the back of the stroke, to the left edge
	path.arc(start.x, start.y, start.r, start.angle + Math.PI, start.angle, true);
	path.closePath();
	return path;
}

function getStrokePath(stroke: Stroke): CachedPath | null {
	const pts = stroke.points;
	if (pts.length < 2) return null;
	const cached = pathCache.get(stroke);
	if (cached && cached.pointCount === pts.length) return cached;

	let entry: CachedPath;
	if (usesVariableWidth(stroke)) {
		const outline = buildStrokeOutline(
			pts,
			stroke.style.width,
			stroke.style.pressureSensitivity ?? 1,
		);
		entry = outline
			? { path: buildOutlinePath(outline), fill: true, pointCount: pts.length }
			: { path: buildCenterlinePath(pts), fill: false, pointCount: pts.length };
	} else {
		entry = { path: buildCenterlinePath(pts), fill: false, pointCount: pts.length };
	}
	pathCache.set(stroke, entry);
	return entry;
}

// ----------------------------------------------------
// Drawing
// ----------------------------------------------------

export const HIGHLIGHTER_ALPHA = 0.55;

export function applyStrokeStyle(
	ctx: CanvasRenderingContext2D,
	style: StrokeStyle,
	shape?: GeometricShape,
	/** Live layer: highlighter blending is done by CSS, so draw it normally. */
	forLiveLayer = false,
): void {
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.strokeStyle = style.color;
	ctx.fillStyle = style.color;

	const dashStyle: DashStyle = shape?.dashStyle || style.dashStyle || 'solid';
	const w = Math.max(1, style.width);
	if (dashStyle === 'dashed') {
		ctx.setLineDash([w * 3.2, w * 2.2]);
	} else if (dashStyle === 'dotted') {
		ctx.setLineDash([0.01, w * 2.2]);
	} else {
		ctx.setLineDash([]);
	}
	ctx.lineDashOffset = 0;

	const opacity = shape?.opacity ?? style.opacity ?? 1.0;
	if (style.tool === 'highlighter') {
		ctx.globalCompositeOperation = forLiveLayer ? 'source-over' : 'multiply';
		ctx.globalAlpha = HIGHLIGHTER_ALPHA * opacity;
	} else {
		ctx.globalCompositeOperation = 'source-over';
		ctx.globalAlpha = Math.max(0.05, Math.min(1.0, opacity));
	}
}

/** Draws a freehand (non-shape) stroke. */
export function drawFreehandStroke(
	ctx: CanvasRenderingContext2D,
	stroke: Stroke,
	forLiveLayer = false,
): void {
	const pts = stroke.points;
	if (pts.length === 0) return;
	ctx.save();
	applyStrokeStyle(ctx, stroke.style, undefined, forLiveLayer);

	if (pts.length === 1) {
		const p = pts[0]!;
		ctx.beginPath();
		ctx.arc(p.x, p.y, stroke.style.width / 2, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
		return;
	}

	const entry = getStrokePath(stroke);
	if (entry) {
		if (entry.fill) {
			ctx.fill(entry.path, 'nonzero');
		} else {
			ctx.lineWidth = stroke.style.width;
			ctx.stroke(entry.path);
		}
	}
	ctx.restore();
}

export function drawGeometricShape(
	ctx: CanvasRenderingContext2D,
	shape: GeometricShape,
	style: StrokeStyle,
	forLiveLayer = false,
): void {
	const isClosed = shape.isClosed && shape.type !== 'line';

	if (isClosed && shape.hasFill) {
		ctx.save();
		const isHighlighter = style.tool === 'highlighter';
		ctx.globalCompositeOperation = isHighlighter && !forLiveLayer ? 'multiply' : 'source-over';
		ctx.fillStyle = shape.fillColor || style.color;
		const fillAlpha =
			(shape.fillOpacity ?? (isHighlighter ? 0.35 : 0.25)) *
			(shape.opacity ?? style.opacity ?? 1.0);
		ctx.globalAlpha = Math.max(0.01, Math.min(1.0, fillAlpha));
		ctx.beginPath();
		if (traceClosedShape(ctx, shape)) ctx.fill();
		ctx.restore();
	}

	ctx.save();
	applyStrokeStyle(ctx, style, shape, forLiveLayer);
	ctx.lineWidth =
		style.tool === 'highlighter' && isClosed
			? Math.min(8, Math.max(2, style.width * 0.35))
			: style.width;

	ctx.beginPath();
	if (shape.type === 'line') {
		const start = shape.handles.find((h) => h.role === 'start');
		const mid = shape.handles.find((h) => h.role === 'mid');
		const end = shape.handles.find((h) => h.role === 'end');
		if (start && end) {
			ctx.moveTo(start.x, start.y);
			const chordMidX = (start.x + end.x) / 2;
			const chordMidY = (start.y + end.y) / 2;
			if (mid && Math.hypot(mid.x - chordMidX, mid.y - chordMidY) >= 4) {
				// Curve passing through the mid handle
				ctx.quadraticCurveTo(2 * mid.x - chordMidX, 2 * mid.y - chordMidY, end.x, end.y);
			} else {
				ctx.lineTo(end.x, end.y);
			}
			ctx.stroke();
		}
	} else if (shape.type === 'circle') {
		if (traceClosedShape(ctx, shape)) ctx.stroke();
	} else {
		const corners = shape.handles.filter((h) => h.role === 'corner');
		if (corners.length >= 2) {
			ctx.moveTo(corners[0]!.x, corners[0]!.y);
			for (let i = 1; i < corners.length; i++) {
				ctx.lineTo(corners[i]!.x, corners[i]!.y);
			}
			if (shape.isClosed) ctx.closePath();
			ctx.stroke();
		}
	}
	ctx.restore();
}

function traceClosedShape(ctx: CanvasRenderingContext2D, shape: GeometricShape): boolean {
	if (shape.type === 'circle') {
		if (!shape.center) return false;
		const rx = shape.radiusX ?? 30;
		const ry = shape.radiusY ?? rx;
		ctx.ellipse(shape.center.x, shape.center.y, Math.max(5, rx), Math.max(5, ry), 0, 0, Math.PI * 2);
		return true;
	}
	const corners = shape.handles.filter((h) => h.role === 'corner');
	if (corners.length < 3) return false;
	ctx.moveTo(corners[0]!.x, corners[0]!.y);
	for (let i = 1; i < corners.length; i++) {
		ctx.lineTo(corners[i]!.x, corners[i]!.y);
	}
	ctx.closePath();
	return true;
}

export function drawStroke(
	ctx: CanvasRenderingContext2D,
	stroke: Stroke,
	forLiveLayer = false,
): void {
	if (stroke.shape) {
		drawGeometricShape(ctx, stroke.shape, stroke.style, forLiveLayer);
	} else {
		drawFreehandStroke(ctx, stroke, forLiveLayer);
	}
}

/** Draws the page pattern, iterating only lines/dots inside `region` (CSS px). */
export function drawBackgroundPattern(
	ctx: CanvasRenderingContext2D,
	background: PageBackground,
	width: number,
	height: number,
	region: BoundingBox,
): void {
	if (background === 'blank') return;
	ctx.save();
	ctx.globalCompositeOperation = 'source-over';
	ctx.globalAlpha = 1;

	if (background === 'ruled') {
		const lineHeight = 34;
		const topMargin = 60;
		ctx.strokeStyle = '#e2e8f0';
		ctx.lineWidth = 1;
		ctx.beginPath();
		const firstIdx = Math.max(0, Math.floor((region.minY - topMargin) / lineHeight));
		for (let y = topMargin + firstIdx * lineHeight; y < height && y <= region.maxY + 1; y += lineHeight) {
			ctx.moveTo(Math.max(20, region.minX), y);
			ctx.lineTo(Math.min(width - 20, region.maxX), y);
		}
		ctx.stroke();
	} else if (background === 'grid') {
		const size = 24;
		ctx.strokeStyle = '#edf2f7';
		ctx.lineWidth = 1;
		ctx.beginPath();
		const x0 = Math.max(size, Math.floor(region.minX / size) * size);
		for (let x = x0; x < width && x <= region.maxX + 1; x += size) {
			ctx.moveTo(x, Math.max(0, region.minY));
			ctx.lineTo(x, Math.min(height, region.maxY));
		}
		const y0 = Math.max(size, Math.floor(region.minY / size) * size);
		for (let y = y0; y < height && y <= region.maxY + 1; y += size) {
			ctx.moveTo(Math.max(0, region.minX), y);
			ctx.lineTo(Math.min(width, region.maxX), y);
		}
		ctx.stroke();
	} else if (background === 'dotted') {
		const spacing = 24;
		const r = 1;
		ctx.fillStyle = '#cbd5e1';
		ctx.beginPath();
		const x0 = Math.max(spacing, Math.floor((region.minX - r) / spacing) * spacing);
		const y0 = Math.max(spacing, Math.floor((region.minY - r) / spacing) * spacing);
		for (let x = x0; x < width && x <= region.maxX + r; x += spacing) {
			for (let y = y0; y < height && y <= region.maxY + r; y += spacing) {
				ctx.moveTo(x + r, y);
				ctx.arc(x, y, r, 0, Math.PI * 2);
			}
		}
		ctx.fill();
	}
	ctx.restore();
}
