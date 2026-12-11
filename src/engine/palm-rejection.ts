/**
 * Palm rejection shared by drawing and gestures. A touch is treated as a
 * resting hand (and ignored) when
 * - the pen is in use: touching, or hovering/lifted within the last moment,
 * - the contact area is large, or
 * - more than two touches are down at once.
 */

/** Touches within this time after the pen was seen (also hovering) are a resting hand. */
export const PEN_GRACE_MS = 700;
/**
 * Contacts at least this wide or tall (CSS px) are a palm, not a fingertip.
 * Kept high: some drivers report a fixed 50 px for every finger.
 */
export const PALM_CONTACT_SIZE = 80;

let lastPenActivity = -Infinity;

export function notePenActivity(now: number): void {
	lastPenActivity = now;
}

export function penRecentlyActive(now: number): boolean {
	return now - lastPenActivity < PEN_GRACE_MS;
}

export function isPalmContact(contact: { width: number; height: number }): boolean {
	return Math.max(contact.width, contact.height) >= PALM_CONTACT_SIZE;
}

/** For tests. */
export function resetPenActivity(): void {
	lastPenActivity = -Infinity;
}
