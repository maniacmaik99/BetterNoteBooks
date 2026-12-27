export type DrawingTool = 'pen' | 'highlighter' | 'eraser' | 'shape' | 'lasso' | 'text' | 'tape';

export type LassoSelectionMode = 'freehand' | 'rectangle';

export interface LassoFilterSettings {
	all: boolean;
	handwriting: boolean;
	highlighter: boolean;
	shapes: boolean;
	images: boolean;
	/** Missing in settings saved before 1.9.1: counts as on. */
	texts?: boolean;
	/** Missing in settings saved before 1.11: counts as on. */
	tapes?: boolean;
}

export const DEFAULT_LASSO_FILTER: LassoFilterSettings = {
	all: true,
	handwriting: true,
	highlighter: true,
	shapes: true,
	images: true,
	texts: true,
	tapes: true,
};

export type PageFormat = 'a4' | 'a3' | 'a5' | 'letter';
export type PageOrientation = 'portrait' | 'landscape';
/** Paper patterns drawn by the plugin. */
export const PAGE_PATTERNS = ['ruled', 'grid', 'dotted', 'blank', 'cornell', 'music', 'weekly'] as const;
export type PagePattern = (typeof PAGE_PATTERNS)[number];
/** 'image' = the page's own `backgroundImage`; 'pdf' = a page of a PDF file (`pdf`). */
export type PageBackground = PagePattern | 'image' | 'pdf';

/** A page of a PDF file in the vault. */
export interface PdfPageRef {
	/** Vault path of the PDF. */
	path: string;
	/** 1-based page number. */
	page: number;
}

export interface BoundingBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface Point {
	x: number;
	y: number;
	pressure: number;
	time: number;
}

export type EraserMode = 'stroke' | 'precision';

/** Canvas resolution cap; lower = faster on machines without a GPU. */
export type RenderQuality = 'performance' | 'balanced' | 'quality';

/** What a pen button does: open the radial menu, or switch to a tool while held. */
export type PenButtonAction = 'none' | 'radial' | 'eraser' | 'highlighter' | 'lasso';
export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface StrokeStyle {
	color: string;
	width: number;
	tool: DrawingTool;
	smoothing: number;
	/** Set on pen strokes drawn with a pressure-capable stylus: width varies with pressure. */
	pressureSensitivity?: number;
	eraserMode?: EraserMode;
	eraserRadius?: number;
	dashStyle?: DashStyle;
	opacity?: number;
	hasFill?: boolean;
	fillColor?: string;
	fillOpacity?: number;
	lassoMode?: LassoSelectionMode;
	lassoFilter?: LassoFilterSettings;
}

export type ShapeType = 'line' | 'arc' | 'circle' | 'rectangle' | 'triangle' | 'polygon';

export interface ShapeHandle {
	id: string;
	x: number;
	y: number;
	role: 'start' | 'end' | 'mid' | 'corner' | 'radius';
}

export interface GeometricShape {
	type: ShapeType;
	handles: ShapeHandle[];
	isClosed: boolean;
	arcOffset?: { x: number; y: number }; // For lines bent into arcs
	center?: { x: number; y: number };
	radiusX?: number;
	radiusY?: number;
	/** Turn in radians (clockwise on the page) about the shape centre; frame for handles and the rotate button */
	rotation?: number;
	dashStyle?: DashStyle;
	opacity?: number;
	hasFill?: boolean;
	fillColor?: string;
	fillOpacity?: number;
	isLocked?: boolean;
}

export interface Stroke {
	id: string;
	points: Point[];
	style: StrokeStyle;
	bbox?: BoundingBox;
	shape?: GeometricShape;
	isLocked?: boolean;
}

export interface PageImage {
	id: string;
	src: string;
	originalSrc?: string;
	/** Vault file holding the image (src is then only a runtime URL) */
	vaultPath?: string;
	/** Vault file holding the uncropped original */
	originalVaultPath?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	isLocked?: boolean;
	/** 'front': drawn over the ink. Missing: under the ink. */
	layer?: 'front';
	/** Turn in radians (clockwise on the page) about the centre of the box */
	rotation?: number;
}

export interface PageDimensions {
	width: number;
	height: number;
}

export const PAGE_FORMAT_DIMENSIONS: Record<PageFormat, PageDimensions> = {
	a4: { width: 794, height: 1123 },
	a5: { width: 559, height: 794 },
	a3: { width: 1123, height: 1587 },
	letter: { width: 816, height: 1056 },
};

