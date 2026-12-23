import { App, Component, Keymap, TFile, debounce } from 'obsidian';
import { NotebookEngine } from '../engine/notebook-engine';
import { drawWholePage } from '../engine/page-thumbnail';
import { ImageFiles } from '../storage/image-files';
import { NotebookDocument, NotebookPage, PageImage } from '../types';
import { pageDimensions } from '../utils/geometry';
import { findClip, isClipRef } from '../clips/page-clips';
import { t } from '../i18n';
import { pdfSourceFor } from '../pdf/pdf-source';

/** Never render an embed wider than this (device px): plenty for reading, cheap on CPU. */
const MAX_RENDER_WIDTH = 1600;

/** What Obsidian hands to an embed creator. */
export interface EmbedContext {
	app: App;
	containerEl: HTMLElement;
	sourcePath?: string;
	linktext?: string;
}

/**
 * Finds the page a link points to: `#3` (page number), `#Seite 3`/`#page 3`,
 * or a page title. No subpath = first page.
 */
export function findEmbeddedPage(doc: NotebookDocument, subpath: string): NotebookPage | null {
	const ref = decodeURIComponent(subpath.replace(/^#/, '')).trim();
	if (!ref) return doc.pages[0] ?? null;
	// Before page numbers: `clip-12` is not page 12
	if (isClipRef(ref)) return findClip(doc, ref)?.page ?? null;
	const byTitle = doc.pages.find((p) => (p.title ?? '').trim().toLowerCase() === ref.toLowerCase());
	if (byTitle) return byTitle;
	const num = /^(?:\D*?)(\d+)$/.exec(ref);
	if (num) {
		const n = Number(num[1]);
		return doc.pages.find((p) => p.pageNumber === n) ?? doc.pages[n - 1] ?? null;
	}
	return null;
}

/**
 * Shows one notebook page inside a Markdown note (`![[Notebook.bnp#2]]`).
 * Renders only while visible, follows edits to the notebook and opens the
 * notebook at that page on click.
 */
export class NotebookPageEmbed extends Component {
	private readonly app: App;
	private readonly containerEl: HTMLElement;
	private canvas: HTMLCanvasElement | null = null;
	private captionEl: HTMLElement | null = null;
	private page: NotebookPage | null = null;
	private imageFiles: ImageFiles;
	private imageEls = new Map<string, HTMLImageElement>();
	private visible = false;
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
		this.imageFiles.dispose();
		this.imageEls.clear();
		if (this.canvas) {
			this.canvas.width = 0;
			this.canvas.height = 0;
		}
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
		if (!page) {
			this.showError(t('embed_page_not_found'));
			return;
		}
		await this.imageFiles.loadDocument(doc, this.file.path);
		await this.loadImages(page);
		this.page = page;
		this.containerEl.removeClass('is-error');
		this.captionEl?.setText(`${this.file.basename} · ${t('sidebar_page')} ${page.pageNumber}`);
		this.renderedWidth = 0; // content changed: force a redraw
		this.render();
	}

	private showError(message: string): void {
		this.page = null;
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
		const dims = pageDimensions(page);

		const requested = Number(this.containerEl.getAttribute('width')) || 0;
		const available = this.containerEl.clientWidth || dims.width;
		const cssW = Math.max(1, Math.min(requested || available, available, dims.width));
		if (Math.abs(cssW - this.renderedWidth) < 1) return;
		this.renderedWidth = cssW;

		const cssH = (cssW * dims.height) / dims.width;
		const dpr = Math.min(2, canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1);
		const w = Math.min(MAX_RENDER_WIDTH, Math.round(cssW * dpr));
		const h = Math.round((w * dims.height) / dims.width);
		canvas.width = w;
		canvas.height = h;
		canvas.style.width = `${cssW}px`;
		canvas.style.height = `${cssH}px`;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		drawWholePage(
			ctx,
			page,
			w / dims.width,
			(img: PageImage) => this.imageEls.get(img.id) ?? null,
			false,
			this.pdfFor(page, w / dims.width),
		);
	}

	/** The PDF page under an embedded page; renders it once and redraws when ready. */
	private pdfFor(page: NotebookPage, scale: number): HTMLCanvasElement | null {
		const ref = page.background === 'pdf' ? page.pdf : undefined;
		if (!ref) return null;
		const rounded = Math.ceil(scale * 8) / 8;
		const key = `${ref.path}#${ref.page}@${rounded}`;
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
