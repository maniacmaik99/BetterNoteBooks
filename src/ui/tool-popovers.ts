import { setIcon } from 'obsidian';
import {
	StrokeStyle,
	EraserMode,
	DashStyle,
	TextDefaults,
} from '../types';
import { t, isRtl } from '../i18n';
import { FONTS } from '../text/fonts';
import { PRESETS } from '../text/presets';
import { fontLabel, presetLabel } from '../text/format-bar';
import { SizeCombo } from '../text/size-combo';
import { ANGLE_STEPS, AngleSnap, maxRangeFor } from '../utils/angle-snap';

export class BaseToolPopover {
	protected popoverEl: HTMLElement | null = null;
	protected anchorEl: HTMLElement;
	/** The window of the button; a notebook can be in a window of its own. */
	private win: Window = window;
	protected onCloseCallback: () => void;

	constructor(anchorEl: HTMLElement, onClose: () => void) {
		this.anchorEl = anchorEl;
		this.onCloseCallback = onClose;
	}

	public isOpen(): boolean {
		return this.popoverEl !== null;
	}

	protected createContainer(extraClass?: string): HTMLElement {
		const doc = this.anchorEl.ownerDocument;
		this.win = doc.defaultView ?? window;
		this.popoverEl = doc.body.createDiv({
			cls: `betternotebook-tool-popover ${extraClass || ''}`,
			attr: { dir: isRtl() ? 'rtl' : 'ltr' },
		});

		this.win.addEventListener('pointerdown', this.onWindowPointerDown, true);
		this.win.addEventListener('keydown', this.onWindowKeyDown, true);
		this.win.addEventListener('resize', this.onWindowResize);

		this.updatePosition();
		return this.popoverEl;
	}

	public close(): void {
		if (!this.popoverEl) return;

		this.win.removeEventListener('pointerdown', this.onWindowPointerDown, true);
		this.win.removeEventListener('keydown', this.onWindowKeyDown, true);
		this.win.removeEventListener('resize', this.onWindowResize);

		this.popoverEl.remove();
		this.popoverEl = null;
		this.onCloseCallback();
	}

	/** The button was drawn anew: stay with the one now in its place. */
	public moveTo(anchorEl: HTMLElement): void {
		this.anchorEl = anchorEl;
	}

	private onWindowPointerDown = (e: PointerEvent): void => {
		if (!this.popoverEl) return;
		const target = e.target as Node;
		if (this.popoverEl.contains(target) || this.anchorEl.contains(target)) {
			return;
		}
		this.close();
	};

	private onWindowKeyDown = (e: KeyboardEvent): void => {
		// Escape in an open size list closes only the list
		const target = e.target instanceof Element ? e.target : null;
		if (e.key === 'Escape' && target?.closest('.betternotebook-size-combo.is-open')) return;
		if (e.key === 'Escape') {
			e.stopPropagation();
			this.close();
		}
	};

	private onWindowResize = (): void => {
		if (this.popoverEl) {
			this.updatePosition();
		}
	};

	protected updatePosition(): void {
		if (!this.popoverEl) return;

		const rect = this.anchorEl.getBoundingClientRect();
		const popWidth = this.popoverEl.offsetWidth || 280;
		let left = rect.left + rect.width / 2 - popWidth / 2;

		const maxLeft = this.win.innerWidth - popWidth - 12;
		left = Math.max(12, Math.min(maxLeft, left));
		const top = rect.bottom + 8;

		this.popoverEl.style.left = `${left}px`;
		this.popoverEl.style.top = `${top}px`;
	}

