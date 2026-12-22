import { BoundingBox, GeometricShape, PageImage } from '../types';

type P = { x: number; y: number };

/** Rotations snap to multiples of 45°… */
export const SNAP_STEP = Math.PI / 4;
/** …when within 4° of one. */
export const SNAP_TOLERANCE = (4 * Math.PI) / 180;

/** Turns p about c; positive angles are clockwise on the page (canvas sense). */
export function rotatePoint(p: P, c: P, angle: number): P {
	if (!angle) return { x: p.x, y: p.y };
	const cos = Math.cos(angle);
	const sin = Math.sin(angle);
	const dx = p.x - c.x;
	const dy = p.y - c.y;
	return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Into (-π, π]. */
export function normalizeAngle(a: number): number {
	let r = a % (2 * Math.PI);
	if (r > Math.PI) r -= 2 * Math.PI;
	if (r <= -Math.PI) r += 2 * Math.PI;
	return r;
}

export function snapAngle(a: number): number {
	const n = normalizeAngle(a);
	const steps = Math.round(n / SNAP_STEP);
	if (Math.abs(n - steps * SNAP_STEP) <= SNAP_TOLERANCE) {
		return steps === 0 ? 0 : normalizeAngle(steps * SNAP_STEP);
	}
	return n;
}

// ---- Images: unrotated box + rotation about its centre ----

export function imageCenter(img: PageImage): P {
	return { x: img.x + img.width / 2, y: img.y + img.height / 2 };
}

/** TL, TR, BR, BL of the image as drawn. */
export function imageCorners(img: PageImage): P[] {
	const c = imageCenter(img);
	const r = img.rotation ?? 0;
	return [
		{ x: img.x, y: img.y },
		{ x: img.x + img.width, y: img.y },
		{ x: img.x + img.width, y: img.y + img.height },
		{ x: img.x, y: img.y + img.height },
	].map((p) => rotatePoint(p, c, r));
}

export function imageBounds(img: PageImage): BoundingBox {
	if (!img.rotation) return { minX: img.x, minY: img.y, maxX: img.x + img.width, maxY: img.y + img.height };
	const pts = imageCorners(img);
	return {
		minX: Math.min(...pts.map((p) => p.x)),
		minY: Math.min(...pts.map((p) => p.y)),
		maxX: Math.max(...pts.map((p) => p.x)),
		maxY: Math.max(...pts.map((p) => p.y)),
	};
}

export function pointInImage(img: PageImage, x: number, y: number): boolean {
	const l = rotatePoint({ x, y }, imageCenter(img), -(img.rotation ?? 0));
	return l.x >= img.x && l.x <= img.x + img.width && l.y >= img.y && l.y <= img.y + img.height;
}

export function rotateImageAbout(img: PageImage, c: P, delta: number): void {
	const next = rotatePoint(imageCenter(img), c, delta);
	img.x = next.x - img.width / 2;
	img.y = next.y - img.height / 2;
	const r = normalizeAngle((img.rotation ?? 0) + delta);
	img.rotation = r === 0 ? undefined : r;
}

/** New size; the image's own top-left corner stays where it is on the page. */
/** Smallest image size while resizing: neither side may shrink below this. */
export const MIN_IMAGE_WIDTH = 50;
export const MIN_IMAGE_HEIGHT = 30;

/**
 * Image size for a wanted width at the image's aspect (width / height). At the
 * smallest size the aspect is kept too: the width stops where either side
 * would get too small.
 */
export function imageSizeForWidth(wanted: number, aspect: number): { width: number; height: number } {
	const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
	const width = Math.max(wanted, MIN_IMAGE_WIDTH, MIN_IMAGE_HEIGHT * a);
	return { width, height: Math.round(width / a) };
}

export function resizeImageKeepingCorner(img: PageImage, w: number, h: number): void {
	const corner = imageCorners(img)[0]!;
	const r = img.rotation ?? 0;
	// the centre sits at half the size from the corner, along the turned axes
	const c = rotatePoint({ x: corner.x + w / 2, y: corner.y + h / 2 }, corner, r);
	img.width = w;
	img.height = h;
	img.x = c.x - w / 2;
	img.y = c.y - h / 2;
}

// ---- Shapes: world-space handles + rotation as their frame ----

function eachShapePoint(shape: GeometricShape, fn: (p: P) => P): void {
	for (const h of shape.handles) {
		const n = fn(h);
		h.x = n.x;
		h.y = n.y;
	}
	if (shape.center) shape.center = fn(shape.center);
	if (shape.arcOffset) shape.arcOffset = fn(shape.arcOffset);
}

function boxOf(points: P[]): BoundingBox {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const p of points) {
		minX = Math.min(minX, p.x);
		minY = Math.min(minY, p.y);
		maxX = Math.max(maxX, p.x);
		maxY = Math.max(maxY, p.y);
	}
	if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	return { minX, minY, maxX, maxY };
}

