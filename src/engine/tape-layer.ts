import { setIcon } from 'obsidian';
import type { BoundingBox, NotebookPage, PageDimensions, PageTape } from '../types';
import { t } from '../i18n';
import { recolorTape, tapeBody, tapeBox, tapeInkBox, tapeStrokes } from '../tape/page-tapes';
import { placeBarElement } from '../utils/floating-bar';
import { drawStroke } from './stroke-renderer';

export interface TapeLayerHost {
	dims(): PageDimensions;
	/** Canvas pixels per page px; 0 while the page is off screen. */
	scale(): number;
	/** Ids of the uncovered strips. */
	open: Set<string>;
	colors(): string[];
	/** The part of the page that is on screen, page px. */
	visibleArea(): BoundingBox;
	/** Changes the strips as one undo step and renders them again. */
	edit(change: (tapes: PageTape[]) => PageTape[]): void;
	/** Something was covered: what is selected under it must be let go. */
	onCovered(): void;
}

type Draw = (canvas: HTMLCanvasElement, tape: PageTape, box: BoundingBox, scale: number, open: boolean) => void;

const drawStrip: Draw = (canvas, tape, box, scale, open) => {
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	ctx.setTransform(scale, 0, 0, scale, -box.minX * scale, -box.minY * scale);
	// An open strip only tints the page: what is written on it goes with it
	for (const stroke of open ? [tapeBody(tape)] : tapeStrokes(tape)) drawStroke(ctx, stroke);
};

interface Shown {
	el: HTMLCanvasElement;
	tape: PageTape;
	open: boolean;
	scale: number;
}

/**
 * The study tape of a page, above everything drawn on it. Each strip has a
 * small canvas of its own, so uncovering never redraws the page. The layer
 * takes no input: the page decides what a press on a strip means.
 */
export class TapeLayer {
	private rootEl: HTMLElement;
	/** Uncovered strips: a tint under the writing (multiplied with the page), below the covered ones. */
	private openEl: HTMLElement;
	/** Bar and colour choice: not cut off at the edge of the page. */
	private chromeEl: HTMLElement;
	private allBtn: HTMLElement | null = null;
	private shown = new Map<string, Shown>();
	private barEl: HTMLElement | null = null;
	private barId: string | null = null;
	private popupEl: HTMLElement | null = null;
	private zoom = 1;

	constructor(
		private readonly parent: HTMLElement,
		private readonly page: NotebookPage,
		private readonly host: TapeLayerHost,
		private readonly draw: Draw = drawStrip,
	) {
		this.openEl = parent.createDiv({ cls: 'betternotebook-tape-overlay is-open' });
		this.rootEl = parent.createDiv({ cls: 'betternotebook-tape-overlay' });
		this.chromeEl = parent.createDiv({ cls: 'betternotebook-tape-chrome' });
	}

	private tapes(): PageTape[] {
		return this.page.tapes ?? [];
	}

	private current(id: string | null): PageTape | undefined {
		return this.tapes().find((x) => x.id === id);
	}

	/** Brings the strips, the button and the bar up to date; only what changed is drawn. */
	public render(): void {
		const scale = this.host.scale();
		const dims = this.host.dims();
		const seen = new Set<string>();
		this.tapes().forEach((tape, i) => {
			const full = tapeInkBox(tape);
			const box = {
				minX: Math.max(0, Math.floor(full.minX)),
				minY: Math.max(0, Math.floor(full.minY)),
				maxX: Math.min(dims.width, Math.ceil(full.maxX)),
				maxY: Math.min(dims.height, Math.ceil(full.maxY)),
			};
			if (scale <= 0 || box.maxX <= box.minX || box.maxY <= box.minY) return;
			seen.add(tape.id);
			const open = this.host.open.has(tape.id);
			let entry = this.shown.get(tape.id);
			if (entry && entry.open !== open) {
				this.drop(tape.id, entry.el);
				entry = undefined;
			}
			if (!entry) {
				const el = (open ? this.openEl : this.rootEl).createEl('canvas', { cls: 'betternotebook-tape-strip', attr: { 'data-tape-id': tape.id } });
				entry = { el, tape, open, scale: 0 };
				this.shown.set(tape.id, entry);
			}
			const { el } = entry;
			el.style.zIndex = String(i);
			if (entry.tape === tape && entry.open === open && entry.scale === scale) return;
			Object.assign(entry, { tape, open, scale });
			const width = box.maxX - box.minX;
			const height = box.maxY - box.minY;
			el.style.left = `${box.minX}px`;
			el.style.top = `${box.minY}px`;
			el.style.width = `${width}px`;
			el.style.height = `${height}px`;
			// Setting the size also clears the canvas
			el.width = Math.max(1, Math.round(width * scale));
			el.height = Math.max(1, Math.round(height * scale));
			el.toggleClass('is-open', open);
			this.draw(el, tape, box, scale, open);
		});
		for (const [id, { el }] of this.shown) {
			if (!seen.has(id)) this.drop(id, el);
		}
		this.renderAllButton();
		if (this.barId !== null) this.openBar(this.barId);
	}

	private drop(id: string, el: HTMLCanvasElement): void {
		// Frees the pixels at once, not when the browser gets to it
		el.width = 0;
		el.height = 0;
		el.remove();
		this.shown.delete(id);
	}