	protected renderHeader(title: string, iconName: string): HTMLElement {
		if (!this.popoverEl) return createDiv();

		const header = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-popover-header',
		});
		const titleRow = header.createDiv({
			cls: 'betternotebook-lasso-popover-title-row',
		});
		const headerIcon = titleRow.createSpan({
			cls: 'betternotebook-lasso-popover-header-icon',
		});
		try {
			setIcon(headerIcon, iconName);
		} catch {
			// ignore
		}
		titleRow.createSpan({
			cls: 'betternotebook-lasso-popover-title',
			text: title,
		});

		const closeBtn = header.createEl('button', {
			cls: 'betternotebook-lasso-popover-close',
			title: t('btn_close'),
		});
		setIcon(closeBtn, 'x');
		closeBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.close();
		});

		return header;
	}

	protected renderLineStyleSection(
		currentDash: DashStyle,
		onDashChange: (dash: DashStyle) => void,
	): void {
		if (!this.popoverEl) return;

		const styleHeader = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		styleHeader.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_line_style'),
		});

		const styleSegmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const styles: { value: DashStyle; title: string; dashArray?: string }[] = [
			{ value: 'solid', title: t('dash_solid') },
			{ value: 'dashed', title: t('dash_dashed'), dashArray: '6 4.5' },
			{ value: 'dotted', title: t('dash_dotted'), dashArray: '0.01 5.5' },
		];

		styles.forEach((s) => {
			const isActive = currentDash === s.value;
			const btn = styleSegmented.createEl('button', {
				cls: `betternotebook-lasso-seg-btn betternotebook-line-style-btn ${isActive ? 'is-active' : ''}`,
				title: s.title,
			});
			const svg = btn.createSvg('svg', {
				cls: 'betternotebook-line-style-svg',
				attr: {
					width: '38',
					height: '12',
					viewBox: '0 0 38 12',
				},
			});
			const lineAttr: Record<string, string> = {
				x1: '3',
				y1: '6',
				x2: '35',
				y2: '6',
				stroke: 'currentColor',
				'stroke-width': '2.5',
				'stroke-linecap': 'round',
			};
			if (s.dashArray) {
				lineAttr['stroke-dasharray'] = s.dashArray;
			}
			svg.createSvg('line', { attr: lineAttr });

			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				onDashChange(s.value);
			});
		});
	}

	/** A row with a switch; the whole row can be pressed. */
	protected renderSwitchRow(icon: string, label: string, checked: boolean, onToggle: () => void): void {
		if (!this.popoverEl) return;
		const row = this.popoverEl.createDiv({ cls: 'betternotebook-lasso-filter-list' }).createDiv({ cls: 'betternotebook-lasso-filter-row' });
		const left = row.createDiv({ cls: 'betternotebook-lasso-filter-row-left' });
		setIcon(left.createSpan({ cls: 'betternotebook-lasso-filter-icon' }), icon);
		left.createSpan({ cls: 'betternotebook-lasso-filter-label', text: label });
		row.createDiv({ cls: `betternotebook-switch ${checked ? 'is-checked' : ''}` }).createDiv({ cls: 'betternotebook-switch-thumb' });
		row.addEventListener('click', (e) => {
			e.stopPropagation();
			onToggle();
		});
	}
}

// ----------------------------------------------------
// 1. Pen Popover
// ----------------------------------------------------
export interface PenPopoverOptions {
	anchorEl: HTMLElement;
	currentStyle: StrokeStyle;
	currentDashStyle: DashStyle;
	stylusOnlyMode: boolean;
	onToggleStylusOnly: () => void;
	onSmoothingChange: (smoothing: number) => void;
	onDashStyleChange: (dashStyle: DashStyle) => void;
	onClose: () => void;
}

export class PenPopover extends BaseToolPopover {
	private options: PenPopoverOptions;
	private currentSmoothing: number;
	private currentDash: DashStyle;
	private stylusOnlyMode: boolean;

	constructor(options: PenPopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.currentSmoothing = options.currentStyle.smoothing ?? 0.35;
		this.currentDash = options.currentDashStyle || 'solid';
		this.stylusOnlyMode = options.stylusOnlyMode;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-pen-popover');
		this.render();
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();

		this.renderHeader(t('popover_pen_title'), 'pen-tool');

		// 1. Line Style (Solid, Dashed, Dotted)
		this.renderLineStyleSection(this.currentDash, (dash) => {
			this.currentDash = dash;
			this.options.onDashStyleChange(dash);
			this.render();
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 2. Smoothing Section
		const section = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		section.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_pen_smoothing'),
		});

		const segmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const modes = [
			{ label: '0', value: 0 },
			{ label: t('popover_size_medium'), value: 0.35 },
			{ label: t('popover_size_broad'), value: 0.65 },
		];

		modes.forEach((m) => {
			const isActive = Math.abs(this.currentSmoothing - m.value) < 0.05;
			const btn = segmented.createEl('button', {
				cls: `betternotebook-lasso-seg-btn ${isActive ? 'is-active' : ''}`,
				text: m.label,
			});
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.currentSmoothing = m.value;
				this.options.onSmoothingChange(m.value);
				this.render();
			});
		});

		// Description note
		const note = this.popoverEl.createDiv({
			cls: 'betternotebook-popover-hint',
		});
		note.createSpan({
			text: t('popover_pen_desc'),
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 3. Palm Rejection Switch Row
		this.renderSwitchRow('pencil', t('popover_pen_stylus_only'), this.stylusOnlyMode, () => {
			this.stylusOnlyMode = !this.stylusOnlyMode;
			this.options.onToggleStylusOnly();
			this.render();
		});
	}
}