/** Circles turn about their centre; other shapes about the middle of their handles in their own frame. */
export function shapeCenter(shape: GeometricShape): P {
	if (shape.type === 'circle' && shape.center) return { x: shape.center.x, y: shape.center.y };
	const r = shape.rotation ?? 0;
	// Unturn about any fixed point, take the middle, turn back
	const origin = { x: 0, y: 0 };
	const b = boxOf(shape.handles.map((h) => rotatePoint(h, origin, -r)));
	return rotatePoint({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, origin, r);
}

export function rotateShapeAbout(shape: GeometricShape, c: P, delta: number): void {
	eachShapePoint(shape, (p) => rotatePoint(p, c, delta));
	const r = normalizeAngle((shape.rotation ?? 0) + delta);
	shape.rotation = r === 0 ? undefined : r;
}

/**
 * Runs an axis-aligned edit in the shape's own frame: handles, centre and the
 * pointer are unturned about the shape centre, `fn` edits them, then they
 * are turned back about the same point.
 */
export function withShapeLocalFrame(shape: GeometricShape, p: P, fn: (local: P) => void): void {
	const r = shape.rotation ?? 0;
	if (!r) {
		fn({ x: p.x, y: p.y });
		return;
	}
	const c = shapeCenter(shape);
	eachShapePoint(shape, (q) => rotatePoint(q, c, -r));
	try {
		fn(rotatePoint(p, c, -r));
	} finally {
		eachShapePoint(shape, (q) => rotatePoint(q, c, r));
	}
}

/** The shape's box in its own frame (about its centre). */
export function shapeLocalBox(shape: GeometricShape): BoundingBox {
	if (shape.type === 'circle' && shape.center) {
		const rx = shape.radiusX ?? 30;
		const ry = shape.radiusY ?? rx;
		return { minX: shape.center.x - rx, minY: shape.center.y - ry, maxX: shape.center.x + rx, maxY: shape.center.y + ry };
	}
	const c = shapeCenter(shape);
	return boxOf(shape.handles.map((h) => rotatePoint(h, c, -(shape.rotation ?? 0))));
}

/** Centred above the local top edge, turned with the object. */
export function rotateButtonPoint(c: P, localBox: BoundingBox, angle: number, offset: number): P {
	return rotatePoint({ x: (localBox.minX + localBox.maxX) / 2, y: localBox.minY - offset }, c, angle);
}

/** Draws an image turned about the centre of its box. */
export function drawPlacedImage<E>(
	ctx: {
		save(): void;
		restore(): void;
		translate(x: number, y: number): void;
		rotate(a: number): void;
		drawImage(el: E, x: number, y: number, w: number, h: number): void;
	},
	el: E,
	img: PageImage,
): void {
	if (!img.rotation) {
		ctx.drawImage(el, img.x, img.y, img.width, img.height);
		return;
	}
	ctx.save();
	ctx.translate(img.x + img.width / 2, img.y + img.height / 2);
	ctx.rotate(img.rotation);
	ctx.drawImage(el, -img.width / 2, -img.height / 2, img.width, img.height);
	ctx.restore();
}
