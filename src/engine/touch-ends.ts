/**
 * Reports every finger lifted anywhere in the window.
 *
 * Listeners on the page only hear a touch end when the finger is lifted over the page. A long
 * press opens the radial menu above the page, so that finger is lifted over the menu: code that
 * counts fingers must listen on the window, or it keeps a finger that is long gone.
 */
export function watchTouchEnds(win: Window, onEnd: (pointerId: number) => void): () => void {
	const listener = (e: PointerEvent): void => {
		if (e.pointerType === 'touch') onEnd(e.pointerId);
	};
	win.addEventListener('pointerup', listener, true);
	win.addEventListener('pointercancel', listener, true);
	return () => {
		win.removeEventListener('pointerup', listener, true);
		win.removeEventListener('pointercancel', listener, true);
	};
}

/**
 * Whether a mouse or pen moves with nothing pressed. During a drag that means its release got
 * lost (e.g. let go outside the window): the drag is over, or it would stick to the pointer.
 * Some pen drivers report no button while the pen writes: its pressure tells that it still touches.
 */
export function releaseMissed(e: PointerEvent): boolean {
	if (e.pointerType === 'touch' || e.buttons !== 0) return false;
	return !(e.pointerType === 'pen' && e.pressure > 0);
}
