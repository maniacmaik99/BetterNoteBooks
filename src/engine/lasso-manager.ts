import { Notice, setIcon } from 'obsidian';
import {
	NotebookPage,
	Stroke,
	PageImage,
	PageText,
	PageTape,
	BoundingBox,
	GeometricShape,
	ShapeHandle,
	LassoSelectionMode,
	LassoFilterSettings,
	DEFAULT_LASSO_FILTER,
	DEFAULT_PALETTE_COLORS,
} from '../types';
import { t } from '../i18n';
import {
	isStrokeSelectedByLasso,
	isImageSelectedByLasso,
	doesStrokeMatchFilter,
	doesImageMatchFilter,
	computeCombinedBoundingBox,
	translateSelectedItems,
	scaleSelectedItems,
	duplicateSelectedItems,
	polygonTester,
	withoutItems,
	selectableTexts,
	textCenterInPolygon,
	translateTextBox,
	scaleTextBox,
	rotateTextBox,
	recolorTextBox,
	duplicateTextBoxes,
} from '../utils/lasso-geometry';
import { rotateSelectedItems } from '../utils/lasso-geometry';
import { rotateButtonPoint } from '../utils/rotation';
import { AngleSnap, snapAngle } from '../utils/angle-snap';
import { releaseMissed } from './touch-ends';
import { createRotateButton, placeRotateButton, ROTATE_BUTTON_OFFSET } from './rotate-button';
import { invalidateStrokeCache, unionRect } from './stroke-renderer';
import { cloneStroke, cloneImage } from '../utils/clone';
import { hitTestBox, Layout, layoutText, Measure } from '../text/text-layout';
import { placeBarElement } from '../utils/floating-bar';
import { shareLayout } from '../text/layout-cache';
import { textBoxBounds } from '../text/text-render';
import { copyTapes, moveTape, recolorTape, rotateTape, scaleTape, tapeBody, tapeBox } from '../tape/page-tapes';

/** Pointer travel (page px) up to which a lasso gesture counts as a tap. */
const TAP_SLOP = 8;

/** Rough metrics for when no canvas measure is wired in (tests). */
const approxMeasure: Measure = (text, font) => text.length * Number(/([\d.]+)px/.exec(font)?.[1] ?? 16) * 0.5;

export interface LassoClipboard {
	strokes: Stroke[];
	images: PageImage[];
	/** Missing in clipboards from before text boxes. */
	texts?: PageText[];
	/** Missing in clipboards from before study tape. */
	tapes?: PageTape[];
}

export interface LassoManagerCallbacks {
	/** Redraw a region (CSS px) of the page, or the whole page when omitted. */
	requestRedraw: (rect?: BoundingBox) => void;
	renderImages: () => void;
	/** Show the page's study tape again after it changed. */
	renderTapes?: () => void;
	/** Open/close an undo step; nested calls are merged into one step. */
	beginEdit: () => void;
	endEdit: () => void;
	getColors: () => string[];
	/** Colours offered when only study tape is selected. */
	getTapeColors?: () => string[];
	getCanvasPoint: (e: PointerEvent) => { x: number; y: number };
	/** Layout of a text box with the page's measure and font stack. */
	textLayout?: (t: PageText) => Layout;
	/** The part of the page that is on screen, page px. */
	visibleArea?: () => BoundingBox;
	/** Frames the selected area as an excerpt for a note. */
	embedSelection?: (area: BoundingBox) => void;
	/** A press that must not move the selection (a resting hand, a finger in stylus-only mode). */
	ignores?: (e: PointerEvent) => boolean;
	angleSnap?: () => AngleSnap;
}

export interface ActiveLassoSelection {
	strokes: Stroke[];
	images: PageImage[];
	texts: PageText[];
	tapes: PageTape[];
	bbox: BoundingBox;
}

export class LassoManager {
	// Global clipboard shared across all pages and views
	public static clipboard: LassoClipboard | null = null;

	public static hasClipboardContent(): boolean {
		return LassoManager.clipboardCount() > 0;
	}

	/** Number of items in the clipboard. */
	public static clipboardCount(): number {
		const clip = LassoManager.clipboard;
		return clip ? clip.strokes.length + clip.images.length + (clip.texts?.length ?? 0) + (clip.tapes?.length ?? 0) : 0;
	}

	private pageEl: HTMLElement;
	private page: NotebookPage;
	private callbacks: LassoManagerCallbacks;

	// UI Overlays
	private overlayEl: HTMLElement;
	private svgEl: SVGSVGElement;
	private svgPathEl: SVGPathElement;
	private svgRectEl: SVGRectElement;
	private selectionBoxEl: HTMLElement | null = null;
	private floatingBarEl: HTMLElement | null = null;
	private handlesElMap: Map<string, HTMLElement> = new Map();

	// State
	public isLassoDrawing = false;
	public isDraggingSelection = false;
	public isScalingSelection = false;
	public isRotatingSelection = false;
	private rotateButtonEl: HTMLElement | null = null;
	/** While turning: the pivot, the box at the start and the items as they were. */
	private rotateState: {
		center: { x: number; y: number };
		startBbox: BoundingBox;
		lastBbox: BoundingBox;
		strokes: Stroke[];
		images: PageImage[];
		texts: PageText[];
		tapes: PageTape[];
	} | null = null;
	private lassoPoints: { x: number; y: number }[] = [];
	/** The loop as SVG path, extended with each point. */
	private lassoPath = '';
	private activeSelection: ActiveLassoSelection | null = null;

	// Current view zoom, to keep menus and handles at the same size on screen
	private zoom = 1;

	/** Whether the running drag or scaling has opened its undo step (with the first change). */
	private gestureEditing = false;
	/** Removes the listeners of a running press on the box or a handle. */
	private stopPress: (() => void) | null = null;
	private closeColorPopup: (() => void) | null = null;

