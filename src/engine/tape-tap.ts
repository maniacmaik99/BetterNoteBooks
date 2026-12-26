import type { DrawingTool, GeometricShape, Point } from '../types';

/** Longest press that is still a tap on study tape. */
export const TAP_MAX_MS = 350;
/** Travel (screen px) up to which a press is still a tap. */
export const TAP_SLOP = 6;
/** This long after writing on a strip, a short press of the pen sets a dot instead of uncovering. */
export const DOT_WINDOW_MS = 1500;
/** Shortest path (page px) that makes a strip: a mere press with the tape tool adds nothing. */
export const MIN_STRIP = 6;

/**
 * Watches one press that began on study tape and reports it if it was a tap.
 * It listens on the window and before the page: the page scrolls, draws and
 * captures the pointer meanwhile, and the started dot has to be dropped first.
 */
export class TapeTap {
	private stop: (() => void) | null = null;

	constructor(private readonly now: () => number = () => performance.now()) {}

	public start(win: Window, e: PointerEvent, onTap: () => void): void {
		this.cancel();
		const { pointerId, clientX, clientY } = e;
		const begun = this.now();
		const travelled = (ev: PointerEvent) => Math.hypot(ev.clientX - clientX, ev.clientY - clientY) > TAP_SLOP;

		const move = (ev: PointerEvent) => {
			if (ev.pointerId === pointerId && travelled(ev)) this.cancel();
		};
		// A pinch, a resting hand, or the pen taking over. A mouse is left out: some systems send one along with the pen
		const down = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId && ev.pointerType !== 'mouse') this.cancel();
		};
		const end = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			this.cancel();
			if (ev.type === 'pointerup' && !travelled(ev) && this.now() - begun <= TAP_MAX_MS) onTap();
		};
		win.addEventListener('pointermove', move, true);
		win.addEventListener('pointerdown', down, true);
		win.addEventListener('pointerup', end, true);
		win.addEventListener('pointercancel', end, true);
		this.stop = () => {
			win.removeEventListener('pointermove', move, true);
			win.removeEventListener('pointerdown', down, true);
			win.removeEventListener('pointerup', end, true);
			win.removeEventListener('pointercancel', end, true);
		};
	}

	public cancel(): void {
		this.stop?.();
		this.stop = null;
	}
}

/** Whether a short press belongs to the writing on this strip (the dot of an i, a comma). */
export function isWritingDot(o: {
	pointerType: string;
	tool: DrawingTool;
	tapeId: string;
	now: number;
	/** The strips the last pen stroke touched, and when it ended. */
	last: { ids: string[]; time: number } | null;
}): boolean {
	if (o.pointerType !== 'pen' || !o.last) return false;
	if (o.tool !== 'pen' && o.tool !== 'highlighter' && o.tool !== 'shape') return false;
	return o.last.ids.includes(o.tapeId) && o.now - o.last.time < DOT_WINDOW_MS;
}

export function pathLength(points: { x: number; y: number }[]): number {
	let sum = 0;
	for (let i = 1; i < points.length; i++) sum += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
	return sum;
}

/** Holding still while taping: always a straight strip from start to end. */
export function straightStrip(points: Point[]): GeometricShape | null {
	const start = points[0];
	const end = points[points.length - 1];
	if (!start || !end || Math.hypot(end.x - start.x, end.y - start.y) < 15) return null;
	const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
	return {
		type: 'line',
		handles: [
			{ id: 'h_start', x: start.x, y: start.y, role: 'start' },
			{ id: 'h_mid', x: mid.x, y: mid.y, role: 'mid' },
			{ id: 'h_end', x: end.x, y: end.y, role: 'end' },
		],
		isClosed: false,
		arcOffset: { ...mid },
	};
}
