import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Notice } from 'obsidian';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawStroke } from '../src/engine/stroke-renderer';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { drawPdfPage } from '../src/export/notebook-export';
import { DEFAULT_LASSO_FILTER } from '../src/types';
import type { LassoFilterSettings, NotebookPage, Stroke, StrokeStyle } from '../src/types';
import { dispatch, ink, near, PageRig, pageRig, picture, PressOptions, rectShape, RigElement, RigOptions, XY } from './helpers/page-rig';
import { Call, recordingContext } from './helpers/recording-context';

// ---- What lands on a canvas -------------------------------------------------

interface Cmd { op: string; args: number[] }
/** A Path2D that remembers its commands, so tests can look at the drawn line. */
class LoggedPath {
	ops: Cmd[] = [];
	moveTo(...args: number[]): void { this.ops.push({ op: 'moveTo', args }); }
	lineTo(...args: number[]): void { this.ops.push({ op: 'lineTo', args }); }
	quadraticCurveTo(...args: number[]): void { this.ops.push({ op: 'quadraticCurveTo', args }); }
	arc(...args: number[]): void { this.ops.push({ op: 'arc', args }); }
	closePath(): void { this.ops.push({ op: 'closePath', args: [] }); }
}
(globalThis as { Path2D?: unknown }).Path2D = LoggedPath;

interface Mark { kind: 'stroke' | 'fill'; path: unknown; ops: Cmd[]; color: unknown; alpha: number; blend: unknown; width: number; dash: number[]; at: number }
const PATH_OPS = ['moveTo', 'lineTo', 'quadraticCurveTo', 'arc', 'ellipse', 'closePath'];

/** Every line and area painted, in order, with the style it had. */
function marks(calls: Call[]): Mark[] {
	const out: Mark[] = [];
	let dash: number[] = [];
	let own: Cmd[] = [];
	calls.forEach((c, at) => {
		if (c.op === 'setLineDash') dash = c.args[0] as number[];
		else if (c.op === 'beginPath') own = [];
		else if (PATH_OPS.includes(c.op)) own.push({ op: c.op, args: c.args as number[] });
		else if (c.op === 'stroke' || c.op === 'fill') {
			const path = c.args[0] instanceof LoggedPath ? c.args[0] : null;
			out.push({
				kind: c.op, path, ops: path ? path.ops : own, color: c.op === 'fill' ? c.fillStyle : c.strokeStyle,
				alpha: c.globalAlpha as number, blend: c.globalCompositeOperation, width: c.lineWidth as number, dash, at,
			});
		}
	});
	return out;
}

/** Box around everything a painted mark covers, without the line width. */
function reach(ops: Cmd[]) {
	const xs: number[] = [];
	const ys: number[] = [];
	for (const { op, args } of ops) {
		if (op === 'arc') { xs.push(args[0]! - args[2]!, args[0]! + args[2]!); ys.push(args[1]! - args[2]!, args[1]! + args[2]!); }
		else for (let i = 0; i + 1 < args.length; i += 2) { xs.push(args[i]!); ys.push(args[i + 1]!); }
	}
	return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

type Rig = PageRig;
let open: Rig[] = [];
afterEach(() => { open.forEach((r) => r.destroy()); open = []; });

/** A blank page with the pen in hand; wiped logs. */
function rigOf(o: RigOptions = {}): Rig {
	const r = pageRig({ ...o, page: { background: 'blank', ...o.page } });
	open.push(r);
	Notice.shown.length = 0;
	r.canvas.calls.length = 0;
	return r;
}
const onPage = (r: Rig) => marks(r.canvas.calls);
const liveEl = (r: Rig) => r.find('betternotebook-live-canvas')[0] as RigElement | undefined;
const onLive = (r: Rig) => marks(liveEl(r)?.calls ?? []);
const wipe = (r: Rig) => { r.canvas.calls.length = 0; const l = liveEl(r); if (l) l.calls.length = 0; };
/** Everything painted anew, as after scrolling back to the page. */
function repaint(r: Rig): Mark[] {
	wipe(r);
	r.pc.redrawAll();
	r.win.frame();
	return onPage(r);
}
const xy = (s: Stroke): XY[] => s.points.map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);
const role = (s: Stroke | undefined, name: string) => s?.shape?.handles.find((h) => h.role === name);

/** Points along the corners, `n` per leg. */
function along(corners: XY[], n = 12): XY[] {
	const out: XY[] = [corners[0]!];
	for (let i = 1; i < corners.length; i++) {
		const [a, b] = [corners[i - 1]!, corners[i]!];
		for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
	}
	return out;
}
function round(cx: number, cy: number, rx: number, ry = rx, from = 0, turn = 1, n = 40): XY[] {
	return Array.from({ length: n + 1 }, (_, i) => {
		const a = from + (i / n) * turn * Math.PI * 2;
		return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as XY;
	});
}
/** Pen down and through the points; it stays on the page. */
function trace(r: Rig, pts: XY[], p: PressOptions = {}) {
	r.down(pts[0]!, p);
	for (const q of pts.slice(1)) { r.win.now += 8; r.move(q, p); }
}
/** Draws, keeps the pen still for `ms`, lifts. */
function hold(r: Rig, pts: XY[], ms = 600, p: PressOptions = {}): Stroke {
	trace(r, pts, p);
	r.win.wait(ms);
	r.up(pts.at(-1)!, p);
	return r.strokes.at(-1)!;
}
const LINE: XY[] = [[100, 100], [300, 100]];
/** A stored line with a style of its own. */
const lineWith = (style: Partial<StrokeStyle>): Stroke => { const s = ink(LINE); Object.assign(s.style, style); return s; };

// -----------------------------------------------------------------------------

/** The highlighter in hand: 4 px in the toolbar make a 22 px band. */
const hl = (o: RigOptions = {}): Rig => rigOf({ ...o, tool: 'highlighter', style: { color: '#ffe066', width: 4, ...o.style } });
const band = (line: XY[], over: Partial<Stroke> = {}, style: Partial<StrokeStyle> = {}): Stroke => {
	const s = ink(line, over);
	Object.assign(s.style, { tool: 'highlighter', color: '#ffe066', width: 22 }, style);
	return s;
};
const isBand = (m: Mark) => m.blend === 'multiply';
const BOX: XY[] = [[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]];
const corners = (s: Stroke) => s.shape!.handles.filter((h) => h.role === 'corner');
const blur = (r: Rig) => r.win.listeners.run({ type: 'blur' } as never, false);