// ----------------------------------------------------
// 1b. Highlighter Popover
// ----------------------------------------------------
export interface HighlighterPopoverOptions {
	anchorEl: HTMLElement;
	currentStyle: StrokeStyle;
	currentDashStyle: DashStyle;
	onDashStyleChange: (dashStyle: DashStyle) => void;
	onOpacityChange?: (opacity: number) => void;
	onClose: () => void;
}

export class HighlighterPopover extends BaseToolPopover {
	private options: HighlighterPopoverOptions;
	private currentDash: DashStyle;
	private currentOpacity: number;

	constructor(options: HighlighterPopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.currentDash = options.currentDashStyle || 'solid';
		this.currentOpacity = options.currentStyle.opacity ?? 1.0;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-highlighter-popover');
		this.render();
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();

		this.renderHeader(t('toolbar_highlighter') || 'Textmarker', 'highlighter');

		// 1. Line Style (Solid, Dashed, Dotted)
		this.renderLineStyleSection(this.currentDash, (dash) => {
			this.currentDash = dash;
			this.options.onDashStyleChange(dash);
			this.render();
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 2. Opacity
		const opHeader = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		opHeader.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_line_opacity'),
		});

		const opSegmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const opOptions = [
			{ label: '100%', value: 1.0 },
			{ label: '75%', value: 0.75 },
			{ label: '50%', value: 0.5 },
		];

		opOptions.forEach((o) => {
			const isActive = Math.abs(this.currentOpacity - o.value) < 0.1;
			const btn = opSegmented.createEl('button', {
				cls: `betternotebook-lasso-seg-btn ${isActive ? 'is-active' : ''}`,
				text: o.label,
			});
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.currentOpacity = o.value;
				this.options.onOpacityChange?.(o.value);
				this.render();
			});
		});

		// Description note
		const note = this.popoverEl.createDiv({
			cls: 'betternotebook-popover-hint',
		});
		note.createSpan({
			text: t('popover_highlighter_hint'),
		});
	}
}

// ----------------------------------------------------
// 2. Eraser Popover
// ----------------------------------------------------
export interface EraserPopoverOptions {
	anchorEl: HTMLElement;
	currentStyle: StrokeStyle;
	onModeChange: (mode: EraserMode) => void;
	onRadiusChange: (radius: number) => void;
	onClearPage: () => void;
	onClose: () => void;
}

export class EraserPopover extends BaseToolPopover {
	private options: EraserPopoverOptions;
	private currentMode: EraserMode;
	private currentRadius: number;

	constructor(options: EraserPopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.currentMode = options.currentStyle.eraserMode || 'precision';
		this.currentRadius = options.currentStyle.eraserRadius || 16;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-eraser-popover');
		this.render();
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();

		this.renderHeader(t('popover_eraser_title'), 'eraser');

		// 1. Eraser Mode
		const modeHeader = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		modeHeader.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_eraser_mode'),
		});

		const modeSegmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const precBtn = modeSegmented.createEl('button', {
			cls: `betternotebook-lasso-seg-btn ${this.currentMode === 'precision' ? 'is-active' : ''}`,
		});
		const precIcon = precBtn.createSpan({ cls: 'seg-icon' });
		setIcon(precIcon, 'scissors');
		precBtn.createSpan({ text: t('popover_eraser_precision') });
		precBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.currentMode = 'precision';
			this.options.onModeChange('precision');
			this.render();
		});

		const strokeBtn = modeSegmented.createEl('button', {
			cls: `betternotebook-lasso-seg-btn ${this.currentMode === 'stroke' ? 'is-active' : ''}`,
		});
		const strokeIcon = strokeBtn.createSpan({ cls: 'seg-icon' });
		setIcon(strokeIcon, 'trash-2');
		strokeBtn.createSpan({ text: t('popover_eraser_stroke') });
		strokeBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.currentMode = 'stroke';
			this.options.onModeChange('stroke');
			this.render();
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 2. Eraser Size / Radius
		const sizeHeader = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		sizeHeader.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_eraser_size'),
		});

		const sizeSegmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const sizes = [
			{ label: `${t('popover_size_fine')} (8px)`, value: 8 },
			{ label: `${t('popover_size_medium')} (16px)`, value: 16 },
			{ label: `${t('popover_size_broad')} (28px)`, value: 28 },
		];

		sizes.forEach((s) => {
			const isActive = this.currentRadius === s.value;
			const btn = sizeSegmented.createEl('button', {
				cls: `betternotebook-lasso-seg-btn ${isActive ? 'is-active' : ''}`,
				text: s.label,
			});
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.currentRadius = s.value;
				this.options.onRadiusChange(s.value);
				this.render();
			});
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 3. Clear Page Action
		const footer = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-popover-footer',
		});

		const clearBtn = footer.createEl('button', {
			cls: 'betternotebook-tool-action-btn is-danger',
			title: t('popover_clear_page_desc'),
		});
		const cIcon = clearBtn.createSpan({ cls: 'btn-icon' });
		setIcon(cIcon, 'trash');
		clearBtn.createSpan({ text: t('popover_clear_page') });
		clearBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.options.onClearPage();
			this.close();
		});
	}
}

