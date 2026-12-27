import { App, TFile, base64ToArrayBuffer } from 'obsidian';
import { NotebookDocument, NotebookPage, PageImage } from '../types';

/** Longest image side kept in memory; larger images cost CPU on every redraw. */
export const MAX_IMAGE_SIDE = 1600;

// Maps, not objects: the keys come from files and may be "constructor"
const MIME_BY_EXT = new Map(Object.entries({
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	gif: 'image/gif',
	svg: 'image/svg+xml',
	bmp: 'image/bmp',
	avif: 'image/avif',
}));

const EXT_BY_MIME = new Map(Object.entries({
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp',
	'image/gif': 'gif',
	'image/svg+xml': 'svg',
	'image/bmp': 'bmp',
	'image/avif': 'avif',
}));

/** Every image of a page that may live in a file, including its paper template. */
function pageImages(page: NotebookPage): PageImage[] {
	const images = page.images ?? [];
	return page.backgroundImage ? [...images, page.backgroundImage] : images;
}

export function mimeForExtension(ext: string): string {
	return MIME_BY_EXT.get(ext.toLowerCase()) ?? 'image/png';
}

/**
 * Stores notebook images as real files in the vault (Obsidian's attachment
 * folder) instead of base64 inside the notebook. The notebook keeps the file
 * path; at runtime each image gets an in-memory URL.
 *
 * An image is "in sync" when its `src` is the runtime URL this store made for
 * its `vaultPath`: only then may `src` be left out when saving.
 */
export class ImageFiles {
	/** vaultPath -> runtime src made from that file */
	private srcByPath = new Map<string, string>();
	/** runtime src -> vaultPath: the same image data always maps to one file */
	private pathBySrc = new Map<string, string>();
	private blobUrls = new Set<string>();
	private writeChain: Promise<unknown> = Promise.resolve();

	constructor(private readonly app: App) {}

	/** Remembers that `src` shows the file at `path` (e.g. an image picked from the vault). */
	public register(path: string, src: string): void {
		this.srcByPath.set(path, src);
		this.pathBySrc.set(src, path);
	}

	public isInSync(path: string | undefined, src: string | undefined): boolean {
		return !!path && !!src && this.srcByPath.get(path) === src;
	}

	/**
	 * JSON replacer for saving: leaves out image data that lives in a file.
	 * Blob URLs are never persistable, so they are dropped whenever a file exists.
	 */
	public replacer(): (this: unknown, key: string, value: unknown) => unknown {
		const isInSync = (path: string, src: string): boolean => this.isInSync(path, src);
		return function (this: unknown, key: string, value: unknown): unknown {
			if ((key !== 'src' && key !== 'originalSrc') || typeof value !== 'string') return value;
			const holder = this as Partial<PageImage>;
			const path = key === 'src' ? holder.vaultPath : holder.originalVaultPath;
			if (!path) return value;
			if (isInSync(path, value) || value.startsWith('blob:')) return undefined;
			return value;
		};
	}

	/**
	 * Loads every image that is stored as a file. Returns the ids of the pages
	 * whose images changed.
	 */
	public async loadDocument(doc: NotebookDocument, sourcePath: string): Promise<Set<string>> {
		const changed = new Set<string>();
		for (const page of doc.pages) {
			for (const img of pageImages(page)) {
				if (img.vaultPath && !img.src) {
					const loaded = await this.load(img.vaultPath, sourcePath);
					if (loaded) {
						img.vaultPath = loaded.path;
						img.src = loaded.src;
						changed.add(page.id);
					}
				}
				if (img.originalVaultPath && !img.originalSrc) {
					const loaded = await this.load(img.originalVaultPath, sourcePath);
					if (loaded) {
						img.originalVaultPath = loaded.path;
						img.originalSrc = loaded.src;
					}
				}
			}
		}
		return changed;
	}

	/**
	 * Writes every image that is still embedded (base64) to its own file.
	 * Mutates the images in place: undo snapshots share them, which keeps the
	 * history pointing at the same files. Returns true if anything was written.
	 */
	public externalize(doc: NotebookDocument, sourcePath: string, baseName: string): Promise<boolean> {
		// Serialize writes so two quick saves never write the same image twice
		const run = this.writeChain.then(() => this.externalizeNow(doc, sourcePath, baseName));
		this.writeChain = run.catch(() => undefined);
		return run;
	}

	public dispose(): void {
		for (const url of this.blobUrls) URL.revokeObjectURL(url);
		this.blobUrls.clear();
		this.srcByPath.clear();
		this.pathBySrc.clear();
	}

