import { setIcon } from 'obsidian';
import { t } from '../i18n';
import { TranslationDict } from '../i18n/types';
import { Align, CalloutType, PageText, TextBoxStyle } from '../types';
import { CALLOUTS, calloutOf, cleanCalloutTitle, MAX_CALLOUT_TITLE } from './callouts';
import { FONTS } from './fonts';
import { PRESETS } from './presets';
import { EditorMarks } from './text-editor';
import { BlockInfo, BlockKind, BlockType, Mark } from './text-model';

/** Common sizes in the size field's dropdown (points). */
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
/** Sizes a typed value is kept within (points). */
export const MIN_FONT_SIZE = 1;
export const MAX_FONT_SIZE = 400;

const CORNERS: { radius: number; key: keyof TranslationDict }[] = [
	{ radius: 0, key: 'text_corner_square' },
	{ radius: 6, key: 'text_corner_slight' },
	{ radius: 14, key: 'text_corner_round' },
];
const BORDER_WIDTHS = [1, 1.5, 2, 3];
const PADDINGS = [0, 4, 8, 12, 16];
/** Space between the bar and an open panel, CSS px (as in styles.css). */
const PANEL_GAP = 6;

const PRESET_NAMES: Record<string, keyof TranslationDict> = {
	plain: 'text_preset_plain',
	note: 'text_preset_note',
	key: 'text_preset_key',
	task: 'text_preset_task',
	warning: 'text_preset_warning',
	quote: 'text_preset_quote',
	card: 'text_preset_card',
};

const BLOCK_TYPES: { kind: BlockKind; key: keyof TranslationDict; icon: string; type: BlockType }[] = [
	{ kind: 'p', key: 'text_para_normal', icon: 'pilcrow', type: { type: 'p' } },
	{ kind: 'h1', key: 'text_para_h1', icon: 'heading-1', type: { type: 'h', level: 1 } },
	{ kind: 'h2', key: 'text_para_h2', icon: 'heading-2', type: { type: 'h', level: 2 } },
	{ kind: 'h3', key: 'text_para_h3', icon: 'heading-3', type: { type: 'h', level: 3 } },
	{ kind: 'bullet', key: 'text_para_bullet', icon: 'list', type: { type: 'li', list: 'bullet' } },
	{ kind: 'number', key: 'text_para_number', icon: 'list-ordered', type: { type: 'li', list: 'number' } },
	{ kind: 'check', key: 'text_para_check', icon: 'list-checks', type: { type: 'li', list: 'check' } },
];

const ALIGNS: { align: Align; icon: string; key: keyof TranslationDict }[] = [
	{ align: 'left', icon: 'align-left', key: 'text_align_left' },
	{ align: 'center', icon: 'align-center', key: 'text_align_center' },
	{ align: 'right', icon: 'align-right', key: 'text_align_right' },
	{ align: 'justify', icon: 'align-justify', key: 'text_align_justify' },
];

/** Label of a font in menus; "Default" is Obsidian's text font and translated. */
export function fontLabel(id: string): string {
	if (id === 'default') return t('text_font_default');
	return FONTS.find((f) => f.id === id)?.label ?? id;
}

export function presetLabel(id: string): string {
	const key = PRESET_NAMES[id];
	return key ? t(key) : id;
}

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

export interface FormatBarActions {
	mark(mark: Mark): void;
	blockType(type: BlockType): void;
	align(align: Align): void;
	/** A change to the box design (not a preset). */
	design(change: Partial<TextBoxStyle>): void;
	preset(id: string): void;
	/** Makes the box a callout of this type, or a normal box (`null`). */
	callout(type: CalloutType | null): void;
	/** The callout's own title; empty = the type's name. */
	calloutTitle(title: string): void;
	toggleLayer(): void;
	lock(): void;
	remove(): void;
	/** Opens the full colour picker; `done` gets the chosen hex. */
	pickColor(initial: string, done: (hex: string) => void): void;
	palette(): string[];
	/** Gives the keyboard back to the editor after a field or menu took it. */
	refocus(): void;
}

let barCount = 0;

/** The bar above an edited text box: selection formats, paragraph, design and box actions. */
export class TextFormatBar {
	readonly el: HTMLElement;
	private box: PageText;
	private marks: EditorMarks | null = null;
	private block: BlockInfo = { kind: 'p', align: undefined };
	private paragraphButton: HTMLElement;
	private alignButton: HTMLElement;
	private fontSelect: HTMLSelectElement;
	private sizeInput: HTMLInputElement;
	private flagButtons = new Map<'bold' | 'italic' | 'underline' | 'strike', HTMLElement>();
	private colorButton: HTMLElement;
	private highlightButton: HTMLElement;
	private layerButton: HTMLElement;
	private panel: HTMLElement | null = null;
	private panelOwner: HTMLElement | null = null;
	/** The design panel's title field and the title stored when it was built. */
	private titleField: { input: HTMLInputElement; stored: string } | null = null;

