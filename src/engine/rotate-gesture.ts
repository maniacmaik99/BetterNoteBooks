type P = { x: number; y: number };

/** How far the pointer has to move before a press on the rotate button turns anything. */
const START_DISTANCE = 3;

export interface RotateGestureTarget {
	/** The point the object turns about. */
	center(): P;
	/** Starts the edit; false when there is nothing to turn. */
	begin(): boolean;
	/** Turns by `delta` (radians, clockwise) from where the gesture started; returns the angle to show. */
	turn(delta: number): number;
	end(): void;
}

/** Angle of p seen from c: 0 straight up, growing clockwise on the page. */
export function pointerAngle(p: P, c: P): number {
	return Math.atan2(p.y - c.y, p.x - c.x) + Math.PI / 2;
}

/**
 * A drag on a rotate button. The turn is relative to where the button was
 * grabbed, so grabbing it off-centre does not jump; a tap does nothing, so
 * it leaves no empty undo step.
 */
export class RotateGesture {
	private downAt: P | null = null;
	private startAngle = 0;
	private started = false;

	constructor(private readonly target: RotateGestureTarget) {}

	down(p: P): void {
		this.downAt = p;
		this.started = false;
		this.startAngle = pointerAngle(p, this.target.center());
	}

	/** Returns the angle to show, or null while nothing turns. */
	move(p: P): number | null {
		const at = this.downAt;
		if (!at) return null;
		if (!this.started) {
			if (Math.hypot(p.x - at.x, p.y - at.y) < START_DISTANCE) return null;
			if (!this.target.begin()) {
				this.downAt = null;
				return null;
			}
			this.started = true;
		}
		return this.target.turn(pointerAngle(p, this.target.center()) - this.startAngle);
	}

	up(): void {
		if (this.started) this.target.end();
		this.downAt = null;
		this.started = false;
	}
}
