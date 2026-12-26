import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Notice } from 'obsidian';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { buildStrokeOutline, drawFreehandStroke, drawStroke, pressureFactor, smoothPoint, strokeBoundsPadding } from '../src/engine/stroke-renderer';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { ramerDouglasPeucker, recognizeShape } from '../src/utils/shape-recognizer';
import { computeTargetWidth } from '../src/utils/interpolation';
import type { NotebookPage, Point, Stroke, StrokeStyle } from '../src/types';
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
const pt = (x: number, y: number, pressure = 0.5): Point => ({ x, y, pressure, time: 0 });
const pts = (list: XY[]): Point[] => list.map(([x, y]) => pt(x, y));

// -----------------------------------------------------------------------------

describe('pen: writing', () => {
	for (const device of ['pen', 'mouse', 'touch'] as const) {
		it(`the ${device} leaves one line from where it was put down to where it was lifted`, () => {
			const r = rigOf();
			r.drag([[100, 100], [180, 140]], { device });
			assert.equal(r.strokes.length, 1);
			assert.deepEqual(xy(r.strokes[0]!)[0], [100, 100]);
			assert.deepEqual(xy(r.strokes[0]!).at(-1), [180, 140]);
			assert.equal(r.strokes[0]!.style.tool, 'pen');
		});
	}
	it('every sample of the way is kept in order', () => {
		const r = rigOf();
		trace(r, [[10, 10], [20, 40], [30, 10], [40, 40]]);
		r.up([40, 40]);
		assert.deepEqual(xy(r.strokes[0]!), [[10, 10], [20, 40], [30, 10], [40, 40]]);
	});
	it('several strokes stay in writing order with ids of their own', () => {
		const r = rigOf();
		for (let i = 0; i < 5; i++) r.drag([[50, 50 + i * 20], [150, 50 + i * 20]]);
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [50, 70, 90, 110, 130]);
		assert.equal(new Set(r.strokes.map((s) => s.id)).size, 5);
	});
	it('a pen hovering over the page writes nothing', () => {
		const r = rigOf();
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', buttons: 0, clientX: 100, clientY: 100 });
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', buttons: 0, clientX: 200, clientY: 100 });
		r.win.frame();
		assert.equal(r.strokes.length, 0);
		assert.equal(onLive(r).length, 0);
	});
	it('all in-between samples of a fast move are used', () => {
		const r = rigOf();
		r.down([100, 100]);
		const between = [[120, 110], [140, 130], [160, 160]].map(([clientX, clientY]) => ({ clientX, clientY, pressure: 0.5, timeStamp: 1 }));
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 160, clientY: 160, getCoalescedEvents: () => between });
		r.up([160, 160]);
		assert.deepEqual(xy(r.strokes[0]!), [[100, 100], [120, 110], [140, 130], [160, 160]]);
	});
	it('a browser without in-between samples still writes', () => {
		const r = rigOf();
		r.down([100, 100]);
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 160, clientY: 100, getCoalescedEvents: undefined });
		r.up([160, 100]);
		assert.deepEqual(xy(r.strokes[0]!), [[100, 100], [160, 100]]);
	});
	it('a hand trembling less than half a pixel does not pile up points', () => {
		const r = rigOf();
		r.down([100, 100]);
		for (let i = 0; i < 50; i++) r.move([100 + (i % 2) * 0.3, 100]);
		r.up([100, 100]);
		assert.ok(r.strokes[0]!.points.length <= 2);
	});
	it('slow writing is not swallowed: many tiny moves add up to the full way', () => {
		const r = rigOf();
		r.down([100, 100]);
		for (let i = 1; i <= 200; i++) r.move([100 + i * 0.1, 100]);
		r.up([120, 100]);
		const line = xy(r.strokes[0]!);
		assert.deepEqual(line.at(-1), [120, 100]);
		assert.ok(line.length > 15);
	});
	it('a line may leave the page on any side and comes back as one stroke', () => {
		for (const out of [[-40, 300], [900, 300], [300, -40], [300, 1300]] as XY[]) {
			const r = rigOf();
			r.drag([[300, 300], out, [320, 320]]);
			assert.equal(r.strokes.length, 1, String(out));
			assert.deepEqual(xy(r.strokes[0]!).at(-1), [320, 320]);
		}
	});
	it('writing works in the very corners of the page', () => {
		const r = rigOf();
		r.drag([[0, 0], [5, 5]]);
		r.drag([[793, 1122], [788, 1117]]);
		assert.deepEqual(r.strokes.map((s) => xy(s)[0]), [[0, 0], [793, 1122]]);
	});
	it('a page of its own size (PDF) takes ink at its far corner', () => {
		const r = rigOf({ page: { size: { width: 1600, height: 900 } } });
		r.drag([[1500, 850], [1590, 890]]);
		assert.deepEqual(xy(r.strokes[0]!).at(-1), [1590, 890]);
		assert.ok(onPage(r).length > 0);
	});
	it('on a page shown twice as large the ink lands under the pen tip', () => {
		const r = rigOf();
		r.canvas.getBoundingClientRect = () => ({ left: 50, top: 20, width: 794 * 2, height: 1123 * 2 }) as never;
		r.drag([[250, 220], [450, 420]]);
		assert.deepEqual(xy(r.strokes[0]!)[0], [100, 100]);
		assert.deepEqual(xy(r.strokes[0]!).at(-1), [200, 200]);
	});
	it('a very long stroke keeps all its points and is saved quickly', () => {
		const r = rigOf();
		const t0 = process.hrtime.bigint();
		r.down([100, 500]);
		for (let i = 1; i <= 8000; i++) r.move([100 + (i % 600), 500 + Math.sin(i / 20) * 200]);
		r.up([100, 500]);
		assert.ok(r.strokes[0]!.points.length >= 8000);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 3000);
	});
	it('the notebook hears of one change per stroke, and only when it is finished', () => {
		const r = rigOf();
		trace(r, LINE);
		assert.equal(r.log.changed, 0);
		r.up([300, 100]);
		assert.equal(r.log.changed, 1);
	});
	it('the pen writes over a shape, while the mouse picks the shape up instead', () => {
		const shape = () => rectShape(100, 100, 300, 300);
		const pen = rigOf({ page: { strokes: [shape()] } });
		pen.drag([[150, 150], [250, 200]]);
		assert.equal(pen.strokes.length, 2);
		const mouse = rigOf({ page: { strokes: [shape()] } });
		mouse.drag([[150, 150], [250, 200]], { device: 'mouse' });
		assert.equal(mouse.strokes.length, 1);
		assert.ok(mouse.find('betternotebook-shape-handle').length > 0);
	});
	it('mouse and finger write over a locked shape', () => {
		for (const device of ['mouse', 'touch'] as const) {
			const r = rigOf({ page: { strokes: [{ ...rectShape(100, 100, 300, 300), isLocked: true }] } });
			r.drag([[150, 150], [250, 200]], { device });
			assert.equal(r.strokes.length, 2, device);
		}
	});
	it('the pen writes on a locked picture and leaves it where it is', () => {
		const r = rigOf({ page: { images: [picture(100, 100, 200, 200, { isLocked: true })] } });
		r.drag([[150, 150], [250, 200]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.page.images[0]!.x, 100);
	});
	it('with a shape selected, the pen writes at once, but a finger beside it only lets go', () => {
		const pen = rigOf({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		pen.tap([150, 150], { device: 'touch' });
		pen.drag([[400, 400], [500, 400]]);
		assert.equal(pen.strokes.length, 2);
		assert.equal(pen.find('betternotebook-shape-handle').length, 0);
		const finger = rigOf({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		finger.tap([150, 150], { device: 'touch' });
		finger.drag([[400, 400], [500, 400]], { device: 'touch' });
		assert.equal(finger.strokes.length, 1);
	});
});

describe('pen: buttons, palms and second pointers', () => {
	it('stylus-only: fingers never write, pen and mouse do', () => {
		const r = rigOf({ stylusOnly: true });
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes.length, 0);
		r.drag(LINE, { device: 'pen' });
		r.drag([[100, 200], [300, 200]], { device: 'mouse' });
		assert.equal(r.strokes.length, 2);
	});
	it('switching stylus-only off lets the finger write at once', () => {
		const r = rigOf({ stylusOnly: true });
		r.pc.setStylusOnlyMode(false);
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes.length, 1);
	});
	it('a resting palm leaves no ink', () => {
		const r = rigOf();
		r.log.ignored.add(7);
		r.drag(LINE, { device: 'touch', id: 7 });
		assert.equal(r.strokes.length, 0);
	});
	it('a palm landing while a finger draws throws that finger line away', () => {
		const r = rigOf();
		trace(r, LINE, { device: 'touch', id: 2 });
		r.log.ignored.add(3);
		r.down([400, 600], { device: 'touch', id: 3 });
		r.up([300, 100], { device: 'touch', id: 2 });
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('the pen takes over from a finger that had begun to draw', () => {
		const r = rigOf();
		trace(r, [[50, 600], [90, 600]], { device: 'touch', id: 2 });
		trace(r, LINE, { id: 5 });
		r.move([95, 600], { device: 'touch', id: 2 });
		r.up([300, 100], { id: 5 });
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(xy(r.strokes[0]!)[0], [100, 100]);
	});
	it('a finger or mouse arriving while the pen writes changes nothing', () => {
		for (const device of ['touch', 'mouse'] as const) {
			const r = rigOf();
			trace(r, LINE, { id: 5 });
			r.down([500, 500], { device, id: 9 });
			r.move([600, 600], { device, id: 9 });
			r.up([600, 600], { device, id: 9 });
			r.move([320, 100], { id: 5 });
			r.up([320, 100], { id: 5 });
			assert.equal(r.strokes.length, 1, device);
			assert.ok(r.strokes[0]!.points.every((p) => p.y === 100), device);
			assert.deepEqual(xy(r.strokes[0]!).at(-1), [320, 100]);
		}
	});
	it('a second finger neither starts a line of its own nor bends the first', () => {
		const r = rigOf();
		trace(r, LINE, { device: 'touch', id: 1 });
		r.down([600, 600], { device: 'touch', id: 2 });
		r.move([650, 650], { device: 'touch', id: 2 });
		r.up([650, 650], { device: 'touch', id: 2 });
		r.up([300, 100], { device: 'touch', id: 1 });
		assert.equal(r.strokes.length, 1);
		assert.ok(r.strokes[0]!.points.every((p) => p.y === 100));
	});
	it('nothing is written while two fingers move the view', () => {
		const r = rigOf();
		r.log.gesture = true;
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes.length, 0);
		r.log.gesture = false;
		r.drag(LINE, { device: 'touch' });
		assert.equal(r.strokes.length, 1);
	});
	it('middle, back and forward mouse buttons write nothing', () => {
		const r = rigOf();
		for (const [button, buttons] of [[1, 4], [3, 8], [4, 16]]) r.drag(LINE, { device: 'mouse', button, buttons });
		assert.equal(r.strokes.length, 0);
	});
	it('the right mouse button opens the round menu and leaves no ink', () => {
		const r = rigOf();
		r.drag(LINE, { device: 'mouse', button: 2, buttons: 2 });
		assert.equal(r.strokes.length, 0);
		assert.deepEqual(r.log.radial, [[100, 100, null]]);
	});
	it('the side button of the pen opens the round menu and leaves no ink', () => {
		const r = rigOf();
		r.drag(LINE, { id: 4, button: 2, buttons: 3 });
		assert.equal(r.strokes.length, 0);
		assert.deepEqual(r.log.radial, [[100, 100, 4]]);
	});
	it('a side button set to "nothing" just writes', () => {
		const r = rigOf({ ink: { penBarrelAction: 'none' } });
		r.drag(LINE, { button: 2, buttons: 3 });
		assert.equal(r.strokes[0]!.style.tool, 'pen');
		assert.equal(r.log.radial.length, 0);
	});
	it('the eraser end erases, and turned round the pen writes again', () => {
		const r = rigOf({ page: { strokes: [ink([[200, 100], [210, 100]])] } });
		r.drag([[190, 100], [220, 100]], { button: 5, buttons: 32 });
		assert.equal(r.strokes.length, 0);
		r.drag(LINE);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.style.tool, 'pen');
	});
	it('a side button reported as an emulated mouse press opens the menu, not a line', () => {
		const r = rigOf();
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', buttons: 0, clientX: 100, clientY: 100 });
		r.down([102, 100], { device: 'mouse', button: 2, buttons: 2, id: 8 });
		r.up([102, 100], { device: 'mouse', button: 2, id: 8 });
		assert.equal(r.strokes.length, 0);
		assert.equal(r.log.radial.length, 1);
	});
	it('a finger held still for the round menu leaves no dot behind', () => {
		const r = rigOf();
		r.down([300, 300], { device: 'touch' });
		r.win.wait(600);
		r.up([300, 300], { device: 'touch' });
		assert.equal(r.log.radial.length, 1);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('a finger that wrote before resting gets no round menu', () => {
		const r = rigOf({ ink: { shapeRecognition: false } });
		trace(r, LINE, { device: 'touch' });
		r.win.wait(900);
		r.up([300, 100], { device: 'touch' });
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.strokes.length, 1);
	});
	it('a still pen opens no round menu: the dot stays', () => {
		const r = rigOf();
		r.tap([300, 300], {}, 1500);
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.strokes.length, 1);
	});
});

describe('pen: interrupted strokes', () => {
	it('a line the system interrupts stays as far as it was written', () => {
		const r = rigOf();
		trace(r, LINE);
		r.cancel([0, 0]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(xy(r.strokes[0]!).at(-1), [300, 100], 'no jump to the corner the browser reports');
	});
	it('losing the pointer ends the line once, a late lift adds nothing', () => {
		const r = rigOf();
		trace(r, LINE);
		dispatch(r.canvas, 'lostpointercapture', { pointerType: 'pen', pointerId: 1, clientX: 0, clientY: 0 });
		r.up([300, 100]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 1);
	});
	it('switching to another window drops the unfinished line without an undo step', () => {
		const r = rigOf();
		trace(r, LINE);
		r.win.listeners.run({ type: 'blur' } as never, false);
		r.up([300, 100]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
		assert.equal(r.log.changed, 0);
	});
	it('a pinch that begins with the drawing finger removes its line and preview', () => {
		const r = rigOf();
		trace(r, LINE, { device: 'touch' });
		r.win.frame();
		wipe(r);
		r.pc.cancelCurrentStroke();
		assert.ok(liveEl(r)!.calls.some((c) => c.op === 'clearRect'));
		r.up([300, 100], { device: 'touch' });
		assert.equal(r.strokes.length, 0);
	});
	it('after an interruption the next line is normal', () => {
		const r = rigOf();
		trace(r, LINE);
		r.pc.cancelCurrentStroke();
		r.drag([[50, 50], [80, 80]], { id: 2 });
		assert.deepEqual([r.strokes.length, xy(r.strokes[0]!)[0]], [1, [50, 50]]);
	});
	it('picking the eraser in the middle of a line keeps it a pen line', () => {
		const r = rigOf();
		trace(r, LINE);
		r.tool('eraser');
		r.up([300, 100]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.style.tool, 'pen');
	});
	it('colour, width and line style picked during a line count from the next one on', () => {
		const r = rigOf({ style: { color: '#111111', width: 3 } });
		trace(r, LINE);
		r.style({ color: '#d92525', width: 9, dashStyle: 'dashed' });
		r.up([300, 100]);
		r.drag([[100, 200], [300, 200]]);
		assert.deepEqual(r.strokes.map((s) => [s.style.color, s.style.width, s.style.dashStyle]), [['#111111', 3, 'solid'], ['#d92525', 9, 'dashed']]);
	});
	it('closing the page during a line leaves no timer that still draws', () => {
		const r = pageRig();
		trace(r, LINE);
		r.destroy();
		assert.doesNotThrow(() => r.win.wait(3000));
		assert.equal(r.page.strokes.length, 0);
	});
	it('scrolling the page away while writing does not lose the line', () => {
		const r = rigOf();
		trace(r, LINE);
		r.pc.setVisibility(false);
		r.up([300, 100]);
		assert.equal(r.strokes.length, 1);
		wipe(r);
		r.pc.setVisibility(true);
		assert.equal(onPage(r).length, 1);
	});
	it('lifting a pointer that never touched the page does nothing', () => {
		const r = rigOf();
		r.up([200, 200]);
		r.cancel([200, 200]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.log.changed, 0);
	});
});

describe('pen: width', () => {
	it('the line is as wide as chosen, from hairline to marker', () => {
		for (const width of [0.5, 1.8, 4, 24]) {
			const r = rigOf({ style: { width } });
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, width);
			assert.equal(onPage(r)[0]!.width, width);
		}
	});
	it('another width leaves earlier lines as they are', () => {
		const r = rigOf({ style: { width: 2 } });
		r.drag(LINE);
		r.style({ width: 8 });
		r.drag([[100, 200], [300, 200]]);
		assert.deepEqual(repaint(r).map((m) => m.width), [2, 8]);
	});
	for (const [zoom, width] of [[0.25, 8], [0.5, 4], [1, 2], [2, 1], [4, 0.5]] as const) {
		it(`at ${zoom * 100} % zoom the pen looks equally wide on screen (${width} px on the page)`, () => {
			const r = rigOf({ zoom, style: { width: 2 } });
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, width);
		});
	}
	it('without zoom-adaptive width a line is the same on the page at every zoom', () => {
		for (const zoom of [0.3, 1, 3]) {
			const r = rigOf({ zoom, style: { width: 2 } });
			r.pc.setZoomAdaptive(false);
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, 2);
		}
	});
	it('switching zoom-adaptive width takes effect with the next line, without reopening', () => {
		const r = rigOf({ zoom: 2, style: { width: 4 } });
		r.drag(LINE);
		r.pc.setZoomAdaptive(false);
		r.drag([[100, 200], [300, 200]]);
		r.pc.setZoomAdaptive(true);
		r.drag([[100, 300], [300, 300]]);
		assert.deepEqual(r.strokes.map((s) => s.style.width), [2, 4, 2]);
	});
	it('zooming never changes what is already written', () => {
		const r = rigOf({ style: { width: 2 } });
		r.drag(LINE);
		const before = structuredClone(r.strokes[0]!);
		r.pc.setZoom(3);
		r.pc.setZoom(0.4);
		assert.deepEqual(r.strokes[0], before);
	});
	it('a zoom step in the middle of a line does not change its width', () => {
		const r = rigOf({ style: { width: 2 } });
		trace(r, LINE);
		r.pc.setZoom(4);
		r.move([320, 100]);
		r.up([320, 100]);
		assert.equal(r.strokes[0]!.style.width, 2);
	});
	it('impossible zoom values still give a line of finite width', () => {
		for (const zoom of [0, -5, 0.0001]) {
			const r = rigOf();
			r.pc.setZoom(zoom);
			r.drag(LINE);
			assert.equal(r.strokes[0]!.style.width, 20, 'as at the smallest zoom');
		}
	});
	it('a dot is as wide as a line of the same pen', () => {
		const r = rigOf({ zoom: 2, style: { width: 6 } });
		r.tap([200, 200]);
		const dot = onPage(r)[0]!;
		assert.equal(dot.kind, 'fill');
		assert.equal(dot.ops[0]!.args[2], 1.5);
	});
});

