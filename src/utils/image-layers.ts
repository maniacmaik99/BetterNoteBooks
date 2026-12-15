/** Splits images into those under the ink and those over it, keeping their order. */
export function splitImageLayers<T extends { layer?: 'front' }>(images: T[]): { behind: T[]; front: T[] } {
	const behind: T[] = [];
	const front: T[] = [];
	for (const image of images) (image.layer === 'front' ? front : behind).push(image);
	return { behind, front };
}
