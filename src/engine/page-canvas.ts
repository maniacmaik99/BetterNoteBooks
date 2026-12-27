import { frontImageOverlaps, splitImageLayers } from '../utils/image-layers';
import { PdfBackgroundSlot } from './pdf-background-slot';
import { canvasMeasure, defaultFontStack, drawTextLayer, textBoxBounds } from '../text/text-render';
import { Measure } from '../text/text-layout';
import { boxLayout, clearLayoutCache } from '../text/layout-cache';
import { defaultTextColor, TextBoxController } from '../text/text-controller';
import { LongPress } from './long-press';
import { releaseMissed, watchTouchEnds } from './touch-ends';
import { dragEllipseHandle, scaleEllipse } from '../utils/ellipse-edit';
import { pageAreaInView, placeFloatingBar } from '../utils/floating-bar';
import {
	drawPlacedImage,
	imageBounds,
	imageCenter,
	pointInImage,
	resizeImageKeepingCorner,
	imageSizeForWidth,
	rotatePoint,
	rotateButtonPoint,
	rotateShapeAbout,
	shapeCenter,
	shapeLocalBox,
	withShapeLocalFrame,
} from '../utils/rotation';
import { isPenButtonAction, mouseRightClick } from './mouse-buttons';
import { createRotateButton, placeRotateButton, ROTATE_BUTTON_OFFSET } from './rotate-button';
import { App, EventRef, Notice, setIcon, Menu } from 'obsidian';
import {
	NotebookPage,
	Stroke,
	StrokeStyle,
	Point,
	PageImage,
	GeometricShape,
	ShapeHandle,
	EraserMode,
	DashStyle,
	BoundingBox,
	RenderQuality,
	DrawingTool,
	PenButtonAction,
	PageClip,
	PageText,
	TextDefaults,
	DEFAULT_TEXT_DEFAULTS,
	DEFAULT_TAPE_COLORS,
	PageTape,
} from '../types';
import {
	computeBoundingBox,
	computeShapeBoundingBox,
	shapeOutlineBox,
	isPointInsideOrNearShape,
	pageDimensions,
} from '../utils/geometry';
import { recognizeShape } from '../utils/shape-recognizer';
import { coveredTapeAt, createTape, eraseOnLayers, tapeAt, tapesTouched, writeOnLayers } from '../tape/page-tapes';
import { ShapeOptionsModal } from '../ui/shape-options-modal';
import { ImageCropModal } from '../ui/image-crop-modal';
import { LassoManager } from './lasso-manager';
import { translateSelectedItems, withoutItems } from '../utils/lasso-geometry';
import { getPageDisplayName, PageSnapshot } from './notebook-engine';
import {
	drawStroke,
	drawGeometricShape,
	drawBackgroundPattern,
	fitToPage,
	rectsIntersect,
	unionRect,
	smoothPoint,
	strokeBoundsPadding,
	invalidateStrokeCache,
} from './stroke-renderer';
import { ClipLayer } from './clip-layer';
import { TapeLayer } from './tape-layer';
import { AngleLabel } from './angle-label';
import { AngleSnap, DEFAULT_ANGLE_SNAP, lineAngle, snapAngle, snapCorner, SnappedPoint, snapLineEnd } from '../utils/angle-snap';
import { isWritingDot, MIN_STRIP, pathLength, straightStrip, TapeTap } from './tape-tap';
import { notePenActivity } from './palm-rejection';
import { cloneStroke, cloneImage } from '../utils/clone';
import { t } from '../i18n';
import { PdfMissingError, pdfSourceFor } from '../pdf/pdf-source';

/** Live ink settings, read on every stroke so settings changes apply immediately. */
export interface InkSettings {
	pressureSensitivity: number;
	smoothing: number;
	shapeRecognition: boolean;
	shapeHoldMs: number;
	renderQuality: RenderQuality;
	/** What the pen's side (barrel) button does while pressed. */
	penBarrelAction?: PenButtonAction;
	/** What the pen's eraser end does. */
	penEraserAction?: PenButtonAction;
	/** Open the radial menu by holding a finger still. */
	radialLongPress?: boolean;
	/** What the right mouse button does on an empty spot of the page. */
	mouseRightAction?: PenButtonAction;
	/** Angles that lines, corners and turns snap to. */
	angleSnap?: AngleSnap;
}

/** How long a finger has to rest before the radial menu opens. */
const RADIAL_LONG_PRESS_MS = 500;
/** Movement (CSS px) that cancels the long press. */
const RADIAL_LONG_PRESS_SLOP = 10;

export interface PageCanvasEvents {
	/** Opens the radial tool menu at a screen point; pointerId allows press-drag-release selection. */
	onOpenRadialMenu?: (clientX: number, clientY: number, pointerId: number | null) => void;
	/** Captures the page content before an edit (for undo). */
	snapshotPage?: () => PageSnapshot | null;
	/** Records the edit since the snapshot as one undo step. */
	commitPageEdit?: (snapshot: PageSnapshot) => boolean | void;
	/** Page content changed: schedule a save. */
	onPageChanged?: (pageId: string) => void;
	/** Text is being typed into an open box: save soon, the page view stays as it is. */
	onTextTyping?: (pageId: string) => void;
	isGestureActive?: () => boolean;
	/** True for a touch that belongs to a resting hand or a gesture. */
	isTouchIgnored?: (pointerId: number) => boolean;
	getCustomColors?: () => string[];
	getInkSettings?: () => InkSettings;
	/** Font, size and design for new text boxes (Text tool options). */
	getTextDefaults?: () => TextDefaults;
	/** Copies the link that shows an excerpt in a note. */
	onCopyClipLink?: (clip: PageClip) => void;
	onRenameClip?: (clip: PageClip, done: (name: string) => void) => void;
	/** Colour and width (page px at zoom 1) of new study tape. */
	getTapeStyle?: () => { color: string; width: number };
	getTapeColors?: () => string[];
	/** Ids of uncovered strips. The view owns it, so it outlives this page object. */
	openTapes?: Set<string>;
}

/**
 * Maximum backing-store pixels per page canvas. Without a GPU every pixel is
 * filled by the CPU, so the canvas resolution is capped instead of growing
 * with zoom × devicePixelRatio (which reached ~14 MP per A4 page before).
 */
const PIXEL_BUDGET: Record<RenderQuality, number> = {
	performance: 2_500_000,
	balanced: 5_000_000,
	quality: 10_000_000,
};

/** How far beside a line its move handle sits, in screen px. */
const MOVE_HANDLE_OFFSET = 30;

const DEFAULT_INK: InkSettings = {
	pressureSensitivity: 1,
	smoothing: 0.35,
	shapeRecognition: true,
	shapeHoldMs: 450,
	renderQuality: 'balanced',
};

type Rect = BoundingBox;

/** The image as drawn, turned included. */
function imageRect(img: PageImage): Rect {
	return imageBounds(img);
}

/** Embedded data, runtime URLs, Obsidian's own vault URLs and plain names: nothing that leaves the device. */
const LOCAL_PICTURE = /^((data|blob|app|capacitor):|https?:\/\/localhost\/_capacitor_file_\/|[^:/\\]+$)/i;

/** How far a pen held after the snap may wander before it changes the size (screen px). */
const SNAP_SLOP = 5;

type XY = { x: number; y: number };

/** Four corners with level and upright sides (in the shape's own frame); not a diamond or trapezoid. */
function isLevelRect(shape: GeometricShape): boolean {
	const c = shape.type === 'rectangle' ? shape.handles.filter((h) => h.role === 'corner') : [];
	if (c.length !== 4) return false;
	const xs = c.map((p) => p.x);
	const ys = c.map((p) => p.y);
	const onEdge = (v: number, all: number[]) => Math.min(v - Math.min(...all), Math.max(...all) - v) < 1;
	return c.every((p) => onEdge(p.x, xs) && onEdge(p.y, ys));
}

/** Direction of a straight line in radians; null for bows and other shapes. */
function lineSlope(shape: GeometricShape): number | null {
	const [start, mid, end] = (['start', 'mid', 'end'] as const).map((role) => shape.handles.find((h) => h.role === role));
	if (shape.type !== 'line' || !start || !end || (mid && !isStraight(start, mid, end))) return null;
	return Math.atan2(end.y - start.y, end.x - start.x);
}

/** Whether a line is drawn straight, see lineShapePoints(). */
function isStraight(a: XY, mid: XY, b: XY): boolean {
	return Math.hypot(mid.x - (a.x + b.x) / 2, mid.y - (a.y + b.y) / 2) < 4;
}

/** Moves one end of a line. The middle goes along: a straight line stays straight, an arc keeps its bend. */
function moveLineEnd(fixed: XY, mid: XY | undefined, end: XY, x: number, y: number): void {
	const ax = end.x - fixed.x;
	const ay = end.y - fixed.y;
	const lenSq = ax * ax + ay * ay;
	const straight = !mid || lenSq < 1 || isStraight(fixed, mid, end);
	end.x = x;
	end.y = y;
	if (!mid) return;
	const bx = x - fixed.x;
	const by = y - fixed.y;
	if (straight) {
		mid.x = fixed.x + bx / 2;
		mid.y = fixed.y + by / 2;
		return;
	}
	// The turn and stretch that takes the old chord to the new one
	const re = (ax * bx + ay * by) / lenSq;
	const im = (ax * by - ay * bx) / lenSq;
	const mx = mid.x - fixed.x;
	const my = mid.y - fixed.y;
	mid.x = fixed.x + mx * re - my * im;
	mid.y = fixed.y + mx * im + my * re;
}


export class PageCanvas {
	public readonly page: NotebookPage;
	public readonly pageEl: HTMLElement;

	public readonly canvas: HTMLCanvasElement;
	public readonly ctx: CanvasRenderingContext2D;
	private pageLabelEl: HTMLElement;
	private imageOverlayEl: HTMLElement;
	private shapeOverlayEl: HTMLElement;
	private shapeLockOverlayEl: HTMLElement;
	private lassoManager: LassoManager;
	private clipLayer: ClipLayer;
	private tapeLayer: TapeLayer;
	private angleLabel: AngleLabel;
	private readonly openTapes: Set<string>;
	private tapeTap = new TapeTap();
	/** The strips the last pen stroke touched: a short press right after it sets a dot. */
	private lastTapeInk: { ids: string[]; time: number } | null = null;
	/** The page before the eraser touched it, for a press that turns out to be a tap. */
	private beforeErase: { strokes: Stroke[]; tapes: PageTape[] | undefined } | null = null;
	private tapeFrame: number | null = null;
	private events: PageCanvasEvents;
	private app?: App;

	// Size & backing store
	public cssWidth = 794;
	public cssHeight = 1123;
	private scale = 1;
	private isVisible = false;
	/** Rendered PDF page under this page (background 'pdf'), and what it shows. */
	private pdfSlot = new PdfBackgroundSlot<HTMLCanvasElement>();
	private pdfError: string | null = null;
	private needsFullRedraw = true;

	// Redraw scheduling (one redraw per animation frame, limited to the dirty region)
	private pendingRect: Rect | null = null;
	private pendingFull = false;
	private redrawFrame: number | null = null;

	// Live layer for the stroke/shape that is being drawn
	private liveCanvas: HTMLCanvasElement | null = null;
	private liveCtx: CanvasRenderingContext2D | null = null;
	private liveDrawnRect: Rect | null = null;
	private liveFrame: number | null = null;

	// Text boxes: the one being edited is shown by the editor, not the canvas
	private editingTextId: string | null = null;
	private textMeasure: Measure | null = null;
	/** Obsidian's text font, read once and again after a theme or font change. */
	private textStackCache: string | null = null;
	private textOverlayEl: HTMLElement;
	private textController: TextBoxController;
	private cssChangeRef: EventRef | null = null;
	private destroyed = false;

	// Undo edit session (nestable)
	private editDepth = 0;
	private editSnapshot: PageSnapshot | null = null;

	// Active drawing state
	private isDrawing = false;
	private isErasing = false;
	private lastErasePoint: { x: number; y: number } | null = null;
	private activePointerId: number | null = null;
	private currentStroke: Stroke | null = null;
	private lastRawPoint: Point | null = null;
	private pointerRect: DOMRect | null = null;

	// Draw-and-hold shape recognition
	private holdTimer: number | null = null;
	private lastMovePoint: { x: number; y: number } | null = null;
	private stopTouchEnds: (() => void) | null = null;
	private snappedShape: GeometricShape | null = null;
	private activeShapeStroke: Stroke | null = null;
	private floatingBarEl: HTMLElement | null = null;
	/** Bar of the image that was long-pressed. */
	private imageBarEl: HTMLElement | null = null;
	private shapeMoveEl: HTMLElement | null = null;
	private shapeRotateButtonEl: HTMLElement | null = null;
	private imageRotateButtonEl: HTMLElement | null = null;
	private imageBarId: string | null = null;
	/** Ends the drag or turn under way (shape handle, image, rotate button) and records it. */
	private endGesture: (() => void) | null = null;
	/** Bounds of strokes that were stored without any. */
	private readonly measuredBounds = new WeakMap<Stroke, Rect>();
	/** The window that got this page's listeners; the page may have moved to another one since. */
	private listeningWin: Window | null = null;
	private snapAnchor: {
		/** Where the pen was when the shape snapped, and whether it has left that spot. */
		x: number;
		y: number;
		moved: boolean;
		/** The pen rests on a corner of a level rectangle: that corner follows it. */
		byCorner: boolean;
		cx: number;
		cy: number;
		d0: number;
		initialHandles: { id: string; x: number; y: number; role: ShapeHandle['role'] }[];
	} | null = null;

	// Hold to paste in lasso mode
	private lassoHoldTimer: number | null = null;
	private lassoHoldStartPoint: { x: number; y: number } | null = null;
	private isLassoHoldTriggered = false;

	// Pen buttons: a tool used only while the button is held, restored afterwards
	private toolOverrideRestore: DrawingTool | null = null;
	private suppressContextMenuUntil = 0;
	// Some systems (e.g. Linux/Wayland compositors) also emit a mouse for the pen and
	// report the side button as a right click of that mouse, not on the pen pointer
	private lastPenSeen: { time: number; x: number; y: number } | null = null;
	private emulatedBarrelHeld = false;
	private emulatedEraserHeld = false;

	// Finger long press → radial menu
	private longPressTimer: number | null = null;
	private longPressStart: { x: number; y: number; pointerId: number } | null = null;
	private activeTouchIds = new Set<number>();

	private currentStyle: StrokeStyle;
	private eraserMode: EraserMode = 'precision';
	private eraserRadius = 16;
	private currentZoom = 1.0;
	private zoomAdaptive = true;
	private stylusOnlyMode = false;
	/** Pointer type of the stroke or erase in progress. */
	private drawingPointerType = '';
	private eraserCursorEl: HTMLElement;
	private imageElements = new Map<string, HTMLImageElement>();