export interface TextRun {
	text: string;
	bold?: true;
	italic?: true;
	underline?: true;
	strike?: true;
	/** Missing = box default colour. */
	color?: string;
	/** Background colour behind the run. */
	highlight?: string;
	/** Font id; missing = box default font. */
	font?: string;
	/** Points; missing = box default size (headings scale it). */
	size?: number;
}

/** On every block; missing = start of the text direction. */
export type Align = 'left' | 'center' | 'right' | 'justify';

export type TextBlock =
	| { type: 'p'; align?: Align; runs: TextRun[] }
	| { type: 'h'; level: 1 | 2 | 3; align?: Align; runs: TextRun[] }
	| {
			type: 'li';
			list: 'bullet' | 'number' | 'check';
			indent: 0 | 1 | 2;
			checked?: boolean;
			align?: Align;
			runs: TextRun[];
	  };

/** Callout type of a box (like Obsidian callouts). */
export type CalloutType = 'note' | 'keypoint' | 'important' | 'tip' | 'question' | 'example' | 'warning' | 'quote';

export interface TextBoxStyle {
	/** Page px (0 = square). */
	radius: number;
	/** Missing = no border. */
	borderColor?: string;
	/** Page px. */
	borderWidth: number;
	/** Missing = transparent. */
	background?: string;
	/** 0..1 */
	backgroundOpacity: number;
	/** Page px. */
	padding: number;
	/** Id of the preset it came from (for the picker's highlight only). */
	preset?: string;
	/** Missing = a normal box; an unknown value is treated as missing. */
	callout?: CalloutType;
	/** The callout header's own title (plain text, ≤ 200 chars); missing or empty = the type's name. */
	calloutTitle?: string;
}

export interface PageText {
	id: string;
	/** Top-left of the box, page units (CSS px). */
	x: number;
	y: number;
	/** Outer width, page units. The height is computed by the layout. */
	width: number;
	blocks: TextBlock[];
	/** Default font id ('default' = Obsidian text font). */
	fontFamily: string;
	/** Default size in points (12). */
	fontSize: number;
	/** Default text colour (hex). */
	color: string;
	style: TextBoxStyle;
	/** Radians, clockwise, about the box centre (like PageImage). */
	rotation?: number;
	/** Missing = behind the ink. */
	layer?: 'front';
	isLocked?: boolean;
}