describe('pen: colour and opacity', () => {
	it('the line has the chosen colour in the preview, on the page and in the file', () => {
		const r = rigOf({ style: { color: '#1a56db' } });
		trace(r, LINE);
		r.win.frame();
		assert.equal(onLive(r).at(-1)!.color, '#1a56db');
		r.up([300, 100]);
		assert.equal(onPage(r)[0]!.color, '#1a56db');
		assert.equal(r.strokes[0]!.style.color, '#1a56db');
	});
	it('a new colour leaves earlier lines alone', () => {
		const r = rigOf({ style: { color: '#111111' } });
		r.drag(LINE);
		r.style({ color: '#d92525' });
		r.drag([[100, 200], [300, 200]]);
		assert.deepEqual(repaint(r).map((m) => m.color), ['#111111', '#d92525']);
	});
	it('pen ink is fully opaque and covers what is below', () => {
		const r = rigOf();
		r.drag(LINE);
		assert.deepEqual([onPage(r)[0]!.alpha, onPage(r)[0]!.blend], [1, 'source-over']);
	});
	it('ink without a stored opacity (old notebooks) is opaque', () => {
		const old = ink(LINE);
		delete old.style.opacity;
		const r = rigOf({ page: { strokes: [old] } });
		assert.equal(repaint(r)[0]!.alpha, 1);
	});
	it('a stored half opacity is painted, and an opacity of 0 never hides ink completely', () => {
		const r = rigOf({ page: { strokes: [lineWith({ opacity: 0.5 }), lineWith({ opacity: 0 })] } });
		const [half, none] = repaint(r);
		assert.equal(half!.alpha, 0.5);
		assert.ok(none!.alpha > 0);
	});
	it('an opacity above 1 is painted as opaque', () => {
		const r = rigOf({ page: { strokes: [lineWith({ opacity: 40 })] } });
		assert.equal(repaint(r)[0]!.alpha, 1);
	});
	it('the opacity of the highlighter does not stick to the pen', () => {
		const r = rigOf({ tool: 'highlighter', style: { opacity: 0.5 } });
		r.drag(LINE);
		r.tool('pen', { opacity: 1 });
		r.drag([[100, 200], [300, 200]]);
		const last = repaint(r).at(-1)!;
		assert.deepEqual([last.alpha, last.blend], [1, 'source-over']);
	});
});

