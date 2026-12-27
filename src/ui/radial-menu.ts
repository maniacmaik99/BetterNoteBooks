import { setIcon } from 'obsidian';
import { DrawingTool } from '../types';
import { isRtl } from '../i18n';

/**
 * Radial ("pie") menu for switching tools and colors without the toolbar.
 *
 * Two ways to use it:
 * - press-drag-release: opened while a pen button / finger is still down; moving
 *   onto an item and lifting selects it (fast, like a marking menu)
 * - tap: lifting without choosing keeps the menu open; tap an item, tap outside
 *   or press Escape to close
 */

export interface RadialToolItem {
	tool: DrawingTool;
	icon: string;
	label: string;
}

export interface RadialMenuOptions {
	clientX: number;
	clientY: number;
	/** Pointer that opened the menu and is still pressed (press-drag-release), or null. */
	pointerId: number | null;
	tools: RadialToolItem[];
	activeTool: DrawingTool;
	colors: string[];
	activeColor: string;
	labels: { undo: string; redo: string; close: string };
	canUndo: () => boolean;
	canRedo: () => boolean;
	onTool: (tool: DrawingTool) => void;
	onColor: (hex: string) => void;
	onUndo: () => void;
	onRedo: () => void;
	onClose?: () => void;
}

interface Segment {
	ring: 0 | 1;
	a0: number; // degrees, 0 = right, clockwise (screen coordinates)
	a1: number;
	label: string;
	icon?: string;
	color?: string;
	isActive: boolean;
	isEnabled: () => boolean;
	/** Undo/redo keep the menu open in tap mode so they can be repeated. */
	keepOpen: boolean;
	run: () => void;
	pathEl?: SVGPathElement;
	iconEl?: HTMLElement;
}

// Geometry (CSS px)
const R_CENTER = 30;
const R_INNER_IN = R_CENTER + 3;
const R_INNER_OUT = 88;
const R_OUTER_IN = R_INNER_OUT + 4;
const R_OUTER_OUT = 126;
const HOVER_GROW = 5;
const EDGE_MARGIN = 10;
/** Movement before a press counts as a drag (selection on release). */
const DRAG_SLOP = 12;
const MAX_COLORS = 12;

export class RadialMenu {
	private opts: RadialMenuOptions;
	private backdropEl: HTMLElement | null = null;
	private menuEl: HTMLElement | null = null;
	private labelEl: HTMLElement | null = null;
	private centerEl: HTMLElement | null = null;
	private segments: Segment[] = [];
	private hovered: Segment | 'center' | null = null;
	private cx = 0;
	private cy = 0;
	private pressPointerId: number | null;
	private pressStart: { x: number; y: number } | null = null;
	private dragged = false;
	private tapDownTarget: Segment | 'center' | 'outside' | null = null;

	constructor(opts: RadialMenuOptions) {
		this.opts = opts;
		this.pressPointerId = opts.pointerId;
		if (opts.pointerId !== null) this.pressStart = { x: opts.clientX, y: opts.clientY };
	}

	public open(): void {
		const doc = activeDocument ?? document;
		const win = doc.defaultView ?? window;

		const size = (R_OUTER_OUT + HOVER_GROW) * 2;
		const half = size / 2;
		this.cx = clamp(this.opts.clientX, half + EDGE_MARGIN, win.innerWidth - half - EDGE_MARGIN);
		this.cy = clamp(this.opts.clientY, half + EDGE_MARGIN, win.innerHeight - half - EDGE_MARGIN - 32);

		this.backdropEl = doc.body.createDiv({
			cls: 'betternotebook-radial-backdrop',
			attr: { dir: isRtl() ? 'rtl' : 'ltr' },
		});
		this.menuEl = this.backdropEl.createDiv({ cls: 'betternotebook-radial' });
		this.menuEl.style.left = `${this.cx - half}px`;
		this.menuEl.style.top = `${this.cy - half}px`;
		this.menuEl.style.width = `${size}px`;
		this.menuEl.style.height = `${size}px`;

		// Listeners first: the full-window backdrop must always be closable
		win.addEventListener('pointermove', this.onPointerMove, true);
		win.addEventListener('pointerup', this.onPointerUp, true);
		win.addEventListener('pointercancel', this.onPointerCancel, true);
		win.addEventListener('keydown', this.onKeyDown, true);
		this.backdropEl.addEventListener('pointerdown', this.onPointerDown);
		this.backdropEl.addEventListener('contextmenu', (e) => e.preventDefault());

		try {
			this.buildSegments();
			this.render(size);
		} catch (err) {
			// Never leave an invisible overlay that swallows all input
			console.error('BetterNoteBooks: radial menu failed to open', err);
			this.close();
		}
	}

