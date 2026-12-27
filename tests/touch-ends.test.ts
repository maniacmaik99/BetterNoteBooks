import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseMissed, watchTouchEnds } from '../src/engine/touch-ends';

type L = (e: Partial<PointerEvent>) => void;

function fakeWindow() {
	const listeners = new Map<string, Set<L>>();
	return {
		listeners,
		addEventListener: (t: string, fn: L) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn),
		removeEventListener: (t: string, fn: L) => void listeners.get(t)?.delete(fn),
		fire(type: string, e: Partial<PointerEvent>) {
			for (const fn of listeners.get(type) ?? []) fn({ type, ...e });
		},
	};
}

/**
 * When a long press opens the radial menu, the finger is lifted over the menu, outside the page.
 * The page and the zoom controller never saw that touch end, counted the finger as still down,
 * and every later long press looked like a second finger: only the first one after loading worked.
 */
describe('a touch ends wherever the finger is lifted', () => {
	it('reports the end of a touch lifted anywhere in the window', () => {
		const win = fakeWindow();
		const ended: number[] = [];
		watchTouchEnds(win as unknown as Window, (id) => ended.push(id));
		win.fire('pointerup', { pointerType: 'touch', pointerId: 7 });
		win.fire('pointercancel', { pointerType: 'touch', pointerId: 8 });
		assert.deepEqual(ended, [7, 8]);
	});

	it('ignores pen and mouse', () => {
		const win = fakeWindow();
		const ended: number[] = [];
		watchTouchEnds(win as unknown as Window, (id) => ended.push(id));
		win.fire('pointerup', { pointerType: 'pen', pointerId: 1 });
		win.fire('pointerup', { pointerType: 'mouse', pointerId: 2 });
		assert.deepEqual(ended, []);
	});

	it('stops listening once disposed', () => {
		const win = fakeWindow();
		const ended: number[] = [];
		const stop = watchTouchEnds(win as unknown as Window, (id) => ended.push(id));
		stop();
		win.fire('pointerup', { pointerType: 'touch', pointerId: 3 });
		assert.deepEqual(ended, []);
		assert.equal([...win.listeners.values()].reduce((n, s) => n + s.size, 0), 0);
	});

	it('the page and the zoom controller both count touch ends window-wide', () => {
		for (const f of ['src/engine/page-canvas.ts', 'src/ui/zoom-controller.ts']) {
			const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
			assert.match(src, /watchTouchEnds\(/, `${f} must use watchTouchEnds`);
		}
	});
});

describe('zoom controller: a finger lifted over the radial menu is gone', () => {
	it('forgets the finger, so a resting hand is no longer assumed', async () => {
		const { ZoomController } = await import('../src/ui/zoom-controller');
		const win = fakeWindow();
		const container = fakeWindow();
		const el = (extra: object = {}) => ({ style: {} as Record<string, string>, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), querySelectorAll: () => [], children: [], ...extra });
		const scroll = el({ ...container, ownerDocument: { defaultView: win }, scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 600 });
		const zc = new ZoomController({ scrollContainerEl: scroll as unknown as HTMLElement, zoomSizerEl: el() as unknown as HTMLElement, zoomContentEl: el({ style: { setProperty() {} } }) as unknown as HTMLElement });
		const canvas = { closest: (s: string) => (s === '.betternotebook-canvas' ? {} : null) };
		const down = (id: number) => container.fire('pointerdown', { pointerType: 'touch', pointerId: id, clientX: 100, clientY: 100, width: 20, height: 20, timeStamp: 1e9, target: canvas as unknown as EventTarget });
		down(1);
		// Lifted over the radial menu: only the window hears it
		win.fire('pointerup', { pointerType: 'touch', pointerId: 1 });
		down(2);
		assert.equal(zc.isTouchIgnored(2), false, 'the next long press counts as a single finger again');
		const touches = (zc as unknown as { touches: Set<number> }).touches;
		assert.deepEqual([...touches], [2]);
		zc.destroy();
		assert.equal([...win.listeners.values()].reduce((n, s) => n + s.size, 0), 0, 'destroy removes the window listeners');
	});
});

describe('zoom controller: a finger on a handle drags the handle, not the view', () => {
	const scrolled = async (selector: string, stylusOnly: boolean, isUnderTape?: () => boolean): Promise<number> => {
		const { ZoomController } = await import('../src/ui/zoom-controller');
		const container = fakeWindow();
		const el = (extra: object = {}) => ({ style: {} as Record<string, string>, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), querySelectorAll: () => [], children: [], ...extra });
		const scroll = el({ ...container, ownerDocument: { defaultView: fakeWindow() }, scrollLeft: 500, scrollTop: 500, clientWidth: 800, clientHeight: 600 });
		const zc = new ZoomController({ scrollContainerEl: scroll as unknown as HTMLElement, zoomSizerEl: el() as unknown as HTMLElement, zoomContentEl: el({ style: { setProperty() {} } }) as unknown as HTMLElement, isUnderTape });
		zc.setStylusOnlyMode(stylusOnly);
		const target = { closest: (s: string) => (s.split(',').some((x) => x.trim() === selector) ? {} : null) } as unknown as EventTarget;
		const at = (type: string, x: number) => container.fire(type, { pointerType: 'touch', pointerId: 1, clientX: x, clientY: 100, width: 20, height: 20, timeStamp: 1e9, target, preventDefault() {} });
		at('pointerdown', 100);
		at('pointermove', 180);
		zc.destroy();
		return 500 - (scroll as unknown as { scrollLeft: number }).scrollLeft;
	};

	it('labels and handles of excerpts, and the lasso box', async () => {
		for (const s of ['.betternotebook-clip-label', '.betternotebook-lasso-handle', '.betternotebook-lasso-box']) {
			assert.equal(await scrolled(s, false), 0, s);
		}
	});

	it('still scrolls beside the page, and over a label when only the pen may edit', async () => {
		assert.equal(await scrolled('.somewhere-else', false), 80);
		assert.equal(await scrolled('.betternotebook-clip-label', true), 80);
	});

	it('an image under study tape: the finger draws on the strip, and scrolls only with stylus only', async () => {
		assert.equal(await scrolled('.betternotebook-image-wrapper', false, () => true), 0);
		assert.equal(await scrolled('.betternotebook-image-wrapper', true, () => true), 80);
		assert.equal(await scrolled('.betternotebook-page-label', false, () => false), 80);
	});
});

describe('releaseMissed', () => {
	const move = (o: Partial<PointerEvent>) => releaseMissed({ pointerType: 'pen', buttons: 0, pressure: 0, ...o } as PointerEvent);
	it('a pen or mouse moving without contact has been let go', () => {
		assert.equal(move({}), true);
		assert.equal(move({ pointerType: 'mouse' }), true);
	});
	it('a pen that presses but reports no button (some drivers) is still writing', () => {
		assert.equal(move({ pressure: 0.6 }), false);
	});
	it('a finger never counts', () => {
		assert.equal(move({ pointerType: 'touch' }), false);
	});
});