describe('pen: dashed and dotted lines', () => {
	const drawn = (dashStyle: 'solid' | 'dashed' | 'dotted', width = 4) => {
		const r = rigOf({ style: { dashStyle, width } });
		r.drag(LINE);
		return onPage(r)[0]!;
	};
	it('solid has no gaps', () => assert.deepEqual(drawn('solid').dash, []));
	it('dashed has dashes longer than their gaps, and gaps wider than the round ends', () => {
		const [on, off] = drawn('dashed').dash;
		assert.ok(on! > off! && off! > 4);
	});
	it('dotted has points instead of dashes, with room between them', () => {
		const [on, off] = drawn('dotted').dash;
		assert.ok(on! < 0.1 && off! > 4);
	});
	it('a wider pen gets longer dashes', () => {
		assert.ok(drawn('dashed', 8).dash[0]! > drawn('dashed', 4).dash[0]! * 1.9);
	});
	it('a hairline still shows its dashes', () => {
		assert.ok(drawn('dashed', 0.2).dash[0]! > 2);
		assert.ok(drawn('dotted', 0.2).dash[1]! > 1.5);
	});
	it('the ends of dashes and lines are round', () => {
		const r = rigOf({ style: { dashStyle: 'dotted' } });
		r.drag(LINE);
		const ctx = r.canvas.getContext();
		assert.deepEqual([ctx.lineCap, ctx.lineJoin], ['round', 'round']);
	});
	it('the dashes show while the line is being drawn', () => {
		const r = rigOf({ style: { dashStyle: 'dashed' } });
		trace(r, LINE);
		r.win.frame();
		assert.ok(onLive(r).at(-1)!.dash.length === 2);
	});
	it('a dashed line before a solid one does not make that one dashed', () => {
		const r = rigOf({ style: { dashStyle: 'dashed' } });
		r.drag(LINE);
		r.style({ dashStyle: 'solid' });
		r.drag([[100, 200], [300, 200]]);
		assert.deepEqual(repaint(r).map((m) => m.dash.length), [2, 0]);
	});
	it('a dashed line under pressure keeps its dashes and an even width', () => {
		const r = rigOf({ style: { dashStyle: 'dashed', width: 4 }, ink: { pressureSensitivity: 2 } });
		r.drag(LINE, { pressure: 0.9 });
		const m = onPage(r)[0]!;
		assert.deepEqual([m.kind, m.width, m.dash.length], ['stroke', 4, 2]);
	});
	it('a straightened line keeps the dashes', () => {
		const r = rigOf({ style: { dashStyle: 'dotted' } });
		const s = hold(r, along(LINE));
		assert.equal(s.shape!.dashStyle, 'dotted');
		assert.equal(repaint(r)[0]!.dash.length, 2);
	});
	it('the pieces left by the eraser stay dashed', () => {
		const r = rigOf({ style: { dashStyle: 'dashed' } });
		r.drag(LINE);
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		assert.deepEqual(r.strokes.map((s) => s.style.dashStyle), ['dashed', 'dashed']);
	});
	it('a dot made with a dashed pen is a whole dot', () => {
		const r = rigOf({ style: { dashStyle: 'dashed', width: 6 } });
		r.tap([200, 200]);
		const m = onPage(r)[0]!;
		assert.equal(m.kind, 'fill');
		assert.equal(m.ops[0]!.args[2], 3);
	});
	it('a line style unknown to this version is drawn solid', () => {
		const r = rigOf({ page: { strokes: [lineWith({ dashStyle: 'wavy' as never })] } });
		assert.deepEqual(repaint(r)[0]!.dash, []);
	});
});

