import { App, Modal, Notice, Setting, TFile } from 'obsidian';
import { ExportFormat, exportPages } from '../export/notebook-export';
import { parsePageRange } from '../export/page-range';
import { NotebookPage } from '../types';
import { t } from '../i18n';

type PageChoice = 'all' | 'current' | 'custom';

/** Asks what to export, then writes it next to the notebook and opens it. */
export class ExportModal extends Modal {
	private format: ExportFormat = 'pdf';
	private range = '';
	private withPattern = true;

	constructor(
		app: App,
		private readonly notebook: TFile,
		private readonly pages: NotebookPage[],
		private readonly currentPage: NotebookPage | undefined,
		private choice: PageChoice,
	) {
		super(app);
	}

	public override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('betternotebook-modal');
		contentEl.createEl('h2', { text: t('export_title') });
		contentEl.createEl('p', { cls: 'betternotebook-modal-desc', text: t('export_location') });

		new Setting(contentEl).setName(t('export_format')).addDropdown((dropdown) =>
			dropdown
				.addOption('pdf', 'PDF')
				.addOption('png', t('export_png'))
				.setValue(this.format)
				.onChange((value) => {
					this.format = value as ExportFormat;
				}),
		);

		new Setting(contentEl).setName(t('export_pages')).addDropdown((dropdown) => {
			dropdown.addOption('all', `${t('export_pages_all')} (${this.pages.length})`);
			if (this.currentPage) dropdown.addOption('current', `${t('export_pages_current')} (${this.currentPage.pageNumber})`);
			dropdown
				.addOption('custom', t('export_pages_custom'))
				.setValue(this.choice)
				.onChange((value) => {
					this.choice = value as PageChoice;
					rangeSetting.settingEl.toggle(this.choice === 'custom');
				});
		});

		const rangeSetting = new Setting(contentEl).setName(t('export_pages_custom')).addText((text) =>
			text.setPlaceholder('1-3, 5').onChange((value) => {
				this.range = value;
			}),
		);
		rangeSetting.settingEl.toggle(this.choice === 'custom');

		new Setting(contentEl)
			.setName(t('export_pattern'))
			.setDesc(t('export_pattern_desc'))
			.addToggle((toggle) =>
				toggle.setValue(this.withPattern).onChange((value) => {
					this.withPattern = value;
				}),
			);

		const footer = contentEl.createDiv({ cls: 'betternotebook-modal-footer' });
		footer.createEl('button', { cls: 'mod-cta', text: t('export_button') }).addEventListener('click', () => {
			const pages = this.selectedPages();
			if (!pages) {
				new Notice(t('export_range_invalid'));
				return;
			}
			this.close();
			void this.run(pages);
		});
	}

	public override onClose(): void {
		this.contentEl.empty();
	}

	private selectedPages(): NotebookPage[] | null {
		if (this.choice === 'all') return this.pages;
		if (this.choice === 'current') return this.currentPage ? [this.currentPage] : null;
		const numbers = parsePageRange(this.range, this.pages.length);
		return numbers && numbers.map((n) => this.pages[n - 1]!);
	}

	private async run(pages: NotebookPage[]): Promise<void> {
		const progress = new Notice(t('export_running'), 0);
		try {
			const files = await exportPages(this.app, this.notebook, {
				format: this.format,
				pages,
				wholeNotebook: pages.length === this.pages.length,
				withPattern: this.withPattern,
				onProgress: (done, total) => progress.setMessage(`${t('export_running')} ${done}/${total}`),
			});
			const first = files[0];
			if (!first) return;
			new Notice(`${t('export_done')} ${files.length > 1 ? (first.parent?.path ?? '') : first.path}`, 8000);
			if (files.length === 1) await this.app.workspace.getLeaf('tab').openFile(first);
		} catch (err) {
			console.error('BetterNoteBooks: export failed', err);
			new Notice(`${t('export_failed')} ${err instanceof Error ? err.message : String(err)}`, 8000);
		} finally {
			progress.hide();
		}
	}
}
