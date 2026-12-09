import { PageImage, Stroke } from '../types';

/** Deep copy of a stroke (points, style, shape) for copy-on-write edits. */
export function cloneStroke(stroke: Stroke): Stroke {
	const copy: Stroke = {
		...stroke,
		points: stroke.points.map((p) => ({ ...p })),
		style: { ...stroke.style },
		bbox: stroke.bbox ? { ...stroke.bbox } : undefined,
	};
	if (stroke.style.lassoFilter) copy.style.lassoFilter = { ...stroke.style.lassoFilter };
	if (stroke.shape) {
		copy.shape = {
			...stroke.shape,
			handles: stroke.shape.handles.map((h) => ({ ...h })),
			center: stroke.shape.center ? { ...stroke.shape.center } : undefined,
			arcOffset: stroke.shape.arcOffset ? { ...stroke.shape.arcOffset } : undefined,
		};
	}
	return copy;
}

export function cloneImage(img: PageImage): PageImage {
	return { ...img };
}
