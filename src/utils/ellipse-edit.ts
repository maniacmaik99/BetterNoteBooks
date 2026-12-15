import { GeometricShape } from '../types';

/** Width and height closer than this (relative) snap to a perfect circle. */
export const CIRCLE_SNAP_RATIO = 0.08;
const MIN_RADIUS = 8;

export function snapCircle(rx: number, ry: number): { rx: number; ry: number } {
	if (Math.abs(rx - ry) / Math.max(rx, ry, 1) < CIRCLE_SNAP_RATIO) {
		const r = (rx + ry) / 2;
		return { rx: r, ry: r };
	}
	return { rx, ry };
}

/** Writes both radii and moves the two radius handles onto the outline. */
export function setEllipseRadii(shape: GeometricShape, rx: number, ry: number): void {
	if (!shape.center) return;
	shape.radiusX = rx;
	shape.radiusY = ry;
	for (const h of shape.handles) {
		if (h.id === 'h_rad_x') {
			h.x = shape.center.x + rx;
			h.y = shape.center.y;
		} else if (h.id === 'h_rad_y') {
			h.x = shape.center.x;
			h.y = shape.center.y + ry;
		}
	}
}

/** The right handle sets the width, the bottom handle the height. */
export function dragEllipseHandle(shape: GeometricShape, handleId: string, x: number, y: number): void {
	const c = shape.center;
	if (!c) return;
	let rx = shape.radiusX ?? 30;
	let ry = shape.radiusY ?? rx;
	if (handleId === 'h_rad_x') rx = Math.max(MIN_RADIUS, Math.abs(x - c.x));
	else if (handleId === 'h_rad_y') ry = Math.max(MIN_RADIUS, Math.abs(y - c.y));
	else return;
	const snapped = snapCircle(rx, ry);
	setEllipseRadii(shape, snapped.rx, snapped.ry);
}

/** Scales from the given starting radii, keeping the proportions. */
export function scaleEllipse(shape: GeometricShape, rx0: number, ry0: number, factor: number): void {
	const k = Math.max(MIN_RADIUS / Math.max(1, Math.min(rx0, ry0)), factor);
	setEllipseRadii(shape, rx0 * k, ry0 * k);
}