describe('highlighter: marking', () => {
	for (const device of ['pen', 'mouse', 'touch'] as const) {
		it(`the ${device} leaves one band from start to end`, () => {
			const r = hl();
			r.drag(LINE, { device });
			assert.equal(r.strokes.length, 1);
			assert.equal(r.strokes[0]!.style.tool, 'highlighter');
			assert.deepEqual([xy(r.strokes[0]!)[0], xy(r.strokes[0]!).at(-1)], LINE);
		});
	}
	it('a tap leaves a round spot as wide as the band', () => {
		const r = hl();
		r.tap([200, 200]);
		const [spot] = onPage(r);
		assert.deepEqual([spot!.kind, spot!.ops[0]!.args.slice(0, 3), spot!.blend], ['fill', [200, 200, 11], 'multiply']);
	});
	it('going over several lines without lifting is one marking', () => {
		const r = hl();
		r.drag([[100, 100], [300, 100], [300, 134], [100, 134], [100, 168], [300, 168]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 1);
	});
	it('a band drawn over the edge of the page stays one marking', () => {
		const r = hl();
		r.drag([[700, 200], [900, 200]]);
		assert.equal(r.strokes.length, 1);
		assert.ok(onPage(r).length > 0);
	});
	it('stylus-only: the finger marks nothing, the pen does', () => {
		const r = hl({ stylusOnly: true });
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes.length, 0);
		r.drag(LINE);
		assert.equal(r.strokes.length, 1);
	});
	it('a palm and a pinch leave no marking', () => {
		const palm = hl();
		palm.log.ignored.add(3);
		palm.drag(LINE, { device: 'touch', id: 3 });
		const pinch = hl();
		pinch.log.gesture = true;
		pinch.drag(LINE, { device: 'touch' });
		assert.deepEqual([palm.strokes.length, pinch.strokes.length], [0, 0]);
	});
	it('marking across a shape with the pen leaves the shape where it is', () => {
		const shape = rectShape(150, 80, 250, 160);
		const r = hl({ page: { strokes: [shape] } });
		r.drag([[100, 120], [300, 120]]);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.strokes[0], shape);
	});
	it('all in-between samples of a fast move are part of the band', () => {
		const r = hl();
		r.down([100, 100]);
		const between = [[150, 110], [200, 90]].map(([clientX, clientY]) => ({ clientX, clientY, pressure: 0.5, timeStamp: 1 }));
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 200, clientY: 90, getCoalescedEvents: () => between });
		r.up([200, 90]);
		assert.deepEqual(xy(r.strokes[0]!), [[100, 100], [150, 110], [200, 90]]);
	});
	it('on an imported PDF slide (own page size) the band reaches the far edge', () => {
		const r = hl({ page: { size: { width: 1600, height: 900 } } });
		wipe(r);
		r.drag([[1300, 880], [1590, 880]]);
		const [x, , w] = r.canvas.calls.find((c) => c.op === 'rect')!.args as number[];
		assert.ok(x! + w! >= r.canvas.width - 1);
		assert.equal(onPage(r).length, 1);
	});
	it('marking a copied page leaves the original page alone', () => {
		const r = hl();
		r.drag(LINE);
		const copy = r.engine.duplicatePage(r.page.id)!;
		assert.equal(copy.strokes[0]!.style.tool, 'highlighter');
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		assert.deepEqual([r.strokes.length, copy.strokes.length], [2, 1]);
	});
	it('changing to the pen and back keeps each stroke what it was', () => {
		const r = hl();
		r.drag(LINE);
		r.tool('pen');
		r.drag(LINE);
		r.tool('highlighter');
		r.drag(LINE);
		assert.deepEqual(r.strokes.map((s) => [s.style.tool, s.style.width]), [['highlighter', 22], ['pen', 4], ['highlighter', 22]]);
	});
	it('a marking of thousands of points is finished without a pause', () => {
		const r = hl();
		const t0 = process.hrtime.bigint();
		r.down([100, 300]);
		for (let i = 1; i <= 5000; i++) r.move([100 + (i % 500), 300 + (i % 7) * 5]);
		r.up([100, 300]);
		assert.ok(r.strokes[0]!.points.length > 4900);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 3000);
	});
	it('the pen side button and the right mouse button can hold the highlighter; afterwards the pen writes again', () => {
		const pen = rigOf({ ink: { penBarrelAction: 'highlighter' } });
		pen.drag(LINE, { button: 2, buttons: 3 });
		pen.drag([[100, 300], [300, 300]]);
		assert.deepEqual(pen.strokes.map((s) => s.style.tool), ['highlighter', 'pen']);
		const mouse = rigOf({ ink: { mouseRightAction: 'highlighter' } });
		mouse.drag(LINE, { device: 'mouse', button: 2, buttons: 2 });
		mouse.drag([[100, 300], [300, 300]], { device: 'mouse' });
		assert.deepEqual(mouse.strokes.map((s) => s.style.tool), ['highlighter', 'pen']);
	});
	it('after the held highlighter a tool chosen from the toolbar stays chosen', () => {
		const r = rigOf({ ink: { penBarrelAction: 'highlighter' }, page: { strokes: [ink([[400, 400], [420, 400]]), ink([[400, 600], [420, 600]])] } });
		r.drag(LINE, { button: 2, buttons: 3 });
		r.tool('eraser', { eraserMode: 'stroke' });
		r.tap([410, 400]);
		r.tap([410, 600]);
		assert.deepEqual(r.strokes.map((s) => s.style.tool), ['highlighter']);
	});
	it('the held highlighter opens no menu when the button is let go', () => {
		const r = rigOf({ ink: { mouseRightAction: 'highlighter' } });
		r.drag(LINE, { device: 'mouse', button: 2, buttons: 2 });
		assert.ok(r.contextMenu([300, 100]).defaultPrevented);
		assert.equal(r.log.radial.length, 0);
	});
	it('the held highlighter is put away also when its stroke is interrupted', () => {
		for (const stop of ['blur', 'cancel', 'pinch']) {
			const r = rigOf({ ink: { penBarrelAction: 'highlighter' } });
			trace(r, LINE, { button: 2, buttons: 3 });
			if (stop === 'blur') blur(r);
			else if (stop === 'cancel') r.cancel([300, 100]);
			else r.pc.cancelCurrentStroke();
			r.drag([[100, 300], [300, 300]], { id: 2 });
			assert.equal(r.strokes.at(-1)!.style.tool, 'pen', stop);
		}
	});
	it('a held highlighter over a shape shows the menu of the shape instead of marking', () => {
		const r = rigOf({ ink: { mouseRightAction: 'highlighter' }, page: { strokes: [rectShape(100, 100, 300, 300)] } });
		r.drag([[150, 150], [250, 250]], { device: 'mouse', button: 2, buttons: 2 });
		assert.equal(r.strokes.length, 1);
	});
	it('the eraser end works with the highlighter in hand', () => {
		const r = hl({ page: { strokes: [band([[190, 100], [210, 100]])] } });
		r.drag([[170, 100], [230, 100]], { button: 5, buttons: 32 });
		assert.equal(r.strokes.length, 0);
		r.drag(LINE);
		assert.equal(r.strokes[0]!.style.tool, 'highlighter');
	});
});