	// Drag & Scale temp state
	private dragLastPt: { x: number; y: number } | null = null;
	private scaleState: {
		handleRole: 'tl' | 'tr' | 'br' | 'bl';
		anchor: { x: number; y: number };
		initialBbox: BoundingBox;
		initialWidth: number;
		initialHeight: number;
		/** Where the corner was grabbed; missing = exactly on it. */
		grab?: { x: number; y: number };
	} | null = null;
	private scaleSnapshot: {
		strokes: {
			points: { x: number; y: number; pressure?: number; time?: number }[];
			shape?: GeometricShape;
		}[];
		images: { x: number; y: number; width: number; height: number }[];
		/** The boxes as they were (immutable, so no copies needed). */
		texts: PageText[];
		tapes: PageTape[];
	} | null = null;

	constructor(
		pageEl: HTMLElement,
		page: NotebookPage,
		callbacks: LassoManagerCallbacks,
	) {
		this.pageEl = pageEl;
		this.page = page;
		this.callbacks = callbacks;

		// Main overlay container
		this.overlayEl = this.pageEl.createDiv({
			cls: 'betternotebook-lasso-overlay',
		});

		// SVG layer for drawing loop or rectangle preview
		this.svgEl = this.overlayEl.createSvg('svg', { cls: 'betternotebook-lasso-svg' });
		this.svgPathEl = this.svgEl.createSvg('path', { cls: 'betternotebook-lasso-path' });
		const rect = this.svgEl.createSvg('rect', { cls: 'betternotebook-lasso-rect' });
		this.svgRectEl = rect;
	}

	/** Called by the page when the zoom changes. */
	public setZoom(zoom: number): void {
		this.zoom = Math.max(0.1, zoom);
		this.updateSelectionBoxPosition();
	}

	public destroy(): void {
		this.clearSelection();
		this.overlayEl.remove();
	}

	public hasActiveSelection(): boolean {
		return this.activeSelection !== null;
	}

	public getActiveSelection(): ActiveLassoSelection | null {
		return this.activeSelection;
	}

	private layoutOf(t: PageText): Layout {
		return this.callbacks.textLayout?.(t) ?? layoutText(t, approxMeasure, 'sans-serif');
	}

	/** Combined bounds of strokes, images, text boxes and study tape. */
	private boundsOf(strokes: Stroke[], images: PageImage[], texts: PageText[], tapes: PageTape[], padding = 8): BoundingBox | null {
		const extra = [...texts.map((t) => textBoxBounds(t, this.layoutOf(t))), ...tapes.map(tapeBox)];
		return computeCombinedBoundingBox(strokes, images, padding, extra);
	}

	private selectionBounds(sel: ActiveLassoSelection): BoundingBox | null {
		return this.boundsOf(sel.strokes, sel.images, sel.texts, sel.tapes, 8);
	}

	/**
	 * Puts new versions of the selected boxes on the page in place of the
	 * current ones (boxes are immutable). `next` is in selection order.
	 */
	private replaceSelectedTexts(next: PageText[]): void {
		const sel = this.activeSelection;
		const texts = this.page.texts;
		if (!sel || !texts || sel.texts.length === 0) return;
		sel.texts.forEach((old, i) => {
			const idx = texts.indexOf(old);
			if (idx !== -1) texts[idx] = next[i]!;
		});
		sel.texts = next;
	}

	/** The same for the selected study tape (immutable as well). */
	private replaceSelectedTapes(next: PageTape[]): void {
		const sel = this.activeSelection;
		const tapes = this.page.tapes;
		if (!sel || !tapes || sel.tapes.length === 0) return;
		sel.tapes.forEach((old, i) => {
			const idx = tapes.indexOf(old);
			if (idx !== -1) tapes[idx] = next[i]!;
		});
		sel.tapes = next;
		this.callbacks.renderTapes?.();
	}

	/** Selects the given items and shows the selection UI; false if there is nothing. */
	private selectItems(strokes: Stroke[], images: PageImage[], texts: PageText[], tapes: PageTape[]): boolean {
		const bbox = this.boundsOf(strokes, images, texts, tapes, 8);
		if (!bbox) {
			this.clearSelection();
			return false;
		}
		this.activeSelection = { strokes, images, texts, tapes, bbox };
		this.renderSelectionUI();
		return true;
	}

	/** The unlocked box at a point (the top-most box decides), or null. */
	private textAt(x: number, y: number): PageText | null {
		const texts = this.page.texts;
		if (!texts?.length) return null;
		const hit = hitTestBox(texts, x, y, (t) => this.layoutOf(t));
		return hit && !hit.isLocked ? hit : null;
	}

	/**
	 * Checks if canvas coordinate (x, y) is inside the active selection box.
	 */
	public isPointInsideSelection(x: number, y: number, padding = 4): boolean {
		if (!this.activeSelection) return false;
		const b = this.activeSelection.bbox;
		return (
			x >= b.minX - padding &&
			x <= b.maxX + padding &&
			y >= b.minY - padding &&
			y <= b.maxY + padding
		);
	}

	/**
	 * Checks if coordinate (x, y) hits one of the 4 corner scaling handles.
	 */
	public hitTestCornerHandle(
		x: number,
		y: number,
		hitRadius = 14,
	): 'tl' | 'tr' | 'br' | 'bl' | null {
		if (!this.activeSelection) return null;
		const b = this.activeSelection.bbox;

		const corners: { role: 'tl' | 'tr' | 'br' | 'bl'; x: number; y: number }[] = [
			{ role: 'tl', x: b.minX, y: b.minY },
			{ role: 'tr', x: b.maxX, y: b.minY },
			{ role: 'br', x: b.maxX, y: b.maxY },
			{ role: 'bl', x: b.minX, y: b.maxY },
		];

		// The handles keep their size on screen, so the hit area does too. Inside a tiny
		// selection it leaves the middle free, or the selection could not be moved
		let reach = hitRadius / this.zoom;
		if (this.isPointInsideSelection(x, y, 0)) reach = Math.min(reach, Math.max(b.maxX - b.minX, b.maxY - b.minY) / 3);
		let nearest: 'tl' | 'tr' | 'br' | 'bl' | null = null;
		for (const c of corners) {
			const distance = Math.hypot(x - c.x, y - c.y);
			if (distance > reach) continue;
			reach = distance;
			nearest = c.role;
		}
		return nearest;
	}