	public close(): void {
		if (!this.backdropEl) return;
		const win = this.backdropEl.ownerDocument.defaultView ?? window;
		win.removeEventListener('pointermove', this.onPointerMove, true);
		win.removeEventListener('pointerup', this.onPointerUp, true);
		win.removeEventListener('pointercancel', this.onPointerCancel, true);
		win.removeEventListener('keydown', this.onKeyDown, true);
		this.backdropEl.remove();
		this.backdropEl = null;
		this.menuEl = null;
		this.opts.onClose?.();
	}

	public isOpen(): boolean {
		return this.backdropEl !== null;
	}

	// ----------------------------------------------------
	// Layout
	// ----------------------------------------------------

	private buildSegments(): void {
		const o = this.opts;
		const inner: Omit<Segment, 'ring' | 'a0' | 'a1'>[] = o.tools.map((tool) => ({
			label: tool.label,
			icon: tool.icon,
			isActive: tool.tool === o.activeTool,
			isEnabled: () => true,
			keepOpen: false,
			run: () => o.onTool(tool.tool),
		}));
		inner.push(
			{
				label: o.labels.undo,
				icon: 'undo-2',
				isActive: false,
				isEnabled: o.canUndo,
				keepOpen: true,
				run: o.onUndo,
			},
			{
				label: o.labels.redo,
				icon: 'redo-2',
				isActive: false,
				isEnabled: o.canRedo,
				keepOpen: true,
				run: o.onRedo,
			},
		);

		const colors = o.colors.slice(0, MAX_COLORS);
		const outer: Omit<Segment, 'ring' | 'a0' | 'a1'>[] = colors.map((hex) => ({
			label: hex.toUpperCase(),
			color: hex,
			isActive: hex.toLowerCase() === o.activeColor.toLowerCase(),
			isEnabled: () => true,
			keepOpen: false,
			run: () => o.onColor(hex),
		}));

		this.segments = [...layoutRing(inner, 0), ...layoutRing(outer, 1)];
	}

	private render(size: number): void {
		if (!this.menuEl) return;
		const half = size / 2;
		const svg = this.menuEl.createSvg('svg', {
			cls: 'betternotebook-radial-svg',
			attr: { width: String(size), height: String(size), viewBox: `${-half} ${-half} ${size} ${size}` },
		});

		for (const seg of this.segments) {
			const [rIn, rOut] = seg.ring === 0 ? [R_INNER_IN, R_INNER_OUT] : [R_OUTER_IN, R_OUTER_OUT];
			const path = svg.createSvg('path', {
				// createSvg adds classes one by one: pass a list, never a space-separated string
				cls: ['betternotebook-radial-seg', seg.ring === 0 ? 'is-tool' : 'is-color'],
				attr: { d: sectorPath(seg.a0, seg.a1, rIn, rOut) },
			});
			if (seg.color) path.style.fill = seg.color;
			path.toggleClass('is-active', seg.isActive);
			path.toggleClass('is-disabled', !seg.isEnabled());
			seg.pathEl = path;

			if (seg.icon) {
				const mid = (seg.a0 + seg.a1) / 2;
				const r = (rIn + rOut) / 2;
				const iconEl = this.menuEl.createDiv({ cls: 'betternotebook-radial-icon' });
				iconEl.style.left = `${half + Math.cos(rad(mid)) * r}px`;
				iconEl.style.top = `${half + Math.sin(rad(mid)) * r}px`;
				setIcon(iconEl, seg.icon);
				iconEl.toggleClass('is-active', seg.isActive);
				iconEl.toggleClass('is-disabled', !seg.isEnabled());
				seg.iconEl = iconEl;
			}
		}

		// Active color marker: a small ring inside the active color segment
		const activeColor = this.segments.find((s) => s.ring === 1 && s.isActive);
		if (activeColor) {
			const mid = (activeColor.a0 + activeColor.a1) / 2;
			const r = (R_OUTER_IN + R_OUTER_OUT) / 2;
			svg.createSvg('circle', {
				cls: 'betternotebook-radial-color-mark',
				attr: { cx: String(Math.cos(rad(mid)) * r), cy: String(Math.sin(rad(mid)) * r), r: '4' },
			});
		}

		svg.createSvg('circle', { cls: 'betternotebook-radial-center', attr: { cx: '0', cy: '0', r: String(R_CENTER) } });
		this.centerEl = this.menuEl.createDiv({ cls: 'betternotebook-radial-icon is-center', title: this.opts.labels.close });
		this.centerEl.style.left = `${half}px`;
		this.centerEl.style.top = `${half}px`;
		setIcon(this.centerEl, 'x');

		this.labelEl = this.menuEl.createDiv({ cls: 'betternotebook-radial-label' });
	}