describe('highlighter: width', () => {
	for (const [chosen, wide] of [[0.5, 18], [1.8, 18], [4, 22], [10, 55]] as const) {
		it(`toolbar width ${chosen} gives a band of ${wide} px`, () => {
			const r = hl({ style: { width: chosen } });
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, wide);
			assert.equal(onPage(r)[0]!.width, wide);
		});
	}
	for (const [zoom, wide] of [[0.25, 88], [0.5, 44], [2, 11], [4, 5.5]] as const) {
		it(`at ${zoom * 100} % zoom the band covers ${wide} px of the page, so it looks the same on screen`, () => {
			const r = hl({ zoom });
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, wide);
		});
	}
	it('the least width holds on screen too: a thin setting at 200 % is 9 px on the page', () => {
		const r = hl({ zoom: 2, style: { width: 1 } });
		r.drag(LINE);
		assert.equal(r.strokes[0]!.style.width, 9);
	});
	it('without zoom-adaptive width the band is the same at every zoom', () => {
		for (const zoom of [0.4, 3]) {
			const r = hl({ zoom });
			r.pc.setZoomAdaptive(false);
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, 22);
		}
	});
	it('pressing harder does not change the band: it is even', () => {
		const r = hl({ ink: { pressureSensitivity: 4 } });
		r.down([100, 100], { pressure: 0.1 });
		for (let i = 1; i <= 10; i++) r.move([100 + i * 20, 100], { pressure: i / 10 });
		r.up([300, 100]);
		const [m] = onPage(r);
		assert.deepEqual([m!.kind, m!.width], ['stroke', 22]);
		assert.equal(r.strokes[0]!.style.pressureSensitivity, undefined);
	});
	it('the pen width stays untouched by the highlighter factor', () => {
		const r = hl();
		r.drag(LINE);
		r.tool('pen');
		r.drag(LINE);
		assert.equal(r.strokes[1]!.style.width, 4);
	});
	it('a new width leaves earlier bands as they are', () => {
		const r = hl();
		r.drag(LINE);
		r.style({ width: 10 });
		r.drag([[100, 300], [300, 300]]);
		assert.deepEqual(repaint(r).map((m) => m.width), [22, 55]);
	});
	it('the remembered area holds the whole band, so its edges are redrawn too', () => {
		const r = hl({ style: { width: 10 } });
		r.drag(LINE);
		const { bbox } = r.strokes[0]!;
		assert.ok(bbox!.minY <= 100 - 27.5 && bbox!.maxY >= 127.5 && bbox!.minX <= 72.5 && bbox!.maxX >= 327.5);
	});
	it('the preview is as wide as the finished band', () => {
		const r = hl({ zoom: 0.5 });
		trace(r, LINE);
		r.win.frame();
		assert.equal(onLive(r).at(-1)!.width, 44);
		r.up([300, 100]);
		assert.equal(onPage(r)[0]!.width, 44);
	});
	it('smoothing works for the highlighter too and ends where it was lifted', () => {
		const r = hl({ ink: { smoothing: 0.7 } });
		const shaky = Array.from({ length: 41 }, (_, i) => [100 + i * 5, 200 + (i % 2 ? 4 : -4)] as XY);
		trace(r, shaky);
		r.up([300, 196]);
		const s = r.strokes[0]!;
		assert.ok(s.points.slice(8, -1).every((p) => Math.abs(p.y - 200) < 3));
		assert.deepEqual(xy(s).at(-1), [300, 196]);
	});
});

describe('highlighter: colour, opacity and blending', () => {
	it('the band has the chosen colour in preview, on the page and in the file', () => {
		const r = hl({ style: { color: '#8ce99a' } });
		trace(r, LINE);
		r.win.frame();
		r.up([300, 100]);
		assert.deepEqual([onLive(r).at(-1)!.color, onPage(r)[0]!.color, r.strokes[0]!.style.color], ['#8ce99a', '#8ce99a', '#8ce99a']);
	});
	it('it darkens what lies below instead of covering it', () => {
		const r = hl();
		r.drag(LINE);
		assert.equal(onPage(r)[0]!.blend, 'multiply');
	});
	it('even at 100 % one can read through it', () => {
		const r = hl();
		r.drag(LINE);
		const { alpha } = onPage(r)[0]!;
		assert.ok(alpha > 0.4 && alpha < 0.7);
	});
	it('75 % and 50 % are lighter in proportion', () => {
		const at = (opacity: number) => { const r = hl({ style: { opacity } }); r.drag(LINE); return onPage(r)[0]!.alpha; };
		const full = at(1);
		assert.ok(near(at(0.75) / full, 0.75, 1e-9) && near(at(0.5) / full, 0.5, 1e-9));
	});
	it('the opacity is kept with each band', () => {
		const r = hl({ style: { opacity: 0.5 } });
		r.drag(LINE);
		r.style({ opacity: 1 });
		r.drag([[100, 300], [300, 300]]);
		const [a, b] = repaint(r);
		assert.ok(a!.alpha < b!.alpha);
	});
	it('a band without stored opacity (old notebooks) is a full one', () => {
		const r = rigOf({ page: { strokes: [band(LINE, {}, { opacity: undefined }), band(LINE, {}, { opacity: 1 })] } });
		const [old, now] = repaint(r);
		assert.equal(old!.alpha, now!.alpha);
	});
	it('the preview is as strong as the finished band and blended by the stylesheet', () => {
		const r = hl({ style: { opacity: 0.75 } });
		trace(r, LINE);
		r.win.frame();
		const live = onLive(r).at(-1)!;
		assert.equal(live.blend, 'source-over', 'the layer of its own is empty below: multiply would do nothing there');
		assert.ok(liveEl(r)!.classes.has('is-highlighter'));
		r.up([300, 100]);
		assert.equal(onPage(r)[0]!.alpha, live.alpha);
	});
	it('the stylesheet multiplies that layer', () => {
		const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
		assert.match(css, /\.betternotebook-live-canvas\.is-highlighter\s*\{[^}]*mix-blend-mode:\s*multiply/);
	});
	it('after the highlighter, the preview of the pen is not multiplied', () => {
		const r = hl();
		r.drag(LINE);
		assert.ok(!liveEl(r)!.classes.has('is-highlighter'));
		r.tool('pen');
		trace(r, LINE);
		r.win.frame();
		assert.ok(!liveEl(r)!.classes.has('is-highlighter'));
		r.up([300, 100]);
	});
	it('rubbing over the same place in one go does not get darker', () => {
		const r = hl();
		r.drag([[100, 100], [300, 100], [100, 100], [300, 100], [100, 100]]);
		const painted = onPage(r);
		assert.equal(painted.length, 1, 'one line painted once');
		assert.equal(painted[0]!.ops.filter((o) => o.op === 'moveTo').length, 1);
	});
	it('the preview does not darken from frame to frame: each one starts from a clean layer', () => {
		const r = hl();
		r.down([100, 100]);
		for (let i = 1; i <= 5; i++) { r.move([100 + i * 20, 100]); r.win.frame(); }
		const calls = liveEl(r)!.calls;
		const paints = calls.flatMap((c, i) => (c.op === 'stroke' || c.op === 'fill' ? [i] : []));
		assert.equal(paints.length, 6);
		for (let i = 1; i < paints.length; i++) assert.ok(calls.slice(paints[i - 1]!, paints[i]!).some((c) => c.op === 'clearRect'));
		r.up([200, 100]);
	});
	it('the wiped area of each frame holds the whole band of the last', () => {
		const r = hl({ style: { width: 10 } });
		trace(r, LINE);
		r.win.frame();
		wipe(r);
		r.up([300, 100]);
		const [x, y, w, h] = liveEl(r)!.calls.find((c) => c.op === 'clearRect')!.args as number[];
		assert.ok(x! <= 72.5 && y! <= 72.5 && x! + w! >= 327.5 && y! + h! >= 127.5);
	});
	it('at 200 % the wiped area is measured in the finer pixels', () => {
		const r = hl({ zoom: 2, style: { width: 10 } });
		trace(r, LINE);
		r.win.frame();
		wipe(r);
		r.up([300, 100]);
		const [x, y, w, h] = liveEl(r)!.calls.find((c) => c.op === 'clearRect')!.args as number[];
		assert.ok(x! <= 200 - 27.5 && x! + w! >= 627.5 && y! <= 172.5 && y! + h! >= 227.5);
	});
	it('two crossing bands are two layers, like with a real marker', () => {
		const r = hl();
		r.drag(LINE);
		r.drag([[200, 50], [200, 150]]);
		assert.equal(repaint(r).filter(isBand).length, 2);
	});
	it('colour and opacity picked during a band count from the next one on', () => {
		const r = hl();
		trace(r, LINE);
		r.style({ color: '#ff0000', opacity: 0.5 });
		r.up([300, 100]);
		assert.deepEqual([r.strokes[0]!.style.color, r.strokes[0]!.style.opacity], ['#ffe066', 1]);
	});
});

