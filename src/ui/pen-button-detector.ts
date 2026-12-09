import { t } from '../i18n';

/** Which pen input a button press arrived as. */
export type DetectedPenButton = 'barrel' | 'eraser' | 'tip';

/**
 * Test pad for the settings tab: the user holds a pen button and taps into the
 * pad, and we report how the system delivers that button. Pens and drivers
 * differ (a side button may arrive as "eraser"), so this lets every user map
 * their own buttons instead of guessing.
 */
export function createPenButtonDetector(
	containerEl: HTMLElement,
	onDetected: (button: DetectedPenButton) => void,
): HTMLElement {
	const pad = containerEl.createDiv({ cls: 'betternotebook-pen-detector' });
	const text = pad.createDiv({ cls: 'betternotebook-pen-detector-text', text: t('pen_detect_hint') });
	let lastPen: { time: number; x: number; y: number } | null = null;

	const report = (button: DetectedPenButton): void => {
		pad.toggleClass('is-detected', button !== 'tip');
		text.setText(
			button === 'eraser'
				? t('pen_detect_result_eraser')
				: button === 'barrel'
					? t('pen_detect_result_barrel')
					: t('pen_detect_result_tip'),
		);
		onDetected(button);
	};

	pad.addEventListener('pointermove', (e: PointerEvent) => {
		if (e.pointerType === 'pen') lastPen = { time: performance.now(), x: e.clientX, y: e.clientY };
	});
	pad.addEventListener('pointerdown', (e: PointerEvent) => {
		e.preventDefault();
		if (e.pointerType === 'pen') {
			lastPen = { time: performance.now(), x: e.clientX, y: e.clientY };
			if (e.button === 5 || (e.buttons & 32) !== 0) report('eraser');
			else if (e.button === 2 || (e.buttons & 2) !== 0) report('barrel');
			else report('tip');
			return;
		}
		// Side button delivered as a right click of a pen-following mouse
		const nearPen =
			lastPen !== null &&
			performance.now() - lastPen.time < 300 &&
			Math.hypot(e.clientX - lastPen.x, e.clientY - lastPen.y) < 40;
		if (e.pointerType === 'mouse' && nearPen) {
			if (e.button === 2) report('barrel');
			else if (e.button === 5) report('eraser');
		}
	});
	pad.addEventListener('contextmenu', (e) => e.preventDefault());
	return pad;
}
