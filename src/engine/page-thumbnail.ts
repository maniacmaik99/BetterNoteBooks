import { splitImageLayers } from '../utils/image-layers';
import { drawPlacedImage } from '../utils/rotation';
import type { App } from 'obsidian';
import { NotebookPage, PageImage, Stroke } from '../types';
import { tapeStrokes } from '../tape/page-tapes';
import { pageDimensions } from '../utils/geometry';
import { pdfSourceFor } from '../pdf/pdf-source';
import { canvasMeasure, defaultFontStack, drawTextLayer } from '../text/text-render';
import { applyStrokeStyle, drawBackgroundPattern, drawGeometricShape, drawStroke, fitToPage } from './stroke-renderer';

/** Thumbnail width in CSS pixels. */
export const THUMB_WIDTH = 56;

/**
 * Small page previews for the sidebar, made to be cheap on CPU-only machines:
 * a thumbnail is only drawn while visible, during idle time, one per idle
 * slice, and redrawn only after its page changed.
 */
export class PageThumbnails {
	private canvases = new Map<string, HTMLCanvasElement>();
	private dirty = new Set<string>();
	private visible = new Set<string>();
	private queue: string[] = [];
	private idleHandle: number | null = null;
	private images = new Map<string, HTMLImageElement>();
	private observer: IntersectionObserver | null = null;

	/** Small renders of PDF pages, one per thumbnail, keyed by what they show. */
	private pdfThumbs = new Map<string, { key: string; canvas: HTMLCanvasElement | null }>();

	constructor(
		private getPage: (pageId: string) => NotebookPage | undefined,
		private app?: App,
	) {}

	/** The rendered PDF page for a thumbnail, or null while it is being rendered. */
	private pdfThumb(page: NotebookPage, scale: number): HTMLCanvasElement | null {
		const ref = page.background === 'pdf' ? page.pdf : undefined;
		if (!ref || !this.app) return null;
		const key = `${ref.path}#${ref.page}@${scale}`;
		const known = this.pdfThumbs.get(page.id);
		if (known?.key === key) return known.canvas;
		this.pdfThumbs.set(page.id, { key, canvas: null });
		pdfSourceFor(this.app)
			.render(ref, scale, { cache: false })
			.then((canvas) => {
				if (this.pdfThumbs.get(page.id)?.key !== key) return;
				this.pdfThumbs.set(page.id, { key, canvas });
				this.invalidate(page.id);
			})
			.catch(() => {
				// Not remembered: the next redraw tries again (the PDF may be synced by then)
				if (this.pdfThumbs.get(page.id)?.key === key) this.pdfThumbs.delete(page.id);
			});
		return null;
	}

	/** Returns the (possibly not yet drawn) thumbnail canvas for a page. */
	public get(pageId: string): HTMLCanvasElement {
		let canvas = this.canvases.get(pageId);
		if (!canvas) {
			canvas = createEl('canvas', { cls: 'betternotebook-page-thumb' });
			canvas.dataset.pageId = pageId;
			this.canvases.set(pageId, canvas);
			this.dirty.add(pageId);
		}
		this.observe(canvas);
		return canvas;
	}

	/** Marks a page as changed; it is redrawn when visible and the CPU is idle. */
	public invalidate(pageId: string): void {
		if (!this.canvases.has(pageId)) return;
		this.dirty.add(pageId);
		if (this.visible.has(pageId)) this.enqueue(pageId);
	}

	public invalidateAll(): void {
		for (const id of this.canvases.keys()) this.invalidate(id);
	}

	/** Drops thumbnails of pages that no longer exist. */
	public prune(existingIds: Set<string>): void {
		for (const [id, canvas] of this.canvases) {
			if (existingIds.has(id)) continue;
			this.observer?.unobserve(canvas);
			canvas.width = 0;
			canvas.height = 0;
			this.canvases.delete(id);
			this.dirty.delete(id);
			this.visible.delete(id);
		}
	}

	public destroy(): void {
		this.observer?.disconnect();
		this.observer = null;
		if (this.idleHandle !== null) cancelIdle(this.idleHandle);
		this.idleHandle = null;
		for (const canvas of this.canvases.values()) {
			canvas.width = 0;
			canvas.height = 0;
		}
		this.canvases.clear();
		this.images.clear();
		this.queue = [];
	}

	private observe(canvas: HTMLCanvasElement): void {
		if (typeof IntersectionObserver === 'undefined') {
			// No observer support: treat everything as visible
			const id = canvas.dataset.pageId!;
			this.visible.add(id);
			if (this.dirty.has(id)) this.enqueue(id);
			return;
		}
		this.observer ??= new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset.pageId;
					if (!id) continue;
					if (entry.isIntersecting) {
						this.visible.add(id);
						if (this.dirty.has(id)) this.enqueue(id);
					} else {
						this.visible.delete(id);
					}
				}
			},
			{ rootMargin: '200px 0px' },
		);
		this.observer.observe(canvas);
	}

	private enqueue(pageId: string): void {
		if (!this.queue.includes(pageId)) this.queue.push(pageId);
		if (this.idleHandle === null) this.idleHandle = requestIdle(this.work);
	}

	private work = (): void => {
		this.idleHandle = null;
		// One thumbnail per idle slice keeps input latency untouched
		while (this.queue.length > 0) {
			const id = this.queue.shift()!;
			if (!this.dirty.has(id) || !this.visible.has(id)) continue;
			this.render(id);
			break;
		}
		if (this.queue.length > 0) this.idleHandle = requestIdle(this.work);
	};

	private render(pageId: string): void {
		const page = this.getPage(pageId);
		const canvas = this.canvases.get(pageId);
		if (!page || !canvas) return;
		this.dirty.delete(pageId);

		const dims = pageDimensions(page);
		const cssW = THUMB_WIDTH;
		const cssH = Math.round((THUMB_WIDTH * dims.height) / dims.width);
		const dpr = Math.min(2, canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1);
		const w = Math.round(cssW * dpr);
		const h = Math.round(cssH * dpr);
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
			canvas.style.width = `${cssW}px`;
			canvas.style.height = `${cssH}px`;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const scale = w / dims.width;
		drawWholePage(ctx, page, scale, (img) => this.image(img, pageId), true, this.pdfThumb(page, Math.ceil(scale * 8) / 8), undefined, true);
	}

	/** Image elements shared across thumbnails; a late load redraws the page. */
	private image(img: PageImage, pageId: string): HTMLImageElement | null {
		if (!img.src) return null;
		let el = this.images.get(img.src);
		if (!el) {
			el = new Image();
			el.onload = () => this.invalidate(pageId);
			el.src = img.src;
			this.images.set(img.src, el);
		} else if (!el.complete) {
			el.addEventListener('load', () => this.invalidate(pageId), { once: true });
		}
		return el;
	}
}