	constructor(
		parent: HTMLElement,
		box: PageText,
		private actions: FormatBarActions,
	) {
		this.box = box;
		const bar = parent.createDiv({ cls: 'betternotebook-shape-floating-bar betternotebook-text-bar' });
		this.el = bar;
		bar.addEventListener('pointerdown', (e) => {
			e.stopPropagation();
			// Buttons keep the editor's focus and selection; fields need their own
			const target = e.target as HTMLElement;
			if (!target.closest('input, select')) e.preventDefault();
		});

		// Font and size, for the selection
		this.fontSelect = bar.createEl('select', {
			cls: 'dropdown betternotebook-text-font',
			attr: { 'aria-label': t('text_font'), title: t('text_font') },
		});
		this.fontSelect.createEl('option', { value: '', text: '' });
		for (const f of FONTS) this.fontSelect.createEl('option', { value: f.id, text: fontLabel(f.id) });
		this.fontSelect.addEventListener('change', () => {
			const id = this.fontSelect.value;
			if (id) this.actions.mark({ font: id === this.box.fontFamily ? undefined : id });
			this.actions.refocus();
		});

		const listId = `betternotebook-text-sizes-${++barCount}`;
		this.sizeInput = bar.createEl('input', {
			cls: 'betternotebook-text-size',
			type: 'text',
			attr: { list: listId, inputmode: 'decimal', 'aria-label': t('text_size'), title: t('text_size') },
		});
		const list = bar.createEl('datalist', { attr: { id: listId } });
		for (const s of FONT_SIZES) list.createEl('option', { value: String(s) });
		const applySize = () => {
			const size = parseFontSize(this.sizeInput.value);
			if (size === null) {
				this.showMarks(this.marks);
				return;
			}
			this.actions.mark({ size: size === this.box.fontSize ? undefined : size });
		};
		this.sizeInput.addEventListener('change', applySize);
		this.sizeInput.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				e.preventDefault();
				applySize();
				this.actions.refocus();
			} else if (e.key === 'Escape') {
				e.preventDefault();
				this.actions.refocus();
			}
		});
		this.sep();

		// Flags
		const flags: { key: 'bold' | 'italic' | 'underline' | 'strike'; icon: string; label: keyof TranslationDict }[] = [
			{ key: 'bold', icon: 'bold', label: 'text_bold' },
			{ key: 'italic', icon: 'italic', label: 'text_italic' },
			{ key: 'underline', icon: 'underline', label: 'text_underline' },
			{ key: 'strike', icon: 'strikethrough', label: 'text_strike' },
		];
		for (const f of flags) {
			const btn = this.iconButton(f.icon, t(f.label), () => this.actions.mark({ [f.key]: true }));
			this.flagButtons.set(f.key, btn);
		}
		this.sep();

		// Colours
		this.colorButton = this.iconButton('baseline', t('text_color'), (btn) =>
			this.togglePanel(btn, (panel) => this.colorPanel(panel, 'color')),
		);
		this.colorButton.addClass('betternotebook-text-color-btn');
		this.highlightButton = this.iconButton('highlighter', t('text_highlight'), (btn) =>
			this.togglePanel(btn, (panel) => this.colorPanel(panel, 'highlight')),
		);
		this.highlightButton.addClass('betternotebook-text-color-btn');
		this.sep();

		// Paragraph
		this.paragraphButton = this.iconButton('pilcrow', t('text_paragraph'), (btn) =>
			this.togglePanel(btn, (panel) => {
				panel.addClass('is-list');
				for (const b of BLOCK_TYPES) {
					this.panelItem(panel, t(b.key), () => this.actions.blockType(b.type), this.block.kind === b.kind);
				}
			}),
		);
		this.alignButton = this.iconButton('align-left', t('text_align'), (btn) =>
			this.togglePanel(btn, (panel) => {
				for (const a of ALIGNS) {
					const item = this.panelItem(panel, '', () => this.actions.align(a.align), this.block.align === a.align);
					item.setAttr('aria-label', t(a.key));
					item.setAttr('title', t(a.key));
					setIcon(item, a.icon);
				}
			}),
		);
		this.sep();

		this.iconButton('palette', t('text_design'), (btn) => this.togglePanel(btn, (panel) => this.designPanel(panel)));
		this.sep();

		this.layerButton = this.iconButton('layers', '', () => this.actions.toggleLayer());
		this.iconButton('lock', t('text_lock'), () => this.actions.lock());
		const del = this.iconButton('trash-2', t('text_delete'), () => this.actions.remove());
		del.addClass('is-danger');

		this.showBox(box);
	}

	/** The selection's formats, paragraph type and alignment; a mixed value shows as an empty field. */
	showMarks(marks: EditorMarks | null, block: BlockInfo = this.block): void {
		this.marks = marks;
		this.block = block;
		const kind = BLOCK_TYPES.find((b) => b.kind === block.kind);
		setIcon(this.paragraphButton, kind?.icon ?? 'pilcrow');
		this.paragraphButton.toggleClass('is-mixed', !kind);
		const paraLabel = kind ? `${t('text_paragraph')}: ${t(kind.key)}` : t('text_paragraph');
		this.paragraphButton.setAttr('aria-label', paraLabel);
		this.paragraphButton.setAttr('title', paraLabel);
		// No alignment of its own: the start of the text direction (left for most text)
		const align = block.align === 'mixed' ? undefined : ALIGNS.find((a) => a.align === (block.align ?? 'left'));
		setIcon(this.alignButton, align?.icon ?? 'align-left');
		this.alignButton.toggleClass('is-mixed', block.align === 'mixed');
		const alignLabel = align && block.align ? `${t('text_align')}: ${t(align.key)}` : t('text_align');
		this.alignButton.setAttr('aria-label', alignLabel);
		this.alignButton.setAttr('title', alignLabel);
		const font = marks?.font;
		this.fontSelect.value = font === 'mixed' ? '' : (font ?? this.box.fontFamily);
		const size = marks?.size;
		this.sizeInput.value = size === 'mixed' ? '' : String(size ?? this.box.fontSize);
		for (const [key, btn] of this.flagButtons) btn.toggleClass('is-active', marks?.[key] === true);
		const swatch = (btn: HTMLElement, value: string | undefined, fallback: string) => {
			btn.toggleClass('is-mixed', value === 'mixed');
			btn.setCssProps({ '--bn-swatch': value && value !== 'mixed' ? value : fallback });
		};
		swatch(this.colorButton, marks?.color, this.box.color);
		swatch(this.highlightButton, marks?.highlight, 'transparent');
	}

	/** The box changed (design, layer, defaults). */
	showBox(box: PageText): void {
		this.box = box;
		const front = box.layer === 'front';
		const label = front ? t('text_behind') : t('text_front');
		this.layerButton.setAttr('aria-label', label);
		this.layerButton.setAttr('title', label);
		setIcon(this.layerButton, front ? 'send-to-back' : 'bring-to-front');
		this.showMarks(this.marks);
		if (this.panel?.hasClass('is-design')) {
			this.designPanel(this.panel);
			this.placePanel();
		}
	}

	/** Commits fields still being typed in (the title), e.g. before the box is committed. */
	flushFields(): void {
		const f = this.titleField;
		if (f && cleanCalloutTitle(f.input.value) !== f.stored) {
			this.titleField = null;
			this.actions.calloutTitle(f.input.value);
		}
	}

	closePanel(): void {
		this.flushFields();
		this.titleField = null;
		this.panel?.remove();
		this.panel = null;
		this.panelOwner?.removeClass('is-active');
		this.panelOwner = null;
	}

	destroy(): void {
		this.closePanel();
		this.el.remove();
	}

	// ── building blocks ──────────────────────────────────────────────────

	private sep(): void {
		this.el.createDiv({ cls: 'betternotebook-shape-bar-sep' });
	}

	private iconButton(icon: string, label: string, onClick: (btn: HTMLElement) => void): HTMLElement {
		const btn = this.el.createEl('button', {
			cls: 'betternotebook-shape-bar-btn betternotebook-text-bar-btn',
			attr: { 'aria-label': label, title: label, type: 'button' },
		});
		setIcon(btn, icon);
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			onClick(btn);
		});
		return btn;
	}

	private togglePanel(owner: HTMLElement, build: (panel: HTMLElement) => void): void {
		const same = this.panelOwner === owner;
		this.closePanel();
		if (same) return;
		const panel = this.el.createDiv({ cls: 'betternotebook-text-panel' });
		panel.setCssProps({ '--bn-panel-x': `${owner.offsetLeft}px` });
		this.panel = panel;
		this.panelOwner = owner;
		owner.addClass('is-active');
		build(panel);
		this.placePanel();
	}

	/**
	 * Keeps the open panel inside the view: above the bar if it fits there,
	 * otherwise on the side with more room, scrolling when it is still too tall,
	 * and shifted sideways to stay within the view.
	 */
	placePanel(): void {
		const panel = this.panel;
		if (!panel) return;
		const win = this.el.win ?? window;
		const scroller = this.el.closest('.betternotebook-scroll-container');
		const view = scroller
			? scroller.getBoundingClientRect()
			: { top: 0, left: 0, right: win.innerWidth, bottom: win.innerHeight };
		const bar = this.el.getBoundingClientRect();
		// The bar is scaled (--bnb-ui-scale): screen px per CSS px of the panel
		const scale = bar.width && this.el.offsetWidth ? bar.width / this.el.offsetWidth : 1;
		const margin = 8;
		const gap = PANEL_GAP * scale;
		panel.setCssProps({ '--bn-panel-max-h': 'none', '--bn-panel-shift': '0px' });
		const place = panelPlacement({
			barTop: bar.top,
			barBottom: bar.bottom,
			viewTop: view.top,
			viewBottom: view.bottom,
			height: panel.getBoundingClientRect().height,
			gap,
			margin,
		});
		panel.toggleClass('is-below', place.below);
		if (place.maxHeight !== null) panel.setCssProps({ '--bn-panel-max-h': `${place.maxHeight / scale}px` });
		const r = panel.getBoundingClientRect();
		let shift = 0;
		if (r.right > view.right - margin) shift = view.right - margin - r.right;
		if (r.left + shift < view.left + margin) shift = view.left + margin - r.left;
		if (shift) panel.setCssProps({ '--bn-panel-shift': `${shift / scale}px` });
	}

	private panelItem(parent: HTMLElement, text: string, onClick: () => void, active = false): HTMLElement {
		const item = parent.createEl('button', {
			cls: `betternotebook-text-panel-item${active ? ' is-active' : ''}`,
			text,
			attr: { type: 'button' },
		});
		item.addEventListener('click', (e) => {
			e.stopPropagation();
			onClick();
		});
		return item;
	}

	/** Palette swatches plus "none" and "more…". */
	private swatches(
		parent: HTMLElement,
		current: string | undefined,
		noneLabel: string,
		pick: (hex: string | undefined) => void,
	): void {
		const row = parent.createDiv({ cls: 'betternotebook-text-swatches' });
		const none = row.createEl('button', {
			cls: `betternotebook-text-swatch is-none${current ? '' : ' is-active'}`,
			attr: { type: 'button', 'aria-label': noneLabel, title: noneLabel },
		});
		none.addEventListener('click', (e) => {
			e.stopPropagation();
			pick(undefined);
		});
		for (const hex of this.actions.palette()) {
			const sw = row.createEl('button', {
				cls: `betternotebook-text-swatch${current?.toLowerCase() === hex.toLowerCase() ? ' is-active' : ''}`,
				attr: { type: 'button', 'aria-label': hex, title: hex },
			});
			sw.setCssProps({ '--bn-swatch': hex });
			sw.addEventListener('click', (e) => {
				e.stopPropagation();
				pick(hex);
			});
		}
		const more = row.createEl('button', {
			cls: 'betternotebook-text-swatch is-more',
			attr: { type: 'button', 'aria-label': t('text_color_more'), title: t('text_color_more') },
		});
		setIcon(more, 'plus');
		more.addEventListener('click', (e) => {
			e.stopPropagation();
			this.actions.pickColor(current ?? '#000000', (hex) => pick(hex));
		});
	}

	private colorPanel(panel: HTMLElement, key: 'color' | 'highlight'): void {
		const value = this.marks?.[key];
		const current = value === 'mixed' ? undefined : value;
		const none = key === 'color' ? t('text_color_default') : t('text_highlight_none');
		this.swatches(panel, current, none, (hex) => {
			this.closePanel();
			this.actions.mark({ [key]: hex });
		});
	}

	private section(parent: HTMLElement, label: string): HTMLElement {
		parent.createDiv({ cls: 'betternotebook-text-panel-label', text: label });
		return parent.createDiv({ cls: 'betternotebook-text-panel-row' });
	}

	/** Type dropdown (None or a callout type) and, for a callout, its title field. */
	private calloutSection(panel: HTMLElement, style: TextBoxStyle, draft: string | undefined): void {
		const current = calloutOf(style);
		const row = this.section(panel, t('text_callout_type'));
		const select = row.createEl('select', {
			cls: 'dropdown betternotebook-text-callout-type',
			attr: { 'aria-label': t('text_callout_type') },
		});
		select.createEl('option', { value: '', text: t('text_none') });
		for (const c of CALLOUTS) select.createEl('option', { value: c.type, text: t(c.key) });
		select.value = current?.type ?? '';
		select.addEventListener('change', () => {
			const type = CALLOUTS.find((c) => c.type === select.value)?.type ?? null;
			this.actions.callout(type);
		});
		if (!current) return;

		const titleRow = this.section(panel, t('text_callout_title'));
		const input = titleRow.createEl('input', {
			type: 'text',
			cls: 'betternotebook-text-callout-title',
			attr: { maxlength: String(MAX_CALLOUT_TITLE), placeholder: t(current.key), 'aria-label': t('text_callout_title') },
		});
		const stored = cleanCalloutTitle(style.calloutTitle);
		input.value = draft ?? stored;
		this.titleField = { input, stored };
		// One undo step per committed title (change fires on Enter and on blur), never per keystroke
		input.addEventListener('change', () => this.flushFields());
		input.addEventListener('keydown', (e) => {
			e.stopPropagation();
			if (e.key === 'Enter') {
				e.preventDefault();
				input.blur();
				this.actions.refocus();
			} else if (e.key === 'Escape') {
				e.preventDefault();
				input.value = stored;
				this.actions.refocus();
			}
		});
	}

	private designPanel(panel: HTMLElement): void {
		// A title typed but not committed yet survives a rebuild after another design change
		const f = this.titleField;
		const draft = f && cleanCalloutTitle(f.input.value) !== f.stored ? f.input.value : undefined;
		this.titleField = null;
		panel.empty();
		panel.addClass('is-design');
		const style = this.box.style;
		this.calloutSection(panel, style, draft);

		const grid = this.section(panel, t('text_presets'));
		grid.addClass('betternotebook-text-presets');
		for (const p of PRESETS) {
			const btn = grid.createEl('button', {
				cls: `betternotebook-text-preset${style.preset === p.id ? ' is-active' : ''}`,
				attr: { type: 'button', title: presetLabel(p.id) },
			});
			const sample = btn.createDiv({ cls: 'betternotebook-text-preset-sample', text: 'Aa' });
			sample.setCssProps({
				'--bn-swatch-bg': p.style.background ?? 'transparent',
				'--bn-swatch-border': p.style.borderColor ?? 'transparent',
				'--bn-swatch-color': p.color,
				'--bn-swatch-radius': `${Math.min(p.style.radius, 8)}px`,
			});
			sample.toggleClass('is-italic', !!p.italic);
			btn.createDiv({ cls: 'betternotebook-text-preset-name', text: presetLabel(p.id) });
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.actions.preset(p.id);
			});
		}

		const corners = this.section(panel, t('text_corner'));
		for (const c of CORNERS) {
			this.panelItem(corners, t(c.key), () => this.actions.design({ radius: c.radius }), style.radius === c.radius);
		}

		this.section(panel, t('text_border'));
		this.swatches(panel, style.borderWidth > 0 ? style.borderColor : undefined, t('text_none'), (hex) =>
			this.actions.design(
				hex ? { borderColor: hex, borderWidth: style.borderWidth > 0 ? style.borderWidth : 1.5 } : { borderColor: undefined, borderWidth: 0 },
			),
		);
		const widths = this.section(panel, t('text_border_width'));
		for (const w of BORDER_WIDTHS) {
			this.panelItem(
				widths,
				String(w),
				() => this.actions.design({ borderWidth: w, borderColor: style.borderColor ?? this.box.color }),
				style.borderWidth === w,
			);
		}

		this.section(panel, t('text_background'));
		this.swatches(panel, style.background, t('text_none'), (hex) => this.actions.design({ background: hex }));
		const opacity = this.section(panel, t('text_opacity'));
		const range = opacity.createEl('input', {
			type: 'range',
			cls: 'betternotebook-text-opacity',
			attr: { min: '0', max: '100', step: '5', 'aria-label': t('text_opacity') },
		});
		range.value = String(Math.round(style.backgroundOpacity * 100));
		const value = opacity.createSpan({ cls: 'betternotebook-text-opacity-value', text: `${range.value} %` });
		range.addEventListener('input', () => value.setText(`${range.value} %`));
		range.addEventListener('change', () => this.actions.design({ backgroundOpacity: Number(range.value) / 100 }));

		const padding = this.section(panel, t('text_padding'));
		for (const p of PADDINGS) {
			this.panelItem(padding, String(p), () => this.actions.design({ padding: p }), style.padding === p);
		}
	}
}
