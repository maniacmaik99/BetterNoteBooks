import { App, Modal } from 'obsidian';
import { t } from '../i18n';

/** Asks a yes/no question; the confirm button is styled as dangerous. */
export class ConfirmModal extends Modal {
	constructor(
		app: App,
		private readonly titleText: string,
		private readonly lines: string[],
		private readonly confirmText: string,
		private readonly onConfirm: () => void,
	) {
		super(app);
	}

	public onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('betternotebook-modal');
		contentEl.createEl('h3', { text: this.titleText });
		for (const line of this.lines) contentEl.createEl('p', { text: line });

		const footer = contentEl.createDiv({ cls: 'betternotebook-modal-footer' });
		const cancelBtn = footer.createEl('button', { text: t('btn_cancel') });
		cancelBtn.addEventListener('click', () => this.close());
		const confirmBtn = footer.createEl('button', { cls: 'mod-warning', text: this.confirmText });
		confirmBtn.addEventListener('click', () => {
			this.close();
			this.onConfirm();
		});
		cancelBtn.focus();
	}

	public onClose(): void {
		this.contentEl.empty();
	}
}
