import { setIcon } from 'obsidian';

/** Common sizes in the size field's list (points). */
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
/** Sizes a typed value is kept within (points). */
export const MIN_FONT_SIZE = 1;
export const MAX_FONT_SIZE = 400;

/** A typed size, kept within limits; null for anything that is not a number. */
export function parseFontSize(value: string): number | null {
	const n = Number(value.replace(',', '.'));
	if (!Number.isFinite(n) || n <= 0) return null;
	return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n * 2) / 2));
}

/**
 * Where a bar panel opens (all screen px): above the bar if it fits, else on
 * the side with more room; `maxHeight` (scrolling) when it fits on neither.
 */
export function panelPlacement(o: {
	barTop: number;
	barBottom: number;
	viewTop: number;
	viewBottom: number;
	height: number;
	gap: number;
	margin: number;
}): { below: boolean; maxHeight: number | null } {
	const above = o.barTop - o.gap - (o.viewTop + o.margin);
	const below = o.viewBottom - o.margin - (o.barBottom + o.gap);
	const down = o.height > above && below > above;
	const room = Math.max(80, down ? below : above);
	return { below: down, maxHeight: o.height > room ? room : null };
}

/** The list entry highlighted for a field value: the same size, or -1 when it is not in the list. */
export function sizeIndex(value: number | null): number {
	return value === null ? -1 : FONT_SIZES.indexOf(value);
}

/**
 * The entry after ArrowDown (+1) or ArrowUp (−1). Without a highlighted
 * entry it starts from the typed value: the next larger or smaller size
 * (13 → 14 or 12), or an end of the list when there is no value.
 */
export function stepSizeIndex(index: number, value: number | null, delta: 1 | -1): number {
	const last = FONT_SIZES.length - 1;
	if (index >= 0) return Math.min(last, Math.max(0, index + delta));
	if (value === null) return delta > 0 ? 0 : last;
	if (delta > 0) {
		const i = FONT_SIZES.findIndex((s) => s > value);
		return i < 0 ? last : i;
	}
	for (let i = last; i >= 0; i--) if (FONT_SIZES[i]! < value) return i;
	return 0;
}

export interface SizeComboOptions {
	label: string;
	/** Label of the button that opens the list. */
	listLabel: string;
	/** A valid size was typed or picked. */
	apply(size: number): void;
	/** The typed text is no size: show the current value again. */
	revert(): void;
	/** Gives the keyboard back (e.g. to the text editor). */
	done(): void;
	/** The list opens (other panels may close). */
	onOpen?(): void;
}

/** Space between the field and its list, CSS px. */
const LIST_GAP = 4;
const LIST_MARGIN = 8;
/** Tallest list, CSS px; it scrolls beyond. */
const LIST_MAX_HEIGHT = 260;

/**
 * A Word-like font size box: a field for any size plus a button that opens
 * the list of common sizes. The list also opens when the field is tapped.
 * Keys in the field: ArrowUp/ArrowDown move in the list, Enter applies,
 * Escape closes the list (or, with the list closed, gives the keyboard back).
 */
export class SizeCombo {
	readonly el: HTMLElement;
	readonly input: HTMLInputElement;
	private list: HTMLElement | null = null;
	private index = -1;
	/** Removes the window listeners of the open list. */
	private unlisten: (() => void) | null = null;
	/** The field text last applied by Enter or a pick; the `change` that follows must not apply it again. */
	private applied: string | null = null;

	constructor(
		parent: HTMLElement,
		private opts: SizeComboOptions,
	) {
		this.el = parent.createDiv({ cls: 'betternotebook-size-combo' });
		this.input = this.el.createEl('input', {
			cls: 'betternotebook-text-size',
			type: 'text',
			attr: {
				inputmode: 'decimal',
				role: 'combobox',
				'aria-autocomplete': 'none',
				'aria-expanded': 'false',
				'aria-label': opts.label,
				title: opts.label,
			},
		});
		const toggle = this.el.createEl('button', {
			cls: 'betternotebook-size-combo-toggle',
			attr: { type: 'button', tabindex: '-1', 'aria-label': opts.listLabel, title: opts.listLabel },
		});
		setIcon(toggle, 'chevron-down');
		// The button and the list never take the focus: the editor keeps its selection
		toggle.addEventListener('pointerdown', (e) => e.preventDefault());
		toggle.addEventListener('click', (e) => {
			e.stopPropagation();
			if (this.list) this.close();
			else this.open();
		});

		this.input.addEventListener('focus', () => {
			this.applied = null;
			this.open();
		});
		this.input.addEventListener('blur', () => this.close());
		this.input.addEventListener('input', () => (this.applied = null));
		this.input.addEventListener('change', () => {
			if (this.input.value !== this.applied) this.commit();
			this.applied = null;
		});
		this.input.addEventListener('keydown', (e) => this.onKeyDown(e));
	}

	setValue(text: string): void {
		this.input.value = text;
		if (this.list) this.highlight(sizeIndex(parseFontSize(text)));
	}

	isOpen(): boolean {
		return this.list !== null;
	}

