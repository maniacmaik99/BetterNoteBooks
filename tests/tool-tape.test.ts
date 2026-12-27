import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Menu, Notice } from 'obsidian';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { LassoManager } from '../src/engine/lasso-manager';
import { drawPdfPage } from '../src/export/notebook-export';
import { sanitizeTapes, tapeBox } from '../src/tape/page-tapes';
import { addTapeColor, removeTapeColor, setTapeWidth, tapeColorsOf, tapeDotSize, tapeStyleOf, tapeWidthsOf } from '../src/tape/tape-settings';
import { createBox } from '../src/text/text-controller';
import { BetterNotebookSettings, DEFAULT_LASSO_FILTER, DEFAULT_SETTINGS, DrawingTool, LassoFilterSettings, NotebookPage, PageTape, PageText, Stroke } from '../src/types';
import { Device, dispatch, ink, near, PageRig, pageRig, picture, PressOptions, rectShape, RigElement, RigOptions, XY } from './helpers/page-rig';
import { Call, recordingContext } from './helpers/recording-context';

// ---------------------------------------------------------------- helpers

// A browser does not call a listener that another one removed during the same event; the rig would
type Heard = { type: string; capture: boolean; fn: (e: unknown) => void };
Object.assign(Object.getPrototypeOf(pageRig().win.listeners) as object, {
	run(this: { list: Heard[] }, e: { type: string; halted: boolean }, capture: boolean) {
		for (const l of this.list.slice()) if (!e.halted && this.list.includes(l) && l.type === e.type && l.capture === capture) l.fn(e);
	},
});

const YELLOW = '#FDE9A9';
/** A strip from (100, y) to (300, y), 40 thick: it hides x 80..320 and y-20..y+20. */
const strip = (id: string, y = 100, over: Partial<PageTape> = {}): PageTape => ({
	id, width: 40, color: YELLOW, strokes: [],
	points: [{ x: 100, y, pressure: 0.5, time: 0 }, { x: 300, y, pressure: 0.5, time: 1 }], ...over,
});
const written = (y = 100): Stroke => ink([[150, y], [200, y], [250, y]], { style: { color: '#aa0000' } as never });
const TOUCH: PressOptions = { device: 'touch' };
const MOUSE: PressOptions = { device: 'mouse' };
/** What is on the page; without the boxes that are only a cache. */
const doc = ({ page }: PageRig) =>
	JSON.stringify([page.strokes, page.images, page.texts ?? [], page.clips ?? [], page.tapes ?? []], (k, v: unknown) => (k === 'bbox' ? undefined : v));
const xs = (s: { points: { x: number }[] }) => s.points.map((p) => p.x);
const minX = (s: { points: { x: number }[] }) => Math.min(...xs(s));
const maxX = (s: { points: { x: number }[] }) => Math.max(...xs(s));
const covered = (r: PageRig, id: string) => !r.openTapes.has(id);
const taped = (tapes: PageTape[], o: RigOptions = {}, open: string[] = []) => {
	const r = pageRig({ ...o, page: { ...o.page, tapes: tapes.slice() } });
	open.forEach((id) => r.openTapes.add(id));
	r.pc.refresh();
	r.win.frame();
	return r;
};
const bar = (r: PageRig) => r.find('betternotebook-tape-bar')[0];
const barButton = (r: PageRig, action: string) => bar(r)!.children.find((b) => b.dataset.action === action) as RigElement;
const swatches = (r: PageRig) => r.find('betternotebook-lasso-color-swatch');
const allButton = (r: PageRig) => r.find('betternotebook-tape-all')[0];
const strips = (r: PageRig) => r.find('betternotebook-tape-strip');
const handles = (r: PageRig) => r.find('betternotebook-shape-handle').length;
/** Colours in the order they are painted. */
const paints = (calls: Call[]) => calls.flatMap((c) => (c.op === 'stroke' ? [c.strokeStyle] : c.op === 'fill' ? [c.fillStyle] : [])) as string[];
const hold = (r: PageRig, at: XY, p: PressOptions = TOUCH, ms = 600) => { r.down(at, p); r.win.wait(ms); r.up(at, p); };
const textBox = (x: number, y: number): PageText => ({
	...createBox({ x, y }, { font: 'default', size: 12, color: '#000000', preset: 'plain' }, 150),
	blocks: [{ type: 'p', runs: [{ text: 'solution' }] }],
});
/** Runs `act` and checks that it is exactly one undo step that comes back complete. */
function oneStep(r: PageRig, act: () => void): void {
	const before = doc(r);
	act();
	const after = doc(r);
	assert.notEqual(after, before, 'something changed');
	r.undo();
	assert.equal(doc(r), before, 'undo brings everything back');
	r.redo();
	assert.equal(doc(r), after, 'redo does it again');
	assert.equal(r.steps(), 1);
	r.redo();
}
const quietly = (r: PageRig, act: () => void) => {
	const before = doc(r);
	act();
	assert.equal(doc(r), before, 'nothing changed');
	assert.equal(r.steps(), 0, 'no undo step');
};

// ---------------------------------------------------------------- taping

describe('tape tool: taping', () => {
	for (const device of ['pen', 'touch', 'mouse'] as Device[]) {
		it(`${device}: a drag makes one strip in the chosen colour and width, in one undo step`, () => {
			const r = pageRig({ tool: 'tape' });
			oneStep(r, () => r.drag([[100, 200], [300, 200]], { device }));
			const [t] = r.tapes;
			assert.deepEqual([r.tapes.length, t!.color, t!.width, t!.strokes.length, r.strokes.length], [1, YELLOW, 40, 0, 0]);
			assert.deepEqual([t!.points[0]!.x, t!.points.at(-1)!.x], [100, 300]);
		});
	}
	it('the strip follows a freehand curve', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[100, 200], [200, 300], [300, 200]]);
		assert.ok(r.tapes[0]!.points.some((p) => near(p.x, 200) && near(p.y, 300)));
	});
	it('with smoothing it still ends where the pen lifts', () => {
		const r = pageRig({ tool: 'tape', ink: { smoothing: 0.8 } });
		r.drag([[100, 200], [300, 260]]);
		const end = r.tapes[0]!.points.at(-1)!;
		assert.deepEqual([end.x, end.y], [300, 260]);
	});
	it('holding still pulls the strip straight from start to end', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		for (const p of [[150, 230], [220, 170], [300, 230]] as XY[]) r.move(p);
		r.win.wait(500);
		r.up([300, 230]);
		assert.deepEqual(r.tapes[0]!.points.map((p) => [p.x, p.y]), [[100, 200], [300, 230]]);
		assert.equal(r.steps(), 1);
	});
	it('a held strip that is nearly level becomes level', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		for (const p of [[150, 230], [220, 170], [300, 208]] as XY[]) r.move(p);
		r.win.wait(500);
		r.up([300, 208]);
		assert.deepEqual(r.tapes[0]!.points.map((p) => [p.x, p.y]), [[100, 200], [300, 200]]);
	});
	it('after straightening, the end still follows the pen', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		r.move([150, 230]);
		r.move([300, 210]);
		r.win.wait(500);
		r.move([400, 260]);
		r.up([400, 260]);
		assert.deepEqual(r.tapes[0]!.points.map((p) => [p.x, p.y]), [[100, 200], [400, 260]]);
	});
	it('holding at the end of a box-shaped path gives a straight strip, never a rectangle', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		for (const p of [[300, 200], [300, 400], [100, 400], [100, 230]] as XY[]) r.move(p);
		r.win.wait(500);
		r.up([100, 230]);
		assert.deepEqual(r.tapes[0]!.points.map((p) => [p.x, p.y]), [[100, 200], [100, 230]]);
		assert.equal(r.strokes.length, 0);
	});
	it('a short stop does not straighten', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		r.move([200, 260]);
		r.win.wait(200);
		r.move([300, 200]);
		r.up([300, 200]);
		assert.ok(r.tapes[0]!.points.some((p) => p.y === 260));
	});
	it('with hold-to-straighten switched off it stays freehand', () => {
		const r = pageRig({ tool: 'tape', ink: { shapeRecognition: false } });
		r.down([100, 200]);
		r.move([200, 260]);
		r.move([300, 200]);
		r.win.wait(900);
		r.up([300, 200]);
		assert.ok(r.tapes[0]!.points.some((p) => p.y === 260));
	});
	for (const [zoom, width] of [[2, 20], [0.5, 80]] as const) {
		it(`at ${zoom * 100} % zoom a new strip looks equally thick on screen`, () => {
			const r = pageRig({ tool: 'tape', zoom });
			r.drag([[100, 200], [300, 200]]);
			assert.equal(r.tapes[0]!.width, width);
		});
	}
	it('with zoom-adaptive width switched off the strip has the set width at any zoom', () => {
		const r = pageRig({ tool: 'tape', zoom: 2 });
		r.pc.setZoomAdaptive(false);
		r.drag([[100, 200], [300, 200]]);
		assert.equal(r.tapes[0]!.width, 40);
	});
	it('a new colour and size only count for the next strip', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[100, 200], [300, 200]]);
		Object.assign(r.tape, { color: '#F8C8DC', width: 80 });
		r.drag([[100, 400], [300, 400]]);
		assert.deepEqual(r.tapes.map((t) => [t.color, t.width]), [[YELLOW, 40], ['#F8C8DC', 80]]);
		assert.notEqual(r.tapes[0]!.id, r.tapes[1]!.id);
	});
	it('is opaque and undashed, whatever the pen is set to', () => {
		const r = pageRig({ tool: 'tape', style: { opacity: 0.3, dashStyle: 'dashed', color: '#d92525' } });
		r.drag([[100, 200], [300, 200]]);
		assert.equal(r.tapes[0]!.color, YELLOW);
		const drawn = strips(r)[0]!.calls.filter((c) => c.op === 'stroke' || c.op === 'fill');
		assert.ok(drawn.length > 0);
		assert.ok(drawn.every((c) => c.globalAlpha === 1 && c.globalCompositeOperation === 'source-over' && c.lineWidth === 40));
		assert.deepEqual(strips(r)[0]!.calls.filter((c) => c.op === 'setLineDash').flatMap((c) => c.args[0]), []);
	});
	it('while it is being drawn it is already opaque, wide and in its colour', () => {
		const r = pageRig({ tool: 'tape', style: { opacity: 0.3 } });
		r.down([100, 200]);
		r.move([200, 200]);
		r.win.frame();
		const live = r.pageEl.querySelectorAll('canvas').filter((c) => c !== r.canvas && !c.hasClass('betternotebook-tape-strip')).flatMap((c) => c.calls);
		const last = live.filter((c) => c.op === 'stroke' || c.op === 'fill').at(-1)!;
		assert.deepEqual([last.strokeStyle, last.lineWidth, last.globalAlpha], [YELLOW, 40, 1]);
		r.up([200, 200]);
	});
	it('a new strip is covered at once', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[100, 200], [300, 200]]);
		assert.equal(r.openTapes.size, 0);
		assert.equal(strips(r)[0]!.hasClass('is-open'), false);
	});
	it('a mere press on the page leaves no strip', () => {
		const r = pageRig({ tool: 'tape' });
		quietly(r, () => r.tap([400, 400]));
	});
	it('a jitter of a few px leaves no strip, a short real stroke does', () => {
		const r = pageRig({ tool: 'tape' });
		quietly(r, () => r.drag([[400, 400], [404, 400]]));
		r.drag([[400, 400], [410, 400]]);
		assert.equal(r.tapes.length, 1);
	});
	it('stylus only: a finger tapes nothing, the pen does', () => {
		const r = pageRig({ tool: 'tape', stylusOnly: true });
		quietly(r, () => r.drag([[100, 200], [300, 200]], TOUCH));
		r.drag([[100, 200], [300, 200]]);
		assert.equal(r.tapes.length, 1);
	});
	it('a pinch that begins while taping leaves no strip', () => {
		const r = pageRig({ tool: 'tape' });
		quietly(r, () => {
			r.down([100, 200], TOUCH);
			r.move([200, 200], TOUCH);
			r.down([400, 400], { ...TOUCH, id: 2 });
			r.pc.cancelCurrentStroke();
			r.up([200, 200], TOUCH);
			r.up([400, 400], { ...TOUCH, id: 2 });
		});
	});
	it('losing the window while taping leaves no strip', () => {
		const r = pageRig({ tool: 'tape' });
		quietly(r, () => {
			r.down([100, 200]);
			r.move([200, 200]);
			dispatch(null, 'blur');
			r.up([200, 200]);
		});
	});
	it('the pen takes over from a hand that started taping', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([500, 700], { ...TOUCH, id: 7 });
		r.move([540, 700], { ...TOUCH, id: 7 });
		r.drag([[100, 200], [300, 200]]);
		r.up([540, 700], { ...TOUCH, id: 7 });
		assert.equal(r.tapes.length, 1);
		assert.equal(r.tapes[0]!.points[0]!.x, 100);
	});
	it('taping across an existing strip puts the new one on top and uncovers nothing', () => {
		const r = taped([strip('a')], { tool: 'tape' });
		r.drag([[200, 40], [200, 180]]);
		assert.equal(r.tapes.length, 2);
		assert.equal(r.tapes[0]!.id, 'a');
		assert.equal(r.openTapes.size, 0);
		assert.deepEqual(strips(r).map((s) => s.style.zIndex), ['0', '1']);
	});
	it('taping leaves what is on the page as it is', () => {
		const s = ink([[100, 200], [300, 200]]);
		const box = textBox(100, 180);
		const r = pageRig({ tool: 'tape', page: { strokes: [s], images: [picture(400, 180)], texts: [box] } });
		r.drag([[90, 200], [390, 200]]);
		assert.equal(r.strokes[0], s);
		assert.equal(r.page.texts![0], box);
		assert.equal(r.page.images.length, 1);
	});
	it('a strip that begins beside an unlocked image is drawn over it', () => {
		const r = pageRig({ tool: 'tape', page: { images: [picture(150, 160)] } });
		r.drag([[100, 200], [300, 200]], MOUSE);
		assert.equal(r.tapes.length, 1);
		assert.equal(r.page.images[0]!.x, 150);
	});
	it('a strip drawn over the edge shows only on the page', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[700, 200], [900, 200]]);
		const el = strips(r)[0]!;
		assert.ok(parseFloat(el.style.left!) + parseFloat(el.style.width!) <= 794);
	});
	it('changing the tool while taping does not turn the strip into ink', () => {
		const r = pageRig({ tool: 'tape' });
		r.down([100, 200]);
		r.move([200, 200]);
		r.tool('pen');
		r.move([300, 200]);
		r.up([300, 200]);
		assert.deepEqual([r.tapes.length, r.strokes.length], [1, 0]);
	});
	it('holding still without having moved leaves no strip', () => {
		const r = pageRig({ tool: 'tape' });
		quietly(r, () => { r.down([400, 400]); r.win.wait(900); r.up([400, 400]); });
	});
});

