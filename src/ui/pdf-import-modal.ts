import { App, FuzzySuggestModal, Modal, Setting, TFile } from 'obsidian';
import type BetterNotebookPlugin from '../main';
import { t } from '../i18n';
import { ImportView, PdfInput, runImport } from '../pdf/pdf-import';

/** Picks a PDF from the vault. */
class VaultPdfSuggest extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly onPick: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder(t('pdf_from_vault'));
	}

	getItems(): TFile[] {
		return this.app.vault.getFiles().filter((f) => f.extension.toLowerCase() === 'pdf');
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.onPick(file);
	}
}

/**
 * Import dialog: choose the PDF (unless given), whether it becomes a new
 * notebook or goes into the open one, and which pages.
 */
export class PdfImportModal extends Modal {
	private source: PdfInput | null;
	private mode: 'new' | 'insert' = 'new';
	private range = '';

	constructor(
		private readonly plugin: BetterNotebookPlugin,
		/** The open notebook, if any: enables "insert into this notebook". */
		private readonly view: ImportView | null,
		/** Preselected vault PDF (context menu). */
		preset?: TFile,
		/** Called with the notebook that shows the pages. */
		private readonly onDone?: (file: TFile) => void,
	) {
		super(plugin.app);
		this.source = preset ? { vaultFile: preset } : null;
	}

	public onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('betternotebook-modal');
		contentEl.createEl('h2', { text: t('pdf_import') });

		const sourceSetting = new Setting(contentEl).setName(t('pdf_source'));
		const showSource = () => sourceSetting.setDesc(this.sourceName() ?? t('pdf_none_chosen'));
		showSource();
		sourceSetting
			.addButton((button) =>
				button.setButtonText(t('pdf_from_vault')).onClick(() => {
					new VaultPdfSuggest(this.app, (file) => {
						this.source = { vaultFile: file };
						showSource();
					}).open();
				}),
			)
			.addButton((button) =>
				button.setButtonText(t('pdf_from_computer')).onClick(() => {
					const input = createEl('input', { attr: { type: 'file', accept: 'application/pdf,.pdf' } });
					input.addEventListener('change', () => {
						const file = input.files?.[0];
						if (!file) return;
						void file.arrayBuffer().then((data) => {
							this.source = { name: file.name, data };
							showSource();
						});
					});
					input.click();
				}),
			);

		if (this.view?.file) {
			new Setting(contentEl).setName(t('pdf_mode')).addDropdown((dropdown) =>
				dropdown
					.addOption('new', t('pdf_mode_new'))
					.addOption('insert', t('pdf_mode_insert'))
					.setValue(this.mode)
					.onChange((value) => {
						this.mode = value as 'new' | 'insert';
					}),
			);
		}

		new Setting(contentEl).setName(t('pdf_pages')).addText((text) =>
			text.setPlaceholder('1-3, 5').onChange((value) => {
				this.range = value;
			}),
		);

		const footer = contentEl.createDiv({ cls: 'betternotebook-modal-footer' });
		footer.createEl('button', { text: t('btn_cancel') }).addEventListener('click', () => this.close());
		footer.createEl('button', { cls: 'mod-cta', text: t('pdf_import_button') }).addEventListener('click', () => {
			const source = this.source;
			if (!source) {
				sourceSetting.descEl.addClass('mod-warning');
				return;
			}
			this.close();
			void runImport(this.plugin, { source, mode: this.mode, range: this.range, view: this.view }).then((file) => {
				if (file) this.onDone?.(file);
			});
		});
	}

	private sourceName(): string | null {
		if (!this.source) return null;
		return 'vaultFile' in this.source ? this.source.vaultFile.path : this.source.name;
	}

	public onClose(): void {
		this.contentEl.empty();
	}
}
