import { App, TFile, loadPdfJs } from 'obsidian';
import type { PageDimensions, PdfPageRef } from '../types';
import { pdfPageSize } from '../utils/geometry';

/** The PDF is not (or no longer) in the vault. */
export class PdfMissingError extends Error {
	constructor(path: string) {
		super(path);
		this.name = 'PdfMissingError';
	}
}

/** The PDF needs a password. */
export class PdfLockedError extends Error {
	constructor(path: string) {
		super(path);
		this.name = 'PdfLockedError';
	}
}

export interface PdfInfo {
	pageCount: number;
	/** Displayed size of every page in CSS px (CropBox, rotation applied). */
	sizes: PageDimensions[];
}

/** The parts of PDF.js (bundled with Obsidian, untyped there) this file uses. */
interface PdfViewport {
	width: number;
	height: number;
}
interface PdfPageProxy {
	view: [number, number, number, number];
	rotate: number;
	getViewport(options: { scale: number }): PdfViewport;
	render(options: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): { promise: Promise<void> };
}
interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPageProxy>;
	destroy(): Promise<void>;
}
interface PdfJs {
	getDocument(options: { data: Uint8Array }): { promise: Promise<PdfDocument> };
}

/** Rendered pages kept in memory (a few screens' worth of pages)… */
const MAX_CACHED_PAGES = 12;
/** …and at most this many pixels in all (about 100 MB). */
const MAX_CACHED_PIXELS = 25_000_000;
/** CSS px per PDF point. */
const PX_PER_PT = 1 / 0.75;

/**
 * Loads PDFs from the vault with Obsidian's PDF.js and renders their pages
 * into canvases. One instance per app, shared by pages, thumbnails, embeds
 * and the export. Documents stay open while a notebook shows them
 * (`retainOnly`), until `forget` or `dispose`.
 */
export class PdfSource {
	private lib: Promise<PdfJs> | null = null;
	private docs = new Map<string, Promise<PdfDocument>>();
	/** Rendered pages, least recently used first. */
	private cache = new Map<string, HTMLCanvasElement>();
	private pending = new Map<string, Promise<HTMLCanvasElement>>();

	constructor(private readonly app: App) {}

	private pdfjs(): Promise<PdfJs> {
		this.lib ??= loadPdfJs() as Promise<PdfJs>;
		return this.lib;
	}