	constructor(
		parentContainer: HTMLElement,
		page: NotebookPage,
		initialStyle: StrokeStyle,
		events: PageCanvasEvents,
		app?: App,
	) {
		this.page = page;
		this.currentStyle = { ...initialStyle };
		this.eraserMode = initialStyle.eraserMode || 'precision';
		this.eraserRadius = initialStyle.eraserRadius || 16;
		this.events = events;
		this.openTapes = events.openTapes ?? new Set();
		this.app = app;

		this.pageEl = parentContainer.createDiv({
			cls: 'betternotebook-page',
			// Obsidian mobile opens its sidebar on a swipe; it leaves out canvases, but not the frames,
			// boxes and handles on top of them
			attr: { 'data-page-id': page.id, 'data-ignore-swipe': 'true' },
		});

		const pageHeader = this.pageEl.createDiv({ cls: 'betternotebook-page-header' });
		this.pageLabelEl = pageHeader.createSpan({ cls: 'betternotebook-page-label' });
		this.updateHeader();

		const dims = pageDimensions(page);
		this.cssWidth = dims.width;
		this.cssHeight = dims.height;
		this.pageEl.style.width = `${this.cssWidth}px`;
		this.pageEl.style.height = `${this.cssHeight}px`;

		this.canvas = this.pageEl.createEl('canvas', { cls: 'betternotebook-canvas' });
		// The page is opaque white, so the canvas needs no alpha channel (cheaper to composite)
		const context = this.canvas.getContext('2d', { alpha: false }) ?? this.canvas.getContext('2d');
		if (!context) {
			throw new Error('Canvas 2D context creation failed');
		}
		this.ctx = context;
		this.applyCssSize(this.canvas);
		// No pixels are allocated until the page scrolls into view
		this.canvas.width = 0;
		this.canvas.height = 0;

		this.imageOverlayEl = this.pageEl.createDiv({ cls: 'betternotebook-image-overlay' });
		this.textOverlayEl = this.pageEl.createDiv({ cls: 'betternotebook-text-overlay' });
		this.shapeOverlayEl = this.pageEl.createDiv({ cls: 'betternotebook-shape-overlay' });
		this.shapeLockOverlayEl = this.pageEl.createDiv({ cls: 'betternotebook-shape-lock-overlay' });
		this.eraserCursorEl = this.pageEl.createDiv({ cls: 'betternotebook-eraser-cursor' });

		this.tapeLayer = new TapeLayer(this.pageEl, this.page, {
			dims: () => ({ width: this.cssWidth, height: this.cssHeight }),
			scale: () => (this.isVisible ? this.scale : 0),
			open: this.openTapes,
			colors: () => this.events.getTapeColors?.() ?? DEFAULT_TAPE_COLORS,
			visibleArea: () => this.visiblePageArea(),
			edit: (change) => {
				this.beginEdit();
				this.page.tapes = change(this.page.tapes ?? []);
				this.endEdit();
				this.tapeLayer.render();
			},
			onCovered: () => this.releaseCovered(),
		});
		this.tapeLayer.render();

		this.attachEvents();
		this.renderImages();
		this.renderShapeLockBadges();

		this.angleLabel = new AngleLabel(this.pageEl);
		this.lassoManager = new LassoManager(this.pageEl, this.page, {
			angleSnap: () => this.angleSnap(),
			requestRedraw: (rect) => this.requestRedraw(rect),
			renderImages: () => this.renderImages(),
			beginEdit: () => this.beginEdit(),
			endEdit: () => this.endEdit(),
			getColors: () => this.events.getCustomColors?.() ?? [],
			getTapeColors: () => this.events.getTapeColors?.() ?? DEFAULT_TAPE_COLORS,
			renderTapes: () => this.tapeLayer.render(),
			getCanvasPoint: (e) => this.getCanvasPoint(e),
			textLayout: (t) => boxLayout(t, this.measureText(), this.textStack()),
			visibleArea: () => this.visiblePageArea(),
			embedSelection: (area) => this.clipLayer.createFrom(area),
			ignores: (e) => this.isFingerForView(e),
		});

		this.clipLayer = new ClipLayer(this.pageEl, this.page, {
			dims: () => ({ width: this.cssWidth, height: this.cssHeight }),
			beginEdit: () => this.beginEdit(),
			endEdit: () => this.endEdit(),
			visibleArea: () => this.visiblePageArea(),
			toPage: (e) => this.getCanvasPoint(e),
			requestRedraw: (rect) => this.requestRedraw(rect),
			renderImages: () => this.renderImages(),
			renderTapes: () => this.tapeLayer.render(),
			layoutOf: (x) => boxLayout(x, this.measureText(), this.textStack()),
			copyLink: (clip) => this.events.onCopyClipLink?.(clip),
			rename: (clip, done) => this.events.onRenameClip?.(clip, done),
			onSelect: () => {
				this.lassoManager.clearSelection();
				this.deselectAllImages();
				if (this.activeShapeStroke) this.clearActiveShape();
			},
			onRemoved: () => new Notice(t('clip_removed'), 5000),
			ignores: (e) => this.isFingerForView(e),
		});
		this.clipLayer.setLassoActive(initialStyle.tool === 'lasso');

		this.textController = new TextBoxController({
			page: () => this.page,
			engine: {
				snapshotPage: () => this.events.snapshotPage?.() ?? null,
				// The view reports whether anything changed; without an answer assume it did
				commitPageEdit: (snap) => this.events.commitPageEdit?.(snap) !== false,
			},
			overlay: this.textOverlayEl,
			toClient: (p) => {
				const r = this.canvas.getBoundingClientRect();
				return {
					x: r.left + (p.x * r.width) / this.cssWidth,
					y: r.top + (p.y * r.height) / this.cssHeight,
				};
			},
			toPage: (clientX, clientY) => this.getCanvasPoint({ clientX, clientY }),
			requestRender: () => this.requestRedraw(null),
			defaults: () => {
				const d = this.events.getTextDefaults?.() ?? DEFAULT_TEXT_DEFAULTS;
				return { ...d, color: defaultTextColor(d.preset, this.currentStyle.color) };
			},
			stylusOnly: () => this.stylusOnlyMode,
			angleSnap: () => this.angleSnap(),
			measure: () => this.measureText(),
			defaultStack: () => this.textStack(),
			setEditingId: (id) => this.setEditingTextId(id),
			onChanged: () => this.events.onPageChanged?.(this.page.id),
			onTyping: () => this.events.onTextTyping?.(this.page.id),
			uiScale: () => 1 / Math.max(0.1, this.currentZoom),
			visibleArea: () => this.visiblePageArea(),
			palette: () => this.events.getCustomColors?.() ?? [],
			app: this.app,
		});
		this.watchFonts();
	}

	/** Text layouts depend on font metrics: redraw when fonts load or the theme font changes. */
	private watchFonts(): void {
		const fonts = this.canvas.ownerDocument?.fonts;
		if (fonts) {
			void fonts.ready.then(() => this.onFontsLoaded());
			fonts.addEventListener('loadingdone', this.onFontsLoaded);
		}
		if (this.app) {
			this.cssChangeRef = this.app.workspace.on('css-change', () => {
				const before = this.textStackCache;
				this.textStackCache = null;
				if (this.page.texts?.length && this.textStack() !== before) this.requestRedraw(null);
			});
		}
	}

	private onFontsLoaded = (): void => {
		if (this.destroyed) return;
		clearLayoutCache();
		if (this.page.texts?.length) this.requestRedraw(null);
	};

	private textStack(): string {
		this.textStackCache ??= defaultFontStack();
		return this.textStackCache;
	}

	// ----------------------------------------------------
	// Settings & state setters
	// ----------------------------------------------------

	private ink(): InkSettings {
		return this.events.getInkSettings?.() ?? DEFAULT_INK;
	}

	private angleSnap(): AngleSnap {
		return this.ink().angleSnap ?? DEFAULT_ANGLE_SNAP;
	}

	private showAngle(p: SnappedPoint): void {
		this.angleLabel.show(p, p.angle, p.snapped, p.y - this.visiblePageArea().minY < 44 / this.zoomFactor());
	}

	/** Lets a straight line that was just recognised snap, and shows its angle. */
	private snapNewLine(shape: GeometricShape, show: boolean): void {
		if (shape.type !== 'line') return;
		const at = (role: ShapeHandle['role']) => shape.handles.find((h) => h.role === role);
		const start = at('start');
		const mid = at('mid');
		const end = at('end');
		if (!start || !end || (mid && !isStraight(start, mid, end))) return;
		const to = snapLineEnd(start, end, this.angleSnap());
		moveLineEnd(start, mid, end, to.x, to.y);
		if (show) this.showAngle(to);
	}

	public setStyle(style: Partial<StrokeStyle>): void {
		this.currentStyle = { ...this.currentStyle, ...style };
		if (style.eraserMode) this.eraserMode = style.eraserMode;
		if (style.eraserRadius) this.eraserRadius = style.eraserRadius;
		if (this.currentStyle.tool !== 'eraser') {
			this.eraserCursorEl.removeClass('is-active');
		}
		if (style.tool && style.tool !== 'lasso') {
			this.lassoManager.clearSelection();
		}
		if (style.tool) {
			this.tapeLayer.hideBar();
			this.clipLayer.setLassoActive(style.tool === 'lasso');
			this.pageEl.toggleClass('is-text-tool', style.tool === 'text');
			if (style.tool !== 'text') this.textController.commit();
		}
	}

	public setZoom(zoom: number): void {
		this.currentZoom = Math.max(0.1, zoom);
		if (this.floatingBarEl) this.updateFloatingBarPosition();
		this.updateImageBarPosition();
		this.lassoManager.setZoom(this.currentZoom);
		this.clipLayer.setZoom(this.currentZoom);
		this.tapeLayer.setZoom(this.currentZoom);
		this.textController.refreshChrome();
		if (!this.events.isGestureActive?.()) {
			this.updateResolution();
		}
	}

	public setZoomAdaptive(enabled: boolean): void {
		this.zoomAdaptive = enabled;
	}

	/** Frames of excerpts: with every tool, or only with the lasso. */
	public setClipsShown(always: boolean): void {
		this.clipLayer.setAlwaysShown(always);
	}

	public flashClip(id: string): void {
		this.clipLayer.flash(id);
	}

	public setStylusOnlyMode(enabled: boolean): void {
		this.stylusOnlyMode = enabled;
	}

	public updateHeader(): void {
		const name = getPageDisplayName(this.page);
		this.pageLabelEl.textContent = `${name}${this.page.group ? ` • ${this.page.group}` : ''}`;
		this.pageLabelEl.title = name;
	}

	public updateDimensions(): void {
		const dims = pageDimensions(this.page);
		this.cssWidth = dims.width;
		this.cssHeight = dims.height;
		this.pageEl.style.width = `${this.cssWidth}px`;
		this.pageEl.style.height = `${this.cssHeight}px`;
		this.applyCssSize(this.canvas);
		if (this.liveCanvas) this.applyCssSize(this.liveCanvas);
		this.clipLayer.render();
		this.needsFullRedraw = true;
		this.updateResolution(true);
	}

	// ----------------------------------------------------
	// Backing store: allocate only while visible, capped resolution
	// ----------------------------------------------------

	private applyCssSize(el: HTMLCanvasElement): void {
		el.style.width = `${this.cssWidth}px`;
		el.style.height = `${this.cssHeight}px`;
	}

	private getDpr(): number {
		return this.canvas.ownerDocument?.defaultView?.devicePixelRatio || 1;
	}

	private targetScale(): number {
		const desired = this.getDpr() * this.currentZoom;
		const budget = PIXEL_BUDGET[this.ink().renderQuality] ?? PIXEL_BUDGET.balanced;
		const maxByBudget = Math.sqrt(budget / (this.cssWidth * this.cssHeight));
		const scale = Math.max(0.5, Math.min(desired, maxByBudget, 4));
		// Round to 1/8 steps so tiny zoom changes do not trigger reallocations
		return Math.round(scale * 8) / 8;
	}

	public setVisibility(visible: boolean): void {
		if (visible === this.isVisible) return;
		this.isVisible = visible;
		if (visible) {
			this.updateResolution(true);
		} else {
			this.cancelRedraw();
			this.releaseBackingStore();
		}
	}

	/** Frees the pixel memory of an off-screen page. */
	private releaseBackingStore(): void {
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.pdfSlot.release();
		this.tapeLayer.render();
		if (this.liveCanvas && !this.isDrawing) {
			this.liveCanvas.remove();
			this.liveCanvas = null;
			this.liveCtx = null;
			this.liveDrawnRect = null;
		}
		this.needsFullRedraw = true;
	}

	/** Re-allocates the canvas if the target resolution changed; redraws if needed. */
	public updateResolution(force = false): void {
		if (!this.isVisible) return;
		const scale = this.targetScale();
		const w = Math.max(1, Math.round(this.cssWidth * scale));
		const h = Math.max(1, Math.round(this.cssHeight * scale));
		if (this.canvas.width !== w || this.canvas.height !== h) {
			this.scale = scale;
			this.canvas.width = w;
			this.canvas.height = h;
			if (this.liveCanvas) {
				this.liveCanvas.width = w;
				this.liveCanvas.height = h;
				this.liveDrawnRect = null;
			}
			this.needsFullRedraw = true;
		}
		this.tapeLayer.render();
		this.ensurePdfPage();
		if (this.needsFullRedraw || force) {
			this.redrawNow(null);
		}
	}

	/**
	 * Requests the PDF page at the current resolution. Only called when the page
	 * becomes visible or the zoom settles: drawing never renders the PDF.
	 */
	private ensurePdfPage(): void {
		const ref = this.page.background === 'pdf' ? this.page.pdf : undefined;
		if (!ref || !this.app || !this.isVisible) return;
		const scale = this.targetScale();
		const key = `${ref.path}#${ref.page}@${scale}`;
		if (!this.pdfSlot.want(key)) return;
		pdfSourceFor(this.app)
			.render(ref, scale)
			.then((canvas) => {
				// Dropped if the page was hidden or zoomed meanwhile
				if (!this.pdfSlot.deliver(key, canvas)) return;
				this.pdfError = null;
				this.requestRedraw(null);
			})
			.catch((err: unknown) => {
				if (!this.pdfSlot.fail(key)) return;
				this.pdfError = err instanceof PdfMissingError ? `${t('pdf_missing')} ${ref.path}` : t('pdf_render_failed');
				this.requestRedraw(null);
			});
	}

	/** Draws the PDF page (or why it is missing) as the paper of this page. */
	private drawPdfBackground(ctx: CanvasRenderingContext2D): void {
		if (this.page.background !== 'pdf') return;
		const bitmap = this.pdfSlot.bitmap?.value;
		if (bitmap && bitmap.width > 0) {
			ctx.drawImage(bitmap, 0, 0, this.cssWidth, this.cssHeight);
		} else if (this.pdfError) {
			ctx.save();
			ctx.fillStyle = '#94a3b8';
			ctx.font = '16px sans-serif';
			ctx.textAlign = 'center';
			ctx.fillText(this.pdfError, this.cssWidth / 2, this.cssHeight / 2, this.cssWidth - 40);
			ctx.restore();
		}
	}

	// ----------------------------------------------------
	// Redraw scheduling
	// ----------------------------------------------------

	private isRestingHand(e: PointerEvent): boolean {
		return e.pointerType === 'touch' && (this.events.isTouchIgnored?.(e.pointerId) ?? false);
	}

	/** A finger that may not move objects: a resting hand, or one that scrolls (stylus-only mode). */
	private isFingerForView(e: PointerEvent): boolean {
		return this.isRestingHand(e) || (this.stylusOnlyMode && e.pointerType === 'touch');
	}

	private win(): Window {
		return this.canvas.ownerDocument?.defaultView ?? window;
	}

	/** Schedules a redraw of `rect` (CSS px) or of the whole page, once per frame. */
	public requestRedraw(rect?: Rect | null): void {
		if (!this.isVisible) {
			this.needsFullRedraw = true;
			return;
		}
		if (rect) {
			this.pendingRect = unionRect(this.pendingRect, rect);
		} else {
			this.pendingFull = true;
		}
		if (this.redrawFrame === null) {
			this.redrawFrame = this.win().requestAnimationFrame(() => {
				this.redrawFrame = null;
				const full = this.pendingFull;
				const r = this.pendingRect;
				this.pendingFull = false;
				this.pendingRect = null;
				this.redrawNow(full ? null : r);
			});
		}
	}

	private cancelRedraw(): void {
		if (this.redrawFrame !== null) {
			this.win().cancelAnimationFrame(this.redrawFrame);
			this.redrawFrame = null;
		}
		this.pendingFull = false;
		this.pendingRect = null;
	}

	/** Toolbar palette colour: the text colour while a box is edited. Returns false when none is. */
	public applyTextColor(hex: string): boolean {
		if (!this.textController.isEditing()) return false;
		this.textController.applyColor(hex);
		return true;
	}

	/** Ends text editing on this page (tool change, undo). */
	public commitText(): void {
		// Undo, redo and closing also end a frame that is being dragged
		this.clipLayer.finishGesture();
		// ... and whatever else is under way: its step must not be recorded over an undone page
		this.endGesture?.();
		this.lassoManager.finishGesture();
		if (this.isErasing) this.cancelCurrentStroke();
		this.textController.commit();
	}

	/** The open box with its typed text when it was changed (kept across a reload from disk). */
	public openTextEdit(): PageText | null {
		return this.textController.openEdit();
	}

	/** Puts the text of an open box into the page before a save; editing goes on. */
	public syncTextForSave(): void {
		this.textController.syncForSave();
	}

	/** Hides the box being edited (null: none) and redraws. */
	public setEditingTextId(id: string | null): void {
		if (this.editingTextId === id) return;
		this.editingTextId = id;
		this.requestRedraw(null);
	}

	private measureText(): Measure {
		this.textMeasure ??= canvasMeasure(this.ctx);
		return this.textMeasure;
	}

	/** Whether a front text box overlaps `rect` (new ink there must be redrawn under it). */
	private frontTextOverlaps(rect: Rect): boolean {
		const texts = this.page.texts;
		if (!texts?.length) return false;
		const measure = this.measureText();
		const stack = this.textStack();
		return texts.some((t) => t.layer === 'front' && rectsIntersect(textBoxBounds(t, boxLayout(t, measure, stack)), rect));
	}

	/** Full redraw (kept for callers outside the canvas, e.g. undo). */
	public redrawAll(): void {
		this.requestRedraw(null);
	}

	/** Redraws images, lock badges and ink after the page content was replaced (undo/redo). */
	/**
	 * The plugin language changed: callout default titles are drawn in it. An
	 * open box is committed, so its bar and header are built anew when reopened.
	 * True when the page has callouts (its thumbnail must be redrawn too).
	 */
	public onLanguageChanged(): boolean {
		this.textController.commit();
		const callouts = !!this.page.texts?.some((t) => t.style.callout);
		if (callouts) this.requestRedraw(null);
		return callouts;
	}

	public refresh(): void {
		this.textController.commit();
		this.clearActiveShape();
		this.lassoManager.clearSelection();
		this.clipLayer.render();
		this.tapeLayer.render();
		this.renderImages();
		this.renderShapeLockBadges();
		this.requestRedraw(null);
	}

	private strokeBounds(stroke: Stroke): Rect {
		if (stroke.bbox) return stroke.bbox;
		// Not kept in the stroke: that would change the file by just looking at it
		let bounds = this.measuredBounds.get(stroke);
		if (!bounds) this.measuredBounds.set(stroke, (bounds = this.measureStroke(stroke)));
		return bounds;
	}

	private measureStroke(stroke: Stroke): Rect {
		return stroke.shape
			? computeShapeBoundingBox(stroke.shape, stroke.style.width)
			: computeBoundingBox(stroke.points, strokeBoundsPadding(stroke.style));
	}

