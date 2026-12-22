import { t } from '../i18n';
/**
 * Small live overlay listing the raw pointer events Obsidian receives.
 * Helps to find out how a pen's side button / eraser end is reported on a
 * given system (driver, OS and window system all differ).
 */
export class PenDiagnostics {
	private panelEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private lines: string[] = [];
	private readonly types = ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'auxclick'];
	/** Last logged button state per pointer: moves are only logged when it changes. */
	private lastMoveButtons = new Map<number, number>();

	constructor(private readonly hostEl: HTMLElement) {}

	public isOpen(): boolean {
		return this.panelEl !== null;
	}

	public toggle(): void {
		if (this.panelEl) this.close();
		else this.open();
	}

	public open(): void {
		const doc = this.hostEl.ownerDocument;
		this.panelEl = doc.body.createDiv({ cls: 'betternotebook-pen-diagnostics' });
		const head = this.panelEl.createDiv({ cls: 'betternotebook-pen-diagnostics-head' });
		head.createSpan({ text: t('diag_title') });
		const close = head.createEl('button', { text: '✕' });
		close.addEventListener('click', () => this.close());
		this.listEl = this.panelEl.createDiv({ cls: 'betternotebook-pen-diagnostics-list' });
		for (const type of this.types) doc.addEventListener(type, this.onEvent, true);
		doc.addEventListener('pointermove', this.onMove, true);
		this.push(t('diag_hint'));
	}

	public close(): void {
		const doc = this.hostEl.ownerDocument;
		for (const type of this.types) doc.removeEventListener(type, this.onEvent, true);
		doc.removeEventListener('pointermove', this.onMove, true);
		this.panelEl?.remove();
		this.panelEl = null;
		this.listEl = null;
		this.lines = [];
		this.lastMoveButtons.clear();
	}

	private onEvent = (e: Event): void => {
		const p = e as PointerEvent;
		const kind = 'pointerType' in p && p.pointerType ? p.pointerType : 'mouse';
		const id = 'pointerId' in p && p.pointerId !== undefined ? ` id=${p.pointerId}` : '';
		const pressure = 'pressure' in p && p.pressure !== undefined ? ` p=${p.pressure.toFixed(2)}` : '';
		this.push(`${e.type} ${kind}${id} button=${p.button} buttons=${p.buttons}${pressure}`);
	};

	/** Moves are frequent: only log when a pointer's button state changes. */
	private onMove = (e: PointerEvent): void => {
		if (this.lastMoveButtons.get(e.pointerId) === e.buttons) return;
		this.lastMoveButtons.set(e.pointerId, e.buttons);
		this.push(`pointermove ${e.pointerType} id=${e.pointerId} buttons=${e.buttons} p=${e.pressure.toFixed(2)}`);
	};

	private push(line: string): void {
		const time = new Date().toLocaleTimeString();
		this.lines.unshift(`${time}  ${line}`);
		this.lines = this.lines.slice(0, 18);
		if (this.listEl) this.listEl.setText(this.lines.join('\n'));
	}
}