	// ----------------------------------------------------
	// Interaction
	// ----------------------------------------------------

	private hitTest(clientX: number, clientY: number): Segment | 'center' | 'outside' {
		const dx = clientX - this.cx;
		const dy = clientY - this.cy;
		const r = Math.hypot(dx, dy);
		if (r < R_CENTER + 2) return 'center';
		if (r > R_OUTER_OUT + HOVER_GROW + 6) return 'outside';
		const ring = r <= R_INNER_OUT + 2 ? 0 : 1;
		const angle = normDeg(deg(Math.atan2(dy, dx)));
		const seg = this.segments.find((s) => s.ring === ring && angleWithin(angle, s.a0, s.a1));
		return seg ?? 'outside';
	}

	private setHovered(target: Segment | 'center' | 'outside' | null): void {
		const next = target === 'outside' ? null : target;
		if (next === this.hovered) return;
		if (this.hovered && this.hovered !== 'center') this.applyHover(this.hovered, false);
		this.centerEl?.toggleClass('is-hovered', next === 'center');
		this.hovered = next;
		if (next && next !== 'center') this.applyHover(next, true);

		if (this.labelEl) {
			const text = next === 'center' ? this.opts.labels.close : next ? next.label : '';
			this.labelEl.setText(text);
			this.labelEl.toggleClass('is-visible', text !== '');
		}
	}

	private applyHover(seg: Segment, on: boolean): void {
		seg.pathEl?.toggleClass('is-hovered', on);
		seg.iconEl?.toggleClass('is-hovered', on);
		if (seg.pathEl) {
			const [rIn, rOut] = seg.ring === 0 ? [R_INNER_IN, R_INNER_OUT] : [R_OUTER_IN, R_OUTER_OUT];
			// Colors grow outward on hover, so the chosen color is easy to see
			const grow = on && seg.ring === 1 ? HOVER_GROW : 0;
			seg.pathEl.setAttribute('d', sectorPath(seg.a0, seg.a1, rIn, rOut + grow));
		}
	}

	private activate(seg: Segment, fromTap: boolean): void {
		if (!seg.isEnabled()) return;
		seg.run();
		if (fromTap && seg.keepOpen) {
			// Refresh enabled state (e.g. nothing left to undo)
			for (const s of this.segments) {
				s.pathEl?.toggleClass('is-disabled', !s.isEnabled());
				s.iconEl?.toggleClass('is-disabled', !s.isEnabled());
			}
			return;
		}
		this.close();
	}

	private noteDrag(e: PointerEvent): void {
		if (this.pressStart && Math.hypot(e.clientX - this.pressStart.x, e.clientY - this.pressStart.y) > DRAG_SLOP) this.dragged = true;
	}

	private onPointerMove = (e: PointerEvent): void => {
		if (!this.backdropEl) return;
		// Some drivers never send pointerup for a pen button: no buttons held = released
		if (this.pressPointerId !== null && e.pointerId === this.pressPointerId && e.buttons === 0) {
			this.onPointerUp(e);
			return;
		}
		if (this.pressPointerId !== null && e.pointerId === this.pressPointerId && this.pressStart) {
			this.noteDrag(e);
			e.preventDefault();
		}
		this.setHovered(this.hitTest(e.clientX, e.clientY));
	};