	/** Draws `region` (CSS px) or the whole page immediately. */
	private redrawNow(region: Rect | null): void {
		if (!this.isVisible || this.canvas.width === 0) {
			this.needsFullRedraw = true;
			return;
		}
		if (region === null) {
			this.needsFullRedraw = false;
			this.cancelRedraw();
		}

		const ctx = this.ctx;
		const s = this.scale;
		const pad = 2;
		const r: Rect = region
			? {
					minX: Math.max(0, region.minX - pad),
					minY: Math.max(0, region.minY - pad),
					maxX: Math.min(this.cssWidth, region.maxX + pad),
					maxY: Math.min(this.cssHeight, region.maxY + pad),
				}
			: { minX: 0, minY: 0, maxX: this.cssWidth, maxY: this.cssHeight };
		if (r.maxX <= r.minX || r.maxY <= r.minY) return;

		// Snap to whole device pixels
		const dx = Math.floor(r.minX * s);
		const dy = Math.floor(r.minY * s);
		const dw = Math.min(this.canvas.width, Math.ceil(r.maxX * s)) - dx;
		const dh = Math.min(this.canvas.height, Math.ceil(r.maxY * s)) - dy;
		const area: Rect = { minX: dx / s, minY: dy / s, maxX: (dx + dw) / s, maxY: (dy + dh) / s };

		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		if (region) {
			ctx.beginPath();
			ctx.rect(dx, dy, dw, dh);
			ctx.clip();
		}
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = 'source-over';
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(dx, dy, dw, dh);
		ctx.setTransform(s, 0, 0, s, 0, 0);

		drawBackgroundPattern(ctx, this.page.background, this.cssWidth, this.cssHeight, area);
		this.drawPdfBackground(ctx);

		if (this.page.background === 'image' && this.page.backgroundImage?.src) {
			const el = this.getImageElement(this.page.backgroundImage);
			if (el.complete && el.naturalWidth > 0) {
				const r = fitToPage(el.naturalWidth, el.naturalHeight, this.cssWidth, this.cssHeight);
				ctx.drawImage(el, r.x, r.y, r.width, r.height);
			}
		}

		const layers = splitImageLayers(this.page.images);
		const drawImages = (images: PageImage[]) => {
			for (const img of images) {
				if (!rectsIntersect(imageRect(img), area)) continue;
				const el = this.getImageElement(img);
				if (el.complete && el.naturalWidth > 0) {
					drawPlacedImage(ctx, el, img);
				}
			}
		};
		drawImages(layers.behind);
		const texts = this.page.texts ?? [];
		const stack = texts.length ? this.textStack() : '';
		const skip = this.editingTextId ?? undefined;
		if (texts.length) drawTextLayer(ctx, texts, 'behind', this.measureText(), stack, skip, area);

		// Highlighters are layered underneath pen strokes (GoodNotes behaviour)
		const strokes = this.page.strokes;
		for (let i = 0; i < strokes.length; i++) {
			const st = strokes[i]!;
			if (st.style.tool === 'highlighter' && rectsIntersect(this.strokeBounds(st), area)) {
				drawStroke(ctx, st);
			}
		}
		for (let i = 0; i < strokes.length; i++) {
			const st = strokes[i]!;
			if (st.style.tool !== 'highlighter' && rectsIntersect(this.strokeBounds(st), area)) {
				drawStroke(ctx, st);
			}
		}
		drawImages(layers.front);
		if (texts.length) drawTextLayer(ctx, texts, 'front', this.measureText(), stack, skip, area);
		ctx.restore();
	}

	private getImageElement(img: PageImage): HTMLImageElement {
		let el = this.imageElements.get(img.id);
		if (!el || el.dataset.src !== img.src) {
			const created = new Image();
			created.dataset.src = img.src;
			created.onload = () => {
				if (this.imageElements.get(img.id) === created) {
					this.requestRedraw(img === this.page.backgroundImage ? null : imageRect(img));
				}
			};
			// Any other address (from a crafted notebook) is never asked for
			if (LOCAL_PICTURE.test(img.src)) created.src = img.src;
			this.imageElements.set(img.id, created);
			el = created;
		}
		return el;
	}

	// ----------------------------------------------------
	// Live layer (in-progress stroke / snapped shape)
	// ----------------------------------------------------

	private ensureLiveLayer(): CanvasRenderingContext2D | null {
		if (!this.liveCanvas) {
			const live = createEl('canvas', { cls: 'betternotebook-live-canvas' });
			this.canvas.insertAdjacentElement('afterend', live);
			this.applyCssSize(live);
			this.liveCanvas = live;
			this.liveCtx = live.getContext('2d');
		}
		if (this.liveCanvas.width !== this.canvas.width || this.liveCanvas.height !== this.canvas.height) {
			this.liveCanvas.width = this.canvas.width;
			this.liveCanvas.height = this.canvas.height;
			this.liveDrawnRect = null;
		}
		return this.liveCtx;
	}

	private clearLiveLayer(): void {
		if (this.liveFrame !== null) {
			this.win().cancelAnimationFrame(this.liveFrame);
			this.liveFrame = null;
		}
		const ctx = this.liveCtx;
		if (ctx && this.liveDrawnRect) {
			const s = this.scale;
			const r = this.liveDrawnRect;
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.clearRect(
				Math.floor(r.minX * s) - 2,
				Math.floor(r.minY * s) - 2,
				Math.ceil((r.maxX - r.minX) * s) + 4,
				Math.ceil((r.maxY - r.minY) * s) + 4,
			);
		}
		this.liveDrawnRect = null;
		this.liveCanvas?.removeClass('is-highlighter');
	}

	private scheduleLiveRender(): void {
		if (this.liveFrame !== null) return;
		this.liveFrame = this.win().requestAnimationFrame(() => {
			this.liveFrame = null;
			this.renderLiveNow();
		});
	}

	private renderLiveNow(): void {
		const stroke = this.currentStroke;
		if (!stroke) return;
		const ctx = this.ensureLiveLayer();
		if (!ctx) return;
		this.clearLiveLayer();
		this.liveCanvas?.toggleClass('is-highlighter', stroke.style.tool === 'highlighter');
		// What is being drawn may lie on a strip: show it above
		this.liveCanvas?.toggleClass('is-over-tape', !!this.page.tapes?.length);

		ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
		if (this.snappedShape) {
			drawGeometricShape(ctx, this.snappedShape, stroke.style, true);
			this.liveDrawnRect = computeShapeBoundingBox(this.snappedShape, stroke.style.width + 4);
		} else {
			invalidateStrokeCache(stroke);
			drawStroke(ctx, stroke, true);
			this.liveDrawnRect = computeBoundingBox(stroke.points, strokeBoundsPadding(stroke.style) + 2);
		}
	}

	// ----------------------------------------------------
	// Undo edit sessions
	// ----------------------------------------------------

	/** Starts (or nests into) an edit; the matching endEdit() records one undo step. */
	private beginEdit(): void {
		if (this.editDepth++ === 0) {
			this.editSnapshot = this.events.snapshotPage?.() ?? null;
		}
	}

	private endEdit(): void {
		if (this.editDepth === 0) return;
		this.editDepth--;
		if (this.editDepth > 0) return;
		const snap = this.editSnapshot;
		this.editSnapshot = null;
		if (snap) this.events.commitPageEdit?.(snap);
		this.renderShapeLockBadges();
		this.events.onPageChanged?.(this.page.id);
	}

	/** Replaces `stroke` on the page with an editable copy (history keeps the original). */
	private detachStroke(stroke: Stroke): Stroke {
		const idx = this.page.strokes.indexOf(stroke);
		if (idx === -1) return stroke;
		const copy = cloneStroke(stroke);
		this.page.strokes[idx] = copy;
		if (this.activeShapeStroke === stroke) this.activeShapeStroke = copy;
		return copy;
	}

	private detachImage(img: PageImage): PageImage {
		const idx = this.page.images.indexOf(img);
		if (idx === -1) return img;
		const copy = cloneImage(img);
		this.page.images[idx] = copy;
		return copy;
	}

	private editStroke(stroke: Stroke, mutate: (s: Stroke) => void): Stroke {
		this.beginEdit();
		const before = this.strokeBounds(stroke);
		const live = this.detachStroke(stroke);
		mutate(live);
		live.bbox = this.measureStroke(live);
		invalidateStrokeCache(live);
		this.requestRedraw(unionRect(before, live.bbox));
		this.endEdit();
		return live;
	}

	private editImage(img: PageImage, mutate: (i: PageImage) => void): PageImage {
		this.beginEdit();
		const before = imageRect(img);
		const live = this.detachImage(img);
		mutate(live);
		this.requestRedraw(unionRect(before, imageRect(live)));
		this.endEdit();
		this.renderImages();
		return live;
	}

	// ----------------------------------------------------
	// Events
	// ----------------------------------------------------

	private attachEvents(): void {
		this.canvas.addEventListener('pointerdown', this.onPointerDown);
		this.canvas.addEventListener('pointermove', this.onPointerMove);
		this.canvas.addEventListener('pointerup', this.onPointerUp);
		this.canvas.addEventListener('pointercancel', this.onPointerUp);
		this.canvas.addEventListener('lostpointercapture', this.onPointerUp);
		this.canvas.addEventListener('pointerleave', this.onPointerLeave);
		this.canvas.addEventListener('contextmenu', this.onContextMenu);
		// Images have elements of their own above the canvas, but tape covers them too
		this.pageEl.addEventListener('pointerdown', this.onPressOverImage, true);
		this.pageEl.addEventListener('click', this.onClickOverImage, true);
		this.pageEl.addEventListener('contextmenu', this.onMenuOverImage, true);
		const win = this.win();
		this.listeningWin = win;
		win.addEventListener('blur', this.onWindowBlur);
		// Pen buttons reported via the emulated mouse may be released anywhere
		win.addEventListener('pointerup', this.onMouseButtonUp, true);
		// Count lifted fingers window-wide: a long press opens the radial menu above the page,
		// so that finger is lifted over the menu and the canvas never hears it
		this.stopTouchEnds = watchTouchEnds(win, (id) => this.trackTouchUp(id));
	}

	public destroy(): void {
		// Commit an open text box first; the redraw it requests is cancelled below
		this.textController.destroy();
		this.clearLongPress();
		this.clipLayer.destroy();
		this.tapeTap.cancel();
		if (this.tapeFrame !== null) this.win().cancelAnimationFrame(this.tapeFrame);
		this.stopTouchEnds?.();
		this.stopTouchEnds = null;
		this.clearHoldTimer();
		this.clearLassoHoldTimer();
		this.cancelRedraw();
		this.clearLiveLayer();
		this.safeReleasePointerCapture();
		// Close any open edit so nothing is lost from history
		while (this.editDepth > 0) this.endEdit();
		this.destroyed = true;
		this.canvas.ownerDocument?.fonts?.removeEventListener('loadingdone', this.onFontsLoaded);
		if (this.cssChangeRef) this.app?.workspace.offref(this.cssChangeRef);
		this.lassoManager.destroy();
		this.tapeLayer.destroy();
		this.canvas.removeEventListener('pointerdown', this.onPointerDown);
		this.canvas.removeEventListener('pointermove', this.onPointerMove);
		this.canvas.removeEventListener('pointerup', this.onPointerUp);
		this.canvas.removeEventListener('pointercancel', this.onPointerUp);
		this.canvas.removeEventListener('lostpointercapture', this.onPointerUp);
		this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
		this.canvas.removeEventListener('contextmenu', this.onContextMenu);
		this.listeningWin?.removeEventListener('blur', this.onWindowBlur);
		this.listeningWin?.removeEventListener('pointerup', this.onMouseButtonUp, true);
		this.imageElements.clear();
		this.canvas.width = 0;
		this.canvas.height = 0;
		this.pageEl.remove();
	}

	private getCanvasPoint(e: { clientX: number; clientY: number }, rect?: DOMRect): { x: number; y: number } {
		const r = rect ?? this.canvas.getBoundingClientRect();
		const scaleX = this.cssWidth / (r.width || this.cssWidth);
		const scaleY = this.cssHeight / (r.height || this.cssHeight);
		return {
			x: (e.clientX - r.left) * scaleX,
			y: (e.clientY - r.top) * scaleY,
		};
	}

	private safeReleasePointerCapture(pointerId?: number): void {
		for (const id of [pointerId, this.activePointerId]) {
			if (id === undefined || id === null) continue;
			try {
				if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
			} catch {
				// Ignore release errors
			}
		}
	}

	private capturePointer(e: PointerEvent): void {
		this.activePointerId = e.pointerId;
		try {
			this.canvas.setPointerCapture(e.pointerId);
		} catch {
			// Unsupported pointer capture
		}
	}

	private zoomFactor(): number {
		return this.zoomAdaptive ? Math.max(0.1, this.currentZoom) : 1.0;
	}

	// ----------------------------------------------------
	// Study tape
	// ----------------------------------------------------

	/** Whether a covered strip hides this point. */
	private isCovered(x: number, y: number): boolean {
		return coveredTapeAt(this.page.tapes, this.openTapes, x, y) !== null;
	}

	/** Something was covered: whatever is selected or edited there is let go. */
	private releaseCovered(): void {
		this.textController.commit();
		this.lassoManager.clearSelection();
		this.clearActiveShape();
		this.hideImageBar();
		this.deselectAllImages();
		this.hideAllLockBadges();
	}

	private scheduleTapes(): void {
		this.tapeFrame ??= this.win().requestAnimationFrame(() => {
			this.tapeFrame = null;
			this.tapeLayer.render();
		});
	}

	/** Watches a press on a strip; when it was a tap, what it began is dropped and the strip toggled. */
	private watchTapeTap(e: PointerEvent): void {
		if (e.button !== 0 || !this.page.tapes?.length) return;
		// The mouse a pen emulates repeats the pen's press
		if (e.pointerType === 'mouse' && this.isPenNearby(e)) return;
		const { x, y } = this.getCanvasPoint(e);
		const tape = tapeAt(this.page.tapes, this.openTapes, x, y);
		if (!tape) return;
		const lasso = this.lassoManager;
		if (lasso.hasActiveSelection() && (lasso.hitTestCornerHandle(x, y, 16) || lasso.isPointInsideSelection(x, y))) return;
		const tool = this.currentStyle.tool;
		this.tapeTap.start(this.win(), e, () => {
			if (isWritingDot({ pointerType: e.pointerType, tool, tapeId: tape.id, now: performance.now(), last: this.lastTapeInk })) return;
			this.dropGesture();
			this.tapeLayer.toggle(tape.id);
		});
	}

	/** Ends the current gesture as if it had never begun. */
	private dropGesture(): void {
		const before = this.beforeErase;
		if (this.isErasing && before && (before.strokes !== this.page.strokes || before.tapes !== this.page.tapes)) {
			this.page.strokes = before.strokes;
			if (before.tapes) this.page.tapes = before.tapes;
			this.requestRedraw(null);
			this.tapeLayer.render();
		}
		this.cancelPageGesture();
	}

	/** Lock badges and images that are not locked: elements that lie under the tape. */
	private isUnderTape(target: EventTarget | null): boolean {
		const node = target as Node | null;
		return this.imageOverlayEl.contains(node) || this.shapeLockOverlayEl.contains(node);
	}

	/** A press the page takes instead of the image under it: hidden by a strip, or the start of a new one. */
	public isPagePress(e: PointerEvent): boolean {
		return this.isTapingImage(e) || this.isHiddenPress(e);
	}

	/** The tape tool covers images too. A selected image keeps its handles; in stylus-only mode fingers scroll. */
	private isTapingImage(e: PointerEvent): boolean {
		if (this.currentStyle.tool !== 'tape' || e.button !== 0) return false;
		if (this.stylusOnlyMode && e.pointerType === 'touch') return false;
		const el = (e.target as HTMLElement | null)?.closest?.('.betternotebook-image-wrapper');
		return !!el && this.imageOverlayEl.contains(el) && !el.classList.contains('is-selected');
	}

	/** A press on an image or badge that a covered strip hides: it belongs to the page. */
	private isHiddenPress(e: MouseEvent): boolean {
		if (!this.page.tapes?.length || !this.isUnderTape(e.target)) return false;
		const { x, y } = this.getCanvasPoint(e);
		return this.isCovered(x, y);
	}

