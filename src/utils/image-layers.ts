import { PageImage } from '../types';
import { imageBounds } from './rotation';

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
	images: PageImage[],
): boolean {
	return images.some((i) => {
		if (i.layer !== 'front') return false;
		const b = imageBounds(i);
		return b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY;
	});
}
