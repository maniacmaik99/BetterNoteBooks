import { App, TextFileView, WorkspaceLeaf, setIcon, Notice, TFile, TFolder, Menu, Scope, normalizePath } from 'obsidian';
import { pdfSourceFor } from '../pdf/pdf-source';
import type BetterNotebookPlugin from '../main';
import {
	StrokeStyle,
	DrawingTool,
	PageImage,
	NotebookPage,
	PageFormat,
	PageBackground,
	PageOrientation,
	PagePattern,
	PAGE_PATTERNS,
	EraserMode,
	DashStyle,
	LassoSelectionMode,
	DEFAULT_LASSO_FILTER,
	DEFAULT_PALETTE_COLORS,
	DEFAULT_SETTINGS,
	PageDimensions,
	PageText,
} from '../types';
import { PageCanvas, InkSettings } from '../engine/page-canvas';
import { RadialMenu } from './radial-menu';
import { LassoManager } from '../engine/lasso-manager';
import { NotebookEngine, NotebookAction } from '../engine/notebook-engine';
import { NotebookSidebar } from './notebook-sidebar';
import { defaultNotebookName, FolderExistsError, NotebookStore } from '../storage/notebook-store';
import { NotebookFolder, folderContents, folderLabel, listFolders } from '../storage/notebook-folders';
import { ConfirmModal } from './confirm-modal';
import { rewritePdfPaths } from '../pdf/pdf-references';
import { PdfImportModal } from './pdf-import-modal';
import { closestFormat, newPageSize } from '../utils/geometry';
import { PageSettingsModal } from './page-settings-modal';
import { DefaultPageSettingsModal } from './default-page-settings-modal';
import { ColorPickerModal } from './color-picker-modal';
import { ExportModal } from './export-modal';
import { patternLabel } from './page-patterns';
import { VaultImageModal } from './vault-image-modal';
import { findEmbeddedPage } from './page-embed';
import { clipSubpath, findClip } from '../clips/page-clips';
import { ImageFiles, downscaleImage, mimeForExtension } from '../storage/image-files';
import { ZoomController } from './zoom-controller';
import { PromptModal } from './prompt-modal';
import { LassoPopover } from './lasso-popover';
import { textDefaultsOf, textEditorShortcut } from '../text/text-controller';
import { angleSnapOf } from '../utils/angle-snap';
import { addTapeColor, removeTapeColor, selectTapeColor, setTapeWidth, tapeColorsOf, tapeDotSize, tapeStyleOf, tapeWidthsOf } from '../tape/tape-settings';
import { mergeOpenTexts } from '../text/text-session';
import {
	PenPopover,
	HighlighterPopover,
	EraserPopover,
	ShapePopover,
	AnglePopover,
	SizeAdjustmentPopover,
	TextPopover,
} from './tool-popovers';
import { t, isRtl } from '../i18n';
import { ToolbarFit } from './toolbar-fit';
import { renderSaveStatus, type SaveStatus } from './save-status';

export const VIEW_TYPE_DRAWING = 'drawing-view';

