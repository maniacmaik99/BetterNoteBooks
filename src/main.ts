import { Plugin, WorkspaceLeaf, Notice, TAbstractFile, TFile, TFolder } from 'obsidian';
import { VIEW_TYPE_DRAWING, DrawingView } from './ui/drawing-view';
import { BetterNotebookSettings, DEFAULT_SETTINGS } from './types';
import { BetterNotebookSettingTab } from './settings';
import { NotebookStore } from './storage/notebook-store';
import { setLanguage, t } from './i18n';
import { runAllBenchmarks } from './utils/benchmark';
import { PenDiagnostics } from './ui/pen-diagnostics';
import { EmbedContext, NotebookPageEmbed } from './ui/page-embed';
import { NotebookPickerModal } from './ui/notebook-picker-modal';
import { disposePdfSource, pdfSourceFor } from './pdf/pdf-source';
import { PdfImportModal } from './ui/pdf-import-modal';

/** Obsidian's (undocumented) registry for ![[embeds]] of custom file types. */
interface EmbedRegistry {
	isExtensionRegistered(ext: string): boolean;
	registerExtension(ext: string, creator: (ctx: EmbedContext, file: TFile, subpath: string) => unknown): void;
	unregisterExtension(ext: string): void;
}

export { VIEW_TYPE_DRAWING };

export default class BetterNotebookPlugin extends Plugin {
	settings!: BetterNotebookSettings;
	private penDiagnostics: PenDiagnostics | null = null;

