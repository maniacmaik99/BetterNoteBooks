import { App, ExtraButtonComponent, Modal, Setting } from 'obsidian';
import { NotebookPage, PageFormat, PageImage, PageOrientation, PageBackground } from '../types';
import { patternOptions } from './page-patterns';
import { t } from '../i18n';

export class PageSettingsModal extends Modal {
	private page: NotebookPage;
	private availableGroups: string[];
	private onSave: (page: NotebookPage) => void;
	private readonly target: NotebookPage;

	constructor(
		app: App,
		page: NotebookPage,
		availableGroups: string[],
		private readonly pickBackgroundImage: (onPicked: (image: PageImage) => void) => void,
		onSave: (page: NotebookPage) => void,
	) {
		super(app);
		// Edit a copy: closing without "Apply" must leave the page as it was
		this.target = page;
		this.page = { ...page, ...(page.size ? { size: { ...page.size } } : {}) };
		this.availableGroups = availableGroups;
		this.onSave = onSave;
	}

	public onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('betternotebook-modal');

		contentEl.createEl('h2', {
			text: `${t('sidebar_change_format_bg')}: ${t('sidebar_page')} ${this.page.pageNumber}`,
		});

		new Setting(contentEl)
			.setName(t('sidebar_rename_page'))
			.setDesc(t('sidebar_rename_page'))
			.addText((text) =>
				text.setValue(this.page.title).onChange((val) => {
					this.page.title = val.trim() || `${t('sidebar_page')} ${this.page.pageNumber}`;
				}),
			);

		let groupInput: HTMLInputElement | null = null;
		new Setting(contentEl)
			.setName(t('sidebar_assign_topic'))
			.setDesc(t('sidebar_assign_topic'))
			.addText((text) => {
				text.setValue(this.page.group || t('sidebar_default_group')).onChange((val) => {
					this.page.group = val.trim() || t('sidebar_default_group');
				});
				groupInput = text.inputEl;
			});

		if (this.availableGroups.length > 0) {
			const suggestionsDiv = contentEl.createDiv({
				cls: 'betternotebook-group-suggestions-chips',
			});
			suggestionsDiv.createSpan({
				cls: 'betternotebook-suggestions-label',
				text: `${t('sidebar_all_topics')}: `,
			});
			for (const grp of this.availableGroups) {
				const chip = suggestionsDiv.createEl('button', {
					cls: `betternotebook-chip ${this.page.group === grp ? 'is-active' : ''}`,
					text: grp,
				});
				chip.addEventListener('click', () => {
					this.page.group = grp;
					if (groupInput) groupInput.value = grp;
					suggestionsDiv
						.querySelectorAll('.betternotebook-chip')
						.forEach((c) => c.removeClass('is-active'));
					chip.addClass('is-active');
				});
			}
		}

		new Setting(contentEl)
			.setName(t('settings_default_format'))
			.setDesc(t('settings_default_format_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('a4', t('format_a4'))
					.addOption('a5', t('format_a5'))
					.addOption('a3', t('format_a3'))
					.addOption('letter', t('format_letter'))
					.setValue(this.page.format)
					.setDisabled(!!this.page.size)
					.onChange((val) => {
						this.page.format = val as PageFormat;
					}),
			);

		new Setting(contentEl)
			.setName(t('settings_default_orientation'))
			.setDesc(t('settings_default_orientation_desc'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('portrait', t('orientation_portrait'))
					.addOption('landscape', t('orientation_landscape'))
					.setValue(this.page.orientation)
					.setDisabled(!!this.page.size)
					.onChange((val) => {
						this.page.orientation = val as PageOrientation;
					}),
			);

		let chooseButton: ExtraButtonComponent | null = null;
		let openPicker: (() => void) | null = null;
		new Setting(contentEl)
			.setName(t('settings_default_background'))
			.setDesc(t('settings_default_background_desc'))
			.addDropdown((dropdown) => {
				const pickImage = () => {
					this.pickBackgroundImage((image) => {
						this.page.backgroundImage = image;
						this.page.background = 'image';
						dropdown.setValue('image');
						chooseButton?.extraSettingsEl.show();
					});
				};
				dropdown
					.addOptions({
						...(this.page.pdf ? { pdf: t('page_bg_pdf') } : {}),
						...patternOptions(),
						image: t('background_image'),
					})
					.setValue(this.page.background)
					.onChange((val) => {
						if (val === 'image' && !this.page.backgroundImage) {
							// Stays on the old paper until an image was chosen
							dropdown.setValue(this.page.background);
							pickImage();
							return;
						}
						this.page.background = val as PageBackground;
						chooseButton?.extraSettingsEl.toggle(val === 'image');
					});
				openPicker = pickImage;
			})
			.addExtraButton((button) => {
				chooseButton = button;
				button.setIcon('image').setTooltip(t('img_source_vault')).onClick(() => openPicker?.());
				button.extraSettingsEl.toggle(this.page.background === 'image');
			});

		const footer = contentEl.createDiv({
			cls: 'betternotebook-modal-footer',
		});
		const saveBtn = footer.createEl('button', {
			cls: 'mod-cta',
			text: t('btn_apply'),
		});

		saveBtn.addEventListener('click', () => {
			const { title, group, format, orientation, background, backgroundImage } = this.page;
			Object.assign(this.target, { title, group, format, orientation, background, backgroundImage });
			this.onSave(this.target);
			this.close();
		});
	}

	public onClose(): void {
		const { contentEl } = this;
		contentEl.empty();
	}
}