// ---------------------------------------------------------------- tapping

describe('tape: tapping uncovers and covers with every tool and device', () => {
	const tools: DrawingTool[] = ['pen', 'highlighter', 'eraser', 'shape', 'lasso', 'text', 'tape'];
	for (const tool of tools) for (const device of ['pen', 'touch', 'mouse'] as Device[]) for (const stylusOnly of [false, true]) {
		it(`${tool}, ${device}${stylusOnly ? ', stylus only' : ''}`, () => {
			const r = taped([strip('a', 100, { strokes: [written()] })], { tool, stylusOnly, page: { strokes: [ink([[150, 104], [260, 104]])] } });
			quietly(r, () => {
				r.tap([200, 100], { device });
				assert.equal(covered(r, 'a'), false, 'uncovered');
				assert.equal(strips(r)[0]!.hasClass('is-open'), true);
				r.win.wait(2000);
				r.tap([200, 100], { device });
				assert.equal(covered(r, 'a'), true, 'covered again');
				assert.equal(strips(r)[0]!.hasClass('is-open'), false);
			});
			assert.equal(r.log.radial.length, 0);
			assert.equal(r.lasso.isLassoDrawing, false);
		});
	}
});

describe('tape: what is a tap and what is not', () => {
	const press = (act: (r: PageRig) => void, o: RigOptions = {}, open: string[] = []) => {
		const r = taped([strip('a')], { tool: 'pen', ...o }, open);
		act(r);
		return r;
	};
	it('a trembling hand of a few px still taps', () => {
		const r = press((x) => { x.down([200, 100]); x.move([203, 102]); x.win.wait(80); x.up([203, 102]); });
		assert.equal(covered(r, 'a'), false);
		assert.equal(r.steps(), 0);
	});
	it('a short stroke across the strip writes and does not uncover', () => {
		const r = press((x) => x.drag([[195, 100], [215, 100]]));
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.tapes[0]!.strokes.length, 1);
	});
	it('a tiny loop back to its start writes and does not uncover', () => {
		const r = press((x) => x.drag([[200, 100], [212, 92], [200, 100]]));
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.tapes[0]!.strokes.length, 1);
	});
	it('a stroke that only passes over the strip does not uncover it', () => {
		const r = press((x) => x.drag([[200, 40], [200, 180]]));
		assert.equal(covered(r, 'a'), true);
	});
	it('a stroke over an open strip does not cover it', () => {
		const r = press((x) => x.drag([[150, 100], [250, 100]]), {}, ['a']);
		assert.equal(covered(r, 'a'), false);
	});
	it('a long pen press does not uncover', () => {
		const r = press((x) => hold(x, [200, 100], {}, 700));
		assert.equal(covered(r, 'a'), true);
	});
	it('a finger that scrolls in stylus-only mode does not uncover', () => {
		const r = press((x) => x.drag([[200, 100], [200, 300]], TOUCH), { stylusOnly: true });
		assert.equal(covered(r, 'a'), true);
	});
	for (const second of [[220, 105], [500, 600]] as XY[]) {
		it(`a pinch with the second finger ${second[0] === 220 ? 'on the strip' : 'beside it'} does neither uncover nor cover`, () => {
			for (const open of [[], ['a']]) {
				const r = press((x) => {
					x.down([200, 100], TOUCH);
					x.down(second, { ...TOUCH, id: 2 });
					x.pc.cancelCurrentStroke();
					x.win.wait(50);
					x.up([200, 100], TOUCH);
					x.up(second, { ...TOUCH, id: 2 });
				}, { stylusOnly: true }, open);
				assert.equal(covered(r, 'a'), open.length === 0);
				assert.equal(r.steps(), 0);
			}
		});
	}
	it('a quick tap with two fingers at once uncovers nothing', () => {
		const r = press((x) => {
			x.down([200, 100], TOUCH);
			x.down([230, 100], { ...TOUCH, id: 2 });
			x.win.wait(60);
			x.up([200, 100], TOUCH);
			x.up([230, 100], { ...TOUCH, id: 2 });
		}, { stylusOnly: true });
		assert.equal(covered(r, 'a'), true);
	});
	it('the second finger of a pinch landing on a strip does not uncover it', () => {
		const r = press((x) => {
			x.down([500, 600], TOUCH);
			x.down([200, 100], { ...TOUCH, id: 2 });
			x.up([200, 100], { ...TOUCH, id: 2 });
			x.up([500, 600], TOUCH);
		}, { stylusOnly: true });
		assert.equal(covered(r, 'a'), true);
	});
	it('a resting palm does not uncover', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.log.ignored.add(9);
		r.tap([200, 100], { ...TOUCH, id: 9 });
		assert.equal(covered(r, 'a'), true);
	});
	it('the pen taps although the hand already rests on the page', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.log.ignored.add(9);
		r.down([500, 700], { ...TOUCH, id: 9 });
		r.tap([200, 100]);
		assert.equal(covered(r, 'a'), false);
	});
	it('a cancelled press does not uncover', () => {
		const r = press((x) => { x.down([200, 100], TOUCH); x.cancel([200, 100], TOUCH); }, { stylusOnly: true });
		assert.equal(covered(r, 'a'), true);
	});
	it('losing the window in the middle of a press does not uncover', () => {
		const r = press((x) => { x.down([200, 100]); dispatch(null, 'blur'); x.up([200, 100]); });
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.steps(), 0);
	});
	for (const [name, p] of [
		['side button', { button: 2, buttons: 2 }], ['eraser end', { button: 5, buttons: 32 }],
	] as [string, PressOptions][]) {
		it(`a press with the pen tip while the ${name} is held uses its tool and does not uncover`, () => {
			const r = taped([strip('a', 100, { strokes: [written()] })], { tool: 'pen', ink: { penBarrelAction: 'eraser', penEraserAction: 'eraser' } });
			r.tap([200, 100], { button: 0, buttons: (p.buttons ?? 0) | 1 });
			assert.equal(covered(r, 'a'), true);
			assert.equal(r.tapes[0]!.strokes.length, 2, 'the writing was erased there');
		});
		it(`a press with the pen's ${name} does not uncover`, () => {
			const r = press((x) => x.tap([200, 100], p));
			assert.equal(covered(r, 'a'), true);
		});
	}
	for (const [name, button] of [['middle', 1], ['right', 2], ['back', 3]] as [string, number][]) {
		it(`the ${name} mouse button does not uncover`, () => {
			const r = press((x) => x.tap([200, 100], { ...MOUSE, button, buttons: button === 2 ? 2 : 4 }));
			assert.equal(covered(r, 'a'), true);
			assert.equal(r.log.radial.length, 0, 'and opens no radial menu over tape');
		});
	}
	it('the mouse click some systems send after a pen tap does not cover the strip again', () => {
		const r = press((x) => { x.tap([200, 100]); x.win.wait(20); x.tap([200, 100], { ...MOUSE, id: 2 }); });
		assert.equal(covered(r, 'a'), false);
	});
	it('counts up to the visible edge of the strip and not beyond', () => {
		const inside = press((x) => x.tap([200, 119], TOUCH), { stylusOnly: true });
		assert.equal(covered(inside, 'a'), false);
		const beside = press((x) => x.tap([200, 121], TOUCH), { stylusOnly: true });
		assert.equal(covered(beside, 'a'), true);
	});
	it('the empty corner inside a bent strip is not the strip', () => {
		const bent = strip('b', 100, { points: [[100, 100], [300, 100], [300, 300]].map(([x, y]) => ({ x: x!, y: y!, pressure: 0.5, time: 0 })) });
		const r = taped([bent], { tool: 'lasso' });
		r.tap([150, 250]);
		assert.equal(covered(r, 'b'), true);
		r.tap([300, 250]);
		assert.equal(covered(r, 'b'), false);
	});
	it('a tap uncovers only the strip that was hit', () => {
		const r = taped([strip('a'), strip('b', 300)], { tool: 'pen' });
		r.tap([200, 300]);
		assert.deepEqual([...r.openTapes], ['b']);
	});
	it('of two strips on top of each other, taps open the upper one first, then the lower one', () => {
		const r = taped([strip('low'), strip('top')], { tool: 'lasso' });
		r.tap([200, 100]);
		assert.deepEqual([...r.openTapes], ['top']);
		r.tap([200, 100]);
		assert.deepEqual([...r.openTapes].sort(), ['low', 'top']);
		r.tap([200, 100]);
		assert.deepEqual([...r.openTapes], ['low'], 'and cover the upper one first');
	});
	it('a tap inside a lasso selection belongs to the selection', () => {
		const r = taped([strip('a')], { tool: 'lasso', style: { lassoMode: 'rectangle' } });
		r.drag([[60, 60], [340, 140]]);
		assert.equal(r.lasso.getActiveSelection()!.tapes.length, 1);
		r.tap([200, 100]);
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.steps(), 0);
	});
	it('a tap beside a selection drops it and uncovers', () => {
		const r = taped([strip('a'), strip('b', 400)], { tool: 'lasso', style: { lassoMode: 'rectangle' } });
		r.drag([[60, 60], [340, 140]]);
		r.tap([200, 400]);
		assert.equal(r.lasso.hasActiveSelection(), false);
		assert.deepEqual([...r.openTapes], ['b']);
	});
	it('tapping quickly twice uncovers and covers', () => {
		const r = press((x) => { x.tap([200, 100], TOUCH); x.win.wait(80); x.tap([200, 100], TOUCH); });
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.steps(), 0);
	});
	it('zoomed in, the hand may still tremble by the same distance on screen', () => {
		const r = press((x) => { x.down([200, 100]); x.move([205, 100]); x.up([205, 100]); }, { zoom: 3 });
		assert.equal(covered(r, 'a'), false);
	});
	it('a tap on empty paper beside the strip still sets a dot', () => {
		const r = press((x) => x.tap([500, 500]));
		assert.equal(r.strokes.length, 1);
		assert.equal(r.openTapes.size, 0);
	});
	it('uncovering is not written into the notebook file', () => {
		const r = taped([strip('a')]);
		const before = r.engine.serialize();
		r.tap([200, 100], TOUCH);
		assert.equal(r.engine.serialize(), before);
		assert.equal(r.log.changed, 0, 'and nothing has to be saved');
	});
	it('the page itself is not drawn again for a tap', () => {
		const r = taped([strip('a')], { tool: 'lasso' });
		r.canvas.calls.length = 0;
		r.tap([200, 100]);
		assert.equal(r.canvas.calls.filter((c) => c.op === 'stroke' || c.op === 'fillRect').length, 0);
	});
});