	private async externalizeNow(doc: NotebookDocument, sourcePath: string, baseName: string): Promise<boolean> {
		let wrote = false;
		for (const page of doc.pages) {
			for (const img of pageImages(page)) {
				if (img.src?.startsWith('data:') && !this.isInSync(img.vaultPath, img.src)) {
					const path = await this.write(img.src, sourcePath, baseName);
					if (path) {
						img.vaultPath = path;
						wrote = true;
					}
				}
				if (img.originalSrc?.startsWith('data:') && !this.isInSync(img.originalVaultPath, img.originalSrc)) {
					const path = await this.write(img.originalSrc, sourcePath, `${baseName}-original`);
					if (path) {
						img.originalVaultPath = path;
						wrote = true;
					}
				}
			}
		}
		return wrote;
	}

	private async write(dataUrl: string, sourcePath: string, baseName: string): Promise<string | null> {
		// Already written (e.g. an undo brought back the embedded copy): reuse that file
		const existing = this.pathBySrc.get(dataUrl);
		if (existing && this.app.vault.getAbstractFileByPath(existing)) return existing;
		const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
		if (!match) return null;
		const mime = match[1]!;
		const ext = EXT_BY_MIME.get(mime);
		if (!ext) return null;
		const name = `${sanitize(baseName)}-${timestamp()}.${ext}`;
		try {
			// Damaged data throws here: that picture stays in the notebook
			const bytes = match[2] ? new Uint8Array(base64ToArrayBuffer(match[3]!)) : new TextEncoder().encode(decodeURIComponent(match[3]!));
			const path = await this.app.fileManager.getAvailablePathForAttachment(name, sourcePath);
			await this.app.vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
			this.register(path, dataUrl);
			return path;
		} catch (err) {
			console.error('BetterNoteBooks: could not save image as file', err);
			return null;
		}
	}

	/** Finds the file (also after it was moved: by name) and makes a runtime URL. */
	public async load(path: string, sourcePath: string): Promise<{ path: string; src: string } | null> {
		if (typeof path !== 'string') return null; // damaged notebook
		let file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) {
			const name = path.split('/').pop() ?? path;
			file = this.app.metadataCache.getFirstLinkpathDest(name, sourcePath);
		}
		if (!(file instanceof TFile)) return null;

		const cached = this.srcByPath.get(file.path);
		if (cached) return { path: file.path, src: cached };

		try {
			const buffer = await this.app.vault.readBinary(file);
			const url = URL.createObjectURL(new Blob([buffer], { type: mimeForExtension(file.extension) }));
			this.blobUrls.add(url);
			const src = await downscaleUrl(url);
			if (src !== url) {
				URL.revokeObjectURL(url);
				this.blobUrls.delete(url);
			}
			this.register(file.path, src);
			return { path: file.path, src };
		} catch (err) {
			console.error('BetterNoteBooks: could not load image file', file.path, err);
			return null;
		}
	}
}

/** Shrinks an image to MAX_IMAGE_SIDE; returns the original if already small (or SVG). */
export function downscaleImage(img: HTMLImageElement, src: string): string {
	const w = img.naturalWidth;
	const h = img.naturalHeight;
	if (!w || !h || Math.max(w, h) <= MAX_IMAGE_SIDE || src.startsWith('data:image/svg')) {
		return src;
	}
	const ratio = MAX_IMAGE_SIDE / Math.max(w, h);
	const canvas = createEl('canvas');
	canvas.width = Math.round(w * ratio);
	canvas.height = Math.round(h * ratio);
	const ctx = canvas.getContext('2d');
	if (!ctx) return src;
	ctx.imageSmoothingQuality = 'high';
	ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
	const type = src.startsWith('data:image/png') || src.startsWith('data:image/gif') ? 'image/png' : 'image/jpeg';
	const result = canvas.toDataURL(type, 0.9);
	canvas.width = 0;
	canvas.height = 0;
	return src.startsWith('data:') && result.length >= src.length ? src : result;
}

function downscaleUrl(url: string): Promise<string> {
	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => resolve(downscaleImage(img, url));
		img.onerror = () => resolve(url);
		img.src = url;
	});
}

function sanitize(name: string): string {
	return name.replace(/[\\/:*?"<>|#^[\]]+/g, '-').trim() || 'notebook';
}

function timestamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${Math.random().toString(36).slice(2, 5)}`;
}
