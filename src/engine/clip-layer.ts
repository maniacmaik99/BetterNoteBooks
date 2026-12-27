import { setIcon } from 'obsidian';
import type { BoundingBox, NotebookPage, PageClip, PageDimensions, PageImage, PageTape, PageText, Stroke } from '../types';
import type { Layout } from '../text/text-layout';
import { ClipCorner, createClip, cutClip, fitClip, itemsInClip, resizeClip } from '../clips/page-clips';
import { moveTape, tapeBox } from '../tape/page-tapes';
import { cloneImage, cloneStroke } from '../utils/clone';
import { computeCombinedBoundingBox, translateSelectedItems, translateTextBox } from '../utils/lasso-geometry';
import { shareLayout } from '../text/layout-cache';
import { textBoxBounds } from '../text/text-render';
import { placeBarElement } from '../utils/floating-bar';
import { t } from '../i18n';
import { invalidateStrokeCache, unionRect } from './stroke-renderer';
import { releaseMissed } from './touch-ends';

/** Pointer travel (page px) up to which a press on the label is a tap. */
const TAP_SLOP = 4;
const CORNERS: ClipCorner[] = ['tl', 'tr', 'br', 'bl'];

type Pt = { x: number; y: number };

export interface ClipLayerHost {
	dims(): PageDimensions;
	/** Open/close an undo step. */
	beginEdit(): void;
	endEdit(): void;
	/** The part of the page that is on screen, page px. */
	visibleArea(): BoundingBox;
	toPage(e: { clientX: number; clientY: number }): Pt;
	requestRedraw(rect?: BoundingBox): void;
	renderImages(): void;
	/** Show the page's study tape again after it changed. */
	renderTapes?(): void;
	layoutOf(t: PageText): Layout;
	copyLink(clip: PageClip): void;
	/** Asks for a new name and hands it to `done`. */
	rename(clip: PageClip, done: (name: string) => void): void;
	/** A frame was selected: other selections on the page end. */
	onSelect(): void;
	/** A frame was removed from its bar. */
	onRemoved?(): void;
	/** A press that must not touch frames (a resting hand, a finger in stylus-only mode). */
	ignores?(e: PointerEvent): boolean;
}

interface Drag {
	id: string;
	from: Pt;
	clip: PageClip;
	/** Missing until the pointer really moved. */
	items?: { strokes: Stroke[]; images: PageImage[]; texts: PageText[]; tapes: PageTape[] };
	moved: Pt;
}

/**
 * The frames of a page's excerpts. They live in the DOM above the page, never
 * on the canvas: they cost nothing while writing and cannot get into exports.
 * Only the lasso can touch them; every other tool works right through.
 */
export class ClipLayer {
	private rootEl: HTMLElement;
	private frames = new Map<string, { frame: HTMLElement; label: HTMLElement }>();
	private handles = new Map<ClipCorner, HTMLElement>();
	private barEl: HTMLElement | null = null;
	private selectedId: string | null = null;
	private zoom = 1;
	private alwaysShown = true;
	private lassoActive = false;
	private drag: Drag | null = null;
	private resizing: string | null = null;
	private flashTimer: number | null = null;

	constructor(
		parent: HTMLElement,
		private readonly page: NotebookPage,
		private readonly host: ClipLayerHost,
	) {
		this.rootEl = parent.createDiv({ cls: 'betternotebook-clip-overlay' });
		this.render();
	}

	public setAlwaysShown(on: boolean): void {
		this.alwaysShown = on;
		this.updateVisibility();
	}

	public setLassoActive(on: boolean): void {
		if (this.lassoActive === on) return;
		this.lassoActive = on;
		if (!on) this.select(null);
		this.updateVisibility();
	}

	public setZoom(zoom: number): void {
		this.zoom = zoom;
		this.place();
	}

	public hasSelection(): boolean {
		return this.selectedId !== null;
	}

