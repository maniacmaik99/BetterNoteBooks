/** Shows an angle beside the pen while a line or corner is dragged. */
export class AngleLabel {
	private el: HTMLElement | null = null;

	constructor(private readonly parent: HTMLElement) {}

	/** At a page point; `below` when there is no room above it. */
	public show(at: { x: number; y: number }, degrees: number, snapped: boolean, below: boolean): void {
		this.el ??= this.parent.createDiv({ cls: 'betternotebook-rotate-angle' });
		this.el.setText(`${Math.round(degrees)}°`);
		this.el.style.left = `${at.x}px`;
		this.el.style.top = `${at.y}px`;
		this.el.toggleClass('is-snapped', snapped);
		this.el.toggleClass('is-below', below);
	}

	public hide(): void {
		this.el?.remove();
		this.el = null;
	}
}
