import { BoundingBox, DEFAULT_TAPE_COLORS, EraserMode, NotebookPage, PageTape, Point, Stroke } from '../types';
import { strokeBoundsPadding } from '../engine/stroke-renderer';
import { cloneStroke } from '../utils/clone';
import { eraseStrokes, newStrokeId } from '../utils/eraser';
import { computeBoundingBox, computeShapeBoundingBox, isPointNearStroke, shapeOutlineBox } from '../utils/geometry';
import { duplicateSelectedItems, rotateSelectedItems, scaleSelectedItems, translateSelectedItems } from '../utils/lasso-geometry';

/**
 * Study tape: strips that hide what is under them until they are tapped. One
 * can write on a strip; that writing belongs to it. Tapes are immutable, every
 * change makes a new one. `open` is the set of uncovered tapes' ids: it lives
 * in the view only and is never saved.
 */

type Pt = { x: number; y: number };
type Tapes = PageTape[] | undefined;
type OpenTapes = ReadonlySet<string>;

const MAX_WIDTH = 2000;

function newId(): string {
	return `tape_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createTape(points: Point[], width: number, color: string): PageTape {
	return { id: newId(), points, width, color, strokes: [] };
}

/** Copies with ids of their own (duplicated page, lasso copy). */
export function copyTapes(tapes: PageTape[], dx = 0, dy = 0): PageTape[] {
	return tapes.map((t) => ({
		...t,
		id: newId(),
		points: t.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
		strokes: duplicateSelectedItems(t.strokes, [], dx, dy).duplicatedStrokes,
	}));
}

// ----------------------------------------------------
// Shape of a strip
// ----------------------------------------------------

const bodies = new WeakMap<PageTape, Stroke>();

/** The strip itself as a stroke, for drawing and hit tests. */
export function tapeBody(tape: PageTape): Stroke {
	let body = bodies.get(tape);
	if (!body) {
		body = {
			id: tape.id,
			points: tape.points,
			style: { color: tape.color, width: tape.width, tool: 'tape', smoothing: 0 },
			bbox: computeBoundingBox(tape.points, tape.width / 2),
		};
		bodies.set(tape, body);
	}
	return body;
}

/** Everything to draw, bottom to top: the strip, highlighters on it, ink on it. */
export function tapeStrokes(tape: PageTape): Stroke[] {
	const isHighlighter = (s: Stroke) => s.style.tool === 'highlighter';
	return [tapeBody(tape), ...tape.strokes.filter(isHighlighter), ...tape.strokes.filter((s) => !isHighlighter(s))];
}

export function tapeBox(tape: PageTape): BoundingBox {
	return { ...tapeBody(tape).bbox! };
}

function strokeBox(s: Stroke): BoundingBox {
	return s.bbox ?? (s.shape ? computeShapeBoundingBox(s.shape, s.style.width) : computeBoundingBox(s.points, strokeBoundsPadding(s.style)));
}

/** The strip and what is written on it (a shape may reach past the edge). */
export function tapeInkBox(tape: PageTape): BoundingBox {
	const box = tapeBox(tape);
	for (const s of tape.strokes) {
		const b = strokeBox(s);
		box.minX = Math.min(box.minX, b.minX);
		box.minY = Math.min(box.minY, b.minY);
		box.maxX = Math.max(box.maxX, b.maxX);
		box.maxY = Math.max(box.maxY, b.maxY);
	}
	return box;
}

const onTape = (tape: PageTape, x: number, y: number) => isPointNearStroke(tapeBody(tape), x, y, 0);

function topmost(tapes: Tapes, x: number, y: number, wanted: (t: PageTape) => boolean): PageTape | null {
	for (let i = (tapes?.length ?? 0) - 1; i >= 0; i--) {
		const tape = tapes![i]!;
		if (wanted(tape) && onTape(tape, x, y)) return tape;
	}
	return null;
}

/** The covered strip one sees at a point: writing goes on it, nothing under it can be touched. */
export function coveredTapeAt(tapes: Tapes, open: OpenTapes, x: number, y: number): PageTape | null {
	return topmost(tapes, x, y, (t) => !open.has(t.id));
}

/** The strip a tap means: a covered one first, else an open one. */
export function tapeAt(tapes: Tapes, open: OpenTapes, x: number, y: number): PageTape | null {
	return coveredTapeAt(tapes, open, x, y) ?? topmost(tapes, x, y, () => true);
}

/** Calls `visit` along a line, close enough together not to skip a strip. */
function walk(points: Pt[], visit: (p: Pt) => void): void {
	const first = points[0];
	if (!first) return;
	visit(first);
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1]!;
		const b = points[i]!;
		const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
		for (let k = 1; k <= n; k++) visit({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
	}
}

/** Ids of the strips (covered or open) a line passes over. */
export function tapesTouched(tapes: Tapes, points: Pt[]): string[] {
	const hit = new Set<string>();
	for (const tape of tapes ?? []) walk(points, (p) => { if (!hit.has(tape.id) && onTape(tape, p.x, p.y)) hit.add(tape.id); });
	return [...hit];
}

// ----------------------------------------------------
// Writing and erasing on the layer one sees
// ----------------------------------------------------

/** Cuts a freehand stroke wherever the layer under it changes. */
function splitByLayer(stroke: Stroke, layerAt: (p: Pt) => PageTape | null): { layer: PageTape | null; stroke: Stroke }[] {
	const pts = stroke.points;
	const pieces: { layer: PageTape | null; points: Point[] }[] = [{ layer: layerAt(pts[0]!), points: [pts[0]!] }];
	const mix = (a: Point, b: Point, f: number): Point => ({
		x: a.x + (b.x - a.x) * f,
		y: a.y + (b.y - a.y) * f,
		pressure: a.pressure + (b.pressure - a.pressure) * f,
		time: a.time + (b.time - a.time) * f,
	});
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2));
		for (let k = 1; k <= n; k++) {
			const cur = pieces[pieces.length - 1]!;
			const next = layerAt(mix(a, b, k / n));
			if (next === cur.layer) continue;
			// The edge lies between these two samples: halve until it is exact
			let lo = (k - 1) / n;
			let hi = k / n;
			for (let step = 0; step < 8; step++) {
				const mid = (lo + hi) / 2;
				if (layerAt(mix(a, b, mid)) === cur.layer) lo = mid;
				else hi = mid;
			}
			const edge = mix(a, b, (lo + hi) / 2);
			cur.points.push(edge);
			pieces.push({ layer: next, points: [{ ...edge }] });
		}
		pieces[pieces.length - 1]!.points.push(b);
	}
	if (pieces.length === 1) return [{ layer: pieces[0]!.layer, stroke }];
	return pieces.map(({ layer, points }) => ({
		layer,
		stroke: {
			...stroke,
			id: newStrokeId(),
			points,
			style: { ...stroke.style },
			bbox: computeBoundingBox(points, strokeBoundsPadding(stroke.style)),
		},
	}));
}

const overlaps = (a: BoundingBox, b: BoundingBox) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

/** Sorts a finished stroke onto the covered strips it lies on and the page. `tapes` is null when none changed. */
export function writeOnLayers(tapes: Tapes, open: OpenTapes, stroke: Stroke): { page: Stroke[]; tapes: PageTape[] | null } {
	const near = (tapes ?? []).filter((t) => !open.has(t.id) && overlaps(tapeBox(t), strokeBox(stroke)));
	if (!tapes || near.length === 0 || (!stroke.shape && stroke.points.length === 0)) return { page: [stroke], tapes: null };

	const layerAt = (p: Pt) => topmost(near, p.x, p.y, () => true);
	let pieces: { layer: PageTape | null; stroke: Stroke }[];
	if (stroke.shape) {
		const b = shapeOutlineBox(stroke.shape);
		pieces = [{ layer: layerAt({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }), stroke }];
	} else {
		pieces = splitByLayer(stroke, layerAt);
	}
	const page = pieces.filter((x) => x.layer === null).map((x) => x.stroke);
	if (page.length === pieces.length) return { page, tapes: null };
	return {
		page,
		tapes: tapes.map((t) => {
			const added = pieces.filter((x) => x.layer === t).map((x) => x.stroke);
			return added.length > 0 ? { ...t, strokes: [...t.strokes, ...added] } : t;
		}),
	};
}

/**
 * One step of the eraser. It only reaches what one sees: writing on covered
 * strips, and page content that no covered strip hides. Null fields did not change.
 */
export function eraseOnLayers(
	page: Pick<NotebookPage, 'strokes' | 'tapes'>,
	open: OpenTapes,
	x: number,
	y: number,
	radius: number,
	mode: EraserMode,
): { strokes: Stroke[] | null; tapes: PageTape[] | null; dirty: BoundingBox | null } | null {
	const reach = { minX: x - radius * 2, minY: y - radius * 2, maxX: x + radius * 2, maxY: y + radius * 2 };
	const covered = (page.tapes ?? []).filter((t) => !open.has(t.id));
	/** Hidden for things that lie below `above`. */
	const hiddenBy = (above: PageTape[]) => {
		// The eraser for whole strokes also takes parts far away: any cover counts
		const cover = mode === 'stroke' ? above : above.filter((t) => overlaps(tapeBox(t), reach));
		if (cover.length === 0) return undefined;
		return (px: number, py: number) => cover.some((t) => onTape(t, px, py));
	};

	const onPage = eraseStrokes(page.strokes, x, y, radius, mode, hiddenBy(covered));
	let tapes: PageTape[] | null = null;
	covered.forEach((tape, i) => {
		if (tape.strokes.length === 0) return;
		const r = eraseStrokes(tape.strokes, x, y, radius, mode, hiddenBy(covered.slice(i + 1)));
		if (r) tapes = (tapes ?? page.tapes!).map((t) => (t === tape ? { ...t, strokes: r.next } : t));
	});
	if (!onPage && !tapes) return null;
	return { strokes: onPage?.next ?? null, tapes, dirty: onPage?.dirty ?? null };
}

// ----------------------------------------------------
// Moving and changing strips (the writing goes along)
// ----------------------------------------------------

function transform(tape: PageTape, apply: (strokes: Stroke[]) => void): PageTape {
	const body = cloneStroke({ ...tapeBody(tape) });
	const strokes = tape.strokes.map(cloneStroke);
	apply([body, ...strokes]);
	return { ...tape, points: body.points, strokes };
}

export function moveTape(tape: PageTape, dx: number, dy: number): PageTape {
	return transform(tape, (s) => translateSelectedItems(s, [], dx, dy));
}

export function rotateTape(tape: PageTape, center: Pt, delta: number): PageTape {
	return transform(tape, (s) => rotateSelectedItems(s, [], center, delta));
}

const pathLength = (pts: Pt[]) => {
	let sum = 0;
	for (let i = 1; i < pts.length; i++) sum += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
	return sum;
};

/** Scales a strip; its width grows only by the share that is across its direction. */
export function scaleTape(tape: PageTape, origin: Pt, sx: number, sy: number): PageTape {
	const next = transform(tape, (s) => scaleSelectedItems(s, [], origin, sx, sy));
	const area = Math.max(0.05, Math.abs(sx)) * Math.max(0.05, Math.abs(sy));
	const before = pathLength(tape.points);
	const after = pathLength(next.points);
	const factor = before > 0 && after > 0 ? (area * before) / after : Math.sqrt(area);
	return { ...next, width: Math.min(MAX_WIDTH, Math.max(4, tape.width * factor)) };
}

export function recolorTape(tape: PageTape, color: string): PageTape {
	return { ...tape, color };
}

// ----------------------------------------------------
// Loading
// ----------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The points with missing pressure and time filled in, or null when they cannot be used. */
function sanitizePoints(value: unknown): Point[] | null {
	if (!Array.isArray(value) || value.length === 0) return null;
	const out: Point[] = [];
	for (const p of value as unknown[]) {
		if (!isObject(p) || !isNumber(p.x) || !isNumber(p.y)) return null;
		out.push({ x: p.x, y: p.y, pressure: isNumber(p.pressure) ? p.pressure : 0.5, time: isNumber(p.time) ? p.time : 0 });
	}
	return out;
}

function sanitizeStroke(value: unknown): Stroke | null {
	if (!isObject(value) || typeof value.id !== 'string' || !isObject(value.style)) return null;
	const points = sanitizePoints(value.points);
	if (!points || !isNumber(value.style.width) || typeof value.style.color !== 'string') return null;
	const { shape } = value;
	if (shape !== undefined) {
		if (!isObject(shape) || !Array.isArray(shape.handles)) return null;
		if (!(shape.handles as unknown[]).every((h) => isObject(h) && isNumber(h.x) && isNumber(h.y))) return null;
	}
	// The box is worked out again when it is needed
	return { ...(value as unknown as Stroke), points, bbox: undefined };
}

/** Checks the tapes of a loaded page; damaged and repeated entries are dropped. */
export function sanitizeTapes(value: unknown): PageTape[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const out: PageTape[] = [];
	for (const v of value as unknown[]) {
		if (!isObject(v) || typeof v.id !== 'string' || !v.id || seen.has(v.id)) continue;
		const points = sanitizePoints(v.points);
		if (!points || !isNumber(v.width) || v.width <= 0) continue;
		seen.add(v.id);
		const strokes = Array.isArray(v.strokes) ? (v.strokes as unknown[]).map(sanitizeStroke) : [];
		out.push({
			id: v.id,
			points,
			width: Math.min(MAX_WIDTH, v.width),
			color: typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : DEFAULT_TAPE_COLORS[0]!,
			strokes: strokes.filter((s): s is Stroke => s !== null),
		});
	}
	return out;
}