describe('pen: pressure', () => {
	const press = { ink: { pressureSensitivity: 1 }, style: { width: 10 } };
	/** Height of the painted band of a horizontal line at x. */
	const band = (m: Mark, x: number) => {
		const ys = m.ops.filter((o) => o.op !== 'arc' && o.args.length >= 2 && Math.abs(o.args[0]! - x) < 0.01).map((o) => o.args[1]!);
		return Math.max(...ys) - Math.min(...ys);
	};
	it('medium pressure writes exactly the chosen width', () => {
		const r = rigOf(press);
		r.drag(LINE, { pressure: 0.5 });
		const m = onPage(r)[0]!;
		assert.equal(m.kind, 'fill');
		assert.ok(near(band(m, 200), 10, 1e-6));
	});
	it('medium pressure gives the chosen width at every sensitivity, not only at 1', () => {
		for (const pressureSensitivity of [0.5, 2, 4]) {
			const r = rigOf({ ...press, ink: { pressureSensitivity } });
			r.drag(LINE, { pressure: 0.5 });
			assert.ok(near(band(onPage(r)[0]!, 200), 10, 1e-6), `sensitivity ${pressureSensitivity}`);
		}
	});
	it('a light hand writes thinner, a firm one wider', () => {
		const width = (pressure: number) => { const r = rigOf(press); r.drag(LINE, { pressure }); return band(onPage(r)[0]!, 200); };
		const [light, medium, firm] = [width(0.1), width(0.5), width(1)];
		assert.ok(light < medium * 0.6 && firm > medium * 1.5);
	});
	it('the line swells inside one stroke where the pen is pressed', () => {
		const r = rigOf(press);
		r.down([100, 100], { pressure: 0.2 });
		for (let i = 1; i <= 20; i++) r.move([100 + i * 10, 100], { pressure: i > 10 ? 1 : 0.2 });
		r.up([300, 100]);
		const m = onPage(r)[0]!;
		assert.ok(band(m, 280) > band(m, 120) * 2);
	});
	it('one pressure spike of the driver does not make a knot in the line', () => {
		const flat = buildStrokeOutline([0, 10, 20, 30, 40].map((x) => pt(x, 0, 0.3)), 10, 1)!;
		const spike = buildStrokeOutline([0, 10, 20, 30, 40].map((x) => pt(x, 0, x === 20 ? 1 : 0.3)), 10, 1)!;
		const [calm, peak] = [flat.left[2]!.y, spike.left[2]!.y].map(Math.abs) as [number, number];
		assert.ok(peak > calm && peak < 5 * pressureFactor(1, 1) * 0.8, 'softened by its neighbours');
	});
	it('mouse and finger have no pressure: an even line', () => {
		for (const device of ['mouse', 'touch'] as const) {
			const r = rigOf(press);
			r.drag(LINE, { device, pressure: 0.9 });
			assert.deepEqual([onPage(r)[0]!.kind, onPage(r)[0]!.width], ['stroke', 10], device);
			assert.equal(r.strokes[0]!.style.pressureSensitivity, undefined);
		}
	});
	it('sensitivity 0 switches pressure off for the pen', () => {
		const r = rigOf({ style: { width: 10 } });
		r.drag(LINE, { pressure: 1 });
		assert.deepEqual([onPage(r)[0]!.kind, onPage(r)[0]!.width], ['stroke', 10]);
	});
	it('a changed sensitivity counts from the next line on; written lines keep their look', () => {
		const r = rigOf(press);
		r.drag(LINE, { pressure: 0.2 });
		const before = JSON.stringify(repaint(r)[0]!.ops);
		r.ink.pressureSensitivity = 4;
		r.drag([[100, 200], [300, 200]], { pressure: 0.2 });
		const after = repaint(r);
		assert.equal(JSON.stringify(after[0]!.ops), before);
		assert.ok(band(after[1]!, 200) > band(after[0]!, 200));
	});
	it('the fading pressure while the pen is lifted does not thin out the end of the line', () => {
		const r = rigOf({ ...press, ink: { pressureSensitivity: 1, smoothing: 0.8 } });
		trace(r, along(LINE, 30), { pressure: 0.8 });
		r.move([304, 100], { pressure: 0.02 });
		r.up([304, 100]);
		const [before, last] = r.strokes[0]!.points.slice(-2);
		assert.equal(last!.x, 304);
		assert.equal(last!.pressure, before!.pressure);
		assert.ok(last!.pressure > 0.6);
	});
	it('a pen that reports no pressure while moving still writes a visible line', () => {
		const r = rigOf(press);
		r.drag(LINE, { pressure: 0 });
		assert.ok(band(onPage(r)[0]!, 200) > 2);
	});
	it('more pressure is never thinner, at any sensitivity', () => {
		for (const s of [0.5, 1, 2, 4]) {
			let last = 0;
			for (let p = 0; p <= 1.0001; p += 0.05) {
				const f = pressureFactor(p, s);
				assert.ok(f >= last, `${s} at ${p}`);
				last = f;
			}
		}
	});
	it('a higher sensitivity narrows the gap between a light and a firm hand', () => {
		const spread = (s: number) => pressureFactor(1, s) / pressureFactor(0.1, s);
		assert.ok(spread(0.5) > spread(1) && spread(1) > spread(4));
	});
	it('damaged sensitivity (0, negative) still gives finite widths', () => {
		for (const s of [0, -3]) for (const p of [0, 0.5, 1]) assert.ok(Number.isFinite(pressureFactor(p, s)) && pressureFactor(p, s) > 0);
	});
	it('damaged pressure values are read as a medium or limited pressure', () => {
		assert.equal(pressureFactor(Number.NaN, 1), pressureFactor(0.5, 1));
		assert.equal(pressureFactor(-4, 1), pressureFactor(0, 1));
		assert.equal(pressureFactor(1e308, 1), pressureFactor(1, 1));
	});
	it('the remembered area holds the widest line at every sensitivity, so nothing is cut off when redrawn', () => {
		for (const pressureSensitivity of [0.5, 1, 2, 4]) {
			const r = rigOf({ ink: { pressureSensitivity }, style: { width: 20 } });
			r.drag([[200, 200], [300, 260], [400, 200]], { pressure: 1 });
			const { bbox } = r.strokes[0]!;
			const ink = reach(onPage(r)[0]!.ops);
			assert.ok(ink.minX >= bbox!.minX && ink.maxX <= bbox!.maxX && ink.minY >= bbox!.minY && ink.maxY <= bbox!.maxY, `sensitivity ${pressureSensitivity}`);
		}
	});
	it('both edges are equally far from a slanted line', () => {
		const line = [0, 1, 2, 3].map((i) => pt(i * 30, i * 40, 0.7));
		const o = buildStrokeOutline(line, 8, 2)!;
		o.left.forEach((l, i) => {
			const [p, q] = [line[i]!, o.right[i]!];
			assert.ok(near(Math.hypot(l.x - p.x, l.y - p.y), Math.hypot(q.x - p.x, q.y - p.y), 1e-9));
			assert.ok(near((l.x - p.x) * 3 + (l.y - p.y) * 4, 0, 1e-9), 'at a right angle to the line');
		});
	});
	it('a sharp turn back on itself stays a finite shape', () => {
		const o = buildStrokeOutline([pt(0, 0), pt(50, 0), pt(0, 0), pt(50, 0)], 6, 1)!;
		for (const p of [...o.left, ...o.right]) assert.ok(Math.abs(p.x) < 60 && Math.abs(p.y) < 10);
	});
	it('points on the same spot in the middle of a line do not twist it', () => {
		const o = buildStrokeOutline([pt(0, 0), pt(20, 20), pt(20, 20), pt(20, 20), pt(40, 40)], 6, 1)!;
		// All of one edge lies on one side of the slanted line, equally far away
		for (const p of o.left) assert.ok(near((p.y - p.x) / Math.SQRT2, 3, 1e-9));
		for (const p of o.right) assert.ok(near((p.y - p.x) / Math.SQRT2, -3, 1e-9));
	});
	it('one point alone has no outline: it is drawn as a dot', () => {
		assert.equal(buildStrokeOutline([pt(1, 1)], 4, 1), null);
		assert.equal(buildStrokeOutline([], 4, 1), null);
		const r = rigOf(press);
		r.tap([200, 200], { pressure: 1 });
		assert.equal(onPage(r)[0]!.ops[0]!.op, 'arc');
	});
	it('the thinnest line stays visible', () => {
		const o = buildStrokeOutline([pt(0, 0, 0), pt(9, 0, 0)], 0.01, 1)!;
		assert.ok(o.start.r > 0.1);
	});
	it('the ends of the line are rounded with the width the line has there', () => {
		const r = rigOf(press);
		r.down([100, 100], { pressure: 0.2 });
		for (let i = 1; i <= 10; i++) r.move([100 + i * 20, 100], { pressure: 0.2 + i * 0.08 });
		r.up([300, 100]);
		const [end, start] = onPage(r)[0]!.ops.filter((o) => o.op === 'arc').map((o) => o.args);
		assert.deepEqual([end![0], start![0]], [300, 100]);
		assert.ok(end![2]! > start![2]!);
	});
	it('the end caps bulge outwards, not into the line', () => {
		const r = rigOf(press);
		r.drag(LINE);
		for (const { args } of onPage(r)[0]!.ops.filter((o) => o.op === 'arc')) {
			const [x, , , from, to, anticlockwise] = args as unknown as [number, number, number, number, number, boolean];
			const sweep = anticlockwise ? -(((from - to) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) : (to - from + 2 * Math.PI) % (2 * Math.PI);
			const middle = Math.cos(from + sweep / 2);
			assert.ok(x === 300 ? middle > 0.9 : middle < -0.9, `cap at ${x}`);
		}
	});
	it('the older width helper keeps the base width for mouse input and limits a pen', () => {
		assert.equal(computeTargetWidth(4, 0.9, false), 4);
		assert.ok(computeTargetWidth(4, 1, true, 50) <= 10);
		assert.ok(computeTargetWidth(4, 0, true) > 0);
	});
});

describe('pen: smoothing', () => {
	const zigzag: XY[] = Array.from({ length: 41 }, (_, i) => [100 + i * 5, 200 + (i % 2 ? 3 : -3)]);
	const wobble = (smoothing: number) => {
		const r = rigOf({ ink: { smoothing } });
		trace(r, zigzag);
		r.up(zigzag.at(-1)!);
		const ys = r.strokes[0]!.points.slice(10, -1).map((p) => p.y);
		return Math.max(...ys) - Math.min(...ys);
	};
	it('no smoothing keeps the hand as it is', () => assert.equal(wobble(0), 6));
	it('more smoothing makes a shaky line calmer', () => {
		assert.ok(wobble(0.35) < 5 && wobble(0.7) < wobble(0.35) && wobble(0.85) < wobble(0.7));
	});
	it('a smoothed line still ends exactly where the pen was lifted', () => {
		const r = rigOf({ ink: { smoothing: 0.85 } });
		r.drag([[100, 100], [300, 180]]);
		assert.deepEqual(xy(r.strokes[0]!).at(-1), [300, 180]);
	});
	it('it starts exactly where the pen was put down', () => {
		const r = rigOf({ ink: { smoothing: 0.85 } });
		r.drag([[100, 100], [300, 180]]);
		assert.deepEqual(xy(r.strokes[0]!)[0], [100, 100]);
	});
	it('smoothing never leaves the area the pen moved in', () => {
		const r = rigOf({ ink: { smoothing: 0.6 } });
		r.drag([[100, 100], [200, 50], [300, 150], [250, 300]]);
		for (const [x, y] of xy(r.strokes[0]!)) assert.ok(x >= 100 && x <= 300 && y >= 50 && y <= 300);
	});
	it('the strongest setting (0.9) follows the pen instead of standing still', () => {
		const r = rigOf({ ink: { smoothing: 0.9 } });
		r.down([100, 100]);
		for (let i = 0; i < 40; i++) r.move([200, 100]);
		assert.ok(near((r.pc as unknown as { currentStroke: Stroke }).currentStroke.points.at(-1)!.x, 200, 4));
		r.up([200, 100]);
	});
	it('small letters keep their size with the default smoothing', () => {
		const r = rigOf({ ink: { smoothing: 0.35 } });
		const o = round(200, 200, 8, 8, 0, 1, 30);
		trace(r, o);
		r.up(o.at(-1)!);
		const box = r.strokes[0]!.points;
		assert.ok(Math.max(...box.map((p) => p.x)) - Math.min(...box.map((p) => p.x)) > 14);
	});
	it('pressure is smoothed along with the position', () => {
		const p = smoothPoint(pt(0, 0, 0.2), pt(10, 0, 1), 0.5);
		assert.ok(near(p.pressure, 0.6, 1e-9));
	});
	it('the time stamp stays that of the real sample', () => {
		assert.equal(smoothPoint({ ...pt(0, 0), time: 5 }, { ...pt(9, 9), time: 42 }, 0.5).time, 42);
	});
	it('a changed smoothing setting counts from the next line on', () => {
		const r = rigOf();
		trace(r, zigzag.slice(0, 20));
		r.ink.smoothing = 0.8;
		for (const q of zigzag.slice(20)) r.move(q);
		r.up(zigzag.at(-1)!);
		assert.ok(r.strokes[0]!.points.every((p) => Math.abs(p.y - 200) === 3), 'the running line is untouched');
		r.drag([[100, 400], [200, 450]]);
		assert.equal(r.strokes[1]!.style.smoothing, 0.8);
	});
	it('damaged settings (NaN, negative) write the raw line', () => {
		for (const smoothing of [Number.NaN, -1]) {
			const r = rigOf({ ink: { smoothing } });
			trace(r, [[10, 10], [50, 60]]);
			r.up([50, 60]);
			assert.deepEqual(xy(r.strokes[0]!), [[10, 10], [50, 60]]);
		}
	});
});

describe('pen: dots', () => {
	for (const device of ['pen', 'mouse', 'touch'] as const) {
		it(`a tap with the ${device} makes one dot (for i and full stops)`, () => {
			const r = rigOf();
			r.tap([200, 220], { device });
			assert.equal(r.strokes.length, 1);
			assert.deepEqual(xy(r.strokes[0]!), [[200, 220]]);
			const [dot] = onPage(r);
			assert.deepEqual([dot!.kind, dot!.ops[0]!.op, dot!.ops[0]!.args.slice(0, 3)], ['fill', 'arc', [200, 220, 1]]);
		});
	}
	it('the dot shows as soon as the pen touches, before any move', () => {
		const r = rigOf();
		r.down([200, 200]);
		assert.equal(onLive(r)[0]!.kind, 'fill');
		r.up([200, 200]);
	});
	it('the dot has the colour of the pen', () => {
		const r = rigOf({ style: { color: '#d92525' } });
		r.tap([200, 200]);
		assert.equal(onPage(r)[0]!.color, '#d92525');
	});
	it('a dot held for long stays a dot and does not become a shape', () => {
		const r = rigOf();
		r.tap([200, 200], {}, 3000);
		assert.equal(r.strokes[0]!.shape, undefined);
		assert.equal(Notice.shown.length, 0);
	});
	it('a tap that slips a little stays a tiny mark at the same place', () => {
		const r = rigOf();
		r.down([200, 200]);
		r.move([200.3, 200.2]);
		r.up([200.3, 200.2]);
		assert.equal(r.strokes.length, 1);
		assert.ok(r.strokes[0]!.points.every((p) => near(p.x, 200, 0.5) && near(p.y, 200, 0.5)));
	});
	it('a row of quick dots stays a row of dots, one undo step each', () => {
		const r = rigOf();
		for (let i = 0; i < 6; i++) r.tap([100 + i * 10, 100], {}, 5);
		assert.equal(r.strokes.length, 6);
		assert.equal(r.steps(), 6);
	});
	it('a dot can be erased', () => {
		for (const eraserMode of ['precision', 'stroke'] as const) {
			const r = rigOf();
			r.tap([200, 200]);
			r.tool('eraser', { eraserMode });
			r.tap([203, 200]);
			assert.equal(r.strokes.length, 0, eraserMode);
		}
	});
	it('a dot can be lassoed and moved', { todo: 'BUG: the corner handles of a tiny selection cover all of it, dragging resizes instead of moving' }, () => {
		const r = rigOf();
		r.tap([200, 200]);
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[150, 150], [250, 250]]);
		r.drag([[200, 200], [240, 210]]);
		assert.deepEqual(xy(r.strokes[0]!), [[240, 210]]);
	});
	it('dots are visible in page previews', () => {
		const rec = recordingContext();
		drawWholePage(rec.ctx, { ...rigOf().page, strokes: [ink([[200, 200]])] } as NotebookPage, 0.07, () => null, true);
		const m = marks(rec.calls).at(-1)!;
		assert.ok(m.width * 0.07 >= 0.99, 'at least one pixel wide');
		assert.notDeepEqual(m.ops[0]!.args, m.ops.at(-1)!.args, 'a line without length would not be painted');
	});
});