// ----------------------------------------------------
// 3. Shape Popover
// ----------------------------------------------------
export interface ShapePopoverOptions {
	anchorEl: HTMLElement;
	currentStyle: StrokeStyle;
	currentDashStyle?: DashStyle;
	onDashStyleChange: (dash: DashStyle) => void;
	onOpacityChange: (opacity: number) => void;
	onFillToggle: () => void;
	onClose: () => void;
}

export class ShapePopover extends BaseToolPopover {
	private options: ShapePopoverOptions;
	private currentDash: DashStyle;
	private currentOpacity: number;
	private currentHasFill: boolean;

	constructor(options: ShapePopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.currentDash = options.currentDashStyle || options.currentStyle.dashStyle || 'solid';
		this.currentOpacity = options.currentStyle.opacity ?? 1.0;
		this.currentHasFill = !!options.currentStyle.hasFill;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-shape-popover');
		this.render();
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();

		this.renderHeader(t('popover_shapes_title'), 'shapes');

		// 1. Dash Style
		this.renderLineStyleSection(this.currentDash, (dash) => {
			this.currentDash = dash;
			this.options.onDashStyleChange(dash);
			this.render();
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 2. Opacity
		const opHeader = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-filter-header',
		});
		opHeader.createSpan({
			cls: 'betternotebook-lasso-section-label',
			text: t('popover_line_opacity'),
		});

		const opSegmented = this.popoverEl.createDiv({
			cls: 'betternotebook-lasso-segmented',
		});

		const opacities = [
			{ label: '100%', value: 1.0 },
			{ label: '75%', value: 0.75 },
			{ label: '50%', value: 0.5 },
		];

		opacities.forEach((o) => {
			const isActive = Math.abs(this.currentOpacity - o.value) < 0.05;
			const btn = opSegmented.createEl('button', {
				cls: `betternotebook-lasso-seg-btn ${isActive ? 'is-active' : ''}`,
				text: o.label,
			});
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.currentOpacity = o.value;
				this.options.onOpacityChange(o.value);
				this.render();
			});
		});

		// Divider
		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });

		// 3. Fill toggle switch row
		this.renderSwitchRow('box', t('popover_shape_fill'), this.currentHasFill, () => {
			this.currentHasFill = !this.currentHasFill;
			this.options.onFillToggle();
			this.render();
		});
	}
}

// ----------------------------------------------------
// 4. Quick Size Adjustment Popover (Stroke & Eraser)
// ----------------------------------------------------
export interface SizeAdjustmentPopoverOptions {
	anchorEl: HTMLElement;
	mode: 'stroke' | 'eraser' | 'tape';
	currentValue: number;
	color?: string;
	slotLabel: string;
	onChange: (newValue: number) => void;
	onClose: () => void;
}

export class SizeAdjustmentPopover extends BaseToolPopover {
	private options: SizeAdjustmentPopoverOptions;
	private value: number;

