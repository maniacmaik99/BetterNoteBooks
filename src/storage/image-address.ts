import type { NotebookDocument, NotebookPage, PageImage } from '../types';

/** Addresses that never leave the device: embedded data, runtime URLs and Obsidian's own vault URLs. */
const LOCAL_ADDRESS = /^(data:|blob:|app:|capacitor:|https?:\/\/localhost\/_capacitor_file_\/)/i;

/**
 * Refused addresses of an image. A symbol key keeps them away from everything
 * that reads or copies the image as data, and still follows `{ ...image }`.
 */
const REFUSED = Symbol('refused image addresses');

type Address = 'src' | 'originalSrc';
type CheckedImage = PageImage & { [REFUSED]?: Partial<Record<Address, string>> };

/**
 * Empties an image address that points outside the vault, so opening a shared
 * notebook contacts nobody. The address is put back when saving.
 */
export function refuseOutsideAddresses(image: PageImage): void {
	for (const key of ['src', 'originalSrc'] as const) {
		const address = image[key];
		if (!address || LOCAL_ADDRESS.test(address)) continue;
		const checked = image as CheckedImage;
		checked[REFUSED] = { ...checked[REFUSED], [key]: address };
		image[key] = '';
	}
}

const isRefused = (image: PageImage | undefined): boolean => !!image && REFUSED in image;

function hasRefused(page: NotebookPage): boolean {
	return (page.images ?? []).some(isRefused) || isRefused(page.backgroundImage);
}

type Replacer = (this: unknown, key: string, value: unknown) => unknown;

/** JSON replacer that writes refused addresses back; `inner` itself if there are none (a replacer is slow). */
export function keepRefusedAddresses(doc: NotebookDocument, inner?: Replacer): Replacer | undefined {
	if (!doc.pages.some(hasRefused)) return inner;
	return function (this: unknown, key: string, value: unknown): unknown {
		if (value === '' && (key === 'src' || key === 'originalSrc')) {
			const address = (this as CheckedImage)[REFUSED]?.[key];
			if (address) return address;
		}
		return inner ? inner.call(this, key, value) : value;
	};
}
