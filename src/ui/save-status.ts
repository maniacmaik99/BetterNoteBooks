import { setIcon } from 'obsidian';
import { t } from '../i18n';

export type SaveStatus = 'saved' | 'saving' | 'dirty';

const LABELS: ReadonlyArray<[SaveStatus, () => string]> = [
	['saved', () => t('save_status_saved')],
	['saving', () => t('save_status_saving')],
	['dirty', () => t('save_status_unsaved')],
];

/**
 * Draws the toolbar's save status. All three labels share one cell and only the current one shows,
 * so the status is always as wide as its longest label and the buttons beside it never move.
 */
export function renderSaveStatus(el: HTMLElement, status: SaveStatus): void {
	el.empty();
	el.toggleClass('is-saving', status === 'saving');
	const icon = el.createSpan({ cls: 'betternotebook-save-icon' });
	setIcon(icon, status === 'saving' ? 'loader' : status === 'dirty' ? 'alert-circle' : 'check');
	const labels = el.createSpan({ cls: 'betternotebook-save-label' });
	for (const [s, label] of LABELS) labels.createSpan({ text: label(), cls: s === status ? undefined : 'is-off' });
}
