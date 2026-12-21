import {
	Stroke,
	PageImage,
	PageText,
	BoundingBox,
	LassoSelectionMode,
	LassoFilterSettings,
} from '../types';
import type { Layout } from '../text/text-layout';
import { resizeWidth } from '../text/text-controller';
import {
	isPointInPolygon,
	computeBoundingBox,
	computeShapeBoundingBox,
} from './geometry';
import {
	imageBounds,
	imageCenter,
	imageCorners,
	rotateImageAbout,
	normalizeAngle,
	rotatePoint,
	rotateShapeAbout,
	shapeCenter,
} from './rotation';

/**
 * Checks whether a stroke matches the lasso filter settings.
 */
export function doesStrokeMatchFilter(
	stroke: Stroke,
	filter: LassoFilterSettings,
): boolean {
	if (stroke.isLocked || stroke.shape?.isLocked) {
		return false;
	}
	if (filter.all) {
		return true;
	}
	if (stroke.shape) {
		return !!filter.shapes;
	}
	if (stroke.style.tool === 'highlighter') {
		return !!filter.highlighter;
	}
	if (stroke.style.tool === 'pen') {
		return !!filter.handwriting;
	}
	return true;
}

/**
 * Checks whether an image matches the lasso filter settings.
 */
export function doesImageMatchFilter(
	image: PageImage,
	filter: LassoFilterSettings,
): boolean {
	if (image.isLocked) {
		return false;
	}
	if (filter.all) {
		return true;
	}
	return !!filter.images;
}

/**
 * Checks if a stroke is selected by the lasso selection.
 */