	private onPressOverImage = (e: PointerEvent): void => {
		if (this.isPagePress(e)) {
			// The page takes the press and everything that follows, as if the image were not there
			e.stopPropagation();
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				// Unsupported pointer capture
			}
			this.onPointerDown(e);
		} else if (
			(e.target as HTMLElement | null)?.hasClass?.('betternotebook-image-wrapper') &&
			!(e.pointerType === 'touch' && (this.events.isTouchIgnored?.(e.pointerId) ?? false))
		) {
			// On an open strip the image works as always, and a tap covers it again
			this.watchTapeTap(e);
		}
	};

	private onClickOverImage = (e: MouseEvent): void => {
		if (!this.isHiddenPress(e)) return;
		e.stopPropagation();
		e.preventDefault();
	};

	private onMenuOverImage = (e: MouseEvent): void => {
		if (!this.isHiddenPress(e)) return;
		e.stopPropagation();
		this.onContextMenu(e);
	};

	private openTapeBar(tape: PageTape): void {
		this.clearActiveShape();
		this.hideImageBar();
		this.tapeLayer.openBar(tape.id);
	}

	private onPointerDown = (e: PointerEvent): void => {
		this.hideImageBar();
		this.tapeLayer.hideBar();
		if (e.pointerType === 'pen') {
			this.notePen(e);
			this.clearLongPress(); // a finger held while the pen arrives is a resting hand
		}
		if (e.pointerType === 'mouse' && e.button !== 0) {
			if (this.isPenNearby(e) || e.button !== 2) {
				this.onMouseButtonFromPen(e);
				return;
			}
			// A real right click: radial menu, a tool while held, or the context menu (src/engine/mouse-buttons.ts)
			const at = this.getCanvasPoint(e);
			const onSelection = this.lassoManager.hasActiveSelection() && this.lassoManager.isPointInsideSelection(at.x, at.y);
			const target = !onSelection && tapeAt(this.page.tapes, this.openTapes, at.x, at.y)
				? 'tape'
				: this.findImageAt(at.x, at.y)
					? 'image'
					: this.findShapeAt(at.x, at.y, true)
						? 'shape'
						: onSelection
							? 'selection'
							: null;
			const outcome = mouseRightClick(this.ink().mouseRightAction, target);
			if (outcome.kind === 'context-menu') return;
			e.preventDefault();
			if (outcome.kind === 'radial') {
				this.suppressContextMenuUntil = performance.now() + 1000;
				this.events.onOpenRadialMenu?.(e.clientX, e.clientY, null);
				return;
			}
			// Held tool: no context menu until the button is up (Windows sends it on release)
			this.suppressContextMenuUntil = Infinity;
			this.toolOverrideRestore = this.currentStyle.tool;
			this.currentStyle = { ...this.currentStyle, tool: outcome.tool };
		}
		if (e.pointerType === 'touch') {
			// A resting hand neither draws nor opens the menu
			if (this.events.isTouchIgnored?.(e.pointerId) ?? false) {
				this.clearLongPress();
				if (this.drawingPointerType === 'touch') this.cancelPageGesture();
				return;
			}
			this.trackTouchDown(e);
			// Before the check below: in stylus-only mode a single finger already steers the view
			if (this.activeTouchIds.size === 1 && !this.isDrawing && !this.isErasing) this.watchTapeTap(e);
		}
		if (this.events.isGestureActive?.()) return;
		if (this.isDrawing || this.isErasing || this.hasLassoGesture()) {
			// The pen wins over a finger that started drawing (often the side of the hand)
			if (e.pointerType !== 'pen') return;
			// A pen that presses anew was lifted without a report: what it wrote stays
			if (this.isDrawing && this.drawingPointerType === 'pen') this.finishStroke(false);
			this.lassoManager.finishGesture();
			this.cancelPageGesture();
		}
		this.drawingPointerType = e.pointerType;

		// Pen side button / eraser end
		if (e.pointerType === 'pen') {
			const action = this.penButtonAction(e);
			if (action === 'radial') {
				e.preventDefault();
				this.suppressContextMenuUntil = performance.now() + 1000;
				this.events.onOpenRadialMenu?.(e.clientX, e.clientY, e.pointerId);
				return;
			}
			if (action) {
				// Barrel presses often also fire a contextmenu event
				this.suppressContextMenuUntil = performance.now() + 1000;
				this.toolOverrideRestore = this.currentStyle.tool;
				this.currentStyle = { ...this.currentStyle, tool: action };
			}
		}
		if (e.pointerType !== 'touch' && this.toolOverrideRestore === null) this.watchTapeTap(e);

		this.updateResolution();

		const { x, y } = this.getCanvasPoint(e);
		this.lastMovePoint = { x, y };
		if (this.clipLayer.hasSelection()) this.clipLayer.select(null);

		// Any other tool ends text editing
		if (this.currentStyle.tool !== 'text' && this.textController.isEditing()) this.textController.commit();

		// 0. Active lasso selection: scale/drag or dismiss
		if (this.lassoManager.hasActiveSelection()) {
			const cornerRole = this.lassoManager.hitTestCornerHandle(x, y, 16);
			if (cornerRole) {
				this.lassoManager.startScaling(cornerRole, { x, y });
				this.capturePointer(e);
				return;
			}
			if (this.lassoManager.isPointInsideSelection(x, y)) {
				this.lassoManager.startDragging(x, y);
				this.capturePointer(e);
				return;
			}
			this.lassoManager.clearSelection();
			if (e.pointerType === 'touch' && this.currentStyle.tool !== 'lasso') return;
		}

		// 0a. Text tool: create, open and commit text boxes. The mouse a pen
		// emulates at the same spot repeats the pen's press: ignore it.
		if (this.currentStyle.tool === 'text') {
			if (e.pointerType === 'mouse' && this.isPenNearby(e)) return;
			this.deselectAllImages();
			if (this.activeShapeStroke) this.clearActiveShape();
			// Text boxes always lie under the tape: nothing to open or create on a covered strip
			if (this.isCovered(x, y)) this.textController.commit();
			else this.textController.pointerDown(e, { x, y });
			return;
		}

		// 0b. Lasso tool
		if (this.currentStyle.tool === 'lasso') {
			if (this.stylusOnlyMode && e.pointerType === 'touch') return;
			this.deselectAllImages();
			if (this.activeShapeStroke) this.clearActiveShape();
			this.capturePointer(e);
			this.lassoManager.startDrawing(x, y);

			if (LassoManager.hasClipboardContent()) {
				this.clearLassoHoldTimer();
				this.lassoHoldStartPoint = { x, y };
				this.isLassoHoldTriggered = false;
				const clientX = e.clientX;
				const clientY = e.clientY;
				this.lassoHoldTimer = this.win().setTimeout(() => {
					this.triggerLassoHoldPaste(x, y, clientX, clientY);
				}, 420);
			}
			return;
		}

		// 1. Tapping outside the selected shape dismisses it
		if (this.activeShapeStroke && !isPointInsideOrNearShape(this.activeShapeStroke, x, y, 16)) {
			this.clearActiveShape();
			// A finger on empty space only deselects; on another shape it selects that one (step 2)
			if (e.pointerType === 'touch' && !this.findShapeAt(x, y, false)) return;
		}

		// 2. Tap on an unlocked shape (finger, mouse or shape tool) selects it
		const canSelectShape =
			this.currentStyle.tool !== 'tape' &&
			(e.pointerType === 'touch' || e.pointerType === 'mouse' || this.currentStyle.tool === 'shape');
		if (canSelectShape) {
			const hitShape = this.findShapeAt(x, y, false);
			if (hitShape) {
				if (this.activeShapeStroke?.id === hitShape.id) {
					this.openShapeOptions(hitShape);
				} else {
					this.showShapeHandles(hitShape);
				}
				return;
			}
		}

		// 3. Palm rejection: in stylus-only mode fingers never draw
		if (this.stylusOnlyMode && e.pointerType === 'touch') return;

		this.deselectAllImages();
		if (this.activeShapeStroke) this.clearActiveShape();

		this.capturePointer(e);
		this.pointerRect = this.canvas.getBoundingClientRect();
		this.snappedShape = null;

		if (this.currentStyle.tool === 'eraser') {
			this.isErasing = true;
			this.beginEdit();
			this.beforeErase = { strokes: this.page.strokes, tapes: this.page.tapes };
			this.lastErasePoint = null;
			this.eraseAlong(x, y);
			return;
		}

		// Pen / highlighter / shape / tape
		this.isDrawing = true;
		if (this.currentStyle.tool === 'tape') {
			this.startStrip(e, x, y);
			return;
		}
		const isHighlighter = this.currentStyle.tool === 'highlighter';
		const zoom = this.zoomFactor();
		const baseWidth =
			(isHighlighter ? Math.max(18, this.currentStyle.width * 5.5) : this.currentStyle.width) / zoom;
		const ink = this.ink();
		const usePressure =
			this.currentStyle.tool === 'pen' && e.pointerType === 'pen' && ink.pressureSensitivity > 0;

		const firstPoint: Point = { x, y, pressure: e.pressure, time: e.timeStamp };
		this.lastRawPoint = firstPoint;
		this.currentStroke = {
			id: `stroke_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
			points: [firstPoint],
			style: {
				...this.currentStyle,
				width: baseWidth,
				smoothing: ink.smoothing,
				pressureSensitivity: usePressure ? ink.pressureSensitivity : undefined,
			},
		};
		this.renderLiveNow();

		if (this.holdRecognitionEnabled(ink)) {
			this.startHoldTimer();
		}
	};

	/** A new strip of tape: drawn like the highlighter, but opaque and in its own colour and width. */
	private startStrip(e: PointerEvent, x: number, y: number): void {
		const style = this.events.getTapeStyle?.() ?? { color: DEFAULT_TAPE_COLORS[0]!, width: 36 };
		const ink = this.ink();
		const first: Point = { x, y, pressure: e.pressure, time: e.timeStamp };
		this.lastRawPoint = first;
		this.currentStroke = {
			id: 'tape',
			points: [first],
			style: { color: style.color, width: style.width / this.zoomFactor(), tool: 'tape', smoothing: ink.smoothing, opacity: 1, dashStyle: 'solid' },
		};
		this.renderLiveNow();
		if (this.holdRecognitionEnabled(ink)) this.startHoldTimer();
	}

	private finishStrip(stroke: Stroke): void {
		const shape = this.snappedShape;
		this.snappedShape = null;
		this.snapAnchor = null;
		const ends = shape?.handles.filter((h) => h.role !== 'mid').map((h) => ({ x: h.x, y: h.y, pressure: 0.5, time: 0 }));
		const points = ends ?? stroke.points;
		if (pathLength(points) >= MIN_STRIP / this.zoomFactor()) {
			this.beginEdit();
			this.page.tapes = [...(this.page.tapes ?? []), createTape(points, stroke.style.width, stroke.style.color)];
			this.endEdit();
			this.tapeLayer.render();
		}
		this.clearLiveLayer();
	}

	/** Maps a pressed pen button to the configured action (null = normal drawing). */
	private penButtonAction(e: PointerEvent): Exclude<PenButtonAction, 'none'> | null {
		const ink = this.ink();
		let action: PenButtonAction | undefined;
		// Pointer Events spec: eraser = button 5 / buttons bit 32, side button = button 2 / bit 2.
		// Fallback: the same buttons reported on the compositor's emulated mouse.
		if (e.button === 5 || (e.buttons & 32) !== 0 || this.emulatedEraserHeld) {
			action = isPenButtonAction(ink.penEraserAction) ? ink.penEraserAction : 'eraser';
		} else if (e.button === 2 || (e.buttons & 2) !== 0 || this.emulatedBarrelHeld) {
			action = isPenButtonAction(ink.penBarrelAction) ? ink.penBarrelAction : 'radial';
		}
		return action && action !== 'none' ? action : null;
	}

	private notePen(e: PointerEvent): void {
		notePenActivity(e.timeStamp);
		this.lastPenSeen = { time: performance.now(), x: e.clientX, y: e.clientY };
	}

	/** True if a pen was hovering/touching right here a moment ago. */
	private isPenNearby(e: MouseEvent): boolean {
		const pen = this.lastPenSeen;
		if (!pen || performance.now() - pen.time > 300) return false;
		return Math.hypot(e.clientX - pen.x, e.clientY - pen.y) < 40;
	}

	/**
	 * A non-left mouse button while a pen hovers at the same spot is the pen's
	 * button reported through the emulated mouse: right = side button,
	 * "back"/eraser = eraser end.
	 */
	private onMouseButtonFromPen(e: PointerEvent): void {
		if (!this.isPenNearby(e)) return;
		const isEraser = e.button === 5;
		if (isEraser) this.emulatedEraserHeld = true;
		else if (e.button === 2) this.emulatedBarrelHeld = true;
		else return;

		this.suppressContextMenuUntil = performance.now() + 1000;
		const ink = this.ink();
		const action = isEraser ? ink.penEraserAction ?? 'eraser' : ink.penBarrelAction ?? 'radial';
		if (action === 'radial') {
			e.preventDefault();
			this.emulatedBarrelHeld = false;
			this.emulatedEraserHeld = false;
			this.events.onOpenRadialMenu?.(e.clientX, e.clientY, e.pointerId);
		}
		// Tool actions apply when the pen tip touches down while the button is held
	}

	private onMouseButtonUp = (e: PointerEvent): void => {
		if (e.pointerType !== 'mouse') return;
		if ((e.buttons & 2) === 0) this.emulatedBarrelHeld = false;
		if ((e.buttons & 32) === 0) this.emulatedEraserHeld = false;
	};

	/** Ends a temporary pen-button tool once the stroke is done. */
	private restoreToolOverride(): void {
		if (this.toolOverrideRestore === null || this.isDrawing || this.isErasing) return;
		this.currentStyle = { ...this.currentStyle, tool: this.toolOverrideRestore };
		this.toolOverrideRestore = null;
		if (this.currentStyle.tool !== 'eraser') this.eraserCursorEl.removeClass('is-active');
	}

	// ---- Finger long press → radial menu ----

	private trackTouchDown(e: PointerEvent): void {
		this.activeTouchIds.add(e.pointerId);
		this.clearLongPress();
		const ink = this.ink();
		const isLasso = this.currentStyle.tool === 'lasso';
		const down = this.getCanvasPoint(e);
		// On tape the finger opens the bar of the strip; the lasso keeps its own hold-to-paste gesture
		const tape =
			isLasso && LassoManager.hasClipboardContent() ? null : tapeAt(this.page.tapes, this.openTapes, down.x, down.y);
		// Only a single resting finger
		if (this.activeTouchIds.size > 1 || (!tape && (ink.radialLongPress === false || isLasso))) return;
		this.longPressStart = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
		const { clientX, clientY, pointerId } = e;
		this.longPressTimer = this.win().setTimeout(() => {
			this.longPressTimer = null;
			if (!this.activeTouchIds.has(pointerId)) return;
			if (tape) {
				// A selection being held is about to be dragged
				if (this.lassoManager.isDraggingSelection || this.lassoManager.isScalingSelection) return;
				this.dropGesture();
				// A touch long press can also send a contextmenu
				this.suppressContextMenuUntil = performance.now() + 1000;
				this.openTapeBar(tape);
				return;
			}
			// A finger that was drawing or erasing only touched one spot so far: undo that
			if (this.isDrawing || this.isErasing) this.dropGesture();
			this.textController.cancelGesture();
			// On a locked image (unlocked ones catch their own touches) the finger opens its menu
			const at = this.getCanvasPoint({ clientX, clientY });
			const image = this.findImageAt(at.x, at.y);
			if (image?.isLocked) {
				this.showImageBar(image.id);
				return;
			}
			this.events.onOpenRadialMenu?.(clientX, clientY, pointerId);
		}, RADIAL_LONG_PRESS_MS);
	}

	private trackTouchMove(e: PointerEvent): void {
		const start = this.longPressStart;
		if (!start || start.pointerId !== e.pointerId) return;
		if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > RADIAL_LONG_PRESS_SLOP) this.clearLongPress();
	}

	private trackTouchUp(pointerId: number): void {
		this.activeTouchIds.delete(pointerId);
		if (this.longPressStart?.pointerId === pointerId) this.clearLongPress();
	}

	private clearLongPress(): void {
		if (this.longPressTimer !== null) {
			this.win().clearTimeout(this.longPressTimer);
			this.longPressTimer = null;
		}
		this.longPressStart = null;
	}

	/** The shape tool always snaps on hold; pen and highlighter only if enabled in settings. */
	private holdRecognitionEnabled(ink: InkSettings): boolean {
		return this.currentStyle.tool === 'shape' || ink.shapeRecognition;
	}

	private onPointerMove = (e: PointerEvent): void => {
		if (e.pointerType === 'touch') this.trackTouchMove(e);
		else if (e.pointerType === 'pen') this.notePen(e);
		if (this.activePointerId === e.pointerId && releaseMissed(e)) this.onPointerUp(e);
		// Only the pointer that began a gesture steers it, not the hand resting beside the pen
		if (this.activePointerId !== e.pointerId && this.hasLassoGesture()) return;
		// Cancel the lasso hold-to-paste timer once the pointer travels
		if (this.lassoHoldTimer !== null && this.lassoHoldStartPoint) {
			const p = this.getCanvasPoint(e);
			if (Math.hypot(p.x - this.lassoHoldStartPoint.x, p.y - this.lassoHoldStartPoint.y) > 8) {
				this.clearLassoHoldTimer();
			}
		}
		if (this.isLassoHoldTriggered) return;

		if (this.lassoManager.isScalingSelection) {
			const p = this.getCanvasPoint(e);
			this.lassoManager.updateScaling(p.x, p.y);
			return;
		}
		if (this.lassoManager.isDraggingSelection) {
			const p = this.getCanvasPoint(e);
			this.lassoManager.updateDragging(p.x, p.y);
			return;
		}
		if (this.lassoManager.isLassoDrawing) {
			const p = this.getCanvasPoint(e);
			this.lassoManager.updateDrawing(p.x, p.y, this.currentStyle.lassoMode || 'freehand');
			return;
		}

		if (!this.isDrawing && !this.isErasing) {
			const p = this.getCanvasPoint(e);
			if (this.currentStyle.tool === 'eraser') this.updateEraserCursor(p.x, p.y, true);
			if (this.isCovered(p.x, p.y)) {
				this.hideAllLockBadges();
				return;
			}
			this.updateLockedImageHover(p.x, p.y);
			this.updateLockedShapeHover(p.x, p.y);
			return;
		}
		if (this.activePointerId !== e.pointerId) return;

		const rect = this.pointerRect ?? this.canvas.getBoundingClientRect();
		const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
		const samples = events.length > 0 ? events : [e];

		if (this.isErasing) {
			let last = { x: 0, y: 0 };
			for (const ev of samples) {
				last = this.getCanvasPoint(ev, rect);
				this.eraseAlong(last.x, last.y);
			}
			this.updateEraserCursor(last.x, last.y, true);
			return;
		}

		const stroke = this.currentStroke;
		if (!stroke) return;
		const smoothing = stroke.style.smoothing ?? 0;
		const holdEnabled = this.holdRecognitionEnabled(this.ink());

		for (const ev of samples) {
			const pt = this.getCanvasPoint(ev, rect);

			if (this.snappedShape) {
				this.updateSnappedShapeOnDrag(pt.x, pt.y);
				continue;
			}

			const raw: Point = { x: pt.x, y: pt.y, pressure: ev.pressure, time: ev.timeStamp };
			this.lastRawPoint = raw;
			const prev = stroke.points[stroke.points.length - 1]!;
			const next = smoothing > 0 ? smoothPoint(prev, raw, smoothing) : raw;
			const dx = next.x - prev.x;
			const dy = next.y - prev.y;
			if (dx * dx + dy * dy < 0.25) continue; // noise filter

			// Restart draw-and-hold whenever the pen moves away from the hold anchor
			if (
				holdEnabled &&
				(!this.lastMovePoint || Math.hypot(pt.x - this.lastMovePoint.x, pt.y - this.lastMovePoint.y) > 6)
			) {
				this.lastMovePoint = { x: pt.x, y: pt.y };
				this.startHoldTimer();
			}

			stroke.points.push(next);
		}
		this.scheduleLiveRender();
	};

	private onPointerUp = (e: PointerEvent): void => {
		// A right-button tool is done: its context menu may still follow the release
		if (this.suppressContextMenuUntil === Infinity) this.suppressContextMenuUntil = performance.now() + 500;
		this.handlePointerUp(e);
		this.restoreToolOverride();
	};

	/** Whether the lasso draws, drags or scales. */
	private hasLassoGesture(): boolean {
		const lasso = this.lassoManager;
		return lasso.isLassoDrawing || lasso.isDraggingSelection || lasso.isScalingSelection;
	}

	private handlePointerUp(e: PointerEvent): void {
		if (this.activePointerId !== e.pointerId && (this.activePointerId !== null || this.hasLassoGesture())) return;
		this.clearLassoHoldTimer();
		if (e.type !== 'lostpointercapture') this.safeReleasePointerCapture(e.pointerId);

		if (this.isLassoHoldTriggered) {
			this.isLassoHoldTriggered = false;
			this.activePointerId = null;
			return;
		}
		if (this.lassoManager.isScalingSelection) {
			this.lassoManager.finishScaling();
			this.activePointerId = null;
			return;
		}
		if (this.lassoManager.isDraggingSelection) {
			this.lassoManager.finishDragging();
			this.activePointerId = null;
			return;
		}
		if (this.lassoManager.isLassoDrawing) {
			this.lassoManager.finishDrawing(this.currentStyle.lassoMode || 'freehand', this.currentStyle.lassoFilter);
			this.activePointerId = null;
			return;
		}

		if (this.isErasing) {
			this.isErasing = false;
			this.beforeErase = null;
			this.activePointerId = null;
			this.pointerRect = null;
			if (e.pointerType !== 'mouse') this.updateEraserCursor(0, 0, false);
			this.endEdit();
			return;
		}
		if (!this.isDrawing) return;
		this.finishStroke(e.type === 'pointerup');
	};

	private onWindowBlur = (): void => {
		this.emulatedBarrelHeld = false;
		this.emulatedEraserHeld = false;
		if (this.lassoManager.isLassoDrawing) {
			this.lassoManager.finishDrawing(this.currentStyle.lassoMode || 'freehand', this.currentStyle.lassoFilter);
		}
		if (this.isDrawing || this.isErasing) {
			this.cancelCurrentStroke();
		} else {
			this.safeReleasePointerCapture();
			this.activePointerId = null;
		}
	};

	private onPointerLeave = (e: PointerEvent): void => {
		if (!this.isErasing) this.updateEraserCursor(0, 0, false);
		const related = e.relatedTarget as HTMLElement | null;
		if (
			related &&
			(related.closest('.betternotebook-image-lock-badge') ||
				related.closest('.betternotebook-shape-lock-badge'))
		) {
			return;
		}
		this.hideAllLockBadges();
	};

	/** A pinch or pan begins: nothing on the page follows the fingers any more. */
	public cancelCurrentStroke(): void {
		this.clearLongPress();
		// What was dragged so far stays as one step
		this.endGesture?.();
		this.lassoManager.finishGesture();
		this.cancelPageGesture();
	}

	/** Ends what the page itself does with the pointer; a drag on an image or a handle goes on. */
	private cancelPageGesture(): void {
		this.tapeTap.cancel();
		if (this.lassoManager.isLassoDrawing) this.lassoManager.cancelDrawing();
		// A pinch that began on a frame: keep what was moved so far as one step
		this.clipLayer.finishGesture();
		// A pinch or pan that began with a finger on the page is no text-tool tap
		this.textController.cancelGesture();
		this.clearLassoHoldTimer();
		this.isLassoHoldTriggered = false;
		if (this.isErasing) {
			// Keep what was erased so far as one undo step
			this.isErasing = false;
			this.beforeErase = null;
			this.endEdit();
		}
		if (this.isDrawing) {
			this.clearHoldTimer();
			this.isDrawing = false;
			this.currentStroke = null;
			this.snappedShape = null;
			this.snapAnchor = null;
			this.angleLabel.hide();
			this.clearLiveLayer();
		}
		this.safeReleasePointerCapture();
		this.activePointerId = null;
		this.pointerRect = null;
		this.restoreToolOverride();
	}

	private finishStroke(completed: boolean): void {
		this.clearHoldTimer();
		this.angleLabel.hide();
		const stroke = this.currentStroke;
		this.isDrawing = false;
		this.activePointerId = null;
		this.pointerRect = null;
		this.currentStroke = null;

		if (!stroke) {
			this.clearLiveLayer();
			return;
		}

		// End exactly where the pen lifted (smoothing lags slightly behind)
		const last = stroke.points[stroke.points.length - 1]!;
		const raw = this.lastRawPoint;
		if (completed && !this.snappedShape && raw && (raw.x !== last.x || raw.y !== last.y)) {
			stroke.points.push({ ...raw, pressure: last.pressure });
		}

		if (stroke.style.tool === 'tape') {
			this.finishStrip(stroke);
			return;
		}

		// Shape tool snaps on release
		if (this.currentStyle.tool === 'shape' && !this.snappedShape && stroke.points.length >= 2) {
			const recognized = recognizeShape(stroke.points);
			if (recognized) {
				this.snapNewLine(recognized, false);
				this.snappedShape = recognized;
				new Notice(this.shapeSnapLabel(recognized, false), 1500);
			}
		}

		const shape = this.snappedShape;
		this.snappedShape = null;
		this.snapAnchor = null;

		if (shape) {
			if (this.currentStyle.dashStyle) shape.dashStyle = this.currentStyle.dashStyle;
			if (this.currentStyle.opacity !== undefined) shape.opacity = this.currentStyle.opacity;
			if (shape.isClosed && shape.type !== 'line') {
				if (this.currentStyle.tool === 'highlighter') {
					shape.hasFill = true;
					shape.fillColor = stroke.style.color;
					shape.fillOpacity = 0.35;
				} else if (this.currentStyle.hasFill !== undefined) {
					shape.hasFill = this.currentStyle.hasFill;
					shape.fillColor = this.currentStyle.fillColor || stroke.style.color;
					shape.fillOpacity = this.currentStyle.fillOpacity ?? 0.25;
				}
			}
			stroke.shape = shape;
			stroke.style.pressureSensitivity = undefined;
			stroke.bbox = computeShapeBoundingBox(shape, stroke.style.width);
		} else {
			if (stroke.points.length === 0) {
				this.clearLiveLayer();
				return;
			}
			stroke.bbox = computeBoundingBox(stroke.points, strokeBoundsPadding(stroke.style));
		}

		if (this.drawingPointerType === 'pen') {
			const ids = tapesTouched(this.page.tapes, stroke.points);
			if (ids.length > 0) this.lastTapeInk = { ids, time: performance.now() };
		}

		// What lies on a covered strip belongs to the strip, the rest to the page
		const { page: written, tapes } = writeOnLayers(this.page.tapes, this.openTapes, stroke);
		this.beginEdit();
		this.page.strokes.push(...written);
		if (tapes) this.page.tapes = tapes;
		this.endEdit();

		// Paint the committed stroke before clearing the live layer, so nothing flickers.
		// New pen strokes are on top of everything but images and text in front and can be drawn
		// directly; highlighters, shapes and strokes under a front image need the region
		// redrawn to keep the layering right.
		if (tapes) this.tapeLayer.render();
		const bbox = stroke.bbox;
		const underImage = !!bbox && (frontImageOverlaps(bbox, this.page.images) || this.frontTextOverlaps(bbox));
		if (written.length === 0) {
			// Nothing new on the page itself
		} else if (!shape && !underImage && stroke.style.tool !== 'highlighter' && this.isVisible && this.canvas.width > 0) {
			this.ctx.save();
			this.ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
			for (const piece of written) drawStroke(this.ctx, piece);
			this.ctx.restore();
		} else {
			this.redrawNow(stroke.bbox);
		}
		this.clearLiveLayer();

		// A shape on a strip belongs to the strip and has no handles of its own
		if (shape && !tapes) this.showShapeHandles(stroke);
	}

	// ----------------------------------------------------
	// Draw-and-hold shape recognition
	// ----------------------------------------------------

	private startHoldTimer(): void {
		this.clearHoldTimer();
		this.holdTimer = this.win().setTimeout(() => {
			this.triggerShapeRecognition();
		}, Math.max(150, this.ink().shapeHoldMs));
	}

	private clearHoldTimer(): void {
		if (this.holdTimer !== null) {
			this.win().clearTimeout(this.holdTimer);
			this.holdTimer = null;
		}
	}

	private shapeSnapLabel(shape: GeometricShape, highlighter: boolean): string {
		switch (shape.type) {
			case 'line':
				return t('shape_snap_line');
			case 'circle':
				return t('shape_snap_circle');
			case 'rectangle':
				return highlighter ? t('shape_snap_highlight_box') : t('shape_snap_rectangle');
			case 'triangle':
				return t('shape_snap_triangle');
			default:
				return t('shape_snap_generic');
		}
	}

	private triggerShapeRecognition(): void {
		this.holdTimer = null;
		const stroke = this.currentStroke;
		if (!this.isDrawing || !stroke || stroke.points.length < 2) return;
		const points = stroke.points;

		const isTape = stroke.style.tool === 'tape';
		let recognized = isTape ? straightStrip(points) : recognizeShape(points);
		const isHighlighter = this.currentStyle.tool === 'highlighter';

		if (isHighlighter) {
			if (!recognized) {
				const bbox = computeBoundingBox(points, 1);
				const width = bbox.maxX - bbox.minX;
				const height = bbox.maxY - bbox.minY;
				const diag = Math.hypot(width, height);
				const start = points[0]!;
				const end = points[points.length - 1]!;
				const startEndDist = Math.hypot(end.x - start.x, end.y - start.y);

				if (width > 25 && height > 25 && (startEndDist < Math.max(50, diag * 0.45) || startEndDist < 60)) {
					recognized = {
						type: 'rectangle',
						handles: [
							{ id: 'h_corner_0', x: bbox.minX, y: bbox.minY, role: 'corner' },
							{ id: 'h_corner_1', x: bbox.maxX, y: bbox.minY, role: 'corner' },
							{ id: 'h_corner_2', x: bbox.maxX, y: bbox.maxY, role: 'corner' },
							{ id: 'h_corner_3', x: bbox.minX, y: bbox.maxY, role: 'corner' },
						],
						isClosed: true,
						hasFill: true,
						fillColor: stroke.style.color,
						fillOpacity: 0.35,
					};
				} else if (startEndDist > 15 || diag > 20) {
					const midX = (start.x + end.x) / 2;
					const midY = (start.y + end.y) / 2;
					recognized = {
						type: 'line',
						handles: [
							{ id: 'h_start', x: start.x, y: start.y, role: 'start' },
							{ id: 'h_mid', x: midX, y: midY, role: 'mid' },
							{ id: 'h_end', x: end.x, y: end.y, role: 'end' },
						],
						isClosed: false,
						arcOffset: { x: midX, y: midY },
					};
				}
			} else if (recognized.isClosed && recognized.type !== 'line') {
				recognized.hasFill = true;
				recognized.fillColor = stroke.style.color;
				recognized.fillOpacity = 0.35;
			}
		}

		if (!recognized) return;
		this.snapNewLine(recognized, true);
		this.snappedShape = recognized;

		// Remember centroid and initial handles for draw-and-hold scaling
		const handles = recognized.handles;
		let cx = 0;
		let cy = 0;
		if (recognized.type === 'circle' && recognized.center) {
			cx = recognized.center.x;
			cy = recognized.center.y;
		} else if (handles.length > 0) {
			cx = handles.reduce((sum, h) => sum + h.x, 0) / handles.length;
			cy = handles.reduce((sum, h) => sum + h.y, 0) / handles.length;
		}
		const lastPt = points[points.length - 1] ?? { x: cx, y: cy };
		this.snapAnchor = {
			cx,
			cy,
			x: lastPt.x,
			y: lastPt.y,
			moved: false,
			byCorner: isLevelRect(recognized) && handles.some((h) => h.role === 'corner' && Math.hypot(h.x - lastPt.x, h.y - lastPt.y) < 40),
			d0: Math.max(15, Math.hypot(lastPt.x - cx, lastPt.y - cy)),
			initialHandles: handles.map((h) => ({ id: h.id, x: h.x, y: h.y, role: h.role })),
		};

		this.renderLiveNow();
		new Notice(this.shapeSnapLabel(recognized, isHighlighter), 1500);
	}

	private updateSnappedShapeOnDrag(x: number, y: number): void {
		const shape = this.snappedShape;
		const anchor = this.snapAnchor;
		if (!shape || !anchor) return;
		// A pen held on the glass trembles: that is no wish for another size
		if (!anchor.moved && Math.hypot(x - anchor.x, y - anchor.y) < SNAP_SLOP / this.zoomFactor()) return;
		anchor.moved = true;
		const handles = shape.handles;

		if (shape.type === 'line') {
			const endH = handles.find((h) => h.role === 'end');
			const startH = handles.find((h) => h.role === 'start');
			const midH = handles.find((h) => h.role === 'mid');
			if (endH && startH && (!midH || isStraight(startH, midH, endH))) {
				const to = snapLineEnd(startH, { x, y }, this.angleSnap());
				moveLineEnd(startH, midH, endH, to.x, to.y);
				this.showAngle(to);
			} else if (endH && startH) {
				moveLineEnd(startH, midH, endH, x, y);
			}
		} else if (shape.type === 'circle' && shape.center) {
			// Grows and shrinks with the pointer, keeping the drawn proportions
			const { cx, cy, d0, initialHandles } = anchor;
			const radX = initialHandles.find((h) => h.id === 'h_rad_x');
			const radY = initialHandles.find((h) => h.id === 'h_rad_y');
			const rx0 = radX ? Math.abs(radX.x - cx) : shape.radiusX ?? 30;
			const ry0 = radY ? Math.abs(radY.y - cy) : shape.radiusY ?? rx0;
			scaleEllipse(shape, rx0, ry0, Math.hypot(x - cx, y - cy) / d0);
		} else if (shape.type === 'rectangle' && anchor.byCorner) {
			const { cx, cy } = anchor;
			const halfW = Math.max(12, Math.abs(x - cx));
			const halfH = Math.max(12, Math.abs(y - cy));
			const corners = handles.filter((h) => h.role === 'corner');
			if (corners.length === 4) {
				corners[0]!.x = cx - halfW;
				corners[0]!.y = cy - halfH;
				corners[1]!.x = cx + halfW;
				corners[1]!.y = cy - halfH;
				corners[2]!.x = cx + halfW;
				corners[2]!.y = cy + halfH;
				corners[3]!.x = cx - halfW;
				corners[3]!.y = cy + halfH;
			}
		} else {
			const { cx, cy, d0, initialHandles } = anchor;
			const scale = Math.max(0.15, Math.hypot(x - cx, y - cy) / d0);
			for (const h of handles) {
				const initH = initialHandles.find((ih) => ih.id === h.id);
				if (initH) {
					h.x = cx + (initH.x - cx) * scale;
					h.y = cy + (initH.y - cy) * scale;
				}
			}
		}
		this.scheduleLiveRender();
	}

	// ----------------------------------------------------
	// Eraser
	// ----------------------------------------------------

	private updateEraserCursor(x: number, y: number, show: boolean): void {
		if (!show || this.currentStyle.tool !== 'eraser') {
			this.eraserCursorEl.removeClass('is-active');
			return;
		}
		const r = (this.eraserRadius || 16) / this.zoomFactor();
		this.eraserCursorEl.addClass('is-active');
		this.eraserCursorEl.style.left = `${x}px`;
		this.eraserCursorEl.style.top = `${y}px`;
		this.eraserCursorEl.style.width = `${r * 2}px`;
		this.eraserCursorEl.style.height = `${r * 2}px`;
	}

	/**
	 * Erases along the path from the previous eraser position to (x, y), so fast
	 * movements (sparse pointer samples) cannot skip over strokes.
	 */
	private eraseAlong(x: number, y: number): void {
		const prev = this.lastErasePoint;
		this.lastErasePoint = { x, y };
		if (!prev) {
			this.eraseAtPoint(x, y);
			return;
		}
		const radius = (this.currentStyle.eraserRadius || this.eraserRadius || 16) / this.zoomFactor();
		const dist = Math.hypot(x - prev.x, y - prev.y);
		const steps = Math.min(200, Math.ceil(dist / Math.max(1, radius * 0.5)));
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			this.eraseAtPoint(prev.x + (x - prev.x) * t, prev.y + (y - prev.y) * t);
		}
	}

	/**
	 * Dual-mode vector eraser. Called for every pointer sample while erasing;
	 * the canvas is redrawn once per frame, only where something was removed.
	 * Must run inside an edit session (see onPointerDown).
	 */
	private eraseAtPoint(x: number, y: number): void {
		const mode = this.currentStyle.eraserMode || this.eraserMode || 'precision';
		const radius = (this.currentStyle.eraserRadius || this.eraserRadius || 16) / this.zoomFactor();
		const erased = eraseOnLayers(this.page, this.openTapes, x, y, radius, mode);
		if (!erased) return;
		if (erased.strokes) {
			this.page.strokes = erased.strokes;
			if (this.activeShapeStroke && !erased.strokes.includes(this.activeShapeStroke)) this.clearActiveShape();
			this.requestRedraw(erased.dirty);
		}
		if (erased.tapes) {
			this.page.tapes = erased.tapes;
			this.scheduleTapes();
		}
	}

	public clearStrokes(): void {
		this.clearActiveShape();
		this.beginEdit();
		this.page.strokes = [];
		if (this.page.tapes) this.page.tapes = [];
		this.endEdit();
		this.tapeLayer.render();
		this.requestRedraw(null);
	}

	// ----------------------------------------------------
	// Context menus
	// ----------------------------------------------------

	/** Nothing is found under a covered strip of tape. */
	private findShapeAt(x: number, y: number, includeLocked: boolean): Stroke | undefined {
		if (this.isCovered(x, y)) return undefined;
		for (let i = this.page.strokes.length - 1; i >= 0; i--) {
			const s = this.page.strokes[i]!;
			if (!s.shape) continue;
			if (!includeLocked && (s.isLocked || s.shape.isLocked)) continue;
			if (isPointInsideOrNearShape(s, x, y, 16)) return s;
		}
		return undefined;
	}

	private findImageAt(x: number, y: number): PageImage | undefined {
		if (this.isCovered(x, y)) return undefined;
		for (let i = this.page.images.length - 1; i >= 0; i--) {
			const img = this.page.images[i]!;
			if (pointInImage(img, x, y)) return img;
		}
		return undefined;
	}

	private addPasteItem(menu: Menu, x: number, y: number): void {
		if (!LassoManager.hasClipboardContent()) return;
		const count = LassoManager.clipboardCount();
		menu.addItem((item) =>
			item
				.setTitle(`${t('lasso_paste')} (${count} ${t('lasso_elements')})`)
				.setIcon('clipboard-paste')
				.onClick(() => {
					this.lassoManager.pasteClipboard({ x, y });
				}),
		);
	}

	private onContextMenu = (e: MouseEvent): void => {
		// The pen's side button already did its job (radial menu / temporary tool)
		if (performance.now() < this.suppressContextMenuUntil) {
			e.preventDefault();
			return;
		}
		const { x, y } = this.getCanvasPoint(e);

		const onSelection = this.lassoManager.hasActiveSelection() && this.lassoManager.isPointInsideSelection(x, y);
		const tape = onSelection ? null : tapeAt(this.page.tapes, this.openTapes, x, y);
		if (tape) {
			e.preventDefault();
			e.stopPropagation();
			this.openTapeBar(tape);
			return;
		}

		const hitImage = this.findImageAt(x, y);
		if (hitImage) {
			e.preventDefault();
			e.stopPropagation();
			this.buildImageMenu(hitImage.id).showAtMouseEvent(e);
			return;
		}

		const hitShape = this.findShapeAt(x, y, true);
		if (hitShape) {
			e.preventDefault();
			e.stopPropagation();
			const isLocked = !!(hitShape.isLocked || hitShape.shape?.isLocked);
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle(isLocked ? t('canvas_unlock_position') : t('canvas_lock_position'))
					.setIcon(isLocked ? 'unlock' : 'lock')
					.onClick(() => this.setShapeLocked(hitShape, !isLocked)),
			);
			menu.addItem((item) =>
				item
					.setTitle(t('shape_edit'))
					.setIcon('sliders')
					.onClick(() => {
						if (!isLocked) this.showShapeHandles(hitShape);
						this.openShapeOptions(hitShape);
					}),
			);
			menu.addItem((item) =>
				item
					.setTitle(t('shape_delete'))
					.setIcon('trash-2')
					.onClick(() => this.deleteShapeStroke(hitShape)),
			);
			menu.showAtMouseEvent(e);
			return;
		}

		if (this.lassoManager.hasActiveSelection() && this.lassoManager.isPointInsideSelection(x, y)) {
			e.preventDefault();
			e.stopPropagation();
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle(t('lasso_copy'))
					.setIcon('clipboard')
					.onClick(() => this.lassoManager.copySelectionToClipboard()),
			);
			menu.addItem((item) =>
				item
					.setTitle(t('lasso_duplicate'))
					.setIcon('copy')
					.onClick(() => this.lassoManager.duplicateSelection()),
			);
			this.addPasteItem(menu, x, y);
			menu.addItem((item) =>
				item
					.setTitle(t('lasso_delete'))
					.setIcon('trash-2')
					.onClick(() => this.lassoManager.deleteSelection()),
			);
			menu.showAtMouseEvent(e);
			return;
		}

		if (LassoManager.hasClipboardContent()) {
			e.preventDefault();
			e.stopPropagation();
			const menu = new Menu();
			this.addPasteItem(menu, x, y);
			menu.showAtMouseEvent(e);
		}
	};

	private clearLassoHoldTimer(): void {
		if (this.lassoHoldTimer !== null) {
			this.win().clearTimeout(this.lassoHoldTimer);
			this.lassoHoldTimer = null;
		}
		this.lassoHoldStartPoint = null;
	}

	private triggerLassoHoldPaste(canvasX: number, canvasY: number, clientX: number, clientY: number): void {
		this.clearLassoHoldTimer();
		this.isLassoHoldTriggered = true;
		this.lassoManager.cancelDrawing();
		this.safeReleasePointerCapture();
		this.activePointerId = null;
		if (!LassoManager.hasClipboardContent()) return;

		const menu = new Menu();
		this.addPasteItem(menu, canvasX, canvasY);
		menu.showAtPosition({ x: clientX, y: clientY });
	}

	public getLassoManager(): LassoManager {
		return this.lassoManager;
	}

	public clearLassoSelection(): void {
		this.lassoManager.clearSelection();
	}

	public pasteLassoClipboard(point?: { x: number; y: number }): boolean {
		return this.lassoManager.pasteClipboard(point);
	}

	// ----------------------------------------------------
	// Lock badges
	// ----------------------------------------------------

	private updateLockedImageHover(x: number, y: number): void {
		const lockBadges = this.imageOverlayEl.querySelectorAll<HTMLElement>('.betternotebook-image-lock-badge');
		if (lockBadges.length === 0) return;
		for (const badge of Array.from(lockBadges)) {
			const wrapper = badge.closest<HTMLElement>('.betternotebook-image-wrapper');
			const imageId = wrapper?.getAttribute('data-image-id');
			const img = this.page.images.find((i) => i.id === imageId);
			badge.toggleClass('is-visible', !!img?.isLocked && this.isInImageCorner(img, x, y));
		}
	}

	private isInImageCorner(img: PageImage, px: number, py: number): boolean {
		// In the image's own frame
		const { x, y } = rotatePoint({ x: px, y: py }, imageCenter(img), -(img.rotation ?? 0));
		const cornerW = Math.max(36, Math.min(72, img.width * 0.35));
		const cornerH = Math.max(36, Math.min(72, img.height * 0.35));
		return x >= img.x + img.width - cornerW && x <= img.x + img.width + 16 && y >= img.y - 16 && y <= img.y + cornerH;
	}

	private isInShapeCorner(bbox: Rect, x: number, y: number): boolean {
		const cornerW = Math.max(36, Math.min(72, (bbox.maxX - bbox.minX) * 0.35));
		const cornerH = Math.max(36, Math.min(72, (bbox.maxY - bbox.minY) * 0.35));
		return x >= bbox.maxX - cornerW && x <= bbox.maxX + 20 && y >= bbox.minY - 20 && y <= bbox.minY + cornerH;
	}

	private updateLockedShapeHover(x: number, y: number): void {
		const lockBadges = this.shapeLockOverlayEl.querySelectorAll<HTMLElement>('.betternotebook-shape-lock-badge');
		if (lockBadges.length === 0) return;
		for (const badge of Array.from(lockBadges)) {
			const strokeId = badge.getAttribute('data-stroke-id');
			const stroke = this.page.strokes.find((s) => s.id === strokeId);
			const locked = !!stroke?.shape && !!(stroke.isLocked || stroke.shape.isLocked);
			badge.toggleClass('is-visible', locked && this.isInShapeCorner(this.strokeBounds(stroke), x, y));
		}
	}

	private hideAllLockBadges(): void {
		this.pageEl
			.querySelectorAll<HTMLElement>('.betternotebook-image-lock-badge, .betternotebook-shape-lock-badge')
			.forEach((b) => b.removeClass('is-visible'));
	}

	public renderShapeLockBadges(): void {
		this.shapeLockOverlayEl.empty();
		for (const stroke of this.page.strokes) {
			if (!stroke.shape || (!stroke.isLocked && !stroke.shape.isLocked)) continue;

			const bbox = this.strokeBounds(stroke);
			const badge = this.shapeLockOverlayEl.createDiv({
				cls: 'betternotebook-shape-lock-badge',
				title: t('shape_locked_badge'),
				attr: { 'data-stroke-id': stroke.id },
			});
			setIcon(badge, 'lock');
			badge.style.left = `${bbox.maxX}px`;
			badge.style.top = `${bbox.minY}px`;

			badge.addEventListener('pointerdown', (e) => e.stopPropagation());
			badge.addEventListener('click', (e) => {
				e.stopPropagation();
				const current = this.page.strokes.find((s) => s.id === stroke.id);
				if (current) this.setShapeLocked(current, false);
			});
			badge.addEventListener('pointerleave', (e: PointerEvent) => {
				const pt = this.getCanvasPoint(e);
				if (!this.isInShapeCorner(bbox, pt.x, pt.y)) badge.removeClass('is-visible');
			});
		}
	}

	// ----------------------------------------------------
	// Shapes: selection handles & quick actions
	// ----------------------------------------------------

	private setShapeLocked(stroke: Stroke, locked: boolean): void {
		const live = this.editStroke(stroke, (s) => {
			s.isLocked = locked;
			if (s.shape) s.shape.isLocked = locked;
		});
		if (locked) {
			this.clearActiveShape();
		} else {
			this.showShapeHandles(live);
		}
		this.renderShapeLockBadges();
		new Notice(locked ? t('shape_locked_notice') : t('shape_unlocked_notice'));
	}

	private ensureRectangleHandles(shape: GeometricShape): void {
		if (shape.type !== 'rectangle') return;
		const corners = shape.handles.filter((h) => h.role === 'corner');
		if (corners.length !== 4 || !isLevelRect(shape)) return;
		const sortedByY = [...corners].sort((a, b) => a.y - b.y);
		const topTwo = [sortedByY[0]!, sortedByY[1]!].sort((a, b) => a.x - b.x);
		const bottomTwo = [sortedByY[2]!, sortedByY[3]!].sort((a, b) => a.x - b.x);
		const cTL = topTwo[0]!;
		const cTR = topTwo[1]!;
		const cBL = bottomTwo[0]!;
		const cBR = bottomTwo[1]!;

		const edgeSpecs = [
			{ id: 'h_edge_t', x: (cTL.x + cTR.x) / 2, y: (cTL.y + cTR.y) / 2 },
			{ id: 'h_edge_r', x: (cTR.x + cBR.x) / 2, y: (cTR.y + cBR.y) / 2 },
			{ id: 'h_edge_b', x: (cBL.x + cBR.x) / 2, y: (cBL.y + cBR.y) / 2 },
			{ id: 'h_edge_l', x: (cTL.x + cBL.x) / 2, y: (cTL.y + cBL.y) / 2 },
		];
		for (const spec of edgeSpecs) {
			const h = shape.handles.find((handle) => handle.id === spec.id);
			if (!h) {
				shape.handles.push({ id: spec.id, x: spec.x, y: spec.y, role: 'mid' });
			} else {
				h.x = spec.x;
				h.y = spec.y;
			}
		}
	}

	/** Moves a handle of the active shape to (nx, ny) and keeps dependent handles in sync. */
	/** Turned rectangles and ellipses are edited in their own frame. */
	private applyHandleDrag(shape: GeometricShape, handleId: string, nx: number, ny: number): void {
		if (shape.type === 'rectangle' || shape.type === 'circle') {
			withShapeLocalFrame(shape, { x: nx, y: ny }, (l) => this.applyAxisHandleDrag(shape, handleId, l.x, l.y));
		} else {
			this.applyAxisHandleDrag(shape, handleId, nx, ny);
		}
	}

	private applyAxisHandleDrag(shape: GeometricShape, handleId: string, nx: number, ny: number): void {
		const handle = shape.handles.find((h) => h.id === handleId);
		if (!handle) return;

		if (isLevelRect(shape)) {
			const corners = shape.handles.filter((h) => h.role === 'corner');
			if (corners.length === 4) {
				const sortedByY = [...corners].sort((a, b) => a.y - b.y);
				const topTwo = [sortedByY[0]!, sortedByY[1]!].sort((a, b) => a.x - b.x);
				const bottomTwo = [sortedByY[2]!, sortedByY[3]!].sort((a, b) => a.x - b.x);
				const cTL = topTwo[0]!;
				const cTR = topTwo[1]!;
				const cBL = bottomTwo[0]!;
				const cBR = bottomTwo[1]!;

				if (handleId === 'h_edge_t') {
					cTL.y = cTR.y = Math.min(ny, cBL.y - 12);
				} else if (handleId === 'h_edge_b') {
					cBL.y = cBR.y = Math.max(ny, cTL.y + 12);
				} else if (handleId === 'h_edge_l') {
					cTL.x = cBL.x = Math.min(nx, cTR.x - 12);
				} else if (handleId === 'h_edge_r') {
					cTR.x = cBR.x = Math.max(nx, cTL.x + 12);
				} else if (handleId === cTL.id) {
					cTL.x = Math.min(nx, cTR.x - 12);
					cTL.y = Math.min(ny, cBL.y - 12);
					cTR.y = cTL.y;
					cBL.x = cTL.x;
				} else if (handleId === cTR.id) {
					cTR.x = Math.max(nx, cTL.x + 12);
					cTR.y = Math.min(ny, cBR.y - 12);
					cTL.y = cTR.y;
					cBR.x = cTR.x;
				} else if (handleId === cBR.id) {
					cBR.x = Math.max(nx, cBL.x + 12);
					cBR.y = Math.max(ny, cTR.y + 12);
					cTR.x = cBR.x;
					cBL.y = cBR.y;
				} else if (handleId === cBL.id) {
					cBL.x = Math.min(nx, cBR.x - 12);
					cBL.y = Math.max(ny, cTL.y + 12);
					cBR.y = cBL.y;
					cTL.x = cBL.x;
				}
				this.ensureRectangleHandles(shape);
				return;
			}
		}

		if (shape.type === 'line' && handle.role !== 'mid') {
			const other = shape.handles.find((h) => h.role === (handle.role === 'start' ? 'end' : 'start'));
			const mid = shape.handles.find((h) => h.role === 'mid');
			if (other && mid && isStraight(other, mid, handle)) {
				moveLineEnd(other, mid, handle, nx, ny);
				return;
			}
		}

		const dx = nx - handle.x;
		const dy = ny - handle.y;
		handle.x = nx;
		handle.y = ny;

		if (shape.type === 'circle' && shape.center) {
			if (handle.role === 'corner') {
				// Centre handle moves the whole circle
				shape.center.x = nx;
				shape.center.y = ny;
				for (const radH of shape.handles) {
					if (radH.role === 'radius') {
						radH.x += dx;
						radH.y += dy;
					}
				}
			} else if (handle.role === 'radius') {
				dragEllipseHandle(shape, handle.id, nx, ny);
			}
		}
	}

	/** Where a dragged line end or corner goes; null for handles that have no angle of their own. */
	private snapHandle(shape: GeometricShape, handleId: string, p: XY, freeCorners: boolean): SnappedPoint | null {
		const handle = shape.handles.find((h) => h.id === handleId);
		if (!handle) return null;
		if (shape.type === 'line' && (handle.role === 'start' || handle.role === 'end')) {
			const other = shape.handles.find((h) => h.role === (handle.role === 'start' ? 'end' : 'start'));
			const mid = shape.handles.find((h) => h.role === 'mid');
			return other && mid && isStraight(other, mid, handle) ? snapLineEnd(other, p, this.angleSnap()) : null;
		}
		if (handle.role !== 'corner' || (shape.type !== 'triangle' && shape.type !== 'polygon' && !freeCorners)) return null;
		const corners = shape.handles.filter((h) => h.role === 'corner');
		if (corners.length < 3) return null;
		const i = corners.indexOf(handle);
		return snapCorner(p, corners.at(i - 1)!, corners[(i + 1) % corners.length]!, this.angleSnap());
	}

	private syncHandleElements(): void {
		const shape = this.activeShapeStroke?.shape;
		if (!shape) return;
		for (const h of shape.handles) {
			const el = this.shapeOverlayEl.querySelector<HTMLElement>(`[data-handle-id="${CSS.escape(h.id)}"]`);
			if (el) {
				el.style.left = `${h.x}px`;
				el.style.top = `${h.y}px`;
				el.style.setProperty('--bnb-rot', `${shape.rotation ?? 0}rad`);
			}
		}
	}

	/**
	 * Lets a handle of the selected shape be dragged, as one undo step. `drag` gets the pointer's page
	 * point and the one before; it may return the point to count from next.
	 */
	private makeShapeHandle(handleEl: HTMLElement, drag: (shape: GeometricShape, pt: XY, last: XY) => XY | void): void {
		let dragging: number | null = null;
		let editing = false;
		let dragRect: DOMRect | null = null;
		let last: XY = { x: 0, y: 0 };
		let win = this.win();

		const onMove = (ev: PointerEvent) => {
			// The hand resting next to the pen moves nothing
			if (dragging !== ev.pointerId || !this.activeShapeStroke) return;
			if (releaseMissed(ev)) {
				onUp(ev);
				return;
			}
			if (!editing) {
				editing = true;
				this.beginEdit();
				this.detachStroke(this.activeShapeStroke);
			}
			const live = this.activeShapeStroke;
			if (!live.shape) return;
			const pt = this.getCanvasPoint(ev, dragRect ?? undefined);
			const before = this.strokeBounds(live);
			last = drag(live.shape, pt, last) ?? pt;
			live.bbox = computeShapeBoundingBox(live.shape, live.style.width);
			this.syncHandleElements();
			this.updateFloatingBarPosition();
			this.requestRedraw(unionRect(before, live.bbox));
		};

		const onUp = (ev?: PointerEvent) => {
			if (dragging === null || (ev && ev.pointerId !== dragging)) return;
			dragging = null;
			this.endGesture = null;
			handleEl.removeClass('is-dragging');
			this.angleLabel.hide();
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onUp);
			this.updateFloatingBarPosition();
			if (editing) this.endEdit();
			editing = false;
		};

		handleEl.addEventListener('pointerdown', (ev: PointerEvent) => {
			if (this.isRestingHand(ev)) return;
			ev.stopPropagation();
			ev.preventDefault();
			if (!this.activeShapeStroke || dragging !== null) return;
			this.endGesture?.();
			dragging = ev.pointerId;
			this.endGesture = () => onUp();
			win = this.win();
			dragRect = this.canvas.getBoundingClientRect();
			last = this.getCanvasPoint(ev, dragRect);
			handleEl.addClass('is-dragging');
			win.addEventListener('pointermove', onMove);
			win.addEventListener('pointerup', onUp);
			win.addEventListener('pointercancel', onUp);
		});
	}

	/** Beside the middle of a line: below it (right of an upright one), away from the rotate button. */
	private moveHandlePoint(shape: GeometricShape, ui: number): XY {
		const at = (role: ShapeHandle['role']) => shape.handles.find((h) => h.role === role);
		const start = at('start') ?? { x: 0, y: 0 };
		const end = at('end') ?? start;
		const mid = at('mid') ?? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
		const len = Math.hypot(end.x - start.x, end.y - start.y) || 1;
		const along = { x: (end.x - start.x) / len, y: (end.y - start.y) / len };
		let n = { x: -along.y, y: along.x };
		if (n.y < -0.01 || (Math.abs(n.y) <= 0.01 && n.x < 0)) n = { x: -n.x, y: -n.y };
		const off = MOVE_HANDLE_OFFSET * ui;
		const p = { x: mid.x + n.x * off, y: mid.y + n.y * off };
		const room = 14 * ui;
		if (p.x < this.cssWidth - room && p.x > room && p.y < this.cssHeight - room) return p;
		// No room before the page ends: on the other side, a little along the line past the rotate button
		return { x: mid.x - n.x * off + along.x * off * 1.3, y: mid.y - n.y * off + along.y * off * 1.3 };
	}

	public showShapeHandles(stroke: Stroke): void {
		this.clearActiveShape();
		if (!stroke.shape) return;

		this.activeShapeStroke = stroke;
		const shape = stroke.shape;
		let freeCorners = false;
		withShapeLocalFrame(shape, { x: 0, y: 0 }, () => {
			this.ensureRectangleHandles(shape);
			freeCorners = shape.type === 'rectangle' && !isLevelRect(shape);
		});

		const edgeClass: Record<string, string> = {
			h_edge_t: ' handle-edge-t',
			h_edge_b: ' handle-edge-b',
			h_edge_l: ' handle-edge-l',
			h_edge_r: ' handle-edge-r',
		};

		for (const handle of shape.handles) {
			// A diamond or trapezoid has corners to pull, but no sides that stay level
			if (freeCorners && handle.role === 'mid') continue;
			const extraCls = shape.type === 'rectangle' ? (edgeClass[handle.id] ?? '') : '';
			const handleEl = this.shapeOverlayEl.createDiv({
				cls: `betternotebook-shape-handle role-${handle.role}${extraCls}`,
				attr: { 'data-handle-id': handle.id },
			});
			handleEl.style.left = `${handle.x}px`;
			handleEl.style.top = `${handle.y}px`;
			handleEl.style.setProperty('--bnb-rot', `${shape.rotation ?? 0}rad`);

			const handleId = handle.id;
			this.makeShapeHandle(handleEl, (live, pt) => {
				const nx = Math.max(0, Math.min(this.cssWidth, pt.x));
				const ny = Math.max(0, Math.min(this.cssHeight, pt.y));
				const to = this.snapHandle(live, handleId, { x: nx, y: ny }, freeCorners);
				if (to) this.showAngle(to);
				if (to && live.type !== 'line') {
					// Not through applyHandleDrag: a trapezoid that happens to become level must not turn into a rectangle halfway
					const h = live.handles.find((x) => x.id === handleId)!;
					h.x = to.x;
					h.y = to.y;
				} else {
					this.applyHandleDrag(live, handleId, to?.x ?? nx, to?.y ?? ny);
				}
			});
		}

		if (shape.type === 'line') {
			// Its ends stretch it and the middle bends it, so moving it needs a handle of its own
			const mover = this.shapeOverlayEl.createDiv({
				cls: 'betternotebook-shape-handle role-move',
				attr: { 'aria-label': t('shape_move_tip'), title: t('shape_move_tip') },
			});
			setIcon(mover, 'move');
			this.shapeMoveEl = mover;
			this.makeShapeHandle(mover, (live, pt, last) => {
				const box = shapeOutlineBox(live);
				const within = (d: number, min: number, max: number, size: number) =>
					Math.max(Math.min(0, -min), Math.min(Math.max(0, size - max), d));
				const dx = within(pt.x - last.x, box.minX, box.maxX, this.cssWidth);
				const dy = within(pt.y - last.y, box.minY, box.maxY, this.cssHeight);
				translateSelectedItems([this.activeShapeStroke!], [], dx, dy);
				// What the page edge held back does not count as moved
				return { x: last.x + dx, y: last.y + dy };
			});
		}

		let shapeTurnStart = 0;
		let turning = false;
		const endTurn = () => {
			if (!turning) return;
			turning = false;
			this.endGesture = null;
			this.endEdit();
		};
		this.shapeRotateButtonEl = createRotateButton(this.shapeOverlayEl, {
			toPage: (e) => this.getCanvasPoint(e),
			ignores: (e) => this.isFingerForView(e),
			center: () => shapeCenter(this.activeShapeStroke?.shape ?? shape),
			begin: () => {
				const current = this.activeShapeStroke;
				if (!current?.shape) return false;
				this.beginEdit();
				this.detachStroke(current);
				shapeTurnStart = current.shape.rotation ?? 0;
				turning = true;
				this.endGesture = endTurn;
				return true;
			},
			turn: (delta) => {
				const live = this.activeShapeStroke;
				if (!turning || !live?.shape) return 0;
				// A straight line snaps and reads by its own slope, everything else by how far it was turned
				const slope = lineSlope(live.shape);
				const by = slope === null ? 0 : slope - (live.shape.rotation ?? 0);
				const target = snapAngle(shapeTurnStart + delta + by, this.angleSnap()) - by;
				const before = this.strokeBounds(live);
				rotateShapeAbout(live.shape, shapeCenter(live.shape), target - (live.shape.rotation ?? 0));
				live.bbox = computeShapeBoundingBox(live.shape, live.style.width);
				this.syncHandleElements();
				this.updateFloatingBarPosition();
				this.requestRedraw(unionRect(before, live.bbox));
				const now = lineSlope(live.shape);
				return now === null ? target : (lineAngle({ x: 0, y: 0 }, { x: Math.cos(now), y: Math.sin(now) }) * Math.PI) / 180;
			},
			end: endTurn,
		});

		this.renderShapeFloatingBar(shape);
		this.updateFloatingBarPosition();
	}

	private dashLabel(ds: DashStyle): string {
		return ds === 'dashed' ? `┄ ${t('dash_dashed')}` : ds === 'dotted' ? `┈ ${t('dash_dotted')}` : `── ${t('dash_solid')}`;
	}

	private renderShapeFloatingBar(shape: GeometricShape): void {
		const bar = this.shapeOverlayEl.createDiv({ cls: 'betternotebook-shape-floating-bar' });
		this.floatingBarEl = bar;
		const active = () => this.activeShapeStroke;

		const editBtn = bar.createEl('button', {
			cls: 'betternotebook-shape-bar-btn',
			title: t('shape_bar_edit_tip'),
		});
		editBtn.setText(`🎨 ${t('shape_bar_edit')}`);
		editBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const s = active();
			if (s) this.openShapeOptions(s);
		});

		bar.createDiv({ cls: 'betternotebook-shape-bar-sep' });

		const dashBtn = bar.createEl('button', {
			cls: 'betternotebook-shape-bar-btn',
			title: t('shape_bar_dash_tip'),
		});
		const currentDash = (s: Stroke | null): DashStyle => s?.shape?.dashStyle || s?.style.dashStyle || 'solid';
		dashBtn.setText(this.dashLabel(currentDash(active())));
		dashBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const s = active();
			if (!s) return;
			const cur = currentDash(s);
			const nextDash: DashStyle = cur === 'solid' ? 'dashed' : cur === 'dashed' ? 'dotted' : 'solid';
			this.editStroke(s, (live) => {
				live.style.dashStyle = nextDash;
				if (live.shape) live.shape.dashStyle = nextDash;
			});
			dashBtn.setText(this.dashLabel(nextDash));
		});

		if (shape.isClosed && shape.type !== 'line') {
			bar.createDiv({ cls: 'betternotebook-shape-bar-sep' });
			const fillBtn = bar.createEl('button', {
				cls: `betternotebook-shape-bar-btn ${shape.hasFill ? 'is-active' : ''}`,
				title: t('shape_bar_fill_tip'),
			});
			const fillText = (on: boolean) => `🪣 ${on ? t('shape_bar_fill_on') : t('shape_bar_fill_off')}`;
			fillBtn.setText(fillText(!!shape.hasFill));
			fillBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				const s = active();
				if (!s?.shape) return;
				const live = this.editStroke(s, (l) => {
					if (!l.shape) return;
					l.shape.hasFill = !l.shape.hasFill;
					if (l.shape.hasFill) {
						l.shape.fillColor = l.shape.fillColor || l.style.color;
						l.shape.fillOpacity = l.shape.fillOpacity ?? 0.25;
					}
				});
				const on = !!live.shape?.hasFill;
				fillBtn.toggleClass('is-active', on);
				fillBtn.setText(fillText(on));
			});
		}

		bar.createDiv({ cls: 'betternotebook-shape-bar-sep' });
		const lockBtn = bar.createEl('button', {
			cls: 'betternotebook-shape-bar-btn',
			title: t('shape_bar_lock_tip'),
		});
		lockBtn.setText(`🔒 ${t('shape_bar_lock')}`);
		lockBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const s = active();
			if (s) this.setShapeLocked(s, true);
		});

		bar.createDiv({ cls: 'betternotebook-shape-bar-sep' });
		const deleteBtn = bar.createEl('button', {
			cls: 'betternotebook-shape-bar-btn is-danger',
			title: t('shape_delete'),
		});
		deleteBtn.setText('🗑️');
		deleteBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const s = active();
			if (s) this.deleteShapeStroke(s);
		});
	}

	private updateFloatingBarPosition(): void {
		const shape = this.activeShapeStroke?.shape;
		if (!shape) return;
		const outline = shapeOutlineBox(shape);
		let { minX, minY, maxX, maxY } = outline;
		const ui = 1 / Math.max(0.1, this.currentZoom);
		if (this.shapeRotateButtonEl) {
			const angle = shape.rotation ?? 0;
			const at = rotateButtonPoint(shapeCenter(shape), shapeLocalBox(shape), angle, ROTATE_BUTTON_OFFSET * ui);
			placeRotateButton(this.shapeRotateButtonEl, at, angle);
			// The bar keeps clear of the button
			const r = 20 * ui;
			minX = Math.min(minX, at.x - r);
			minY = Math.min(minY, at.y - r);
			maxX = Math.max(maxX, at.x + r);
			maxY = Math.max(maxY, at.y + r);
		}
		if (this.shapeMoveEl) {
			const at = this.moveHandlePoint(shape, ui);
			this.shapeMoveEl.style.left = `${at.x}px`;
			this.shapeMoveEl.style.top = `${at.y}px`;
			const r = 16 * ui;
			minX = Math.min(minX, at.x - r);
			minY = Math.min(minY, at.y - r);
			maxX = Math.max(maxX, at.x + r);
			maxY = Math.max(maxY, at.y + r);
		}
		if (!this.floatingBarEl) return;
		this.placeFloatingBar(this.floatingBarEl, minX, minY, maxX, maxY);
	}

	/** Puts a floating bar above the box (below it when there is no room), inside the visible part of the page. */
	private placeFloatingBar(bar: HTMLElement, minX: number, minY: number, maxX: number, maxY: number): void {
		// The bar keeps its size on screen (see --bnb-ui-scale), so its
		// measurements in page px shrink as the zoom grows
		const ui = 1 / Math.max(0.1, this.currentZoom);
		// Measured size (the layout size ignores the scale transform)
		const p = placeFloatingBar({
			box: { minX, minY, maxX, maxY },
			barWidth: (bar.offsetWidth || 270) * ui,
			barHeight: (bar.offsetHeight || 34) * ui,
			visible: this.visiblePageArea(),
			margin: 14 * ui,
			gap: 14 * ui,
		});
		bar.style.left = `${p.x}px`;
		bar.style.top = `${p.y}px`;
		bar.toggleClass('is-flipped-below', p.below);
	}

	/** The part of the page the scroll container shows, in page px (the whole page outside one). */
	private visiblePageArea(): { minX: number; minY: number; maxX: number; maxY: number } {
		const page = { minX: 0, minY: 0, maxX: this.cssWidth, maxY: this.cssHeight };
		const scroller = this.pageEl.closest('.betternotebook-scroll-container');
		if (!scroller) return page;
		const r = this.canvas.getBoundingClientRect();
		if (!r.width || !r.height) return page;
		const v = scroller.getBoundingClientRect();
		return pageAreaInView(
			{
				left: v.left,
				top: v.top,
				clientLeft: scroller.clientLeft,
				clientTop: scroller.clientTop,
				clientWidth: scroller.clientWidth,
				clientHeight: scroller.clientHeight,
			},
			r,
			this.cssWidth,
			this.cssHeight,
		);
	}

	/** Keeps open floating bars in view, e.g. after the notebook scrolled. */
	public refreshFloatingBars(): void {
		this.updateFloatingBarPosition();
		this.updateImageBarPosition();
		this.lassoManager.refreshBar();
		this.clipLayer.refreshBar();
		this.tapeLayer.refreshBar();
		this.textController.refreshChrome();
	}

	public deleteShapeStroke(stroke: Stroke): void {
		this.clearActiveShape();
		const bounds = this.strokeBounds(stroke);
		this.beginEdit();
		this.page.strokes = withoutItems(this.page.strokes, [stroke]);
		this.endEdit();
		this.requestRedraw(bounds);
		new Notice(t('shape_deleted_notice'), 1500);
	}

	private getApp(): App | undefined {
		return this.app ?? (this.win() as unknown as { app?: App }).app;
	}

	public openShapeOptions(stroke: Stroke): void {
		const app = this.getApp();
		if (!app) return;

		// The dialog works on a copy; it takes the shape's place with the first change
		const live = cloneStroke(stroke);
		let lastBounds = this.strokeBounds(stroke);
		let editing = false;

		const modal = new ShapeOptionsModal(
			app,
			live,
			() => {
				if (!editing) {
					const at = this.page.strokes.findIndex((s) => s === stroke || s.id === stroke.id);
					if (at === -1) return;
					editing = true;
					this.beginEdit();
					if (this.activeShapeStroke === this.page.strokes[at]) this.activeShapeStroke = live;
					this.page.strokes[at] = live;
				}
				if (live.shape) {
					live.bbox = computeShapeBoundingBox(live.shape, live.style.width);
				}
				invalidateStrokeCache(live);
				if (live.isLocked || live.shape?.isLocked) this.clearActiveShape();
				this.renderShapeLockBadges();
				this.requestRedraw(unionRect(lastBounds, this.strokeBounds(live)));
				lastBounds = this.strokeBounds(live);
				this.updateFloatingBarPosition();
			},
			() => {
				this.deleteShapeStroke(live);
			},
		);
		const originalOnClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			originalOnClose();
			if (editing) this.endEdit();
			editing = false;
		};
		modal.open();
	}

	public clearActiveShape(): void {
		this.activeShapeStroke = null;
		this.floatingBarEl = null;
		this.shapeRotateButtonEl = null;
		this.shapeMoveEl = null;
		this.imageBarEl = null;
		this.imageBarId = null;
		this.imageRotateButtonEl?.remove();
		this.imageRotateButtonEl = null;
		this.shapeOverlayEl.empty();
	}

	// ----------------------------------------------------
	// Images
	// ----------------------------------------------------

	public addImage(img: PageImage): void {
		this.beginEdit();
		this.page.images.push(img);
		this.endEdit();
		this.renderImages();
		this.requestRedraw(imageRect(img));
	}

	/**
	 * Looks up the image currently on the page. Copy-on-write edits (drag, crop,
	 * undo) replace image objects, so UI callbacks must never keep the object they
	 * were created with: they hold the id and resolve it when they run.
	 */
	private currentImage(id: string): PageImage | null {
		return this.page.images.find((i) => i.id === id) ?? null;
	}

	private deleteImage(id: string): void {
		const img = this.currentImage(id);
		if (!img) return;
		this.beginEdit();
		this.page.images = withoutItems(this.page.images, [img]);
		this.endEdit();
		this.imageElements.delete(img.id);
		this.renderImages();
		this.requestRedraw(imageRect(img));
	}

	private setImageLocked(id: string, locked: boolean): void {
		const img = this.currentImage(id);
		if (!img) return;
		this.editImage(img, (i) => {
			i.isLocked = locked;
		});
		new Notice(locked ? t('img_locked_notice') : t('img_unlocked_notice'));
	}

	private setImageLayer(id: string, layer: 'front' | undefined): void {
		const img = this.currentImage(id);
		if (!img) return;
		this.editImage(img, (i) => {
			if (layer) i.layer = layer;
			else delete i.layer;
		});
	}

	/**
	 * Shows the image's bar after a long press, styled like the shape bar:
	 * lock, front/back, crop, delete.
	 */
	private showImageBar(id: string): void {
		const img = this.currentImage(id);
		if (!img) return;
		this.clearActiveShape();
		// A touch long press can also send a contextmenu: no menu on top of the bar
		this.suppressContextMenuUntil = performance.now() + 1000;
		const bar = this.shapeOverlayEl.createDiv({ cls: 'betternotebook-shape-floating-bar' });
		this.imageBarEl = bar;
		this.imageBarId = id;
		bar.addEventListener('pointerdown', (e) => e.stopPropagation());
		const button = (text: string, title: string, onClick: () => void, danger = false) => {
			const btn = bar.createEl('button', { cls: `betternotebook-shape-bar-btn${danger ? ' is-danger' : ''}`, title, text });
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				onClick();
			});
		};
		const sep = () => bar.createDiv({ cls: 'betternotebook-shape-bar-sep' });

		button(
			img.isLocked ? `🔓 ${t('img_bar_unlock')}` : `🔒 ${t('shape_bar_lock')}`,
			img.isLocked ? t('canvas_unlock_position') : t('canvas_lock_position'),
			() => {
				this.setImageLocked(id, !this.currentImage(id)?.isLocked);
				this.showImageBar(id);
			},
		);
		sep();
		const inFront = img.layer === 'front';
		button(
			inFront ? `⬇️ ${t('img_bar_back')}` : `⬆️ ${t('img_bar_front')}`,
			inFront ? t('img_to_back') : t('img_to_front'),
			() => {
				this.setImageLayer(id, inFront ? undefined : 'front');
				this.showImageBar(id);
			},
		);
		sep();
		button(`✂️ ${t('img_bar_crop')}`, t('img_crop'), () => {
			this.hideImageBar();
			this.openCropModal(id);
		});
		sep();
		button(
			'🗑️',
			t('img_delete'),
			() => {
				this.hideImageBar();
				this.deleteImage(id);
			},
			true,
		);
		this.updateImageBarPosition();
	}

	private hideImageBar(): void {
		this.imageRotateButtonEl?.remove();
		this.imageRotateButtonEl = null;
		this.imageBarEl?.remove();
		this.imageBarEl = null;
		this.imageBarId = null;
	}

	private updateImageBarPosition(): void {
		if (!this.imageBarEl || !this.imageBarId) return;
		const img = this.currentImage(this.imageBarId);
		if (!img) {
			this.hideImageBar();
			return;
		}
		const ui = 1 / Math.max(0.1, this.currentZoom);
		const offset = ROTATE_BUTTON_OFFSET * ui;
		const b = imageBounds(img);
		const at = rotatePoint({ x: img.x + img.width / 2, y: img.y - offset }, imageCenter(img), img.rotation ?? 0);
		// Beside the bar (not inside the image's clipped overlay), turned with the image
		if (!img.isLocked) {
			this.imageRotateButtonEl ??= this.createImageRotateButton(img.id);
			placeRotateButton(this.imageRotateButtonEl, at, img.rotation ?? 0);
		} else {
			this.imageRotateButtonEl?.remove();
			this.imageRotateButtonEl = null;
		}
		const r = 20 * ui;
		this.placeFloatingBar(
			this.imageBarEl,
			Math.min(b.minX, at.x - r),
			Math.min(b.minY, at.y - r),
			Math.max(b.maxX, at.x + r),
			Math.max(b.maxY, at.y + r),
		);
	}

	private createImageRotateButton(id: string): HTMLElement {
		let live: PageImage | null = null;
		let turnStart = 0;
		const end = () => {
			if (!live) return;
			live = null;
			this.endGesture = null;
			this.endEdit();
		};
		return createRotateButton(this.shapeOverlayEl, {
			toPage: (e) => this.getCanvasPoint(e),
			ignores: (e) => this.isFingerForView(e),
			center: () => imageCenter(live ?? this.currentImage(id) ?? { x: 0, y: 0, width: 0, height: 0, id, src: '' }),
			begin: () => {
				const current = this.currentImage(id);
				if (!current) return false;
				this.beginEdit();
				live = this.detachImage(current);
				turnStart = live.rotation ?? 0;
				this.endGesture = end;
				return true;
			},
			turn: (delta) => {
				if (!live) return 0;
				const target = snapAngle(turnStart + delta, this.angleSnap());
				const before = imageRect(live);
				live.rotation = target === 0 ? undefined : target;
				const wrapper = this.imageOverlayEl.querySelector<HTMLElement>(`[data-image-id="${CSS.escape(id)}"]`);
				if (wrapper) wrapper.style.transform = target ? `rotate(${target}rad)` : '';
				this.requestRedraw(unionRect(before, imageRect(live)));
				this.updateImageBarPosition();
				return target;
			},
			end,
		});
	}

	private buildImageMenu(id: string): Menu {
		const menu = new Menu();
		const img = this.currentImage(id);
		if (!img) return menu;
		menu.addItem((item) =>
			item
				.setTitle(img.isLocked ? t('canvas_unlock_position') : t('canvas_lock_position'))
				.setIcon(img.isLocked ? 'unlock' : 'lock')
				.onClick(() => this.setImageLocked(id, !img.isLocked)),
		);
		const inFront = img.layer === 'front';
		menu.addItem((item) =>
			item
				.setTitle(inFront ? t('img_to_back') : t('img_to_front'))
				.setIcon(inFront ? 'send-to-back' : 'bring-to-front')
				.onClick(() => this.setImageLayer(id, inFront ? undefined : 'front')),
		);
		menu.addItem((item) =>
			item
				.setTitle(t('img_crop'))
				.setIcon('crop')
				.onClick(() => this.openCropModal(id)),
		);
		menu.addItem((item) =>
			item
				.setTitle(t('img_delete'))
				.setIcon('trash-2')
				.onClick(() => this.deleteImage(id)),
		);
		return menu;
	}

	public deselectAllImages(): void {
		this.imageOverlayEl
			.querySelectorAll('.betternotebook-image-wrapper')
			.forEach((el) => el.removeClass('is-selected'));
	}

	private addOverlayButton(
		wrapper: HTMLElement,
		cls: string,
		title: string,
		icon: string | null,
		onClick: () => void,
	): void {
		const btn = wrapper.createDiv({ cls, title });
		if (icon) setIcon(btn, icon);
		else btn.setText('✕');
		btn.addEventListener('pointerdown', (e) => e.stopPropagation());
		btn.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			onClick();
		});
	}

	public renderImages(): void {
		this.imageOverlayEl.empty();

		for (const img of this.page.images) {
			const wrapper = this.imageOverlayEl.createDiv({
				cls: 'betternotebook-image-wrapper',
				attr: { 'data-image-id': img.id },
			});
			wrapper.style.left = `${img.x}px`;
			wrapper.style.top = `${img.y}px`;
			wrapper.style.width = `${img.width}px`;
			wrapper.style.height = `${img.height}px`;
			if (img.rotation) wrapper.style.transform = `rotate(${img.rotation}rad)`;

			if (img.isLocked) {
				wrapper.addClass('is-locked');
				const lockBadge = wrapper.createDiv({
					cls: 'betternotebook-image-lock-badge',
					title: t('img_locked_badge'),
				});
				setIcon(lockBadge, 'lock');
				lockBadge.addEventListener('pointerdown', (e) => e.stopPropagation());
				lockBadge.addEventListener('click', (e) => {
					e.stopPropagation();
					this.setImageLocked(img.id, false);
				});
				lockBadge.addEventListener('pointerleave', (e: PointerEvent) => {
					const pt = this.getCanvasPoint(e);
					if (!this.isInImageCorner(img, pt.x, pt.y)) lockBadge.removeClass('is-visible');
				});
				continue;
			}

			wrapper.addClass('is-unlocked');
			this.addOverlayButton(wrapper, 'betternotebook-image-delete-btn', t('img_delete'), null, () =>
				this.deleteImage(img.id),
			);
			this.addOverlayButton(wrapper, 'betternotebook-image-lock-btn', t('canvas_lock_position'), 'unlock', () =>
				this.setImageLocked(img.id, true),
			);
			this.addOverlayButton(wrapper, 'betternotebook-image-crop-btn', t('img_crop'), 'crop', () =>
				this.openCropModal(img.id),
			);

			wrapper.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				e.stopPropagation();
				if (performance.now() < this.suppressContextMenuUntil) return;
				this.buildImageMenu(img.id).showAtMouseEvent(e);
			});

			const resizeHandle = wrapper.createDiv({
				cls: 'betternotebook-image-resize-handle',
				title: t('img_resize'),
			});
			this.attachImageInteractions(wrapper, img, resizeHandle);
		}
		this.updateImageBarPosition();
	}

	private openCropModal(id: string): void {
		const app = this.getApp();
		const img = this.currentImage(id);
		if (!app || !img) return;
		new ImageCropModal(app, img, (result) => {
			const live = this.currentImage(id);
			if (!live) return;
			this.imageElements.delete(id);
			this.editImage(live, (i) => {
				if (!i.originalSrc) {
					i.originalSrc = i.src;
					i.originalVaultPath = i.vaultPath;
				}
				i.src = result.croppedDataUrl;
				// The crop is new image data: it gets its own file on save.
				// Resetting to the original points back to the original's file.
				i.vaultPath = i.src === i.originalSrc ? i.originalVaultPath : undefined;
				// A turned image keeps its own top-left corner in place
				resizeImageKeepingCorner(i, result.newWidth, result.newHeight);
			});
		}).open();
	}

	private attachImageInteractions(wrapper: HTMLElement, img: PageImage, resizeHandle: HTMLElement): void {
		let mode: 'none' | 'drag' | 'resize' = 'none';
		let target = img;
		let pointer: number | null = null;
		// The edit (and the copy for undo) only starts once the image really moves,
		// so a plain click does not create an empty undo step
		let editing = false;
		let startX = 0;
		let startY = 0;
		let initialLeft = 0;
		let initialTop = 0;
		let initialW = 0;
		let initialH = 0;
		let screenScale = 1;
		// Holding still opens the menu; moving first drags as before
		const press = new LongPress(() => {
			if (!wrapper.isConnected) return;
			stop();
			this.showImageBar(img.id);
		});
		const stop = () => {
			if (pointer === null) return;
			pointer = null;
			mode = 'none';
			press.cancel();
			this.endGesture = null;
			if (editing) this.endEdit();
			editing = false;
		};

		wrapper.addEventListener('pointerdown', (e: PointerEvent) => {
			if (this.isRestingHand(e)) {
				press.cancel();
				return;
			}
			if (pointer !== null && pointer !== e.pointerId && e.pointerType !== 'pen') {
				// A second finger neither takes over the drag nor waits for the menu
				press.cancel();
				return;
			}
			this.hideImageBar();
			this.deselectAllImages();
			wrapper.addClass('is-selected');

			const el = e.target as HTMLElement;
			const isResize = el === resizeHandle;
			if (
				!isResize &&
				el.closest(
					'.betternotebook-image-delete-btn, .betternotebook-image-crop-btn, .betternotebook-image-lock-btn, .betternotebook-image-lock-badge',
				)
			) {
				return;
			}

			e.stopPropagation();
			// The right button opens the menu
			if (e.pointerType === 'mouse' && e.button !== 0) return;
			this.endGesture?.();
			const live = this.currentImage(img.id);
			if (!live) return;
			target = live;
			editing = false;
			pointer = e.pointerId;
			this.endGesture = stop;
			// In stylus-only mode a finger scrolls; resting it still opens the menu
			mode = this.isFingerForView(e) ? 'none' : isResize ? 'resize' : 'drag';
			if (!isResize && e.button === 0) press.down(e.pointerId, e.clientX, e.clientY);
			startX = e.clientX;
			startY = e.clientY;
			initialLeft = target.x;
			initialTop = target.y;
			initialW = target.width;
			initialH = target.height;
			const rect = this.canvas.getBoundingClientRect();
			screenScale = (rect.width || this.cssWidth) / this.cssWidth || 1;
			try {
				(isResize ? resizeHandle : wrapper).setPointerCapture(e.pointerId);
			} catch {
				// ignore capture error
			}
		});

		const onMove = (e: PointerEvent) => {
			if (e.pointerId !== pointer) return;
			if (releaseMissed(e)) {
				stop();
				return;
			}
			press.move(e.pointerId, e.clientX, e.clientY);
			if (mode === 'none') return;
			if (!editing) {
				// While a long press may still come, small wobbles do not drag
				if (press.isPending()) return;
				if (Math.hypot(e.clientX - startX, e.clientY - startY) < 2) return;
				this.beginEdit();
				target = this.detachImage(target);
				editing = true;
			}
			const before = imageRect(target);
			const dx = (e.clientX - startX) / screenScale;
			if (mode === 'drag') {
				const dy = (e.clientY - startY) / screenScale;
				target.x = Math.max(0, Math.min(this.cssWidth - 50, initialLeft + dx));
				target.y = Math.max(0, Math.min(this.cssHeight - 50, initialTop + dy));
				wrapper.style.left = `${target.x}px`;
				wrapper.style.top = `${target.y}px`;
			} else {
				const aspect = (initialW || 1) / (initialH || 1);
				const r = target.rotation ?? 0;
				let newW: number;
				if (r) {
					// Along the image's own width, its own top-left corner stays put
					const dy = (e.clientY - startY) / screenScale;
					newW = initialW + dx * Math.cos(r) + dy * Math.sin(r);
					target.x = initialLeft;
					target.y = initialTop;
					target.width = initialW;
					target.height = initialH;
				} else {
					newW = Math.min(this.cssWidth - target.x, initialW + dx);
				}
				const size = imageSizeForWidth(newW, aspect);
				resizeImageKeepingCorner(target, size.width, size.height);
				wrapper.style.left = `${target.x}px`;
				wrapper.style.top = `${target.y}px`;
				wrapper.style.width = `${target.width}px`;
				wrapper.style.height = `${target.height}px`;
			}
			this.requestRedraw(unionRect(before, imageRect(target)));
		};
		// Events on the resize handle bubble up to the wrapper
		wrapper.addEventListener('pointermove', onMove);

		const onEnd = (e: PointerEvent): void => {
			if (e.pointerId !== pointer) return;
			for (const el of [wrapper, resizeHandle]) {
				try {
					if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
				} catch {
					// ignore capture error
				}
			}
			stop();
		};
		wrapper.addEventListener('pointerup', onEnd);
		wrapper.addEventListener('pointercancel', onEnd);
		wrapper.addEventListener('lostpointercapture', onEnd);
	}
}
