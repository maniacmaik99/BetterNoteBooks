import { DrawingTool, Point, Stroke } from '../types';

/**
 * Checks the handwriting of a loaded file. A damaged or crafted entry must not
 * keep its page from opening or freeze the app; what can be saved is kept.
 */

/** Far beyond any page: coordinates are cut off here, so no loop walks along an endless line. */
const LIMIT = 1e5;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const inRange = (v: unknown): v is number => typeof v === 'number' && v >= -LIMIT && v <= LIMIT;
export const clampCoord = (v: number): number => Math.max(-LIMIT, Math.min(LIMIT, v));

const isGoodPoint = (p: unknown): p is Point => isObject(p) && inRange(p.x) && inRange(p.y) && isNumber(p.pressure) && isNumber(p.time);

/** The usable points; pressure and time are filled in when missing. The same array when all are fine. */
export function sanitizePoints(value: unknown): Point[] {
	if (!Array.isArray(value)) return [];
	const raw = value as unknown[];
	if (raw.every(isGoodPoint)) return raw as Point[];
	const out: Point[] = [];
	for (const p of raw) {
		if (!isObject(p) || !isNumber(p.x) || !isNumber(p.y)) continue;
		out.push({ x: clampCoord(p.x), y: clampCoord(p.y), pressure: isNumber(p.pressure) ? p.pressure : 0.5, time: isNumber(p.time) ? p.time : 0 });
	}
	return out;
}

function usableShape(shape: unknown): boolean {
	if (!isObject(shape) || typeof shape.type !== 'string' || !Array.isArray(shape.handles) || shape.handles.length === 0) return false;
	if (!(shape.handles as unknown[]).every((h) => isObject(h) && typeof h.id === 'string' && inRange(h.x) && inRange(h.y))) return false;
	if (shape.center !== undefined && !(isObject(shape.center) && inRange(shape.center.x) && inRange(shape.center.y))) return false;
	return [shape.radiusX, shape.radiusY, shape.rotation].every((v) => v === undefined || inRange(v));
}

function sanitizeStroke(value: unknown, index: number): Stroke | null {
	if (!isObject(value)) return null;
	const stroke = value as unknown as Stroke;
	const points = sanitizePoints(value.points);
	const shapeOk = value.shape === undefined || value.shape === null || usableShape(value.shape);
	const hasShape = !!value.shape && shapeOk;
	if (points.length === 0 && !hasShape) return null;

	const style = isObject(value.style) ? value.style : {};
	const styleOk = isNumber(style.width) && style.width > 0 && typeof style.color === 'string' && typeof style.tool === 'string';
	const boxOk = value.bbox === undefined || (isObject(value.bbox) && ['minX', 'minY', 'maxX', 'maxY'].every((k) => isNumber((value.bbox as Record<string, unknown>)[k])));
	const idOk = typeof value.id === 'string' && value.id !== '';
	// Nearly always nothing is wrong: keep the object, large notebooks load as fast as before
	if (points === value.points && shapeOk && styleOk && boxOk && idOk) return stroke;

	const fixed: Stroke = { ...stroke, points };
	// Worked out again when it is needed
	delete fixed.bbox;
	if (!idOk) fixed.id = `stroke_restored_${index}`;
	if (!hasShape) delete fixed.shape;
	if (!styleOk) {
		fixed.style = {
			...stroke.style,
			width: isNumber(style.width) && style.width > 0 ? style.width : 2,
			color: typeof style.color === 'string' ? style.color : '#242424',
			tool: typeof style.tool === 'string' ? (style.tool as DrawingTool) : 'pen',
			smoothing: isNumber(style.smoothing) ? style.smoothing : 0,
		};
	}
	return fixed;
}

export function sanitizeStrokes(value: unknown): Stroke[] {
	if (!Array.isArray(value)) return [];
	return (value as unknown[]).map(sanitizeStroke).filter((s): s is Stroke => s !== null);
}