/** An excerpt of a page that a note can show on its own. Page px. */
export interface PageClip {
	id: string;
	name: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * A strip of study tape. Always above everything else on the page, and only
 * shown in the notebook itself. Page px. Immutable: every change makes a new one.
 */
export interface PageTape {
	id: string;
	points: Point[];
	width: number;
	color: string;
	/** What is written on the strip, in page coordinates. */
	strokes: Stroke[];
}

export interface NotebookPage {
	id: string;
	pageNumber: number;
	title: string;
	group?: string;
	format: PageFormat;
	orientation: PageOrientation;
	background: PageBackground;
	/** Paper template from an image file, fitted to the page (background 'image'). */
	backgroundImage?: PageImage;
	/** PDF page shown as the background (background 'pdf'); kept when another background is picked. */
	pdf?: PdfPageRef;
	/** Page size in CSS px; overrides format and orientation (pages imported from a PDF). */
	size?: PageDimensions;
	strokes: Stroke[];
	images: PageImage[];
	/** Missing = no text boxes. */
	texts?: PageText[];
	/** Missing = no excerpts. */
	clips?: PageClip[];
	/** Missing = no study tape. Later entries lie on top. */
	tapes?: PageTape[];
}

export interface NotebookDocument {
	id: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	version: number;
	pages: NotebookPage[];
	groups: string[];
}

export interface BetterNotebookSettings {
	defaultColor: string;
	defaultWidth: number;
	smoothingFactor: number;
	pressureSensitivity: number;
	defaultPageFormat: PageFormat;
	defaultOrientation: PageOrientation;
	defaultBackground: PagePattern;
	autosaveIntervalSeconds: number;
	customColors: string[];
	shapeRecognitionEnabled: boolean;
	shapeHoldDurationMs: number;
	eraserMode: EraserMode;
	eraserRadius: number;
	defaultDashStyle: DashStyle;
	penDashStyle?: DashStyle;
	highlighterDashStyle?: DashStyle;
	shapeDashStyle?: DashStyle;
	defaultOpacity: number;
	defaultShapeFill: boolean;
	defaultShapeFillOpacity: number;
	stylusOnlyMode: boolean;
	zoomAdaptiveStrokeWidth: boolean;
	notebooksFolder: string;
	lastActiveNotebookPath: string;
	penWidthSlots: [number, number];
	penActiveSlotIndex: number;
	eraserRadiusSlots: [number, number];
	eraserActiveSlotIndex: number;
	language: string;
	renderQuality: RenderQuality;
	penBarrelAction: PenButtonAction;
	penEraserAction: PenButtonAction;
	radialLongPress: boolean;
	/** What the right mouse button does on an empty spot of the page. */
	mouseRightAction: PenButtonAction;
	toolbarHidden: boolean;
	showPageThumbnails: boolean;
	storeImagesAsFiles: boolean;
	/** Show the frames of excerpts with every tool, not only with the lasso. */
	showClips: boolean;
	/** Colours of the study tape, separate from the pen colours. */
	tapeColors: string[];
	tapeColor: string;
	tapeWidthSlots: [number, number];
	tapeActiveSlotIndex: number;
	/** Lines, corners and turns snap to every multiple of the step, when they come within the range (degrees). */
	angleSnapEnabled: boolean;
	angleSnapStep: number;
	angleSnapRange: number;
	/** Show the angle beside the pen while a line or corner is dragged. */
	showAngles: boolean;
	/** Defaults for new text boxes (Text tool options). */
	textDefaults: TextDefaults;
}

/** Font id, size in points and design preset id for new text boxes. */
export interface TextDefaults {
	font: string;
	size: number;
	preset: string;
}

export const DEFAULT_TEXT_DEFAULTS: TextDefaults = { font: 'default', size: 12, preset: 'plain' };

export const DEFAULT_PALETTE_COLORS = [
	'#242424', // Klassisches Schwarz
	'#1a56db', // Tinte Blau
	'#d92525', // Korrektur Rot
	'#16a34a', // Smaragd Grün
	'#eab308', // Textmarker Gelb
	'#ec4899', // Pink
	'#8b5cf6', // Lila
	'#06b6d4', // Türkis
];

/** Pastel colours for study tape. */
export const DEFAULT_TAPE_COLORS = ['#FDE9A9', '#F8C8DC', '#BFDDF5', '#C5EBD0', '#DCCEF5', '#FBD3B6'];

export const DEFAULT_SETTINGS: BetterNotebookSettings = {
	defaultColor: '#242424',
	defaultWidth: 2.5,
	smoothingFactor: 0.35,
	pressureSensitivity: 2.0,
	defaultPageFormat: 'a4',
	defaultOrientation: 'portrait',
	defaultBackground: 'ruled',
	autosaveIntervalSeconds: 3,
	customColors: [...DEFAULT_PALETTE_COLORS],
	shapeRecognitionEnabled: true,
	shapeHoldDurationMs: 450,
	eraserMode: 'precision',
	eraserRadius: 16,
	defaultDashStyle: 'solid',
	penDashStyle: 'solid',
	highlighterDashStyle: 'solid',
	shapeDashStyle: 'solid',
	defaultOpacity: 1.0,
	defaultShapeFill: false,
	defaultShapeFillOpacity: 0.25,
	stylusOnlyMode: false,
	zoomAdaptiveStrokeWidth: true,
	notebooksFolder: 'Notebooks',
	lastActiveNotebookPath: '',
	penWidthSlots: [1.8, 4.0],
	penActiveSlotIndex: 0,
	eraserRadiusSlots: [12, 28],
	tapeColors: [...DEFAULT_TAPE_COLORS],
	tapeColor: DEFAULT_TAPE_COLORS[0]!,
	tapeWidthSlots: [36, 60],
	tapeActiveSlotIndex: 0,
	eraserActiveSlotIndex: 0,
	language: 'auto',
	renderQuality: 'balanced',
	penBarrelAction: 'radial',
	penEraserAction: 'eraser',
	radialLongPress: true,
	mouseRightAction: 'radial',
	toolbarHidden: false,
	showPageThumbnails: true,
	storeImagesAsFiles: true,
	showClips: true,
	angleSnapEnabled: true,
	angleSnapStep: 45,
	angleSnapRange: 3,
	showAngles: true,
	textDefaults: { ...DEFAULT_TEXT_DEFAULTS },
};
