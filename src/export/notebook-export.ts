import { App, TFile } from 'obsidian';
import { drawWholePage } from '../engine/page-thumbnail';
import { drawBackgroundPattern, drawStroke, fitToPage } from '../engine/stroke-renderer';
import { mimeForExtension } from '../storage/image-files';
import { NotebookPage, PageImage, PageText } from '../types';
import { tapeStrokes } from '../tape/page-tapes';
import { boxLayout } from '../text/layout-cache';
import { canvasMeasure, defaultFontStack, drawTextBox } from '../text/text-render';
import { pageDimensions } from '../utils/geometry';
import type { ExportTarget } from './export-target';
import { packLossless, PdfDocument, PdfImage, PdfPage, splitRgba } from './pdf-writer';
import { t } from '../i18n';
import { pdfSourceFor } from '../pdf/pdf-source';
import { mergeWithOriginals, unreadablePdfs } from './pdf-merge';

export type ExportFormat = 'pdf' | 'png';

export interface ExportOptions {
	format: ExportFormat;
	pages: NotebookPage[];
	/** Whether the pages are the complete notebook (decides the file name). */
	wholeNotebook: boolean;
	/** Include lines, grid or template; images used as paper are always included. */
	withPattern: boolean;
	/** Keep the places under study tape covered; without it the tape and what is written on it are left out. */
	withTapes: boolean;
	onProgress?: (done: number, total: number) => void;
}

/** PNG resolution in pixels per page unit (2 = 192 dpi). */
const PNG_SCALE = 2;
/** Resolution of PDF pages exported as pictures (encrypted originals): about 200 dpi. */
const PDF_PICTURE_SCALE = 2;
/** Text boxes in a PDF are pictures at this many pixels per page unit (about 288 dpi). */
const PDF_TEXT_SCALE = 3;
/** Largest text-box picture: longest side and pixel count (a crafted box must not abort the export). */
export const MAX_TEXT_RASTER_SIDE = 16384;
export const MAX_TEXT_RASTER_PIXELS = 64e6;

/**
 * Pixels per page unit for a box picture: PDF_TEXT_SCALE, lowered for a box
 * that would exceed the limits; null for a box without a usable size.
 */
export function textRasterScale(width: number, height: number, scale = PDF_TEXT_SCALE): number | null {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
	const s = Math.min(
		scale,
		MAX_TEXT_RASTER_SIDE / width,
		MAX_TEXT_RASTER_SIDE / height,
		Math.sqrt(MAX_TEXT_RASTER_PIXELS / (width * height)),
	);
	return s > 0 ? s : null;
}

/** Longest image side in a PDF: enough for print without huge files. */
const MAX_EXPORT_SIDE = 2400;

/** File or folder name of an export, without extension. */
export function exportName(notebook: TFile, options: ExportOptions): string {
	return options.wholeNotebook ? notebook.basename : `${notebook.basename} - ${pageLabel(options.pages)}`;
}

/** Renders the pages and hands each finished file to `target`. */
export async function exportPages(app: App, notebook: TFile, options: ExportOptions, target: ExportTarget): Promise<void> {
	const images = new ExportImages(app);
	try {
		if (options.format === 'pdf') {
			const usesPdf = options.pages.some((p) => p.background === 'pdf' && p.pdf);
			const source = pdfSourceFor(app);
			const read = (path: string) => source.bytes(path);
			// Encrypted originals cannot be copied: those pages get the PDF page as a picture
			const pictures = usesPdf ? await unreadablePdfs(options.pages, read) : new Set<string>();
			let data = await buildPdf(app, notebook.basename, images, options, pictures);
			// PDF pages: the original page goes under the annotations
			if (usesPdf) data = await mergeWithOriginals(data, options.pages, read, true);
			await target.write(`${exportName(notebook, options)}.pdf`, toArrayBuffer(data));
			return;
		}
		let done = 0;
		for (const page of options.pages) {
			const data = await renderPng(app, page, images, options);
			await target.write(`${notebook.basename} - ${pageLabel([page])}.png`, data);
			options.onProgress?.(++done, options.pages.length);
			await nextTask();
		}
	} finally {
		images.dispose();
	}
}

async function buildPdf(
	app: App,
	title: string,
	images: ExportImages,
	options: ExportOptions,
	pdfPictures: Set<string>,
): Promise<Uint8Array> {
	const pdf = new PdfDocument(title);
	let done = 0;
	for (const page of options.pages) {
		const dims = pageDimensions(page);
		const out = pdf.addPage(dims.width, dims.height);
		if (page.background === 'pdf' && page.pdf && pdfPictures.has(page.pdf.path)) {
			const canvas = await pdfSourceFor(app).render(page.pdf, PDF_PICTURE_SCALE, { cache: false });
			try {
				out.drawImage(await encodeImage(canvas, canvas.width), 0, 0, dims.width, dims.height);
			} finally {
				canvas.width = 0;
				canvas.height = 0;
			}
		}
		if (page.background === 'image' && page.backgroundImage) {
			const image = await images.forPdf(page.backgroundImage, dims.width);
			if (image) {
				const r = fitToPage(image.width, image.height, dims.width, dims.height);
				out.drawImage(image, r.x, r.y, r.width, r.height);
			}
		}
		const placed: { image: PdfImage; at: PageImage }[] = [];
		for (const at of page.images) {
			const image = await images.forPdf(at, at.width);
			if (image) placed.push({ image, at });
		}
		drawPdfPage(out, page, placed, options.withPattern, await rasteriseTexts(page.texts ?? []), options.withTapes);
		options.onProgress?.(++done, options.pages.length);
		await nextTask();
	}
	return pdf.build();
}

