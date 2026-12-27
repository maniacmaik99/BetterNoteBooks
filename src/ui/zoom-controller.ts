import { isPalmContact, notePenActivity, penRecentlyActive } from '../engine/palm-rejection';
import { watchTouchEnds } from '../engine/touch-ends';

/** Parts of a page's overlay that follow the finger instead of scrolling the view. */
const DRAGGED_BY_FINGER =
	'.betternotebook-clip-label, .betternotebook-lasso-handle, .betternotebook-lasso-box, .betternotebook-rotate-handle, ' +
	'.betternotebook-image-wrapper.is-unlocked';
/** The handles of a shape follow the finger in stylus-only mode too. */
const ALWAYS_DRAGGED_BY_FINGER = '.betternotebook-shape-handle';

export interface ZoomControllerOptions {
	scrollContainerEl: HTMLElement;
	zoomSizerEl: HTMLElement;
	zoomContentEl: HTMLElement;
	minZoom?: number;
	maxZoom?: number;
	initialZoom?: number;
	onZoomChanged?: (zoom: number) => void;
	onGestureStart?: () => void;
	onGestureEnd?: () => void;
	cancelActiveStrokes?: () => void;
	stylusOnlyMode?: boolean;
	/** Whether study tape hides what was pressed: the page takes the finger there, not the image under it. */
	isUnderTape?: (e: PointerEvent) => boolean;
}

export class ZoomController {
	public zoom = 1.0;
	public readonly minZoom: number;
	public readonly maxZoom: number;
	public stylusOnlyMode = false;

	private scrollContainerEl: HTMLElement;
	private zoomSizerEl: HTMLElement;
	private zoomContentEl: HTMLElement;
	private options: ZoomControllerOptions;

	private isPinching = false;
	private pinchCooldownUntil = 0;

	/** Fingers on the screen that may steer the view (resting hands are left out). */
	private fingers = new Map<number, { x: number; y: number; onPage: boolean }>();
	/** Every touch on the screen, including ignored ones. */
	private touches = new Set<number>();
	/** Set once a resting hand was detected; cleared when all touches are lifted. */
	private handResting = false;
	private panPointerId: number | null = null;
	private pinchStartDistance = 1;
	private pinchStartZoom = 1;
	private lastMidX = 0;
	private lastMidY = 0;

	private wheelDebounceTimer: number | null = null;
	private stopTouchEnds: (() => void) | null = null;

	// Layout measurements, refreshed by updateLayout() and reused while zooming
	private cachedBaseWidth = 0;
	private cachedNaturalHeight = 0;

	constructor(options: ZoomControllerOptions) {
		this.options = options;
		this.scrollContainerEl = options.scrollContainerEl;
		this.zoomSizerEl = options.zoomSizerEl;
		this.zoomContentEl = options.zoomContentEl;
		this.minZoom = options.minZoom ?? 0.25;
		this.maxZoom = options.maxZoom ?? 4.0;
		this.zoom = options.initialZoom ?? 1.0;
		this.stylusOnlyMode = options.stylusOnlyMode ?? false;

		this.attachEvents();
	}

	public setStylusOnlyMode(enabled: boolean): void {
		this.stylusOnlyMode = enabled;
	}

	/** True for a touch that is a resting hand or part of a pinch: it must not draw. */
	public isTouchIgnored(pointerId: number): boolean {
		return !this.fingers.has(pointerId) || this.isPinching;
	}

	/** True while fingers steer the view; a touch must then not draw. */
	public isGestureActive(): boolean {
		return this.isPinching || this.panPointerId !== null || this.wheelDebounceTimer !== null || Date.now() < this.pinchCooldownUntil;
	}

	public setZoom(targetZoom: number, pivotClientX?: number, pivotClientY?: number): void {
		const newZoom = Math.max(this.minZoom, Math.min(this.maxZoom, targetZoom));
		const oldZoom = this.zoom;
		if (Math.abs(newZoom - oldZoom) < 0.0005) return;

		const containerRect = this.scrollContainerEl.getBoundingClientRect();

		// Default pivot to center of scroll container if not specified
		const pX = pivotClientX !== undefined ? pivotClientX : containerRect.left + containerRect.width / 2;
		const pY = pivotClientY !== undefined ? pivotClientY : containerRect.top + containerRect.height / 2;

		const viewX = pX - containerRect.left;
		const viewY = pY - containerRect.top;

		const currentScrollLeft = this.scrollContainerEl.scrollLeft;
		const currentScrollTop = this.scrollContainerEl.scrollTop;

		const sizerX = currentScrollLeft + viewX;
		const sizerY = currentScrollTop + viewY;

		const oldContentLeft = parseFloat(this.zoomContentEl.style.left) || 0;
		const oldContentTop = parseFloat(this.zoomContentEl.style.top) || 0;

		// Unscaled content coordinates under cursor
		const unscaledX = (sizerX - oldContentLeft) / oldZoom;
		const unscaledY = (sizerY - oldContentTop) / oldZoom;

		this.zoom = newZoom;
		this.applyLayout();

		const newContentLeft = parseFloat(this.zoomContentEl.style.left) || 0;
		const newContentTop = parseFloat(this.zoomContentEl.style.top) || 0;

		const newSizerX = newContentLeft + unscaledX * newZoom;
		const newSizerY = newContentTop + unscaledY * newZoom;

		this.scrollContainerEl.scrollLeft = Math.max(0, newSizerX - viewX);
		this.scrollContainerEl.scrollTop = Math.max(0, newSizerY - viewY);

		this.options.onZoomChanged?.(this.zoom);
	}

