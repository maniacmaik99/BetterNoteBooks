/** How long a pointer must rest before a long press fires. */
export const LONG_PRESS_MS = 500;
/** How far it may wobble meanwhile (CSS px). */
export const LONG_PRESS_SLOP = 10;

interface Timers {
	set(fn: () => void, ms: number): number;
	clear(id: number): void;
}

const windowTimers: Timers = {
	set: (fn, ms) => window.setTimeout(fn, ms),
	clear: (id) => window.clearTimeout(id),
};

/**
 * Detects one pointer resting in place. A second pointer (pinch), lifting or
 * moving more than the slop cancels. Fires once per press.
 */
export class LongPress {
	private timer: number | null = null;
	private start: { id: number; x: number; y: number } | null = null;

	constructor(
		private readonly onFire: (x: number, y: number) => void,
		private readonly timers: Timers = windowTimers,
	) {}

	public down(id: number, x: number, y: number): void {
		if (this.start) {
			// Another pointer joined: this is no long press
			this.cancel();
			return;
		}
		this.start = { id, x, y };
		this.timer = this.timers.set(() => {
			this.timer = null;
			this.start = null;
			this.onFire(x, y);
		}, LONG_PRESS_MS);
	}

	public move(id: number, x: number, y: number): void {
		const start = this.start;
		if (!start || start.id !== id) return;
		if (Math.hypot(x - start.x, y - start.y) > LONG_PRESS_SLOP) this.cancel();
	}

	public up(id: number): void {
		if (this.start?.id === id) this.cancel();
	}

	public isPending(): boolean {
		return this.timer !== null;
	}

	public cancel(): void {
		if (this.timer !== null) this.timers.clear(this.timer);
		this.timer = null;
		this.start = null;
	}
}