export function isStrokeSelectedByLasso(
	stroke: Stroke,
	lassoPoints: { x: number; y: number }[],
	mode: LassoSelectionMode,
	rectBounds?: BoundingBox,
): boolean {
	if (stroke.isLocked || stroke.shape?.isLocked) {
		return false;
	}

	if (mode === 'rectangle') {
		if (!rectBounds) return false;
		const rMinX = Math.min(rectBounds.minX, rectBounds.maxX);
		const rMaxX = Math.max(rectBounds.minX, rectBounds.maxX);
		const rMinY = Math.min(rectBounds.minY, rectBounds.maxY);
		const rMaxY = Math.max(rectBounds.minY, rectBounds.maxY);

		// Geometric Shape hit-test in rectangle mode
		if (stroke.shape) {
			const shape = stroke.shape;
			if (shape.type === 'circle' && shape.center) {
				const rx = shape.radiusX ?? 30;
				const ry = shape.radiusY ?? rx;
				// Check 8 circumference points
				let circInside = 0;
				for (let i = 0; i < 8; i++) {
					const angle = (i * Math.PI) / 4;
					const { x: px, y: py } = rotatePoint(
						{ x: shape.center.x + rx * Math.cos(angle), y: shape.center.y + ry * Math.sin(angle) },
						shape.center,
						shape.rotation ?? 0,
					);
					if (px >= rMinX && px <= rMaxX && py >= rMinY && py <= rMaxY) {
						circInside++;
					}
				}
				return circInside >= 5;
			}

			if (shape.type === 'line') {
				const start = shape.handles.find((h) => h.role === 'start');
				const end = shape.handles.find((h) => h.role === 'end');
				if (start && end) {
					const startIn = start.x >= rMinX && start.x <= rMaxX && start.y >= rMinY && start.y <= rMaxY;
					const endIn = end.x >= rMinX && end.x <= rMaxX && end.y >= rMinY && end.y <= rMaxY;
					return startIn && endIn;
				}
				return false;
			}

			// Closed shapes: require at least 70% of corners to be inside the rectangle
			const corners = shape.handles.filter((h) => h.role === 'corner');
			if (corners.length > 0) {
				let cornersIn = 0;
				for (const c of corners) {
					if (c.x >= rMinX && c.x <= rMaxX && c.y >= rMinY && c.y <= rMaxY) {
						cornersIn++;
					}
				}
				return cornersIn / corners.length >= 0.7;
			}
			return false;
		}

		// Raw vector stroke hit-test in rectangle
		const pts = stroke.points;
		if (pts.length === 0) return false;

		// Fast AABB check
		const sBbox = stroke.bbox || computeBoundingBox(pts, stroke.style.width);
		if (
			sBbox.maxX < rMinX ||
			sBbox.minX > rMaxX ||
			sBbox.maxY < rMinY ||
			sBbox.minY > rMaxY
		) {
			return false;
		}

		if (pts.length <= 3) {
			return pts.every((p) => p.x >= rMinX && p.x <= rMaxX && p.y >= rMinY && p.y <= rMaxY);
		}

		// Require at least 60% of sampled points to be inside the rectangle
		const sampleCount = Math.min(25, pts.length);
		const sampleStep = Math.max(1, Math.floor(pts.length / sampleCount));
		let insideCount = 0;
		let totalSampled = 0;

		for (let i = 0; i < pts.length; i += sampleStep) {
			const p = pts[i];
			if (p) {
				totalSampled++;
				if (p.x >= rMinX && p.x <= rMaxX && p.y >= rMinY && p.y <= rMaxY) {
					insideCount++;
				}
			}
		}

		return totalSampled > 0 && insideCount / totalSampled >= 0.6;
	}

	// Freehand mode (polygon ray-casting)
	if (lassoPoints.length < 3) return false;

	// Ultra-fast AABB spatial rejection before expensive polygon raycasting
	let lMinX = rectBounds ? Math.min(rectBounds.minX, rectBounds.maxX) : Infinity;
	let lMaxX = rectBounds ? Math.max(rectBounds.minX, rectBounds.maxX) : -Infinity;
	let lMinY = rectBounds ? Math.min(rectBounds.minY, rectBounds.maxY) : Infinity;
	let lMaxY = rectBounds ? Math.max(rectBounds.minY, rectBounds.maxY) : -Infinity;

	if (!rectBounds) {
		for (let i = 0; i < lassoPoints.length; i++) {
			const lp = lassoPoints[i]!;
			if (lp.x < lMinX) lMinX = lp.x;
			if (lp.x > lMaxX) lMaxX = lp.x;
			if (lp.y < lMinY) lMinY = lp.y;
			if (lp.y > lMaxY) lMaxY = lp.y;
		}
	}

	const sBbox =
		stroke.bbox ||
		(stroke.shape
			? computeShapeBoundingBox(stroke.shape, stroke.style.width)
			: computeBoundingBox(stroke.points, stroke.style.width));

	if (
		sBbox.maxX < lMinX ||
		sBbox.minX > lMaxX ||
		sBbox.maxY < lMinY ||
		sBbox.minY > lMaxY
	) {
		return false;
	}

	if (stroke.shape) {
		const shape = stroke.shape;
		if (shape.type === 'circle' && shape.center) {
			const rx = shape.radiusX ?? 30;
			const ry = shape.radiusY ?? rx;
			let circInside = 0;
			for (let i = 0; i < 8; i++) {
				const angle = (i * Math.PI) / 4;
				const { x: px, y: py } = rotatePoint(
					{ x: shape.center.x + rx * Math.cos(angle), y: shape.center.y + ry * Math.sin(angle) },
					shape.center,
					shape.rotation ?? 0,
				);
				if (isPointInPolygon(lassoPoints, px, py)) {
					circInside++;
				}
			}
			return circInside >= 5;
		}

		if (shape.type === 'line') {
			const start = shape.handles.find((h) => h.role === 'start');
			const end = shape.handles.find((h) => h.role === 'end');
			if (start && end) {
				const startIn = isPointInPolygon(lassoPoints, start.x, start.y);
				const endIn = isPointInPolygon(lassoPoints, end.x, end.y);
				return startIn && endIn;
			}
			return false;
		}

		// Closed shapes: require at least 70% of corners to be enclosed
		const corners = shape.handles.filter((h) => h.role === 'corner');
		if (corners.length > 0) {
			let cornersIn = 0;
			for (const c of corners) {
				if (isPointInPolygon(lassoPoints, c.x, c.y)) {
					cornersIn++;
				}
			}
			return cornersIn / corners.length >= 0.7;
		}

		return false;
	}

	// Raw vector stroke freehand hit-test
	const pts = stroke.points;
	if (pts.length === 0) return false;

	if (pts.length <= 3) {
		return pts.every((p) => isPointInPolygon(lassoPoints, p.x, p.y));
	}

	// Sample up to 30 points
	const sampleCount = Math.min(30, pts.length);
	const step = Math.max(1, Math.floor(pts.length / sampleCount));
	let insideCount = 0;
	let sampledTotal = 0;

	for (let i = 0; i < pts.length; i += step) {
		const p = pts[i];
		if (p) {
			sampledTotal++;
			if (isPointInPolygon(lassoPoints, p.x, p.y)) {
				insideCount++;
			}
		}
	}

	// Check last point
	const lastPoint = pts[pts.length - 1];
	if (lastPoint && pts.length % step !== 0) {
		sampledTotal++;
		if (isPointInPolygon(lassoPoints, lastPoint.x, lastPoint.y)) {
			insideCount++;
		}
	}

	// Must have at least 60% of sampled points inside
	return sampledTotal > 0 && insideCount / sampledTotal >= 0.6;
}