	public resetZoom(): void {
		this.setZoom(1.0);
		this.options.onGestureEnd?.();
	}

	public zoomIn(): void {
		this.setZoom(this.zoom * 1.25);
		this.options.onGestureEnd?.();
	}

	public zoomOut(): void {
		this.setZoom(this.zoom / 1.25);
		this.options.onGestureEnd?.();
	}

	/** Re-measures the pages (call after pages were added, removed or resized). */
	public updateLayout(maxPageWidth?: number): void {
		if (!this.scrollContainerEl || !this.zoomSizerEl || !this.zoomContentEl) return;

		let baseW = maxPageWidth || 0;
		if (!baseW) {
			const pageEls = this.zoomContentEl.querySelectorAll<HTMLElement>('.betternotebook-page');
			pageEls.forEach((el) => {
				const w = el.offsetWidth || parseFloat(el.style.width) || 0;
				if (w > baseW) baseW = w;
			});
		}
		this.cachedBaseWidth = baseW || 794; // A4 fallback
		this.cachedNaturalHeight = this.zoomContentEl.scrollHeight || 1123;
		this.applyLayout();
	}

	/** Applies the current zoom using cached measurements (no forced page layout). */
	private applyLayout(): void {
		if (!this.cachedBaseWidth) {
			this.updateLayout();
			return;
		}
		const viewportW = this.scrollContainerEl.clientWidth;
		const viewportH = this.scrollContainerEl.clientHeight;
		const baseW = this.cachedBaseWidth;

		const scaledW = baseW * this.zoom;
		const paddingX = 32;
		const paddingY = 40;
		const scaledH = this.cachedNaturalHeight * this.zoom;

		const sizerW = Math.max(viewportW, Math.round(scaledW + paddingX * 2));
		const sizerH = Math.max(viewportH, Math.round(scaledH + paddingY * 2 + 60));

		this.zoomSizerEl.style.width = `${sizerW}px`;
		this.zoomSizerEl.style.height = `${sizerH}px`;

		const left = Math.max(paddingX, Math.round((sizerW - scaledW) / 2));
		this.zoomContentEl.style.left = `${left}px`;
		this.zoomContentEl.style.top = `${paddingY}px`;
		this.zoomContentEl.style.transform = `scale(${this.zoom})`;
		// Menus and handles on a page undo the zoom with this factor, so they
		// keep the same size on screen at every zoom level
		this.zoomContentEl.style.setProperty('--bnb-ui-scale', String(1 / this.zoom));
	}

	private attachEvents(): void {
		// Touchpad pinch (reported as Ctrl + wheel) or Ctrl + mouse wheel
		this.scrollContainerEl.addEventListener('wheel', this.onWheel, { passive: false });
		// Finger gestures use pointer events only: every platform reports touches that way
		this.scrollContainerEl.addEventListener('pointerdown', this.onPointerDown, { capture: true });
		this.scrollContainerEl.addEventListener('pointermove', this.onPointerMove, { capture: true });
		// A finger may be lifted outside the page (over the radial menu, a popover): listen window-wide
		this.stopTouchEnds = watchTouchEnds(this.scrollContainerEl.ownerDocument?.defaultView ?? window, this.onTouchEnd);
	}

	private onWheel = (e: WheelEvent): void => {
		if (e.ctrlKey) {
			e.preventDefault();
			e.stopPropagation();

			// Exponential scale factor for buttery-smooth trackpad pinch
			const delta = -e.deltaY * 0.007;
			const factor = Math.exp(delta);

			// Mark the gesture as running before zooming, so pages are only
			// re-rendered at the new resolution once the wheel/pinch stops
			if (this.wheelDebounceTimer !== null) {
				window.clearTimeout(this.wheelDebounceTimer);
			}
			this.wheelDebounceTimer = window.setTimeout(() => {
				this.wheelDebounceTimer = null;
				this.options.onGestureEnd?.();
			}, 250);

			this.setZoom(this.zoom * factor, e.clientX, e.clientY);
		}
	};

