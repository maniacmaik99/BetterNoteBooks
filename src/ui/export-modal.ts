import { App, Modal, Notice, Setting, TFile } from 'obsidian';
import { ExportTarget, chooseExportTarget, savesToComputer } from '../export/export-target';
import { ExportFormat, ExportOptions, exportName, exportPages } from '../export/notebook-export';
import { parsePageRange } from '../export/page-range';
import { NotebookPage } from '../types';
import { t } from '../i18n';

type PageChoice = 'all' | 'current' | 'custom';

/** Asks what to export and where to save it. */
export class ExportModal extends Modal {
	private format: ExportFormat = 'pdf';
	private range = '';
	private withPattern = true;
	/** Never remembered: an export must not hide something by surprise. */
	private withTapes = false;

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
		contentEl.createEl('p', { cls: 'betternotebook-modal-desc', text: t(savesToComputer() ? 'export_location_desktop' : 'export_location') });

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

		new Setting(contentEl)
			.setName(t('export_tape'))
			.setDesc(t('export_tape_desc'))
			.addToggle((toggle) =>
				toggle.setValue(this.withTapes).onChange((value) => {
					this.withTapes = value;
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
		let progress: Notice | null = null;
		const options: ExportOptions = {
			format: this.format,
			pages,
			wholeNotebook: pages.length === this.pages.length,
			withPattern: this.withPattern,
			withTapes: this.withTapes,
			onProgress: (done, total) => progress?.setMessage(`${t('export_running')} ${done}/${total}`),
		};
		try {
			const severalFiles = this.format === 'png' && pages.length > 1;
			const name = exportName(this.notebook, options);
			const target = await chooseExportTarget(this.app, this.notebook, name, this.format, severalFiles);
			if (!target) return;
			progress = new Notice(t('export_running'), 0);
			await exportPages(this.app, this.notebook, options, target);
			this.showResult(target);
		} catch (err) {
			console.error('BetterNoteBooks: export failed', err);
			new Notice(`${t('export_failed')} ${err instanceof Error ? err.message : String(err)}`, 8000);
		} finally {
			progress?.hide();
		}
	}

	private showResult(target: ExportTarget): void {
		const message = createFragment((el) => {
			el.createDiv({ text: `${t('export_done')} ${target.location()}` });
			if (target.reveal) {
				el.createEl('button', { cls: 'betternotebook-notice-btn', text: t('export_reveal') }).addEventListener('click', () => target.reveal?.());
			}
		});
		new Notice(message, 10000);
	}
}
