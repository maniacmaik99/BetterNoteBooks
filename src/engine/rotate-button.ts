import { setIcon } from 'obsidian';
import { t } from '../i18n';
import { releaseMissed } from './touch-ends';
import { RotateGesture, RotateGestureTarget } from './rotate-gesture';

type P = { x: number; y: number };

/** How far above the object's top edge the rotate button sits, in screen px. */
export const ROTATE_BUTTON_OFFSET = 28;

export interface RotateDrag extends RotateGestureTarget {
	/** Page point of a pointer event. */
	toPage(e: PointerEvent): P;
	/** A press that must not turn anything (a resting hand, a finger in stylus-only mode). */
	ignores?(e: PointerEvent): boolean;
}

/** A round button that turns an object while dragged; shows the angle meanwhile. */
export function createRotateButton(parent: HTMLElement, drag: RotateDrag): HTMLElement {
	const button = parent.createDiv({ cls: 'betternotebook-rotate-handle', attr: { 'aria-label': t('rotate_tip'), title: t('rotate_tip') } });
	setIcon(button, 'rotate-cw');
	const gesture = new RotateGesture(drag);
	let label: HTMLElement | null = null;

	button.addEventListener('pointerdown', (e: PointerEvent) => {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		if (drag.ignores?.(e)) return;
		e.stopPropagation();
		e.preventDefault();
		const win = button.win ?? window;
		gesture.down(drag.toPage(e));
		button.addClass('is-dragging');
		try {
			button.setPointerCapture(e.pointerId);
		} catch {
			// ignore capture error
		}
		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			if (releaseMissed(ev)) {
				onUp(ev);
				return;
			}
			const angle = gesture.move(drag.toPage(ev));
			if (angle === null) return;
			label ??= parent.createDiv({ cls: 'betternotebook-rotate-angle' });
			let deg = Math.round((angle * 180) / Math.PI) % 360;
			if (deg < 0) deg += 360;
			label.setText(`${deg}°`);
			label.style.left = button.style.left;
			label.style.top = button.style.top;
		};
		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onUp);
			try {
				button.releasePointerCapture(ev.pointerId);
			} catch {
				// ignore release error
			}
			button.removeClass('is-dragging');
			label?.remove();
			label = null;
			gesture.up();
		};
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onUp);
	});
	return button;
}

/** Places a rotate button (or label) at a page point, turned by `angle`. */
export function placeRotateButton(el: HTMLElement, at: P, angle: number): void {
	el.style.left = `${at.x}px`;
	el.style.top = `${at.y}px`;
	el.style.setProperty('--bnb-rot', `${angle}rad`);
}
