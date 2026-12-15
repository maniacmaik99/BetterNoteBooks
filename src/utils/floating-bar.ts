export interface Box {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface BarPlacement {
	/** Centre of the bar */
	x: number;
	/** Bottom edge of the bar when above the shape, top edge when below */
	y: number;
	below: boolean;
}

/**
 * Places a floating bar above a shape (below it when there is no room),
 * kept inside the visible part of the page. All values are page px.
 */
export function placeFloatingBar(o: {
	box: Box;
	barWidth: number;
	barHeight: number;
	visible: Box;
	margin: number;
	gap: number;
}): BarPlacement {
	const { box, barWidth, barHeight, visible: v, margin, gap } = o;
	const centerX = (box.minX + box.maxX) / 2;
	const inView = box.maxX >= v.minX && box.minX <= v.maxX && box.maxY >= v.minY && box.minY <= v.maxY;
	// Scrolled out of view: keep the bar with its shape
	if (!inView) return { x: centerX, y: box.minY - gap, below: false };

	const half = barWidth / 2;
	const lo = v.minX + margin + half;
	const hi = v.maxX - margin - half;
	const x = lo <= hi ? Math.max(lo, Math.min(hi, centerX)) : (v.minX + v.maxX) / 2;

	if (box.minY - gap - barHeight >= v.minY + margin) return { x, y: box.minY - gap, below: false };
	if (box.maxY + gap + barHeight <= v.maxY - margin) return { x, y: box.maxY + gap, below: true };
	return { x, y: v.minY + margin, below: true };
}