describe('pen: keep still to straighten', () => {
	for (const [name, a, b] of [['level', [100, 100], [300, 100]], ['upright', [100, 100], [100, 400]], ['slanted', [300, 300], [100, 120]]] as [string, XY, XY][]) {
		it(`a shaky ${name} line becomes straight from its first to its last point`, () => {
			const r = rigOf();
			const line = along([a, b], 20).map(([x, y], i, all) => (i === 0 || i === all.length - 1 ? [x, y] : [x + Math.sin(i) * 3, y + Math.cos(i) * 3]) as XY);
			const s = hold(r, line);
			assert.equal(s.shape!.type, 'line');
			assert.deepEqual([role(s, 'start')!.x, role(s, 'start')!.y, role(s, 'end')!.x, role(s, 'end')!.y].map(Math.round), [...a, ...b]);
			const m = repaint(r)[0]!;
			assert.deepEqual(m.ops.map((o) => o.op), ['moveTo', 'lineTo']);
		});
	}
	it('a round loop becomes a perfect circle', () => {
		const s = hold(rigOf(), round(300, 300, 80, 84));
		assert.equal(s.shape!.type, 'circle');
		assert.equal(s.shape!.radiusX, s.shape!.radiusY);
		assert.ok(near(s.shape!.center!.x, 300, 2) && near(s.shape!.center!.y, 300, 2));
	});
	it('a clearly flat loop stays an ellipse', () => {
		const s = hold(rigOf(), round(300, 300, 120, 60));
		assert.equal(s.shape!.type, 'circle');
		assert.ok(near(s.shape!.radiusX!, 120, 2) && near(s.shape!.radiusY!, 60, 2));
	});
	it('a wobbly box becomes a rectangle with level edges', () => {
		const s = hold(rigOf(), along([[100, 100], [303, 104], [300, 203], [98, 199], [100, 100]]));
		assert.equal(s.shape!.type, 'rectangle');
		const c = s.shape!.handles.filter((h) => h.role === 'corner');
		assert.equal(c[0]!.y, c[1]!.y);
		assert.equal(c[1]!.x, c[2]!.x);
	});
	it('three corners become a triangle', () => {
		assert.equal(hold(rigOf(), along([[200, 100], [300, 280], [100, 280], [200, 100]])).shape!.type, 'triangle');
	});
	it('five corners become a five-sided shape', () => {
		const house: XY[] = [[200, 100], [320, 200], [320, 400], [80, 400], [80, 200], [200, 100]];
		const s = hold(rigOf(), along(house, 10));
		assert.equal(s.shape!.type, 'polygon');
		assert.equal(s.shape!.handles.filter((h) => h.role === 'corner').length, 5);
	});
	it('a wide bow becomes a smooth curve through its highest point', () => {
		const bow = round(200, 200, 100, 100, Math.PI, 0.3, 30);
		const r = rigOf();
		const s = hold(r, bow);
		assert.equal(s.shape!.type, 'line');
		assert.ok(near(Math.hypot(role(s, 'mid')!.x - 200, role(s, 'mid')!.y - 200), 100, 1));
		assert.equal(repaint(r)[0]!.ops[1]!.op, 'quadraticCurveTo');
	});
	it('lifted before the time is up, the line stays as drawn', () => {
		const s = hold(rigOf(), along(LINE), 400);
		assert.equal(s.shape, undefined);
	});
	for (const [set, tooShort, enough] of [[250, 200, 260], [800, 700, 820], [0, 120, 160]] as const) {
		it(`with a hold time of ${set} ms, ${tooShort} ms is too short and ${enough} ms enough`, () => {
			assert.equal(hold(rigOf({ ink: { shapeHoldMs: set } }), along(LINE), tooShort).shape, undefined);
			assert.equal(hold(rigOf({ ink: { shapeHoldMs: set } }), along(LINE), enough).shape?.type, 'line');
		});
	}
	it('switched off in the settings, nothing is ever straightened', () => {
		assert.equal(hold(rigOf({ ink: { shapeRecognition: false } }), along(LINE), 5000).shape, undefined);
	});
	it('works with mouse and finger too', () => {
		for (const device of ['mouse', 'touch'] as const) assert.equal(hold(rigOf(), along(LINE), 600, { device }).shape?.type, 'line', device);
	});
	it('a pause while writing on resets the clock: only a real rest counts', () => {
		const r = rigOf();
		r.down([100, 100]);
		for (let i = 1; i <= 6; i++) { r.win.wait(300); r.move([100 + i * 30, 100]); }
		r.up([280, 100]);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('the natural tremble of a resting pen does not prevent it', () => {
		const r = rigOf();
		trace(r, along(LINE));
		for (let i = 0; i < 12; i++) { r.win.wait(50); r.move([300 + (i % 2) * 2, 100 + (i % 3)]); }
		r.up([300, 100]);
		assert.equal(r.strokes[0]!.shape?.type, 'line');
	});
	it('a message tells what was recognised', () => {
		hold(rigOf(), along(LINE));
		assert.deepEqual(Notice.shown, ['Line straightened']);
		hold(rigOf(), round(300, 300, 80));
		assert.deepEqual(Notice.shown, ['Circle straightened']);
	});
	it('the clean shape shows at once, while the pen is still down', () => {
		const r = rigOf();
		trace(r, along(LINE).map(([x, y], i) => [x, y + (i % 2)] as XY));
		wipe(r);
		r.win.wait(600);
		assert.deepEqual(onLive(r).at(-1)!.ops.map((o) => o.op), ['moveTo', 'lineTo']);
		r.up([300, 100]);
	});
	it('moving on after the snap turns the end of the line', () => {
		const r = rigOf();
		trace(r, along(LINE));
		r.win.wait(600);
		r.move([300, 300]);
		r.up([300, 300]);
		const s = r.strokes[0]!;
		assert.deepEqual([role(s, 'start')!.x, role(s, 'start')!.y, role(s, 'end')!.x, role(s, 'end')!.y], [100, 100, 300, 300]);
		assert.deepEqual([role(s, 'mid')!.x, role(s, 'mid')!.y], [200, 200]);
	});
	it('moving on after the snap grows a circle around its centre', () => {
		const r = rigOf();
		trace(r, round(300, 300, 80));
		r.win.wait(600);
		r.move([460, 300]);
		r.up([460, 300]);
		const c = r.strokes[0]!.shape!;
		assert.ok(near(c.radiusX!, 160, 2) && near(c.center!.x, 300, 1));
	});
	it('an ellipse keeps its proportions while it is resized', () => {
		const r = rigOf();
		trace(r, round(300, 300, 120, 60));
		r.win.wait(600);
		r.move([360, 300]);
		r.up([360, 300]);
		const c = r.strokes[0]!.shape!;
		assert.ok(near(c.radiusX! / c.radiusY!, 2, 0.05) && near(c.radiusX!, 60, 2));
	});
	it('a triangle dragged onto its centre does not vanish', () => {
		const r = rigOf();
		trace(r, along([[200, 100], [300, 280], [100, 280], [200, 100]]));
		r.win.wait(600);
		r.move([200, 220]);
		r.up([200, 220]);
		const xs = r.strokes[0]!.shape!.handles.map((h) => h.x);
		assert.ok(Math.max(...xs) - Math.min(...xs) > 20);
	});
	it('a rectangle drawn from its corner follows the pen when dragged on', () => {
		const r = rigOf();
		trace(r, along([[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]]));
		r.win.wait(600);
		r.move([50, 80]);
		r.up([50, 80]);
		const c = r.strokes[0]!.shape!.handles.filter((h) => h.role === 'corner');
		assert.deepEqual([c[0]!.x, c[0]!.y, c[2]!.x, c[2]!.y], [50, 80, 350, 220]);
	});
	it('a box begun in the middle of an edge keeps its size when the pen trembles', () => {
		const r = rigOf();
		trace(r, along([[200, 100], [300, 100], [300, 200], [100, 200], [100, 100], [200, 100]]));
		r.win.wait(600);
		r.move([201, 100]);
		r.up([201, 100]);
		const xs = r.strokes[0]!.shape!.handles.filter((h) => h.role === 'corner').map((h) => h.x);
		assert.ok(Math.max(...xs) - Math.min(...xs) > 190);
	});
	it('a tilted square stays tilted when the pen trembles', () => {
		const r = rigOf();
		trace(r, along([[200, 100], [300, 200], [200, 300], [100, 200], [200, 100]]));
		r.win.wait(600);
		r.move([201, 100]);
		r.up([201, 100]);
		const xs = r.strokes[0]!.shape!.handles.filter((h) => h.role === 'corner').map((h) => h.x);
		assert.ok(Math.max(...xs) - Math.min(...xs) > 190);
	});
	it('a recognised curve stays a curve when the pen trembles', () => {
		const r = rigOf();
		const bow = round(200, 200, 100, 100, Math.PI, 0.3, 30);
		trace(r, bow);
		r.win.wait(600);
		const end: XY = [bow.at(-1)![0] + 0.6, bow.at(-1)![1]];
		r.move(end);
		r.up(end);
		const s = r.strokes[0]!;
		assert.ok(Math.hypot(role(s, 'mid')!.x - 200, role(s, 'mid')!.y - 200) > 90);
	});
	it('a short line (4 to 5 letters wide) is straightened as well', () => {
		for (const length of [25, 40, 48]) assert.equal(hold(rigOf(), along([[100, 100], [100 + length, 100]])).shape?.type, 'line', `${length} px`);
	});
	it('an open zigzag does not become a box that crosses itself', () => {
		const s = hold(rigOf(), along([[100, 100], [300, 120], [100, 140], [300, 160]]));
		assert.notEqual(s.shape?.type, 'rectangle');
	});
	it('a tiny loop, like the letter o, stays handwriting', () => {
		assert.equal(hold(rigOf(), round(200, 200, 3)).shape, undefined);
	});
	it('a scribble that is no shape stays as drawn', () => {
		const s = hold(rigOf(), along([[100, 100], [140, 250], [170, 90], [210, 260], [240, 100], [280, 260], [310, 90], [350, 250], [250, 170], [130, 180], [340, 200], [110, 130]]));
		assert.equal(s.shape, undefined);
	});
	it('the line after a straightened one is free handwriting again', () => {
		const r = rigOf();
		hold(r, along(LINE));
		r.drag([[100, 400], [200, 430]]);
		assert.equal(r.strokes[1]!.shape, undefined);
	});
	it('a straightened line has an even width, whatever the pressure was', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2 }, style: { width: 6 } });
		const s = hold(r, along(LINE), 600, { pressure: 1 });
		assert.equal(s.style.pressureSensitivity, undefined);
		assert.deepEqual([repaint(r)[0]!.kind, repaint(r)[0]!.width], ['stroke', 6]);
	});
	it('a straightened shape is outlined, not filled, unless filling is chosen', () => {
		const plain = rigOf();
		hold(plain, round(300, 300, 80));
		assert.deepEqual(repaint(plain).map((m) => m.kind), ['stroke']);
		const filled = rigOf({ style: { hasFill: true, fillColor: '#ffee00', fillOpacity: 0.4 } });
		hold(filled, round(300, 300, 80));
		const [area, line] = repaint(filled);
		assert.deepEqual([area!.kind, area!.color, area!.alpha, line!.kind], ['fill', '#ffee00', 0.4, 'stroke']);
	});
	it('the new shape has handles, and the pen can go on writing without tapping them away', () => {
		const r = rigOf();
		hold(r, round(300, 300, 80));
		assert.ok(r.find('betternotebook-shape-handle').length >= 2);
		r.drag([[500, 600], [600, 600]]);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.find('betternotebook-shape-handle').length, 0);
	});
	it('leaving the window during the hold leaves neither line nor message', () => {
		const r = rigOf();
		trace(r, along(LINE));
		r.win.listeners.run({ type: 'blur' } as never, false);
		r.win.wait(2000);
		assert.equal(r.strokes.length, 0);
		assert.equal(Notice.shown.length, 0);
	});
	it('nothing snaps after the pen was lifted', () => {
		const r = rigOf();
		r.drag(LINE);
		r.win.wait(2000);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('straighten and undo: one step takes the whole shape away, redo brings the clean shape', () => {
		const r = rigOf();
		hold(r, along(LINE));
		r.undo();
		assert.equal(r.strokes.length, 0);
		assert.equal(r.find('betternotebook-shape-handle').length, 0);
		r.redo();
		assert.equal(r.strokes[0]!.shape?.type, 'line');
		assert.equal(r.steps(), 1);
	});
	it('strong smoothing does not stop straightening', () => {
		const s = hold(rigOf({ ink: { smoothing: 0.85 } }), along([[100, 100], [400, 100]], 40));
		assert.equal(s.shape?.type, 'line');
	});
});