	public setZoom(zoom: number): void {
		this.zoom = zoom;
		this.refreshBar();
	}

	public destroy(): void {
		this.hideBar();
		this.openEl.remove();
		this.rootEl.remove();
		this.chromeEl.remove();
		this.allBtn?.remove();
		this.shown.clear();
	}

	// ----------------------------------------------------
	// Uncovering and covering
	// ----------------------------------------------------

	public toggle(id: string): void {
		this.setOpen([id], !this.host.open.has(id));
	}

	private setOpen(ids: string[], open: boolean): void {
		for (const id of ids) {
			if (open) this.host.open.add(id);
			else this.host.open.delete(id);
		}
		this.render();
		if (!open) this.host.onCovered();
	}

	/** Above the page beside its name, where no other button has to move for it. */
	private renderAllButton(): void {
		const tapes = this.tapes();
		if (tapes.length === 0) {
			this.allBtn?.remove();
			this.allBtn = null;
			return;
		}
		if (!this.allBtn) {
			const btn = this.parent.createEl('button', { cls: 'betternotebook-tape-all' });
			btn.addEventListener('pointerdown', (e) => e.stopPropagation());
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				const now = this.tapes();
				this.hideBar();
				this.setOpen(now.map((x) => x.id), now.some((x) => !this.host.open.has(x.id)));
			});
			this.allBtn = btn;
		}
		const covered = tapes.some((x) => !this.host.open.has(x.id));
		this.allBtn.dataset.action = covered ? 'uncover-all' : 'cover-all';
		this.allBtn.setText(covered ? t('tape_uncover_all') : t('tape_cover_all'));
	}

	// ----------------------------------------------------
	// Bar of one strip
	// ----------------------------------------------------

	public hasBar(): boolean {
		return this.barId !== null;
	}

	public hideBar(): void {
		this.closeColors();
		this.barEl?.remove();
		this.barEl = null;
		this.barId = null;
	}

	/** Keeps the bar in view, e.g. after the notebook scrolled. */
	public refreshBar(): void {
		const tape = this.current(this.barId);
		if (!this.barEl || !tape) return;
		const p = placeBarElement(this.barEl, { box: tapeBox(tape), visible: this.host.visibleArea(), zoom: this.zoom, gap: 10 });
		this.barEl.toggleClass('is-above', !p.below);
	}

	public openBar(id: string): void {
		this.hideBar();
		const tape = this.current(id);
		if (!tape) return;
		this.barId = id;
		const bar = this.chromeEl.createDiv({ cls: 'betternotebook-lasso-floating-bar betternotebook-tape-bar' });
		this.barEl = bar;
		bar.addEventListener('pointerdown', (e) => e.stopPropagation());
		const cls = 'betternotebook-lasso-action-btn';
		const button = (action: string, icon: string, el: HTMLElement, run: () => void) => {
			el.dataset.action = action;
			setIcon(el.createSpan({ cls: 'betternotebook-clip-bar-icon' }), icon);
			el.createSpan({ text: el.getAttribute('title') ?? '' });
			el.addEventListener('click', (e) => {
				e.stopPropagation();
				run();
			});
		};
		const change = (next: (x: PageTape) => PageTape) =>
			this.host.edit((tapes) => tapes.map((x) => (x.id === id ? next(x) : x)));

		const color = bar.createEl('button', { cls, attr: { title: t('tape_color') } });
		button('color', 'palette', color, () => {
			if (this.popupEl) this.closeColors();
			else this.openColors(color, (hex) => change((x) => recolorTape(x, hex)));
		});
		const empty = tape.strokes.length === 0;
		const clear = bar.createEl('button', { cls: `${cls}${empty ? ' is-disabled' : ''}`, attr: { title: t('tape_clear_ink'), 'aria-disabled': String(empty) } });
		button('clear', 'eraser', clear, () => {
			if (!empty) change((x) => ({ ...x, strokes: [] }));
		});
		button('delete', 'trash-2', bar.createEl('button', { cls: `${cls} is-danger`, attr: { title: t('tape_delete') } }), () => {
			this.hideBar();
			this.host.edit((tapes) => tapes.filter((x) => x.id !== id));
		});
		this.refreshBar();
	}

	private closeColors(): void {
		this.popupEl?.remove();
		this.popupEl = null;
	}

	private openColors(anchor: HTMLElement, pick: (hex: string) => void): void {
		const popup = this.chromeEl.createDiv({ cls: 'betternotebook-lasso-color-popup' });
		this.popupEl = popup;
		// The page is scaled with the zoom: screen px to page px
		const at = anchor.getBoundingClientRect();
		const origin = this.chromeEl.getBoundingClientRect();
		popup.style.left = `${(at.left - origin.left) / this.zoom}px`;
		popup.style.top = `${(at.bottom - origin.top + 6) / this.zoom}px`;
		popup.addEventListener('pointerdown', (e) => e.stopPropagation());
		for (const hex of this.host.colors()) {
			const swatch = popup.createEl('button', { cls: 'betternotebook-lasso-color-swatch', attr: { 'data-color': hex } });
			swatch.style.backgroundColor = hex;
			swatch.addEventListener('click', (e) => {
				e.stopPropagation();
				this.closeColors();
				pick(hex);
			});
		}
	}
}
