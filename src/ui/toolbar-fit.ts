// Decides whether the toolbar's three zones (notebook · pen case · pages and view) fit in one row.
// A fixed pane width cannot: the content width depends on the tool, the colours, the language and
// the platform (Obsidian's mobile theme uses a larger font).

/** True when zones of these content widths, with `columnGap` between them, do not fit in `available`. */
export function toolbarNeedsTwoRows(zoneWidths: readonly number[], available: number, columnGap: number): boolean {
	const need = zoneWidths.reduce((sum, w) => sum + w, 0) + columnGap * Math.max(0, zoneWidths.length - 1);
	return need > available + 0.5;
}

/**
 * Width a zone's content needs on one line. The zone is measured at max-content without its own
 * padding, so the result is the same in either layout (the two-row layout pads the pen case) and the
 * toolbar cannot flip back and forth. Groups hidden for the current tool (the stroke widths for text
 * and lasso) count as shown, so switching tools never moves the toolbar between one row and two.
 */
function zoneContentWidth(zone: HTMLElement): number {
	const hidden = Array.from(zone.children).filter((c) => c.classList.contains('is-hidden'));
	hidden.forEach((c) => c.classList.remove('is-hidden'));
	zone.classList.add('is-measuring');
	const cs = getComputedStyle(zone);
	const w = zone.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
	zone.classList.remove('is-measuring');
	hidden.forEach((c) => c.classList.add('is-hidden'));
	return w;
}

/** Keeps `is-stacked` on the toolbar in step with whether its zones fit; call `observe()` after each render. */
export class ToolbarFit {
	private readonly ro: ResizeObserver;

	constructor(private readonly toolbarEl: HTMLElement) {
		this.ro = new ResizeObserver(() => this.update());
	}

	/** Watches the toolbar and every item of its zones (a group shown or hidden changes the need). */
	observe(): void {
		this.ro.disconnect();
		this.ro.observe(this.toolbarEl);
		for (const zone of Array.from(this.toolbarEl.children)) {
			for (const item of Array.from(zone.children)) this.ro.observe(item);
		}
		this.update();
	}

	update(): void {
		const zones = Array.from(this.toolbarEl.children).filter((z): z is HTMLElement => z.instanceOf(HTMLElement));
		if (zones.length === 0 || !this.toolbarEl.isConnected) return;
		const cs = getComputedStyle(this.toolbarEl);
		const available = this.toolbarEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
		const gap = parseFloat(cs.columnGap) || 0;
		this.toolbarEl.toggleClass('is-stacked', toolbarNeedsTwoRows(zones.map(zoneContentWidth), available, gap));
	}

	destroy(): void {
		this.ro.disconnect();
	}
}