/**
 * Checks if an image is selected by the lasso.
 */
export function isImageSelectedByLasso(
	image: PageImage,
	lassoPoints: { x: number; y: number }[],
	mode: LassoSelectionMode,
	rectBounds?: BoundingBox,
): boolean {
	if (image.isLocked) return false;

	// The image as drawn (turned about its centre)
	const { minX: imgMinX, maxX: imgMaxX, minY: imgMinY, maxY: imgMaxY } = imageBounds(image);
	const { x: centerX, y: centerY } = imageCenter(image);
	const corners = imageCorners(image);

	if (mode === 'rectangle') {
		if (!rectBounds) return false;
		const rMinX = Math.min(rectBounds.minX, rectBounds.maxX);
		const rMaxX = Math.max(rectBounds.minX, rectBounds.maxX);
		const rMinY = Math.min(rectBounds.minY, rectBounds.maxY);
		const rMaxY = Math.max(rectBounds.minY, rectBounds.maxY);

		const centerIn =
			centerX >= rMinX &&
			centerX <= rMaxX &&
			centerY >= rMinY &&
			centerY <= rMaxY;

		const cornersIn = corners.filter(
			(c) => c.x >= rMinX && c.x <= rMaxX && c.y >= rMinY && c.y <= rMaxY,
		).length;

		// Center must be inside AND at least 2 corners
		return centerIn && cornersIn >= 2;
	}

	// Freehand mode
	if (lassoPoints.length < 3) return false;

	let lMinX = rectBounds ? Math.min(rectBounds.minX, rectBounds.maxX) : Infinity;
	let lMaxX = rectBounds ? Math.max(rectBounds.minX, rectBounds.maxX) : -Infinity;
	let lMinY = rectBounds ? Math.min(rectBounds.minY, rectBounds.maxY) : Infinity;
	let lMaxY = rectBounds ? Math.max(rectBounds.minY, rectBounds.maxY) : -Infinity;

	if (!rectBounds) {
		for (let i = 0; i < lassoPoints.length; i++) {
			const lp = lassoPoints[i]!;
			if (lp.x < lMinX) lMinX = lp.x;
			if (lp.x > lMaxX) lMaxX = lp.x;
			if (lp.y < lMinY) lMinY = lp.y;
			if (lp.y > lMaxY) lMaxY = lp.y;
		}
	}

	if (
		imgMaxX < lMinX ||
		imgMinX > lMaxX ||
		imgMaxY < lMinY ||
		imgMinY > lMaxY
	) {
		return false;
	}

	const centerIn = isPointInPolygon(lassoPoints, centerX, centerY);
	const cornersIn = corners.filter((c) => isPointInPolygon(lassoPoints, c.x, c.y)).length;

	return centerIn && cornersIn >= 2;
}