describe('tape: tapping with the eraser erases nothing', () => {
	for (const eraserMode of ['precision', 'stroke'] as const) for (const open of [false, true]) {
		it(`${eraserMode}, strip ${open ? 'open' : 'covered'}`, () => {
			const on = written();
			const under = ink([[150, 100], [250, 100]]);
			const r = taped([strip('a', 100, { strokes: [on] })], { tool: 'eraser', style: { eraserMode }, page: { strokes: [under] } }, open ? ['a'] : []);
			quietly(r, () => r.tap([200, 100]));
			assert.equal(r.strokes[0], under);
			assert.equal(r.tapes[0]!.strokes[0], on);
			assert.equal(covered(r, 'a'), open);
		});
	}
	it('a held eraser is no tap: it erases the writing under it in one step', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { tool: 'eraser' });
		oneStep(r, () => hold(r, [200, 100], {}, 500));
		assert.equal(r.tapes[0]!.strokes.length, 2);
		assert.equal(covered(r, 'a'), true);
	});
	it('after an eraser tap the next stroke of the eraser works and is undone on its own', () => {
		const r = taped([strip('a')], { tool: 'eraser', page: { strokes: [ink([[150, 100], [250, 100]])] } });
		r.tap([200, 100]);
		oneStep(r, () => r.drag([[200, 60], [200, 140]]));
		assert.equal(r.strokes.length, 2);
	});
});

// ---------------------------------------------------------------- dots

describe('tape: dots while writing on a strip', () => {
	const writing = (tool: DrawingTool = 'pen', open: string[] = [], p: PressOptions = {}) => {
		const r = taped([strip('a'), strip('b', 300)], { tool }, open);
		r.drag([[150, 100], [170, 105]], p);
		return r;
	};
	for (const tool of ['pen', 'highlighter', 'shape'] as DrawingTool[]) {
		it(`${tool}: a tap right after a stroke is an i-dot on the strip`, () => {
			const r = writing(tool);
			r.win.wait(400);
			r.tap([160, 90]);
			assert.equal(covered(r, 'a'), true);
			assert.equal(r.tapes[0]!.strokes.length, 2);
			assert.equal(r.strokes.length, 0);
			assert.equal(r.steps(), 2, 'the dot is an undo step of its own');
		});
	}
	it('1.4 seconds after the stroke it is still a dot', () => {
		const r = writing();
		r.win.wait(1300);
		r.tap([160, 90]);
		assert.equal(covered(r, 'a'), true);
	});
	it('after a pause the tap uncovers and leaves no dot', () => {
		const r = writing();
		r.win.wait(1600);
		r.tap([160, 90]);
		assert.equal(covered(r, 'a'), false);
		assert.equal(r.tapes[0]!.strokes.length, 1);
	});
	it('every dot gives time for the next one', () => {
		const r = writing();
		for (let i = 0; i < 4; i++) { r.win.wait(1000); r.tap([150 + i * 10, 90]); }
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.tapes[0]!.strokes.length, 5);
	});
	for (const [name, p] of [['finger', TOUCH], ['mouse', MOUSE]] as [string, PressOptions][]) {
		it(`a ${name} uncovers at once, also while the pen is writing`, () => {
			const r = writing();
			r.win.wait(400);
			r.tap([200, 100], { ...p, id: 2 });
			assert.equal(covered(r, 'a'), false);
			assert.equal(r.tapes[0]!.strokes.length, 1);
		});
	}
	it('another strip opens at once', () => {
		const r = writing();
		r.tap([200, 300]);
		assert.deepEqual([...r.openTapes], ['b']);
	});
	it('writing beside the strips does not turn a tap into a dot', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[150, 500], [200, 500]]);
		r.tap([200, 100]);
		assert.equal(covered(r, 'a'), false);
	});
	it('writing with the finger or mouse does not hold back a pen tap', () => {
		const r = writing('pen', [], MOUSE);
		r.tap([160, 90], { id: 2 });
		assert.equal(covered(r, 'a'), false);
	});
	it('on an open strip the dot goes on the page under it and the strip stays open', () => {
		const r = writing('pen', ['a']);
		r.win.wait(300);
		r.tap([160, 90]);
		assert.equal(covered(r, 'a'), false);
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [2, 0]);
	});
	for (const tool of ['eraser', 'lasso', 'tape', 'text'] as DrawingTool[]) {
		it(`with the ${tool} chosen right after writing, a tap uncovers`, () => {
			const r = writing();
			r.tool(tool);
			r.tap([200, 100]);
			assert.equal(covered(r, 'a'), false);
			assert.equal(r.tapes[0]!.strokes.length, 1);
		});
	}
	it('taping a strip is not writing on it: a tap right after uncovers', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[100, 200], [300, 200]]);
		r.tool('pen');
		r.tap([200, 200]);
		assert.equal(r.openTapes.size, 1);
		assert.equal(r.steps(), 1);
	});
});

// ---------------------------------------------------------------- writing

describe('tape: writing goes on the layer one sees', () => {
	for (const tool of ['pen', 'highlighter'] as DrawingTool[]) {
		it(`${tool}: on a covered strip it belongs to the strip`, () => {
			const r = taped([strip('a')], { tool });
			oneStep(r, () => r.drag([[150, 100], [250, 100]]));
			assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [0, 1]);
			assert.equal(r.tapes[0]!.strokes[0]!.style.tool, tool);
		});
		it(`${tool}: on an open strip it goes on the page`, () => {
			const r = taped([strip('a')], { tool }, ['a']);
			oneStep(r, () => r.drag([[150, 100], [250, 100]]));
			assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [1, 0]);
		});
	}
	it('a line across the strip is cut at both edges, without a gap', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		oneStep(r, () => r.drag([[200, 40], [200, 160]]));
		assert.equal(r.strokes.length, 2);
		const on = r.tapes[0]!.strokes;
		assert.equal(on.length, 1);
		const ys = on[0]!.points.map((p) => p.y);
		assert.ok(near(Math.min(...ys), 80, 0.1) && near(Math.max(...ys), 120, 0.1), String([Math.min(...ys), Math.max(...ys)]));
		assert.ok(near(r.strokes[0]!.points.at(-1)!.y, 80, 0.1) && near(r.strokes[1]!.points[0]!.y, 120, 0.1));
	});
	it('a stroke that starts on the strip and ends beside it is shared between both', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[200, 100], [400, 100]]);
		assert.ok(near(maxX(r.tapes[0]!.strokes[0]!), 320, 0.1));
		assert.ok(near(minX(r.strokes[0]!), 320, 0.1) && maxX(r.strokes[0]!) === 400);
	});
	it('the pieces keep colour and width of the pen', () => {
		const r = taped([strip('a')], { tool: 'pen', style: { color: '#1a56db', width: 3, dashStyle: 'dashed' } });
		r.drag([[200, 40], [200, 160]]);
		for (const s of [...r.strokes, ...r.tapes[0]!.strokes]) assert.deepEqual([s.style.color, s.style.width, s.style.dashStyle], ['#1a56db', 3, 'dashed']);
	});
	it('the pieces have ids of their own', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[200, 40], [200, 160]]);
		assert.equal(new Set([...r.strokes, ...r.tapes[0]!.strokes].map((s) => s.id)).size, 3);
	});
	it('across two overlapping strips each gets the part one sees', () => {
		// "low" hides y 80..120, "top" y 100..140 above it
		const r = taped([strip('low', 100), strip('top', 120)], { tool: 'pen' });
		r.drag([[200, 60], [200, 160]]);
		const range = (s: Stroke) => [Math.min(...s.points.map((p) => p.y)), Math.max(...s.points.map((p) => p.y))].map(Math.round);
		assert.deepEqual(r.tapes[0]!.strokes.map(range), [[80, 100]]);
		assert.deepEqual(r.tapes[1]!.strokes.map(range), [[100, 140]]);
		assert.deepEqual(r.strokes.map(range), [[60, 80], [140, 160]]);
	});
	it('with the upper strip open, writing goes on the covered one below', () => {
		const r = taped([strip('low'), strip('top')], { tool: 'pen' }, ['top']);
		r.drag([[150, 100], [250, 100]]);
		assert.deepEqual(r.tapes.map((t) => t.strokes.length), [1, 0]);
		assert.equal(r.strokes.length, 0);
	});
	it('with the lower strip open, writing goes on the covered one above', () => {
		const r = taped([strip('low'), strip('top')], { tool: 'pen' }, ['low']);
		r.drag([[150, 100], [250, 100]]);
		assert.deepEqual(r.tapes.map((t) => t.strokes.length), [0, 1]);
	});
	it('one stroke over two separate strips writes on both, in one undo step', () => {
		const r = taped([strip('a'), strip('b', 300)], { tool: 'pen' });
		oneStep(r, () => r.drag([[200, 60], [200, 340]]));
		assert.deepEqual(r.tapes.map((t) => t.strokes.length), [1, 1]);
		assert.equal(r.strokes.length, 3);
	});
	it('a shape whose centre lies on the strip belongs to the strip in one piece, without handles', () => {
		const r = taped([strip('a')], { tool: 'shape' });
		oneStep(r, () => {
			r.drag([[150, 60], [250, 60], [250, 140], [150, 140], [150, 60]]);
			assert.equal(handles(r), 0);
		});
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [0, 1]);
		assert.ok(r.tapes[0]!.strokes[0]!.shape);
	});
	it('a shape whose centre lies beside the strip stays on the page in one piece', () => {
		const r = taped([strip('a')], { tool: 'shape' });
		r.drag([[150, 100], [250, 100], [250, 300], [150, 300], [150, 100]]);
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [1, 0]);
		assert.ok(r.strokes[0]!.shape);
	});
	it('a shape on an open strip goes on the page', () => {
		const r = taped([strip('a')], { tool: 'shape' }, ['a']);
		r.drag([[150, 85], [250, 85], [250, 115], [150, 115], [150, 85]]);
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [1, 0]);
	});
	it('a line straightened by holding across the strip is not cut', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.down([200, 40]);
		for (let i = 1; i <= 10; i++) r.move([200 + (i % 2), 40 + i * 12]);
		r.win.wait(500);
		r.up([200, 160]);
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [0, 1]);
		assert.equal(r.tapes[0]!.strokes[0]!.shape!.type, 'line');
	});
	it('writing stays while uncovered and is there again when covered', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[150, 100], [250, 100]]);
		const mine = r.tapes[0]!.strokes[0]!;
		const drawnWriting = () => paints(strips(r)[0]!.calls).includes('#242424');
		assert.ok(drawnWriting());
		r.win.wait(2000);
		strips(r)[0]!.calls.length = 0;
		r.tap([200, 100]);
		assert.equal(drawnWriting(), false, 'goes away with the strip');
		strips(r)[0]!.calls.length = 0;
		r.tap([200, 100], TOUCH);
		assert.ok(drawnWriting(), 'comes back');
		assert.equal(r.tapes[0]!.strokes[0], mine);
	});
	it('writing on the strip does not change the strip that the history keeps', () => {
		const t = strip('a');
		const r = taped([t], { tool: 'pen' });
		r.drag([[150, 100], [250, 100]]);
		assert.equal(t.strokes.length, 0);
		r.undo();
		assert.equal(r.tapes[0], t);
	});
	it('a very fast stroke with only two samples is still cut at the strip', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[200, 20], [200, 700]], {}, 1);
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [2, 1]);
	});
	it('what is being drawn shows above the strips', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.down([150, 100]);
		r.move([200, 100]);
		r.win.frame();
		assert.equal(r.pageEl.querySelectorAll('canvas').filter((c) => c.hasClass('is-over-tape')).length, 1);
		r.up([200, 100]);
	});
	it('a finger in stylus-only mode writes nothing on the strip', () => {
		const r = taped([strip('a')], { tool: 'pen', stylusOnly: true });
		quietly(r, () => r.drag([[150, 100], [250, 100]], TOUCH));
	});
});

