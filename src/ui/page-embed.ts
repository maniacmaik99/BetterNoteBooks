import { App, Component, Keymap, TFile, debounce } from 'obsidian';
import { NotebookEngine } from '../engine/notebook-engine';
import { drawWholePage } from '../engine/page-thumbnail';
import { ImageFiles } from '../storage/image-files';
import { NotebookDocument, NotebookPage, PageClip, PageDimensions, PageImage, PdfPageRef } from '../types';
import { pageDimensions } from '../utils/geometry';
import { cutClip, findClip, isClipRef } from '../clips/page-clips';
import { t } from '../i18n';
import { pdfSourceFor } from '../pdf/pdf-source';

/** Never render an embed wider than this (device px): plenty for reading, cheap on CPU. */
const MAX_RENDER_WIDTH = 1600;
/** Longest side of an embed canvas: browsers show nothing beyond it. */
const MAX_CANVAS_SIDE = 16_384;
/** Device px per page px on paper. */
const PRINT_SCALE = 2;

/** An enlarged excerpt would need the whole PDF page at a huge size: iPads stop at about 16 megapixels. */
const MAX_PDF_PIXELS = 12_000_000;

/** Scale (in steps of 1/8) at which the PDF page under an embed is rendered. */
export function pdfRenderScale(scale: number, dims: PageDimensions): number {
	const max = Math.floor(Math.sqrt(MAX_PDF_PIXELS / (dims.width * dims.height)) * 8) / 8;
	return Math.max(0.125, Math.min(Math.ceil(scale * 8) / 8, max));
}

/** What Obsidian hands to an embed creator. */
export interface EmbedContext {
	app: App;
	containerEl: HTMLElement;
	sourcePath?: string;
	linktext?: string;
}

/** Decodes %-codes in a link; a plain percent sign ("50% off") stays as it is. */
function decodeLink(text: string): string {
	return text.replace(/(?:%[0-9a-f]{2})+/gi, (codes) => {
		try {
			return decodeURIComponent(codes);
		} catch {
			return codes;
		}
	});
}

/**
 * Finds the page a link points to: `#3` (page number), `#Seite 3`/`#page 3`,
 * or a page title. No subpath = first page.
 */