	/** Frames an area and copies its link; an identical frame is used again. */
	public createFrom(rect: BoundingBox): void {
		const dims = this.host.dims();
		const whole = createClip(this.nextName(), { x: rect.minX, y: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY });
		// Contents may hang over the edge: frame what is on the page
		const wanted = fitClip(cutClip(whole, dims) ?? whole, dims);
		const same = (a: number, b: number) => Math.abs(a - b) < 0.5;
		let clip = this.clips().find(
			(c) => same(c.x, wanted.x) && same(c.y, wanted.y) && same(c.width, wanted.width) && same(c.height, wanted.height),
		);
		if (!clip) {
			clip = wanted;
			this.edit([...this.clips(), wanted]);
		}
		this.select(clip.id);
		this.host.copyLink(clip);
	}

	public select(id: string | null): void {
		this.finishGesture();
		if (id !== null) this.host.onSelect();
		this.selectedId = id;
		this.render();
	}

	/** Shows where a link leads, even while frames are hidden. */
	public flash(id: string): void {
		const el = this.frames.get(id)?.frame;
		if (!el) return;
		if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
		this.frames.forEach(({ frame }) => frame.removeClass('is-flashing'));
		el.addClass('is-flashing');
		this.flashTimer = window.setTimeout(() => {
			this.flashTimer = null;
			el.removeClass('is-flashing');
		}, 1600);
	}

	public destroy(): void {
		this.finishGesture();
		if (this.flashTimer !== null) window.clearTimeout(this.flashTimer);
		this.rootEl.remove();
	}

	/** Rebuilds the frames from the page (after an edit, undo or redo). */
	public render(): void {
		// The elements that hold the pointer go away: a gesture must not stay open
		this.finishGesture();
		this.rootEl.empty();
		this.frames.clear();
		this.handles.clear();
		this.barEl = null;
		if (this.selectedId !== null && !this.current(this.selectedId)) this.selectedId = null;

		const dims = this.host.dims();
		if (this.selectedId !== null && !cutClip(this.current(this.selectedId)!, dims)) this.selectedId = null;
		for (const clip of this.clips()) {
			if (!cutClip(clip, dims)) continue;
			const frame = this.rootEl.createDiv({ cls: 'betternotebook-clip-frame' });
			frame.toggleClass('is-selected', clip.id === this.selectedId);
			const label = this.rootEl.createDiv({ cls: 'betternotebook-clip-label' });
			setIcon(label.createSpan({ cls: 'betternotebook-clip-label-icon' }), 'link');
			label.createSpan({ cls: 'betternotebook-clip-label-text', text: clip.name });
			this.attachLabel(label, clip.id);
			this.frames.set(clip.id, { frame, label });
		}
		if (this.selectedId !== null) {
			for (const corner of CORNERS) this.handles.set(corner, this.createHandle(corner, this.selectedId));
			this.barEl = this.createBar(this.selectedId);
		}
		this.place();
	}

	// ----------------------------------------------------
	// Data
	// ----------------------------------------------------

	private clips(): PageClip[] {
		return this.page.clips ?? [];
	}

	private current(id: string): PageClip | undefined {
		return this.clips().find((c) => c.id === id);
	}

	/** The visible part of a clip. */
	private onPage(id: string): PageClip | null {
		const clip = this.current(id);
		return clip ? cutClip(clip, this.host.dims()) : null;
	}

	private busy(): boolean {
		return this.drag !== null || this.resizing !== null;
	}

	private replace(clip: PageClip): void {
		this.page.clips = this.clips().map((c) => (c.id === clip.id ? clip : c));
	}

	private edit(next: PageClip[]): void {
		this.host.beginEdit();
		this.page.clips = next;
		this.host.endEdit();
	}

	private nextName(): string {
		const names = new Set(this.clips().map((c) => c.name));
		let n = 1;
		while (names.has(`${t('clip_name')} ${n}`)) n++;
		return `${t('clip_name')} ${n}`;
	}

	// ----------------------------------------------------
	// Label: tap selects, drag moves frame and contents
	// ----------------------------------------------------

	private attachLabel(label: HTMLElement, id: string): void {
		this.onPress(label, {
			down: (at) => {
				const clip = this.busy() ? null : this.onPage(id);
				if (clip) this.drag = { id, from: at, clip, moved: { x: 0, y: 0 } };
			},
			move: (at) => this.dragTo(at),
			up: () => {
				if (this.drag?.id === id) this.select(id);
			},
		});
	}