// ---------------------------------------------------------------- erasing

describe('tape: erasing reaches only what one sees', () => {
	const both = (eraserMode: 'precision' | 'stroke', open: string[] = []) =>
		taped([strip('a', 100, { strokes: [written()] })], { tool: 'eraser', style: { eraserMode }, page: { strokes: [ink([[150, 100], [250, 100]])] } }, open);
	for (const mode of ['precision', 'stroke'] as const) {
		const left = mode === 'precision' ? 2 : 0;
		it(`${mode}: covered, the writing on the strip goes and the page stays, one undo step`, () => {
			const r = both(mode);
			oneStep(r, () => r.drag([[200, 85], [200, 115]]));
			assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [1, left]);
		});
		it(`${mode}: open, the page content goes and the writing stays, one undo step`, () => {
			const r = both(mode, ['a']);
			oneStep(r, () => r.drag([[200, 85], [200, 115]]));
			assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [left, 1]);
		});
		it(`${mode}: scrubbing over a covered strip never touches what is hidden`, () => {
			const hidden = ink([[90, 100], [310, 100]]);
			const r = taped([strip('a')], { tool: 'eraser', style: { eraserMode: mode, eraserRadius: 30 }, page: { strokes: [hidden] } });
			quietly(r, () => r.drag([[60, 60], [340, 140], [60, 140], [340, 60]]));
		});
		it(`${mode}: a big eraser running along the edge spares the hidden line just behind it`, () => {
			const hidden = ink([[100, 115], [300, 115]]);
			const r = taped([strip('a')], { tool: 'eraser', style: { eraserMode: mode, eraserRadius: 40 }, page: { strokes: [hidden] } });
			quietly(r, () => r.drag([[100, 130], [300, 130]]));
		});
		it(`${mode}: of a line that runs under the strip only the visible part goes`, () => {
			const r = taped([strip('a')], { tool: 'eraser', style: { eraserMode: mode, eraserRadius: 8 }, page: { strokes: [ink([[200, 100], [600, 100]])] } });
			r.drag([[330, 100], [620, 100]]);
			assert.ok(r.strokes.length > 0);
			assert.ok(r.strokes.every((s) => maxX(s) <= 325), 'only the hidden part is left');
			assert.equal(minX(r.strokes[0]!), 200);
		});
		it(`${mode}: the strip itself is never erased`, () => {
			for (const open of [[], ['a']]) {
				const r = taped([strip('a')], { tool: 'eraser', style: { eraserMode: mode, eraserRadius: 50 } }, open);
				quietly(r, () => r.drag([[60, 100], [340, 100]]));
				assert.equal(r.tapes.length, 1);
			}
		});
	}
	it('one sweep over page and strip erases on both and is one undo step', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { tool: 'eraser', page: { strokes: [ink([[150, 300], [250, 300]])] } });
		oneStep(r, () => r.drag([[200, 60], [200, 340]]));
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [2, 2]);
	});
	it('an erased i-dot on the strip is gone completely', () => {
		const r = taped([strip('a', 100, { strokes: [ink([[200, 100]])] })], { tool: 'eraser' });
		r.drag([[180, 100], [220, 100]]);
		assert.equal(r.tapes[0]!.strokes.length, 0);
	});
	it('a locked stroke on the strip stays', () => {
		const r = taped([strip('a', 100, { strokes: [{ ...written(), isLocked: true }] })], { tool: 'eraser' });
		quietly(r, () => r.drag([[200, 85], [200, 115]]));
	});
	it('a shape on the strip is erased as a whole', () => {
		const r = taped([strip('a', 100, { strokes: [rectShape(150, 90, 250, 110)] })], { tool: 'eraser' });
		r.drag([[150, 70], [150, 100]]);
		assert.equal(r.tapes[0]!.strokes.length, 0);
	});
	it('a shape hidden completely stays, one that sticks out can be erased there', () => {
		const inside = rectShape(150, 90, 250, 110);
		const out = rectShape(150, 100, 250, 200);
		const r = taped([strip('a')], { tool: 'eraser', page: { strokes: [inside, out] } });
		r.drag([[140, 100], [260, 100]]);
		assert.equal(r.strokes.length, 2);
		r.drag([[200, 180], [200, 210]]);
		assert.deepEqual(r.strokes, [inside]);
	});
	it('the pen eraser end follows the same rule', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { tool: 'pen', page: { strokes: [ink([[150, 100], [250, 100]])] } });
		r.drag([[200, 85], [200, 115]], { button: 5, buttons: 32 });
		assert.deepEqual([r.strokes.length, r.tapes[0]!.strokes.length], [1, 2]);
	});
	it('a pinch in the middle of erasing keeps what was erased as one step', () => {
		const r = both('precision');
		r.down([200, 85], TOUCH);
		r.move([200, 100], TOUCH);
		r.pc.cancelCurrentStroke();
		assert.equal(r.tapes[0]!.strokes.length, 2);
		assert.equal(r.steps(), 1);
	});
	it('erasing shows on the strip as soon as the next frame is drawn', () => {
		const r = both('precision');
		r.down([200, 85]);
		r.move([200, 100]);
		strips(r)[0]!.calls.length = 0;
		r.win.frame();
		assert.ok(strips(r)[0]!.calls.length > 0);
		r.up([200, 100]);
	});
});

// ---------------------------------------------------------------- nothing hidden can be reached

describe('tape: what a covered strip hides cannot be reached', () => {
	/** An unlocked picture at (150, 85), 100 x 30: completely under the strip. */
	const small = () => picture(150, 85, 100, 30, { id: 'pic' });
	const wrapper = (r: PageRig) => r.find('betternotebook-image-wrapper')[0]!;

	for (const device of ['pen', 'touch', 'mouse'] as Device[]) {
		it(`${device}: an unlocked image under the strip is not dragged; the pen tool writes on the strip instead`, () => {
			const r = taped([strip('a')], { tool: 'pen', page: { images: [small()] } });
			r.drag([[170, 100], [240, 100]], { device });
			assert.deepEqual([r.page.images[0]!.x, r.page.images[0]!.y], [150, 85]);
			assert.equal(r.tapes[0]!.strokes.length, 1);
			assert.equal(wrapper(r).hasClass('is-selected'), false);
		});
	}
	it('under an open strip the image is dragged as always', () => {
		const r = taped([strip('a')], { tool: 'pen', page: { images: [small()] } }, ['a']);
		r.drag([[170, 100], [210, 130]], MOUSE);
		assert.equal(r.page.images[0]!.x, 190);
		assert.equal(covered(r, 'a'), false);
	});
	for (const device of ['pen', 'touch', 'mouse'] as Device[]) {
		it(`${device}: a tap on an image under an open strip covers it again and leaves the image alone`, () => {
			const r = taped([strip('a')], { tool: 'pen', page: { images: [small()] } }, ['a']);
			quietly(r, () => r.tap([200, 100], { device }));
			assert.equal(covered(r, 'a'), true);
			assert.equal(wrapper(r).hasClass('is-selected'), false);
		});
		it(`${device}: a tap on a strip over an image uncovers it`, () => {
			const r = taped([strip('a')], { tool: 'pen', page: { images: [small()] } });
			quietly(r, () => r.tap([200, 100], { device }));
			assert.equal(covered(r, 'a'), false);
		});
	}
	it('the part of an image that sticks out from the strip can still be dragged', () => {
		const r = taped([strip('a')], { tool: 'pen', page: { images: [picture(150, 90, 100, 200)] } });
		r.drag([[200, 200], [240, 200]], MOUSE);
		assert.equal(r.page.images[0]!.x, 190);
	});
	it('delete, lock, crop and resize controls of a hidden image do nothing', () => {
		for (const cls of ['delete-btn', 'lock-btn', 'crop-btn', 'resize-handle']) {
			const r = taped([strip('a')], { tool: 'lasso', page: { images: [small()] } });
			const el = r.find(`betternotebook-image-${cls}`)[0]!;
			quietly(r, () => {
				r.down([200, 100], { ...MOUSE, on: el });
				r.win.wait(400);
				r.up([200, 100], MOUSE);
				dispatch(el, 'click', { clientX: 200, clientY: 100 });
			});
		}
	});
	it('the delete button of an image under an open strip works', () => {
		const r = taped([strip('a')], { page: { images: [small()] } }, ['a']);
		dispatch(r.find('betternotebook-image-delete-btn')[0]!, 'click', { clientX: 200, clientY: 100 });
		assert.equal(r.page.images.length, 0);
	});
	it('the lock badge of a hidden image does not unlock it', () => {
		const r = taped([strip('a')], { page: { images: [picture(150, 85, 100, 30, { isLocked: true })] } });
		quietly(r, () => dispatch(r.find('betternotebook-image-lock-badge')[0]!, 'click', { clientX: 170, clientY: 95 }));
	});
	it('the lock badge of a hidden shape does not unlock it', () => {
		const r = taped([strip('a')], { page: { strokes: [rectShape(150, 90, 250, 110, { isLocked: true })] } });
		quietly(r, () => dispatch(r.find('betternotebook-shape-lock-badge')[0]!, 'click', { clientX: 160, clientY: 95 }));
	});
	it('lock badges do not light up when the mouse passes over a covered strip, but under an open one', () => {
		const lit = (open: string[]) => {
			const r = taped([strip('a')], { page: { images: [picture(150, 85, 100, 30, { isLocked: true })], strokes: [rectShape(150, 85, 250, 115, { isLocked: true })] } }, open);
			for (const at of [[152, 87], [248, 87], [248, 113], [152, 113]] as XY[]) {
				dispatch(r.canvas, 'pointermove', { clientX: at[0], clientY: at[1], buttons: 0 });
				if (r.pageEl.querySelectorAll('.is-visible').length > 0) return true;
			}
			return false;
		};
		assert.equal(lit([]), false);
		assert.equal(lit(['a']), true);
	});
	for (const [name, page] of [
		['an unlocked image', { images: [picture(150, 85, 100, 30)] }],
		['a locked image', { images: [picture(150, 85, 100, 30, { isLocked: true })] }],
		['a shape', { strokes: [rectShape(150, 90, 250, 110)] }],
		['a locked shape', { strokes: [rectShape(150, 90, 250, 110, { isLocked: true })] }],
		['a text box', { texts: [textBox(150, 85)] }],
	] as [string, Partial<NotebookPage>][]) {
		it(`a right click over ${name} opens the bar of the strip and no menu`, () => {
			const r = taped([strip('a')], { page: structuredClone(page) });
			Menu.last = null;
			quietly(r, () => {
				r.down([200, 100], { ...MOUSE, button: 2, buttons: 2 });
				r.up([200, 100], { ...MOUSE, button: 2 });
				r.contextMenu([200, 100]);
			});
			assert.equal(Menu.last, null);
			assert.ok(bar(r));
			assert.equal(handles(r), 0);
		});
		it(`a long press over ${name} opens the bar of the strip and nothing else`, () => {
			const r = taped([strip('a')], { page: structuredClone(page) });
			quietly(r, () => hold(r, [200, 100]));
			assert.ok(bar(r));
			assert.equal(r.log.radial.length, 0);
			assert.equal(r.find('betternotebook-shape-floating-bar').length, 0);
			assert.equal(covered(r, 'a'), true);
		});
	}
	for (const device of ['touch', 'mouse'] as Device[]) {
		it(`${device}: a tap over a hidden shape uncovers and does not select the shape`, () => {
			const r = taped([strip('a')], { page: { strokes: [rectShape(150, 90, 250, 110)] } });
			r.tap([200, 90], { device });
			assert.equal(handles(r), 0);
			assert.equal(covered(r, 'a'), false);
		});
	}
	it('covering lets go of a shape that was selected under the open strip', () => {
		const r = taped([strip('a')], { tool: 'pen', page: { strokes: [rectShape(150, 60, 250, 140)] } }, ['a']);
		r.tap([150, 65], MOUSE);
		assert.ok(handles(r) > 0);
		r.click(allButton(r)!);
		assert.equal(covered(r, 'a'), true);
		assert.equal(handles(r), 0);
	});
	it('covering lets go of a lasso selection under the strip', () => {
		const r = taped([strip('a')], { tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [ink([[150, 100], [250, 100]])] } }, ['a']);
		r.drag([[70, 50], [340, 150]]);
		assert.ok(r.lasso.hasActiveSelection());
		r.click(allButton(r)!);
		assert.equal(r.lasso.hasActiveSelection(), false);
	});
	it('the text tool makes no box on a covered strip and opens none under it', () => {
		const r = taped([strip('a')], { tool: 'text', page: { texts: [textBox(150, 85)] } });
		quietly(r, () => r.drag([[120, 100], [280, 100]], MOUSE));
		quietly(r, () => r.tap([200, 100], MOUSE));
		assert.equal(r.find('betternotebook-text-editor').length, 0);
	});
	it('a tap with the text tool on an open strip covers it instead of opening the box under it', () => {
		const r = taped([strip('a')], { tool: 'text', page: { texts: [textBox(150, 85)] } }, ['a']);
		quietly(r, () => r.tap([200, 100], MOUSE));
		assert.equal(covered(r, 'a'), true);
	});
	it('the shape tool draws on the strip instead of picking the hidden shape', () => {
		const r = taped([strip('a')], { tool: 'shape', page: { strokes: [rectShape(150, 90, 250, 110)] } });
		r.drag([[200, 100], [270, 100]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.tapes[0]!.strokes.length, 1);
	});
	it('one covered strip over an open one hides as well', () => {
		const r = taped([strip('low'), strip('top')], { page: { images: [small()] } }, ['low']);
		r.drag([[170, 100], [240, 100]], MOUSE);
		assert.equal(r.page.images[0]!.x, 150);
	});
});