	// ----------------------------------------------------
	// Lasso Drawing Phase
	// ----------------------------------------------------

	public startDrawing(x: number, y: number): void {
		this.clearSelection();
		this.isLassoDrawing = true;
		this.lassoPoints = [{ x, y }];
		this.lassoPath = `M ${x} ${y}`;
		this.svgPathEl.classList.remove('is-visible');
		this.svgRectEl.classList.remove('is-visible');
	}

	public cancelDrawing(): void {
		this.svgPathEl.classList.remove('is-visible');
		this.svgRectEl.classList.remove('is-visible');
		this.isLassoDrawing = false;
		this.lassoPoints = [];
	}

	public updateDrawing(x: number, y: number, mode: LassoSelectionMode): void {
		if (!this.isLassoDrawing) return;
		this.lassoPoints.push({ x, y });
		this.lassoPath += ` L ${x} ${y}`;

		if (mode === 'rectangle') {
			if (this.lassoPoints.length >= 2) {
				const start = this.lassoPoints[0]!;
				const minX = Math.min(start.x, x);
				const minY = Math.min(start.y, y);
				const width = Math.abs(x - start.x);
				const height = Math.abs(y - start.y);

				this.svgRectEl.setAttribute('x', `${minX}`);
				this.svgRectEl.setAttribute('y', `${minY}`);
				this.svgRectEl.setAttribute('width', `${width}`);
				this.svgRectEl.setAttribute('height', `${height}`);
				this.svgRectEl.classList.add('is-visible');
				this.svgPathEl.classList.remove('is-visible');
			}
		} else {
			// Freehand
			if (this.lassoPoints.length >= 2) {
				this.svgPathEl.setAttribute('d', this.lassoPath);
				this.svgPathEl.classList.add('is-visible');
				this.svgRectEl.classList.remove('is-visible');
			}
		}
	}

	public finishDrawing(
		mode: LassoSelectionMode,
		filter: LassoFilterSettings = DEFAULT_LASSO_FILTER,
	): boolean {
		this.svgPathEl.classList.remove('is-visible');
		this.svgRectEl.classList.remove('is-visible');
		this.isLassoDrawing = false;

		// A tap on a text box selects just that box
		const start = this.lassoPoints[0];
		if (start && this.lassoPoints.every((p) => Math.hypot(p.x - start.x, p.y - start.y) <= TAP_SLOP)) {
			const hit = this.textAt(start.x, start.y);
			if (hit) {
				this.lassoPoints = [];
				return this.selectItems([], [], [hit], []);
			}
		}

		if (this.lassoPoints.length < 2) {
			this.lassoPoints = [];
			return false;
		}

		let rectBounds: BoundingBox | undefined;
		if (mode === 'rectangle') {
			const start = this.lassoPoints[0]!;
			const end = this.lassoPoints[this.lassoPoints.length - 1]!;
			const minX = Math.min(start.x, end.x);
			const maxX = Math.max(start.x, end.x);
			const minY = Math.min(start.y, end.y);
			const maxY = Math.max(start.y, end.y);

			if (maxX - minX < 8 && maxY - minY < 8) {
				this.lassoPoints = [];
				return false;
			}
			rectBounds = { minX, minY, maxX, maxY };
		} else {
			// Freehand: close loop
			if (this.lassoPoints.length < 3) {
				this.lassoPoints = [];
				return false;
			}
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const p of this.lassoPoints) {
				if (p.x < minX) minX = p.x;
				if (p.y < minY) minY = p.y;
				if (p.x > maxX) maxX = p.x;
				if (p.y > maxY) maxY = p.y;
			}
			rectBounds = { minX, minY, maxX, maxY };
		}

		const inLoop = polygonTester(this.lassoPoints);

		// Filter matching strokes
		const candidateStrokes = this.page.strokes.filter((s) =>
			doesStrokeMatchFilter(s, filter),
		);
		const selectedStrokes = candidateStrokes.filter((s) =>
			isStrokeSelectedByLasso(s, this.lassoPoints, mode, rectBounds, inLoop),
		);

		// Filter matching images
		const candidateImages = this.page.images.filter((img) =>
			doesImageMatchFilter(img, filter),
		);
		const selectedImages = candidateImages.filter((img) =>
			isImageSelectedByLasso(img, this.lassoPoints, mode, rectBounds, inLoop),
		);

		// Text boxes: the centre must lie inside. The filter has no text
		// option, so a filtered lasso (not "all") leaves boxes out.
		const polygon = rectBounds && mode === 'rectangle'
			? [
					{ x: rectBounds.minX, y: rectBounds.minY },
					{ x: rectBounds.maxX, y: rectBounds.minY },
					{ x: rectBounds.maxX, y: rectBounds.maxY },
					{ x: rectBounds.minX, y: rectBounds.maxY },
				]
			: this.lassoPoints;
		const selectedTexts = filter.all || filter.texts !== false
			? selectableTexts(this.page.texts ?? []).filter((t) =>
					textCenterInPolygon(t, this.layoutOf(t), polygon),
				)
			: [];

		// A strip counts like a stroke; what is written on it comes along
		const selectedTapes = filter.all || filter.tapes !== false
			? (this.page.tapes ?? []).filter((t) => isStrokeSelectedByLasso(tapeBody(t), this.lassoPoints, mode, rectBounds, inLoop))
			: [];

		this.lassoPoints = [];