	private dragTo(at: Pt): void {
		const drag = this.drag;
		if (!drag) return;
		const wanted = { x: at.x - drag.from.x, y: at.y - drag.from.y };
		if (!drag.items) {
			if (Math.hypot(wanted.x, wanted.y) <= TAP_SLOP / this.zoom) return;
			this.host.beginEdit();
			drag.items = this.detachItems(drag.clip);
		}
		// The frame stays on the page, and the contents move exactly as far as it does
		const next = fitClip({ ...drag.clip, x: drag.clip.x + wanted.x, y: drag.clip.y + wanted.y }, this.host.dims());
		const dx = next.x - drag.clip.x - drag.moved.x;
		const dy = next.y - drag.clip.y - drag.moved.y;
		if (dx === 0 && dy === 0) return;
		drag.moved = { x: drag.moved.x + dx, y: drag.moved.y + dy };

		const { items } = drag;
		const before = this.boundsOf(items);
		translateSelectedItems(items.strokes, items.images, dx, dy);
		items.strokes.forEach(invalidateStrokeCache);
		items.texts = items.texts.map((old) => {
			const moved = translateTextBox(old, dx, dy);
			shareLayout(old, moved);
			const at = this.page.texts?.indexOf(old) ?? -1;
			if (at >= 0) this.page.texts![at] = moved;
			return moved;
		});
		items.tapes = items.tapes.map((old) => {
			const moved = moveTape(old, dx, dy);
			const at = this.page.tapes?.indexOf(old) ?? -1;
			if (at >= 0) this.page.tapes![at] = moved;
			return moved;
		});
		this.replace(next);
		this.place();
		const after = this.boundsOf(items);
		if (before && after) this.host.requestRedraw(unionRect(before, after));
		if (items.images.length > 0) this.host.renderImages();
		if (items.tapes.length > 0) this.host.renderTapes?.();
	}

	private boundsOf(items: NonNullable<Drag['items']>): BoundingBox | null {
		const extra = [...items.texts.map((x) => textBoxBounds(x, this.host.layoutOf(x))), ...items.tapes.map(tapeBox)];
		return computeCombinedBoundingBox(items.strokes, items.images, 8, extra);
	}

	/** Puts editable copies of the contents on the page: the undo history keeps the originals. */
	private detachItems(clip: PageClip): NonNullable<Drag['items']> {
		const items = itemsInClip(this.page, clip, (x) => this.host.layoutOf(x));
		const swap = <T>(list: T[], old: T, copy: T): T => {
			list[list.indexOf(old)] = copy;
			return copy;
		};
		return {
			strokes: items.strokes.map((s) => swap(this.page.strokes, s, cloneStroke(s))),
			images: items.images.map((i) => swap(this.page.images, i, cloneImage(i))),
			texts: items.texts,
			tapes: items.tapes,
		};
	}

	/** Ends a drag or resize, wherever it was interrupted, as one undo step. */
	public finishGesture(): void {
		const open = this.drag?.items !== undefined || this.resizing !== null;
		this.drag = null;
		this.resizing = null;
		if (open) this.host.endEdit();
	}

	// ----------------------------------------------------
	// Handles and bar of the selected frame
	// ----------------------------------------------------

	private createHandle(corner: ClipCorner, id: string): HTMLElement {
		const el = this.rootEl.createDiv({ cls: `betternotebook-lasso-handle role-${corner}` });
		this.onPress(el, {
			down: () => {
				if (this.busy()) return;
				this.host.beginEdit();
				this.resizing = id;
			},
			move: (at) => {
				const clip = this.resizing === id ? this.onPage(id) : null;
				if (!clip) return;
				this.replace(resizeClip(clip, corner, at.x, at.y, this.host.dims()));
				this.place();
			},
			up: () => {
				if (this.resizing === id) this.finishGesture();
			},
		});
		return el;
	}