// ---------------------------------------------------------------- bar

describe('tape: the bar of a strip', () => {
	const openBar = (r: PageRig, at: XY = [200, 100]) => { r.contextMenu(at); return bar(r)!; };
	it('a finger resting on the strip opens it, without uncovering, also with the radial long press switched off', () => {
		for (const radialLongPress of [true, false]) {
			const r = taped([strip('a')], { ink: { radialLongPress } });
			quietly(r, () => hold(r, [200, 100]));
			assert.ok(bar(r));
			assert.equal(covered(r, 'a'), true);
			assert.equal(r.log.radial.length, 0);
		}
	});
	it('a long press works in stylus-only mode', () => {
		const r = taped([strip('a')], { stylusOnly: true });
		hold(r, [200, 100]);
		assert.ok(bar(r));
	});
	for (const tool of ['pen', 'eraser', 'lasso', 'tape', 'text'] as DrawingTool[]) {
		it(`a long press with the ${tool} leaves nothing behind but the bar`, () => {
			const r = taped([strip('a', 100, { strokes: [written()] })], { tool });
			quietly(r, () => hold(r, [200, 100]));
			assert.ok(bar(r));
		});
	}
	it('a long press on an open strip opens it too and leaves the strip open', () => {
		const r = taped([strip('a')], {}, ['a']);
		hold(r, [200, 100]);
		assert.ok(bar(r));
		assert.equal(covered(r, 'a'), false);
	});
	it('works every time, also when the finger is lifted over the bar', () => {
		// Known problem (1.9.1): the page missed the lifted finger and counted the next one as a second
		const r = taped([strip('a')], { stylusOnly: true });
		for (let i = 0; i < 3; i++) {
			r.down([200, 100], TOUCH);
			r.win.wait(600);
			assert.ok(bar(r), `press ${i + 1}`);
			dispatch(bar(r)!, 'pointerup', { pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 100 });
			r.win.wait(300);
			r.tool('pen');
			assert.equal(bar(r), undefined);
		}
	});
	it('a finger that moves on opens no bar', () => {
		const r = taped([strip('a')], { stylusOnly: true });
		r.down([200, 100], TOUCH);
		r.move([200, 130], TOUCH);
		r.win.wait(700);
		r.up([200, 130], TOUCH);
		assert.equal(bar(r), undefined);
	});
	it('two resting fingers open no bar', () => {
		const r = taped([strip('a')], { stylusOnly: true });
		r.down([200, 100], TOUCH);
		r.down([260, 100], { ...TOUCH, id: 2 });
		r.win.wait(700);
		assert.equal(bar(r), undefined);
	});
	it('with something copied, holding still with the lasso pastes instead', () => {
		const r = taped([strip('a')], { tool: 'lasso' });
		LassoManager.clipboard = { strokes: [ink([[0, 0], [20, 0]])], images: [] };
		Menu.last = null;
		hold(r, [200, 100]);
		assert.equal(bar(r), undefined);
		assert.ok(Menu.last);
	});
	it('recolours only this strip, in one undo step, and keeps the writing', () => {
		const r = taped([strip('a', 100, { strokes: [written()] }), strip('b', 300)]);
		openBar(r);
		r.click(barButton(r, 'color'));
		assert.deepEqual(swatches(r).map((s) => s.attrs.get('data-color')), [YELLOW, '#F8C8DC']);
		oneStep(r, () => r.click(swatches(r)[1]!));
		assert.deepEqual(r.tapes.map((t) => t.color), ['#F8C8DC', YELLOW]);
		assert.equal(r.tapes[0]!.strokes[0]!.style.color, '#aa0000');
	});
	it('the colour button closes the choice again', () => {
		const r = taped([strip('a')]);
		openBar(r);
		r.click(barButton(r, 'color'));
		r.click(barButton(r, 'color'));
		assert.equal(swatches(r).length, 0);
	});
	it('"Clear writing" is disabled without writing and then does nothing', () => {
		const r = taped([strip('a')]);
		openBar(r);
		assert.ok(barButton(r, 'clear').hasClass('is-disabled'));
		assert.equal(barButton(r, 'clear').attrs.get('aria-disabled'), 'true');
		quietly(r, () => r.click(barButton(r, 'clear')));
	});
	it('"Clear writing" removes only what is on this strip', () => {
		const under = ink([[150, 100], [250, 100]]);
		const r = taped([strip('a', 100, { strokes: [written()] }), strip('b', 300, { strokes: [written(300)] })], { page: { strokes: [under] } });
		openBar(r);
		oneStep(r, () => r.click(barButton(r, 'clear')));
		assert.deepEqual(r.tapes.map((t) => t.strokes.length), [0, 1]);
		assert.equal(r.strokes.length, 1);
	});
	it('delete removes the strip with its writing and nothing under it', () => {
		const r = taped([strip('a', 100, { strokes: [written()] }), strip('b', 300)], { page: { strokes: [ink([[150, 100], [250, 100]])] } });
		openBar(r);
		oneStep(r, () => r.click(barButton(r, 'delete')));
		assert.deepEqual(r.tapes.map((t) => t.id), ['b']);
		assert.equal(r.strokes.length, 1);
		assert.equal(bar(r), undefined);
	});
	it('means the covered strip on top', () => {
		const r = taped([strip('low'), strip('top')]);
		openBar(r);
		r.click(barButton(r, 'delete'));
		assert.deepEqual(r.tapes.map((t) => t.id), ['low']);
	});
	it('the next press on the page closes it', () => {
		const r = taped([strip('a')]);
		openBar(r);
		r.down([500, 500]);
		assert.equal(bar(r), undefined);
		r.up([500, 500]);
	});
	it('another tool closes it', () => {
		const r = taped([strip('a')]);
		openBar(r);
		r.tool('highlighter');
		assert.equal(bar(r), undefined);
	});
	it('a press on the bar does not go through to the strip', () => {
		const r = taped([strip('a')]);
		openBar(r);
		r.tap([200, 100], { ...MOUSE, on: barButton(r, 'color') });
		assert.equal(covered(r, 'a'), true);
		assert.ok(bar(r));
		assert.equal(r.steps(), 0);
	});
	it('a second right click elsewhere moves on to that strip', () => {
		const r = taped([strip('a'), strip('b', 300)]);
		openBar(r);
		openBar(r, [200, 300]);
		assert.equal(r.find('betternotebook-tape-bar').length, 1);
		r.click(barButton(r, 'delete'));
		assert.deepEqual(r.tapes.map((t) => t.id), ['a']);
	});
	it('the menu event a tablet sends after a long press does not disturb the bar', () => {
		const r = taped([strip('a')]);
		r.down([200, 100], TOUCH);
		r.win.wait(600);
		const first = bar(r);
		r.contextMenu([200, 100]);
		assert.equal(bar(r), first);
	});
	it('a right click on empty paper opens the radial menu as before', () => {
		const r = taped([strip('a')], { ink: { mouseRightAction: 'radial' } });
		r.down([500, 500], { ...MOUSE, button: 2, buttons: 2 });
		assert.equal(r.log.radial.length, 1);
		assert.equal(bar(r), undefined);
	});
});

// ---------------------------------------------------------------- button in the header

describe('tape: "uncover all" above the page', () => {
	it('is missing on a page without strips, appears with the first and goes with the last', () => {
		const r = pageRig({ tool: 'tape' });
		assert.equal(allButton(r), undefined);
		r.drag([[100, 200], [300, 200]]);
		assert.equal(allButton(r)!.textContent, 'Uncover all');
		r.undo();
		assert.equal(allButton(r), undefined);
	});
	it('uncovers all strips, then covers them all, without undo steps', () => {
		const r = taped([strip('a'), strip('b', 300), strip('c', 500)]);
		quietly(r, () => {
			r.click(allButton(r)!);
			assert.deepEqual([...r.openTapes].sort(), ['a', 'b', 'c']);
			assert.equal(allButton(r)!.textContent, 'Cover all');
			r.click(allButton(r)!);
			assert.equal(r.openTapes.size, 0);
			assert.equal(allButton(r)!.textContent, 'Uncover all');
		});
	});
	it('with some open it uncovers the rest', () => {
		const r = taped([strip('a'), strip('b', 300)], {}, ['a']);
		assert.equal(allButton(r)!.textContent, 'Uncover all');
		r.click(allButton(r)!);
		assert.equal(r.openTapes.size, 2);
	});
	it('says "Cover all" once the last strip was tapped open', () => {
		const r = taped([strip('a'), strip('b', 300)]);
		r.tap([200, 100], TOUCH);
		assert.equal(allButton(r)!.textContent, 'Uncover all');
		r.tap([200, 300], TOUCH);
		assert.equal(allButton(r)!.textContent, 'Cover all');
	});
	it('a new strip on a page with everything open turns it back to "Uncover all"', () => {
		const r = taped([strip('a')], { tool: 'tape' }, ['a']);
		assert.equal(allButton(r)!.textContent, 'Cover all');
		r.drag([[100, 400], [300, 400]]);
		assert.equal(allButton(r)!.textContent, 'Uncover all');
	});
	it('leaves strips of another page alone', () => {
		const r = taped([strip('a')], {}, ['elsewhere']);
		r.click(allButton(r)!);
		r.click(allButton(r)!);
		assert.deepEqual([...r.openTapes], ['elsewhere']);
	});
	it('a press on it draws nothing on the page', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		quietly(r, () => { r.tap([10, 10], { ...MOUSE, on: allButton(r)! }); r.click(allButton(r)!); });
		assert.equal(r.openTapes.size, 1);
	});
	it('closes the bar of a strip', () => {
		const r = taped([strip('a')]);
		r.contextMenu([200, 100]);
		r.click(allButton(r)!);
		assert.equal(bar(r), undefined);
	});
});