/**
 * Computes combined bounding box for all selected strokes and images.
 */
export function computeCombinedBoundingBox(
	strokes: Stroke[],
	images: PageImage[],
	padding = 8,
	extraBounds: BoundingBox[] = [],
): BoundingBox | null {
	if (strokes.length === 0 && images.length === 0 && extraBounds.length === 0) {
		return null;
	}

	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;

	for (const s of strokes) {
		const bbox =
			s.shape
				? computeShapeBoundingBox(s.shape, s.style.width)
				: (s.bbox || computeBoundingBox(s.points, s.style.width));
		if (bbox.minX < minX) minX = bbox.minX;
		if (bbox.minY < minY) minY = bbox.minY;
		if (bbox.maxX > maxX) maxX = bbox.maxX;
		if (bbox.maxY > maxY) maxY = bbox.maxY;
	}

	for (const b of [...images.map(imageBounds), ...extraBounds]) {
		if (b.minX < minX) minX = b.minX;
		if (b.minY < minY) minY = b.minY;
		if (b.maxX > maxX) maxX = b.maxX;
		if (b.maxY > maxY) maxY = b.maxY;
	}

	if (minX === Infinity) {
		return null;
	}

	return {
		minX: minX - padding,
		minY: minY - padding,
		maxX: maxX + padding,
		maxY: maxY + padding,
	};
}

/**
 * Translates selected strokes and images by dx, dy.
 */
export function translateSelectedItems(
	strokes: Stroke[],
	images: PageImage[],
	dx: number,
	dy: number,
): void {
	for (const s of strokes) {
		for (const p of s.points) {
			p.x += dx;
			p.y += dy;
		}
		if (s.shape) {
			for (const h of s.shape.handles) {
				h.x += dx;
				h.y += dy;
			}
			if (s.shape.center) {
				s.shape.center.x += dx;
				s.shape.center.y += dy;
			}
			if (s.shape.arcOffset) {
				s.shape.arcOffset.x += dx;
				s.shape.arcOffset.y += dy;
			}
			s.bbox = computeShapeBoundingBox(s.shape, s.style.width);
		} else {
			s.bbox = computeBoundingBox(s.points, s.style.width);
		}
	}

	for (const img of images) {
		img.x += dx;
		img.y += dy;
	}
}

/**
 * Scales selected strokes and images relative to an origin point.
 */