export interface PdfTextBox {
	image: PdfImage;
	at: PageText;
	/** Unrotated place of the picture on the page. */
	box: { x: number; y: number; width: number; height: number };
}

/**
 * Same layer order as on screen: paper, images behind, text behind,
 * highlighter, ink, images in front, text in front, study tape (if wanted).
 */
export function drawPdfPage(
	out: PdfPage,
	page: NotebookPage,
	images: { image: PdfImage; at: PageImage }[],
	withPattern: boolean,
	texts: PdfTextBox[] = [],
	withTapes = false,
): void {
	const { width, height } = out;
	if (withPattern) drawBackgroundPattern(out, page.background, width, height, { minX: 0, minY: 0, maxX: width, maxY: height });
	const behind = images.filter(({ at }) => at.layer !== 'front');
	const front = images.filter(({ at }) => at.layer === 'front');
	const drawTexts = (front: boolean) => {
		for (const { image, at, box } of texts) {
			if ((at.layer === 'front') === front) out.drawImage(image, box.x, box.y, box.width, box.height, at.rotation ?? 0);
		}
	};
	for (const { image, at } of behind) out.drawImage(image, at.x, at.y, at.width, at.height, at.rotation ?? 0);
	drawTexts(false);
	for (const highlighter of [true, false]) {
		for (const stroke of page.strokes) {
			if ((stroke.style.tool === 'highlighter') === highlighter) drawStroke(out, stroke, false, false);
		}
	}
	for (const { image, at } of front) out.drawImage(image, at.x, at.y, at.width, at.height, at.rotation ?? 0);
	drawTexts(true);
	if (!withTapes) return;
	for (const tape of page.tapes ?? []) {
		for (const stroke of tapeStrokes(tape)) drawStroke(out, stroke, false, false);
	}
}

/**
 * Each box as a lossless picture at PDF_TEXT_SCALE, unrotated (the PDF turns
 * it). The pixels are compressed box by box and the raw ones let go at once:
 * a long notebook must not hold them all until the file is written.
 */