	private load(path: string): Promise<PdfDocument> {
		let doc = this.docs.get(path);
		if (!doc) {
			doc = (async () => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw new PdfMissingError(path);
				const [lib, data] = await Promise.all([this.pdfjs(), this.app.vault.readBinary(file)]);
				try {
					return await lib.getDocument({ data: new Uint8Array(data) }).promise;
				} catch (err) {
					if ((err as { name?: string })?.name === 'PasswordException') throw new PdfLockedError(path);
					throw err;
				}
			})();
			// A failed load is not cached, so a later attempt (file synced, renamed back) can work
			doc.catch(() => {
				if (this.docs.get(path) === doc) this.docs.delete(path);
			});
			this.docs.set(path, doc);
		}
		return doc;
	}

	/** Page count and page sizes; reads the file, renders nothing. */
	public async info(path: string): Promise<PdfInfo> {
		return this.describe(await this.load(path));
	}

	/** Page count and sizes of a PDF that is not in the vault yet. */
	public async inspect(data: Uint8Array): Promise<PdfInfo> {
		const lib = await this.pdfjs();
		let doc: PdfDocument;
		try {
			// PDF.js may take over the buffer: give it a copy
			doc = await lib.getDocument({ data: data.slice() }).promise;
		} catch (err) {
			if ((err as { name?: string })?.name === 'PasswordException') throw new PdfLockedError('');
			throw err;
		}
		try {
			return await this.describe(doc);
		} finally {
			void doc.destroy();
		}
	}

	private async describe(doc: PdfDocument): Promise<PdfInfo> {
		const sizes: PageDimensions[] = [];
		for (let n = 1; n <= doc.numPages; n++) {
			const page = await doc.getPage(n);
			sizes.push(pdfPageSize(page.view, page.rotate));
		}
		return { pageCount: doc.numPages, sizes };
	}

	/** The raw bytes of a PDF (for the export). */
	public async bytes(path: string): Promise<Uint8Array> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new PdfMissingError(path);
		return new Uint8Array(await this.app.vault.readBinary(file));
	}

	/**
	 * A page rendered at `scale` device pixels per CSS px. The canvas is shared
	 * through the cache: draw it, never change it. A caller may keep it as long
	 * as it shows it; the cache only drops its own reference.
	 * `cache: false` (thumbnails) renders a canvas of the caller's own and keeps
	 * the large pages in the cache.
	 */
	public render(ref: PdfPageRef, scale: number, options?: { cache?: boolean }): Promise<HTMLCanvasElement> {
		if (options?.cache === false) return this.renderNow(ref, scale);
		const key = `${ref.path}#${ref.page}@${scale}`;
		const hit = this.cache.get(key);
		if (hit) {
			this.cache.delete(key);
			this.cache.set(key, hit);
			return Promise.resolve(hit);
		}
		let job = this.pending.get(key);
		if (!job) {
			const started = this.renderNow(ref, scale);
			const settle = (canvas?: HTMLCanvasElement) => {
				// Forgotten meanwhile (the PDF changed): this is the old picture
				if (this.pending.get(key) !== started) return;
				this.pending.delete(key);
				if (canvas) this.remember(key, canvas);
			};
			started.then(settle, () => settle());
			this.pending.set(key, started);
			job = started;
		}
		return job;
	}

	private async renderNow(ref: PdfPageRef, scale: number): Promise<HTMLCanvasElement> {
		const doc = await this.load(ref.path);
		if (ref.page < 1 || ref.page > doc.numPages) throw new Error(`Page ${ref.page} not in ${ref.path}`);
		const page = await doc.getPage(ref.page);
		const viewport = page.getViewport({ scale: scale * PX_PER_PT });
		const canvas = createEl('canvas');
		canvas.width = Math.max(1, Math.round(viewport.width));
		canvas.height = Math.max(1, Math.round(viewport.height));
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('No 2D context');
		// White paper under transparent PDF pages
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		await page.render({ canvasContext: ctx, viewport }).promise;
		return canvas;
	}

	private remember(key: string, canvas: HTMLCanvasElement): void {
		this.cache.set(key, canvas);
		const pixels = () => [...this.cache.values()].reduce((sum, c) => sum + c.width * c.height, 0);
		// The newest page always stays
		while (this.cache.size > 1 && (this.cache.size > MAX_CACHED_PAGES || pixels() > MAX_CACHED_PIXELS)) {
			// Only the reference is dropped: a page that still shows the canvas keeps it
			const oldKey = this.cache.keys().next().value as string;
			this.cache.delete(oldKey);
		}
	}

	/** Drops a PDF (it changed or moved): it is loaded again on the next use. */
	public forget(path: string): void {
		const doc = this.docs.get(path);
		this.docs.delete(path);
		void doc?.then((d) => d.destroy()).catch(() => undefined);
		for (const pages of [this.cache, this.pending]) {
			for (const key of [...pages.keys()]) {
				if (key.startsWith(`${path}#`)) pages.delete(key);
			}
		}
	}

	/** Closes every PDF not in `keep` (no open notebook shows it any more). */
	public retainOnly(keep: Set<string>): void {
		for (const path of [...this.docs.keys()]) {
			if (!keep.has(path)) this.forget(path);
		}
	}

	public dispose(): void {
		for (const path of [...this.docs.keys()]) this.forget(path);
		this.cache.clear();
		this.pending.clear();
	}
}

const sources = new WeakMap<App, PdfSource>();

/** The shared PdfSource of an app. */
export function pdfSourceFor(app: App): PdfSource {
	let source = sources.get(app);
	if (!source) {
		source = new PdfSource(app);
		sources.set(app, source);
	}
	return source;
}

/** Frees everything (plugin unload). */
export function disposePdfSource(app: App): void {
	sources.get(app)?.dispose();
	sources.delete(app);
}