describe('shape recognition: how people really draw', () => {
	const square: XY[] = [[100, 100], [300, 100], [300, 300], [100, 300]];
	it('a square is found from every starting corner and in both directions', () => {
		for (let k = 0; k < 4; k++) {
			const turned = [...square.slice(k), ...square.slice(0, k)];
			for (const way of [turned, [turned[0]!, ...turned.slice(1).reverse()]]) {
				assert.equal(recognizeShape(pts(along([...way, way[0]!])))?.type, 'rectangle', `corner ${k}`);
			}
		}
	});
	it('a circle is found wherever it begins, either way round', () => {
		for (const from of [0, 1, 2.5, 4]) for (const turn of [1, -1]) assert.equal(recognizeShape(pts(round(300, 300, 70, 70, from, turn)))?.type, 'circle');
	});
	it('a circle whose ends overlap or leave a gap is still a circle', () => {
		for (const turn of [0.93, 1.08]) assert.equal(recognizeShape(pts(round(300, 300, 70, 70, 0, turn)))?.type, 'circle', String(turn));
	});
	it('a box that is not quite closed is still a rectangle', () => {
		assert.equal(recognizeShape(pts(along([...square, [100, 125]])))?.type, 'rectangle');
	});
	it('a large box may stay open by more than a thumb and is still a rectangle', () => {
		assert.equal(recognizeShape(pts(along([[100, 100], [600, 100], [600, 500], [100, 500], [100, 220]])))?.type, 'rectangle');
	});
	it('a box with one corner cut off keeps all five corners', () => {
		const c = recognizeShape(pts(along([[100, 100], [300, 100], [400, 200], [400, 400], [100, 400], [100, 100]], 20)))!;
		assert.deepEqual([c.type, c.handles.length], ['polygon', 5]);
	});
	it('a long wavy line stays a wavy line', () => {
		const wave = Array.from({ length: 121 }, (_, i) => [100 + i * 4, 300 + Math.sin(i / 3) * 80] as XY);
		assert.equal(recognizeShape(pts(wave)), null);
	});
	it('a tilted box keeps its tilt', () => {
		const c = recognizeShape(pts(along([[200, 100], [300, 200], [200, 300], [100, 200], [200, 100]])))!;
		assert.equal(c.type, 'rectangle');
		assert.ok(near(c.handles[0]!.x, 200, 1) && near(c.handles[0]!.y, 100, 1));
	});
	it('a leaning quadrilateral keeps its corners', () => {
		const c = recognizeShape(pts(along([[150, 100], [350, 100], [250, 250], [50, 250], [150, 100]])))!;
		assert.ok(c.handles.some((h) => near(h.x, 50, 2)) && c.handles.some((h) => near(h.x, 350, 2)));
	});
	it('six corners are kept as six', () => {
		const c = recognizeShape(pts(along([[100, 100], [200, 100], [200, 250], [350, 250], [350, 400], [100, 400], [100, 100]], 10)))!;
		assert.equal(c.type, 'polygon');
		assert.equal(c.handles.length, 6);
	});
	it('a small circle (20 to 50 px across) is a circle, not a box', () => {
		for (const radius of [12, 18, 25]) assert.equal(recognizeShape(pts(round(300, 300, radius)))?.type, 'circle', `radius ${radius}`);
	});
	it('middling and page-wide circles are both found, at their size', () => {
		for (const radius of [40, 380]) assert.ok(near(recognizeShape(pts(round(397, 500, radius)))!.radiusX!, radius, 2));
	});
	it('the drawn points are not changed by recognising them', () => {
		const line = pts(along([...square, square[0]!]));
		const copy = structuredClone(line);
		recognizeShape(line);
		assert.deepEqual(line, copy);
	});
	it('hundreds of points on one spot are no shape', () => {
		assert.equal(recognizeShape(Array.from({ length: 500 }, () => pt(50, 50))), null);
	});
	it('a stroke of 20,000 points is judged quickly', () => {
		const t0 = process.hrtime.bigint();
		recognizeShape(pts(round(400, 400, 300, 300, 0, 1, 20000)));
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 1000);
	});
	it('damaged points (NaN, Infinity) neither throw nor hang', () => {
		for (const bad of [Number.NaN, Infinity, 1e308]) assert.doesNotThrow(() => recognizeShape([pt(1, 1), pt(bad, 5), pt(90, 90), pt(3, bad), pt(1, 1)]));
	});
	it('simplifying keeps first and last point and never invents points', () => {
		const line = pts(along([[0, 0], [100, 80], [200, 0], [210, 90]], 15));
		const less = ramerDouglasPeucker(line, 4);
		assert.equal(less[0], line[0]);
		assert.equal(less.at(-1), line.at(-1));
		assert.ok(less.length < 8 && less.every((p) => line.includes(p)));
	});
	it('simplifying drops nothing that sticks out more than allowed', () => {
		const line = pts(round(0, 0, 100, 100, 0, 0.7, 200));
		const less = ramerDouglasPeucker(line, 3);
		for (const p of line) {
			const gap = Math.min(...less.slice(1).map((b, i) => {
				const a = less[i]!;
				const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)));
				return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
			}));
			assert.ok(gap <= 3.001);
		}
	});
	it('a loop that ends where it began is not reduced to one spot', () => {
		assert.ok(ramerDouglasPeucker(pts(round(0, 0, 50)), 5).length > 4);
	});
});