	open(): void {
		if (this.list) return;
		this.opts.onOpen?.();
		const list = this.el.createDiv({ cls: 'betternotebook-size-list', attr: { role: 'listbox' } });
		this.list = list;
		list.addEventListener('pointerdown', (e) => {
			e.preventDefault();
			e.stopPropagation();
		});
		FONT_SIZES.forEach((size) => {
			const item = list.createEl('button', {
				cls: 'betternotebook-size-list-item',
				text: String(size),
				attr: { type: 'button', role: 'option', tabindex: '-1' },
			});
			item.addEventListener('click', (e) => {
				e.stopPropagation();
				this.input.value = String(size);
				this.close();
				this.apply();
				this.opts.done();
			});
		});
		this.el.addClass('is-open');
		this.input.setAttr('aria-expanded', 'true');
		this.place();
		this.highlight(sizeIndex(parseFontSize(this.input.value)), true);
		this.listen();
	}

	close(): void {
		this.unlisten?.();
		this.unlisten = null;
		this.list?.remove();
		this.list = null;
		this.index = -1;
		this.el.removeClass('is-open');
		this.input.setAttr('aria-expanded', 'false');
	}

	destroy(): void {
		this.close();
		this.el.remove();
	}

	/**
	 * While the list is open it gets the keys wherever the focus is (opened
	 * with the chevron, the focus stays in the text box or the popover), and a
	 * press outside closes it.
	 */
	private listen(): void {
		const win = this.el.win ?? window;
		const key = (e: KeyboardEvent) => {
			if (!this.list || e.isComposing) return;
			if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter' && e.key !== 'Escape') return;
			e.preventDefault();
			e.stopPropagation();
			this.onListKey(e.key);
		};
		const press = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (this.list && !(target && this.el.contains(target))) this.close();
		};
		win.addEventListener('keydown', key, true);
		win.addEventListener('pointerdown', press, true);
		this.unlisten = () => {
			win.removeEventListener('keydown', key, true);
			win.removeEventListener('pointerdown', press, true);
		};
	}

	private onListKey(key: string): void {
		if (key === 'ArrowDown' || key === 'ArrowUp') {
			const next = stepSizeIndex(this.index, parseFontSize(this.input.value), key === 'ArrowDown' ? 1 : -1);
			this.input.value = String(FONT_SIZES[next]);
			this.highlight(next);
		} else if (key === 'Enter') {
			this.close();
			this.apply();
			this.opts.done();
		} else {
			// Escape closes only the list, not the text box or the popover
			this.close();
		}
	}

	/** Enter or a pick: applies the field, and marks it so the following `change` does not. */
	private apply(): void {
		this.commit();
		this.applied = this.input.value;
	}

	private commit(): void {
		const size = parseFontSize(this.input.value);
		if (size === null) this.opts.revert();
		else this.opts.apply(size);
	}

	private onKeyDown(e: KeyboardEvent): void {
		e.stopPropagation();
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			this.open();
			const next = stepSizeIndex(this.index, parseFontSize(this.input.value), e.key === 'ArrowDown' ? 1 : -1);
			this.input.value = String(FONT_SIZES[next]);
			this.highlight(next);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			this.close();
			this.apply();
			this.opts.done();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			if (this.list) this.close();
			else this.opts.done();
		}
	}

	private highlight(index: number, center = false): void {
		this.index = index;
		const list = this.list;
		if (!list) return;
		const items = Array.from(list.children) as HTMLElement[];
		items.forEach((item, i) => {
			item.toggleClass('is-active', i === index);
			item.setAttr('aria-selected', i === index ? 'true' : 'false');
		});
		const item = items[index];
		if (!item) return;
		// Scrolls only the list (scrollIntoView would also scroll the page)
		const top = item.offsetTop;
		const bottom = top + item.offsetHeight;
		if (center) list.scrollTop = top - (list.clientHeight - item.offsetHeight) / 2;
		else if (top < list.scrollTop) list.scrollTop = top;
		else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
	}

	/** Above or below the field like the bar panels, within the page view (or the window). */
	private place(): void {
		const list = this.list;
		if (!list) return;
		const win = this.el.win ?? window;
		const scroller = this.el.closest('.betternotebook-scroll-container');
		const view = scroller
			? scroller.getBoundingClientRect()
			: { top: 0, left: 0, right: win.innerWidth, bottom: win.innerHeight };
		const anchor = this.el.getBoundingClientRect();
		// The bar may be scaled (--bnb-ui-scale): screen px per CSS px
		const scale = anchor.width && this.el.offsetWidth ? anchor.width / this.el.offsetWidth : 1;
		list.setCssProps({ '--bn-size-list-max-h': `${LIST_MAX_HEIGHT}px`, '--bn-size-list-shift': '0px' });
		const place = panelPlacement({
			barTop: anchor.top,
			barBottom: anchor.bottom,
			viewTop: view.top,
			viewBottom: view.bottom,
			height: list.getBoundingClientRect().height,
			gap: LIST_GAP * scale,
			margin: LIST_MARGIN,
		});
		list.toggleClass('is-below', place.below);
		if (place.maxHeight !== null) {
			list.setCssProps({ '--bn-size-list-max-h': `${Math.min(LIST_MAX_HEIGHT, place.maxHeight / scale)}px` });
		}
		const r = list.getBoundingClientRect();
		let shift = 0;
		if (r.right > view.right - LIST_MARGIN) shift = view.right - LIST_MARGIN - r.right;
		if (r.left + shift < view.left + LIST_MARGIN) shift = view.left + LIST_MARGIN - r.left;
		if (shift) list.setCssProps({ '--bn-size-list-shift': `${shift / scale}px` });
	}
}