	constructor(options: SizeAdjustmentPopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.value = options.currentValue;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('betternotebook-size-popover');
		this.render();
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();

		const isEraser = this.options.mode === 'eraser';
		const isTape = this.options.mode === 'tape';
		/** Eraser and tape are measured in whole pixels. */
		const whole = isEraser || isTape;
		const name = isEraser ? t('popover_eraser_size') : isTape ? t('tape_width') : t('toolbar_pen_slot');
		const title = `${name} ${this.options.slotLabel}`;
		const iconName = isEraser ? 'eraser' : isTape ? 'sticky-note' : 'pen-tool';
		const label = (value: number) => (whole ? `${Math.round(value)} px` : `${value.toFixed(1)} px`);
		const diameter = (value: number) =>
			isEraser
				? Math.max(6, Math.min(34, Math.round(value * 0.7)))
				: isTape
					? Math.max(4, Math.min(34, Math.round(value * 0.28)))
					: Math.max(3, Math.min(34, Math.round(value * 2.4)));

		this.renderHeader(title, iconName);

		// Preview row
		const previewRow = this.popoverEl.createDiv({
			cls: 'betternotebook-size-preview-row',
		});

		const circleWrap = previewRow.createDiv({
			cls: 'betternotebook-size-preview-circle-wrap',
		});

		const circle = circleWrap.createDiv({
			cls: `betternotebook-size-preview-circle ${isEraser ? 'is-eraser' : ''}`,
		});
		if (!isEraser && this.options.color) {
			circle.style.backgroundColor = this.options.color;
		}

		// Calculate preview diameter (clamped to fit in wrap)
		const previewDiameter = diameter(this.value);
		circle.style.width = `${previewDiameter}px`;
		circle.style.height = `${previewDiameter}px`;

		const valueBadge = previewRow.createDiv({
			cls: 'betternotebook-size-value-badge',
			text: label(this.value),
		});

		// Slider wrap
		const sliderWrap = this.popoverEl.createDiv({
			cls: 'betternotebook-size-slider-wrap',
		});

		const minVal = isEraser ? 4 : isTape ? 10 : 0.5;
		const maxVal = isEraser ? 60 : isTape ? 120 : 15.0;
		const stepVal = whole ? 1 : 0.2;

		const slider = sliderWrap.createEl('input', {
			type: 'range',
		});
		slider.min = String(minVal);
		slider.max = String(maxVal);
		slider.step = String(stepVal);
		slider.value = String(this.value);

		slider.addEventListener('input', () => {
			const num = parseFloat(slider.value);
			this.value = num;
			const newDiameter = diameter(this.value);
			circle.style.width = `${newDiameter}px`;
			circle.style.height = `${newDiameter}px`;
			valueBadge.textContent = label(this.value);
			this.options.onChange(this.value);
		});

		// Quick Presets
		const presetsWrap = this.popoverEl.createDiv({
			cls: 'betternotebook-size-presets',
		});

		const presets = isEraser
			? [8, 16, 26, 40]
			: isTape
				? [20, 36, 60, 90]
				: [1.0, 2.0, 3.5, 6.0];

		presets.forEach((p) => {
			const isActive = Math.abs(this.value - p) < (whole ? 0.5 : 0.15);
			const pBtn = presetsWrap.createEl('button', {
				cls: `betternotebook-size-preset-btn ${isActive ? 'is-active' : ''}`,
				text: whole ? `${p}px` : `${p.toFixed(1)}`,
			});
			pBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.value = p;
				this.options.onChange(p);
				this.render();
			});
		});
	}
}


// ----------------------------------------------------
// 5. Text Popover (defaults for new text boxes)
// ----------------------------------------------------
export interface TextPopoverOptions {
	anchorEl: HTMLElement;
	defaults: TextDefaults;
	onChange: (defaults: TextDefaults) => void;
	onClose: () => void;
}

export class TextPopover extends BaseToolPopover {
	private options: TextPopoverOptions;
	private defaults: TextDefaults;

	constructor(options: TextPopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.options = options;
		this.defaults = { ...options.defaults };
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-text-popover');
		this.render();
	}

	private set(change: Partial<TextDefaults>): void {
		this.defaults = { ...this.defaults, ...change };
		this.options.onChange({ ...this.defaults });
	}

	private label(text: string): void {
		this.popoverEl?.createDiv({ cls: 'betternotebook-lasso-filter-header' }).createSpan({
			cls: 'betternotebook-lasso-section-label',
			text,
		});
	}