// ---------------------------------------------------------------- undo

describe('tape: undo and redo', () => {
	it('undo while a strip is open leaves it open', () => {
		const r = taped([strip('a')], { tool: 'pen' }, ['a']);
		r.drag([[150, 100], [250, 100]]);
		r.undo();
		assert.equal(covered(r, 'a'), false);
		assert.equal(strips(r)[0]!.hasClass('is-open'), true);
		assert.equal(r.strokes.length, 0);
	});
	it('undoing the taping of an open strip leaves no strip, button or bar on the page', () => {
		const r = pageRig({ tool: 'tape' });
		r.drag([[100, 200], [300, 200]]);
		r.tap([200, 200]);
		r.contextMenu([200, 200]);
		assert.ok(bar(r));
		r.undo();
		assert.deepEqual([strips(r).length, allButton(r), bar(r)], [0, undefined, undefined]);
	});
	it('undo of a colour change with the bar still open updates strip and bar', () => {
		const r = taped([strip('a')]);
		r.contextMenu([200, 100]);
		r.click(barButton(r, 'color'));
		r.click(swatches(r)[1]!);
		r.undo();
		assert.equal(r.tapes[0]!.color, YELLOW);
		assert.ok(paints(strips(r)[0]!.calls).at(-1) === YELLOW);
		assert.equal(r.find('betternotebook-tape-bar').length, 1);
		r.click(barButton(r, 'delete'));
		assert.equal(r.tapes.length, 0);
	});
	it('undo of "clear writing" with the bar open makes the button usable again', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })]);
		r.contextMenu([200, 100]);
		r.click(barButton(r, 'clear'));
		assert.ok(barButton(r, 'clear').hasClass('is-disabled'));
		r.undo();
		assert.equal(barButton(r, 'clear').hasClass('is-disabled'), false);
		r.click(barButton(r, 'clear'));
		assert.equal(r.tapes[0]!.strokes.length, 0);
	});
	it('a mixed series is undone one by one in reverse order', () => {
		const r = pageRig({ tool: 'tape' });
		const states = [doc(r)];
		const then = (act: () => void) => { act(); states.push(doc(r)); };
		then(() => r.drag([[100, 200], [300, 200]]));
		r.tool('pen');
		then(() => r.drag([[150, 200], [250, 200]]));
		r.win.wait(3000);
		r.tap([200, 200]);
		then(() => r.drag([[150, 205], [250, 205]]));
		r.tool('eraser');
		then(() => r.drag([[200, 185], [200, 215]]));
		for (let i = states.length - 2; i >= 0; i--) { r.undo(); assert.equal(doc(r), states[i], `step ${i}`); }
		for (let i = 1; i < states.length; i++) { r.redo(); assert.equal(doc(r), states[i], `redo ${i}`); }
	});
	it('tapping between two edits does not throw away what can be redone', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.drag([[150, 500], [250, 500]]);
		r.undo();
		r.tap([200, 100], TOUCH);
		r.redo();
		assert.equal(r.strokes.length, 1);
	});
});

// ---------------------------------------------------------------- lasso

describe('tape: lasso', () => {
	const RECT: RigOptions = { tool: 'lasso', style: { lassoMode: 'rectangle' } };
	const selected = (tapes: PageTape[], o: RigOptions = {}, open: string[] = []) => {
		const r = taped(tapes, { ...RECT, ...o, style: { ...RECT.style, ...o.style } }, open);
		r.drag([[60, 50], [340, 150]]);
		return r;
	};
	const action = (r: PageRig, title: string) => r.find('betternotebook-lasso-action-btn').find((b) => b.title === title)!;
	it('a drag of the selection moves strip and writing in one step', () => {
		const r = selected([strip('a', 100, { strokes: [written()] })]);
		oneStep(r, () => {
			r.drag([[200, 100], [250, 300]]);
			assert.equal(strips(r)[0]!.style.top, '280px', 'the strip on screen follows');
		});
		assert.deepEqual([r.tapes[0]!.points[0]!.x, r.tapes[0]!.points[0]!.y], [150, 300]);
		assert.deepEqual([minX(r.tapes[0]!.strokes[0]!), r.tapes[0]!.strokes[0]!.points[0]!.y], [200, 300]);
	});
	it('a moved strip hides at its new place and no longer at the old one', () => {
		const r = selected([strip('a')]);
		r.drag([[200, 100], [200, 400]]);
		r.tool('pen');
		r.tap([200, 100]);
		assert.equal(covered(r, 'a'), true);
		r.win.wait(2000);
		r.tap([200, 400]);
		assert.equal(covered(r, 'a'), false);
	});
	it('an open strip stays open when it is moved', () => {
		const r = selected([strip('a')], {}, ['a']);
		r.drag([[200, 100], [200, 400]]);
		assert.equal(covered(r, 'a'), false);
		assert.ok(strips(r)[0]!.hasClass('is-open'));
	});
	it('dragging a corner makes the strip bigger, with its writing, in one step', () => {
		const r = selected([strip('a', 100, { strokes: [written()] })]);
		const b = r.lasso.getActiveSelection()!.bbox;
		oneStep(r, () => r.drag([[b.maxX, b.maxY], [b.maxX + 256, b.maxY + 56]]));
		assert.ok(maxX(r.tapes[0]!) > 450);
		assert.ok(r.tapes[0]!.width > 60);
		assert.ok(maxX(r.tapes[0]!.strokes[0]!) > 350);
	});
	it('duplicates: the copy is covered although the original is open', () => {
		const r = selected([strip('a', 100, { strokes: [written()] })], {}, ['a']);
		oneStep(r, () => r.click(action(r, 'Duplicate selection (+30px offset)')));
		assert.equal(r.tapes.length, 2);
		assert.equal(covered(r, r.tapes[1]!.id), true);
		assert.notEqual(r.tapes[1]!.strokes[0]!.id, r.tapes[0]!.strokes[0]!.id);
	});
	it('delete takes strip and writing and leaves the page content when only tape is selected', () => {
		const filter: LassoFilterSettings = { all: false, handwriting: false, highlighter: false, shapes: false, images: false, texts: false, tapes: true };
		const r = selected([strip('a', 100, { strokes: [written()] })], { style: { lassoFilter: filter }, page: { strokes: [ink([[150, 100], [250, 100]])] } });
		oneStep(r, () => {
			r.click(action(r, 'Delete selected items'));
			assert.deepEqual([strips(r).length, allButton(r)], [0, undefined], 'gone from the screen at once');
		});
		assert.deepEqual([r.tapes.length, r.strokes.length], [0, 1]);
	});
	it('with "tape" switched off in the filter, strips are left alone', () => {
		const r = selected([strip('a')], { style: { lassoFilter: { ...DEFAULT_LASSO_FILTER, all: false, tapes: false } }, page: { strokes: [ink([[150, 100], [250, 100]])] } });
		const sel = r.lasso.getActiveSelection()!;
		assert.deepEqual([sel.strokes.length, sel.tapes.length], [1, 0]);
	});
	it('writing on a strip is not selected on its own', () => {
		const r = taped([strip('a', 100, { strokes: [ink([[185, 100], [215, 100]])] })], { ...RECT });
		r.drag([[170, 60], [230, 140]]);
		assert.equal(r.lasso.hasActiveSelection(), false);
	});
	it('a freehand loop selects a strip too', () => {
		const r = taped([strip('a')], { tool: 'lasso', style: { lassoMode: 'freehand' } });
		r.drag([[60, 50], [340, 50], [340, 150], [60, 150], [60, 55]]);
		assert.equal(r.lasso.getActiveSelection()?.tapes.length, 1);
	});
	it('strips alone offer tape colours, one undo step; the writing keeps its colour', () => {
		const r = selected([strip('a', 100, { strokes: [written()] })]);
		r.click(action(r, 'Color'));
		assert.deepEqual(swatches(r).map((s) => s.style.backgroundColor), [YELLOW, '#F8C8DC']);
		oneStep(r, () => r.click(swatches(r)[1]!));
		assert.deepEqual([r.tapes[0]!.color, r.tapes[0]!.strokes[0]!.style.color], ['#F8C8DC', '#aa0000']);
	});
	it('strips with ink offer pen colours, and the strip keeps its own', () => {
		const r = selected([strip('a')], { page: { strokes: [ink([[150, 100], [250, 100]])] } });
		r.click(action(r, 'Color'));
		assert.equal(swatches(r).length, 3);
		r.click(swatches(r)[1]!);
		assert.deepEqual([r.strokes[0]!.style.color, r.tapes[0]!.color], ['#1a56db', YELLOW]);
	});
	it('copy and paste on another page brings strip and writing, covered, in one step', () => {
		const a = selected([strip('a', 100, { strokes: [written()] })], {}, ['a']);
		a.click(action(a, 'Copy to clipboard'));
		const clip = LassoManager.clipboard;
		const b = pageRig({ tool: 'lasso' });
		LassoManager.clipboard = clip;
		oneStep(b, () => {
			b.pc.pasteLassoClipboard({ x: 400, y: 500 });
			assert.equal(strips(b).length, 1, 'on the screen at once');
		});
		const t = b.tapes[0]!;
		assert.deepEqual([t.points[0]!.x, t.points[0]!.y, t.strokes.length], [300, 500, 1]);
		assert.equal(b.openTapes.size, 0);
		assert.ok(allButton(b));
	});
	it('what is pasted can be changed without changing the clipboard or the first page', () => {
		const a = selected([strip('a', 100, { strokes: [written()] })]);
		a.lasso.copySelectionToClipboard();
		a.lasso.pasteClipboard({ x: 300, y: 400 });
		a.lasso.pasteClipboard({ x: 300, y: 600 });
		a.tool('eraser', { eraserRadius: 40 });
		a.drag([[150, 600], [450, 600]]);
		assert.deepEqual(a.tapes.map((t) => t.strokes.length), [1, 1, 0]);
		assert.equal(LassoManager.clipboard!.tapes![0]!.strokes.length, 1);
	});
	it('after moving, undo gives back the very same strip object', () => {
		const t = strip('a', 100, { strokes: [written()] });
		const r = selected([t]);
		r.drag([[200, 100], [250, 300]]);
		r.undo();
		assert.equal(r.tapes[0], t);
		assert.equal(t.points[0]!.x, 100);
	});
	it('a second pointer that cancels the drag keeps the move as one step', () => {
		const r = selected([strip('a')]);
		r.down([200, 100]);
		r.move([200, 200]);
		r.cancel([200, 200]);
		assert.equal(r.tapes[0]!.points[0]!.y, 200);
		assert.equal(r.steps(), 1);
	});
});

// ---------------------------------------------------------------- excerpts, clearing, duplicating

