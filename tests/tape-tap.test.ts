import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isWritingDot, pathLength, straightStrip, TapeTap } from '../src/engine/tape-tap';
import { mouseRightClick } from '../src/engine/mouse-buttons';

type L = (e: unknown) => void;
class FakeWindow {
	listeners = new Map<string, Set<L>>();
	addEventListener(t: string, f: L) { (this.listeners.get(t) ?? this.listeners.set(t, new Set()).get(t)!).add(f); }
	removeEventListener(t: string, f: L) { this.listeners.get(t)?.delete(f); }
	fire(type: string, e: object) { [...(this.listeners.get(type) ?? [])].forEach((f) => f({ type, ...e })); }
	count() { return [...this.listeners.values()].reduce((n, s) => n + s.size, 0); }
}
function rig() {
	const win = new FakeWindow();
	let now = 1000;
	const taps: string[] = [];
	const tap = new TapeTap(() => now);
	const at = (x: number, y = 0, pointerId = 1, pointerType = 'pen') => ({ pointerId, clientX: x, clientY: y, pointerType });
	const start = (over: object = {}) => tap.start(win as unknown as Window, { ...at(100), ...over } as PointerEvent, () => taps.push('tap'));
	return { win, tap, taps, at, start, wait: (ms: number) => (now += ms) };
}

describe('tapping on study tape', () => {
	it('a short press almost without movement is a tap', () => {
		const r = rig();
		r.start();
		r.win.fire('pointermove', r.at(104));
		r.wait(200);
		r.win.fire('pointerup', r.at(104));
		assert.deepEqual(r.taps, ['tap']);
		assert.equal(r.win.count(), 0, 'no listener stays behind');
	});
	it('a stroke is none, even a tiny loop that ends where it began', () => {
		const r = rig();
		r.start();
		r.win.fire('pointermove', r.at(110));
		r.win.fire('pointermove', r.at(100));
		r.win.fire('pointerup', r.at(100));
		assert.deepEqual(r.taps, []);
		assert.equal(r.win.count(), 0);
	});
	it('a stroke without move events is none', () => {
		const r = rig();
		r.start();
		r.win.fire('pointerup', r.at(140));
		assert.deepEqual(r.taps, []);
	});
	it('a long press, a cancelled press and a press given up are none', () => {
		for (const end of ['late', 'cancel', 'given up']) {
			const r = rig();
			r.start();
			if (end === 'late') r.wait(400);
			if (end === 'cancel') r.win.fire('pointercancel', r.at(100));
			if (end === 'given up') r.tap.cancel();
			r.win.fire('pointerup', r.at(100));
			assert.deepEqual(r.taps, [], end);
			assert.equal(r.win.count(), 0, end);
		}
	});
	it('a second finger (pinch, palm) or an arriving pen ends it; the mouse a pen emulates does not', () => {
		for (const type of ['touch', 'pen', 'mouse']) {
			const r = rig();
			r.start({ pointerType: 'touch' });
			r.win.fire('pointerdown', r.at(300, 0, 2, type));
			r.win.fire('pointerup', r.at(300, 0, 2, type));
			r.win.fire('pointerup', r.at(100, 0, 1, 'touch'));
			assert.deepEqual(r.taps, type === 'mouse' ? ['tap'] : [], type);
		}
	});
	it('a new press replaces a forgotten one', () => {
		const r = rig();
		r.start();
		r.start({ pointerId: 5 });
		r.win.fire('pointerup', r.at(100, 0, 1));
		r.win.fire('pointerup', r.at(100, 0, 5));
		assert.deepEqual(r.taps, ['tap']);
	});
});

describe('dot or tap', () => {
	const base = { pointerType: 'pen', tool: 'pen' as const, tapeId: 'a', now: 5000, last: { ids: ['a'], time: 4000 } };
	it('while writing on this strip the pen sets dots', () => {
		assert.equal(isWritingDot(base), true);
		assert.equal(isWritingDot({ ...base, tool: 'highlighter' }), true);
		assert.equal(isWritingDot({ ...base, tool: 'shape' }), true);
	});
	it('not after a pause, on another strip, with another tool, or with finger and mouse', () => {
		assert.equal(isWritingDot({ ...base, now: 5600 }), false);
		assert.equal(isWritingDot({ ...base, tapeId: 'b' }), false);
		assert.equal(isWritingDot({ ...base, last: null }), false);
		for (const tool of ['eraser', 'lasso', 'text', 'tape'] as const) assert.equal(isWritingDot({ ...base, tool }), false, tool);
		for (const pointerType of ['touch', 'mouse']) assert.equal(isWritingDot({ ...base, pointerType }), false, pointerType);
	});
});

describe('drawing a strip', () => {
	const p = (x: number, y: number) => ({ x, y, pressure: 0.5, time: 0 });
	it('holding makes it a line from start to end, also for a closed shape', () => {
		const s = straightStrip([p(0, 0), p(50, 40), p(100, 0)])!;
		assert.equal(s.type, 'line');
		assert.deepEqual(s.handles.map((h) => [h.role, h.x, h.y]), [['start', 0, 0], ['mid', 50, 0], ['end', 100, 0]]);
		assert.equal(straightStrip([p(0, 0), p(3, 0)]), null);
		assert.equal(straightStrip([p(0, 0)]), null);
	});
	it('measures the path, so a mere press adds no strip', () => {
		assert.equal(pathLength([p(1, 1)]), 0);
		assert.equal(pathLength([p(0, 0), p(3, 4), p(0, 0)]), 10);
	});
});

it('a right click on tape opens the tape bar, whatever the right button does elsewhere', () => {
	for (const a of ['radial', 'eraser', 'none'] as const) assert.deepEqual(mouseRightClick(a, 'tape'), { kind: 'context-menu' });
});