describe('pen: what is painted and redrawn', () => {
	it('while writing, the page itself is not touched: only the live layer changes', () => {
		const r = rigOf({ page: { strokes: [ink([[10, 10], [700, 1000]])] } });
		wipe(r);
		trace(r, LINE);
		r.win.frame();
		assert.equal(r.canvas.calls.length, 0);
		assert.ok(onLive(r).length > 0);
	});
	it('many moves within one frame are painted once', () => {
		const r = rigOf();
		r.down([100, 100]);
		wipe(r);
		for (let i = 1; i <= 30; i++) r.move([100 + i * 5, 100]);
		assert.equal(onLive(r).length, 0);
		r.win.frame();
		assert.equal(onLive(r).length, 1);
	});
	it('the finished line is painted on the page before the preview disappears', () => {
		const r = rigOf();
		trace(r, LINE);
		r.win.frame();
		wipe(r);
		const order: string[] = [];
		const live = liveEl(r)!;
		const watch = (calls: Call[], name: string) => { const push = calls.push.bind(calls); calls.push = (...c: Call[]) => { c.forEach((x) => order.push(`${name}:${x.op}`)); return push(...c); }; };
		watch(r.canvas.calls, 'page');
		watch(live.calls, 'live');
		r.up([300, 100]);
		assert.ok(order.indexOf('page:stroke') >= 0 && order.indexOf('page:stroke') < order.indexOf('live:clearRect'));
	});
	it('nothing of the preview stays: the wiped area holds all that was painted, also at full pressure', () => {
		const r = rigOf({ ink: { pressureSensitivity: 0.5 }, style: { width: 20 } });
		trace(r, [[200, 200], [350, 260], [420, 180]], { pressure: 1 });
		r.win.frame();
		const box = reach(onLive(r).at(-1)!.ops);
		wipe(r);
		r.up([420, 180]);
		const [x, y, w, h] = liveEl(r)!.calls.find((c) => c.op === 'clearRect')!.args as number[];
		assert.ok(x! <= box.minX && y! <= box.minY && x! + w! >= box.maxX && y! + h! >= box.maxY);
	});
	it('a new line is added without wiping or repainting the page', () => {
		const r = rigOf({ page: { strokes: Array.from({ length: 50 }, (_, i) => ink([[10, i * 20], [700, i * 20]])) } });
		wipe(r);
		r.drag(LINE);
		assert.equal(onPage(r).length, 1);
		assert.ok(!r.canvas.calls.some((c) => c.op === 'fillRect'));
	});
	it('the line looks the same after a full redraw as when it was finished', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2, smoothing: 0.35 } });
		r.drag([[100, 100], [200, 160], [300, 90]], { pressure: 0.7 });
		const strip = ({ at: _at, path: _path, ...m }: Mark) => m;
		const first = strip(onPage(r)[0]!);
		assert.deepEqual(strip(repaint(r)[0]!), first);
	});
	it('later ink lies over earlier ink', () => {
		const r = rigOf();
		for (const color of ['#000001', '#000002', '#000003']) { r.style({ color }); r.drag(LINE); }
		assert.deepEqual(repaint(r).map((m) => m.color), ['#000001', '#000002', '#000003']);
	});
	it('ink under a picture in front is painted below it straight away', () => {
		const r = rigOf({ page: { images: [picture(150, 50, 100, 100, { layer: 'front', isLocked: true })] } });
		wipe(r);
		r.drag(LINE);
		const lineAt = onPage(r)[0]!.at;
		const imageAt = r.canvas.calls.findIndex((c) => c.op === 'drawImage');
		assert.ok(imageAt > lineAt);
	});
	it('ink beside a picture in front does not repaint that picture', () => {
		const r = rigOf({ page: { images: [picture(500, 700, 100, 100, { layer: 'front', isLocked: true })] } });
		wipe(r);
		r.drag(LINE);
		assert.ok(!r.canvas.calls.some((c) => c.op === 'drawImage'));
	});
	it('ink lies over a picture that is behind', () => {
		const r = rigOf({ page: { images: [picture(150, 50, 100, 100, { isLocked: true })], strokes: [ink(LINE)] } });
		const line = repaint(r)[0]!.at;
		assert.ok(r.canvas.calls.findIndex((c) => c.op === 'drawImage') < line);
	});
	it('erasing repaints only around the erased line, not lines far away', () => {
		const r = rigOf({ page: { strokes: [ink(LINE), ink([[100, 900], [300, 900]])] } });
		repaint(r);
		wipe(r);
		r.tool('eraser');
		r.drag([[200, 90], [200, 110]]);
		assert.ok(onPage(r).length > 0);
		assert.ok(onPage(r).every((m) => reach(m.ops).maxY < 200));
		const area = r.canvas.calls.find((c) => c.op === 'rect')!.args as number[];
		assert.ok(area[1]! + area[3]! < 200);
	});
	it('at 200 % the page has twice the pixels, and ink is scaled to them', () => {
		const r = rigOf({ zoom: 2 });
		assert.deepEqual([r.canvas.width, r.canvas.height], [1588, 2246]);
		wipe(r);
		r.drag(LINE);
		assert.deepEqual(r.canvas.calls.find((c) => c.op === 'setTransform')!.args, [2, 0, 0, 2, 0, 0]);
	});
	it('the preview has the same resolution as the page after zooming', () => {
		const r = rigOf();
		r.drag(LINE);
		r.pc.setZoom(2);
		r.down([100, 100]);
		assert.deepEqual([liveEl(r)!.width, liveEl(r)!.height], [r.canvas.width, r.canvas.height]);
		r.up([100, 100]);
	});
	it('strong zoom does not blow up the memory: the pixel limit of each quality holds', () => {
		const pixels = (['performance', 'balanced', 'quality'] as const).map((renderQuality) => {
			const r = rigOf({ zoom: 10, ink: { renderQuality } });
			return r.canvas.width * r.canvas.height;
		});
		[2.5e6, 5e6, 10e6].forEach((limit, i) => assert.ok(pixels[i]! <= limit * 1.1 && pixels[i]! > limit * 0.8, `${pixels[i]}`));
	});
	it('an unknown quality from a damaged settings file falls back to a safe limit', () => {
		const r = rigOf({ zoom: 10, ink: { renderQuality: 'ultra' as never } });
		const px = r.canvas.width * r.canvas.height;
		assert.ok(px > 0 && px < 6e6, `${px} px`);
	});
	it('a page out of view holds no pixels and paints nothing', () => {
		const r = rigOf();
		r.drag(LINE);
		r.pc.setVisibility(false);
		assert.equal(r.canvas.width * r.canvas.height, 0);
		wipe(r);
		r.pc.redrawAll();
		r.win.frame();
		assert.equal(r.canvas.calls.length, 0);
	});
	it('a moved line is painted at its new place, not from the old drawing', () => {
		const r = rigOf();
		r.drag(LINE);
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[50, 50], [350, 150]]);
		r.drag([[200, 100], [200, 400]]);
		assert.ok(near(reach(repaint(r)[0]!.ops).minY, 400, 1));
	});
	it('while a line is dragged with the lasso it is painted where it is in every frame', () => {
		const r = rigOf();
		r.drag(LINE);
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[50, 50], [350, 150]]);
		r.down([200, 100]);
		for (const y of [200, 300, 400]) {
			r.move([200, y]);
			wipe(r);
			r.win.frame();
			r.pc.redrawAll();
			r.win.frame();
			assert.ok(near(reach(onPage(r).at(-1)!.ops).minY, y, 1), `at ${y}`);
		}
		r.up([200, 400]);
	});
	it('redrawing unchanged ink reuses its prepared outline', () => {
		const r = rigOf();
		r.drag(LINE);
		assert.equal(repaint(r)[0]!.path, repaint(r)[0]!.path);
	});
	it('export draws exactly the line one sees on the page', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2 } });
		r.drag([[100, 100], [200, 160], [300, 90]], { pressure: 0.7 });
		const rec = recordingContext();
		drawStroke(rec.ctx, r.strokes[0]!, false, false);
		const [m] = marks(rec.calls);
		assert.deepEqual([m!.kind, m!.ops], ['fill', onPage(r)[0]!.ops]);
	});
	it('a line between two points is straight; more points make one unbroken curve through both ends', () => {
		const rec = recordingContext();
		drawFreehandStroke(rec.ctx, ink(LINE));
		drawFreehandStroke(rec.ctx, ink([[0, 0], [10, 20], [20, 0], [30, 20]]));
		const [two, many] = marks(rec.calls);
		assert.deepEqual(two!.ops.map((o) => o.op), ['moveTo', 'lineTo']);
		assert.equal(many!.ops.filter((o) => o.op === 'moveTo').length, 1);
		assert.deepEqual([many!.ops[0]!.args, many!.ops.at(-1)!.args], [[0, 0], [30, 20]]);
	});
	it('drawing leaves the canvas state as it was', () => {
		const rec = recordingContext();
		drawStroke(rec.ctx, ink(LINE));
		drawStroke(rec.ctx, ink([[5, 5]]));
		drawStroke(rec.ctx, rectShape(0, 0, 50, 50));
		let depth = 0;
		for (const c of rec.calls) { if (c.op === 'save') depth++; if (c.op === 'restore') assert.ok(--depth >= 0); }
		assert.equal(depth, 0);
	});
});