function newTemplateId(): string {
	return `paper_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
}

export class DrawingView extends TextFileView {
	private plugin: BetterNotebookPlugin;
	private engine: NotebookEngine;
	private store: NotebookStore;

	// UI Elements
	private rootContainerEl!: HTMLElement;
	private toolbarEl!: HTMLElement;
	private toolbarFit: ToolbarFit | null = null;
	private mainContentEl!: HTMLElement;
	private scrollContainerEl!: HTMLElement;
	private zoomSizerEl!: HTMLElement;
	private zoomContentEl!: HTMLElement;
	private zoomController!: ZoomController;
	private zoomBadgeEl: HTMLElement | null = null;
	private sidebar!: NotebookSidebar;
	private sidebarVisible = true;
	private notebookTitleEl: HTMLElement | null = null;
	private folderTitleEl: HTMLElement | null = null;
	private saveStatusEl: HTMLElement | null = null;
	private lassoPopover: LassoPopover | null = null;
	private penPopover: PenPopover | null = null;
	private highlighterPopover: HighlighterPopover | null = null;
	private eraserPopover: EraserPopover | null = null;
	private shapePopover: ShapePopover | null = null;
	private anglePopover: AnglePopover | null = null;
	private angleBtn: HTMLElement | null = null;
	private textPopover: TextPopover | null = null;
	private sizeSlotsGroupEl: HTMLElement | null = null;
	private sizeAdjustmentPopover: SizeAdjustmentPopover | null = null;

	// Tool-specific Dash Styles (default: solid)
	private penDashStyle: DashStyle = 'solid';
	private highlighterDashStyle: DashStyle = 'solid';
	private shapeDashStyle: DashStyle = 'solid';

	// Opacity is kept per tool (the highlighter slider must not change the pen)
	private highlighterOpacity = 1.0;
	private shapeOpacity = 1.0;

	// Pages currently near the viewport (maintained by the IntersectionObserver)
	private visiblePageIds = new Set<string>();

	// Radial menu & hideable toolbar
	private radialMenu: RadialMenu | null = null;
	private imageFiles = new ImageFiles(this.app);
	private selectToolFn: ((tool: DrawingTool) => void) | null = null;
	/** Updates what the tool buttons say. They stay the same elements: an open popover hangs on them. */
	private refreshToolItems: (() => void) | null = null;
	private floatingControlsEl: HTMLElement | null = null;
	private scrollFrame: number | null = null;
	private isSaving = false;
	private hasUnsavedChanges = false;
	/** The text of a file that could not be read. While it is set nothing is shown or written. */
	private unreadable: string | null = null;
	private unreadableEl: HTMLElement | null = null;

	// Page navigation controls
	private pageIndicatorEl: HTMLElement | null = null;
	private prevPageBtn: HTMLButtonElement | null = null;
	private nextPageBtn: HTMLButtonElement | null = null;

	// Page instances & virtual scrolling for low-end hardware
	private pageCanvases: Map<string, PageCanvas> = new Map();
	private intersectionObserver: IntersectionObserver | null = null;
	private activePageId: string | null = null;
	private bottomAddButtonEl: HTMLElement | null = null;
	private stylusOnlyMode: boolean = false;

	// Dropdown menu toggle state (3-click cycle)
	private activeMenuToolId: string | null = null;
	private activeMenuClosedAt = 0;
	private currentOpenMenu: Menu | null = null;

	private currentStyle: StrokeStyle;
	private colorButtonsContainerEl: HTMLElement | null = null;
	private colorSliderViewportEl: HTMLElement | null = null;
	private colorPrevBtn: HTMLButtonElement | null = null;
	private colorNextBtn: HTMLButtonElement | null = null;
	private isColorDragging = false;
	/** Uncovered study tapes. Only here, never saved: opening a notebook covers them all. */
	private readonly openTapes = new Set<string>();

	constructor(leaf: WorkspaceLeaf, plugin: BetterNotebookPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.store = new NotebookStore(plugin.app, plugin);

		// Undo / redo keys while this notebook has focus (not in Markdown notes)
		this.scope = new Scope(this.app.scope);
		// In a text field (page search, page title) the keys keep editing the text
		const typing = () => {
			const el = this.containerEl.ownerDocument.activeElement;
			return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable === true;
		};
		// In an open text box the keys are the box's own: its undo history and its formats
		const undo = (evt: KeyboardEvent): boolean => {
			if (textEditorShortcut(evt)) return false;
			if (typing()) return true;
			this.historyStep(false);
			return false;
		};
		const redo = (evt: KeyboardEvent): boolean => {
			if (textEditorShortcut(evt)) return false;
			if (typing()) return true;
			this.historyStep(true);
			return false;
		};
		this.scope.register(['Mod'], 'z', undo);
		this.scope.register(['Mod', 'Shift'], 'z', redo);
		this.scope.register(['Mod'], 'y', redo);
		// Obsidian's hotkeys (Mod+B toggle bold, Mod+I italics) would take these before the text box
		for (const key of ['b', 'i', 'u']) this.scope.register(['Mod'], key, (evt) => !textEditorShortcut(evt));

		this.stylusOnlyMode = plugin.settings?.stylusOnlyMode ?? false;

		// Respect user's default settings when instantiating new notebook
		this.engine = new NotebookEngine(
			undefined,
			plugin.settings?.defaultPageFormat || 'a4',
			plugin.settings?.defaultOrientation || 'portrait',
			plugin.settings?.defaultBackground || 'ruled',
		);

		const penSlots: [number, number] = plugin.settings?.penWidthSlots || [1.8, 4.0];
		const penActiveIdx = plugin.settings?.penActiveSlotIndex ?? 0;
		const eraserSlots: [number, number] = plugin.settings?.eraserRadiusSlots || [12, 28];
		const eraserActiveIdx = plugin.settings?.eraserActiveSlotIndex ?? 0;

		this.penDashStyle = plugin.settings?.penDashStyle || 'solid';
		this.highlighterDashStyle = plugin.settings?.highlighterDashStyle || 'solid';
		this.shapeDashStyle = plugin.settings?.shapeDashStyle || 'solid';
		this.shapeOpacity = plugin.settings?.defaultOpacity ?? 1.0;

		this.currentStyle = {
			color: plugin.settings?.defaultColor || '#242424',
			width: penSlots[penActiveIdx] || plugin.settings?.defaultWidth || 2.5,
			tool: 'pen',
			smoothing: plugin.settings?.smoothingFactor ?? 0.35,
			eraserMode: plugin.settings?.eraserMode || 'precision',
			eraserRadius: eraserSlots[eraserActiveIdx] || plugin.settings?.eraserRadius || 16,
			dashStyle: this.penDashStyle,
			opacity: 1.0,
			hasFill: plugin.settings?.defaultShapeFill ?? false,
			fillOpacity: plugin.settings?.defaultShapeFillOpacity ?? 0.25,
		};
	}

	public getViewType(): string {
		return VIEW_TYPE_DRAWING;
	}

	public override getDisplayText(): string {
		return this.file ? this.file.basename : (this.engine?.getDocument().title || 'BetterNoteBooks');
	}

	public override getIcon(): string {
		return 'pencil';
	}

	public override canAcceptExtension(extension: string): boolean {
		return extension === 'bnp';
	}

	public getViewData(): string {
		if (this.unreadable !== null) return this.unreadable;
		// Text typed into an open box is saved too (the box stays open)
		this.pageCanvases.forEach((pc) => pc.syncTextForSave());
		return this.engine.serialize(false, this.imageFiles.replacer());
	}

	/** Ends text editing on every page, so its undo step lands in this notebook's history. */
	private commitOpenText(): void {
		this.pageCanvases.forEach((pc) => pc.commitText());
	}

	/** The file is saved here before the view closes or shows another file: commit open text first. */
	public override async onUnloadFile(file: TFile): Promise<void> {
		this.commitOpenText();
		await super.onUnloadFile(file);
	}

	/** Moves embedded images into vault files before the notebook is written. */
	private async externalizeImages(): Promise<void> {
		if (!this.plugin.settings?.storeImagesAsFiles || !this.file) return;
		try {
			await this.imageFiles.externalize(this.engine.getDocument(), this.file.path, this.file.basename);
		} catch (err) {
			console.error('BetterNoteBooks: storing images as files failed', err);
		}
	}

	/** Loads images stored as files, then redraws the pages that show them. */
	private async loadImageFiles(): Promise<void> {
		const engine = this.engine;
		const sourcePath = this.file?.path ?? '';
		const changed = await this.imageFiles.loadDocument(engine.getDocument(), sourcePath);
		if (engine !== this.engine) return; // another notebook was opened meanwhile
		for (const pageId of changed) {
			this.pageCanvases.get(pageId)?.refresh();
			this.sidebar?.invalidatePage(pageId);
		}
	}

	public setViewData(data: string, clear: boolean): void {
		// The file may be reloaded from disk while a box is open: its typed text is kept
		const openEdits: { pageId: string; box: PageText }[] = [];
		this.pageCanvases.forEach((pc, pageId) => {
			const box = pc.openTextEdit();
			if (box) openEdits.push({ pageId, box });
		});
		// Before the engine is replaced: the open box belongs to the old notebook
		this.commitOpenText();
		// Another file is opened; a reload of the same one keeps what is uncovered
		if (clear) this.openTapes.clear();
		const oldEngine = this.engine;
		// Without readable content on screen there is nothing a damaged or empty file could replace
		const fresh = clear || this.unreadable !== null;
		this.unreadable = null;
		if (data && data.trim()) {
			try {
				const doc = NotebookEngine.deserialize(data);
				this.engine = new NotebookEngine(doc);
			} catch (e) {
				// Only the kind of error: a JSON error message quotes the notebook
				console.error('BetterNoteBooks: the notebook file cannot be read:', e instanceof Error ? e.name : 'unknown error');
				if (fresh) {
					this.unreadable = data;
					this.engine = new NotebookEngine();
					this.engine.getDocument().pages = [];
				}
			}
		} else if (fresh) {
			this.engine = new NotebookEngine(
				undefined,
				this.plugin.settings?.defaultPageFormat || 'a4',
				this.plugin.settings?.defaultOrientation || 'portrait',
				this.plugin.settings?.defaultBackground || 'ruled',
			);
		}

		if (this.file) {
			this.plugin.settings.lastActiveNotebookPath = this.file.path;
			void this.plugin.saveSettings();
		}

		void this.loadImageFiles();

		// Only into the same notebook reloaded (not a file being opened: clear; page ids match)
		const kept = !clear && this.engine !== oldEngine && mergeOpenTexts(this.engine.getPages(), openEdits) > 0;

		if (this.rootContainerEl) {
			this.sidebar?.setEngine(this.engine);
			this.updateNotebookTitleUI();
			if (this.activePageId && !this.engine.getPage(this.activePageId)) this.activePageId = null;
			this.renderAllPages();
			this.sidebar?.setActivePageId(this.activePageId);
			this.updatePageIndicator();
			this.updateSaveStatus('saved');
			this.applyPendingSubpath();
		}
		if (kept) this.scheduleSave();
	}

	public clear(): void {
		this.commitOpenText();
		this.openTapes.clear();
		this.engine = new NotebookEngine(
			undefined,
			this.plugin.settings?.defaultPageFormat || 'a4',
			this.plugin.settings?.defaultOrientation || 'portrait',
			this.plugin.settings?.defaultBackground || 'ruled',
		);
		this.unreadable = null;
		this.renderUnreadableMessage();
		this.destroyPages();
		releaseUnusedPdfs(this.app);
	}

	/** PDF paths this notebook shows. */
	public pdfPaths(): string[] {
		return this.engine.getPages().flatMap((p) => (p.background === 'pdf' && p.pdf ? [p.pdf.path] : []));
	}

	public async onOpen(): Promise<void> {
		// Keep the folder and notebook labels right when files or folders are renamed
		this.registerEvent(
			this.app.vault.on('rename', (renamed) => {
				const open = this.file;
				if (open && (renamed === open || open.path.startsWith(`${renamed.path}/`))) {
					this.updateNotebookTitleUI();
					// Reopen this notebook at its new path after a restart
					if (this.plugin.settings.lastActiveNotebookPath !== open.path) {
						this.plugin.settings.lastActiveNotebookPath = open.path;
						void this.plugin.saveSettings();
					}
				}
			}),
		);
		this.contentEl.empty();
		this.rootContainerEl = this.contentEl.createDiv({
			cls: 'betternotebook-view-root',
		});
		if (isRtl()) {
			this.rootContainerEl.setAttribute('dir', 'rtl');
		}

		// 1. Render GoodNotes-style toolbar
		this.toolbarEl = this.rootContainerEl.createDiv({
			cls: 'betternotebook-toolbar',
		});
		this.renderToolbar();

		// 2. Render Main workspace (Sidebar + Vertical Scroll Area)
		this.mainContentEl = this.rootContainerEl.createDiv({
			cls: 'betternotebook-workspace',
		});

		// Sidebar
		this.sidebar = new NotebookSidebar(
			this.plugin.app,
			this.mainContentEl,
			this.engine,
			{
				onSelectPage: (pageId) => this.scrollToPage(pageId),
				onAddPage: () => this.addNewPage(),
				onDeletePage: (pageId) => this.deletePage(pageId),
				onDuplicatePage: (pageId) => this.duplicatePage(pageId),
				onGroupChanged: (pageId, group) => {
					this.engine.setPageGroup(pageId, group);
					this.scheduleSave();
				},
				onFormatChangeRequested: (pageId) => this.openPageSettings(pageId),
				onCopyEmbedLink: (pageId) => this.copyEmbedLink(pageId),
				onExportPage: (pageId) => this.openExport(pageId),
			},
		);
		this.sidebar.setShowThumbnails(this.plugin.settings?.showPageThumbnails ?? true);

		// Vertical Multi-Page Scroll View
		this.scrollContainerEl = this.mainContentEl.createDiv({
			cls: 'betternotebook-scroll-container',
		});

		this.zoomSizerEl = this.scrollContainerEl.createDiv({
			cls: 'betternotebook-zoom-sizer',
		});

		this.zoomContentEl = this.zoomSizerEl.createDiv({
			cls: 'betternotebook-zoom-content',
		});

		this.zoomController = new ZoomController({
			scrollContainerEl: this.scrollContainerEl,
			zoomSizerEl: this.zoomSizerEl,
			zoomContentEl: this.zoomContentEl,
			minZoom: 0.25,
			maxZoom: 4.0,
			initialZoom: 1.0,
			stylusOnlyMode: this.stylusOnlyMode,
			onZoomChanged: (zoom) => {
				this.updateZoomBadge(zoom);
				this.pageCanvases.forEach((pc) => pc.setZoom(zoom));
			},
			onGestureEnd: () => {
				// Re-render at the new resolution only once the gesture is over
				this.pageCanvases.forEach((pc) => pc.updateResolution());
			},
			cancelActiveStrokes: () => {
				this.cancelActiveStrokes();
			},
			isUnderTape: (e) => [...this.pageCanvases.values()].some((pc) => pc.isPagePress(e)),
		});

		this.scrollContainerEl.addEventListener(
			'scroll',
			() => {
				if (this.scrollFrame !== null) return;
				this.scrollFrame = window.requestAnimationFrame(() => {
					this.scrollFrame = null;
					this.onContainerScroll();
				});
			},
			{ passive: true },
		);

		// Setup IntersectionObserver for low-end hardware performance
		this.setupIntersectionObserver();

		// Clipboard paste (Ctrl+V / Cmd+V) for images and Lasso elements
		this.registerDomEvent(this.containerEl, 'paste', (e: ClipboardEvent) => {
			// Pasting into a text box is the editor's own
			if ((e.target as HTMLElement | null)?.closest?.('.betternotebook-text-editor')) return;
			const items = e.clipboardData?.items;
			let handledImage = false;
			if (items) {
				for (let i = 0; i < items.length; i++) {
					const item = items[i];
					if (item && item.type.startsWith('image/')) {
						const file = item.getAsFile();
						if (file) {
							handledImage = true;
							e.preventDefault();
							const reader = new FileReader();
							reader.onload = () => {
								const dataUrl = reader.result as string;
								this.insertImageToActivePage(dataUrl);
							};
							reader.readAsDataURL(file);
							break;
						}
					}
				}
			}

			if (!handledImage && LassoManager.clipboard) {
				e.preventDefault();
				this.pasteLassoClipboard();
			}
		});

		// Drag and drop images onto notebook
		this.registerDomEvent(this.scrollContainerEl, 'dragover', (e: DragEvent) => {
			if (e.dataTransfer?.types.includes('Files')) {
				e.preventDefault();
			}
		});
		this.registerDomEvent(this.scrollContainerEl, 'drop', (e: DragEvent) => {
			const files = e.dataTransfer?.files;
			if (files && files.length > 0) {
				for (let i = 0; i < files.length; i++) {
					const file = files[i];
					if (file && file.type.startsWith('image/')) {
						e.preventDefault();
						const reader = new FileReader();
						reader.onload = () => {
							const dataUrl = reader.result as string;
							this.insertImageToActivePage(dataUrl);
						};
						reader.readAsDataURL(file);
						break;
					}
				}
			}
		});

		this.applyToolbarVisibility();

		// Render all pages
		this.renderAllPages();
	}

	private setupIntersectionObserver(): void {
		this.intersectionObserver = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const pageId = entry.target.getAttribute('data-page-id');
					if (!pageId) continue;

					if (entry.isIntersecting) {
						this.visiblePageIds.add(pageId);
					} else {
						this.visiblePageIds.delete(pageId);
					}
					// Off-screen pages release their pixel memory; nearby pages render ahead of time
					this.pageCanvases.get(pageId)?.setVisibility(entry.isIntersecting);
				}
				this.onContainerScroll();
			},
			{
				root: this.scrollContainerEl,
				rootMargin: '100% 0px 100% 0px',
				threshold: 0,
			},
		);
	}

	public onLanguageChanged(): void {
		if (this.rootContainerEl) {
			this.rootContainerEl.setAttribute('dir', isRtl() ? 'rtl' : 'ltr');
		}
		this.renderToolbar();
		this.sidebar?.refreshAll();
		this.pageCanvases.forEach((pc, pageId) => {
			pc.updateHeader();
			// Callout default titles are drawn in the language: thumbnails too
			if (pc.onLanguageChanged()) this.sidebar?.invalidatePage(pageId);
		});
		this.updateNotebookTitleUI();
		this.updatePageIndicator();
		this.renderUnreadableMessage();
	}

	private renderToolbar(): void {
		this.toolbarEl.empty();

		// Three zones: navigation (start), the pen case (center), page/view (end).
		// On narrow panes the center zone moves to its own row (see styles.css).
		const startZone = this.toolbarEl.createDiv({ cls: 'betternotebook-toolbar-zone is-start' });
		const centerZone = this.toolbarEl.createDiv({ cls: 'betternotebook-toolbar-zone is-center' });
		const endZone = this.toolbarEl.createDiv({ cls: 'betternotebook-toolbar-zone is-end' });

		// Sidebar Toggle
		const sidebarToggleBtn = startZone.createEl('button', {
			cls: `betternotebook-tool-btn ${this.sidebarVisible ? 'is-active' : ''}`,
			title: t('toolbar_toggle_sidebar'),
		});
		setIcon(sidebarToggleBtn, 'panel-left');
		sidebarToggleBtn.addEventListener('click', () => {
			this.sidebarVisible = !this.sidebarVisible;
			sidebarToggleBtn.toggleClass('is-active', this.sidebarVisible);
			this.mainContentEl.toggleClass(
				'sidebar-hidden',
				!this.sidebarVisible,
			);
		});

		// Notebook Selector Dropdown
		this.renderNotebookSelector(startZone);

		// Undo & Redo (next to the notebook, like in most note apps)
		const historyGroup = startZone.createDiv({
			cls: 'betternotebook-toolbar-group history',
		});

		const undoBtn = historyGroup.createEl('button', {
			cls: 'betternotebook-action-btn is-directional',
			title: t('toolbar_undo'),
		});
		setIcon(undoBtn, 'undo-2');
		undoBtn.addEventListener('click', () => {
			this.historyStep(false);
		});

		const redoBtn = historyGroup.createEl('button', {
			cls: 'betternotebook-action-btn is-directional',
			title: t('toolbar_redo'),
		});
		setIcon(redoBtn, 'redo-2');
		redoBtn.addEventListener('click', () => {
			this.historyStep(true);
		});

		// Tools Group (Pen, Highlighter, Eraser, Shapes)
		const toolsGroup = centerZone.createDiv({
			cls: 'betternotebook-toolbar-group tools',
		});

		interface ToolItem {
			tool: DrawingTool;
			wrapper: HTMLElement;
			btn: HTMLElement;
			/** Missing for a tool without options. */
			caret: HTMLElement | null;
			refresh: () => void;
		}

		const createToolItem = (
			tool: DrawingTool,
			iconName: string,
			tooltip: () => string,
			hasOptions = true,
		) => {
			const isActive = this.currentStyle.tool === tool;
			const wrapper = toolsGroup.createDiv({
				cls: `betternotebook-tool-dropdown-wrapper ${isActive ? 'is-active' : ''}`,
			});
			const btn = wrapper.createEl('button', {
				cls: `betternotebook-tool-btn ${isActive ? 'is-active' : ''}`,
			});
			btn.type = 'button';
			try {
				setIcon(btn, iconName);
			} catch {
				try {
					setIcon(btn, 'lasso');
				} catch {
					// fallback
				}
			}

			const caret = wrapper.createEl('button', {
				cls: `betternotebook-tool-caret-btn ${isActive ? 'is-active' : ''}`,
			});
			caret.type = 'button';
			setIcon(caret, 'chevron-down');

			const refresh = () => {
				btn.title = hasOptions ? `${tooltip()} (${t('toolbar_tool_hint')})` : tooltip();
				caret.title = `${tooltip()} – ${t('toolbar_tool_options')}`;
				btn.toggleClass('has-stylus-mode', tool === 'pen' && this.stylusOnlyMode);
			};
			refresh();

			return { tool, wrapper, btn, caret, refresh };
		};

		const penItem = createToolItem(
			'pen',
			'pen-tool',
			() => `${t('toolbar_pen')}${this.stylusOnlyMode ? ` • ${t('popover_pen_stylus_only')}` : ''}`,
		);
		const highlighterItem = createToolItem('highlighter', 'highlighter', () => t('toolbar_highlighter'));
		const eraserItem = createToolItem(
			'eraser',
			'eraser',
			() => `${t('toolbar_eraser')} (${this.currentStyle.eraserMode === 'stroke' ? t('popover_eraser_stroke') : t('popover_eraser_precision')})`,
		);
		const shapeItem = createToolItem('shape', 'shapes', () => t('toolbar_shapes'));
		const textItem = createToolItem('text', 'type', () => t('toolbar_text'));
		const lassoItem = createToolItem(
			'lasso',
			'lasso-select',
			() => `${t('toolbar_lasso')} (${(this.currentStyle.lassoMode ?? 'freehand') === 'rectangle' ? t('lasso_rectangle') : t('lasso_freehand')})`,
		);

		const tapeItem = createToolItem('tape', 'sticky-note', () => t('toolbar_tape'), false);
		tapeItem.caret.remove();
		tapeItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool !== 'tape') updateToolState('tape');
		});

		const allToolItems: ToolItem[] = [penItem, highlighterItem, eraserItem, shapeItem, textItem, lassoItem, { ...tapeItem, caret: null }];
		this.refreshToolItems = () => allToolItems.forEach((item) => item.refresh());

		const updateToolState = (tool: DrawingTool) => {
			const paletteChanges = (this.currentStyle.tool === 'tape') !== (tool === 'tape');
			this.currentStyle.tool = tool;
			for (const item of allToolItems) {
				const active = item.tool === tool;
				item.wrapper.toggleClass('is-active', active);
				item.btn.toggleClass('is-active', active);
				item.caret?.toggleClass('is-active', active);
			}

			// Tool-specific dash style separation (default: solid)
			if (tool === 'pen') {
				this.currentStyle.dashStyle = this.penDashStyle || 'solid';
			} else if (tool === 'highlighter') {
				this.currentStyle.dashStyle = this.highlighterDashStyle || 'solid';
			} else if (tool === 'shape') {
				this.currentStyle.dashStyle = this.shapeDashStyle || 'solid';
			} else {
				this.currentStyle.dashStyle = 'solid';
			}
			this.currentStyle.opacity =
				tool === 'highlighter' ? this.highlighterOpacity : tool === 'shape' ? this.shapeOpacity : 1.0;
			this.pageCanvases.forEach((pc) => pc.setStyle({ opacity: this.currentStyle.opacity }));

			if (tool === 'eraser') {
				const eraserSlots = this.plugin.settings?.eraserRadiusSlots || [12, 28];
				const activeIdx = this.plugin.settings?.eraserActiveSlotIndex ?? 0;
				const r = eraserSlots[activeIdx] || 16;
				this.currentStyle.eraserRadius = r;
				this.pageCanvases.forEach((pc) =>
					pc.setStyle({ tool, eraserRadius: r, dashStyle: this.currentStyle.dashStyle }),
				);
			} else if (tool === 'pen' || tool === 'highlighter' || tool === 'shape') {
				const penSlots = this.plugin.settings?.penWidthSlots || [1.8, 4.0];
				const activeIdx = this.plugin.settings?.penActiveSlotIndex ?? 0;
				const w = penSlots[activeIdx] || 2.5;
				this.currentStyle.width = w;
				this.pageCanvases.forEach((pc) =>
					pc.setStyle({ tool, width: w, dashStyle: this.currentStyle.dashStyle }),
				);
			} else {
				this.pageCanvases.forEach((pc) =>
					pc.setStyle({ tool, dashStyle: this.currentStyle.dashStyle }),
				);
			}

			this.renderSizeSlots();
			if (paletteChanges) this.renderColorPalette();

			if (tool === 'shape') {
				new Notice(
					t('toolbar_shape_banner'),
					2500,
				);
			} else if (tool === 'lasso') {
				new Notice(
					t('toolbar_lasso_banner'),
					2500,
				);
			} else if (tool === 'text') {
				new Notice(t('toolbar_text_banner'), 2500);
			} else if (tool === 'tape') {
				new Notice(t('toolbar_tape_banner'), 4000);
			}
		};

		this.selectToolFn = updateToolState;

		// Pen events
		penItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'pen') {
				this.togglePenPopover(penItem.caret);
			} else {
				updateToolState('pen');
			}
		});
		penItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'pen') updateToolState('pen');
			this.togglePenPopover(penItem.caret);
		});
		penItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'pen') updateToolState('pen');
			this.togglePenPopover(penItem.caret);
		});

		// Highlighter events
		highlighterItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'highlighter') {
				this.toggleHighlighterPopover(highlighterItem.caret);
			} else {
				updateToolState('highlighter');
			}
		});
		highlighterItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'highlighter') updateToolState('highlighter');
			this.toggleHighlighterPopover(highlighterItem.caret);
		});
		highlighterItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'highlighter') updateToolState('highlighter');
			this.toggleHighlighterPopover(highlighterItem.caret);
		});

		// Eraser events
		eraserItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'eraser') {
				this.toggleEraserPopover(eraserItem.caret);
			} else {
				updateToolState('eraser');
			}
		});
		eraserItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'eraser') updateToolState('eraser');
			this.toggleEraserPopover(eraserItem.caret);
		});
		eraserItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'eraser') updateToolState('eraser');
			this.toggleEraserPopover(eraserItem.caret);
		});

		// Shape events
		shapeItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'shape') {
				this.toggleShapePopover(shapeItem.caret);
			} else {
				updateToolState('shape');
			}
		});
		shapeItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'shape') updateToolState('shape');
			this.toggleShapePopover(shapeItem.caret);
		});
		shapeItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'shape') updateToolState('shape');
			this.toggleShapePopover(shapeItem.caret);
		});

		// Text events
		textItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'text') {
				this.toggleTextPopover(textItem.caret);
			} else {
				updateToolState('text');
			}
		});
		textItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'text') updateToolState('text');
			this.toggleTextPopover(textItem.caret);
		});
		textItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'text') updateToolState('text');
			this.toggleTextPopover(textItem.caret);
		});

		// Lasso events
		lassoItem.btn.addEventListener('click', () => {
			if (this.currentStyle.tool === 'lasso') {
				this.toggleLassoPopover(lassoItem.caret);
			} else {
				updateToolState('lasso');
			}
		});
		lassoItem.btn.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			if (this.currentStyle.tool !== 'lasso') updateToolState('lasso');
			this.toggleLassoPopover(lassoItem.caret);
		});
		lassoItem.caret.addEventListener('click', (ev) => {
			ev.stopPropagation();
			if (this.currentStyle.tool !== 'lasso') updateToolState('lasso');
			this.toggleLassoPopover(lassoItem.caret);
		});

		// Colors Group (Horizontal Scrollable Carousel / Slider)
		const colorsGroup = centerZone.createDiv({
			cls: 'betternotebook-toolbar-group colors',
		});

		this.colorPrevBtn = colorsGroup.createEl('button', {
			cls: 'betternotebook-color-nav-btn prev is-disabled',
			title: t('toolbar_colors_back'),
		});
		this.colorPrevBtn.type = 'button';
		setIcon(this.colorPrevBtn, 'chevron-left');

		this.colorSliderViewportEl = colorsGroup.createDiv({
			cls: 'betternotebook-color-slider-viewport',
		});

		this.colorButtonsContainerEl = this.colorSliderViewportEl.createDiv({
			cls: 'betternotebook-color-palette-inner',
		});

		this.colorNextBtn = colorsGroup.createEl('button', {
			cls: 'betternotebook-color-nav-btn next',
			title: t('toolbar_colors_more'),
		});
		this.colorNextBtn.type = 'button';
		setIcon(this.colorNextBtn, 'chevron-right');

		colorsGroup.createDiv({ cls: 'betternotebook-color-nav-divider' });

		const addColorBtn = colorsGroup.createEl('button', {
			cls: 'betternotebook-add-color-btn',
			title: t('toolbar_add_color'),
		});
		addColorBtn.type = 'button';
		setIcon(addColorBtn, 'plus');
		addColorBtn.addEventListener('click', () => {
			this.openColorPickerModal();
		});

		this.setupColorSliderInteraction();
		this.renderColorPalette();

		// Dynamic Size Slots Group (Stroke / Eraser)
		this.sizeSlotsGroupEl = centerZone.createDiv({
			cls: 'betternotebook-toolbar-group stroke-widths',
		});
		this.renderSizeSlots();

		// Snapping to angles: for every tool that draws lines or turns things
		const angleGroup = centerZone.createDiv({
			cls: 'betternotebook-toolbar-group angles',
		});
		this.angleBtn = angleGroup.createEl('button', { cls: 'betternotebook-action-btn betternotebook-angle-btn' });
		setIcon(this.angleBtn, 'magnet');
		this.refreshAngleButton();
		this.angleBtn.addEventListener('click', () => {
			const st = this.plugin.settings;
			st.angleSnapEnabled = !(st.angleSnapEnabled ?? true);
			void this.plugin.saveSettings();
			this.plugin.applyLiveSettings();
			this.closeAllPopovers();
		});
		const angleCaret = angleGroup.createEl('button', {
			cls: 'betternotebook-action-btn small-caret',
			title: t('angle_options'),
		});
		setIcon(angleCaret, 'chevron-down');
		angleCaret.addEventListener('click', () => this.toggleAnglePopover(angleCaret));
		this.angleBtn.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			this.toggleAnglePopover(angleCaret);
		});

		// Insert Image & Documents
		const insertGroup = centerZone.createDiv({
			cls: 'betternotebook-toolbar-group insert',
		});

		const insertImageBtn = insertGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: t('toolbar_insert_image_device'),
		});
		setIcon(insertImageBtn, 'image');
		insertImageBtn.addEventListener('click', () => {
			this.openImageFileDialog();
		});
		insertImageBtn.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			this.showImageSourceMenu(e);
		});

		const insertCaretBtn = insertGroup.createEl('button', {
			cls: 'betternotebook-action-btn small-caret',
			title: t('toolbar_insert_image_menu'),
		});
		setIcon(insertCaretBtn, 'chevron-down');
		insertCaretBtn.addEventListener('click', (e) => {
			this.showImageSourceMenu(e);
		});

		// Page Management & Navigation Group
		const pageGroup = endZone.createDiv({
			cls: 'betternotebook-toolbar-group page-controls',
		});

		this.prevPageBtn = pageGroup.createEl('button', {
			cls: 'betternotebook-action-btn is-directional',
			title: t('toolbar_prev_page'),
		});
		setIcon(this.prevPageBtn, 'chevron-left');
		this.prevPageBtn.addEventListener('click', () => {
			this.goToPreviousPage();
		});

		this.pageIndicatorEl = pageGroup.createSpan({
			cls: 'betternotebook-page-counter-badge',
			title: `${t('sidebar_page')}...`,
		});
		this.pageIndicatorEl.addEventListener('click', (ev) => {
			this.openPageJumpMenu(ev);
		});

		this.nextPageBtn = pageGroup.createEl('button', {
			cls: 'betternotebook-action-btn is-directional',
			title: t('toolbar_next_page'),
		});
		setIcon(this.nextPageBtn, 'chevron-right');
		this.nextPageBtn.addEventListener('click', () => {
			this.goToNextPage();
		});

		const curFormat = (this.plugin.settings?.defaultPageFormat || 'a4').toUpperCase();
		const curBg = this.plugin.settings?.defaultBackground || 'ruled';
		const curBgLabel = patternLabel(curBg);

		const addPageBtn = pageGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: `${t('sidebar_new_page')} (${curFormat} • ${curBgLabel})`,
		});
		setIcon(addPageBtn, 'file-plus');
		addPageBtn.addEventListener('click', () => {
			this.addNewPage();
		});

		// Quick Template Menu & Default Page Layout Settings
		const pageMenuBtn = pageGroup.createEl('button', {
			cls: 'betternotebook-action-btn small-caret',
			title: t('toolbar_page_settings'),
		});
		setIcon(pageMenuBtn, 'chevron-down');
		pageMenuBtn.addEventListener('click', (ev) => {
			const menu = new Menu();

			// 1. Quick insert using current standard
			menu.addItem((item) =>
				item
					.setTitle(`${t('sidebar_new_page')} (${curFormat} • ${curBgLabel})`)
					.setIcon('file-plus')
					.onClick(() => this.addNewPage()),
			);

			menu.addSeparator();

			// 2. Insert one-off page with specific template
			for (const pattern of PAGE_PATTERNS) {
				menu.addItem((item) =>
					item
						.setTitle(`A4 • ${patternLabel(pattern)}`)
						.setIcon('file-text')
						.onClick(() => this.addNewPage('a4', pattern)),
				);
			}
			menu.addItem((item) =>
				item
					.setTitle(`A5 • ${t('background_ruled')}`)
					.setIcon('file-text')
					.onClick(() => this.addNewPage('a5', 'ruled')),
			);
			menu.addItem((item) =>
				item
					.setTitle(`A3 • ${t('background_grid')}`)
					.setIcon('file-text')
					.onClick(() => this.addNewPage('a3', 'grid')),
			);

			// Own paper: templates already used in this notebook, or a new image
			for (const image of this.usedTemplates()) {
				menu.addItem((item) =>
					item
						.setTitle(image.vaultPath?.split('/').pop() ?? t('background_image'))
						.setIcon('image')
						.onClick(() => void this.addPageWithTemplate(image)),
				);
			}
			menu.addItem((item) =>
				item
					.setTitle(`${t('background_image')}…`)
					.setIcon('image-plus')
					.onClick(() => this.pickBackgroundImage((image) => void this.addPageWithTemplate(image))),
			);

			menu.addSeparator();

			// 3. Set standard layout for future '+ Seite' creations
			const setAsDefault = async (format: PageFormat, bg: PagePattern, label: string) => {
				this.plugin.settings.defaultPageFormat = format;
				this.plugin.settings.defaultBackground = bg;
				await this.plugin.saveSettings();
				this.renderToolbar();
				new Notice(`${t('settings_default_format')}: ${label}`);
			};

			menu.addItem((item) =>
				item
					.setTitle(`★ ${t('settings_default_format')}: A4 • ${t('background_ruled')}`)
					.setIcon(curFormat === 'A4' && curBg === 'ruled' ? 'check' : 'settings')
					.onClick(() => {
						void setAsDefault('a4', 'ruled', `A4 ${t('background_ruled')}`);
					}),
			);
			menu.addItem((item) =>
				item
					.setTitle(`★ ${t('settings_default_format')}: A4 • ${t('background_grid')}`)
					.setIcon(curFormat === 'A4' && curBg === 'grid' ? 'check' : 'settings')
					.onClick(() => {
						void setAsDefault('a4', 'grid', `A4 ${t('background_grid')}`);
					}),
			);
			menu.addItem((item) =>
				item
					.setTitle(`★ ${t('settings_default_format')}: A4 • ${t('background_dotted')}`)
					.setIcon(curFormat === 'A4' && curBg === 'dotted' ? 'check' : 'settings')
					.onClick(() => {
						void setAsDefault('a4', 'dotted', `A4 ${t('background_dotted')}`);
					}),
			);
			menu.addItem((item) =>
				item
					.setTitle(`★ ${t('settings_default_format')}: A4 • ${t('background_blank')}`)
					.setIcon(curFormat === 'A4' && curBg === 'blank' ? 'check' : 'settings')
					.onClick(() => {
						void setAsDefault('a4', 'blank', `A4 ${t('background_blank')}`);
					}),
			);

			menu.addSeparator();

			menu.addItem((item) =>
				item
					.setTitle(`${t('settings_default_format')}...`)
					.setIcon('sliders')
					.onClick(() => {
						new DefaultPageSettingsModal(this.plugin.app, this.plugin, () => {
							this.renderToolbar();
							new Notice(t('notice_saved'));
						}).open();
					}),
			);

			if (this.activePageId) {
				menu.addItem((item) =>
					item
						.setTitle(`${t('sidebar_change_format_bg')}...`)
						.setIcon('file-edit')
						.onClick(() => {
							if (this.activePageId) {
								this.openPageSettings(this.activePageId);
							}
						}),
				);
			}

			menu.setUseNativeMenu(false);
			const rect = pageMenuBtn.getBoundingClientRect();
			menu.showAtPosition({ x: Math.max(8, rect.left), y: rect.bottom + 5 });
		});

		this.updatePageIndicator();

		// Zoom Controls Group
		const zoomGroup = endZone.createDiv({
			cls: 'betternotebook-toolbar-group zoom-controls',
		});

		const zoomOutBtn = zoomGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: t('toolbar_zoom_out'),
		});
		setIcon(zoomOutBtn, 'minus');
		zoomOutBtn.addEventListener('click', () => {
			this.zoomController?.zoomOut();
		});

		this.zoomBadgeEl = zoomGroup.createSpan({
			cls: 'betternotebook-zoom-badge',
			title: '100%',
		});
		this.zoomBadgeEl.setText(`${Math.round((this.zoomController?.zoom ?? 1.0) * 100)}%`);
		this.zoomBadgeEl.addEventListener('click', () => {
			this.zoomController?.resetZoom();
		});

		const zoomInBtn = zoomGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: t('toolbar_zoom_in'),
		});
		setIcon(zoomInBtn, 'plus');
		zoomInBtn.addEventListener('click', () => {
			this.zoomController?.zoomIn();
		});

		// Save / Storage Group
		const saveGroup = endZone.createDiv({
			cls: 'betternotebook-toolbar-group save-controls',
		});

		this.saveStatusEl = saveGroup.createDiv({
			cls: 'betternotebook-save-status',
			title: t('notice_saved'),
		});
		this.updateSaveStatus('saved');

		const saveBtn = saveGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: t('toolbar_save_now'),
		});
		setIcon(saveBtn, 'save');
		saveBtn.addEventListener('click', () => {
			void this.saveNotebookExplicit();
		});

		const hideBtn = saveGroup.createEl('button', {
			cls: 'betternotebook-action-btn',
			title: t('toolbar_hide'),
		});
		setIcon(hideBtn, 'chevrons-up');
		hideBtn.addEventListener('click', () => this.setToolbarHidden(true));

		// One row or two: decided by whether the zones fit, re-checked when the pane or a group changes size
		this.toolbarFit ??= new ToolbarFit(this.toolbarEl);
		this.toolbarFit.observe();
	}

	// ----------------------------------------------------
	// Radial menu & hideable toolbar
	// ----------------------------------------------------

	public selectTool(tool: DrawingTool): void {
		if (this.selectToolFn) this.selectToolFn(tool);
	}

	/** With the study tape selected, colours and sizes mean the tape's own ones. */
	private isTapeTool(): boolean {
		return this.currentStyle.tool === 'tape';
	}

	public selectColor(hex: string): void {
		if (this.isTapeTool()) {
			selectTapeColor(this.plugin.settings, hex);
			void this.plugin.saveSettings();
			this.renderColorPalette();
			this.renderSizeSlots();
			return;
		}
		this.currentStyle.color = hex;
		this.pageCanvases.forEach((pc) => {
			pc.setStyle({ color: hex });
			// While a text box is edited the colour also goes to its text
			pc.applyTextColor(hex);
		});
		this.renderColorPalette();
		this.renderSizeSlots();
	}

	/** Opens the radial menu; without coordinates it opens in the middle of the view. */
	public openRadialMenu(clientX?: number, clientY?: number, pointerId: number | null = null): void {
		this.radialMenu?.close();
		if (clientX === undefined || clientY === undefined) {
			const r = this.scrollContainerEl.getBoundingClientRect();
			clientX = r.left + r.width / 2;
			clientY = r.top + r.height / 2;
		}
		const menu = new RadialMenu({
			clientX,
			clientY,
			pointerId,
			tools: [
				{ tool: 'pen', icon: 'pen-tool', label: t('toolbar_pen') },
				{ tool: 'highlighter', icon: 'highlighter', label: t('toolbar_highlighter') },
				{ tool: 'eraser', icon: 'eraser', label: t('toolbar_eraser') },
				{ tool: 'shape', icon: 'shapes', label: t('radial_shapes') },
				{ tool: 'lasso', icon: 'lasso-select', label: t('radial_lasso') },
				{ tool: 'tape', icon: 'sticky-note', label: t('toolbar_tape') },
			],
			activeTool: this.currentStyle.tool,
			colors: this.isTapeTool() ? tapeColorsOf(this.plugin.settings) : (this.plugin.settings?.customColors ?? DEFAULT_PALETTE_COLORS),
			activeColor: this.isTapeTool() ? tapeStyleOf(this.plugin.settings).color : this.currentStyle.color,
			labels: { undo: t('toolbar_undo'), redo: t('toolbar_redo'), close: t('btn_close') },
			canUndo: () => this.engine.canUndo(),
			canRedo: () => this.engine.canRedo(),
			onTool: (tool) => this.selectTool(tool),
			onColor: (hex) => this.selectColor(hex),
			onUndo: () => this.historyStep(false),
			onRedo: () => this.historyStep(true),
			onClose: () => {
				if (this.radialMenu === menu) this.radialMenu = null;
			},
		});
		this.radialMenu = menu;
		menu.open();
	}

	public toggleToolbar(): void {
		this.setToolbarHidden(!this.plugin.settings.toolbarHidden);
	}

	public setToolbarHidden(hidden: boolean): void {
		this.plugin.settings.toolbarHidden = hidden;
		void this.plugin.saveSettings();
		this.applyToolbarVisibility();
	}

	private applyToolbarVisibility(): void {
		const hidden = this.plugin.settings?.toolbarHidden ?? false;
		this.rootContainerEl.toggleClass('is-toolbar-hidden', hidden);
		this.floatingControlsEl?.remove();
		this.floatingControlsEl = null;
		if (!hidden) return;

		// Small floating controls: radial menu (for mouse users) and bring the toolbar back
		const controls = this.mainContentEl.createDiv({ cls: 'betternotebook-floating-controls' });
		const menuBtn = controls.createEl('button', {
			cls: 'betternotebook-floating-btn',
			title: t('radial_open'),
		});
		setIcon(menuBtn, 'pie-chart');
		menuBtn.addEventListener('click', () => {
			const r = menuBtn.getBoundingClientRect();
			this.openRadialMenu(r.left + r.width / 2, r.bottom + 150);
		});
		const showBtn = controls.createEl('button', {
			cls: 'betternotebook-floating-btn',
			title: t('toolbar_show'),
		});
		setIcon(showBtn, 'chevrons-down');
		showBtn.addEventListener('click', () => this.setToolbarHidden(false));
		this.floatingControlsEl = controls;
	}

	// ----------------------------------------------------
	// Expandable Horizontal Color Carousel / Slider
	// ----------------------------------------------------

	private setupColorSliderInteraction(): void {
		if (!this.colorSliderViewportEl) return;
		const vp = this.colorSliderViewportEl;

		// 1. Mouse wheel horizontal scrolling
		vp.addEventListener(
			'wheel',
			(e: WheelEvent) => {
				if (e.deltaY !== 0 || e.deltaX !== 0) {
					e.preventDefault();
					vp.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
					this.updateColorSliderNavState();
				}
			},
			{ passive: false },
		);

		// 2. Viewport scroll event for nav button updating
		vp.addEventListener(
			'scroll',
			() => {
				this.updateColorSliderNavState();
			},
			{ passive: true },
		);

		// 3. Nav chevron buttons
		this.colorPrevBtn?.addEventListener('click', (e) => {
			e.stopPropagation();
			vp.scrollBy({ left: -64, behavior: 'smooth' });
		});

		this.colorNextBtn?.addEventListener('click', (e) => {
			e.stopPropagation();
			vp.scrollBy({ left: 64, behavior: 'smooth' });
		});

		// 4. Pointer dragging for touch / stylus / mouse swiping. Move and release are heard in the
		//    window the toolbar is in now: a notebook can be moved to a window of its own
		vp.addEventListener('pointerdown', (e: PointerEvent) => {
			this.colorDrag?.unlisten();
			const win = vp.ownerDocument.defaultView ?? window;
			win.addEventListener('pointermove', this.onColorSliderDragMove);
			win.addEventListener('pointerup', this.stopColorSliderDrag);
			win.addEventListener('pointercancel', this.stopColorSliderDrag);
			const unlisten = () => {
				win.removeEventListener('pointermove', this.onColorSliderDragMove);
				win.removeEventListener('pointerup', this.stopColorSliderDrag);
				win.removeEventListener('pointercancel', this.stopColorSliderDrag);
			};
			this.colorDrag = { startX: e.clientX, startScrollLeft: vp.scrollLeft, unlisten };
			this.isColorDragging = false;
		});
	}

	private colorDrag: { startX: number; startScrollLeft: number; unlisten: () => void } | null = null;

	private onColorSliderDragMove = (e: PointerEvent): void => {
		const drag = this.colorDrag;
		const vp = this.colorSliderViewportEl;
		if (!drag || !vp) return;
		const dx = e.clientX - drag.startX;
		if (Math.abs(dx) > 4) {
			this.isColorDragging = true;
			vp.scrollLeft = drag.startScrollLeft - dx;
		}
	};

	private stopColorSliderDrag = (): void => {
		if (!this.colorDrag) return;
		this.colorDrag.unlisten();
		this.colorDrag = null;
		window.setTimeout(() => {
			this.isColorDragging = false;
		}, 50);
	};

	private updateColorSliderNavState(): void {
		if (!this.colorSliderViewportEl) return;
		const vp = this.colorSliderViewportEl;
		const canScrollLeft = vp.scrollLeft > 2;
		const canScrollRight = vp.scrollLeft + vp.clientWidth < vp.scrollWidth - 2;
		this.colorPrevBtn?.toggleClass('is-disabled', !canScrollLeft);
		this.colorNextBtn?.toggleClass('is-disabled', !canScrollRight);
	}

	private openColorPickerModal(): void {
		const forTape = this.isTapeTool();
		new ColorPickerModal(
			this.plugin.app,
			forTape ? tapeStyleOf(this.plugin.settings).color : this.currentStyle.color,
			(selectedHex: string) => {
				void (async () => {
					if (forTape) {
						addTapeColor(this.plugin.settings, selectedHex);
						await this.plugin.saveSettings();
						this.renderColorPalette();
						this.renderSizeSlots();
						new Notice(`${t('notice_color_added')}: ${selectedHex}`);
						return;
					}
					this.currentStyle.color = selectedHex;
					this.pageCanvases.forEach((pc) => {
						pc.setStyle({ color: selectedHex });
						pc.applyTextColor(selectedHex);
					});

					if (
						!this.plugin.settings.customColors.some(
							(c) => c.toLowerCase() === selectedHex.toLowerCase(),
						)
					) {
						this.plugin.settings.customColors = [...this.plugin.settings.customColors, selectedHex];
						await this.plugin.saveSettings();
					}
					this.renderColorPalette();
					this.renderSizeSlots();
					new Notice(`${t('notice_color_added')}: ${selectedHex}`);
				})();
			},
		).open();
	}

	private renderColorPalette(): void {
		if (!this.colorButtonsContainerEl) return;
		this.colorButtonsContainerEl.empty();

		const forTape = this.isTapeTool();
		const palette = forTape ? tapeColorsOf(this.plugin.settings) : this.plugin.settings.customColors || [];
		const activeColor = forTape ? tapeStyleOf(this.plugin.settings).color : this.currentStyle.color;

		palette.forEach((hex) => {
			const isActive = activeColor.toLowerCase() === hex.toLowerCase();
			const colorBtn = this.colorButtonsContainerEl!.createEl('button', {
				cls: `betternotebook-color-btn ${isActive ? 'is-active' : ''}`,
				title: `${hex} (${t('color_remove_hint')})`,
			});
			colorBtn.type = 'button';
			colorBtn.style.backgroundColor = hex;

			colorBtn.addEventListener('click', () => {
				if (this.isColorDragging) return;
				this.selectColor(hex);
			});

			colorBtn.addEventListener('contextmenu', (e) => {
				e.preventDefault();
				const menu = new Menu();
				menu.setUseNativeMenu(false);
				menu.addItem((item) =>
					item
						.setTitle(`${t('color_remove')} ${hex}`)
						.setIcon('trash')
						.onClick(async () => {
							if (forTape) {
								removeTapeColor(this.plugin.settings, hex);
								this.renderSizeSlots();
							} else {
								this.plugin.settings.customColors = this.plugin.settings.customColors.filter(
									(c) => c.toLowerCase() !== hex.toLowerCase(),
								);
							}
							await this.plugin.saveSettings();
							this.renderColorPalette();
						}),
				);
				const rect = colorBtn.getBoundingClientRect();
				menu.showAtPosition({ x: Math.max(8, rect.left), y: rect.bottom + 5 });
			});
		});

		// Refresh navigation buttons state
		this.updateColorSliderNavState();

		// Auto-scroll active color into view
		const activeBtn = this.colorButtonsContainerEl.querySelector<HTMLElement>('.is-active');
		if (activeBtn && this.colorSliderViewportEl) {
			const vp = this.colorSliderViewportEl;
			const btnLeft = activeBtn.offsetLeft;
			const btnWidth = activeBtn.offsetWidth;
			const vpWidth = vp.clientWidth;
			const targetScrollLeft = btnLeft - (vpWidth - btnWidth) / 2;
			vp.scrollTo({ left: Math.max(0, targetScrollLeft), behavior: 'smooth' });
		}
	}

	private destroyPages(): void {
		this.pageCanvases.forEach((pc) => {
			this.intersectionObserver?.unobserve(pc.pageEl);
			pc.destroy();
		});
		this.pageCanvases.clear();
	}

	/** Says in place of the pages that the file cannot be read; removes the message otherwise. */
	private renderUnreadableMessage(): void {
		this.unreadableEl?.remove();
		this.unreadableEl = null;
		if (this.unreadable === null || !this.scrollContainerEl) return;
		this.unreadableEl = this.scrollContainerEl.createDiv({
			cls: 'betternotebook-unreadable',
			attr: { role: 'alert', dir: isRtl() ? 'rtl' : 'ltr' },
		});
		this.unreadableEl.createEl('h3', { text: t('notebook_unreadable') });
		this.unreadableEl.createEl('p', { text: t('notebook_unreadable_desc') });
	}

	/** For actions that would change the notebook: says why nothing happens. */
	private refuseUnreadable(): boolean {
		if (this.unreadable === null) return false;
		new Notice(`BetterNoteBooks: ${t('notebook_unreadable')}`);
		return true;
	}

	/** False while the file is damaged: nothing can be added to it. */
	public isReadable(): boolean {
		return this.unreadable === null;
	}

	private renderAllPages(): void {
		this.destroyPages();
		this.zoomContentEl.empty();
		this.renderUnreadableMessage();

		const pages = this.engine.getPages();
		for (const page of pages) {
			this.createPageCanvasInstance(page);
		}

		this.updateBottomAddButton();
		this.zoomController?.updateLayout();
	}

	private updateBottomAddButton(): void {
		if (this.bottomAddButtonEl) {
			this.bottomAddButtonEl.remove();
			this.bottomAddButtonEl = null;
		}
		if (this.unreadable !== null) return;

		this.bottomAddButtonEl = this.zoomContentEl.createDiv({
			cls: 'betternotebook-bottom-add-container',
		});

		const btn = this.bottomAddButtonEl.createEl('button', {
			cls: 'betternotebook-bottom-add-btn',
			title: t('sidebar_new_page'),
		});
		setIcon(btn, 'plus');
		btn.createSpan({ text: t('sidebar_new_page') });
		btn.addEventListener('click', () => {
			this.addNewPage();
		});
	}

	private createPageCanvasInstance(page: NotebookPage): PageCanvas {
		const engine = this.engine;
		const pc = new PageCanvas(
			this.zoomContentEl,
			page,
			this.currentStyle,
			{
				// The engine of this page's notebook, even if another one is loaded later
				snapshotPage: () => engine.snapshotPage(page.id),
				commitPageEdit: (snap) => engine.commitPageEdit(snap),
				onPageChanged: (pageId: string) => {
					this.sidebar?.invalidatePage(pageId);
					this.scheduleSave();
				},
				// Typing in a box: save soon (getViewData syncs the text); thumbnails follow on commit
				onTextTyping: () => this.scheduleSave(),
				isTouchIgnored: (pointerId) => this.zoomController?.isTouchIgnored(pointerId) ?? false,
				isGestureActive: () => {
					return this.zoomController?.isGestureActive() ?? false;
				},
				getCustomColors: () => {
					return this.plugin.settings?.customColors ?? DEFAULT_PALETTE_COLORS;
				},
				getTapeStyle: () => tapeStyleOf(this.plugin.settings),
				getTapeColors: () => tapeColorsOf(this.plugin.settings),
				openTapes: this.openTapes,
				getInkSettings: () => this.getInkSettings(),
				getTextDefaults: () => textDefaultsOf(this.plugin.settings),
				onCopyClipLink: (clip) => this.copyLink(clipSubpath(clip.id), t('clip_link_copied')),
				onRenameClip: (clip, done) => new PromptModal(this.app, t('clip_rename'), clip.name, t('clip_name'), done).open(),
				onOpenRadialMenu: (x, y, pointerId) => this.openRadialMenu(x, y, pointerId),
			},
			this.app,
		);

		pc.setZoom(this.zoomController?.zoom ?? 1.0);
		pc.setZoomAdaptive(this.plugin.settings?.zoomAdaptiveStrokeWidth ?? true);
		pc.setStylusOnlyMode(this.stylusOnlyMode);
		pc.setClipsShown(this.plugin.settings?.showClips ?? true);

		this.pageCanvases.set(page.id, pc);
		if (this.intersectionObserver) {
			this.intersectionObserver.observe(pc.pageEl);
		}

		if (!this.activePageId) {
			this.activePageId = page.id;
		}

		return pc;
	}

	public addNewPage(
		formatOverride?: PageFormat,
		bgOverride?: PageBackground,
		template?: { image: PageImage; orientation: PageOrientation },
	): NotebookPage | null {
		if (this.refuseUnreadable()) return null;
		// Strict adherence to user's configured defaults in settings
		const format = formatOverride || this.plugin.settings?.defaultPageFormat || 'a4';
		const orientation = template?.orientation ?? (this.plugin.settings?.defaultOrientation || 'portrait');
		const background = bgOverride || this.plugin.settings?.defaultBackground || 'ruled';

		// After a PDF page, a plain page gets the same size (room for notes next to a slide)
		const pages = this.engine.getPages();
		const size = formatOverride || template ? undefined : newPageSize(pages[pages.length - 1]);
		const newPage = this.engine.createPage(
			size ? closestFormat(size).format : format,
			size ? closestFormat(size).orientation : orientation,
			background,
			undefined,
			template?.image,
			size ? { size } : undefined,
		);

		if (this.bottomAddButtonEl) {
			this.bottomAddButtonEl.remove();
			this.bottomAddButtonEl = null;
		}

		this.createPageCanvasInstance(newPage);
		this.activePageId = newPage.id;

		this.updateBottomAddButton();
		this.sidebar.refresh();
		this.sidebar.setActivePageId(newPage.id);
		this.updatePageIndicator();
		this.zoomController?.updateLayout();
		this.scheduleSave();

		// Smooth scroll to the newly created page
		window.setTimeout(() => {
			this.scrollToPage(newPage.id);
		}, 30);

		new Notice(`${t('sidebar_page')} ${newPage.pageNumber} (${t('notice_page_added')})`);
		return newPage;
	}

	/** Lets the user choose a vault image as paper. */
	private pickBackgroundImage(onPicked: (image: PageImage) => void): void {
		new VaultImageModal(this.app, (file) => {
			void this.imageFiles.load(file.path, this.file?.path ?? '').then((loaded) => {
				if (!loaded) {
					new Notice(`${t('img_load_error')} ${file.path}`);
					return;
				}
				onPicked({ id: newTemplateId(), src: loaded.src, vaultPath: loaded.path, x: 0, y: 0, width: 0, height: 0 });
			});
		}).open();
	}

	/** The different paper images used in this notebook. */
	private usedTemplates(): PageImage[] {
		const byPath = new Map<string, PageImage>();
		for (const { backgroundImage } of this.engine.getPages()) {
			if (backgroundImage?.vaultPath && backgroundImage.src) byPath.set(backgroundImage.vaultPath, backgroundImage);
		}
		return [...byPath.values()];
	}

	/** Adds a page with an image as paper, turned to match the image. */
	private async addPageWithTemplate(image: PageImage): Promise<void> {
		const el = new Image();
		el.src = image.src;
		try {
			await el.decode();
		} catch {
			new Notice(`${t('img_load_error')} ${image.vaultPath ?? ''}`);
			return;
		}
		const orientation = el.naturalWidth > el.naturalHeight ? 'landscape' : 'portrait';
		this.addNewPage(undefined, 'image', { image: { ...image, id: newTemplateId() }, orientation });
	}

	/** Opens the export dialog, for one page if `pageId` is given. */
	public openExport(pageId?: string): void {
		if (!this.file || this.refuseUnreadable()) return;
		// The export reads the pages: the text being typed into an open box goes in too
		this.pageCanvases.forEach((pc) => pc.syncTextForSave());
		const current = this.engine.getPage(pageId ?? this.activePageId ?? '');
		new ExportModal(this.app, this.file, this.engine.getPages(), current, pageId ? 'current' : 'all').open();
	}

	public deletePage(pageId: string): void {
		// Ask the engine first: the last page cannot be deleted
		const deleted = this.engine.deletePage(pageId);
		if (!deleted) {
			new Notice(t('sidebar_cannot_delete_last'));
			return;
		}

		const pc = this.pageCanvases.get(pageId);
		if (pc) {
			this.intersectionObserver?.unobserve(pc.pageEl);
			pc.destroy();
			this.pageCanvases.delete(pageId);
		}
		this.visiblePageIds.delete(pageId);

		// Reindex headers
		this.pageCanvases.forEach((c) => c.updateHeader());

		const pages = this.engine.getPages();
		if (this.activePageId === pageId || !this.pageCanvases.has(this.activePageId || '')) {
			this.activePageId = pages[0]?.id || null;
		}

		this.sidebar.refresh();
		// The sidebar marks the page that is now active, as the toolbar's page number does
		if (this.activePageId) this.sidebar.setActivePageId(this.activePageId);
		this.updatePageIndicator();
		this.scheduleSave();
		this.updateBottomAddButton();
		this.zoomController?.updateLayout();
		new Notice(t('sidebar_delete_page'));
	}

	public duplicatePage(pageId: string): void {
		const duplicated = this.engine.duplicatePage(pageId);
		if (duplicated) {
			// Pages are laid out in notebook order: the copy appears right after its original
			this.renderAllPages();
			this.activePageId = duplicated.id;
			this.sidebar.refresh();
			this.sidebar.setActivePageId(duplicated.id);
			this.updatePageIndicator();
			this.zoomController?.updateLayout();
			this.scheduleSave();
			window.setTimeout(() => {
				this.scrollToPage(duplicated.id);
			}, 30);
			new Notice(`${t('sidebar_page')} ${duplicated.pageNumber} (${t('sidebar_duplicate_page')})`);
		}
	}

	private openPageSettings(pageId: string): void {
		const page = this.engine.getPage(pageId);
		if (!page) return;

		new PageSettingsModal(
			this.plugin.app,
			page,
			this.engine.getGroups(),
			(onPicked) => this.pickBackgroundImage(onPicked),
			(updatedPage) => {
				const pc = this.pageCanvases.get(updatedPage.id);
				if (pc) {
					pc.updateDimensions();
				}
				this.sidebar.refresh();
				this.zoomController?.updateLayout();
				this.scheduleSave();
			},
		).open();
	}

	/** Page a link asked for (`Notebook.bnp#3`), applied once the pages exist. */
	private pendingSubpath: string | null = null;

	public override setEphemeralState(state: unknown): void {
		super.setEphemeralState(state);
		const subpath = (state as { subpath?: unknown } | null)?.subpath;
		if (typeof subpath !== 'string' || !subpath) return;
		this.pendingSubpath = subpath;
		this.applyPendingSubpath();
	}

	private applyPendingSubpath(): void {
		if (!this.pendingSubpath) return;
		const page = findEmbeddedPage(this.engine.getDocument(), this.pendingSubpath);
		const clip = findClip(this.engine.getDocument(), this.pendingSubpath)?.clip;
		if (!page || !this.pageCanvases.has(page.id)) return;
		this.pendingSubpath = null;
		// Wait one frame so the page layout exists before measuring
		window.requestAnimationFrame(() => {
			this.scrollToPage(page.id, clip);
			if (clip) this.pageCanvases.get(page.id)?.flashClip(clip.id);
		});
	}

	/** Copies `![[Notebook.bnp#3]]` for embedding a page in a note. */
	private copyEmbedLink(pageId: string): void {
		const page = this.engine.getPage(pageId);
		if (page) this.copyLink(`#${page.pageNumber}`, t('embed_link_copied'));
	}

	/** Copies the link that shows a part of this notebook in a note. */
	private copyLink(subpath: string, message: string): void {
		if (!this.file) return;
		const link = this.app.fileManager.generateMarkdownLink(this.file, '', subpath);
		// The note reads the file: a new excerpt must be in it before the link is pasted
		if (this.hasUnsavedChanges) {
			void this.save().catch((err) => new Notice(`${t('notice_save_error')} ${String(err)}`));
		}
		void navigator.clipboard.writeText(`!${link}`).then(
			() => new Notice(message),
			() => new Notice(`!${link}`),
		);
	}

	/** `at`: a place on the page (page px) to bring into view instead of its top. */
	public scrollToPage(pageId: string, at?: { x: number; y: number }): void {
		const pc = this.pageCanvases.get(pageId);
		if (pc && this.scrollContainerEl) {
			this.activePageId = pageId;
			this.sidebar.setActivePageId(pageId);
			this.updatePageIndicator();

			const containerRect = this.scrollContainerEl.getBoundingClientRect();
			const pageRect = pc.pageEl.getBoundingClientRect();
			const zoom = pageRect.height / (pc.cssHeight || pageRect.height || 1);
			const offsetTop =
				pageRect.top - containerRect.top + this.scrollContainerEl.scrollTop - 20 + (at ? Math.max(0, at.y * zoom - 60) : 0);

			this.scrollContainerEl.scrollTo({
				top: Math.max(0, offsetTop),
				...(at ? { left: Math.max(0, pageRect.left - containerRect.left + this.scrollContainerEl.scrollLeft + at.x * zoom - 60) } : {}),
				behavior: 'smooth',
			});
		}
	}

	public updatePageIndicator(): void {
		const pages = this.engine.getPages();
		const total = Math.max(1, pages.length);
		let currentIdx = 0;
		if (this.activePageId) {
			const idx = pages.findIndex((p) => p.id === this.activePageId);
			if (idx >= 0) currentIdx = idx;
		}

		if (this.pageIndicatorEl) {
			this.pageIndicatorEl.setText(`${t('sidebar_page')} ${currentIdx + 1} / ${total}`);
		}
		if (this.prevPageBtn) {
			this.prevPageBtn.disabled = currentIdx <= 0;
			this.prevPageBtn.toggleClass('is-disabled', currentIdx <= 0);
		}
		if (this.nextPageBtn) {
			this.nextPageBtn.disabled = currentIdx >= total - 1;
			this.nextPageBtn.toggleClass('is-disabled', currentIdx >= total - 1);
		}
	}

	private openPageJumpMenu(ev: MouseEvent): void {
		const menu = new Menu();
		menu.setUseNativeMenu(false);
		const pages = this.engine.getPages();
		pages.forEach((p) => {
			menu.addItem((item) =>
				item
					.setTitle(`${t('sidebar_page')} ${p.pageNumber}${p.group ? ` • ${p.group}` : ''}`)
					.setIcon(p.id === this.activePageId ? 'check' : 'file')
					.onClick(() => {
						this.scrollToPage(p.id);
					}),
			);
		});

		const el = (ev.currentTarget as HTMLElement) || (ev.target as HTMLElement);
		if (el && typeof el.getBoundingClientRect === 'function') {
			const rect = el.getBoundingClientRect();
			menu.showAtPosition({ x: Math.max(8, rect.left), y: rect.bottom + 5 });
		} else {
			menu.showAtMouseEvent(ev);
		}
	}

	private goToPreviousPage(): void {
		const pages = this.engine.getPages();
		const idx = pages.findIndex((p) => p.id === this.activePageId);
		if (idx > 0) {
			const prev = pages[idx - 1];
			if (prev) this.scrollToPage(prev.id);
		}
	}

	private goToNextPage(): void {
		const pages = this.engine.getPages();
		const idx = pages.findIndex((p) => p.id === this.activePageId);
		if (idx >= 0 && idx < pages.length - 1) {
			const next = pages[idx + 1];
			if (next) this.scrollToPage(next.id);
		}
	}

	private onContainerScroll(): void {
		if (!this.scrollContainerEl) return;
		const containerRect = this.scrollContainerEl.getBoundingClientRect();
		let closestPageId = this.activePageId;
		let minDiff = Infinity;

		// Only pages near the viewport can be the active one: avoids measuring every page
		for (const pageId of this.visiblePageIds) {
			const pc = this.pageCanvases.get(pageId);
			const page = pc?.page;
			if (!pc || !page) continue;
			pc.refreshFloatingBars();
			const r = pc.pageEl.getBoundingClientRect();
			const diff = Math.abs(r.top - containerRect.top);
			if (diff < minDiff) {
				minDiff = diff;
				closestPageId = page.id;
			}
		}

		if (closestPageId && closestPageId !== this.activePageId) {
			this.activePageId = closestPageId;
			this.sidebar.setActivePageId(closestPageId);
			this.updatePageIndicator();
		}
	}

	public setStylusOnlyMode(enabled: boolean): void {
		this.stylusOnlyMode = enabled;
		this.plugin.settings.stylusOnlyMode = enabled;
		void this.plugin.saveSettings();

		this.zoomController?.setStylusOnlyMode(enabled);
		this.pageCanvases.forEach((pc) => {
			pc.setStylusOnlyMode(enabled);
		});

		this.refreshToolItems?.();

		if (enabled) {
			new Notice(
				t('notice_stylus_only_on'),
				3000,
			);
		} else {
			new Notice(t('notice_stylus_only_off'), 2500);
		}
	}

	/** Settings that change how an open notebook behaves take effect at once, without reopening it. */
	public applyLiveSettings(): void {
		const st = this.plugin.settings;
		if (this.stylusOnlyMode !== st.stylusOnlyMode) {
			this.stylusOnlyMode = st.stylusOnlyMode;
			this.zoomController?.setStylusOnlyMode(st.stylusOnlyMode);
			this.pageCanvases.forEach((pc) => pc.setStylusOnlyMode(st.stylusOnlyMode));
			this.renderToolbar();
		}
		this.pageCanvases.forEach((pc) => {
			pc.setZoomAdaptive(st.zoomAdaptiveStrokeWidth ?? true);
			pc.setClipsShown(st.showClips ?? true);
		});
		this.refreshAngleButton();
	}

	public toggleStylusOnlyMode(): void {
		this.setStylusOnlyMode(!this.stylusOnlyMode);
	}

	public setSmoothingFactor(smoothing: number): void {
		this.currentStyle.smoothing = smoothing;
		this.plugin.settings.smoothingFactor = smoothing;
		void this.plugin.saveSettings();
		this.pageCanvases.forEach((pc) => pc.setStyle({ smoothing }));
		const label = smoothing === 0 ? '0' : smoothing > 0.5 ? t('popover_size_broad') : t('popover_size_medium');
		new Notice(`${t('popover_pen_smoothing')}: ${label}`, 1500);
	}

	private renderSizeSlots(): void {
		if (!this.sizeSlotsGroupEl) return;

		// Text and lasso have no stroke width. The pen's buttons stay, invisible and untouchable,
		// so the toolbar keeps every button in its place when the tool changes.
		const isLasso = this.currentStyle.tool === 'lasso' || this.currentStyle.tool === 'text';
		this.sizeSlotsGroupEl.empty();
		this.sizeSlotsGroupEl.toggleClass('is-placeholder', isLasso);

		const isEraser = this.currentStyle.tool === 'eraser';
		if (isEraser) {
			const slots = this.plugin.settings?.eraserRadiusSlots || [12, 28];
			const activeIdx = this.plugin.settings?.eraserActiveSlotIndex ?? 0;

			slots.forEach((radius, idx) => {
				const isActive = activeIdx === idx;
				const btn = this.sizeSlotsGroupEl!.createEl('button', {
					cls: `betternotebook-width-btn ${isActive ? 'is-active' : ''}`,
					title: `${t('popover_eraser_size')} ${idx + 1}: ${Math.round(radius)}px`,
				});

				const dot = btn.createDiv({
					cls: 'betternotebook-width-dot is-eraser',
				});
				const d = Math.max(5, Math.min(20, Math.round(radius * 0.55)));
				dot.style.width = `${d}px`;
				dot.style.height = `${d}px`;

				btn.addEventListener('click', (e) => {
					e.stopPropagation();
					if (activeIdx !== idx) {
						this.plugin.settings.eraserActiveSlotIndex = idx;
						this.currentStyle.eraserRadius = radius;
						this.pageCanvases.forEach((pc) => pc.setStyle({ eraserRadius: radius }));
						void this.plugin.saveSettings();
						this.renderSizeSlots();
					} else {
						this.openSizeAdjustmentPopover(btn, 'eraser', idx, radius);
					}
				});

				btn.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					this.openSizeAdjustmentPopover(btn, 'eraser', idx, radius);
				});
			});
		} else if (this.isTapeTool()) {
			const { color } = tapeStyleOf(this.plugin.settings);
			const activeIdx = this.plugin.settings.tapeActiveSlotIndex;
			tapeWidthsOf(this.plugin.settings).forEach((width, idx) => {
				const btn = this.sizeSlotsGroupEl!.createEl('button', {
					cls: `betternotebook-width-btn ${activeIdx === idx ? 'is-active' : ''}`,
					title: `${t('tape_width')} ${idx + 1}: ${Math.round(width)}px`,
				});
				const dot = btn.createDiv({ cls: 'betternotebook-width-dot' });
				dot.style.backgroundColor = color;
				dot.style.width = dot.style.height = `${tapeDotSize(width)}px`;

				btn.addEventListener('click', (e) => {
					e.stopPropagation();
					if (activeIdx !== idx) {
						this.plugin.settings.tapeActiveSlotIndex = idx;
						void this.plugin.saveSettings();
						this.renderSizeSlots();
					} else {
						this.openSizeAdjustmentPopover(btn, 'tape', idx, width);
					}
				});
				btn.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					this.openSizeAdjustmentPopover(btn, 'tape', idx, width);
				});
			});
		} else {
			// Stroke width (Pen, Highlighter, Shape)
			const slots = this.plugin.settings?.penWidthSlots || [1.8, 4.0];
			const activeIdx = this.plugin.settings?.penActiveSlotIndex ?? 0;

			slots.forEach((width, idx) => {
				const isActive = activeIdx === idx;
				const btn = this.sizeSlotsGroupEl!.createEl('button', {
					cls: `betternotebook-width-btn ${isActive ? 'is-active' : ''}`,
					title: `${t('settings_default_width')} ${idx + 1}: ${width.toFixed(1)}px`,
				});

				const dot = btn.createDiv({
					cls: 'betternotebook-width-dot',
				});
				if (this.currentStyle.color) {
					dot.style.backgroundColor = this.currentStyle.color;
				}
				const d = Math.max(3, Math.min(18, Math.round(width * 2.2)));
				dot.style.width = `${d}px`;
				dot.style.height = `${d}px`;

				btn.addEventListener('click', (e) => {
					e.stopPropagation();
					if (activeIdx !== idx) {
						this.plugin.settings.penActiveSlotIndex = idx;
						this.currentStyle.width = width;
						this.pageCanvases.forEach((pc) => pc.setStyle({ width }));
						void this.plugin.saveSettings();
						this.renderSizeSlots();
					} else {
						this.openSizeAdjustmentPopover(btn, 'stroke', idx, width);
					}
				});

				btn.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					e.stopPropagation();
					this.openSizeAdjustmentPopover(btn, 'stroke', idx, width);
				});
			});
		}
	}

	/** Always a new array: the stored one may still be that of DEFAULT_SETTINGS. */
	private setSlot(key: 'penWidthSlots' | 'eraserRadiusSlots', index: number, value: number): void {
		const slots: [number, number] = [...(this.plugin.settings[key] ?? DEFAULT_SETTINGS[key])];
		slots[index === 1 ? 1 : 0] = value;
		this.plugin.settings[key] = slots;
	}

	private openSizeAdjustmentPopover(
		buttonEl: HTMLElement,
		mode: 'stroke' | 'eraser' | 'tape',
		slotIndex: number,
		currentValue: number,
	): void {
		if (this.sizeAdjustmentPopover) {
			this.sizeAdjustmentPopover.close();
			this.sizeAdjustmentPopover = null;
			return;
		}
		this.closeAllPopovers();

		this.sizeAdjustmentPopover = new SizeAdjustmentPopover({
			anchorEl: buttonEl,
			mode,
			currentValue,
			color: mode === 'tape' ? tapeStyleOf(this.plugin.settings).color : this.currentStyle.color,
			slotLabel: String(slotIndex + 1),
			onChange: (newVal) => {
				if (mode === 'eraser') {
					this.setSlot('eraserRadiusSlots', slotIndex, newVal);
					if (slotIndex === (this.plugin.settings.eraserActiveSlotIndex ?? 0)) {
						this.currentStyle.eraserRadius = newVal;
						this.pageCanvases.forEach((pc) => pc.setStyle({ eraserRadius: newVal }));
					}
				} else if (mode === 'tape') {
					setTapeWidth(this.plugin.settings, slotIndex, newVal);
				} else {
					this.setSlot('penWidthSlots', slotIndex, newVal);
					if (slotIndex === (this.plugin.settings.penActiveSlotIndex ?? 0)) {
						this.currentStyle.width = newVal;
						this.pageCanvases.forEach((pc) => pc.setStyle({ width: newVal }));
					}
				}
				void this.plugin.saveSettings();
				this.renderSizeSlots();
				const redrawn = this.sizeSlotsGroupEl?.children[slotIndex] as HTMLElement | undefined;
				if (redrawn) this.sizeAdjustmentPopover?.moveTo(redrawn);
			},
			onClose: () => {
				this.sizeAdjustmentPopover = null;
			},
		});
		this.sizeAdjustmentPopover.open();
	}

	private closeAllPopovers(): void {
		if (this.currentOpenMenu) {
			this.currentOpenMenu.hide();
			this.currentOpenMenu = null;
		}
		if (this.lassoPopover) {
			this.lassoPopover.close();
			this.lassoPopover = null;
		}
		if (this.penPopover) {
			this.penPopover.close();
			this.penPopover = null;
		}
		if (this.highlighterPopover) {
			this.highlighterPopover.close();
			this.highlighterPopover = null;
		}
		if (this.eraserPopover) {
			this.eraserPopover.close();
			this.eraserPopover = null;
		}
		if (this.shapePopover) {
			this.shapePopover.close();
			this.shapePopover = null;
		}
		if (this.textPopover) {
			this.textPopover.close();
			this.textPopover = null;
		}
		this.anglePopover?.close();
		if (this.sizeAdjustmentPopover) {
			this.sizeAdjustmentPopover.close();
			this.sizeAdjustmentPopover = null;
		}
	}

	private togglePenPopover(buttonEl: HTMLElement): void {
		if (this.penPopover) {
			this.penPopover.close();
			this.penPopover = null;
			return;
		}
		this.closeAllPopovers();

		this.penPopover = new PenPopover({
			anchorEl: buttonEl,
			currentStyle: this.currentStyle,
			currentDashStyle: this.penDashStyle,
			stylusOnlyMode: this.stylusOnlyMode,
			onToggleStylusOnly: () => {
				this.toggleStylusOnlyMode();
			},
			onSmoothingChange: (smoothing) => {
				this.setSmoothingFactor(smoothing);
			},
			onDashStyleChange: (dash) => {
				this.setPenDashStyle(dash);
			},
			onClose: () => {
				this.penPopover = null;
			},
		});
		this.penPopover.open();
	}

	private toggleHighlighterPopover(buttonEl: HTMLElement): void {
		if (this.highlighterPopover) {
			this.highlighterPopover.close();
			this.highlighterPopover = null;
			return;
		}
		this.closeAllPopovers();

		this.highlighterPopover = new HighlighterPopover({
			anchorEl: buttonEl,
			currentStyle: this.currentStyle,
			currentDashStyle: this.highlighterDashStyle,
			onDashStyleChange: (dash) => {
				this.setHighlighterDashStyle(dash);
			},
			onOpacityChange: (opacity) => {
				this.highlighterOpacity = opacity;
				if (this.currentStyle.tool === 'highlighter') {
					this.currentStyle.opacity = opacity;
					this.pageCanvases.forEach((pc) => pc.setStyle({ opacity }));
				}
			},
			onClose: () => {
				this.highlighterPopover = null;
			},
		});
		this.highlighterPopover.open();
	}

	private toggleEraserPopover(buttonEl: HTMLElement): void {
		if (this.eraserPopover) {
			this.eraserPopover.close();
			this.eraserPopover = null;
			return;
		}
		this.closeAllPopovers();

		this.eraserPopover = new EraserPopover({
			anchorEl: buttonEl,
			currentStyle: this.currentStyle,
			onModeChange: (mode) => {
				this.setEraserMode(mode);
			},
			onRadiusChange: (radius) => {
				this.setEraserRadius(radius);
			},
			onClearPage: () => {
				this.clearActivePageStrokes();
			},
			onClose: () => {
				this.eraserPopover = null;
			},
		});
		this.eraserPopover.open();
	}

	private toggleShapePopover(buttonEl: HTMLElement): void {
		if (this.shapePopover) {
			this.shapePopover.close();
			this.shapePopover = null;
			return;
		}
		this.closeAllPopovers();

		this.shapePopover = new ShapePopover({
			anchorEl: buttonEl,
			currentStyle: this.currentStyle,
			currentDashStyle: this.shapeDashStyle,
			onDashStyleChange: (dash) => {
				this.setShapeDashStyle(dash);
			},
			onOpacityChange: (opacity) => {
				this.setShapeOpacity(opacity);
			},
			onFillToggle: () => {
				this.toggleShapeFill();
			},
			onClose: () => {
				this.shapePopover = null;
			},
		});
		this.shapePopover.open();
	}

	private refreshAngleButton(): void {
		this.angleBtn?.closest('.betternotebook-view-root')?.toggleClass('is-hiding-angles', !(this.plugin.settings?.showAngles ?? true));
		const on = this.plugin.settings?.angleSnapEnabled ?? true;
		if (!this.angleBtn) return;
		this.angleBtn.toggleClass('is-active', on);
		this.angleBtn.title = t('angle_snap');
		this.angleBtn.setAttribute('aria-pressed', String(on));
	}

	private toggleAnglePopover(buttonEl: HTMLElement): void {
		if (this.anglePopover) {
			this.anglePopover.close();
			return;
		}
		this.closeAllPopovers();
		this.anglePopover = new AnglePopover({
			anchorEl: buttonEl,
			snap: angleSnapOf(this.plugin.settings),
			showAngles: this.plugin.settings.showAngles ?? true,
			onChange: (snap, showAngles) => {
				Object.assign(this.plugin.settings, {
					angleSnapEnabled: snap.enabled,
					angleSnapStep: snap.step,
					angleSnapRange: snap.range,
					showAngles,
				});
				void this.plugin.saveSettings();
				this.plugin.applyLiveSettings();
			},
			onClose: () => {
				this.anglePopover = null;
			},
		});
		this.anglePopover.open();
	}

	private toggleTextPopover(buttonEl: HTMLElement): void {
		if (this.textPopover) {
			this.textPopover.close();
			this.textPopover = null;
			return;
		}
		this.closeAllPopovers();
		this.textPopover = new TextPopover({
			anchorEl: buttonEl,
			defaults: textDefaultsOf(this.plugin.settings),
			onChange: (defaults) => {
				// A new object: the stored settings never share it with DEFAULT_SETTINGS
				this.plugin.settings.textDefaults = defaults;
				void this.plugin.saveSettings();
			},
			onClose: () => {
				this.textPopover = null;
			},
		});
		this.textPopover.open();
	}

	private toggleLassoPopover(buttonEl: HTMLElement): void {
		if (this.lassoPopover) {
			this.lassoPopover.close();
			this.lassoPopover = null;
			return;
		}
		this.closeAllPopovers();

		this.lassoPopover = new LassoPopover({
			anchorEl: buttonEl,
			currentStyle: this.currentStyle,
			onModeChange: (mode) => {
				this.setLassoMode(mode);
			},
			onFilterChange: (filter) => {
				this.currentStyle.lassoFilter = filter;
				this.pageCanvases.forEach((pc) => pc.setStyle({ lassoFilter: filter }));
			},
			clipsShown: this.plugin.settings.showClips ?? true,
			onClipsShownChange: (shown) => {
				this.plugin.settings.showClips = shown;
				void this.plugin.saveSettings();
				this.plugin.applyLiveSettings();
			},
			onPaste: () => {
				this.pasteLassoClipboard();
			},
			onClose: () => {
				this.lassoPopover = null;
			},
		});
		this.lassoPopover.open();
	}

	public setEraserMode(mode: EraserMode): void {
		this.currentStyle.eraserMode = mode;
		this.pageCanvases.forEach((pc) => pc.setStyle({ eraserMode: mode }));
		this.plugin.settings.eraserMode = mode;
		void this.plugin.saveSettings();
		this.refreshToolItems?.();
		const label = mode === 'stroke' ? t('popover_eraser_stroke') : t('popover_eraser_precision');
		new Notice(`${t('notice_eraser_mode')} ${label}`);
	}

	public toggleEraserMode(): void {
		const nextMode: EraserMode =
			this.currentStyle.eraserMode === 'stroke' ? 'precision' : 'stroke';
		this.setEraserMode(nextMode);
	}

	public setEraserRadius(radius: number): void {
		this.currentStyle.eraserRadius = radius;
		this.pageCanvases.forEach((pc) => pc.setStyle({ eraserRadius: radius }));
		this.plugin.settings.eraserRadius = radius;
		this.setSlot('eraserRadiusSlots', this.plugin.settings.eraserActiveSlotIndex ?? 0, radius);
		void this.plugin.saveSettings();
		this.renderSizeSlots();
		new Notice(`${t('popover_eraser_size')}: ${Math.round(radius)} px`);
	}

	public setPenDashStyle(dashStyle: DashStyle): void {
		this.penDashStyle = dashStyle;
		this.plugin.settings.penDashStyle = dashStyle;
		void this.plugin.saveSettings();
		if (this.currentStyle.tool === 'pen') {
			this.currentStyle.dashStyle = dashStyle;
			this.pageCanvases.forEach((pc) => pc.setStyle({ dashStyle }));
		}
		new Notice(`${t('notice_pen_dash')} ${this.dashLabel(dashStyle)}`, 1500);
	}

	public setHighlighterDashStyle(dashStyle: DashStyle): void {
		this.highlighterDashStyle = dashStyle;
		this.plugin.settings.highlighterDashStyle = dashStyle;
		void this.plugin.saveSettings();
		if (this.currentStyle.tool === 'highlighter') {
			this.currentStyle.dashStyle = dashStyle;
			this.pageCanvases.forEach((pc) => pc.setStyle({ dashStyle }));
		}
		new Notice(`${t('notice_highlighter_dash')} ${this.dashLabel(dashStyle)}`, 1500);
	}

	public setShapeDashStyle(dashStyle: DashStyle): void {
		this.shapeDashStyle = dashStyle;
		this.plugin.settings.shapeDashStyle = dashStyle;
		void this.plugin.saveSettings();
		if (this.currentStyle.tool === 'shape') {
			this.currentStyle.dashStyle = dashStyle;
			this.pageCanvases.forEach((pc) => pc.setStyle({ dashStyle }));
		}
		new Notice(`${t('notice_shape_dash')} ${this.dashLabel(dashStyle)}`, 1500);
	}



	private dashLabel(dashStyle: DashStyle): string {
		return dashStyle === 'dashed' ? t('dash_dashed') : dashStyle === 'dotted' ? t('dash_dotted') : t('dash_solid');
	}

	public setShapeOpacity(opacity: number): void {
		this.shapeOpacity = opacity;
		this.plugin.settings.defaultOpacity = opacity;
		void this.plugin.saveSettings();
		if (this.currentStyle.tool === 'shape') {
			this.currentStyle.opacity = opacity;
			this.pageCanvases.forEach((pc) => pc.setStyle({ opacity }));
		}
		new Notice(`${t('popover_line_opacity')}: ${Math.round(opacity * 100)}%`, 1500);
	}

	public toggleShapeFill(): void {
		this.currentStyle.hasFill = !this.currentStyle.hasFill;
		this.currentStyle.fillOpacity = this.currentStyle.fillOpacity ?? 0.25;
		this.plugin.settings.defaultShapeFill = this.currentStyle.hasFill;
		void this.plugin.saveSettings();
		this.pageCanvases.forEach((pc) =>
			pc.setStyle({
				hasFill: this.currentStyle.hasFill,
				fillOpacity: this.currentStyle.fillOpacity,
			}),
		);
		new Notice(this.currentStyle.hasFill ? t('notice_fill_on') : t('notice_fill_off'), 1500);
	}

	public setLassoMode(mode: LassoSelectionMode): void {
		this.currentStyle.lassoMode = mode;
		this.pageCanvases.forEach((pc) => pc.setStyle({ lassoMode: mode }));
		this.refreshToolItems?.();
		new Notice(`${t('toolbar_lasso')}: ${mode === 'rectangle' ? t('lasso_rectangle') : t('lasso_freehand')}`, 1500);
	}

	public toggleLassoFilterAll(): void {
		const current = this.currentStyle.lassoFilter ?? { ...DEFAULT_LASSO_FILTER };
		current.all = !current.all;
		if (current.all) {
			current.handwriting = true;
			current.highlighter = true;
			current.shapes = true;
			current.images = true;
			current.texts = true;
			current.tapes = true;
		}
		this.currentStyle.lassoFilter = current;
		this.pageCanvases.forEach((pc) => pc.setStyle({ lassoFilter: current }));
		this.renderToolbar();
		new Notice(`${t('toolbar_lasso')}: ${current.all ? t('lasso_all_on') : t('lasso_filter_active')}`, 1500);
	}

	public toggleLassoFilter(
		key: 'handwriting' | 'highlighter' | 'shapes' | 'images',
	): void {
		const current = this.currentStyle.lassoFilter ?? { ...DEFAULT_LASSO_FILTER };
		current[key] = !current[key];
		current.all = false;
		this.currentStyle.lassoFilter = current;
		this.pageCanvases.forEach((pc) => pc.setStyle({ lassoFilter: current }));
		this.renderToolbar();
	}

	public pasteLassoClipboard(): boolean {
		const targetCanvas = this.activePageId
			? this.pageCanvases.get(this.activePageId)
			: this.pageCanvases.values().next().value;
		if (targetCanvas) {
			const success = targetCanvas.pasteLassoClipboard();
			if (success) {
				this.scheduleSave();
			}
			return success;
		}
		return false;
	}

	public clearActivePageStrokes(): void {
		const targetPageId = this.activePageId || this.engine.getPages()[0]?.id;
		if (!targetPageId) return;
		const pc = this.pageCanvases.get(targetPageId);
		if (pc) {
			pc.clearStrokes();
			this.scheduleSave();
			new Notice(t('command_clear_current_page'));
		}
	}

	/** Undo or redo; an open text box is committed first so its edit is a step of its own. */
	private historyStep(redo: boolean): void {
		this.commitOpenText();
		this.applyHistory(redo ? this.engine.redo() : this.engine.undo());
	}

	/** Updates the UI after undo/redo. */
	private applyHistory(action: NotebookAction | null): void {
		if (!action) return;
		if (action.type === 'page_edit') {
			this.pageCanvases.get(action.pageId)?.refresh();
			this.sidebar?.invalidatePage(action.pageId);
		} else {
			// A page was added or removed: rebuild the page list
			const scrollTop = this.scrollContainerEl.scrollTop;
			this.renderAllPages();
			this.scrollContainerEl.scrollTop = scrollTop;
			if (!this.activePageId || !this.pageCanvases.has(this.activePageId)) {
				this.activePageId = this.engine.getPages()[0]?.id ?? null;
			}
			this.sidebar.refresh();
			this.sidebar.setActivePageId(this.activePageId);
			this.updatePageIndicator();
		}
		this.scheduleSave();
	}

	// ----------------------------------------------------
	// Image & Document Insertion
	// ----------------------------------------------------

	private showImageSourceMenu(e: MouseEvent | HTMLElement): void {
		const menu = new Menu();
		menu.setUseNativeMenu(false);
		menu.addItem((item) =>
			item
				.setTitle(t('img_source_device'))
				.setIcon('folder-open')
				.onClick(() => {
					this.openImageFileDialog();
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle(t('img_source_vault'))
				.setIcon('vault')
				.onClick(() => {
					this.openVaultImageDialog();
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle(t('img_source_clipboard'))
				.setIcon('clipboard')
				.onClick(() => {
					void this.pasteImageFromClipboard();
				}),
		);

		const el =
			e instanceof HTMLElement
				? e
				: (e.currentTarget as HTMLElement) ||
				  (e.target as HTMLElement);
		if (el && typeof el.getBoundingClientRect === 'function') {
			const rect = el.getBoundingClientRect();
			menu.showAtPosition({ x: Math.max(8, rect.left), y: rect.bottom + 5 });
		} else if (e instanceof MouseEvent) {
			menu.showAtMouseEvent(e);
		}
	}

	private openImageFileDialog(): void {
		const doc = this.containerEl.ownerDocument || activeDocument || document;
		const fileInput = doc.body.createEl('input', {
			type: 'file',
			cls: 'betternotebook-hidden-input',
			attr: { accept: 'image/*' },
		});

		fileInput.addEventListener('change', () => {
			const file = fileInput.files?.[0];
			if (file) {
				const reader = new FileReader();
				reader.onload = () => {
					const dataUrl = reader.result as string;
					this.insertImageToActivePage(dataUrl);
				};
				reader.readAsDataURL(file);
			}
			fileInput.remove();
		});

		fileInput.click();
	}

	private openVaultImageDialog(): void {
		new VaultImageModal(this.app, (file: TFile) => {
			void this.insertVaultImageToActivePage(file);
		}).open();
	}

	private async insertVaultImageToActivePage(file: TFile): Promise<void> {
		try {
			const buffer = await this.app.vault.readBinary(file);
			const blob = new Blob([buffer], { type: mimeForExtension(file.extension) });
			const reader = new FileReader();
			reader.onload = () => {
				// The picked file itself backs the image: no copy is written
				this.insertImageToActivePage(reader.result as string, file.path);
			};
			reader.readAsDataURL(blob);
		} catch (err) {
			new Notice(`${t('img_load_error')} ${String(err)}`);
		}
	}

	private async pasteImageFromClipboard(): Promise<void> {
		try {
			if (navigator.clipboard?.read) {
				const items = await navigator.clipboard.read();
				for (const item of items) {
					const imageType = item.types.find((t) => t.startsWith('image/'));
					if (imageType) {
						const blob = await item.getType(imageType);
						const reader = new FileReader();
						reader.onload = () => {
							const dataUrl = reader.result as string;
							this.insertImageToActivePage(dataUrl);
						};
						reader.readAsDataURL(blob);
						return;
					}
				}
			}
			new Notice(t('img_clipboard_empty'));
		} catch {
			new Notice(t('img_clipboard_denied'));
		}
	}

	private insertImageToActivePage(dataUrl: string, vaultPath?: string): void {
		const targetPageId =
			this.activePageId ?? this.engine.getPages()[0]?.id;
		if (!targetPageId) return;

		const pc = this.pageCanvases.get(targetPageId);
		if (!pc) return;

		const img = new Image();
		img.onload = () => {
			const maxDim = 340;
			let w = img.naturalWidth || maxDim;
			let h = img.naturalHeight || maxDim;

			if (w > maxDim || h > maxDim) {
				const ratio = Math.min(maxDim / w, maxDim / h);
				w = Math.round(w * ratio);
				h = Math.round(h * ratio);
			}

			const posX = Math.max(20, Math.round((pc.cssWidth - w) / 2));
			const posY = 100;

			const pageImg: PageImage = {
				id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
				src: downscaleImage(img, dataUrl),
				vaultPath,
				x: posX,
				y: posY,
				width: w,
				height: h,
			};

			if (vaultPath) this.imageFiles.register(vaultPath, pageImg.src);
			pc.addImage(pageImg);
			new Notice(t('img_inserted'));
		};
		img.src = dataUrl;
	}

	// ----------------------------------------------------
	// Notebook Management & Persistence
	// ----------------------------------------------------


	private renderNotebookSelector(host: HTMLElement): void {
		const folderBtn = host.createEl('button', {
			cls: 'betternotebook-notebook-selector-btn betternotebook-folder-selector-btn',
			title: t('folder_select_tip'),
		});
		setIcon(folderBtn.createSpan({ cls: 'betternotebook-notebook-icon' }), 'folder');
		this.folderTitleEl = folderBtn.createSpan({
			cls: 'betternotebook-notebook-title',
			text: this.currentFolderLabel(),
		});
		setIcon(folderBtn.createSpan({ cls: 'betternotebook-notebook-chevron' }), 'chevron-down');
		folderBtn.addEventListener('click', (e) => this.openFoldersMenu(e));

		const notebookBtn = host.createEl('button', {
			cls: 'betternotebook-notebook-selector-btn',
			title: t('menu_manage_notebooks'),
		});
		const docTitle = this.file?.basename || this.engine.getDocument().title || t('notebook_name');
		const bookIcon = notebookBtn.createSpan({ cls: 'betternotebook-notebook-icon' });
		setIcon(bookIcon, 'book-open');
		const titleSpan = notebookBtn.createSpan({
			cls: 'betternotebook-notebook-title',
			text: docTitle,
		});
		this.notebookTitleEl = titleSpan;
		const chevron = notebookBtn.createSpan({ cls: 'betternotebook-notebook-chevron' });
		setIcon(chevron, 'chevron-down');

		notebookBtn.addEventListener('click', (e) => {
			this.openNotebooksMenu(e);
		});
	}

	public updateNotebookTitleUI(): void {
		const title = this.file?.basename || this.engine.getDocument().title || t('notebook_name');
		if (this.notebookTitleEl) {
			this.notebookTitleEl.setText(title);
		}
		this.folderTitleEl?.setText(this.currentFolderLabel());
		this.sidebar?.refresh();
	}

	private rootFolderPath(): string {
		return normalizePath(this.store.getFolder());
	}

	/** Vault path of the open notebook's folder. */
	private currentFolderPath(): string | undefined {
		return this.file?.parent?.path;
	}

	private labelOf(folder: NotebookFolder | string): string {
		const path = typeof folder === 'string' ? folder : folder.path;
		// The vault root itself is shown by the vault's name
		if (path === '/') return this.app.vault.getName();
		const label = typeof folder === 'string' ? folderLabel(this.rootFolderPath(), folder) : folder.label;
		return label || t('folder_none');
	}

	/** Runs a folder action and shows a notice instead of failing silently. */
	private async runFolderAction(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (err) {
			if (err instanceof FolderExistsError) {
				new Notice(t('folder_exists'));
			} else {
				console.error('BetterNoteBooks:', err);
				new Notice(`${t('folder_action_failed')} ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	private currentFolderLabel(): string {
		const path = this.currentFolderPath();
		return path ? this.labelOf(path) : t('folder_none');
	}

	/** The notebooks folder and its subfolders, plus the open notebook's folder if it lies elsewhere. */
	private async pickableFolders(): Promise<NotebookFolder[]> {
		const folders = listFolders(await this.store.getRootFolder());
		const current = this.currentFolderPath();
		if (current && !folders.some((f) => f.path === current)) {
			folders.unshift({ path: current, label: folderLabel(this.rootFolderPath(), current) });
		}
		return folders;
	}

	private openFoldersMenu(e: MouseEvent): void {
		const menu = new Menu();
		menu.setUseNativeMenu(false);
		void (async () => {
			const current = this.currentFolderPath();
			for (const folder of await this.pickableFolders()) {
				const isActive = folder.path === current;
				menu.addItem((item) =>
					item
						.setTitle(`${isActive ? '✓  ' : '    '}${this.labelOf(folder)}`)
						.setIcon('folder')
						.onClick(() => {
							if (!isActive) void this.runFolderAction(() => this.switchToFolder(folder.path));
						}),
				);
			}
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle(`${t('folder_new')}…`)
					.setIcon('folder-plus')
					.onClick(() => this.promptCreateFolder()),
			);
			// Only folders the plugin manages, below the notebooks folder, can be renamed here
			const currentFolder = current ? this.app.vault.getAbstractFileByPath(current) : null;
			if (currentFolder instanceof TFolder && current?.startsWith(`${this.rootFolderPath()}/`)) {
				menu.addItem((item) =>
					item
						.setTitle(`${t('folder_rename')}…`)
						.setIcon('edit')
						.onClick(() => this.promptRenameFolder(currentFolder)),
				);
				menu.addItem((item) =>
					item
						.setTitle(`${t('folder_delete')}…`)
						.setIcon('trash-2')
						.setWarning(true)
						.onClick(() => this.confirmDeleteFolder(currentFolder)),
				);
			}
			menu.showAtMouseEvent(e);
		})();
	}

	/** Opens the most recently edited notebook in a folder, or offers to create one there. */
	private async switchToFolder(folderPath: string): Promise<void> {
		await this.save();
		const files = await this.store.listNotebookFiles(folderPath);
		if (files[0]) {
			await this.leaf.openFile(files[0]);
		} else {
			this.promptCreateNewNotebook(folderPath, t('folder_empty_new_notebook'));
		}
	}

	private promptCreateFolder(): void {
		new PromptModal(this.app, t('folder_new'), '', t('folder_name_prompt'), (name) => {
			if (!name.trim()) return;
			void this.runFolderAction(async () => {
				const created = await this.store.createFolder(name, this.rootFolderPath());
				await this.switchToFolder(created.path);
			});
		}).open();
	}

	private promptRenameFolder(folder: TFolder): void {
		new PromptModal(this.app, t('folder_rename'), folder.name, t('folder_name_prompt'), (name) => {
			if (!name.trim() || name.trim() === folder.name) return;
			void this.runFolderAction(async () => {
				await this.save();
				await this.store.renameFolder(folder, name);
				this.updateNotebookTitleUI();
			});
		}).open();
	}

	/** Where deleted files go, as Obsidian's "Deleted files" setting says. */
	private trashText(): { hint: string; button: string } {
		const option = (this.app.vault as unknown as { getConfig?: (key: string) => unknown }).getConfig?.('trashOption');
		if (option === 'none') return { hint: t('trash_hint_none'), button: t('trash_button_delete') };
		if (option === 'local') return { hint: t('trash_hint_local'), button: t('folder_delete_button') };
		return { hint: t('trash_hint_system'), button: t('folder_delete_button') };
	}

	/** Opens another notebook, preferring the same folder; creates one if none is left. */
	private async leaveNotebooks(gone: (f: TFile) => boolean, folderPath?: string): Promise<void> {
		const sameFolder = folderPath ? await this.store.listNotebookFiles(folderPath) : [];
		const next =
			sameFolder.find((f) => !gone(f)) ??
			(await this.store.listNotebookFiles()).find((f) => !gone(f)) ??
			(await this.store.createNewNotebookFile(undefined, undefined, undefined, undefined, folderPath));
		await this.leaf.openFile(next);
	}

	/** Inserts PDF pages after the current page (one undo step) and shows them. */
	public insertPdfPages(path: string, pages: { page: number; size: PageDimensions }[]): void {
		if (this.refuseUnreadable()) return;
		const inserted = this.engine.insertPdfPages(this.activePageId, path, pages);
		this.renderAllPages();
		this.sidebar.refresh();
		this.updatePageIndicator();
		this.scheduleSave();
		const first = inserted[0];
		if (first) {
			this.activePageId = first.id;
			this.sidebar.setActivePageId(first.id);
			window.setTimeout(() => this.scrollToPage(first.id), 30);
		}
	}

	/** Opens the PDF import for this notebook. */
	public openPdfImport(): void {
		new PdfImportModal(this.plugin, this.isReadable() ? this : null, undefined, (file) => {
			if (file !== this.file) void this.leaf.openFile(file);
		}).open();
	}

	/** A PDF (or a folder above it) was renamed: point this notebook's PDF pages at the new path. */
	public onPdfRenamed(oldPath: string, newPath: string): void {
		if (!rewritePdfPaths(this.engine.getDocument(), oldPath, newPath)) return;
		this.scheduleSave();
		this.renderAllPages();
	}

	private confirmDeleteNotebook(): void {
		const file = this.file;
		if (!file) return;
		const trash = this.trashText();
		new ConfirmModal(this.app, `${t('notebook_delete')}: "${file.basename}"`, [trash.hint], trash.button, () => {
			void this.runFolderAction(async () => {
				await this.save();
				await this.leaveNotebooks((f) => f === file, file.parent?.path);
				await this.store.deleteNotebook(file);
				new Notice(`${t('notice_notebook_deleted')} "${file.basename}"`);
			});
		}).open();
	}

	private confirmDeleteFolder(folder: TFolder): void {
		const label = this.labelOf(folder.path);
		const { notebooks, otherFiles } = folderContents(folder);
		new ConfirmModal(
			this.app,
			`${t('folder_delete')}: "${label}"`,
			[
				`${t('folder_delete_notebooks')} ${notebooks}`,
				`${t('folder_delete_files')} ${otherFiles}`,
				this.trashText().hint,
			],
			this.trashText().button,
			() => {
				void this.runFolderAction(async () => {
					await this.save();
					// Leave the folder first if the open notebook is in it
					const open = this.file;
					if (open && open.path.startsWith(`${folder.path}/`)) {
						await this.leaveNotebooks((f) => f.path.startsWith(`${folder.path}/`), folder.parent?.path);
					}
					await this.store.deleteFolder(folder);
					this.updateNotebookTitleUI();
					new Notice(`${t('notice_folder_deleted')} "${label}"`);
				});
			},
		).open();
	}

	private openMoveToFolderMenu(e: MouseEvent): void {
		const file = this.file;
		if (!file) return;
		const menu = new Menu();
		menu.setUseNativeMenu(false);
		void (async () => {
			const current = this.currentFolderPath();
			for (const folder of await this.pickableFolders()) {
				const isActive = folder.path === current;
				menu.addItem((item) =>
					item
						.setTitle(this.labelOf(folder))
						.setIcon('folder')
						.setDisabled(isActive)
						.onClick(() => {
							if (isActive) return;
							void this.runFolderAction(async () => {
								await this.save();
								await this.store.moveNotebook(file, folder.path);
								this.updateNotebookTitleUI();
								new Notice(`${t('notice_notebook_moved')} "${this.labelOf(folder)}"`);
							});
						}),
				);
			}
			menu.showAtMouseEvent(e);
		})();
	}

	private openNotebooksMenu(e: MouseEvent): void {
		const menu = new Menu();
		menu.setUseNativeMenu(false);

		const currentTitle = this.file?.basename || this.engine.getDocument().title || t('notebook_name');

		// Active notebook label
		menu.addItem((item) =>
			item
				.setTitle(`${t('menu_current_notebook')} ${currentTitle}`)
				.setIcon('book-open')
				.setDisabled(true),
		);

		menu.addSeparator();

		void (async () => {
			const files = await this.store.listNotebookFiles(this.currentFolderPath());
			if (files.length > 0) {
				for (const file of files) {
					const isActive = this.file?.path === file.path;
					const displayName = file.basename;
					menu.addItem((item) => {
						item
							.setTitle(`${isActive ? '✓  ' : '    '}${displayName}`)
							.setIcon('book')
							.onClick(() => {
								if (!isActive) {
									void this.leaf.openFile(file);
								}
							});
					});
				}
				menu.addSeparator();
			}

			// New notebook
			menu.addItem((item) =>
				item
					.setTitle(`${t('command_create_new_notebook')}...`)
					.setIcon('plus')
					.onClick(() => {
						this.promptCreateNewNotebook();
					}),
			);

			// Rename current notebook
			menu.addItem((item) =>
				item
					.setTitle(`${t('menu_rename_notebook')}...`)
					.setIcon('edit')
					.onClick(() => {
						this.promptRenameNotebook();
					}),
			);

			menu.addItem((item) =>
				item
					.setTitle(`${t('notebook_delete')}…`)
					.setIcon('trash-2')
					.setWarning(true)
					.onClick(() => this.confirmDeleteNotebook()),
			);

			menu.addItem((item) =>
				item
					.setTitle(`${t('notebook_move_to_folder')}…`)
					.setIcon('folder-input')
					.onClick(() => this.openMoveToFolderMenu(e)),
			);

			menu.addItem((item) =>
				item
					.setTitle(`${t('pdf_import')}…`)
					.setIcon('file-input')
					.onClick(() => this.openPdfImport()),
			);

			menu.addItem((item) =>
				item
					.setTitle(`${t('export_title')}…`)
					.setIcon('download')
					.onClick(() => this.openExport()),
			);

			menu.showAtMouseEvent(e);
		})();
	}

	/** Asks for a name and creates a notebook in folderPath (default: the open notebook's folder). */
	public promptCreateNewNotebook(folderPath = this.currentFolderPath(), title = t('command_create_new_notebook')): void {
		const modal = new PromptModal(
			this.app,
			title,
			'',
			defaultNotebookName(),
			(name) => {
				void (async () => {
					// An empty name gets the default name (with a number if it is taken)
					const trimmed = name.trim();

					await this.save();

					const newFile = await this.store.createNewNotebookFile(
						trimmed,
						undefined,
						undefined,
						undefined,
						folderPath,
					);
					this.plugin.settings.lastActiveNotebookPath = newFile.path;
					await this.plugin.saveSettings();

					await this.leaf.openFile(newFile);
					new Notice(`${t('command_create_new_notebook')}: "${newFile.basename}"`);
				})();
			},
			true,
		);
		modal.open();
	}

	public promptRenameNotebook(): void {
		if (!this.file) return;
		const currentTitle = this.file.basename;
		const modal = new PromptModal(
			this.app,
			t('notebook_rename'),
			currentTitle,
			'',
			(newName) => {
				void (async () => {
					const trimmed = newName.trim();
					if (!trimmed || trimmed === currentTitle) return;

					await this.save();
					await this.store.renameNotebookFile(this.file!, trimmed);
					this.updateNotebookTitleUI();
					new Notice(`${t('notice_notebook_renamed')} "${trimmed}"`);
				})();
			},
		);
		modal.open();
	}

	private updateSaveStatus(status: SaveStatus): void {
		if (!this.saveStatusEl) return;
		renderSaveStatus(this.saveStatusEl, status);
	}

	/** Marks the notebook as changed; Obsidian writes it after a short debounce. */
	private scheduleSave(): void {
		if (this.unreadable !== null) return;
		this.hasUnsavedChanges = true;
		if (!this.isSaving) this.updateSaveStatus('dirty');
		this.requestSave();
	}

	/** Shows the real save state instead of a timer-based guess. */
	public override async save(clear?: boolean): Promise<void> {
		// The file on disk may be whole again by now, or repairable by hand: never write over it
		if (this.unreadable !== null) {
			if (clear) this.clear();
			return;
		}
		this.isSaving = true;
		this.hasUnsavedChanges = false;
		this.updateSaveStatus('saving');
		try {
			await this.externalizeImages();
			await super.save(clear);
			this.updateSaveStatus(this.hasUnsavedChanges ? 'dirty' : 'saved');
		} catch (err) {
			this.hasUnsavedChanges = true;
			this.updateSaveStatus('dirty');
			throw err;
		} finally {
			this.isSaving = false;
		}
	}

	private async saveNotebookExplicit(): Promise<void> {
		if (this.refuseUnreadable()) return;
		try {
			await this.save();
			new Notice(`${t('notice_notebook_saved')} ${this.file?.basename || ''}`);
		} catch (err) {
			new Notice(`${t('notice_save_error')} ${String(err)}`);
		}
	}

	private getInkSettings(): InkSettings {
		const st = this.plugin.settings;
		return {
			pressureSensitivity: st.pressureSensitivity ?? 1,
			smoothing: st.smoothingFactor ?? 0.35,
			shapeRecognition: st.shapeRecognitionEnabled ?? true,
			shapeHoldMs: st.shapeHoldDurationMs ?? 450,
			renderQuality: st.renderQuality ?? 'balanced',
			penBarrelAction: st.penBarrelAction ?? 'radial',
			penEraserAction: st.penEraserAction ?? 'eraser',
			radialLongPress: st.radialLongPress ?? true,
			mouseRightAction: st.mouseRightAction ?? 'radial',
			angleSnap: angleSnapOf(st),
		};
	}

	/** Applies changed display settings (e.g. rendering quality) to all pages. */
	public refreshRendering(): void {
		this.pageCanvases.forEach((pc) => pc.updateResolution(true));
		this.sidebar?.setShowThumbnails(this.plugin.settings?.showPageThumbnails ?? true);
	}

	public cancelActiveStrokes(): void {
		this.pageCanvases.forEach((pc) => pc.cancelCurrentStroke());
	}

	public updateZoomBadge(zoom: number): void {
		if (this.zoomBadgeEl) {
			this.zoomBadgeEl.setText(`${Math.round(zoom * 100)}%`);
		}
	}

	public override onResize(): void {
		super.onResize();
		this.zoomController?.updateLayout();
	}

	public override async onClose(): Promise<void> {
		this.zoomController?.destroy();
		this.toolbarFit?.destroy();
		this.toolbarFit = null;

		if (this.intersectionObserver) {
			this.intersectionObserver.disconnect();
			this.intersectionObserver = null;
		}

		this.destroyPages();
		this.colorDrag?.unlisten();

		this.closeAllPopovers();

		if (this.scrollFrame !== null) {
			window.cancelAnimationFrame(this.scrollFrame);
			this.scrollFrame = null;
		}
		this.radialMenu?.close();
		this.sidebar?.destroy();
		this.imageFiles.dispose();

		await super.onClose();
		releaseUnusedPdfs(this.app, this);
	}
}

/**
 * Closes the PDFs no open notebook shows (after a notebook closed or switched
 * files). Waits a moment so a newly opened notebook's pages count.
 */
function releaseUnusedPdfs(app: App, closing?: DrawingView): void {
	window.setTimeout(() => {
		const keep = new Set<string>();
		for (const leaf of app.workspace.getLeavesOfType(VIEW_TYPE_DRAWING)) {
			const view = leaf.view;
			if (view instanceof DrawingView && view !== closing) for (const path of view.pdfPaths()) keep.add(path);
		}
		pdfSourceFor(app).retainOnly(keep);
	}, 2000);
}

/** Longest side of an inserted image. Larger photos only bloat the notebook file. */