		if (selectedStrokes.length + selectedImages.length + selectedTexts.length + selectedTapes.length === 0) {
			this.clearSelection();
			return false;
		}

		return this.selectItems(selectedStrokes, selectedImages, selectedTexts, selectedTapes);
	}

	// ----------------------------------------------------
	// Drag & Scale Interaction Phase
	// ----------------------------------------------------

	/**
	 * Swaps the selected items on the page for editable copies, so the undo
	 * history keeps the untouched originals (copy-on-write).
	 */
	private detachSelection(): void {
		const sel = this.activeSelection;
		if (!sel) return;
		sel.strokes = sel.strokes.map((s) => {
			const idx = this.page.strokes.indexOf(s);
			if (idx === -1) return s;
			const copy = cloneStroke(s);
			this.page.strokes[idx] = copy;
			return copy;
		});
		sel.images = sel.images.map((img) => {
			const idx = this.page.images.indexOf(img);
			if (idx === -1) return img;
			const copy = cloneImage(img);
			this.page.images[idx] = copy;
			return copy;
		});
	}

	/** Opens the undo step with the first change, so a tap leaves none. */
	private beginGestureEdit(): void {
		if (this.gestureEditing) return;
		this.gestureEditing = true;
		this.callbacks.beginEdit();
		this.detachSelection();
	}

	private endGestureEdit(): void {
		if (!this.gestureEditing) return;
		this.gestureEditing = false;
		this.callbacks.endEdit();
	}

	/** Ends a running drag, scaling or turn; what was changed so far stays as one step. */
	public finishGesture(): void {
		this.stopPress?.();
		this.finishDragging();
		this.finishScaling();
		this.finishRotating();
	}

	public startDragging(x: number, y: number): void {
		if (!this.activeSelection) return;
		this.isDraggingSelection = true;
		this.dragLastPt = { x, y };
		if (this.selectionBoxEl) {
			this.selectionBoxEl.addClass('is-dragging');
		}
	}

	public updateDragging(x: number, y: number): void {
		if (!this.isDraggingSelection || !this.dragLastPt || !this.activeSelection) return;
		const dx = x - this.dragLastPt.x;
		const dy = y - this.dragLastPt.y;
		this.dragLastPt = { x, y };

		if (dx === 0 && dy === 0) return;
		this.beginGestureEdit();

		const before = { ...this.activeSelection.bbox };
		translateSelectedItems(
			this.activeSelection.strokes,
			this.activeSelection.images,
			dx,
			dy,
		);
		this.replaceSelectedTexts(
			this.activeSelection.texts.map((t) => {
				const moved = translateTextBox(t, dx, dy);
				shareLayout(t, moved);
				return moved;
			}),
		);
		this.replaceSelectedTapes(this.activeSelection.tapes.map((t) => moveTape(t, dx, dy)));

		this.activeSelection.bbox.minX += dx;
		this.activeSelection.bbox.maxX += dx;
		this.activeSelection.bbox.minY += dy;
		this.activeSelection.bbox.maxY += dy;
		this.activeSelection.strokes.forEach(invalidateStrokeCache);

		this.updateSelectionBoxPosition();
		this.callbacks.requestRedraw(unionRect(before, this.activeSelection.bbox));
		if (this.activeSelection.images.length > 0) {
			this.callbacks.renderImages();
		}
	}

	public finishDragging(): void {
		if (!this.isDraggingSelection) return;
		this.isDraggingSelection = false;
		this.dragLastPt = null;
		if (this.selectionBoxEl) {
			this.selectionBoxEl.removeClass('is-dragging');
		}
		this.recalculateBoundingBox();
		this.updateSelectionBoxPosition();
		this.endGestureEdit();
	}

	public startScaling(handleRole: 'tl' | 'tr' | 'br' | 'bl', grab?: { x: number; y: number }): void {
		if (!this.activeSelection) return;
		this.isScalingSelection = true;
		const b = this.activeSelection.bbox;

		let anchorX = b.minX;
		let anchorY = b.minY;
		if (handleRole === 'tl') {
			anchorX = b.maxX;
			anchorY = b.maxY;
		} else if (handleRole === 'tr') {
			anchorX = b.minX;
			anchorY = b.maxY;
		} else if (handleRole === 'br') {
			anchorX = b.minX;
			anchorY = b.minY;
		} else if (handleRole === 'bl') {
			anchorX = b.maxX;
			anchorY = b.minY;
		}

		this.scaleState = {
			handleRole,
			anchor: { x: anchorX, y: anchorY },
			initialBbox: { ...b },
			initialWidth: Math.max(10, b.maxX - b.minX),
			initialHeight: Math.max(10, b.maxY - b.minY),
			grab,
		};

		this.scaleSnapshot = {
			strokes: this.activeSelection.strokes.map((s) => ({
				points: s.points.map((p) => ({ ...p })),
				shape: s.shape
					? {
							...s.shape,
							handles: s.shape.handles.map((h) => ({ ...h })),
							center: s.shape.center ? { ...s.shape.center } : undefined,
							arcOffset: s.shape.arcOffset
								? { ...s.shape.arcOffset }
								: undefined,
						}
					: undefined,
			})),
			images: this.activeSelection.images.map((img) => ({
				x: img.x,
				y: img.y,
				width: img.width,
				height: img.height,
			})),
			texts: this.activeSelection.texts.slice(),
			tapes: this.activeSelection.tapes.slice(),
		};
	}

	public updateScaling(x: number, y: number): void {
		if (!this.isScalingSelection || !this.scaleState || !this.activeSelection || !this.scaleSnapshot) return;

		const { anchor, initialWidth, initialHeight, initialBbox: b, handleRole, grab } = this.scaleState;
		if (grab) {
			if (!this.gestureEditing && x === grab.x && y === grab.y) return;
			// A corner taken off its centre does not jump to the pointer
			x += (handleRole === 'tl' || handleRole === 'bl' ? b.minX : b.maxX) - grab.x;
			y += (handleRole === 'tl' || handleRole === 'tr' ? b.minY : b.maxY) - grab.y;
		}
		this.beginGestureEdit();
		const before = { ...this.activeSelection.bbox };
		const currentDistX = Math.abs(x - anchor.x);
		const currentDistY = Math.abs(y - anchor.y);

		const sx = Math.max(0.05, currentDistX / initialWidth);
		const sy = Math.max(0.05, currentDistY / initialHeight);

		// Revert to snapshot before applying absolute scale factor
		for (let i = 0; i < this.activeSelection.strokes.length; i++) {
			const s = this.activeSelection.strokes[i]!;
			const snap = this.scaleSnapshot.strokes[i]!;
			for (let j = 0; j < s.points.length; j++) {
				s.points[j]!.x = snap.points[j]!.x;
				s.points[j]!.y = snap.points[j]!.y;
			}
			if (s.shape && snap.shape) {
				s.shape.handles = snap.shape.handles.map((h: ShapeHandle) => ({ ...h }));
				if (snap.shape.center) s.shape.center = { ...snap.shape.center };
				if (snap.shape.arcOffset) s.shape.arcOffset = { ...snap.shape.arcOffset };
				s.shape.radiusX = snap.shape.radiusX;
				s.shape.radiusY = snap.shape.radiusY;
			}
		}
		for (let i = 0; i < this.activeSelection.images.length; i++) {
			const img = this.activeSelection.images[i]!;
			const snap = this.scaleSnapshot.images[i]!;
			img.x = snap.x;
			img.y = snap.y;
			img.width = snap.width;
			img.height = snap.height;
		}

		// Uniform or directional scale factor relative to anchor
		scaleSelectedItems(
			this.activeSelection.strokes,
			this.activeSelection.images,
			anchor,
			sx,
			sy,
		);
		this.replaceSelectedTexts(this.scaleSnapshot.texts.map((t) => scaleTextBox(t, sx, sy, anchor)));
		this.replaceSelectedTapes(this.scaleSnapshot.tapes.map((t) => scaleTape(t, anchor, sx, sy)));

		// Refresh bounding box
		const newBbox = this.selectionBounds(this.activeSelection);
		if (newBbox) {
			this.activeSelection.bbox = newBbox;
		}
		this.activeSelection.strokes.forEach(invalidateStrokeCache);

		this.updateSelectionBoxPosition();
		this.callbacks.requestRedraw(unionRect(before, this.activeSelection.bbox));
		if (this.activeSelection.images.length > 0) {
			this.callbacks.renderImages();
		}
	}

	private selectionCenter(): { x: number; y: number } {
		const b = this.activeSelection?.bbox ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
		return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
	}

	public startRotating(): boolean {
		if (!this.activeSelection) return false;
		this.callbacks.beginEdit();
		this.detachSelection();
		this.isRotatingSelection = true;
		const b = { ...this.activeSelection.bbox };
		this.rotateState = {
			center: this.selectionCenter(),
			startBbox: b,
			lastBbox: b,
			strokes: this.activeSelection.strokes.map(cloneStroke),
			images: this.activeSelection.images.map(cloneImage),
			texts: this.activeSelection.texts.slice(),
			tapes: this.activeSelection.tapes.slice(),
		};
		this.overlayEl.addClass('is-rotating-selection');
		return true;
	}

	/** Turns the selection by `raw` (radians) from where it started; returns the angle shown. */
	public updateRotating(raw: number): number {
		const st = this.rotateState;
		const sel = this.activeSelection;
		if (!this.isRotatingSelection || !st || !sel) return 0;
		const delta = snapAngle(raw, this.callbacks.angleSnap?.());
		// Start over from the snapshot each time: no drift from many small steps
		sel.strokes.forEach((s, i) => {
			const snap = st.strokes[i]!;
			s.points = snap.points.map((p) => ({ ...p }));
			s.shape = snap.shape ? cloneStroke({ ...snap, points: [] }).shape : undefined;
		});
		sel.images.forEach((img, i) => {
			const snap = st.images[i]!;
			img.x = snap.x;
			img.y = snap.y;
			img.width = snap.width;
			img.height = snap.height;
			img.rotation = snap.rotation;
		});
		rotateSelectedItems(sel.strokes, sel.images, st.center, delta);
		this.replaceSelectedTexts(
			st.texts.map((t) => {
				const turned = rotateTextBox(t, this.layoutOf(t), st.center, delta);
				shareLayout(t, turned);
				return turned;
			}),
		);
		this.replaceSelectedTapes(st.tapes.map((t) => rotateTape(t, st.center, delta)));
		sel.strokes.forEach(invalidateStrokeCache);

		const now = this.selectionBounds(sel) ?? st.lastBbox;
		this.callbacks.requestRedraw(unionRect(st.lastBbox, now));
		st.lastBbox = now;
		if (sel.images.length > 0) this.callbacks.renderImages();

		// The box and its button turn with the selection until release
		this.selectionBoxEl?.style.setProperty('--bnb-sel-rot', `${delta}rad`);
		if (this.rotateButtonEl) {
			const at = rotateButtonPoint(st.center, st.startBbox, delta, ROTATE_BUTTON_OFFSET / this.zoom);
			placeRotateButton(this.rotateButtonEl, at, delta);
		}
		return delta;
	}

	public finishRotating(): void {
		if (!this.isRotatingSelection) return;
		this.isRotatingSelection = false;
		this.rotateState = null;
		this.overlayEl.removeClass('is-rotating-selection');
		this.selectionBoxEl?.style.removeProperty('--bnb-sel-rot');
		this.recalculateBoundingBox();
		this.updateSelectionBoxPosition();
		this.callbacks.endEdit();
	}

	public finishScaling(): void {
		if (!this.isScalingSelection) return;
		this.isScalingSelection = false;
		this.scaleState = null;
		this.scaleSnapshot = null;
		this.recalculateBoundingBox();
		this.updateSelectionBoxPosition();
		this.endGestureEdit();
	}

	private recalculateBoundingBox(): void {
		if (!this.activeSelection) return;
		const newBbox = this.selectionBounds(this.activeSelection);
		if (newBbox) {
			this.activeSelection.bbox = newBbox;
		}
	}

	// ----------------------------------------------------
	// Selection UI Rendering
	// ----------------------------------------------------

	public clearSelection(): void {
		// Never leave an undo step open when the selection goes away mid-gesture
		this.finishGesture();
		this.clearSelectionBoxDOM();
		this.activeSelection = null;
	}

	private renderSelectionUI(): void {
		if (!this.activeSelection) return;
		this.clearSelectionBoxDOM();

		// Selection Box
		this.selectionBoxEl = this.overlayEl.createDiv({
			cls: 'betternotebook-lasso-box',
		});

		this.selectionBoxEl.addEventListener('pointerdown', (e: PointerEvent) => this.onPress(e, null));

		// 4 Corner Handles
		const handleRoles: ('tl' | 'tr' | 'br' | 'bl')[] = ['tl', 'tr', 'br', 'bl'];
		for (const role of handleRoles) {
			const hEl = this.overlayEl.createDiv({
				cls: `betternotebook-lasso-handle role-${role}`,
				attr: { 'data-role': role },
			});
			this.handlesElMap.set(role, hEl);

			hEl.addEventListener('pointerdown', (e: PointerEvent) => this.onPress(e, role));
		}

		// Rotate button, centred above the box
		this.rotateButtonEl = createRotateButton(this.overlayEl, {
			toPage: (e) => this.callbacks.getCanvasPoint(e),
			ignores: (e) => this.callbacks.ignores?.(e) ?? false,
			center: () => this.rotateState?.center ?? this.selectionCenter(),
			begin: () => this.startRotating(),
			turn: (delta) => this.updateRotating(delta),
			end: () => this.finishRotating(),
		});

		// Floating Action Bar
		this.renderFloatingBar();

		// Update positions
		this.updateSelectionBoxPosition();
	}

	/** A press on the box (role null) or on a corner handle drags or scales until this pointer lets go. */
	private onPress(e: PointerEvent, role: 'tl' | 'tr' | 'br' | 'bl' | null): void {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		if (this.callbacks.ignores?.(e)) return;
		e.stopPropagation();
		e.preventDefault();
		if (this.isDraggingSelection || this.isScalingSelection || this.isRotatingSelection) {
			// A second finger or the hand leaves the drag alone; the pen takes over
			if (e.pointerType !== 'pen') return;
			this.finishGesture();
		}

		const el = e.currentTarget as HTMLElement;
		const at = this.callbacks.getCanvasPoint(e);
		// The handles of a tiny selection cover all of it: its middle still moves it
		const inMiddle = this.isPointInsideSelection(at.x, at.y, 0) && !this.hitTestCornerHandle(at.x, at.y, 16);
		if (role && !inMiddle) this.startScaling(role, at);
		else this.startDragging(at.x, at.y);

		try {
			el.setPointerCapture(e.pointerId);
		} catch {
			// Ignore capture error
		}

		const win = this.pageEl.ownerDocument.defaultView ?? window;
		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			if (releaseMissed(ev)) {
				onUp(ev);
				return;
			}
			const p = this.callbacks.getCanvasPoint(ev);
			this.updateDragging(p.x, p.y);
			this.updateScaling(p.x, p.y);
		};
		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			this.stopPress?.();
			try {
				el.releasePointerCapture(ev.pointerId);
			} catch {
				// Ignore release error
			}
			this.finishDragging();
			this.finishScaling();
		};
		this.stopPress?.();
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onUp);
		this.stopPress = () => {
			this.stopPress = null;
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onUp);
		};
	}

	private clearSelectionBoxDOM(): void {
		this.closeColorPopup?.();
		if (this.selectionBoxEl) {
			this.selectionBoxEl.remove();
			this.selectionBoxEl = null;
		}
		if (this.floatingBarEl) {
			this.floatingBarEl.remove();
			this.floatingBarEl = null;
		}
		this.handlesElMap.forEach((el) => el.remove());
		this.handlesElMap.clear();
		this.rotateButtonEl?.remove();
		this.rotateButtonEl = null;
	}

	private updateSelectionBoxPosition(): void {
		if (!this.activeSelection || !this.selectionBoxEl) return;
		const b = this.activeSelection.bbox;
		const width = Math.max(16, b.maxX - b.minX);
		const height = Math.max(16, b.maxY - b.minY);

		this.selectionBoxEl.style.left = `${b.minX}px`;
		this.selectionBoxEl.style.top = `${b.minY}px`;
		this.selectionBoxEl.style.width = `${width}px`;
		this.selectionBoxEl.style.height = `${height}px`;

		// Corner handles positions
		const tl = this.handlesElMap.get('tl');
		if (tl) {
			tl.style.left = `${b.minX - 7}px`;
			tl.style.top = `${b.minY - 7}px`;
		}
		const tr = this.handlesElMap.get('tr');
		if (tr) {
			tr.style.left = `${b.maxX - 7}px`;
			tr.style.top = `${b.minY - 7}px`;
		}
		const br = this.handlesElMap.get('br');
		if (br) {
			br.style.left = `${b.maxX - 7}px`;
			br.style.top = `${b.maxY - 7}px`;
		}
		const bl = this.handlesElMap.get('bl');
		if (bl) {
			bl.style.left = `${b.minX - 7}px`;
			bl.style.top = `${b.maxY - 7}px`;
		}

		// Floating Action Bar position. The bar keeps its size on screen
		// (see --bnb-ui-scale), so its measurements in page px shrink with zoom.
		const ui = 1 / this.zoom;
		if (this.rotateButtonEl) {
			placeRotateButton(this.rotateButtonEl, { x: (b.minX + b.maxX) / 2, y: b.minY - ROTATE_BUTTON_OFFSET * ui }, 0);
		}
		if (this.floatingBarEl) {
			// The rotate button sits between box and bar
			const box = { ...b, minY: b.minY - (this.rotateButtonEl ? 36 : 0) * ui };
			const visible = this.callbacks.visibleArea?.() ?? { minX: 0, minY: 0, maxX: Infinity, maxY: Infinity };
			const p = placeBarElement(this.floatingBarEl, { box, visible, zoom: this.zoom, gap: 12 });
			this.floatingBarEl.toggleClass('is-above', !p.below);
		}
	}

	/** Keeps the bar in view, e.g. after the notebook scrolled. */
	public refreshBar(): void {
		if (this.floatingBarEl) this.updateSelectionBoxPosition();
	}

	private renderFloatingBar(): void {
		if (!this.activeSelection) return;

		this.floatingBarEl = this.overlayEl.createDiv({
			cls: 'betternotebook-lasso-floating-bar',
		});

		// 1. Color Picker Button
		const colorBtn = this.floatingBarEl.createEl('button', {
			cls: 'betternotebook-lasso-action-btn',
			title: t('lasso_change_color'),
		});
		setIcon(colorBtn, 'palette');
		colorBtn.createSpan({ text: t('lasso_change_color') });
		colorBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
		colorBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.openColorPicker(colorBtn);
		});

		// 2. Duplicate Button
		const dupBtn = this.floatingBarEl.createEl('button', {
			cls: 'betternotebook-lasso-action-btn',
			title: t('lasso_duplicate'),
		});
		setIcon(dupBtn, 'copy');
		dupBtn.createSpan({ text: t('lasso_duplicate') });
		dupBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
		dupBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.duplicateSelection();
		});

		// 3. Copy Button (Clipboard)
		const copyBtn = this.floatingBarEl.createEl('button', {
			cls: 'betternotebook-lasso-action-btn',
			title: t('lasso_copy'),
		});
		setIcon(copyBtn, 'clipboard');
		copyBtn.createSpan({ text: t('lasso_copy') });
		copyBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
		copyBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.copySelectionToClipboard();
		});

		// Before "Paste", which comes and goes: this button keeps its place
		if (this.callbacks.embedSelection) {
			const embedBtn = this.floatingBarEl.createEl('button', {
				cls: 'betternotebook-lasso-action-btn',
				title: t('lasso_embed_note'),
			});
			setIcon(embedBtn, 'link');
			embedBtn.createSpan({ text: t('lasso_embed_note') });
			embedBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
			embedBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				const area = this.activeSelection?.bbox;
				if (area) this.callbacks.embedSelection?.({ ...area });
			});
		}

		// 3b. Paste Button (if clipboard has items)
		if (LassoManager.clipboard) {
			const pasteBtn = this.floatingBarEl.createEl('button', {
				cls: 'betternotebook-lasso-action-btn',
				title: t('lasso_paste'),
			});
			setIcon(pasteBtn, 'clipboard-paste');
			pasteBtn.createSpan({ text: t('lasso_paste') });
			pasteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
			pasteBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.pasteClipboard();
			});
		}

		// 4. Delete Button
		const delBtn = this.floatingBarEl.createEl('button', {
			cls: 'betternotebook-lasso-action-btn is-danger',
			title: t('lasso_delete'),
		});
		setIcon(delBtn, 'trash-2');
		delBtn.createSpan({ text: t('lasso_delete') });
		delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
		delBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.deleteSelection();
		});
	}

	// ----------------------------------------------------
	// Action Handlers
	// ----------------------------------------------------

	private openColorPicker(anchorEl: HTMLElement): void {
		if (!this.activeSelection) return;

		// Create quick popup menu of palette colors
		const own = this.onlyTapes() ? this.callbacks.getTapeColors?.() : this.callbacks.getColors?.();
		const colors = own?.length ? own : DEFAULT_PALETTE_COLORS;
		this.closeColorPopup?.();
		const popup = this.overlayEl.createDiv({
			cls: 'betternotebook-lasso-color-popup',
		});

		// The overlay is scaled with the zoom level: convert screen px to page px
		const rect = anchorEl.getBoundingClientRect();
		const overlayRect = this.overlayEl.getBoundingClientRect();
		const zoom = overlayRect.width / (this.overlayEl.offsetWidth || overlayRect.width || 1) || 1;
		popup.style.top = `${(rect.bottom - overlayRect.top + 6) / zoom}px`;
		popup.style.left = `${(rect.left - overlayRect.left) / zoom}px`;

		colors.forEach((color) => {
			const swatch = popup.createEl('button', {
				cls: 'betternotebook-lasso-color-swatch',
			});
			swatch.style.backgroundColor = color;
			swatch.addEventListener('pointerdown', (e) => e.stopPropagation());
			swatch.addEventListener('click', (e) => {
				e.stopPropagation();
				this.applyColorToSelection(color);
				this.closeColorPopup?.();
			});
		});

		// Close popup when tapping outside
		const onOutside = (e: MouseEvent) => {
			if (!popup.contains(e.target as Node)) this.closeColorPopup?.();
		};
		const win = this.pageEl.ownerDocument.defaultView ?? window;
		win.addEventListener('pointerdown', onOutside, true);
		this.closeColorPopup = () => {
			this.closeColorPopup = null;
			popup.remove();
			win.removeEventListener('pointerdown', onOutside, true);
		};
	}

	/** Whether the selection is study tape and nothing else. */
	private onlyTapes(): boolean {
		const sel = this.activeSelection;
		return !!sel && sel.tapes.length > 0 && sel.strokes.length + sel.images.length + sel.texts.length === 0;
	}

	private applyColorToSelection(color: string): void {
		const sel = this.activeSelection;
		// Pictures have no colour
		if (!sel || (sel.strokes.length + sel.texts.length === 0 && !this.onlyTapes())) return;
		this.callbacks.beginEdit();
		this.detachSelection();

		for (const stroke of sel.strokes) {
			stroke.style.color = color;
			if (stroke.shape) {
				if (stroke.shape.hasFill) {
					stroke.shape.fillColor = color;
				}
			}
		}
		this.replaceSelectedTexts(sel.texts.map((t) => recolorTextBox(t, color)));
		// Together with other things the colour is a pen colour: strips keep their own
		if (this.onlyTapes()) this.replaceSelectedTapes(sel.tapes.map((t) => recolorTape(t, color)));

		this.callbacks.requestRedraw(sel.bbox);
		this.callbacks.endEdit();
		new Notice(t('lasso_color_applied'), 1500);
	}

	public duplicateSelection(): void {
		if (!this.activeSelection) return;

		const { duplicatedStrokes, duplicatedImages } = duplicateSelectedItems(
			this.activeSelection.strokes,
			this.activeSelection.images,
			30,
			30,
		);
		const duplicatedTexts = duplicateTextBoxes(this.activeSelection.texts, 30, 30);
		const duplicatedTapes = copyTapes(this.activeSelection.tapes, 30, 30);

		this.callbacks.beginEdit();
		this.page.strokes.push(...duplicatedStrokes);
		this.page.images.push(...duplicatedImages);
		if (duplicatedTexts.length) (this.page.texts ??= []).push(...duplicatedTexts);
		if (duplicatedTapes.length) (this.page.tapes ??= []).push(...duplicatedTapes);
		this.callbacks.endEdit();

		this.callbacks.renderImages();
		if (duplicatedTapes.length) this.callbacks.renderTapes?.();

		// Switch selection to new duplicates
		if (this.selectItems(duplicatedStrokes, duplicatedImages, duplicatedTexts, duplicatedTapes) && this.activeSelection) {
			this.callbacks.requestRedraw(this.activeSelection.bbox);
		}

		new Notice(t('lasso_duplicate'), 1500);
	}

	public copySelectionToClipboard(): void {
		if (!this.activeSelection) return;

		const { duplicatedStrokes, duplicatedImages } = duplicateSelectedItems(
			this.activeSelection.strokes,
			this.activeSelection.images,
			0,
			0,
		);

		LassoManager.clipboard = {
			strokes: duplicatedStrokes,
			images: duplicatedImages,
			texts: duplicateTextBoxes(this.activeSelection.texts, 0, 0),
			tapes: copyTapes(this.activeSelection.tapes),
		};

		const count = LassoManager.clipboardCount();
		new Notice(
			`${count} ${t('lasso_items_copied')}`,
			2500,
		);

		// Re-render floating bar to display "Einfügen" button immediately
		if (this.floatingBarEl) {
			this.floatingBarEl.remove();
			this.floatingBarEl = null;
		}
		this.renderFloatingBar();
		this.updateSelectionBoxPosition();
	}

	public deleteSelection(): void {
		if (!this.activeSelection) return;

		const { strokes, images, texts, tapes } = this.activeSelection;
		const bounds = { ...this.activeSelection.bbox };

		this.callbacks.beginEdit();
		this.page.strokes = withoutItems(this.page.strokes, strokes);
		this.page.images = withoutItems(this.page.images, images);
		if (texts.length && this.page.texts) this.page.texts = withoutItems(this.page.texts, texts);
		if (tapes.length && this.page.tapes) this.page.tapes = withoutItems(this.page.tapes, tapes);
		this.callbacks.endEdit();

		this.clearSelection();
		this.callbacks.renderImages();
		if (tapes.length) this.callbacks.renderTapes?.();
		this.callbacks.requestRedraw(bounds);
		new Notice(t('lasso_deleted_notice'), 1500);
	}

	public pasteClipboard(targetCenter?: { x: number; y: number }): boolean {
		if (!LassoManager.clipboard) {
			return false;
		}

		const clip = LassoManager.clipboard;
		const clipTexts = clip.texts ?? [];
		const clipTapes = clip.tapes ?? [];
		const clipBbox = this.boundsOf(clip.strokes, clip.images, clipTexts, clipTapes, 0);

		let offsetX = 30;
		let offsetY = 30;

		if (targetCenter && clipBbox) {
			const clipCenterX = (clipBbox.minX + clipBbox.maxX) / 2;
			const clipCenterY = (clipBbox.minY + clipBbox.maxY) / 2;
			offsetX = targetCenter.x - clipCenterX;
			offsetY = targetCenter.y - clipCenterY;
		}

		const { duplicatedStrokes, duplicatedImages } = duplicateSelectedItems(
			clip.strokes,
			clip.images,
			offsetX,
			offsetY,
		);
		const duplicatedTexts = duplicateTextBoxes(clipTexts, offsetX, offsetY);
		const duplicatedTapes = copyTapes(clipTapes, offsetX, offsetY);

		this.callbacks.beginEdit();
		this.page.strokes.push(...duplicatedStrokes);
		this.page.images.push(...duplicatedImages);
		if (duplicatedTexts.length) (this.page.texts ??= []).push(...duplicatedTexts);
		if (duplicatedTapes.length) (this.page.tapes ??= []).push(...duplicatedTapes);
		this.callbacks.endEdit();

		this.callbacks.renderImages();
		if (duplicatedTapes.length) this.callbacks.renderTapes?.();

		if (this.selectItems(duplicatedStrokes, duplicatedImages, duplicatedTexts, duplicatedTapes) && this.activeSelection) {
			this.callbacks.requestRedraw(this.activeSelection.bbox);
		}

		const count = duplicatedStrokes.length + duplicatedImages.length + duplicatedTexts.length + duplicatedTapes.length;
		new Notice(`${count} ${t('lasso_pasted_notice')}`, 1500);
		return true;
	}
}
