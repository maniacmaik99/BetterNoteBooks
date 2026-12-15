/** Splits images into those under the ink and those over it, keeping their order. */
export function splitImageLayers<T extends { layer?: 'front' }>(images: T[]): { behind: T[]; front: T[] } {
	const behind: T[] = [];
	const front: T[] = [];
	for (const image of images) (image.layer === 'front' ? front : behind).push(image);
	return { behind, front };
}

/** True if an image in front of the ink covers part of `box` (page px). */
export function frontImageOverlaps(
	box: { minX: number; minY: number; maxX: number; maxY: number },
	images: { layer?: 'front'; x: number; y: number; width: number; height: number }[],
): boolean {
	return images.some(
		(i) => i.layer === 'front' && i.x < box.maxX && i.x + i.width > box.minX && i.y < box.maxY && i.y + i.height > box.minY,
	);
}