describe('pen: undo, redo and the eraser', () => {
	it('every stroke is one step, taken back in reverse order', () => {
		const r = rigOf();
		for (const y of [100, 200, 300]) r.drag([[100, y], [300, y]]);
		r.undo();
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [100, 200]);
		r.undo();
		r.undo();
		assert.equal(r.strokes.length, 0);
		assert.ok(!r.undo());
	});
	it('redo brings back the very same line', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2 } });
		r.drag(LINE, { pressure: 0.3 });
		const before = structuredClone(r.strokes[0]!);
		r.undo();
		r.redo();
		assert.deepEqual(r.strokes[0], before);
	});
	it('a new line after undo makes redo impossible', () => {
		const r = rigOf();
		r.drag(LINE);
		r.undo();
		r.drag([[100, 200], [300, 200]]);
		assert.ok(!r.redo());
		assert.equal(r.strokes.length, 1);
	});
	it('undo wipes the line from the canvas, redo paints it again', () => {
		const r = rigOf();
		r.drag(LINE);
		wipe(r);
		r.undo();
		assert.equal(onPage(r).length, 0);
		assert.ok(r.canvas.calls.some((c) => c.op === 'fillRect'));
		r.redo();
		assert.equal(onPage(r).length, 1);
	});
	it('undo while a line is being drawn takes back the previous one; the running line survives', () => {
		const r = rigOf();
		r.drag(LINE);
		trace(r, [[100, 500], [300, 500]]);
		r.undo();
		r.up([300, 500]);
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [500]);
	});
	it('the eraser splits a line; the pieces keep colour, width and pressure', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2 }, style: { color: '#1a56db', width: 5 } });
		r.drag(LINE, { pressure: 0.8 });
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		assert.equal(r.strokes.length, 2);
		for (const s of r.strokes) {
			assert.deepEqual([s.style.color, s.style.width, s.style.pressureSensitivity], ['#1a56db', 5, 2]);
			assert.ok(s.points.every((p) => near(p.pressure, 0.8, 1e-9)));
		}
		assert.ok(r.strokes[0]!.points.at(-1)!.x < 190 && r.strokes[1]!.points[0]!.x > 210);
	});
	it('erasing does not alter the original line: undo gives back the same object', () => {
		const r = rigOf();
		r.drag(LINE);
		const original = r.strokes[0]!;
		const copy = structuredClone(original);
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		r.undo();
		assert.equal(r.strokes[0], original);
		assert.deepEqual(original, copy);
	});
	it('a locked line resists the eraser', () => {
		const r = rigOf({ page: { strokes: [ink(LINE, { isLocked: true })] } });
		r.tool('eraser', { eraserMode: 'stroke' });
		r.drag([[200, 60], [200, 140]]);
		assert.equal(r.strokes.length, 1);
	});
	it('the pen adds a line without touching the strokes that were there', () => {
		const first = ink(LINE);
		const r = rigOf({ page: { strokes: [first] } });
		const copy = structuredClone({ ...first, bbox: undefined });
		r.drag([[100, 200], [300, 200]]);
		assert.equal(r.strokes[0], first);
		assert.deepEqual({ ...first, bbox: undefined }, copy);
	});
});

describe('pen: saved files, damaged files and hostile content', () => {
	const load = (strokes: unknown): NotebookPage => {
		const doc = JSON.parse(new NotebookEngine().serialize()) as { pages: Record<string, unknown>[] };
		doc.pages[0]!.strokes = strokes;
		return NotebookEngine.deserialize(JSON.stringify(doc)).pages[0]!;
	};
	const plain = (over: object = {}) => ({ ...JSON.parse(JSON.stringify(ink(LINE))) as object, ...over });
	/** Opens the page and writes on it: how a person meets a damaged file. */
	const openAndWrite = (strokes: unknown) => {
		const r = rigOf({ page: { strokes: load(strokes).strokes } });
		r.pc.redrawAll();
		r.win.frame();
		r.drag([[100, 600], [300, 600]]);
		assert.ok(r.strokes.some((s) => s?.points?.[0]?.y === 600), 'one can still write');
		return r;
	};
	it('ink comes back from the file unchanged and looks the same', () => {
		const r = rigOf({ ink: { pressureSensitivity: 2, smoothing: 0.35 }, style: { dashStyle: 'solid', color: '#1a56db' } });
		r.drag([[100, 100], [200, 160], [300, 90]], { pressure: 0.7 });
		const [seen] = repaint(r);
		const again = rigOf({ page: { strokes: NotebookEngine.deserialize(r.engine.serialize()).pages[0]!.strokes } });
		assert.deepEqual(repaint(again)[0]!.ops, seen!.ops);
	});
	for (const [name, bad] of [
		['an empty entry', null], ['a text instead of a stroke', 'x'], ['a stroke without points', plain({ points: undefined })],
		['a stroke without style', plain({ style: undefined })], ['an empty point', plain({ points: [null, { x: 1, y: 1 }] })],
		['a shape without handles', plain({ shape: { type: 'rectangle', isClosed: true } })],
	] as [string, unknown][]) {
		it(`${name} in the file does not make the page unusable`, () => {
			const r = openAndWrite([bad, plain()]);
			assert.ok(repaint(r).length >= 2, 'the healthy line shows');
		});
	}
	it('a list of strokes that is no list does not make the page unusable', () => {
		openAndWrite({ length: 3 });
	});
	it('a wrong remembered area in the file does not hide the line', () => {
		const r = rigOf({ page: { strokes: load([plain({ bbox: {} })]).strokes } });
		assert.equal(repaint(r).length, 1);
	});
	it('missing coordinates (NaN is saved as null) leave the other ink and writing intact', () => {
		const r = openAndWrite([plain({ points: [{ x: null, y: null }, { x: 5, y: 5 }] }), plain()]);
		assert.ok(repaint(r).some((m) => m.ops[0]!.args[0] === 100));
	});
	it('gigantic coordinates are drawn without hanging', () => {
		const t0 = process.hrtime.bigint();
		openAndWrite([plain({ points: [{ x: 1e308, y: -1e308, pressure: 0.5, time: 0 }, { x: -1e308, y: 1e308, pressure: 0.5, time: 0 }] })]);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 1000);
	});
	it('negative, zero and gigantic widths do not stop the page', () => {
		const strokes = [-5, 0, 1e308].map((width) => plain({ style: { color: '#000000', width, tool: 'pen', smoothing: 0 } }));
		openAndWrite(strokes);
	});
	it('an empty stroke paints nothing and disturbs nothing', () => {
		const r = openAndWrite([plain({ points: [] }), plain()]);
		assert.equal(repaint(r).length, 2);
	});
	it('a stroke of 200,000 points opens within a moment', () => {
		const points = Array.from({ length: 200_000 }, (_, i) => ({ x: i % 700, y: (i * 7) % 1000, pressure: 0.5, time: i }));
		const page = load([plain({ points })]);
		const t0 = process.hrtime.bigint();
		const r = rigOf({ page: { strokes: page.strokes } });
		assert.equal(repaint(r).length, 1);
		assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 2500);
	});
	it('script text as colour or id only ever reaches the canvas, never the page elements', () => {
		const evil = '"><img src=x onerror=alert(1)>';
		const r = rigOf({ page: { strokes: load([plain({ id: evil, style: { color: evil, width: 2, tool: 'pen', smoothing: 0 } })]).strokes } });
		r.pc.refresh();
		r.win.frame();
		for (const el of r.pageEl.querySelectorAll('*')) {
			const all = [el.textContent, el.title, ...el.attrs.values(), ...Object.values(el.style as object)].join(' ');
			assert.ok(!all.includes('onerror'));
			assert.notEqual(el.tag, 'img');
		}
	});
	it('a "__proto__" key in a stroke changes no other object', () => {
		const raw = JSON.stringify(plain()).replace('{', '{"__proto__":{"polluted":true},');
		const doc = new NotebookEngine().serialize().replace('"strokes":[]', `"strokes":[${raw}]`);
		const r = rigOf({ page: { strokes: NotebookEngine.deserialize(doc).pages[0]!.strokes } });
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		assert.equal(({} as { polluted?: boolean }).polluted, undefined);
		assert.equal(r.strokes.length, 2);
	});
	it('a pressed line resized with the lasso keeps an area that holds all its ink', { todo: 'BUG: scaling measures pressure strokes with the plain width; at sensitivity below 0.7 the rim is cut off or left behind' }, () => {
		const r = rigOf({ ink: { pressureSensitivity: 0.5 }, style: { width: 20 } });
		r.drag([[200, 200], [400, 200]], { pressure: 1 });
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[120, 120], [480, 280]]);
		r.lasso.startScaling('br');
		r.lasso.updateScaling(600, 260);
		r.lasso.finishScaling();
		const s = r.strokes[0]!;
		const seen = reach(repaint(r)[0]!.ops);
		assert.ok(s.points.at(-1)!.x > 401, 'it was resized');
		assert.ok(seen.minY >= s.bbox!.minY - 2 && seen.maxY <= s.bbox!.maxY + 2);
	});
	it('erasing on a line that reaches 100,000 pixels beyond the page does not flood the memory', () => {
		const r = rigOf({ page: { strokes: [ink([[-1e5, 100], [1e5, 100]])] } });
		r.tool('eraser');
		r.tap([200, 100]);
		assert.ok(r.strokes.reduce((sum, s) => sum + s.points.length, 0) < 5000);
	});
	it('the remembered area is wide enough for every pen style', () => {
		const style = { color: '#000000', width: 10, tool: 'pen' as const, smoothing: 0 };
		assert.ok(strokeBoundsPadding(style) >= 5);
		assert.ok(strokeBoundsPadding({ ...style, pressureSensitivity: 0.5 }) >= 5 * pressureFactor(1, 0.5));
	});
});