async function rasteriseTexts(texts: PageText[]): Promise<PdfTextBox[]> {
	if (texts.length === 0) return [];
	const canvas = createEl('canvas');
	const result: PdfTextBox[] = [];
	try {
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error(t('crop_no_context'));
		const measure = canvasMeasure(ctx);
		const stack = defaultFontStack();
		for (const at of texts) {
			// One broken box (damaged data) is left out; the export goes on
			try {
				const layout = boxLayout(at, measure, stack);
				const scale = textRasterScale(layout.width, layout.height);
				if (scale === null) continue;
				const width = (canvas.width = Math.max(1, Math.ceil(layout.width * scale)));
				const height = (canvas.height = Math.max(1, Math.ceil(layout.height * scale)));
				ctx.setTransform(scale, 0, 0, scale, 0, 0);
				drawTextBox(ctx, { ...at, x: 0, y: 0, rotation: 0 }, layout);
				const { rgb, alpha } = splitRgba(ctx.getImageData(0, 0, width, height).data, width, height);
				// The canvas pixels are not needed any more while the box is compressed
				canvas.width = 0;
				canvas.height = 0;
				result.push({
					image: await packLossless(width, height, rgb, alpha),
					at,
					box: { x: at.x, y: at.y, width: width / scale, height: height / scale },
				});
			} catch (err) {
				console.error('BetterNoteBooks: a text box could not be exported', err);
			}
		}
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
	return result;
}

async function renderPng(
	app: App,
	page: NotebookPage,
	images: ExportImages,
	{ withPattern, withTapes }: Pick<ExportOptions, 'withPattern' | 'withTapes'>,
): Promise<ArrayBuffer> {
	const dims = pageDimensions(page);
	const elements = new Map<string, HTMLImageElement>();
	for (const img of [...page.images, ...(page.backgroundImage ? [page.backgroundImage] : [])]) {
		const el = await images.element(img);
		if (el) elements.set(img.id, el);
	}
	const canvas = createEl('canvas');
	canvas.width = Math.round(dims.width * PNG_SCALE);
	canvas.height = Math.round(dims.height * PNG_SCALE);
	try {
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error(t('crop_no_context'));
		const keep = withPattern || page.background === 'image' || page.background === 'pdf';
		const shown: NotebookPage = keep ? page : { ...page, background: 'blank' };
		const pdf = page.background === 'pdf' && page.pdf ? await pdfSourceFor(app).render(page.pdf, PNG_SCALE, { cache: false }) : null;
		drawWholePage(ctx, shown, PNG_SCALE, (img) => elements.get(img.id) ?? null, false, pdf, undefined, withTapes);
		return await (await canvasBlob(canvas, 'image/png')).arrayBuffer();
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

/** Loads images once per export, at full resolution where the vault has the file. */
class ExportImages {
	private elements = new Map<string, Promise<HTMLImageElement | null>>();
	private encoded = new Map<string, Promise<PdfImage | null>>();
	private urls: string[] = [];

	constructor(private readonly app: App) {}

	element(img: PageImage): Promise<HTMLImageElement | null> {
		const key = img.vaultPath ?? img.src;
		let el = this.elements.get(key);
		if (!el) {
			el = this.load(img);
			this.elements.set(key, el);
		}
		return el;
	}

	forPdf(img: PageImage, shownWidth: number): Promise<PdfImage | null> {
		const isSvg = /\.svg$/i.test(img.vaultPath ?? '') || img.src.startsWith('data:image/svg');
		// A vector picture is drawn for the size it is shown at, so each size is its own picture
		const width = Math.min(shownWidth * 3, MAX_EXPORT_SIDE);
		const key = (img.vaultPath ?? img.src) + (isSvg ? `@${width}` : '');
		let image = this.encoded.get(key);
		if (!image) {
			image = this.element(img).then((el) => (el ? encodeImage(el, isSvg ? width : el.naturalWidth) : null));
			this.encoded.set(key, image);
		}
		return image;
	}

	dispose(): void {
		for (const url of this.urls) URL.revokeObjectURL(url);
	}

	private async load(img: PageImage): Promise<HTMLImageElement | null> {
		const file = img.vaultPath ? this.app.vault.getAbstractFileByPath(img.vaultPath) : null;
		if (file instanceof TFile) {
			try {
				const data = await this.app.vault.readBinary(file);
				const url = URL.createObjectURL(new Blob([data], { type: mimeForExtension(file.extension) }));
				this.urls.push(url);
				const el = await loadElement(url);
				if (el) return el;
			} catch (err) {
				// E.g. not downloaded yet: use the copy in memory
				console.error('BetterNoteBooks: could not read image file', file.path, err);
			}
		}
		return img.src ? loadElement(img.src) : null;
	}
}

function loadElement(src: string): Promise<HTMLImageElement | null> {
	return new Promise((resolve) => {
		const el = new Image();
		el.onload = () => resolve(el.naturalWidth > 0 ? el : null);
		el.onerror = () => resolve(null);
		el.src = src;
	});
}

async function encodeImage(el: HTMLImageElement | HTMLCanvasElement, targetWidth: number): Promise<PdfImage> {
	const naturalWidth = el instanceof HTMLImageElement ? el.naturalWidth : el.width;
	const naturalHeight = el instanceof HTMLImageElement ? el.naturalHeight : el.height;
	const ratio = Math.min(targetWidth / naturalWidth, MAX_EXPORT_SIDE / Math.max(naturalWidth, naturalHeight));
	const canvas = createEl('canvas');
	const width = (canvas.width = Math.max(1, Math.round(naturalWidth * ratio)));
	const height = (canvas.height = Math.max(1, Math.round(naturalHeight * ratio)));
	try {
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) throw new Error(t('crop_no_context'));
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(el, 0, 0, width, height);

		// JPEG has no transparency: store it separately as a mask
		const pixels = ctx.getImageData(0, 0, width, height);
		const alpha = new Uint8Array(width * height);
		let transparent = false;
		for (let i = 0; i < alpha.length; i++) {
			const a = pixels.data[i * 4 + 3]!;
			alpha[i] = a;
			if (a < 255) transparent = true;
			pixels.data[i * 4 + 3] = 255;
		}
		if (transparent) ctx.putImageData(pixels, 0, 0);

		const blob = await canvasBlob(canvas, 'image/jpeg', 0.92);
		const jpeg = new Uint8Array(await blob.arrayBuffer());
		return { width, height, jpeg, alpha: transparent ? alpha : undefined };
	} finally {
		canvas.width = 0;
		canvas.height = 0;
	}
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(`${type}: no data`))), type, quality);
	});
}

function pageLabel(pages: NotebookPage[]): string {
	const numbers = pages.map((p) => p.pageNumber);
	const first = numbers[0] ?? 1;
	const last = numbers[numbers.length - 1] ?? first;
	const consecutive = last - first === numbers.length - 1;
	const label = first === last ? `${first}` : consecutive ? `${first}-${last}` : numbers.slice(0, 8).join(', ');
	return `${t('sidebar_page')} ${label}`;
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
	return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

/** Lets the interface update between pages. */
function nextTask(): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, 0));
}
