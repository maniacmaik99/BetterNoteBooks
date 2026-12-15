import { setIcon } from 'obsidian';
import { t } from '../i18n';

type P = { x: number; y: number };

/** How far above the object's top edge the rotate button sits, in screen px. */
export const ROTATE_BUTTON_OFFSET = 28;

export interface RotateDrag {
	/** Page point of a pointer event. */
	toPage(e: PointerEvent): P;
	/** The point the object turns about. */
	center(): P;
	begin(): void;
	/**
	 * Pointer angle now and at the start (radians, 0 = straight up, clockwise).
	 * Returns the angle to show in the label.
	 */
	turn(now: number, start: number): number;
	end(): void;
}

/** Angle of p seen from c: 0 straight up, growing clockwise on the page. */
export function pointerAngle(p: P, c: P): number {
	return Math.atan2(p.y - c.y, p.x - c.x) + Math.PI / 2;
}

/** A round button that turns an object while dragged; shows the angle meanwhile. */
export function createRotateButton(parent: HTMLElement, drag: RotateDrag): HTMLElement {
	const button = parent.createDiv({ cls: 'betternotebook-rotate-handle', attr: { 'aria-label': t('rotate_tip'), title: t('rotate_tip') } });
	setIcon(button, 'rotate-cw');
	let label: HTMLElement | null = null;

	button.addEventListener('pointerdown', (e: PointerEvent) => {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		e.stopPropagation();
		e.preventDefault();
		const win = button.win ?? window;
		const start = pointerAngle(drag.toPage(e), drag.center());
		drag.begin();
		button.addClass('is-dragging');
		label = parent.createDiv({ cls: 'betternotebook-rotate-angle' });
		try {
			button.setPointerCapture(e.pointerId);
		} catch {
			// ignore capture error
		}
		const showLabel = (angle: number) => {
			if (!label) return;
			let deg = Math.round((angle * 180) / Math.PI) % 360;
			if (deg < 0) deg += 360;
			label.setText(`${deg}°`);
			label.style.left = button.style.left;
			label.style.top = button.style.top;
		};
		showLabel(drag.turn(start, start));
		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			showLabel(drag.turn(pointerAngle(drag.toPage(ev), drag.center()), start));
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
			drag.end();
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
