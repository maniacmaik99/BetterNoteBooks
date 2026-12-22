import { App, FuzzySuggestModal, TFile } from 'obsidian';
import { t } from '../i18n';

/** Lets the user pick one of the vault's notebooks, newest first. */
export class NotebookPickerModal extends FuzzySuggestModal<TFile> {
	constructor(
		app: App,
		private readonly notebooks: TFile[],
		private readonly onPick: (file: TFile) => void,
	) {
		super(app);
		this.setPlaceholder(t('notebook_pick'));
	}

	getItems(): TFile[] {
		return this.notebooks;
	}

	getItemText(item: TFile): string {
		return item.path.replace(/\.bnp$/, '');
	}

	onChooseItem(item: TFile): void {
		this.onPick(item);
	}
}