export function findEmbeddedPage(doc: NotebookDocument, subpath: string): NotebookPage | null {
	const ref = decodeLink(subpath.replace(/^#/, '')).trim();
	if (!ref) return doc.pages[0] ?? null;
	// Before page numbers: `clip-12` is not page 12
	const clip = findClip(doc, ref);
	if (clip) return clip.page;
	const byTitle = doc.pages.find((p) => (p.title ?? '').trim().toLowerCase() === ref.toLowerCase());
	if (byTitle) return byTitle;
	if (isClipRef(ref)) return null;
	const num = /^(?:\D*?)(\d+)$/.exec(ref);
	if (num) {
		const n = Number(num[1]);
		return doc.pages.find((p) => p.pageNumber === n) ?? doc.pages[n - 1] ?? null;
	}
	return null;
}

/**
 * Shows one notebook page (`![[Notebook.bnp#2]]`) or an excerpt of it
 * (`![[Notebook.bnp#clip-<id>]]`) inside a Markdown note.
 * Renders only while visible, follows edits to the notebook and opens the
 * notebook at that page on click.
 */
export class NotebookPageEmbed extends Component {
	private readonly app: App;
	private readonly containerEl: HTMLElement;
	private canvas: HTMLCanvasElement | null = null;
	private captionEl: HTMLElement | null = null;
	private page: NotebookPage | null = null;
	/** Set when the link shows an excerpt instead of the whole page. */
	private clip: PageClip | null = null;
	private imageFiles: ImageFiles;
	private imageEls = new Map<string, HTMLImageElement>();
	private visible = false;
	private unloaded = false;
	private renderedWidth = 0;
	/** Rendered PDF page for a 'pdf' background, keyed by what it shows. */
	private pdfRender: { key: string; canvas: HTMLCanvasElement | null } | null = null;
	private observers: { disconnect(): void }[] = [];

	constructor(
		ctx: EmbedContext,
		private readonly file: TFile,
		private readonly subpath: string,
		private readonly openAt: (file: TFile, subpath: string, newLeaf: boolean) => void,
	) {
		super();
		this.app = ctx.app;
		this.containerEl = ctx.containerEl;
		this.imageFiles = new ImageFiles(this.app);
	}

	public override onload(): void {
		this.unloaded = false;
		this.containerEl.addClass('betternotebook-embed');
		const frame = this.containerEl.createDiv({ cls: 'betternotebook-embed-frame' });
		this.canvas = frame.createEl('canvas', { cls: 'betternotebook-embed-canvas' });
		this.captionEl = this.containerEl.createDiv({ cls: 'betternotebook-embed-caption' });

		this.registerDomEvent(this.containerEl, 'click', (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			this.openAt(this.file, this.subpath, Keymap.isModEvent(e) !== false);
		});

		// Follow edits made in the notebook
		const reload = debounce(() => void this.loadFile(), 400, true);
		this.registerEvent(
			this.app.vault.on('modify', (f) => {
				if (f.path === this.file.path) reload();
			}),
		);

		if (typeof IntersectionObserver !== 'undefined') {
			const io = new IntersectionObserver(
				(entries) => {
					this.visible = entries.some((e) => e.isIntersecting);
					if (this.visible) this.render();
				},
				{ rootMargin: '300px 0px' },
			);
			io.observe(this.containerEl);
			this.observers.push(io);
		} else {
			this.visible = true;
		}
		if (typeof ResizeObserver !== 'undefined') {
			const ro = new ResizeObserver(() => this.render());
			ro.observe(this.containerEl);
			this.observers.push(ro);
		}
	}

	public override onunload(): void {
		for (const o of this.observers) o.disconnect();
		this.observers = [];
		this.unloaded = true;
		// A PDF page still being rendered must not bring the canvas back
		this.page = null;
		this.pdfRender = null;
		this.releaseImages();
		if (this.canvas) {
			this.canvas.width = 0;
			this.canvas.height = 0;
		}
	}

	private releaseImages(): void {
		this.imageFiles.dispose();
		this.imageEls.clear();
	}

	/** Called by Obsidian when the embed is shown. */
	public async loadFile(): Promise<void> {
		let doc: NotebookDocument;
		try {
			doc = NotebookEngine.deserialize(await this.app.vault.cachedRead(this.file));
		} catch {
			this.showError(t('embed_unreadable'));
			return;
		}
		const page = findEmbeddedPage(doc, this.subpath);
		const found = findClip(doc, this.subpath)?.clip;
		const clip = page && found ? cutClip(found, pageDimensions(page)) : null;
		if (!page || (found && !clip)) {
			this.showError(t(isClipRef(this.subpath) ? 'clip_not_found' : 'embed_page_not_found'));
			return;
		}
		await this.imageFiles.loadDocument(doc, this.file.path);
		if (!this.unloaded) await this.loadImages(page);
		// The note was closed meanwhile
		if (this.unloaded) return this.releaseImages();
		this.page = page;
		this.clip = clip;
		this.containerEl.removeClass('is-error');
		this.containerEl.toggleClass('is-clip', this.clip !== null);
		if (this.clip) {
			// In a handout only the handwriting should show: the names go into the tooltip
			this.captionEl?.setText('');
			this.containerEl.setAttribute('title', `${this.file.basename} · ${this.clip.name}`);
		} else {
			this.captionEl?.setText(`${this.file.basename} · ${t('sidebar_page')} ${page.pageNumber}`);
		}
		await this.prepareForPrint(page);
		if (this.unloaded) return;
		this.renderedWidth = 0; // content changed: force a redraw
		this.render();
	}

	private isPrinting(): boolean {
		return this.containerEl.closest('.print') !== null;
	}

	/**
	 * Obsidian exports a note to PDF from a hidden copy (`.print`) that nobody
	 * scrolls: draw without waiting to become visible, PDF pages included.
	 */
	private async prepareForPrint(page: NotebookPage): Promise<void> {
		if (!this.isPrinting()) return;
		this.visible = true;
		if (page.background !== 'pdf' || !page.pdf) return;
		const scale = pdfRenderScale(PRINT_SCALE, pageDimensions(page));
		const canvas = await pdfSourceFor(this.app)
			.render(page.pdf, scale, { cache: false })
			.catch(() => null);
		this.pdfRender = { key: this.pdfKey(page.pdf, scale), canvas };
	}

	private pdfKey(ref: PdfPageRef, scale: number): string {
		return `${ref.path}#${ref.page}@${scale}`;
	}

	private showError(message: string): void {
		this.page = null;
		this.clip = null;
		this.containerEl.removeClass('is-clip');
		this.containerEl.addClass('is-error');
		this.captionEl?.setText(`${this.file.basename}${this.subpath}: ${message}`);
	}

	private async loadImages(page: NotebookPage): Promise<void> {
		const next = new Map<string, HTMLImageElement>();
		await Promise.all(
			[...page.images, ...(page.backgroundImage ? [page.backgroundImage] : [])].map(
				(img) =>
					new Promise<void>((resolve) => {
						if (!img.src) return resolve();
						const el = new Image();
						el.onload = () => resolve();
						el.onerror = () => resolve();
						el.src = img.src;
						next.set(img.id, el);
					}),
			),
		);
		this.imageEls = next;
	}

	private render(): void {
		const page = this.page;
		const canvas = this.canvas;
		if (!page || !canvas || !this.visible) return;
		const clip = this.clip;
		const dims = clip ?? pageDimensions(page);
		const printing = this.isPrinting();

		const requested = Number(this.containerEl.getAttribute('width')) || 0;
		const available = this.containerEl.clientWidth || dims.width;
		const cssW = Math.max(1, Math.min(requested || dims.width, available, clip && requested ? requested : dims.width));
		if (Math.abs(cssW - this.renderedWidth) < 1) return;
		this.renderedWidth = cssW;

		const cssH = (cssW * dims.height) / dims.width;
		const dpr = printing ? PRINT_SCALE : Math.min(2, canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1);
		const ratio = dims.height / dims.width;
		const limit = Math.min(MAX_RENDER_WIDTH, Math.sqrt(MAX_PDF_PIXELS / ratio), MAX_CANVAS_SIDE / ratio);
		const w = Math.max(1, Math.floor(Math.min(limit, Math.round(cssW * dpr))));
		const h = Math.max(1, Math.round(w * ratio));
		canvas.width = w;
		canvas.height = h;
		if (printing) {
			// Paper: the style sheet also limits the height, so both sides stay free
			canvas.style.maxWidth = `min(100%, ${cssW}px)`;
		} else {
			canvas.style.width = `${cssW}px`;
			canvas.style.height = `${cssH}px`;
		}
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		drawWholePage(
			ctx,
			page,
			w / dims.width,
			(img: PageImage) => this.imageEls.get(img.id) ?? null,
			false,
			this.pdfFor(page, w / dims.width),
			clip ? { x: clip.x, y: clip.y, hidePattern: true } : undefined,
		);
	}

	/** The PDF page under an embedded page; renders it once and redraws when ready. */
	private pdfFor(page: NotebookPage, scale: number): HTMLCanvasElement | null {
		const ref = page.background === 'pdf' ? page.pdf : undefined;
		if (!ref) return null;
		const rounded = pdfRenderScale(this.isPrinting() ? PRINT_SCALE : scale, pageDimensions(page));
		const key = this.pdfKey(ref, rounded);
		if (this.pdfRender?.key === key) return this.pdfRender.canvas;
		this.pdfRender = { key, canvas: null };
		pdfSourceFor(this.app)
			.render(ref, rounded, { cache: false })
			.then((canvas) => {
				if (this.pdfRender?.key !== key) return;
				this.pdfRender = { key, canvas };
				this.renderedWidth = 0;
				this.render();
			})
			.catch(() => undefined);
		return null;
	}
}