	private render(): void {
		const el = this.popoverEl;
		if (!el) return;
		el.empty();
		this.renderHeader(t('popover_text_title'), 'type');

		this.label(t('text_font'));
		const row = el.createDiv({ cls: 'betternotebook-text-defaults-row' });
		const font = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': t('text_font') } });
		for (const f of FONTS) font.createEl('option', { value: f.id, text: fontLabel(f.id) });
		font.value = this.defaults.font;
		font.addEventListener('change', () => this.set({ font: font.value }));

		const size = new SizeCombo(row, {
			label: t('text_size'),
			listLabel: t('text_size_list'),
			apply: (n) => {
				size.setValue(String(n));
				this.set({ size: n });
			},
			revert: () => size.setValue(String(this.defaults.size)),
			done: () => size.input.blur(),
		});
		size.setValue(String(this.defaults.size));

		el.createDiv({ cls: 'betternotebook-lasso-popover-divider' });
		this.label(t('text_design'));
		const grid = el.createDiv({ cls: 'betternotebook-text-presets' });
		for (const p of PRESETS) {
			const btn = grid.createEl('button', {
				cls: `betternotebook-text-preset${this.defaults.preset === p.id ? ' is-active' : ''}`,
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
				this.set({ preset: p.id });
				this.render();
			});
		}
	}
}

// ----------------------------------------------------
// 6. Angle Popover (snapping of lines, corners and turns)
// ----------------------------------------------------
export interface AnglePopoverOptions {
	anchorEl: HTMLElement;
	snap: AngleSnap;
	showAngles: boolean;
	onChange: (snap: AngleSnap, showAngles: boolean) => void;
	onClose: () => void;
}

export class AnglePopover extends BaseToolPopover {
	private snap: AngleSnap;
	private showAngles: boolean;

	constructor(private readonly options: AnglePopoverOptions) {
		super(options.anchorEl, options.onClose);
		this.snap = { ...options.snap };
		this.showAngles = options.showAngles;
	}

	public open(): void {
		if (this.popoverEl) return;
		this.createContainer('is-angle-popover');
		this.render();
	}

	private change(snap: Partial<AngleSnap>, showAngles = this.showAngles): void {
		this.snap = { ...this.snap, ...snap };
		this.showAngles = showAngles;
		this.options.onChange({ ...this.snap }, showAngles);
	}

	private render(): void {
		if (!this.popoverEl) return;
		this.popoverEl.empty();
		this.renderHeader(t('angle_title'), 'magnet');

		this.renderSwitchRow('magnet', t('angle_snap'), this.snap.enabled, () => {
			this.change({ enabled: !this.snap.enabled });
			this.render();
		});

		const label = (text: string) =>
			this.popoverEl!.createDiv({ cls: 'betternotebook-lasso-filter-header' }).createSpan({ cls: 'betternotebook-lasso-section-label', text });

		label(t('angle_step'));
		const steps = this.popoverEl.createDiv({ cls: 'betternotebook-lasso-segmented' });
		for (const step of ANGLE_STEPS) {
			const btn = steps.createEl('button', {
				cls: `betternotebook-lasso-seg-btn ${this.snap.step === step ? 'is-active' : ''}`,
				text: `${step}°`,
			});
			btn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.change({ step });
				this.render();
			});
		}

		label(t('angle_range'));
		const wrap = this.popoverEl.createDiv({ cls: 'betternotebook-size-slider-wrap' });
		const max = Math.floor(maxRangeFor(this.snap.step));
		const slider = wrap.createEl('input', { type: 'range', attr: { 'aria-label': t('angle_range') } });
		slider.min = '1';
		slider.max = String(max);
		slider.step = '1';
		slider.value = String(Math.min(max, this.snap.range));
		const badge = wrap.createDiv({ cls: 'betternotebook-size-value-badge', text: `± ${slider.value}°` });
		slider.addEventListener('input', () => {
			badge.textContent = `± ${slider.value}°`;
			this.change({ range: parseInt(slider.value, 10) });
		});
		this.popoverEl.createDiv({ cls: 'betternotebook-popover-hint' }).createSpan({ text: t('angle_range_hint') });

		this.popoverEl.createDiv({ cls: 'betternotebook-lasso-popover-divider' });
		this.renderSwitchRow('triangle-right', t('angle_show'), this.showAngles, () => {
			this.change({}, !this.showAngles);
			this.render();
		});
	}
}