/**
 * Draws a complete page (paper, pattern, images, text boxes, strokes) at `scale` device
 * pixels per page unit. `thin` = small preview: strokes become simple lines
 * at least one device pixel wide, because real widths would break up.
 */
export function drawWholePage(
	ctx: CanvasRenderingContext2D,
	page: NotebookPage,
	scale: number,
	getImage: (img: PageImage) => HTMLImageElement | null,
	thin: boolean,
	/** Rendered PDF page for background 'pdf' (null: not rendered yet). */
	pdf: CanvasImageSource | null = null,
	/** Shows the page from this point on (an excerpt); the canvas size decides how much. */
	view?: { x: number; y: number; hidePattern: boolean },
	/** Study tape, always covered. Off by default: notes and exports show what is under it. */
	withTapes = false,
): void {
	const dims = pageDimensions(page);
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.globalAlpha = 1;
	ctx.globalCompositeOperation = 'source-over';
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
	ctx.setTransform(scale, 0, 0, scale, -(view?.x ?? 0) * scale || 0, -(view?.y ?? 0) * scale || 0);
	const all = { minX: 0, minY: 0, maxX: dims.width, maxY: dims.height };
	if (!view?.hidePattern) drawBackgroundPattern(ctx, page.background, dims.width, dims.height, all);
	if (page.background === 'pdf' && pdf) ctx.drawImage(pdf, 0, 0, dims.width, dims.height);

	if (page.background === 'image' && page.backgroundImage) {
		const el = getImage(page.backgroundImage);
		if (el?.complete && el.naturalWidth > 0) {
			const r = fitToPage(el.naturalWidth, el.naturalHeight, dims.width, dims.height);
			ctx.drawImage(el, r.x, r.y, r.width, r.height);
		}
	}
	const layers = splitImageLayers(page.images);
	const drawImages = (images: PageImage[]) => {
		for (const img of images) {
			const el = getImage(img);
			if (el?.complete && el.naturalWidth > 0) {
				ctx.globalAlpha = 1;
				ctx.globalCompositeOperation = 'source-over';
				drawPlacedImage(ctx, el, img);
			}
		}
	};
	drawImages(layers.behind);
	const texts = page.texts ?? [];
	const measure = texts.length ? canvasMeasure(ctx) : null;
	const stack = texts.length ? defaultFontStack() : '';
	if (measure) drawTextLayer(ctx, texts, 'behind', measure, stack);
	// Highlighters go underneath pen strokes, like on the page itself
	const minWidth = 1 / scale;
	for (const pass of [true, false]) {
		for (const st of page.strokes) {
			if ((st.style.tool === 'highlighter') !== pass) continue;
			if (thin) drawThumbStroke(ctx, st, minWidth);
			else drawStroke(ctx, st);
		}
	}
	drawImages(layers.front);
	if (measure) drawTextLayer(ctx, texts, 'front', measure, stack);
	if (withTapes) {
		for (const tape of page.tapes ?? []) {
			tapeStrokes(tape).forEach((st, i) => {
				// The strip keeps its exact shape in small previews too, so nothing peeks out
				if (thin && i > 0) drawThumbStroke(ctx, st, minWidth);
				else drawStroke(ctx, st);
			});
		}
	}
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.globalAlpha = 1;
	ctx.globalCompositeOperation = 'source-over';
}

function drawThumbStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, minWidth: number): void {
	const style = { ...stroke.style, width: Math.max(stroke.style.width, minWidth) };
	if (stroke.shape) {
		drawGeometricShape(ctx, stroke.shape, style);
		return;
	}
	const pts = stroke.points;
	if (pts.length === 0) return;
	applyStrokeStyle(ctx, style);
	ctx.setLineDash([]);
	ctx.lineWidth = style.width;
	ctx.beginPath();
	ctx.moveTo(pts[0]!.x, pts[0]!.y);
	// Every other point is plenty at thumbnail size
	for (let i = 1; i < pts.length; i += 2) ctx.lineTo(pts[i]!.x, pts[i]!.y);
	const last = pts[pts.length - 1]!;
	ctx.lineTo(last.x, last.y + (pts.length === 1 ? 0.01 : 0));
	ctx.stroke();
}

type IdleWindow = Window & {
	requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
	cancelIdleCallback?: (handle: number) => void;
};

function requestIdle(cb: () => void): number {
	const w = window as IdleWindow;
	return w.requestIdleCallback ? w.requestIdleCallback(cb, { timeout: 1000 }) : window.setTimeout(cb, 50);
}

function cancelIdle(handle: number): void {
	const w = window as IdleWindow;
	if (w.cancelIdleCallback) w.cancelIdleCallback(handle);
	else window.clearTimeout(handle);
}