	async onload(): Promise<void> {
		// Keep PDF pages pointing at their PDF when it (or a folder above it) is renamed or moved
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (file instanceof TFolder || (file instanceof TFile && file.extension.toLowerCase() === 'pdf')) {
					pdfSourceFor(this.app).forget(oldPath);
					void this.followRenamedPdf(oldPath, file.path);
				}
			}),
		);
		// A replaced or deleted PDF is loaded again on its next use
		const forgetPdf = (file: TAbstractFile) => {
			if (file instanceof TFile && file.extension.toLowerCase() === 'pdf') pdfSourceFor(this.app).forget(file.path);
		};
		this.registerEvent(this.app.vault.on('modify', forgetPdf));
		this.registerEvent(this.app.vault.on('delete', forgetPdf));

		await this.loadSettings();
		setLanguage(this.settings.language);

		this.registerView(
			VIEW_TYPE_DRAWING,
			(leaf) => new DrawingView(leaf, this),
		);

		this.registerExtensions(['bnp'], VIEW_TYPE_DRAWING);
		this.registerPageEmbeds();

		this.addRibbonIcon('pencil', t('ribbon_open_betternotebooks'), () => {
			void this.activateView();
		});

		this.addCommand({
			id: 'open-drawing-view',
			name: t('command_open_drawing_view'),
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: 'create-new-notebook',
			name: t('command_create_new_notebook'),
			callback: () => {
				void (async () => {
					const leaf = await this.activateView();
					if (leaf?.view instanceof DrawingView) {
						leaf.view.promptCreateNewNotebook();
					}
				})();
			},
		});

		this.addCommand({
			id: 'import-pdf',
			name: t('pdf_import'),
			callback: () => this.openPdfImport(),
		});

		// Right-click on a PDF: import it as notebook pages
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'pdf') return;
				menu.addItem((item) =>
					item
						.setTitle(t('pdf_import_annotate'))
						.setIcon('pencil')
						.onClick(() => this.openPdfImport(file)),
				);
			}),
		);

		this.addCommand({
			id: 'open-notebook-file',
			name: t('command_open_notebook_file'),
			callback: () => {
				void (async () => {
					const store = new NotebookStore(this.app, this);
					const files = await store.listNotebookFiles();
					if (files.length === 0) {
						new Notice(t('notice_no_notebooks'));
						return;
					}

					// The command says "open from vault": the user chooses which notebook
					const notebooks = files.filter((f): f is TFile => f instanceof TFile);
					new NotebookPickerModal(this.app, notebooks, (file) => void this.activateView(file)).open();
				})();
			},
		});

		// Automatically open notebook files in BetterNoteBooks view when opened in vault
		this.registerEvent(
			this.app.workspace.on('file-open', (file) => {
				if (file && (file.name.endsWith('.bnp') || file.name.endsWith('.bnp.json'))) {
					void this.activateView(file);
				}
			}),
		);

		this.addCommand({
			id: 'add-new-page',
			name: t('command_add_new_page'),
			callback: () => {
				const activeLeaf = this.app.workspace.getActiveViewOfType(DrawingView);
				if (activeLeaf) {
					activeLeaf.addNewPage();
				} else {
					void (async () => {
						const leaf = await this.activateView();
						if (leaf?.view instanceof DrawingView) {
							leaf.view.addNewPage();
						}
					})();
				}
			},
		});

		this.addCommand({
			id: 'toggle-eraser-mode',
			name: t('command_toggle_eraser_mode'),
			callback: () => {
				const activeLeaf = this.app.workspace.getActiveViewOfType(DrawingView);
				if (activeLeaf) {
					activeLeaf.toggleEraserMode();
				}
			},
		});

		this.addCommand({
			id: 'toggle-stylus-only-mode',
			name: t('command_toggle_stylus_mode'),
			callback: () => {
				const activeLeaf = this.app.workspace.getActiveViewOfType(DrawingView);
				if (activeLeaf) {
					activeLeaf.toggleStylusOnlyMode();
				}
			},
		});

		this.addCommand({
			id: 'clear-active-page',
			name: t('command_clear_current_page'),
			callback: () => {
				const activeLeaf = this.app.workspace.getActiveViewOfType(DrawingView);
				if (activeLeaf) {
					activeLeaf.clearActivePageStrokes();
				}
			},
		});

		this.addCommand({
			id: 'toggle-toolbar',
			name: t('command_toggle_toolbar'),
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(DrawingView);
				if (!view) return false;
				if (!checking) view.toggleToolbar();
				return true;
			},
		});

		this.addCommand({
			id: 'open-radial-menu',
			name: t('command_open_radial_menu'),
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(DrawingView);
				if (!view) return false;
				if (!checking) view.openRadialMenu();
				return true;
			},
		});

		this.addCommand({
			id: 'export-notebook',
			name: t('export_title'),
			checkCallback: (checking) => {
				const view = this.app.workspace.getActiveViewOfType(DrawingView);
				if (!view?.file) return false;
				if (!checking) view.openExport();
				return true;
			},
		});

		this.addCommand({
			id: 'toggle-pen-diagnostics',
			name: t('command_pen_diagnostics'),
			callback: () => {
				this.penDiagnostics ??= new PenDiagnostics(activeDocument.body);
				this.penDiagnostics.toggle();
			},
		});

		this.addCommand({
			id: 'run-performance-benchmark',
			name: 'Run performance benchmark (test tool)',
			callback: () => {
				const results = runAllBenchmarks();
				const details = results
					.map((r) => `• ${r.name}: ${r.durationMs}ms (${r.opsPerSec.toLocaleString()} ops/s)`)
					.join('\n');
				new Notice(`⚡ Benchmark:\n${details}`, 8000);
			},
		});

		this.addSettingTab(new BetterNotebookSettingTab(this.app, this));
	}

	async activateView(file?: TFile): Promise<WorkspaceLeaf | null> {
		const { workspace } = this.app;

		if (file) {
			const leaves = workspace.getLeavesOfType(VIEW_TYPE_DRAWING);
			for (const l of leaves) {
				if (l.view instanceof DrawingView && l.view.file?.path === file.path) {
					await workspace.revealLeaf(l);
					return l;
				}
			}
			const leaf = workspace.getLeaf('tab');
			await leaf.openFile(file);
			return leaf;
		}

		// Find existing open leaf
		const leaves = workspace.getLeavesOfType(VIEW_TYPE_DRAWING);
		if (leaves.length > 0 && leaves[0]) {
			await workspace.revealLeaf(leaves[0]);
			return leaves[0];
		}

		// Resolve or create default/active notebook file
		const store = new NotebookStore(this.app, this);
		const targetFile = await store.resolveOrCreateActiveNotebook();
		const leaf = workspace.getLeaf('tab');
		await leaf.openFile(targetFile);
		return leaf;
	}

	onunload(): void {
		disposePdfSource(this.app);
		this.penDiagnostics?.close();
		const embeds = this.embedRegistry();
		if (embeds?.isExtensionRegistered('bnp')) embeds.unregisterExtension('bnp');
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			(await this.loadData()) as Partial<BetterNotebookSettings>,
		);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Re-renders open notebooks after a display setting changed. */
	private embedRegistry(): EmbedRegistry | null {
		const registry = (this.app as unknown as { embedRegistry?: EmbedRegistry }).embedRegistry;
		return registry && typeof registry.registerExtension === 'function' ? registry : null;
	}

	/** `![[Notebook.bnp#2]]` in a note shows that page. */
	private registerPageEmbeds(): void {
		const registry = this.embedRegistry();
		if (!registry || registry.isExtensionRegistered('bnp')) return;
		registry.registerExtension(
			'bnp',
			(ctx, file, subpath) => new NotebookPageEmbed(ctx, file, subpath, (f, sub, newLeaf) => void this.openNotebookAt(f, sub, newLeaf)),
		);
	}

	/** Opens a notebook scrolled to the page a link points to. */
	public async openNotebookAt(file: TFile, subpath: string, newLeaf: boolean): Promise<void> {
		const leaf = this.app.workspace.getLeaf(newLeaf ? 'tab' : false);
		await leaf.openFile(file, { eState: { subpath } });
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	public refreshAllViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DRAWING)) {
			if (leaf.view instanceof DrawingView) {
				leaf.view.refreshRendering();
			}
		}
	}

	/** Applies changed settings to every open notebook. */
	public applyLiveSettings(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DRAWING)) {
			if (leaf.view instanceof DrawingView) leaf.view.applyLiveSettings();
		}
	}

	public notifyLanguageChanged(): void {
		const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_DRAWING);
		for (const leaf of leaves) {
			if (leaf.view instanceof DrawingView) {
				leaf.view.onLanguageChanged();
			}
		}
	}

	/** Updates PDF references in open notebooks and in every notebook file. */
	private async followRenamedPdf(oldPath: string, newPath: string): Promise<void> {
		const open = new Set<string>();
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DRAWING)) {
			if (leaf.view instanceof DrawingView && leaf.view.file) {
				open.add(leaf.view.file.path);
				leaf.view.onPdfRenamed(oldPath, newPath);
			}
		}
		try {
			await new NotebookStore(this.app, this).rewritePdfReferences(oldPath, newPath, open);
		} catch (err) {
			console.error('BetterNoteBooks: could not update PDF references', err);
		}
	}

	/** Opens the PDF import; "insert" goes into the most recently used notebook view. */
	private openPdfImport(preset?: TFile): void {
		const active = this.app.workspace.getActiveViewOfType(DrawingView);
		const view =
			active ??
			this.app.workspace
				.getLeavesOfType(VIEW_TYPE_DRAWING)
				.map((leaf) => leaf.view)
				.find((v): v is DrawingView => v instanceof DrawingView) ??
			null;
		new PdfImportModal(this, view, preset, (file) => {
			if (file !== view?.file) void this.activateView(file);
		}).open();
	}
}
