import type { BoundingBox, NotebookDocument, NotebookPage, PageClip, PageDimensions, PageImage, PageTape, PageText, Stroke } from '../types';
import type { Layout } from '../text/text-layout';
import { computeBoundingBox, computeShapeBoundingBox } from '../utils/geometry';
import { tapeBox } from '../tape/page-tapes';
import { imageCenter } from '../utils/rotation';

/**
 * Excerpts ("clips"): named rectangles of a page that a note can show with
 * `![[Notebook.bnp#clip-<id>]]`. Clips are immutable: every change makes a new one.
 */

/** Smallest side of a clip, page px. */
export const MIN_CLIP = 24;

export type ClipCorner = 'tl' | 'tr' | 'br' | 'bl';

const REF = /^#?clip-([a-z0-9]+)$/i;

export function clipSubpath(id: string): string {
	return `#clip-${id}`;
}

export function isClipRef(subpath: string): boolean {
	return REF.test(subpath.trim());
}

/** The clip a link points to, on whichever page it is now. */
export function findClip(doc: NotebookDocument, subpath: string): { page: NotebookPage; clip: PageClip } | null {
	const id = REF.exec(subpath.trim())?.[1];
	if (!id) return null;
	for (const page of doc.pages) {
		const clip = page.clips?.find((c) => c.id === id);
		if (clip) return { page, clip };
	}
	return null;
}

function newId(): string {
	return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function createClip(name: string, rect: Pick<PageClip, 'x' | 'y' | 'width' | 'height'>): PageClip {
	return { id: newId(), name, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** Copies for a duplicated page: links keep pointing at the original. */
export function copyClips(clips: PageClip[]): PageClip[] {
	return clips.map((c) => ({ ...c, id: newId() }));
}

const between = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

/**
 * The part of the clip that is on the page, or null if none is. A page can
 * become smaller after the clip was made: moving the clip instead would show
 * other content.
 */
export function cutClip(clip: PageClip, dims: PageDimensions): PageClip | null {
	const x = Math.max(0, clip.x);
	const y = Math.max(0, clip.y);
	const width = Math.min(dims.width, clip.x + clip.width) - x;
	const height = Math.min(dims.height, clip.y + clip.height) - y;
	return width >= 1 && height >= 1 ? { ...clip, x, y, width, height } : null;
}

/** The clip pushed back onto the page (while it is dragged) and at least MIN_CLIP large. */
export function fitClip(clip: PageClip, dims: PageDimensions): PageClip {
	const width = between(clip.width, MIN_CLIP, dims.width);
	const height = between(clip.height, MIN_CLIP, dims.height);
	return { ...clip, width, height, x: between(clip.x, 0, dims.width - width), y: between(clip.y, 0, dims.height - height) };
}

/** Moves one corner to a point; the opposite corner stays. */
export function resizeClip(clip: PageClip, corner: ClipCorner, x: number, y: number, dims: PageDimensions): PageClip {
	const right = clip.x + clip.width;
	const bottom = clip.y + clip.height;
	const out = { ...clip };
	if (corner === 'tl' || corner === 'bl') {
		out.x = between(x, 0, right - MIN_CLIP);
		out.width = right - out.x;
	} else {
		out.width = between(x, clip.x + MIN_CLIP, dims.width) - clip.x;
	}
	if (corner === 'tl' || corner === 'tr') {
		out.y = between(y, 0, bottom - MIN_CLIP);
		out.height = bottom - out.y;
	} else {
		out.height = between(y, clip.y + MIN_CLIP, dims.height) - clip.y;
	}
	return out;
}

function strokeBox(s: Stroke): BoundingBox {
	return s.bbox ?? (s.shape ? computeShapeBoundingBox(s.shape, s.style.width) : computeBoundingBox(s.points, s.style.width));
}

/** What moves with the clip: everything unlocked whose centre is inside. */
export function itemsInClip(
	page: NotebookPage,
	clip: PageClip,
	layoutOf: (t: PageText) => Layout,
): { strokes: Stroke[]; images: PageImage[]; texts: PageText[]; tapes: PageTape[] } {
	const has = (x: number, y: number) => x >= clip.x && x <= clip.x + clip.width && y >= clip.y && y <= clip.y + clip.height;
	return {
		strokes: page.strokes.filter((s) => {
			if (s.isLocked || s.shape?.isLocked) return false;
			const b = strokeBox(s);
			return has((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
		}),
		images: page.images.filter((i) => {
			const c = imageCenter(i);
			return !i.isLocked && has(c.x, c.y);
		}),
		texts: (page.texts ?? []).filter((t) => {
			if (t.isLocked) return false;
			const l = layoutOf(t);
			return has(t.x + l.width / 2, t.y + l.height / 2);
		}),
		tapes: (page.tapes ?? []).filter((t) => {
			const b = tapeBox(t);
			return has((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
		}),
	};
}

/** Checks the clips of a loaded page; damaged and repeated entries are dropped. */
export function sanitizeClips(value: unknown): PageClip[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const out: PageClip[] = [];
	for (const v of value as unknown[]) {
		if (typeof v !== 'object' || v === null) continue;
		const { id, name, x, y, width, height } = v as Record<string, unknown>;
		if (typeof id !== 'string' || !REF.test(clipSubpath(id)) || seen.has(id)) continue;
		if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
		if ((width as number) <= 0 || (height as number) <= 0) continue;
		seen.add(id);
		out.push({ id, name: typeof name === 'string' ? name.slice(0, 200) : '', x: x as number, y: y as number, width: width as number, height: height as number });
	}
	return out;
}