describe('tape: excerpt frames, clearing and duplicating a page', () => {
	const clip = { id: 'c', name: 'Trick', x: 60, y: 60, width: 300, height: 100 };
	const dragFrame = (r: PageRig, to: XY) => r.drag([[70, 55], to], { on: r.find('betternotebook-clip-label')[0]! });
	it('a moved frame takes strip, writing and content along in one step', () => {
		const r = taped([strip('a', 100, { strokes: [written()] }), strip('far', 600)], { tool: 'lasso', page: { clips: [clip], strokes: [ink([[150, 100], [250, 100]])] } });
		oneStep(r, () => dragFrame(r, [90, 155]));
		assert.deepEqual(r.tapes.map((t) => t.points[0]!.y), [200, 600]);
		assert.equal(r.tapes[0]!.strokes[0]!.points[0]!.y, 200);
		assert.equal(r.strokes[0]!.points[0]!.y, 200);
	});
	it('an open strip in a moved frame stays open', () => {
		const r = taped([strip('a')], { tool: 'lasso', page: { clips: [clip] } }, ['a']);
		dragFrame(r, [70, 155]);
		assert.equal(covered(r, 'a'), false);
	});
	it('a tap on the label of a frame that lies on a strip selects the frame', () => {
		const r = taped([strip('a')], { tool: 'lasso', page: { clips: [{ ...clip, y: 100 }] } });
		r.tap([90, 95], { on: r.find('betternotebook-clip-label')[0]! });
		assert.equal(covered(r, 'a'), true);
		assert.equal(r.find('betternotebook-clip-bar').length, 1);
	});
	it('"Clear page" removes the strips too, in one undo step', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { page: { strokes: [ink([[100, 500], [200, 500]])] } });
		oneStep(r, () => {
			r.pc.clearStrokes();
			assert.deepEqual([strips(r).length, allButton(r)], [0, undefined], 'gone from the screen at once');
		});
		assert.deepEqual([r.strokes.length, r.tapes.length], [0, 0]);
	});
	it('"Clear page" with the bar of a strip open closes it', () => {
		const r = taped([strip('a')]);
		r.contextMenu([200, 100]);
		r.pc.clearStrokes();
		assert.equal(bar(r), undefined);
	});
	it('"Clear page" on a page without strips adds no empty field', () => {
		const r = pageRig({ page: { strokes: [ink([[100, 500], [200, 500]])] } });
		r.pc.clearStrokes();
		assert.equal(r.page.tapes, undefined);
	});
	it('a duplicated page is covered and independent of its original', () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { tool: 'eraser' }, ['a']);
		const copy = r.engine.duplicatePage(r.page.id)!;
		const t = copy.tapes![0]!;
		assert.equal(r.openTapes.has(t.id), false);
		assert.notEqual(t.strokes[0]!.id, r.tapes[0]!.strokes[0]!.id);
		r.click(allButton(r)!);
		r.drag([[200, 80], [200, 120]]);
		assert.deepEqual([r.tapes[0]!.strokes.length, t.strokes.length], [2, 1]);
	});
});

// ---------------------------------------------------------------- where tape shows

describe('tape: outside the page', () => {
	const page = () => {
		const r = taped([strip('a', 100, { strokes: [written()] })], { page: { strokes: [ink([[150, 100], [250, 100]])] } }, ['a']);
		return r.page;
	};
	const draw = (withTapes?: boolean, p = page()) => {
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, p, 1, () => null, false, null, undefined, withTapes);
		return paints(rec.calls);
	};
	it('a note shows the content without strip and writing', () => {
		const got = draw();
		assert.ok(got.includes('#242424'));
		assert.equal(got.includes(YELLOW) || got.includes('#aa0000'), false);
	});
	it('the preview covers although the strip is open on the page', () => {
		const got = draw(true);
		assert.ok(got.indexOf(YELLOW) > got.lastIndexOf('#242424'));
		assert.ok(got.lastIndexOf('#aa0000') > got.lastIndexOf(YELLOW), 'the writing is on top');
	});
	it('several strips lie on each other in the same order as on the page', () => {
		const p = page();
		p.tapes = [strip('low', 100, { strokes: [written()] }), strip('top', 100, { color: '#C5EBD0' })];
		const got = draw(true, p);
		assert.ok(got.lastIndexOf('#C5EBD0') > got.lastIndexOf('#aa0000'));
	});
	it('an excerpt with switched-on tape cuts at its frame like everything else', () => {
		const rec = recordingContext(100, 100);
		drawWholePage(rec.ctx, page(), 2, () => null, false, null, { x: 60, y: 60, hidePattern: true }, true);
		assert.ok(rec.calls.some((c) => c.op === 'setTransform' && JSON.stringify(c.args) === '[2,0,0,2,-120,-120]'));
		assert.ok(paints(rec.calls).includes(YELLOW));
	});
	it('a PDF page leaves the tape out unless asked', () => {
		const pdf = (...more: Parameters<typeof drawPdfPage> extends [unknown, unknown, unknown, unknown, ...infer Rest] ? Rest : never) => {
			const rec = recordingContext();
			drawPdfPage(Object.assign(rec.ctx, { width: 794, height: 1123 }) as never, page(), [], false, ...more);
			return paints(rec.calls);
		};
		assert.equal(pdf().includes(YELLOW), false);
		assert.ok(pdf([], true).includes(YELLOW));
	});
	it('drawing a page with tape does not change it', () => {
		const p = page();
		const before = JSON.stringify(p.tapes);
		draw(true, p);
		assert.equal(JSON.stringify(p.tapes), before);
	});
});

// ---------------------------------------------------------------- damaged and hostile files

describe('tape: damaged and hostile notebook files', () => {
	/** Loads a notebook file whose first page has these strips. */
	const load = (tapes: unknown): NotebookPage => {
		const raw = JSON.parse(new NotebookEngine().serialize()) as { pages: Record<string, unknown>[] };
		raw.pages[0]!.tapes = '@@';
		return NotebookEngine.deserialize(JSON.stringify(raw).replace('"@@"', typeof tapes === 'string' && tapes.startsWith('raw:') ? tapes.slice(4) : JSON.stringify(tapes))).pages[0]!;
	};
	/** Loads the strips and uses the page once in every way. */
	const use = (tapes: unknown) => {
		const p = load(tapes);
		const r = taped(p.tapes!, { tool: 'pen' });
		r.tap([200, 100], TOUCH);
		r.drag([[60, 100], [340, 100]]);
		r.contextMenu([200, 100]);
		for (const eraserMode of ['precision', 'stroke'] as const) {
			r.tool('eraser', { eraserMode });
			r.drag([[200, 60], [200, 140]]);
		}
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[20, 20], [780, 700]]);
		r.lasso.duplicateSelection();
		drawWholePage(recordingContext(794, 1123).ctx, r.page, 1, () => null, false, null, undefined, true);
		while (r.engine.undo()) r.pc.refresh();
		r.destroy();
		return p.tapes!;
	};
	const good = { id: 'ok', width: 40, color: YELLOW, strokes: [], points: strip('x').points };

	for (const [name, value] of [['null', null], ['text', 'evil'], ['a number', 7], ['an object', { length: 3 }]] as [string, unknown][]) {
		it(`"tapes" being ${name} gives a page without strips`, () => assert.deepEqual(load(value).tapes, []));
	}
	for (const [name, over] of [
		['no id', { id: undefined }], ['an id that is no text', { id: 5 }], ['an empty id', { id: '' }],
		['no points', { points: undefined }], ['an empty list of points', { points: [] }], ['points without a position', { points: [{ x: 1 }] }],
		['positions that are text', { points: [{ x: '1', y: '2' }] }], ['a point that is null', { points: [null] }],
		['no width', { width: undefined }], ['width zero', { width: 0 }], ['a negative width', { width: -40 }], ['a width that is text', { width: '40' }],
	] as [string, object][]) {
		it(`a strip with ${name} is dropped, its neighbour stays`, () => {
			assert.deepEqual(use([{ ...good, id: 'bad', ...over }, good]).map((t) => t.id), ['ok']);
		});
	}
	it('entries that are no objects are dropped', () => {
		assert.deepEqual(use([null, 3, 'x', [], good]).map((t) => t.id), ['ok']);
	});
	it('numbers too big for a number (1e999) do not get through', () => {
		assert.deepEqual(load('raw:[{"id":"a","width":40,"color":"#FDE9A9","strokes":[],"points":[{"x":1e999,"y":0}]}]').tapes, []);
		assert.deepEqual(load('raw:[{"id":"a","width":1e999,"color":"#FDE9A9","strokes":[],"points":[{"x":1,"y":0}]}]').tapes, []);
	});
	it('a gigantic width is limited, and the canvas never grows past the page', () => {
		const [t] = use([{ ...good, width: 1e308 }]);
		assert.equal(t!.width, 2000);
		const r = taped([t!]);
		assert.ok(strips(r)[0]!.width <= 794 * 4 && strips(r)[0]!.height <= 1123 * 4);
	});
	for (const color of ['url(https://evil.example/x)', 'red;background:url(x)', '<img src=x onerror=alert(1)>', '#12345', '#FDE9A980', 'transparent', null, 5]) {
		it(`the colour ${JSON.stringify(color)} becomes the default: a strip always hides`, () => {
			assert.equal(use([{ ...good, color }])[0]!.color, YELLOW);
		});
	}
	it('script text as id is only text in an attribute', () => {
		const id = '"><script>alert(1)</script>';
		const [t] = use([{ ...good, id }]);
		const r = taped([t!]);
		assert.equal(strips(r)[0]!.attrs.get('data-tape-id'), id);
		r.tap([200, 100], TOUCH);
		assert.equal(r.openTapes.has(id), true);
	});
	for (const id of ['__proto__', 'constructor', 'toString']) {
		it(`the id "${id}" works like any other`, () => {
			const r = taped(load([{ ...good, id }]).tapes!);
			assert.equal(covered(r, id), true);
			r.tap([200, 100], TOUCH);
			assert.equal(covered(r, id), false);
			assert.equal(({} as Record<string, unknown>).color, undefined);
		});
	}
	it('a "__proto__" key in a strip changes nothing outside and is not kept', () => {
		const [t] = load(`raw:[{"id":"a","width":40,"color":"#FDE9A9","strokes":[],"points":[{"x":1,"y":2}],"__proto__":{"polluted":true},"extra":"x"}]`).tapes!;
		assert.equal((t as unknown as { polluted?: boolean }).polluted, undefined);
		assert.equal(({} as { polluted?: boolean }).polluted, undefined);
		assert.deepEqual(Object.keys(t!).sort(), ['color', 'id', 'points', 'strokes', 'width']);
	});
	it('of strips with the same id only the first is kept, so a tap opens just one', () => {
		assert.deepEqual(use([good, { ...good, color: '#F8C8DC' }]).map((t) => t.color), [YELLOW]);
	});
	it('missing pressure and time are filled in', () => {
		const [t] = use([{ ...good, points: [{ x: 100, y: 100 }, { x: 300, y: 100, pressure: 'x', time: null }] }]);
		assert.deepEqual(t!.points[1], { x: 300, y: 100, pressure: 0.5, time: 0 });
	});
	it('a strip of a single point is a dot that can be tapped', () => {
		const r = taped(use([{ ...good, points: [{ x: 200, y: 100 }] }]));
		r.tap([205, 100], TOUCH);
		assert.equal(covered(r, 'ok'), false);
	});
	for (const [name, strokes] of [
		['text', 'evil'], ['null', null], ['broken entries', [null, 1, {}, { id: 'x' }, { id: 'x', style: {}, points: [] }]],
	] as [string, unknown][]) {
		it(`writing that is ${name} is dropped, the strip stays`, () => {
			assert.deepEqual(use([{ ...good, strokes }]).map((t) => t.strokes), [[]]);
		});
	}
	for (const [name, shape] of [['without handles', { type: 'circle' }], ['with handles without a position', { type: 'rectangle', handles: [{ id: 'h' }] }]] as [string, unknown][]) {
		it(`a shape ${name} on a strip stays as the line that was drawn`, () => {
			const [t] = use([{ ...good, strokes: [{ ...written(), shape }] }]);
			assert.equal(t!.strokes.length, 1);
			assert.equal(t!.strokes[0]!.shape, undefined);
			assert.deepEqual(t!.strokes[0]!.points, written().points);
		});
	}
	it('writing with a forged box is still drawn and erased where it really is', () => {
		const [t] = load([{ ...good, strokes: [{ ...written(), bbox: { minX: 9e9, minY: 9e9, maxX: 9e9, maxY: 9e9 } }] }]).tapes!;
		const r = taped([t!], { tool: 'eraser' });
		r.drag([[200, 85], [200, 115]]);
		assert.equal(r.tapes[0]!.strokes.length, 2);
	});
	it('a circle on the strip without a centre does not break the page', () => {
		const shape = { type: 'circle', isClosed: true, handles: [{ id: 'h', x: 150, y: 100, role: 'corner' }] };
		assert.equal(use([{ ...good, strokes: [{ ...written(), shape }] }]).length, 1);
	});
	it('a shape kind from the future does not break the page', () => {
		const shape = { type: 'hexagon', isClosed: true, handles: [{ id: 'h', x: 150, y: 100, role: 'corner' }] };
		assert.equal(use([{ ...good, strokes: [{ ...written(), shape }] }]).length, 1);
	});
	it('a strip far outside the page needs no canvas and hides nothing', () => {
		const r = taped(use([{ ...good, points: [{ x: 5e5, y: 5e5 }, { x: 6e5, y: 5e5 }] }]), { tool: 'pen' });
		assert.equal(strips(r).length, 0);
		r.drag([[100, 100], [200, 100]]);
		assert.equal(r.strokes.length, 1);
	});
	for (const eraserMode of ['precision', 'stroke'] as const) {
		it(`writing with a point absurdly far away does not freeze the eraser (${eraserMode})`, () => {
			const far = { ...written(), points: [{ x: 200, y: 100, pressure: 0.5, time: 0 }, { x: 1e12, y: 100, pressure: 0.5, time: 1 }] };
			const tapes = load([{ ...good, strokes: [far] }, { ...good, id: 'other', points: [{ x: 100, y: 300 }, { x: 300, y: 300 }] }]).tapes!;
			// Counts the work instead of waiting for it: every step along the line reads the pressure
			let work = 0;
			for (const s of tapes[0]!.strokes) for (const p of s.points) {
				Object.defineProperty(p, 'pressure', { get: () => { if (++work > 1e6) throw new Error('more than a million steps'); return 0.5; } });
			}
			taped(tapes, { tool: 'eraser', style: { eraserMode } }).tap([200, 100]);
			assert.ok(work <= 1e6);
		});
	}
	it('two thousand strips load and answer a tap quickly', () => {
		const many = Array.from({ length: 2000 }, (_, i) => ({ ...good, id: `t${i}`, points: [{ x: 100, y: (i % 50) * 20 }, { x: 300, y: (i % 50) * 20 }] }));
		const t0 = process.hrtime.bigint();
		const tapes = sanitizeTapes(many);
		const r = taped(tapes, { tool: 'lasso' });
		r.tap([200, 100]);
		assert.equal(r.openTapes.size, 1);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 8000);
	});
	it('a strip of 100 000 points loads and is tapped quickly', () => {
		const points = Array.from({ length: 100_000 }, (_, i) => ({ x: 100 + (i % 200), y: 100 + (i % 7) }));
		const t0 = process.hrtime.bigint();
		const r = taped(load([{ ...good, points }]).tapes!, { tool: 'lasso' });
		r.tap([200, 100]);
		assert.equal(covered(r, 'ok'), false);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 8000);
	});
	it('saving and loading keeps strip, order and writing', () => {
		const tapes = [strip('a', 100, { strokes: [written(), rectShape(150, 90, 250, 110)] }), strip('b', 300, { color: '#BFDDF5' })];
		const back = load(tapes).tapes!;
		assert.deepEqual(back.map((t) => [t.id, t.color, t.width, t.points]), tapes.map((t) => [t.id, t.color, t.width, t.points]));
		assert.deepEqual(back[0]!.strokes.map((s) => [s.id, s.points, s.shape?.type]), tapes[0]!.strokes.map((s) => [s.id, s.points, s.shape?.type]));
	});
	it('a notebook from before study tape gets no new field when opened and saved', () => {
		const engine = new NotebookEngine();
		assert.equal('tapes' in NotebookEngine.deserialize(engine.serialize()).pages[0]!, false);
	});
	it('a bend is measured by the strip, not by the rectangle around it', () => {
		const [t] = load([{ ...good, points: [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 300 }] }]).tapes!;
		assert.deepEqual(tapeBox(t!), { minX: 80, minY: 80, maxX: 320, maxY: 320 });
		const r = taped([t!], { tool: 'pen' });
		r.drag([[120, 250], [200, 250]]);
		assert.equal(r.strokes.length, 1);
	});
});