	private createBar(id: string): HTMLElement {
		const bar = this.rootEl.createDiv({ cls: 'betternotebook-lasso-floating-bar betternotebook-clip-bar' });
		const button = (action: string, icon: string, el: HTMLElement, run: (clip: PageClip) => void) => {
			el.dataset.action = action;
			setIcon(el.createSpan({ cls: 'betternotebook-clip-bar-icon' }), icon);
			el.createSpan({ text: el.title });
			el.addEventListener('pointerdown', (e) => e.stopPropagation());
			el.addEventListener('click', (e) => {
				e.stopPropagation();
				const clip = this.current(id);
				if (clip) run(clip);
			});
		};
		const cls = 'betternotebook-lasso-action-btn';
		button('copy', 'link', bar.createEl('button', { cls, title: t('clip_copy_link') }), (clip) => this.host.copyLink(clip));
		button('rename', 'pencil', bar.createEl('button', { cls, title: t('clip_rename') }), (clip) =>
			this.host.rename(clip, (name) => {
				const now = this.current(id);
				if (!now || now.name === name) return;
				this.edit(this.clips().map((c) => (c.id === id ? { ...c, name } : c)));
				this.render();
			}),
		);
		button('remove', 'trash-2', bar.createEl('button', { cls: `${cls} is-danger`, title: t('clip_remove') }), () => {
			this.edit(this.clips().filter((c) => c.id !== id));
			this.select(null);
			this.host.onRemoved?.();
		});
		return bar;
	}

	// ----------------------------------------------------
	// Placement
	// ----------------------------------------------------

	private updateVisibility(): void {
		this.rootEl.toggleClass('is-shown', this.alwaysShown || this.lassoActive);
		this.rootEl.toggleClass('is-interactive', this.lassoActive);
	}

	/** Keeps the bar in view, e.g. after the notebook scrolled. */
	public refreshBar(): void {
		if (this.barEl) this.place();
	}

	/** Labels, handles and bar keep their size on screen: their page px shrink with the zoom. */
	private place(): void {
		const ui = 1 / this.zoom;
		const dims = this.host.dims();
		const put = (el: HTMLElement, x: number, y: number) => {
			el.style.left = `${x}px`;
			el.style.top = `${y}px`;
		};
		for (const raw of this.clips()) {
			const els = this.frames.get(raw.id);
			if (!els) continue;
			const c = cutClip(raw, dims) ?? raw;
			put(els.frame, c.x, c.y);
			els.frame.style.width = `${c.width}px`;
			els.frame.style.height = `${c.height}px`;
			put(els.label, c.x, c.y);
			// No room above the frame: the label goes inside
			els.label.toggleClass('is-inside', c.y < 24 * ui);

			if (raw.id !== this.selectedId) continue;
			for (const [corner, el] of this.handles) {
				put(el, (corner.endsWith('l') ? c.x : c.x + c.width) - 7, (corner.startsWith('t') ? c.y : c.y + c.height) - 7);
			}
			if (this.barEl) {
				// Above the label, or below the frame
				const box = { minX: c.x, minY: c.y - 20 * ui, maxX: c.x + c.width, maxY: c.y + c.height };
				const p = placeBarElement(this.barEl, { box, visible: this.host.visibleArea(), zoom: this.zoom, gap: 14 });
				this.barEl.toggleClass('is-above', !p.below);
			}
		}
	}

	private onPress(el: HTMLElement, on: { down: (at: Pt) => void; move: (at: Pt) => void; up: () => void }): void {
		let pointer: number | null = null;
		el.addEventListener('pointerdown', (e: PointerEvent) => {
			if (pointer !== null || (e.pointerType === 'mouse' && e.button !== 0) || this.host.ignores?.(e)) return;
			e.stopPropagation();
			e.preventDefault();
			pointer = e.pointerId;
			try {
				el.setPointerCapture(e.pointerId);
			} catch {
				// Not supported for this pointer
			}
			on.down(this.host.toPage(e));
		});
		el.addEventListener('pointermove', (e: PointerEvent) => {
			if (releaseMissed(e)) end(e);
			else if (pointer === e.pointerId) on.move(this.host.toPage(e));
		});
		const end = (e: PointerEvent) => {
			if (pointer !== e.pointerId) return;
			pointer = null;
			on.up();
		};
		el.addEventListener('pointerup', end);
		el.addEventListener('pointercancel', end);
	}
}