	private onPointerUp = (e: PointerEvent): void => {
		if (!this.backdropEl) return;

		// Release of the pointer that opened the menu
		if (this.pressPointerId !== null && e.pointerId === this.pressPointerId) {
			this.pressPointerId = null;
			e.preventDefault();
			e.stopPropagation();
			this.noteDrag(e);
			// Released where it pressed: stay open for tapping. Near an edge the menu is moved inwards,
			// so an item can lie under a finger that never chose it
			if (!this.dragged) return;
			const target = this.hitTest(e.clientX, e.clientY);
			if (target === 'outside') this.close();
			else if (target !== 'center') this.activate(target, false);
			return;
		}

		// Tap mode
		const down = this.tapDownTarget;
		this.tapDownTarget = null;
		if (down === null) return;
		e.preventDefault();
		e.stopPropagation();
		const target = this.hitTest(e.clientX, e.clientY);
		if (down === 'outside' || down === 'center') {
			if (target === down) this.close();
			return;
		}
		if (target === down) this.activate(down, true);
	};

	private onPointerDown = (e: PointerEvent): void => {
		e.preventDefault();
		e.stopPropagation();
		// A new press always means tap mode, even if the opening press never ended
		this.pressPointerId = null;
		this.tapDownTarget = this.hitTest(e.clientX, e.clientY);
		this.setHovered(this.tapDownTarget);
	};

	private onPointerCancel = (e: PointerEvent): void => {
		if (this.pressPointerId !== null && e.pointerId === this.pressPointerId) {
			this.pressPointerId = null;
		}
		this.tapDownTarget = null;
	};

	private onKeyDown = (e: KeyboardEvent): void => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.close();
		}
	};
}

// ----------------------------------------------------
// Geometry helpers
// ----------------------------------------------------

/** Spreads items evenly around a ring, the first one centered at the top. */
function layoutRing(items: Omit<Segment, 'ring' | 'a0' | 'a1'>[], ring: 0 | 1): Segment[] {
	const n = items.length;
	if (n === 0) return [];
	const span = 360 / n;
	const gap = n === 1 ? 0 : ring === 0 ? 1.2 : 1.8;
	return items.map((item, i) => {
		const center = -90 + i * span;
		return { ...item, ring, a0: center - span / 2 + gap, a1: center + span / 2 - gap };
	});
}

function sectorPath(a0: number, a1: number, rIn: number, rOut: number): string {
	if (a1 - a0 >= 359.9) {
		// Full ring (single item)
		return (
			`M ${rOut} 0 A ${rOut} ${rOut} 0 1 1 ${-rOut} 0 A ${rOut} ${rOut} 0 1 1 ${rOut} 0 Z ` +
			`M ${rIn} 0 A ${rIn} ${rIn} 0 1 0 ${-rIn} 0 A ${rIn} ${rIn} 0 1 0 ${rIn} 0 Z`
		);
	}
	const large = a1 - a0 > 180 ? 1 : 0;
	const p = (r: number, a: number) => `${(Math.cos(rad(a)) * r).toFixed(2)} ${(Math.sin(rad(a)) * r).toFixed(2)}`;
	return (
		`M ${p(rOut, a0)} A ${rOut} ${rOut} 0 ${large} 1 ${p(rOut, a1)} ` +
		`L ${p(rIn, a1)} A ${rIn} ${rIn} 0 ${large} 0 ${p(rIn, a0)} Z`
	);
}

function angleWithin(angle: number, a0: number, a1: number): boolean {
	// Segments may straddle -180/180; compare relative to the segment start.
	// Gaps between segments are ignored so the whole ring is selectable.
	const span = a1 - a0;
	const pad = 2;
	const rel = normDeg(angle - (a0 - pad));
	return rel >= 0 && rel <= span + pad * 2;
}

function normDeg(a: number): number {
	return ((a % 360) + 360) % 360;
}

const rad = (d: number): number => (d * Math.PI) / 180;
const deg = (r: number): number => (r * 180) / Math.PI;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