	private onPointerDown = (e: PointerEvent): void => {
		if (e.pointerType === 'pen') {
			notePenActivity(e.timeStamp);
			// The pen takes over: stop any finger gesture
			this.endGesture();
			// The pause after a pinch is for the fingers: the pen writes at once
			this.pinchCooldownUntil = 0;
			this.fingers.clear();
			this.panPointerId = null;
			return;
		}
		if (e.pointerType !== 'touch') return;
		this.touches.add(e.pointerId);

		if (isPalmContact(e) || penRecentlyActive(e.timeStamp) || this.fingers.size >= 2 || this.handResting) {
			this.handResting = true;
			this.endGesture();
			this.fingers.clear();
			this.panPointerId = null;
			return;
		}

		const onPage = (e.target as HTMLElement | null)?.closest?.('.betternotebook-canvas') != null || (this.options.isUnderTape?.(e) ?? false);
		// A text box being edited, its handles and its bar keep the finger (select text, drag handles)
		const onText = (e.target as HTMLElement | null)?.closest?.('.betternotebook-text-overlay') != null;
		// Frames, boxes and handles the finger may drag. In stylus-only mode it may not: there it scrolls
		const onHandle =
			(e.target as HTMLElement | null)?.closest?.(ALWAYS_DRAGGED_BY_FINGER) != null ||
			(!this.stylusOnlyMode && (e.target as HTMLElement | null)?.closest?.(DRAGGED_BY_FINGER) != null);
		this.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, onPage });

		if (this.fingers.size === 2) {
			this.panPointerId = null;
			this.startPinch();
		} else if (!onText && !onHandle && (this.stylusOnlyMode || !onPage)) {
			// One finger scrolls where it does not draw
			this.panPointerId = e.pointerId;
			this.lastMidX = e.clientX;
			this.lastMidY = e.clientY;
		}
	};

	private onPointerMove = (e: PointerEvent): void => {
		if (e.pointerType === 'pen') {
			notePenActivity(e.timeStamp); // hovering counts: the hand is about to rest
			return;
		}
		const finger = this.fingers.get(e.pointerId);
		if (e.pointerType !== 'touch' || !finger) return;
		finger.x = e.clientX;
		finger.y = e.clientY;

		if (this.isPinching) {
			e.preventDefault();
			const [a, b] = [...this.fingers.values()];
			if (!a || !b) return;
			const distance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
			const midX = (a.x + b.x) / 2;
			const midY = (a.y + b.y) / 2;
			this.setZoom(this.pinchStartZoom * (distance / this.pinchStartDistance), midX, midY);
			this.scrollBy(midX, midY);
		} else if (this.panPointerId === e.pointerId) {
			e.preventDefault();
			this.scrollBy(e.clientX, e.clientY);
		}
	};

	private onTouchEnd = (pointerId: number): void => {
		this.touches.delete(pointerId);
		this.fingers.delete(pointerId);
		if (this.panPointerId === pointerId) this.panPointerId = null;
		if (this.isPinching && this.fingers.size < 2) {
			this.endGesture();
			// The remaining finger must not start drawing or panning
			this.fingers.clear();
		}
		if (this.touches.size === 0) this.handResting = false;
	};

	private startPinch(): void {
		const [a, b] = [...this.fingers.values()];
		if (!a || !b) return;
		this.isPinching = true;
		this.options.cancelActiveStrokes?.();
		this.options.onGestureStart?.();
		this.pinchStartDistance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
		this.pinchStartZoom = this.zoom;
		this.lastMidX = (a.x + b.x) / 2;
		this.lastMidY = (a.y + b.y) / 2;
	}

	private endGesture(): void {
		if (!this.isPinching) return;
		this.isPinching = false;
		this.pinchCooldownUntil = Date.now() + 150;
		this.options.onGestureEnd?.();
	}

	/** Moves the view along with the fingers. */
	private scrollBy(x: number, y: number): void {
		this.scrollContainerEl.scrollLeft -= x - this.lastMidX;
		this.scrollContainerEl.scrollTop -= y - this.lastMidY;
		this.lastMidX = x;
		this.lastMidY = y;
	}

	public destroy(): void {
		if (this.wheelDebounceTimer !== null) {
			window.clearTimeout(this.wheelDebounceTimer);
			this.wheelDebounceTimer = null;
		}
		this.scrollContainerEl.removeEventListener('wheel', this.onWheel);
		this.scrollContainerEl.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
		this.scrollContainerEl.removeEventListener('pointermove', this.onPointerMove, { capture: true });
		this.stopTouchEnds?.();
		this.stopTouchEnds = null;
		this.fingers.clear();
		this.touches.clear();
	}
}