export function scaleSelectedItems(
	strokes: Stroke[],
	images: PageImage[],
	origin: { x: number; y: number },
	scaleX: number,
	scaleY: number,
): void {
	// Constrain minimal scale factor to prevent complete collapse or inversion
	const sx = Math.max(0.05, Math.abs(scaleX));
	const sy = Math.max(0.05, Math.abs(scaleY));

	for (const s of strokes) {
		for (const p of s.points) {
			p.x = origin.x + (p.x - origin.x) * sx;
			p.y = origin.y + (p.y - origin.y) * sy;
		}

		if (s.shape && s.shape.rotation && (s.shape.type === 'rectangle' || s.shape.type === 'circle')) {
			// A turned rectangle or ellipse cannot stretch along page axes without
			// skewing: its centre follows the scale, its size scales uniformly
			const shape = s.shape;
			const uniform = Math.sqrt(sx * sy);
			const c = shapeCenter(shape);
			const nc = { x: origin.x + (c.x - origin.x) * sx, y: origin.y + (c.y - origin.y) * sy };
			const move = (p: { x: number; y: number }) => ({ x: nc.x + (p.x - c.x) * uniform, y: nc.y + (p.y - c.y) * uniform });
			for (const h of shape.handles) {
				const n = move(h);
				h.x = n.x;
				h.y = n.y;
			}
			if (shape.center) shape.center = move(shape.center);
			if (shape.radiusX !== undefined) shape.radiusX = Math.max(4, shape.radiusX * uniform);
			if (shape.radiusY !== undefined) shape.radiusY = Math.max(4, shape.radiusY * uniform);
			s.bbox = computeShapeBoundingBox(shape, s.style.width);
		} else if (s.shape) {
			for (const h of s.shape.handles) {
				h.x = origin.x + (h.x - origin.x) * sx;
				h.y = origin.y + (h.y - origin.y) * sy;
			}
			if (s.shape.center) {
				s.shape.center.x = origin.x + (s.shape.center.x - origin.x) * sx;
				s.shape.center.y = origin.y + (s.shape.center.y - origin.y) * sy;
			}
			if (s.shape.radiusX !== undefined) {
				s.shape.radiusX = Math.max(4, s.shape.radiusX * sx);
			}
			if (s.shape.radiusY !== undefined) {
				s.shape.radiusY = Math.max(4, s.shape.radiusY * sy);
			}
			if (s.shape.arcOffset) {
				s.shape.arcOffset.x = origin.x + (s.shape.arcOffset.x - origin.x) * sx;
				s.shape.arcOffset.y = origin.y + (s.shape.arcOffset.y - origin.y) * sy;
			}
			s.bbox = computeShapeBoundingBox(s.shape, s.style.width);
		} else {
			s.bbox = computeBoundingBox(s.points, s.style.width);
		}
	}

	for (const img of images) {
		if (img.rotation) {
			// Turned: the centre follows the scale, the size scales uniformly
			const uniform = Math.sqrt(sx * sy);
			const c = imageCenter(img);
			const w = Math.max(20, img.width * uniform);
			const h = Math.max(20, img.height * uniform);
			img.x = origin.x + (c.x - origin.x) * sx - w / 2;
			img.y = origin.y + (c.y - origin.y) * sy - h / 2;
			img.width = w;
			img.height = h;
			continue;
		}
		img.x = origin.x + (img.x - origin.x) * sx;
		img.y = origin.y + (img.y - origin.y) * sy;
		img.width = Math.max(20, img.width * sx);
		img.height = Math.max(20, img.height * sy);
	}
}

/**
 * Turns selected strokes and images about a point.
 */
export function rotateSelectedItems(
	strokes: Stroke[],
	images: PageImage[],
	c: { x: number; y: number },
	delta: number,
): void {
	for (const s of strokes) {
		for (const p of s.points) {
			const n = rotatePoint(p, c, delta);
			p.x = n.x;
			p.y = n.y;
		}
		if (s.shape) {
			rotateShapeAbout(s.shape, c, delta);
			s.bbox = computeShapeBoundingBox(s.shape, s.style.width);
		} else {
			s.bbox = computeBoundingBox(s.points, s.style.width);
		}
	}
	for (const img of images) rotateImageAbout(img, c, delta);
}

/**
 * Creates deep copies of selected strokes and images with a position offset.
 */
export function duplicateSelectedItems(
	strokes: Stroke[],
	images: PageImage[],
	offsetX = 30,
	offsetY = 30,
): { duplicatedStrokes: Stroke[]; duplicatedImages: PageImage[] } {
	const now = Date.now();

	const duplicatedStrokes: Stroke[] = strokes.map((s, idx) => {
		const newId = `stroke_${now}_dup_${idx}_${Math.random().toString(36).substring(2, 6)}`;
		const clonedPoints = s.points.map((p) => ({
			x: p.x + offsetX,
			y: p.y + offsetY,
			pressure: p.pressure,
			time: p.time,
		}));

		const clonedStroke: Stroke = {
			id: newId,
			points: clonedPoints,
			style: { ...s.style },
			isLocked: false,
		};

		if (s.shape) {
			clonedStroke.shape = {
				...s.shape,
				isLocked: false,
				handles: s.shape.handles.map((h) => ({
					...h,
					x: h.x + offsetX,
					y: h.y + offsetY,
				})),
				center: s.shape.center
					? { x: s.shape.center.x + offsetX, y: s.shape.center.y + offsetY }
					: undefined,
				arcOffset: s.shape.arcOffset
					? { x: s.shape.arcOffset.x + offsetX, y: s.shape.arcOffset.y + offsetY }
					: undefined,
			};
			clonedStroke.bbox = computeShapeBoundingBox(
				clonedStroke.shape,
				clonedStroke.style.width,
			);
		} else {
			clonedStroke.bbox = computeBoundingBox(
				clonedPoints,
				clonedStroke.style.width,
			);
		}

		return clonedStroke;
	});

	const duplicatedImages: PageImage[] = images.map((img, idx) => {
		const newImgId = `img_${now}_dup_${idx}_${Math.random().toString(36).substring(2, 6)}`;
		return {
			...img,
			id: newImgId,
			x: img.x + offsetX,
			y: img.y + offsetY,
			isLocked: false,
		};
	});

	return { duplicatedStrokes, duplicatedImages };
}