describe('highlighter: under the ink', () => {
	const INK = '#112233';
	const written = (): Stroke => lineWith({ color: INK });
	it('marking written words puts the band below the ink, although it came later', () => {
		const r = hl({ page: { strokes: [written()] } });
		r.drag(LINE);
		assert.deepEqual(onPage(r).map((m) => m.color), ['#ffe066', INK]);
		assert.deepEqual(repaint(r).map((m) => m.color), ['#ffe066', INK]);
	});
	it('the ink over a fresh band is painted normally, not multiplied', () => {
		const r = hl({ page: { strokes: [written()] } });
		r.drag(LINE);
		const top = onPage(r).at(-1)!;
		assert.deepEqual([top.blend, top.alpha], ['source-over', 1]);
	});
	it('words written on a band lie over it', () => {
		const r = hl();
		r.drag(LINE);
		r.tool('pen', { color: INK });
		r.drag(LINE);
		assert.deepEqual(repaint(r).map((m) => m.color), ['#ffe066', INK]);
	});
	it('any mix of the two is always painted bands first, each kind in its order', () => {
		const strokes = [written(), band(LINE, {}, { color: '#aaaaa1' }), lineWith({ color: '#445566' }), band(LINE, {}, { color: '#aaaaa2' })];
		const r = rigOf({ page: { strokes } });
		assert.deepEqual(repaint(r).map((m) => m.color), ['#aaaaa1', '#aaaaa2', INK, '#445566']);
		assert.deepEqual(r.strokes, strokes, 'the order in the notebook stays that of writing');
	});
	it('drawn shapes also lie over the band', () => {
		const r = hl({ page: { strokes: [{ ...rectShape(150, 80, 250, 120), isLocked: true }] } });
		r.drag(LINE);
		assert.deepEqual(onPage(r).map(isBand), [true, false]);
	});
	it('a finished band repaints its surroundings on clean paper, so nothing is multiplied twice', () => {
		const r = hl();
		r.drag(LINE);
		wipe(r);
		r.drag([[100, 110], [300, 110]]);
		const { calls } = r.canvas;
		const paper = calls.findIndex((c) => c.op === 'fillRect' && c.fillStyle === '#ffffff');
		assert.ok(paper >= 0 && paper < onPage(r)[0]!.at);
		assert.equal(onPage(r).length, 2, 'each band once');
	});
	it('only the surroundings are repainted, not far-away lines', () => {
		const r = hl({ page: { strokes: [lineWith({ color: INK }), ink([[100, 900], [300, 900]])] } });
		wipe(r);
		r.drag(LINE);
		assert.equal(onPage(r).length, 2);
		const [x, y, w, h] = r.canvas.calls.find((c) => c.op === 'rect')!.args as number[];
		assert.ok(x! <= 89 && x! + w! >= 311 && y! <= 89 && y! + h! >= 111, 'holds the band');
		assert.ok(h! < 200 && w! < 400, 'and little else');
	});
	it('the band is not cut off where it touches the border of the page', () => {
		const r = hl();
		wipe(r);
		r.drag([[0, 5], [793, 5]]);
		const [x, y, w] = r.canvas.calls.find((c) => c.op === 'rect')!.args as number[];
		assert.deepEqual([x, y, w], [0, 0, 794]);
	});
	it('on a full page only one region is painted, whatever the number of strokes', () => {
		const strokes = Array.from({ length: 2000 }, (_, i) => ink([[10, 300 + (i % 700)], [60, 300 + (i % 700)]]));
		const r = hl({ page: { strokes } });
		wipe(r);
		r.drag([[300, 50], [500, 50]]);
		assert.equal(onPage(r).length, 1);
	});
	it('it marks a picture that is behind the ink and lies under one in front', () => {
		for (const layer of [undefined, 'front'] as const) {
			const r = hl({ page: { images: [picture(150, 50, 100, 100, { layer, isLocked: true })] } });
			wipe(r);
			r.drag(LINE);
			const image = r.canvas.calls.findIndex((c) => c.op === 'drawImage');
			const mark = onPage(r)[0]!.at;
			assert.ok(layer === 'front' ? image > mark : image >= 0 && image < mark, String(layer));
		}
	});
	it('a picture painted after a band is not multiplied', () => {
		const r = hl({ page: { images: [picture(150, 50, 100, 100, { layer: 'front', isLocked: true })] } });
		r.drag(LINE);
		let depth = 0;
		const { calls } = r.canvas;
		const mark = onPage(r).at(-1)!.at;
		const image = calls.findIndex((c, i) => i > mark && c.op === 'drawImage');
		for (const c of calls.slice(mark, image)) depth += c.op === 'save' ? 1 : c.op === 'restore' ? -1 : 0;
		assert.ok(image > mark && depth < 0, 'the state of the band is taken back first');
	});
	it('the paper lines stay below the band', () => {
		const r = hl({ page: { background: 'ruled' } });
		wipe(r);
		r.drag([[100, 94], [300, 94]]);
		const seen = onPage(r).map((m) => m.color);
		assert.ok(seen.indexOf('#e2e8f0') >= 0 && seen.indexOf('#e2e8f0') < seen.indexOf('#ffe066'));
	});
	it('page previews show the band under the ink and multiplied', () => {
		const page = { ...rigOf().page, strokes: [written(), band(LINE)] } as NotebookPage;
		const rec = recordingContext();
		drawWholePage(rec.ctx, page, 0.07, () => null, true);
		assert.deepEqual(marks(rec.calls).map((m) => [m.color, m.blend]), [['#ffe066', 'multiply'], [INK, 'source-over']]);
	});
	it('PDF export: same order, colour, width and strength as on the page', () => {
		const r = hl({ page: { strokes: [written()] } });
		r.drag(LINE);
		const rec = recordingContext();
		drawPdfPage(Object.assign(rec.ctx, { width: 794, height: 1123 }) as never, r.page, [], false);
		const look = (m: Mark) => [m.color, m.width, m.alpha, m.blend, JSON.stringify(m.ops)];
		assert.deepEqual(marks(rec.calls).map(look), repaint(r).map(look));
	});
	it('erasing the ink keeps the band under it in place and painted', () => {
		const r = rigOf({ page: { strokes: [band(LINE, { isLocked: true }), written()] } });
		repaint(r);
		r.tool('eraser', { eraserMode: 'stroke' });
		wipe(r);
		r.drag([[200, 95], [200, 105]]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(onPage(r).map((m) => m.color), ['#ffe066']);
	});
});

describe('highlighter: dashed and dotted', () => {
	const first = (dashStyle: 'solid' | 'dashed' | 'dotted') => { const r = hl({ style: { dashStyle } }); r.drag(LINE); return onPage(r)[0]!; };
	it('solid bands have no gaps', () => assert.deepEqual(first('solid').dash, []));
	it('gaps of dashed and dotted bands are wider than the band, so they are not closed by its round ends', () => {
		assert.ok(first('dashed').dash[1]! > 22);
		assert.ok(first('dotted').dash[1]! > 22);
	});
	it('dashes show in the preview', () => {
		const r = hl({ style: { dashStyle: 'dashed' } });
		trace(r, LINE);
		r.win.frame();
		assert.equal(onLive(r).at(-1)!.dash.length, 2);
		r.up([300, 100]);
	});
	it('a dashed band does not make the ink above it dashed', () => {
		const r = rigOf({ page: { strokes: [ink(LINE), band(LINE, {}, { dashStyle: 'dashed' })] } });
		assert.deepEqual(repaint(r).map((m) => m.dash.length), [2, 0]);
	});
	it('a straightened band and a straightened box keep the dashes', () => {
		for (const way of [LINE, BOX]) {
			const r = hl({ style: { dashStyle: 'dashed' } });
			const s = hold(r, along(way));
			assert.equal(s.shape!.dashStyle, 'dashed');
			assert.equal(repaint(r).at(-1)!.dash.length, 2);
		}
	});
	it('the coloured area of a dashed box is whole', () => {
		const r = hl({ style: { dashStyle: 'dashed' } });
		hold(r, along(BOX));
		assert.equal(repaint(r)[0]!.kind, 'fill');
	});
	it('the pieces of an erased dotted band stay dotted', () => {
		const r = hl({ style: { dashStyle: 'dotted' } });
		r.drag([[100, 100], [500, 100]]);
		r.tool('eraser');
		r.drag([[300, 60], [300, 140]]);
		assert.deepEqual(r.strokes.map((s) => s.style.dashStyle), ['dotted', 'dotted']);
	});
});

describe('highlighter: keep still for a straight band', () => {
	for (const [name, a, b] of [['level', [100, 100], [400, 100]], ['right to left', [400, 100], [100, 100]], ['upright', [100, 100], [100, 400]], ['slanted', [100, 100], [400, 250]]] as [string, XY, XY][]) {
		it(`a shaky ${name} band becomes straight, from the first to the last point`, () => {
			const r = hl();
			const s = hold(r, along([a, b], 20).map(([x, y], i, all) => (i % (all.length - 1) === 0 ? [x, y] : [x + (i % 3), y - (i % 4)]) as XY));
			assert.equal(s.shape!.type, 'line');
			assert.deepEqual([role(s, 'start')!.x, role(s, 'start')!.y, role(s, 'end')!.x, role(s, 'end')!.y], [...a, ...b]);
		});
	}
	it('the straight band is as wide, strong and coloured as a drawn one', () => {
		const r = hl({ style: { opacity: 0.5 } });
		hold(r, along(LINE));
		r.drag([[100, 300], [300, 300]]);
		const [straight, drawn] = repaint(r);
		assert.deepEqual([straight!.width, straight!.alpha, straight!.color, straight!.blend], [drawn!.width, drawn!.alpha, drawn!.color, drawn!.blend]);
	});
	it('a straight band has no filled area', () => {
		const r = hl();
		const s = hold(r, along(LINE));
		assert.ok(!s.shape!.hasFill);
		assert.deepEqual(repaint(r).map((m) => m.kind), ['stroke']);
	});
	it('a straight band still lies under the words', () => {
		const r = hl({ page: { strokes: [ink(LINE)] } });
		wipe(r);
		hold(r, along(LINE));
		assert.deepEqual(onPage(r).slice(-2).map(isBand), [true, false]);
	});
	it('one short word (20 px) is marked straight as well', () => {
		assert.equal(hold(hl(), along([[100, 100], [120, 100]])).shape?.type, 'line');
	});
	it('a speck of 8 px stays a speck', () => {
		assert.equal(hold(hl(), along([[100, 100], [108, 100]])).shape, undefined);
	});
	it('a gently bent band becomes a clean curve or line, never a box', () => {
		const s = hold(hl(), round(300, 500, 300, 300, -Math.PI * 0.7, 0.2, 30));
		assert.equal(s.shape!.type, 'line');
	});
	it('a band that wanders without closing becomes one straight band from start to end', () => {
		const s = hold(hl(), along([[100, 100], [140, 250], [180, 90], [220, 250], [260, 90], [300, 250], [340, 90], [380, 250], [420, 90], [460, 250], [500, 100]]));
		assert.equal(s.shape!.type, 'line');
		assert.deepEqual([role(s, 'start')!.x, role(s, 'end')!.x], [100, 500]);
	});
	it('lifted too early or switched off, the band stays as drawn', () => {
		assert.equal(hold(hl(), along(LINE), 300).shape, undefined);
		assert.equal(hold(hl({ ink: { shapeRecognition: false } }), along(LINE), 3000).shape, undefined);
		assert.equal(hold(hl({ ink: { shapeHoldMs: 800 } }), along(LINE), 700).shape, undefined);
	});
	it('the straight preview shows while the pen rests', () => {
		const r = hl();
		trace(r, along(LINE).map(([x, y], i) => [x, y + (i % 2) * 2] as XY));
		wipe(r);
		r.win.wait(600);
		const m = onLive(r).at(-1)!;
		assert.deepEqual([m.ops.map((o) => o.op), m.width, m.color], [['moveTo', 'lineTo'], 22, '#ffe066']);
		assert.ok(liveEl(r)!.classes.has('is-highlighter'));
		r.up([300, 100]);
	});
	it('drawing on lengthens the straight band', () => {
		const r = hl();
		trace(r, along(LINE));
		r.win.wait(600);
		r.move([450, 100]);
		r.up([450, 100]);
		assert.equal(role(r.strokes[0], 'end')!.x, 450);
		assert.equal(role(r.strokes[0], 'mid')!.x, 275);
	});
	it('a message says what happened, for band and box', () => {
		hold(hl(), along(LINE));
		assert.deepEqual(Notice.shown, ['Line straightened']);
		hold(hl(), along(BOX));
		assert.deepEqual(Notice.shown, ['Highlight box straightened']);
	});
	it('a short slanted band is not turned into a box', () => {
		assert.equal(hold(hl(), along([[100, 100], [132, 132]])).shape?.type, 'line');
	});
	it('zigzagging over two lines of text does not give a box that crosses itself', () => {
		const s = hold(hl(), along([[100, 100], [300, 120], [100, 140], [300, 160]]));
		if (s.shape?.type !== 'rectangle') return;
		const [a, b, c, d] = corners(s);
		assert.ok(a!.y === b!.y && b!.x === c!.x && c!.y === d!.y, JSON.stringify([a, b, c, d]));
	});
});

describe('highlighter: boxes and other closed shapes', () => {
	it('circling a paragraph and keeping still gives a clean box', () => {
		const s = hold(hl(), along([[100, 100], [402, 103], [399, 252], [98, 249], [100, 100]]));
		assert.equal(s.shape!.type, 'rectangle');
		const [a, b, c, d] = corners(s);
		assert.ok(a!.y === b!.y && b!.x === c!.x && c!.y === d!.y && d!.x === a!.x);
	});
	it('the box is filled with the highlighter colour and has a thin border', () => {
		const r = hl();
		hold(r, along(BOX));
		const [area, border] = repaint(r);
		assert.deepEqual([area!.kind, area!.color, border!.kind, border!.color], ['fill', '#ffe066', 'stroke', '#ffe066']);
		assert.ok(border!.width >= 2 && border!.width <= 8 && border!.width < r.strokes[0]!.style.width);
	});
	it('area and border are multiplied, so the text inside stays readable', () => {
		const r = hl();
		hold(r, along(BOX));
		const painted = repaint(r);
		assert.ok(painted.every(isBand));
		assert.ok(painted[0]!.alpha < 0.5);
	});
	it('text inside the box lies over its colour', () => {
		const r = hl({ page: { strokes: [ink([[150, 150], [250, 150]])] } });
		hold(r, along(BOX));
		assert.deepEqual(repaint(r).map(isBand), [true, true, false]);
	});
	it('the box is filled although filling is switched off for the shape tool', () => {
		const r = hl({ style: { hasFill: false, fillColor: '#000000', fillOpacity: 1 } });
		const s = hold(r, along(BOX));
		assert.equal(s.shape!.hasFill, true);
		assert.equal(s.shape!.fillColor, '#ffe066');
		assert.ok(repaint(r)[0]!.alpha < 0.5);
	});
	it('50 % opacity makes area and border half as strong', () => {
		const look = (opacity: number) => { const r = hl({ style: { opacity } }); hold(r, along(BOX)); return repaint(r).map((m) => m.alpha); };
		const [full, half] = [look(1), look(0.5)];
		full.forEach((a, i) => assert.ok(near(half[i]!, a / 2, 1e-9)));
	});
	it('a circle and a triangle are filled the same way', () => {
		for (const [type, way] of [['circle', round(300, 300, 80)], ['triangle', along([[200, 100], [300, 280], [100, 280], [200, 100]])]] as [string, XY[]][]) {
			const r = hl();
			assert.equal(hold(r, way).shape!.type, type);
			assert.deepEqual(repaint(r).map((m) => m.kind), ['fill', 'stroke']);
		}
	});
	it('a messy closed scribble becomes the box around it', () => {
		const messy = along([[200, 100], [150, 250], [260, 120], [120, 160], [290, 200], [140, 120], [250, 260], [180, 90], [230, 240], [110, 200], [280, 150], [205, 102]]);
		const s = hold(hl(), messy);
		assert.equal(s.shape!.type, 'rectangle');
		const xs = corners(s).map((c) => c.x);
		const ys = corners(s).map((c) => c.y);
		assert.ok(Math.min(...xs) <= 110 && Math.max(...xs) >= 290 && Math.min(...ys) <= 90 && Math.max(...ys) >= 260);
	});
	it('the box appears filled while the pen still rests', () => {
		const r = hl();
		trace(r, along(BOX));
		wipe(r);
		r.win.wait(600);
		const [area, border] = onLive(r);
		assert.deepEqual([area!.kind, area!.blend, border!.kind], ['fill', 'source-over', 'stroke']);
		r.up([100, 100]);
	});
	it('preview and finished box are equally strong', () => {
		const r = hl();
		trace(r, along(BOX));
		wipe(r);
		r.win.wait(600);
		const live = onLive(r).map((m) => m.alpha);
		r.up([100, 100]);
		assert.deepEqual(repaint(r).map((m) => m.alpha), live);
	});
	it('drawing on makes the box larger around its middle', () => {
		const r = hl();
		trace(r, along(BOX));
		r.win.wait(600);
		r.move([60, 80]);
		r.up([60, 80]);
		const c = corners(r.strokes[0]!);
		assert.deepEqual([c[0]!.x, c[0]!.y, c[2]!.x, c[2]!.y], [60, 80, 340, 220]);
	});
	it('a box drawn from the middle of a line of text keeps its width when the pen trembles', () => {
		const r = hl();
		trace(r, along([[200, 100], [300, 100], [300, 200], [100, 200], [100, 100], [200, 100]]));
		r.win.wait(600);
		r.move([201, 100]);
		r.up([201, 100]);
		assert.ok(corners(r.strokes[0]!)[1]!.x - corners(r.strokes[0]!)[0]!.x > 190);
	});
	it('the finished box can be taken by its corner handle and resized, in one step', () => {
		const r = hl();
		hold(r, along(BOX));
		const handle = r.find('betternotebook-shape-handle').find((h) => h.attrs.get('data-handle-id') === 'h_corner_2')!;
		r.down([300, 200], { on: handle });
		dispatch(handle, 'pointermove', { clientX: 350, clientY: 260, pointerType: 'pen' });
		dispatch(handle, 'pointerup', { clientX: 350, clientY: 260, pointerType: 'pen' });
		const c = corners(r.strokes[0]!);
		assert.deepEqual([Math.max(...c.map((p) => p.x)), Math.max(...c.map((p) => p.y))], [350, 260]);
		assert.equal(r.strokes[0]!.shape!.hasFill, true);
		assert.equal(r.steps(), 2);
	});
	it('a tap with the finger selects a finished box, also inside', () => {
		const r = rigOf({ page: { strokes: [] } });
		r.tool('highlighter');
		hold(r, along(BOX));
		r.pc.clearActiveShape();
		r.tap([200, 150], { device: 'touch' });
		assert.equal(r.strokes.length, 1);
		assert.ok(r.find('betternotebook-shape-handle').length > 0);
	});
	it('box and undo: one step away, one step back, still filled', () => {
		const r = hl();
		hold(r, along(BOX));
		r.undo();
		assert.equal(r.strokes.length, 0);
		r.redo();
		assert.deepEqual(repaint(r).map((m) => m.kind), ['fill', 'stroke']);
	});
	it('page previews show the box with its area', () => {
		const r = hl();
		hold(r, along(BOX));
		const rec = recordingContext();
		drawWholePage(rec.ctx, r.page, 0.07, () => null, true);
		assert.deepEqual(marks(rec.calls).map((m) => [m.kind, m.blend]), [['fill', 'multiply'], ['stroke', 'multiply']]);
	});
	it('a flat loop around a word becomes a filled ellipse of that size', () => {
		const r = hl();
		const s = hold(r, round(300, 300, 140, 50));
		assert.equal(s.shape!.type, 'circle');
		const [area] = repaint(r);
		assert.equal(area!.ops[0]!.op, 'ellipse');
		assert.ok(near(area!.ops[0]!.args[2]!, 140, 2) && near(area!.ops[0]!.args[3]!, 50, 2));
	});
	it('the marking after a box is a free band again', () => {
		const r = hl();
		hold(r, along(BOX));
		r.drag([[100, 500], [300, 520]]);
		assert.equal(r.strokes[1]!.shape, undefined);
		assert.equal(r.find('betternotebook-shape-handle').length, 0);
	});
	it('a very wide marker does not give a very thick border', () => {
		const r = hl({ zoom: 0.25, style: { width: 10 } });
		hold(r, along(BOX));
		assert.ok(repaint(r).at(-1)!.width <= 8);
	});
	it('a filled shape without a stored fill colour takes the colour of the highlighter', () => {
		const box = { ...rectShape(100, 100, 200, 200), style: band(LINE).style };
		box.shape!.hasFill = true;
		const r = rigOf({ page: { strokes: [box] } });
		assert.equal(repaint(r)[0]!.color, '#ffe066');
	});
});

describe('highlighter: erasing', () => {
	it('the eraser cuts a hole as wide as its circle, although the band has thick round ends', () => {
		const r = rigOf({ page: { strokes: [band([[100, 100], [400, 100]])] }, style: { eraserRadius: 20 }, tool: 'eraser' });
		r.drag([[250, 60], [250, 140]]);
		assert.equal(r.strokes.length, 2);
		const [left, right] = r.strokes.map((s) => xy(s));
		const gap = right![0]![0] - 11 - (left!.at(-1)![0] + 11);
		assert.ok(gap >= 40 && gap < 60, `${gap} px`);
	});
	it('touching the rim of the band is enough for the stroke eraser, a miss is a miss', () => {
		for (const [y, left] of [[118, 0], [125, 1]] as const) {
			const r = rigOf({ page: { strokes: [band(LINE)] }, tool: 'eraser', style: { eraserMode: 'stroke', eraserRadius: 10 } });
			r.tap([200, y]);
			assert.equal(r.strokes.length, left, `at ${y}`);
		}
	});
	it('the pieces keep colour, width, opacity and tool', () => {
		const r = hl({ style: { opacity: 0.5 } });
		r.drag([[100, 100], [500, 100]]);
		const { style } = r.strokes[0]!;
		r.tool('eraser');
		r.drag([[300, 60], [300, 140]]);
		assert.equal(r.strokes.length, 2);
		for (const s of r.strokes) assert.deepEqual(s.style, style);
	});
	it('the pieces stay under the ink', () => {
		const r = rigOf({ page: { strokes: [ink([[100, 100], [500, 100]], { isLocked: true }), band([[100, 100], [500, 100]])] }, tool: 'eraser' });
		r.drag([[300, 60], [300, 140]]);
		assert.deepEqual(repaint(r).map(isBand), [true, true, false]);
	});
	it('the eraser takes band and ink at the same spot', () => {
		const r = rigOf({ page: { strokes: [ink(LINE), band(LINE)] }, tool: 'eraser', style: { eraserMode: 'stroke' } });
		r.drag([[200, 90], [200, 110]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 1);
	});
	it('a highlight box disappears as a whole, also when touched inside', () => {
		for (const eraserMode of ['precision', 'stroke'] as const) {
			const r = hl();
			hold(r, along(BOX));
			r.tool('eraser', { eraserMode });
			r.tap([200, 150]);
			assert.equal(r.strokes.length, 0, eraserMode);
		}
	});
	it('a locked band and a locked box resist', () => {
		const box = { ...rectShape(100, 300, 300, 400), style: band(LINE).style, isLocked: true };
		const r = rigOf({ page: { strokes: [band(LINE, { isLocked: true }), box] }, tool: 'eraser', style: { eraserMode: 'stroke' } });
		r.drag([[200, 50], [200, 420]]);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.steps(), 0);
	});
	it('undo restores the untouched original band', () => {
		const original = band(LINE);
		const r = rigOf({ page: { strokes: [original] }, tool: 'eraser' });
		repaint(r);
		const copy = structuredClone(original);
		r.drag([[200, 60], [200, 140]]);
		r.undo();
		assert.equal(r.strokes[0], original);
		assert.deepEqual(original, copy);
	});
	it('the erased place is repainted at once', () => {
		const r = rigOf({ page: { strokes: [band([[100, 100], [500, 100]])] }, tool: 'eraser' });
		wipe(r);
		r.drag([[300, 60], [300, 140]]);
		assert.ok(r.canvas.calls.some((c) => c.op === 'fillRect'));
		assert.equal(onPage(r).slice(-2).length, 2);
	});
	it('a spot left by a tap can be erased from its rim', () => {
		const r = hl();
		r.tap([200, 200]);
		r.tool('eraser', { eraserRadius: 10 });
		r.tap([215, 200]);
		assert.equal(r.strokes.length, 0);
	});
});

describe('highlighter: with the lasso', () => {
	const select = (r: Rig, box: [XY, XY] = [[60, 60], [340, 140]], filter?: Partial<LassoFilterSettings>) => {
		r.tool('lasso', { lassoMode: 'rectangle', ...(filter ? { lassoFilter: { ...DEFAULT_LASSO_FILTER, all: false, ...filter } } : {}) });
		r.drag(box);
		return r.lasso.getActiveSelection()?.strokes ?? [];
	};
	const both = () => rigOf({ page: { strokes: [ink(LINE), band(LINE)] } });
	it('a circled band is selected together with the ink on it', () => assert.equal(select(both()).length, 2));
	it('with the highlighter filtered out only the ink is taken', () => {
		assert.deepEqual(select(both(), undefined, { highlighter: false }).map((s) => s.style.tool), ['pen']);
	});
	it('with handwriting filtered out only the band is taken', () => {
		assert.deepEqual(select(both(), undefined, { handwriting: false }).map((s) => s.style.tool), ['highlighter']);
	});
	it('a highlight box counts as a shape in the filter', () => {
		for (const [filter, taken] of [[{ highlighter: false }, 1], [{ shapes: false }, 0]] as const) {
			const r = hl();
			hold(r, along(BOX));
			assert.equal(select(r, [[50, 50], [350, 250]], filter).length, taken);
		}
	});
	it('a band that is mostly outside the loop is not taken', () => {
		assert.equal(select(both(), [[60, 60], [150, 140]]).length, 0);
	});
	it('a locked band is not taken', () => {
		assert.equal(select(rigOf({ page: { strokes: [band(LINE, { isLocked: true })] } })).length, 0);
	});
	it('a moved band keeps length, colour and place under the ink, and undo puts the original back', () => {
		const r = both();
		const original = r.strokes[1]!;
		select(r);
		r.drag([[200, 100], [250, 400]]);
		assert.deepEqual([xy(r.strokes[1]!)[0], xy(r.strokes[1]!).at(-1)], [[150, 400], [350, 400]]);
		assert.deepEqual(repaint(r).map(isBand), [true, false]);
		r.undo();
		assert.equal(r.strokes[1], original);
		assert.deepEqual(xy(original), LINE);
	});
	it('a moved highlight box takes its coloured area along', () => {
		const r = hl();
		hold(r, along(BOX));
		select(r, [[50, 50], [350, 250]]);
		r.drag([[200, 150], [300, 450]]);
		const [area] = repaint(r);
		assert.equal(area!.kind, 'fill');
		assert.deepEqual(reach(area!.ops), { minX: 200, maxX: 400, minY: 400, maxY: 500 });
	});
	it('a new colour from the lasso bar recolours band, border and area, not their opacity', () => {
		const r = hl({ style: { opacity: 0.5 } });
		r.drag([[120, 150], [280, 150]]);
		hold(r, along(BOX));
		const before = repaint(r).map((m) => m.alpha);
		select(r, [[50, 50], [350, 250]]);
		(r.lasso as unknown as { applyColorToSelection(c: string): void }).applyColorToSelection('#8ce99a');
		const after = repaint(r);
		assert.deepEqual(after.map((m) => m.color), ['#8ce99a', '#8ce99a', '#8ce99a']);
		assert.deepEqual(after.map((m) => m.alpha), before);
		r.undo();
		assert.deepEqual(repaint(r).map((m) => m.color), ['#ffe066', '#ffe066', '#ffe066']);
	});
	it('a copy is a band of its own in the same look', () => {
		const r = rigOf({ page: { strokes: [band(LINE, {}, { opacity: 0.5 })] } });
		select(r);
		r.lasso.duplicateSelection();
		assert.equal(r.strokes.length, 2);
		const [a, b] = r.strokes;
		assert.notEqual(a!.id, b!.id);
		assert.deepEqual([b!.style.tool, b!.style.color, b!.style.opacity, b!.style.width], ['highlighter', '#ffe066', 0.5, 22]);
	});
	it('copy and paste keeps it a band under the ink', () => {
		const r = both();
		select(r);
		r.lasso.copySelectionToClipboard();
		r.pc.pasteLassoClipboard({ x: 400, y: 600 });
		assert.equal(r.strokes.length, 4);
		assert.deepEqual(repaint(r).map(isBand), [true, true, false, false]);
	});
	it('deleting the selection takes the band away, one undo brings all back', () => {
		const r = both();
		select(r);
		r.lasso.deleteSelection();
		assert.equal(r.strokes.length, 0);
		r.undo();
		assert.equal(r.strokes.length, 2);
	});
});

describe('highlighter: undo, redo and interruptions', () => {
	it('bands and ink are taken back one by one in the order they were made', () => {
		const r = hl();
		r.drag(LINE);
		r.tool('pen');
		r.drag(LINE);
		r.tool('highlighter');
		r.drag([[100, 300], [300, 300]]);
		const left: string[] = [];
		while (r.undo()) left.push(r.strokes.map((s) => s.style.tool[0]).join(''));
		assert.deepEqual(left, ['hp', 'h', '']);
	});
	it('undo wipes the band and leaves the ink above it', () => {
		const r = hl({ page: { strokes: [ink(LINE)] } });
		r.drag(LINE);
		wipe(r);
		r.undo();
		assert.deepEqual(onPage(r).map(isBand), [false]);
	});
	it('redo puts the band back under ink', () => {
		const r = hl({ page: { strokes: [ink(LINE)] } });
		r.drag(LINE);
		r.undo();
		wipe(r);
		r.redo();
		assert.deepEqual(onPage(r).map(isBand), [true, false]);
	});
	it('marking changes neither the ink nor its object', () => {
		const word = ink(LINE);
		const r = hl({ page: { strokes: [word] } });
		repaint(r);
		const copy = structuredClone(word);
		r.drag(LINE);
		assert.equal(r.strokes[0], word);
		assert.deepEqual(word, copy);
	});
	it('a band the system interrupts stays as far as it was drawn', () => {
		const r = hl();
		trace(r, LINE);
		r.cancel([0, 0]);
		assert.deepEqual(xy(r.strokes[0]!).at(-1), [300, 100]);
		assert.equal(r.steps(), 1);
	});
	it('leaving the window drops the band and its multiplied preview', () => {
		const r = hl();
		trace(r, LINE);
		r.win.frame();
		blur(r);
		assert.equal(r.strokes.length, 0);
		assert.ok(!liveEl(r)!.classes.has('is-highlighter'));
		assert.equal(r.steps(), 0);
	});
	it('a pinch during a held box leaves no box, no message later and no undo step', () => {
		const r = hl();
		trace(r, along(BOX), { device: 'touch' });
		r.win.wait(100);
		r.pc.cancelCurrentStroke();
		r.win.wait(2000);
		r.up([100, 100], { device: 'touch' });
		assert.deepEqual([r.strokes.length, Notice.shown.length, r.steps()], [0, 0, 0]);
	});
	it('a pinch after the snap also throws the box away', () => {
		const r = hl();
		trace(r, along(BOX), { device: 'touch' });
		r.win.wait(600);
		r.pc.cancelCurrentStroke();
		r.up([100, 100], { device: 'touch' });
		assert.equal(r.strokes.length, 0);
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('changing to the pen in the middle of a band keeps it a band', () => {
		const r = hl();
		trace(r, LINE);
		r.tool('pen');
		r.up([300, 100]);
		assert.deepEqual([r.strokes[0]!.style.tool, r.strokes[0]!.style.width], ['highlighter', 22]);
		assert.equal(onPage(r)[0]!.blend, 'multiply');
	});
	it('the pen takes over when a finger was marking', () => {
		const r = hl();
		trace(r, [[50, 600], [90, 600]], { device: 'touch', id: 2 });
		trace(r, LINE, { id: 5 });
		r.up([300, 100], { id: 5 });
		assert.deepEqual(r.strokes.map((s) => xy(s)[0]), [[100, 100]]);
	});
	it('a finger held still opens the round menu and leaves no spot', () => {
		const r = hl();
		r.down([300, 300], { device: 'touch' });
		r.win.wait(600);
		r.up([300, 300], { device: 'touch' });
		assert.deepEqual([r.log.radial.length, r.strokes.length], [1, 0]);
	});
	it('a band finished while the page is out of view shows when it comes back', () => {
		const r = hl();
		trace(r, LINE);
		r.pc.setVisibility(false);
		r.up([300, 100]);
		wipe(r);
		r.pc.setVisibility(true);
		assert.deepEqual(onPage(r).map(isBand), [true]);
	});
	it('each band is reported once for saving', () => {
		const r = hl();
		r.drag(LINE);
		r.drag(LINE);
		assert.equal(r.log.changed, 2);
	});
});

describe('highlighter: saved, damaged and hostile files', () => {
	const reopen = (strokes: unknown[]) => {
		const doc = JSON.parse(new NotebookEngine().serialize()) as { pages: { strokes: unknown }[] };
		doc.pages[0]!.strokes = strokes;
		return rigOf({ page: { strokes: NotebookEngine.deserialize(JSON.stringify(doc)).pages[0]!.strokes } });
	};
	it('band, straight band and box look the same after saving and opening', () => {
		const r = hl({ style: { opacity: 0.75, dashStyle: 'dashed' } });
		r.drag(LINE);
		hold(r, along([[100, 300], [300, 300]]));
		hold(r, along(BOX));
		const look = (x: Rig) => repaint(x).map(({ path: _p, at: _a, ...m }) => m);
		const before = look(r);
		const again = rigOf({ page: { strokes: NotebookEngine.deserialize(r.engine.serialize()).pages[0]!.strokes } });
		assert.equal(before.length, 4);
		assert.deepEqual(look(again), before);
	});
	it('an opacity far out of range is painted within what a canvas accepts', () => {
		for (const opacity of [40, -3, 1e308]) {
			for (const m of repaint(reopen([band(LINE, {}, { opacity })]))) assert.ok(m.alpha >= 0 && m.alpha <= 1, `${opacity} gives ${m.alpha}`);
		}
	});
	it('a box with an impossible fill strength is painted within what a canvas accepts', () => {
		for (const fillOpacity of [40, -3]) {
			const box = { ...rectShape(100, 100, 200, 200), style: band(LINE).style };
			Object.assign(box.shape!, { hasFill: true, fillOpacity });
			const [area] = repaint(reopen([box]));
			assert.ok(area!.alpha > 0 && area!.alpha <= 1);
		}
	});
	it('a filled box without corners or a circle without centre paints no area and does not throw', () => {
		const box = { ...rectShape(0, 0, 9, 9), style: band(LINE).style };
		Object.assign(box.shape!, { handles: [], hasFill: true });
		const ring = structuredClone(box);
		Object.assign(ring.shape!, { type: 'circle' });
		assert.equal(repaint(reopen([box, ring])).filter((m) => m.kind === 'fill').length, 0);
	});
	it('a circle with negative radii (a browser would throw) is painted with a small positive one', () => {
		const ring = { ...rectShape(0, 0, 9, 9), style: band(LINE).style };
		Object.assign(ring.shape!, { type: 'circle', center: { x: 200, y: 200 }, radiusX: -50, radiusY: -50, hasFill: true });
		const rec = recordingContext();
		drawStroke(rec.ctx, ring);
		for (const m of marks(rec.calls)) assert.ok(m.ops[0]!.args[2]! > 0 && m.ops[0]!.args[3]! > 0);
	});
	it('a spot of negative width does not break the page (a browser throws on a negative radius)', () => {
		const rec = recordingContext();
		drawStroke(rec.ctx, band([[200, 200]], {}, { width: -20 }));
		for (const m of marks(rec.calls)) assert.ok(m.ops[0]!.args[2]! >= 0);
	});
	it('a tool name from a newer version is drawn as normal ink, not lost', () => {
		const [m] = repaint(reopen([band(LINE, {}, { tool: 'laser' as never })]));
		assert.equal(m!.blend, 'source-over');
	});
	it('a gigantic band neither hangs marking nor erasing with the stroke eraser', () => {
		const t0 = process.hrtime.bigint();
		const r = reopen([band([[-1e12, 100], [1e12, 100]], {}, { width: 1e6 })]);
		r.tool('highlighter');
		r.drag(LINE);
		r.tool('eraser', { eraserMode: 'stroke' });
		r.drag([[200, 90], [200, 110]]);
		assert.equal(r.strokes.length, 0);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 2000);
	});
	it('ten thousand bands on one page open and take a new one within a moment', () => {
		const t0 = process.hrtime.bigint();
		const r = reopen(Array.from({ length: 10_000 }, (_, i) => band([[10, i % 1100], [700, i % 1100]])));
		r.tool('highlighter');
		r.drag(LINE);
		assert.equal(r.strokes.length, 10_001);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 5000);
	});
	it('script text as fill colour never becomes part of the page elements', () => {
		const evil = 'red;background:url(javascript:alert(1))';
		const box = { ...rectShape(100, 100, 200, 200), style: band(LINE, {}, { color: evil }).style };
		Object.assign(box.shape!, { hasFill: true, fillColor: evil });
		const r = reopen([box]);
		r.tap([150, 150], { device: 'touch' });
		assert.ok(r.find('betternotebook-shape-handle').length > 0);
		for (const el of r.pageEl.querySelectorAll('*')) {
			const seen = [el.textContent, el.title, ...el.attrs.values(), ...Object.values(el.style as object)].join(' ');
			assert.ok(!seen.includes('javascript:'), el.tag);
		}
	});
});