// ---------------------------------------------------------------- settings

describe('tape: colours and sizes in the settings', () => {
	const settings = (over: object = {}) => ({ ...DEFAULT_SETTINGS, ...over }) as BetterNotebookSettings;
	it('picking, adding and removing tape colours never changes the pen colours', () => {
		const s = settings();
		const pen = JSON.stringify([s.customColors, s.defaultColor]);
		addTapeColor(s, '#123456');
		removeTapeColor(s, YELLOW);
		assert.equal(JSON.stringify([s.customColors, s.defaultColor]), pen);
		assert.deepEqual(tapeColorsOf(s), ['#F8C8DC', '#BFDDF5', '#C5EBD0', '#DCCEF5', '#FBD3B6', '#123456']);
	});
	it('removing a colour that is not in the list changes nothing', () => {
		const s = settings();
		removeTapeColor(s, '#000000');
		assert.deepEqual([tapeColorsOf(s).length, tapeStyleOf(s).color], [6, YELLOW]);
	});
	it('a colour added without "#" is stored with it', () => {
		const s = settings();
		addTapeColor(s, 'ABCDEF');
		assert.equal(tapeStyleOf(s).color, '#ABCDEF');
	});
	it('changing the first size leaves the second and the chosen one', () => {
		const s = settings({ tapeWidthSlots: [28, 48], tapeActiveSlotIndex: 1 });
		setTapeWidth(s, 0, 15);
		assert.deepEqual(tapeWidthsOf(s), [15, 48]);
		assert.equal(tapeStyleOf(s).width, 48);
	});
	it('setting a size works when the stored sizes are missing', () => {
		const s = settings({ tapeWidthSlots: undefined });
		setTapeWidth(s, 1, 90);
		assert.deepEqual(tapeWidthsOf(s), [DEFAULT_SETTINGS.tapeWidthSlots[0], 90]);
	});
	for (const [name, tapeWidthSlots] of [['negative', [-5, -5]], ['zero', [0, 0]], ['text', ['x', 'y']], ['null inside', [null, null]]] as [string, unknown][]) {
		it(`damaged sizes (${name}) still give a strip one can see`, () => {
			const { width } = tapeStyleOf(settings({ tapeWidthSlots }));
			assert.ok(typeof width === 'number' && width > 0, String(width));
		});
	}
	it('damaged colours in the settings still give a strip that hides', () => {
		const { color } = tapeStyleOf(settings({ tapeColor: 'transparent' }));
		assert.match(color, /^#[0-9a-f]{6}$/i);
	});
	it('the dot on the size button grows with the width and stays inside the button', () => {
		assert.ok(tapeDotSize(10) < tapeDotSize(40));
		assert.ok(tapeDotSize(1e6) <= 18 && tapeDotSize(0) >= 4);
	});
});

// ---------------------------------------------------------------- memory and listeners

describe('tape: hiding and closing a page', () => {
	it('a hidden page keeps no strip canvases and comes back as it was', () => {
		const r = taped([strip('a'), strip('b', 300)], {}, ['b']);
		const old = strips(r);
		r.pc.setVisibility(false);
		assert.equal(strips(r).length, 0);
		assert.ok(old.every((c) => c.width === 0 && c.height === 0), 'their pixels are freed');
		r.pc.setVisibility(true);
		assert.deepEqual(strips(r).filter((s) => s.hasClass('is-open')).map((s) => s.getAttribute('data-tape-id')), ['b']);
		assert.equal(strips(r).length, 2);
	});
	it('a page scrolled out of view does not allocate strips when it changes', () => {
		const r = taped([strip('a')]);
		r.pc.setVisibility(false);
		r.pc.refresh();
		assert.equal(strips(r).length, 0);
		assert.ok(allButton(r), 'the button stays');
	});
	it('closing the page in the middle of a press on a strip leaves no listener, timer effect or change', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		r.down([200, 100], TOUCH);
		r.destroy();
		assert.equal(r.win.listenerCount(), 0);
		r.win.wait(2000);
		assert.equal(r.openTapes.size, 0);
		assert.equal(r.steps(), 0);
	});
	it('after many taps no listener is left over', () => {
		const r = taped([strip('a')]);
		const before = r.win.listenerCount();
		for (let i = 0; i < 20; i++) { r.tap([200, 100], TOUCH); r.win.wait(100); }
		assert.equal(r.win.listenerCount(), before);
	});
	it('a drag that is no tap leaves no listener either', () => {
		const r = taped([strip('a')]);
		const before = r.win.listenerCount();
		r.drag([[150, 100], [250, 100]]);
		r.down([200, 100], TOUCH);
		r.cancel([200, 100], TOUCH);
		assert.equal(r.win.listenerCount(), before);
	});
	it('strips are not built again for changes that do not concern them', () => {
		const r = taped([strip('a')], { tool: 'pen' });
		const el = strips(r)[0]!;
		const calls = el.calls.length;
		r.drag([[150, 500], [250, 500]]);
		r.undo();
		assert.equal(strips(r)[0], el);
		assert.equal(el.calls.length, calls);
	});
	it('a page built again (reload) shows open strips open, because the view remembers them', () => {
		const r = taped([strip('a')]);
		r.tap([200, 100], TOUCH);
		const open = r.openTapes;
		r.destroy();
		const again = pageRig({ page: { tapes: [strip('a')] }, events: { openTapes: open } });
		assert.ok(strips(again)[0]!.hasClass('is-open'));
	});
	it('a closed page takes strips, button and bar with it', () => {
		const r = taped([strip('a')]);
		r.contextMenu([200, 100]);
		r.destroy();
		assert.deepEqual([strips(r).length, allButton(r), bar(r)], [0, undefined, undefined]);
	});
	it('zooming draws the strips at the new resolution', () => {
		const r = taped([strip('a')]);
		const before = strips(r)[0]!.width;
		r.pc.setZoom(2);
		assert.ok(strips(r)[0]!.width > before);
		assert.equal(strips(r)[0]!.style.width, '240px');
	});
	it('no notice about shapes appears for an ordinary strip', () => {
		const r = pageRig({ tool: 'tape' });
		Notice.shown.length = 0;
		r.drag([[100, 200], [300, 200]]);
		assert.deepEqual(Notice.shown, []);
	});
});

// ---------------------------------------------------------------- what the final review found

describe('tape: starting on something that can be moved', () => {
	for (const device of ['pen', 'mouse', 'touch'] as const) {
		it(`a strip that starts on an unlocked picture covers it (${device})`, () => {
			const r = pageRig({ tool: 'tape', page: { images: [picture(150, 60, 100, 80, { id: 'pic' })] } });
			r.drag([[170, 100], [230, 100], [300, 100]], { device });
			assert.equal(r.page.tapes?.length, 1);
			assert.deepEqual([r.page.images![0]!.x, r.page.images![0]!.y], [150, 60]);
		});
	}
	for (const device of ['mouse', 'touch'] as const) {
		it(`a strip that starts inside an unlocked shape covers it (${device})`, () => {
			const r = pageRig({ tool: 'tape', page: { strokes: [rectShape(50, 50, 400, 300)] } });
			r.drag([[100, 150], [200, 150], [300, 150]], { device });
			assert.equal(r.page.tapes?.length, 1);
			assert.equal(handles(r), 0);
		});
	}
	it('a finger on a picture makes no strip in stylus-only mode', () => {
		const r = pageRig({ tool: 'tape', stylusOnly: true, page: { images: [picture(150, 60, 100, 80)] } });
		r.drag([[170, 100], [300, 100]], { device: 'touch' });
		assert.equal(r.page.tapes?.length ?? 0, 0);
	});
});