// ----------------------------------------------------
// Text boxes. Boxes are immutable: every helper returns a new box.
// ----------------------------------------------------

/** The boxes the lasso may take: locked boxes are skipped. */
export function selectableTexts(texts: PageText[]): PageText[] {
	return texts.filter((t) => !t.isLocked);
}

function textCenter(box: PageText, layout: Layout): { x: number; y: number } {
	return { x: box.x + layout.width / 2, y: box.y + layout.height / 2 };
}

/** Whether the box's centre lies inside the lasso polygon. */
export function textCenterInPolygon(
	box: PageText,
	layout: Layout,
	polygon: { x: number; y: number }[],
): boolean {
	const c = textCenter(box, layout);
	return isPointInPolygon(polygon, c.x, c.y);
}

export function translateTextBox(box: PageText, dx: number, dy: number): PageText {
	return { ...box, x: box.x + dx, y: box.y + dy };
}

/**
 * Scales a box's position and width about `origin`. Sizes never change: the
 * text rewraps. A turned box keeps its top-left offset and scales uniformly.
 */
export function scaleTextBox(
	box: PageText,
	sx: number,
	sy: number,
	origin: { x: number; y: number },
): PageText {
	const fx = Math.max(0.05, Math.abs(sx));
	const fy = Math.max(0.05, Math.abs(sy));
	const widthFactor = box.rotation ? Math.sqrt(fx * fy) : fx;
	const resized = resizeWidth(box, box.width * widthFactor);
	return {
		...resized,
		x: origin.x + (box.x - origin.x) * fx,
		y: origin.y + (box.y - origin.y) * fy,
	};
}

/** Turns the box's centre about `c` and adds `delta` to its rotation. */
export function rotateTextBox(
	box: PageText,
	layout: Layout,
	c: { x: number; y: number },
	delta: number,
): PageText {
	const next = rotatePoint(textCenter(box, layout), c, delta);
	const r = normalizeAngle((box.rotation ?? 0) + delta);
	const out: PageText = {
		...box,
		x: next.x - layout.width / 2,
		y: next.y - layout.height / 2,
		rotation: r,
	};
	if (r === 0) delete out.rotation;
	return out;
}

/** Sets the box's text colour and clears run colours; highlights stay. */
export function recolorTextBox(box: PageText, color: string): PageText {
	return {
		...box,
		color,
		blocks: box.blocks.map((b) => ({
			...b,
			runs: b.runs.map((run) => {
				if (run.color === undefined) return run;
				const rest = { ...run };
				delete rest.color;
				return rest;
			}),
		})),
	};
}

/** Unlocked copies with new ids, moved by the offset. */
export function duplicateTextBoxes(texts: PageText[], offsetX = 30, offsetY = 30): PageText[] {
	const now = Date.now();
	return texts.map((t, idx) => {
		const copy: PageText = {
			...structuredClone(t),
			id: `text_${now}_dup_${idx}_${Math.random().toString(36).substring(2, 6)}`,
			x: t.x + offsetX,
			y: t.y + offsetY,
		};
		delete copy.isLocked;
		return copy;
	});
}
