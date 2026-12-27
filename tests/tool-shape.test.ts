import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ink, near, pageRig, picture, rectShape, RigElement, PageRig, PressOptions, RigOptions, XY } from './helpers/page-rig';
import { recognizeShape } from '../src/utils/shape-recognizer';
import { dragEllipseHandle } from '../src/utils/ellipse-edit';
import { rotateShapeAbout, shapeCenter } from '../src/utils/rotation';
import { computeShapeBoundingBox, shapeOutlineBox } from '../src/utils/geometry';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { Menu, Modal, Notice, Setting } from './mocks/obsidian';
import type { DrawingTool, GeometricShape, Point, Stroke } from '../src/types';

// The rig knows class selectors only; the page looks its handles up by attribute. Like a browser,
// a selector that is not well formed throws.
const plainQuery = RigElement.prototype.querySelector;
RigElement.prototype.querySelector = function (this: RigElement, sel: string): RigElement | null {
	if (!sel.startsWith('[')) return plainQuery.call(this, sel);
	const m = /^\[([\w-]+)="((?:[^"\\]|\\.)*)"\]$/.exec(sel);
	if (!m) throw new SyntaxError(`'${sel}' is not a valid selector`);
	return this.querySelectorAll('*').find((e) => e.attrs.get(m[1]!) === m[2]!.replace(/\\(.)/g, '$1')) ?? null;
};

// The mocked dialog does nothing: let it build its rows and close like in Obsidian.
interface Dialog { contentEl: RigElement; onOpen(): void; onClose(): void; close(): void }
let dialog: Dialog | null = null;
(Modal.prototype as unknown as { open(this: Dialog): void }).open = function () {
	Setting.all.length = 0;
	this.contentEl = new RigElement();
	dialog = this;
	this.onOpen();
};
(Modal.prototype as unknown as { close(this: Dialog): void }).close = function () {
	dialog = null;
	this.onClose();
};
const setting = (name: string) => {
	const s = Setting.all.filter((x) => x.name === name).at(-1);
	assert.ok(s, `the dialog has a row "${name}"`);
	return s.controls[0]! as unknown as { value: unknown; change: (v: unknown) => void };
};

const PEN: PressOptions = { device: 'pen' };
const FINGER: PressOptions = { device: 'touch' };
const MOUSE: PressOptions = { device: 'mouse' };

// ---- Sketches ----

/** Points along a path, about `step` px apart, with a repeatable hand tremor of up to `shake` px. */
function trace(path: XY[], shake = 0, step = 8): Point[] {
	const out: Point[] = [];
	const add = (x: number, y: number) => {
		const i = out.length;
		out.push({ x: x + shake * Math.sin(i * 1.9), y: y + shake * Math.cos(i * 2.7), pressure: 0.5, time: i * 8 });
	};
	for (let i = 0; i + 1 < path.length; i++) {
		const [a, b] = [path[i]!, path[i + 1]!];
		const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
		for (let k = 0; k < n; k++) add(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n);
	}
	add(...path.at(-1)!);
	return out;
}
/** Round path; `from` is the angle where the pen starts, `sweep` how far it goes. */
const oval = (cx: number, cy: number, rx: number, ry = rx, from = 0, sweep = Math.PI * 2): XY[] =>
	Array.from({ length: 49 }, (_, i) => [cx + rx * Math.cos(from + (sweep * i) / 48), cy + ry * Math.sin(from + (sweep * i) / 48)] as XY);
const BOX: XY[] = [[100, 100], [300, 100], [300, 200], [100, 200], [100, 100]];
const TRIANGLE: XY[] = [[200, 100], [300, 250], [100, 250], [200, 100]];
const DIAMOND: XY[] = [[300, 220], [380, 300], [300, 380], [220, 300], [300, 220]];
const STAR: XY[] = Array.from({ length: 11 }, (_, i) => {
	const r = i % 2 ? 40 : 100;
	return [300 + r * Math.sin((i * Math.PI) / 5), 300 - r * Math.cos((i * Math.PI) / 5)] as XY;
});
const turned = (path: XY[], deg: number, c: XY = [200, 150]): XY[] => {
	const a = (deg * Math.PI) / 180;
	return path.map(([x, y]) => [
		c[0] + (x - c[0]) * Math.cos(a) - (y - c[1]) * Math.sin(a),
		c[1] + (x - c[0]) * Math.sin(a) + (y - c[1]) * Math.cos(a),
	]);
};
const sketch = (path: XY[], shake = 0) => recognizeShape(trace(path, shake));

const at = (s: GeometricShape, id: string): XY => {
	const h = s.handles.find((x) => x.id === id);
	assert.ok(h, `handle ${id}`);
	return [h.x, h.y];
};
const corners = (s: GeometricShape): XY[] => s.handles.filter((h) => h.role === 'corner').map((h) => [h.x, h.y] as XY);
/** Same points in any order, within `tol`. */
function assertCorners(s: GeometricShape, want: XY[], tol = 0.01): void {
	const have = corners(s);
	assert.equal(have.length, want.length);
	for (const [x, y] of want) assert.ok(have.some((p) => Math.hypot(p[0] - x, p[1] - y) <= tol), `corner ${x},${y} in ${JSON.stringify(have)}`);
}
const assertAt = (p: XY, want: XY, tol = 0.01) => assert.ok(Math.hypot(p[0] - want[0], p[1] - want[1]) <= tol, `${p.join(',')} should be ${want.join(',')}`);

// ---- Shapes ready to be put on a page ----

const box = (x0 = 100, y0 = 300, x1 = 300, y1 = 400, over: Partial<Stroke> = {}): Stroke => rectShape(x0, y0, x1, y1, over);
function circle(cx: number, cy: number, rx: number, ry = rx, over: Partial<Stroke> = {}): Stroke {
	return ink([[cx, cy]], {
		shape: {
			type: 'circle', isClosed: true, center: { x: cx, y: cy }, radiusX: rx, radiusY: ry,
			handles: [
				{ id: 'h_center', x: cx, y: cy, role: 'corner' },
				{ id: 'h_rad_x', x: cx + rx, y: cy, role: 'radius' },
				{ id: 'h_rad_y', x: cx, y: cy + ry, role: 'radius' },
			],
		},
		...over,
	} as never);
}
function line(a: XY, b: XY, mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], over: Partial<Stroke> = {}): Stroke {
	return ink([a, b], {
		shape: {
			type: 'line', isClosed: false,
			handles: [
				{ id: 'h_start', x: a[0], y: a[1], role: 'start' },
				{ id: 'h_mid', x: mid[0], y: mid[1], role: 'mid' },
				{ id: 'h_end', x: b[0], y: b[1], role: 'end' },
			],
		},
		...over,
	} as never);
}
const poly = (type: 'triangle' | 'polygon', pts: XY[]): Stroke =>
	ink(pts, { shape: { type, isClosed: true, handles: pts.map(([x, y], i) => ({ id: `h_corner_${i}`, x, y, role: 'corner' as const })) } });

// ---- Using the page ----

const rigWith = (strokes: Stroke[], o: RigOptions = {}): PageRig => pageRig({ ...o, page: { ...o.page, strokes } });
/** A page with one shape that a finger tap has selected. */
function selected(s: Stroke, tapAt: XY, o: RigOptions = {}): PageRig {
	const r = rigWith([s], o);
	r.tap(tapAt, FINGER);
	assert.ok(handles(r).length > 0, 'the shape is selected');
	return r;
}
const handles = (r: PageRig) => r.find('betternotebook-shape-handle');
const handle = (r: PageRig, id: string): RigElement => {
	const el = handles(r).find((e) => e.attrs.get('data-handle-id') === id);
	assert.ok(el, `handle ${id} is shown`);
	return el;
};
const bars = (r: PageRig) => r.find('betternotebook-shape-floating-bar');
const button = (r: PageRig, text: string): RigElement => {
	const b = bars(r)[0]?.findAll('betternotebook-shape-bar-btn').find((x) => x.textContent.includes(text) || x.title === text);
	assert.ok(b, `bar button ${text}`);
	return b;
};
const shapeOf = (r: PageRig, i = 0): GeometricShape => {
	const s = r.strokes[i]?.shape;
	assert.ok(s, 'a shape is on the page');
	return s;
};
function pull(r: PageRig, id: string, to: XY, p: PressOptions = PEN): void {
	r.drag([at(shapeOf(r), id), to], { ...p, on: handle(r, id) });
}
function turn(r: PageRig, to: XY): void {
	const el = r.find('betternotebook-rotate-handle')[0]!;
	r.drag([[parseFloat(el.style.left!), parseFloat(el.style.top!)], to], { ...PEN, on: el });
}
/** Draws and keeps the pen down. */
function draw(r: PageRig, path: XY[], p: PressOptions = PEN): void {
	const pts = trace(path);
	r.down([pts[0]!.x, pts[0]!.y], p);
	for (const q of pts.slice(1)) {
		r.win.now += 8;
		r.move([q.x, q.y], p);
	}
}
function hold(path: XY[], after: XY[] = [], o: RigOptions = {}): PageRig {
	const r = pageRig(o);
	draw(r, path);
	r.win.wait(500);
	for (const p of after) r.move(p);
	r.up(after.at(-1) ?? path.at(-1)!);
	return r;
}
const finish = (path: XY[], o: RigOptions = {}): PageRig => {
	const r = pageRig({ tool: 'shape', ...o });
	draw(r, path);
	r.up(path.at(-1)!);
	return r;
};

// ----------------------------------------------------------------------------

describe('recognising a sketch', () => {
	const lines: [string, XY, XY][] = [
		['to the right', [100, 100], [400, 100]],
		['to the left', [400, 100], [100, 100]],
		['straight down', [100, 100], [100, 500]],
		['steeply upwards', [100, 500], [160, 100]],
		['across the whole page', [0, 0], [794, 1123]],
	];
	for (const [name, a, b] of lines) {
		it(`a shaky line ${name} becomes straight between its two ends`, () => {
			const pts = trace([a, b], 3);
			const s = recognizeShape(pts)!;
			assert.equal(s.type, 'line');
			assertAt(at(s, 'h_start'), [pts[0]!.x, pts[0]!.y]);
			assertAt(at(s, 'h_end'), [pts.at(-1)!.x, pts.at(-1)!.y]);
			assertAt(at(s, 'h_mid'), [(pts[0]!.x + pts.at(-1)!.x) / 2, (pts[0]!.y + pts.at(-1)!.y) / 2]);
		});
	}
	it('a short line of 30 px becomes straight too', () => {
		assert.equal(sketch([[100, 100], [130, 100]])?.type, 'line');
	});
	it('a clear bow becomes an arc through its highest point', () => {
		const s = sketch(oval(300, 300, 150, 60, Math.PI, Math.PI))!;
		assert.equal(s.type, 'line');
		assertAt(at(s, 'h_mid'), [300, 240], 1);
	});
	it('an arc that bends downwards keeps its side', () => {
		const s = sketch(oval(300, 300, 150, 60, Math.PI, -Math.PI))!;
		assertAt(at(s, 'h_mid'), [300, 360], 1);
	});
	it('a pen that trembles in place is no shape', () => {
		assert.equal(sketch([[100, 100], [103, 101], [99, 103], [102, 98]]), null);
	});

	for (const [name, path] of [
		['clockwise', oval(300, 300, 80)],
		['anticlockwise', oval(300, 300, 80, 80, 0, -Math.PI * 2)],
		['from the top', oval(300, 300, 80, 80, -Math.PI / 2)],
		['with the end overshooting the start', oval(300, 300, 80, 80, 0, Math.PI * 2.15)],
		['with a small gap', oval(300, 300, 80, 80, 0, Math.PI * 1.85)],
	] as [string, XY[]][]) {
		it(`a circle drawn ${name} is recognised at its place and size`, () => {
			const s = sketch(path, 1.5)!;
			assert.equal(s.type, 'circle');
			assertAt([s.center!.x, s.center!.y], [300, 300], 5);
			assert.ok(near(s.radiusX!, 80, 5));
			assert.equal(s.radiusX, s.radiusY, 'perfectly round');
		});
	}
	it('a page-sized circle is recognised', () => {
		const s = sketch(oval(397, 500, 380), 4)!;
		assert.equal(s.type, 'circle');
		assert.ok(near(s.radiusX!, 380, 6));
	});
	for (const [name, rx, ry] of [['lying', 140, 70], ['standing', 60, 150]] as const) {
		it(`a ${name} ellipse stays an ellipse`, () => {
			const s = sketch(oval(300, 300, rx, ry), 1)!;
			assert.equal(s.type, 'circle');
			assert.ok(near(s.radiusX!, rx, 3) && near(s.radiusY!, ry, 3));
		});
	}
	for (const r of [15, 20]) {
		it(`a small circle of ${r * 2} px is no diamond`, () => {
			assert.equal(recognizeShape(trace(oval(300, 300, r), 0, 3))?.type, 'circle');
		});
	}
	it('a flat ellipse is no diamond', () => {
		assert.equal(sketch(oval(300, 300, 100, 20))?.type, 'circle');
	});

	for (const [name, path] of [
		['clockwise from the top left', BOX],
		['anticlockwise', BOX.slice().reverse()],
		['starting in the middle of an edge', [[200, 100], [300, 100], [300, 200], [100, 200], [100, 100], [200, 100]]],
		['with a gap before the start', [[100, 100], [300, 100], [300, 200], [100, 200], [100, 125]]],
		['slightly tilted by hand', turned(BOX, 6)],
	] as [string, XY[]][]) {
		it(`a rectangle drawn ${name} gets level edges`, () => {
			const s = sketch(path, 1.5)!;
			assert.equal(s.type, 'rectangle');
			const [a, b, c, d] = corners(s);
			assert.ok(a![1] === b![1] && b![0] === c![0] && c![1] === d![1] && d![0] === a![0]);
			assertCorners(s, [[100, 100], [300, 100], [300, 200], [100, 200]], 16);
		});
	}
	it('a rectangle drawn at a clear angle keeps its angle', () => {
		const s = sketch(turned(BOX, 35))!;
		assert.equal(s.type, 'rectangle');
		assertCorners(s, turned(BOX.slice(0, 4), 35), 6);
	});
	it('a square stays square', () => {
		const s = sketch([[100, 100], [250, 100], [250, 250], [100, 250], [100, 100]])!;
		assertCorners(s, [[100, 100], [250, 100], [250, 250], [100, 250]]);
	});
	it('a small box of 30 px is recognised', () => {
		assert.equal(sketch([[100, 100], [130, 100], [130, 130], [100, 130], [100, 100]])?.type, 'rectangle');
	});
	it('a trapezoid keeps its slanted sides', () => {
		const pts: XY[] = [[150, 100], [250, 100], [330, 220], [70, 220]];
		assertCorners(sketch([...pts, pts[0]!])!, pts, 6);
	});
	for (const [name, path] of [
		['pointing up', TRIANGLE],
		['pointing down', [[100, 100], [300, 100], [200, 250], [100, 100]]],
		['with a right angle', [[100, 100], [100, 300], [300, 300], [100, 100]]],
		['drawn from the middle of a side', [[200, 250], [100, 250], [200, 100], [300, 250], [200, 250]]],
	] as [string, XY[]][]) {
		it(`a triangle ${name} is recognised with its three corners`, () => {
			const s = sketch(path, 1)!;
			assert.equal(s.type, 'triangle');
			assertCorners(s, path.length === 5 ? path.slice(1, 4) : path.slice(0, 3), 14);
		});
	}
	it('a star is left as it was drawn', () => {
		assert.equal(sketch(STAR), null);
	});
	it('the drawn points are not changed', () => {
		const pts = trace(BOX, 2);
		const before = structuredClone(pts);
		recognizeShape(pts);
		assert.deepEqual(pts, before);
	});
	it('the size does not decide: the same sketch twice as large gives the same kind of shape', () => {
		for (const path of [BOX, TRIANGLE, oval(200, 200, 60)]) {
			const big = path.map(([x, y]) => [x * 2, y * 2] as XY);
			assert.equal(sketch(big)?.type, sketch(path)?.type);
		}
	});
	it('fifty thousand points are recognised in well under a second', () => {
		const pts = trace(oval(400, 400, 300), 1, 0.04);
		assert.ok(pts.length > 45_000);
		const t0 = Date.now();
		assert.equal(recognizeShape(pts)?.type, 'circle');
		assert.ok(Date.now() - t0 < 1000);
	});
	for (const [name, x, y] of [['NaN', NaN, NaN], ['Infinity', Infinity, 0], ['1e308', 1e308, -1e308]] as const) {
		it(`a sketch with a ${name} point ends without an error or a hang`, () => {
			assert.doesNotThrow(() => recognizeShape([...trace(BOX), { x, y, pressure: 0.5, time: 0 }]));
		});
	}
});

describe('shape tool: snapping when the pen is lifted', () => {
	const kinds: [string, XY[], string, string][] = [
		['line', [[100, 400], [350, 400]], 'line', 'Line straightened'],
		['circle', oval(300, 400, 80), 'circle', 'Circle straightened'],
		['rectangle', BOX, 'rectangle', 'Rectangle straightened'],
		['triangle', TRIANGLE, 'triangle', 'Triangle straightened'],
	];
	for (const [name, path, type, notice] of kinds) {
		it(`a sketched ${name} snaps, is announced, selected and is one undo step`, () => {
			Notice.shown.length = 0;
			const r = finish(path);
			assert.equal(shapeOf(r).type, type);
			assert.deepEqual(Notice.shown, [notice]);
			assert.ok(handles(r).length >= 3);
			assert.equal(bars(r).length, 1);
			assert.equal(r.steps(), 1);
		});
	}
	it('what is no shape stays as it was written', () => {
		Notice.shown.length = 0;
		const r = finish([[100, 100], [101, 101], [102, 100], [103, 103]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.shape, undefined);
		assert.equal(Notice.shown.length, 0);
		assert.equal(handles(r).length, 0);
	});
	for (const [name, p] of [['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} draws shapes too`, () => {
			const r = pageRig({ tool: 'shape' });
			draw(r, BOX, p);
			r.up(BOX.at(-1)!, p);
			assert.equal(shapeOf(r).type, 'rectangle');
		});
	}
	it('the shape is drawn as a clean outline, not as the sketch', () => {
		const r = finish(BOX);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.pc.redrawAll();
		r.win.frame();
		assert.equal(r.canvas.calls.filter((c) => c.op === 'lineTo' && c.strokeStyle === '#242424').length, 3);
		assert.equal(r.canvas.calls.filter((c) => c.op === 'closePath').length, 1);
	});
	it('the drawing layer is empty again afterwards', () => {
		const r = finish(BOX);
		const live = r.find('betternotebook-live-canvas')[0]!;
		assert.equal(live.calls.at(-1)?.op, 'clearRect');
	});
	it('takes colour and width of the pen', () => {
		const s = finish(BOX, { style: { color: '#d92525', width: 6 } }).strokes[0]!;
		assert.equal(s.style.color, '#d92525');
		assert.equal(s.style.width, 6);
	});
	it('at zoom 2 the line is half as thick on the page, so it looks the same', () => {
		assert.equal(finish(BOX, { zoom: 2, style: { width: 6 } }).strokes[0]!.style.width, 3);
	});
	it('takes dash and opacity chosen before', () => {
		const s = shapeOf(finish(BOX, { style: { dashStyle: 'dotted', opacity: 0.5 } }));
		assert.equal(s.dashStyle, 'dotted');
		assert.equal(s.opacity, 0.5);
	});
	it('with auto fill a closed shape is filled in the line colour', () => {
		const s = shapeOf(finish(BOX, { style: { hasFill: true, color: '#1a56db', fillOpacity: 0.4 } }));
		assert.deepEqual([s.hasFill, s.fillColor, s.fillOpacity], [true, '#1a56db', 0.4]);
	});
	it('a fill colour of its own wins over the line colour', () => {
		assert.equal(shapeOf(finish(BOX, { style: { hasFill: true, fillColor: '#00ff00' } })).fillColor, '#00ff00');
	});
	it('auto fill leaves lines alone', () => {
		assert.ok(!shapeOf(finish([[100, 400], [350, 400]], { style: { hasFill: true } })).hasFill);
	});
	it('undo takes the shape and its handles away, redo brings it back unselected', () => {
		const r = finish(BOX);
		r.undo();
		assert.equal(r.strokes.length, 0);
		assert.equal(handles(r).length + bars(r).length, 0);
		r.redo();
		assert.equal(shapeOf(r).type, 'rectangle');
		assert.equal(handles(r).length, 0);
	});
	it('a cancelled sketch leaves nothing behind when the hand is taken over by a pinch', () => {
		const r = pageRig({ tool: 'shape' });
		draw(r, BOX);
		r.pc.cancelCurrentStroke();
		r.up(BOX.at(-1)!);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('losing the window while sketching leaves nothing behind', () => {
		const r = pageRig({ tool: 'shape' });
		draw(r, BOX);
		r.win.listeners.run({ type: 'blur' } as never, false);
		r.win.wait(1000);
		assert.equal(r.strokes.length, 0);
	});
	it('with "pen only" a finger draws no shape', () => {
		const r = pageRig({ tool: 'shape', stylusOnly: true });
		draw(r, BOX, FINGER);
		r.up(BOX.at(-1)!, FINGER);
		assert.equal(r.strokes.length, 0);
	});
	it('a shape survives saving and loading unchanged', () => {
		const r = finish(oval(300, 400, 90, 60));
		const loaded = NotebookEngine.deserialize(r.engine.serialize()).pages[0]!.strokes[0]!;
		assert.deepEqual(loaded.shape, JSON.parse(JSON.stringify(shapeOf(r))));
	});
});

describe('draw and hold', () => {
	for (const tool of ['pen', 'highlighter', 'shape'] as DrawingTool[]) {
		it(`the ${tool} snaps while the pen still rests on the page`, () => {
			Notice.shown.length = 0;
			const r = pageRig({ tool });
			draw(r, TRIANGLE);
			r.win.wait(500);
			assert.deepEqual(Notice.shown, ['Triangle straightened']);
			r.up(TRIANGLE.at(-1)!);
			assert.equal(shapeOf(r).type, 'triangle');
			assert.equal(r.steps(), 1);
			assert.equal(Notice.shown.length, 1, 'announced once');
		});
	}
	it('lifting before the hold time keeps the handwriting', () => {
		const r = pageRig();
		draw(r, BOX);
		r.win.wait(300);
		r.up(BOX.at(-1)!);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('the hold time from the settings counts', () => {
		const r = pageRig({ ink: { shapeHoldMs: 900 } });
		draw(r, BOX);
		r.win.wait(700);
		assert.equal(r.find('betternotebook-live-canvas')[0]!.calls.filter((c) => c.op === 'closePath').length, 0);
		r.win.wait(300);
		r.up(BOX.at(-1)!);
		assert.equal(shapeOf(r).type, 'rectangle');
	});
	it('a hold time of 0 from a damaged setting does not snap in the middle of writing', () => {
		const r = pageRig({ ink: { shapeHoldMs: 0 } });
		draw(r, BOX);
		r.win.wait(100);
		r.up(BOX.at(-1)!);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('switched off in the settings, the pen never snaps', () => {
		assert.equal(hold(BOX, [], { ink: { shapeRecognition: false } }).strokes[0]!.shape, undefined);
	});
	it('switched off in the settings, the shape tool still snaps on hold', () => {
		Notice.shown.length = 0;
		const r = pageRig({ tool: 'shape', ink: { shapeRecognition: false } });
		draw(r, BOX);
		r.win.wait(500);
		assert.equal(Notice.shown.length, 1);
	});
	it('moving on slowly never snaps: the time starts anew with every move', () => {
		const r = pageRig();
		r.down([100, 100]);
		for (let i = 1; i <= 10; i++) {
			r.win.wait(300);
			r.move([100 + i * 20, 100]);
		}
		r.up([300, 100]);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('a hand that trembles by 2 px while holding still snaps', () => {
		const r = pageRig();
		draw(r, [[100, 100], [300, 100]]);
		for (let i = 0; i < 10; i++) {
			r.win.wait(60);
			r.move([300 + (i % 2) * 2, 100 + (i % 3)]);
		}
		r.up([300, 100]);
		assert.equal(shapeOf(r).type, 'line');
	});
	it('a press without drawing is a dot, however long it is held', () => {
		const r = pageRig({ tool: 'shape' });
		r.down([200, 200]);
		r.win.wait(3000);
		r.up([200, 200]);
		assert.equal(r.strokes[0]!.shape, undefined);
		assert.equal(r.strokes[0]!.points.length, 1);
	});
	it('after the snap the end of a line follows the pen and it stays straight', () => {
		const s = shapeOf(hold([[100, 100], [300, 100]], [[320, 180], [350, 250]]));
		assertAt(at(s, 'h_start'), [100, 100]);
		assertAt(at(s, 'h_end'), [350, 250]);
		assertAt(at(s, 'h_mid'), [225, 175]);
	});
	it('after the snap a circle grows with the pen and stays where it is', () => {
		const s = shapeOf(hold(oval(300, 400, 80), [[420, 400], [460, 400]]));
		assertAt([s.center!.x, s.center!.y], [300, 400], 1);
		assert.ok(near(s.radiusX!, 160, 2) && near(s.radiusY!, 160, 2));
		assertAt(at(s, 'h_rad_x'), [s.center!.x + s.radiusX!, s.center!.y]);
	});
	it('after the snap an ellipse keeps its proportions', () => {
		const s = shapeOf(hold(oval(300, 400, 120, 60), [[360, 400]]));
		assert.ok(near(s.radiusX!, 60, 2) && near(s.radiusY!, 30, 2));
	});
	it('after the snap a rectangle follows the pen with its corner', () => {
		const s = shapeOf(hold(BOX, [[80, 90], [50, 60]]));
		assertCorners(s, [[50, 60], [350, 60], [350, 240], [50, 240]]);
	});
	it('after the snap a triangle keeps its form while it grows', () => {
		const r = hold(TRIANGLE, [[200, 50]]);
		const [a, b, c] = corners(shapeOf(r)) as [XY, XY, XY];
		assert.ok(near(b[0] - c[0], 300, 3), 'base 200 grows by the half');
		assert.equal(b[1], c[1]);
		assert.ok(near(a[0], 200, 1) && near(a[1], 50, 2));
	});
	it('a shape cannot be shrunk to nothing while holding', () => {
		const s = shapeOf(hold(BOX, [[200, 150]]));
		const b = shapeOutlineBox(s);
		assert.ok(b.maxX - b.minX >= 20 && b.maxY - b.minY >= 20);
	});
	it('a rectangle begun in the middle of an edge keeps its size when the pen trembles', () => {
		const b = shapeOutlineBox(shapeOf(hold([[200, 100], [300, 100], [300, 200], [100, 200], [100, 100], [200, 100]], [[201, 100]])));
		assert.ok(near(b.maxX - b.minX, 200, 10), `width ${b.maxX - b.minX}`);
	});
	it('a held diamond stays a diamond when the pen trembles', () => {
		assertCorners(shapeOf(hold(DIAMOND, [[301, 221]])), DIAMOND.slice(0, 4), 6);
	});
	it('a held arc stays bent when the pen trembles', () => {
		const s = shapeOf(hold(oval(300, 300, 150, 60, Math.PI, Math.PI), [[450, 301]]));
		assertAt(at(s, 'h_mid'), [300, 240], 5);
	});
	it('a highlighter box is filled and named so', () => {
		Notice.shown.length = 0;
		const r = hold(BOX, [], { tool: 'highlighter', style: { color: '#ffff00' } });
		assert.deepEqual(Notice.shown, ['Highlight box straightened']);
		const s = shapeOf(r);
		assert.deepEqual([s.hasFill, s.fillColor], [true, '#ffff00']);
	});
	it('a star drawn with the highlighter becomes a box around it', () => {
		const s = shapeOf(hold(STAR, [], { tool: 'highlighter' }));
		assert.equal(s.type, 'rectangle');
		assertCorners(s, [[205, 200], [395, 200], [395, 381], [205, 381]], 4);
	});
	it('the same star of the pen stays handwriting', () => {
		assert.equal(hold(STAR).strokes[0]!.shape, undefined);
	});
	it('a pinch after the snap throws the shape away and the pen can write again', () => {
		const r = pageRig();
		draw(r, BOX);
		r.win.wait(500);
		r.pc.cancelCurrentStroke();
		r.up(BOX.at(-1)!);
		assert.equal(r.strokes.length, 0);
		r.drag([[100, 500], [120, 540]]);
		assert.equal(r.strokes[0]!.shape, undefined);
	});
	it('a snapped shape loses the pressure of the pen, its line is even', () => {
		const r = hold(BOX, [], { ink: { pressureSensitivity: 1.5 } });
		assert.equal(r.strokes[0]!.style.pressureSensitivity, undefined);
	});
	it('closing the page while holding neither snaps later nor throws', () => {
		Notice.shown.length = 0;
		const r = pageRig();
		draw(r, BOX);
		r.destroy();
		r.win.wait(1000);
		assert.equal(Notice.shown.length, 0);
	});
});

describe('selecting a shape', () => {
	const EDGE: XY = [200, 300];
	for (const [name, p, tool, wanted] of [
		['a finger selects with the pen tool', FINGER, 'pen', true],
		['the mouse selects with the pen tool', MOUSE, 'pen', true],
		['the pen selects with the shape tool', PEN, 'shape', true],
		['the pen writes on it with the pen tool', PEN, 'pen', false],
		['the pen marks on it with the highlighter', PEN, 'highlighter', false],
	] as const) {
		it(name, () => {
			const r = rigWith([box()], { tool });
			r.tap(EDGE, p);
			assert.equal(handles(r).length > 0, wanted);
			assert.equal(r.strokes.length, wanted ? 1 : 2);
		});
	}
	for (const [name, s, hit, miss] of [
		['a rectangle inside', box(), [200, 350], [200, 280]],
		['a circle inside', circle(300, 300, 60), [300, 310], [300, 380]],
		['a flat ellipse on its end', circle(300, 300, 100, 20), [395, 300], [300, 340]],
		['a triangle at its tip', poly('triangle', [[200, 100], [300, 250], [100, 250]]), [200, 95], [110, 120]],
		['a triangle beside the side that closes it', poly('triangle', [[200, 100], [300, 250], [100, 250]]), [138, 170], [115, 155]],
		['a pentagon', poly('polygon', [[300, 200], [395, 269], [359, 381], [241, 381], [205, 269]]), [300, 300], [210, 380]],
		['a thin line 10 px beside it', line([100, 300], [300, 300]), [200, 310], [200, 320]],
		['a bent line on its bow', line([100, 300], [300, 300], [200, 200]), [150, 225], [200, 260]],
	] as [string, Stroke, XY, XY][]) {
		it(`a finger finds ${name}, and not next to it`, () => {
			const r = rigWith([s], { stylusOnly: true });
			r.tap(miss, FINGER);
			assert.equal(handles(r).length, 0);
			r.tap(hit, FINGER);
			assert.ok(handles(r).length >= 3);
		});
	}
	it('selecting alone is no edit: no undo step, no save', () => {
		const r = selected(box(), EDGE);
		assert.equal(r.steps(), 0);
		assert.equal(r.log.changed, 0);
	});
	it('of two stacked shapes the upper one is selected', () => {
		const r = rigWith([box(), circle(200, 350, 30)]);
		r.tap([200, 350], FINGER);
		assert.ok(handles(r).some((h) => h.attrs.get('data-handle-id') === 'h_center'));
	});
	it('a tap on another shape selects that one directly', () => {
		const r = selected(box(), EDGE);
		r.page.strokes.push(circle(500, 700, 40));
		r.tap([500, 700], FINGER);
		assert.equal(handles(r).length, 3);
		assert.equal(bars(r).length, 1);
	});
	it('a finger tap on empty paper lets go and leaves no dot', () => {
		const r = selected(box(), EDGE);
		r.tap([600, 900], FINGER);
		assert.equal(handles(r).length, 0);
		assert.equal(r.strokes.length, 1);
	});
	it('writing elsewhere with the pen lets go and writes', () => {
		const r = selected(box(), EDGE);
		r.drag([[500, 700], [600, 700]]);
		assert.equal(handles(r).length + bars(r).length, 0);
		assert.equal(r.strokes.length, 2);
	});
	it('choosing the lasso and drawing with it lets go of the shape', () => {
		const r = selected(box(), EDGE);
		r.tool('lasso');
		r.drag([[500, 700], [600, 700], [600, 800]]);
		assert.equal(handles(r).length, 0);
	});
	it('a resting hand selects nothing', () => {
		const r = rigWith([box()]);
		r.log.ignored.add(4);
		r.tap(EDGE, { ...FINGER, id: 4 });
		assert.equal(handles(r).length, 0);
	});
	it('with "pen only" a finger still selects', () => {
		assert.ok(handles(selected(box(), EDGE, { stylusOnly: true })).length > 0);
	});
	it('a shape under covered tape cannot be selected, uncovered it can', () => {
		const tape = { id: 't', points: [[80, 350], [320, 350]].map(([x, y]) => ({ x, y, pressure: 0.5, time: 0 })), width: 140, color: '#FDE9A9', strokes: [] };
		const r = rigWith([box()], { tool: 'shape', page: { tapes: [tape as never] } });
		r.contextMenu([200, 350]);
		assert.equal(handles(r).length, 0);
		r.down([200, 350], FINGER);
		assert.equal(handles(r).length, 0);
		r.cancel([200, 350], FINGER);
		r.openTapes.add('t');
		r.down([200, 350], FINGER);
		assert.ok(handles(r).length > 0);
	});
	it('handwriting is never selected like a shape', () => {
		const r = rigWith([ink([[100, 300], [300, 300]])], { stylusOnly: true });
		r.tap([200, 300], FINGER);
		assert.equal(handles(r).length, 0);
	});
	it('the handles sit on the shape: four corners and four edges', () => {
		const r = selected(box(), EDGE);
		const spots = handles(r).map((h) => `${parseFloat(h.style.left!)},${parseFloat(h.style.top!)}`).sort();
		assert.deepEqual(spots, ['100,300', '100,350', '100,400', '200,300', '200,400', '300,300', '300,350', '300,400']);
	});
	it('undo while selected takes the handles away', () => {
		const r = selected(box(), EDGE);
		r.click(button(r, 'Solid'));
		r.undo();
		assert.equal(handles(r).length, 0);
	});
	it('a shape on a page with a picture behind it can still be selected beside the picture', () => {
		const r = rigWith([box()], { page: { images: [picture(400, 300)] } });
		r.tap(EDGE, FINGER);
		assert.ok(handles(r).length > 0);
	});
});

describe('dragging handles', () => {
	const start: XY = [200, 300];
	const rect: [string, string, XY, XY[]][] = [
		['the bottom right corner', 'h_corner_2', [360, 450], [[100, 300], [360, 300], [360, 450], [100, 450]]],
		['the top left corner', 'h_corner_0', [60, 250], [[60, 250], [300, 250], [300, 400], [60, 400]]],
		['the top right corner', 'h_corner_1', [350, 280], [[100, 280], [350, 280], [350, 400], [100, 400]]],
		['the bottom left corner', 'h_corner_3', [80, 440], [[80, 300], [300, 300], [300, 440], [80, 440]]],
		['the right edge', 'h_edge_r', [350, 700], [[100, 300], [350, 300], [350, 400], [100, 400]]],
		['the left edge', 'h_edge_l', [50, 20], [[50, 300], [300, 300], [300, 400], [50, 400]]],
		['the top edge', 'h_edge_t', [700, 250], [[100, 250], [300, 250], [300, 400], [100, 400]]],
		['the bottom edge', 'h_edge_b', [0, 500], [[100, 300], [300, 300], [300, 500], [100, 500]]],
	];
	for (const [name, id, to, want] of rect) {
		it(`${name} of a rectangle follows the pen, the opposite side stays`, () => {
			const r = selected(box(), start);
			pull(r, id, to);
			assertCorners(shapeOf(r), want);
		});
	}
	it('a handle dragged over the opposite side stops before it: the rectangle keeps 12 px', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [50, 100]);
		assertCorners(shapeOf(r), [[100, 300], [112, 300], [112, 312], [100, 312]]);
	});
	for (const [id, to, want] of [
		['h_edge_r', [0, 350], [100, 300, 112, 400]],
		['h_edge_l', [700, 350], [288, 300, 300, 400]],
		['h_edge_t', [200, 900], [100, 388, 300, 400]],
		['h_edge_b', [200, 0], [100, 300, 300, 312]],
	] as [string, XY, number[]][]) {
		it(`${id} dragged through the shape never turns it inside out`, () => {
			const r = selected(box(), start);
			pull(r, id, to);
			const b = shapeOutlineBox(shapeOf(r));
			assert.deepEqual([b.minX, b.minY, b.maxX, b.maxY], want);
		});
	}
	it('the edge handles move along to the middle of the new edges', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [400, 500]);
		assertAt(at(shapeOf(r), 'h_edge_b'), [250, 500]);
		const el = handle(r, 'h_edge_b');
		assertAt([parseFloat(el.style.left!), parseFloat(el.style.top!)], [250, 500]);
	});
	it('outside the page a handle stops at the page edge', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [5000, 5000]);
		assertCorners(shapeOf(r), [[100, 300], [794, 300], [794, 1123], [100, 1123]]);
	});
	for (const [name, p] of [['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} drags handles too, also in "pen only"`, () => {
			const r = selected(box(), start, { stylusOnly: true });
			pull(r, 'h_edge_r', [380, 350], p);
			assertCorners(shapeOf(r), [[100, 300], [380, 300], [380, 400], [100, 400]]);
		});
	}
	it('a circle is moved by its centre, the size stays', () => {
		const r = selected(circle(300, 300, 60), [300, 300]);
		pull(r, 'h_center', [400, 500]);
		const s = shapeOf(r);
		assert.deepEqual([s.center, s.radiusX, s.radiusY], [{ x: 400, y: 500 }, 60, 60]);
		assertAt(at(s, 'h_rad_y'), [400, 560]);
	});
	it('the side handle makes a circle an ellipse, the bottom handle back to round', () => {
		const r = selected(circle(300, 300, 60), [300, 300]);
		pull(r, 'h_rad_x', [420, 333]);
		assert.deepEqual([shapeOf(r).radiusX, shapeOf(r).radiusY], [120, 60]);
		pull(r, 'h_rad_y', [300, 418]);
		assert.deepEqual([shapeOf(r).radiusX, shapeOf(r).radiusY], [120, 120]);
	});
	it('a circle dragged onto its centre keeps a visible size', () => {
		const r = selected(circle(300, 300, 60), [300, 300]);
		pull(r, 'h_rad_x', [300, 300]);
		assert.equal(shapeOf(r).radiusX, 8);
	});
	it('the middle handle bends a line, its ends stay', () => {
		const r = selected(line([100, 300], [300, 300]), start);
		pull(r, 'h_mid', [200, 220]);
		const s = shapeOf(r);
		assertAt(at(s, 'h_start'), [100, 300]);
		assertAt(at(s, 'h_end'), [300, 300]);
		r.canvas.calls.length = 0;
		r.pc.redrawAll();
		r.win.frame();
		assert.deepEqual(r.canvas.calls.find((c) => c.op === 'quadraticCurveTo')!.args, [200, 140, 300, 300]);
	});
	it('a line bent back almost straight is drawn straight', () => {
		const r = selected(line([100, 300], [300, 300], [200, 250]), [200, 250]);
		pull(r, 'h_mid', [201, 302]);
		r.canvas.calls.length = 0;
		r.pc.redrawAll();
		r.win.frame();
		assert.equal(r.canvas.calls.filter((c) => c.op === 'quadraticCurveTo').length, 0);
	});
	it('a straight line stays straight when its end is dragged', () => {
		const r = selected(line([100, 300], [300, 300]), start);
		pull(r, 'h_end', [300, 500]);
		assertAt(at(shapeOf(r), 'h_mid'), [200, 400], 4);
	});
	it('a triangle changes only at the dragged corner', () => {
		const r = selected(poly('triangle', [[200, 300], [300, 450], [100, 450]]), [200, 400]);
		pull(r, 'h_corner_0', [170, 260]);
		assertCorners(shapeOf(r), [[170, 260], [300, 450], [100, 450]]);
	});
	it('a pentagon changes only at the dragged corner', () => {
		const r = selected(poly('polygon', [[300, 200], [395, 269], [359, 381], [241, 381], [205, 269]]), [300, 300]);
		pull(r, 'h_corner_2', [450, 460]);
		assertCorners(shapeOf(r), [[300, 200], [395, 269], [450, 460], [241, 381], [205, 269]]);
	});
	it('a diamond keeps its other corners when one is dragged', () => {
		const r = finish(DIAMOND);
		const before = corners(shapeOf(r));
		const right = r.strokes[0]!.shape!.handles.find((h) => h.role === 'corner' && h.x > 370)!;
		pull(r, right.id, [400, 300]);
		const kept = before.filter((p) => corners(shapeOf(r)).some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1));
		assert.equal(kept.length, 3);
	});
	it('a drag is one undo step and undo restores the old object', () => {
		const s = box();
		const r = selected(s, start);
		pull(r, 'h_corner_2', [360, 450]);
		assert.notEqual(r.strokes[0], s);
		r.undo();
		assert.equal(r.strokes[0], s);
		assertCorners(s.shape!, [[100, 300], [300, 300], [300, 400], [100, 400]]);
		r.redo();
		assertCorners(shapeOf(r), [[100, 300], [360, 300], [360, 450], [100, 450]]);
	});
	it('two drags are two steps', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [360, 450]);
		pull(r, 'h_corner_0', [80, 280]);
		assert.equal(r.steps(), 2);
	});
	it('only touching a handle is no edit', () => {
		const r = selected(box(), start);
		r.tap([300, 400], { ...PEN, on: handle(r, 'h_corner_2') });
		assert.equal(r.steps(), 0);
	});
	it('a cancelled drag keeps what was moved as one step and the handle lets go', () => {
		const r = selected(box(), start);
		const on = handle(r, 'h_corner_2');
		r.down([300, 400], { ...FINGER, on });
		r.move([340, 440], { ...FINGER, on });
		r.cancel([340, 440], { ...FINGER, on });
		r.move([500, 500], MOUSE);
		assertCorners(shapeOf(r), [[100, 300], [340, 300], [340, 440], [100, 440]]);
		assert.equal(r.steps(), 1);
	});
	it('a hand resting on the page while the pen drags a handle does not move it', () => {
		const r = selected(box(), start);
		const on = handle(r, 'h_corner_2');
		r.down([300, 400], { ...PEN, id: 1, on });
		r.move([340, 440], { ...PEN, id: 1, on });
		r.log.ignored.add(9);
		r.down([600, 900], { ...FINGER, id: 9 });
		r.move([602, 903], { ...FINGER, id: 9 });
		assertAt(at(shapeOf(r), 'h_corner_2'), [340, 440]);
	});
	it('lifting that hand does not end the drag of the pen', () => {
		const r = selected(box(), start);
		const on = handle(r, 'h_corner_2');
		r.log.ignored.add(9);
		r.down([600, 900], { ...FINGER, id: 9 });
		r.down([300, 400], { ...PEN, id: 1, on });
		r.up([600, 900], { ...FINGER, id: 9 });
		r.move([340, 440], { ...PEN, id: 1, on });
		r.up([340, 440], { ...PEN, id: 1, on });
		assertAt(at(shapeOf(r), 'h_corner_2'), [340, 440]);
	});
	it('undo in the middle of a drag keeps redo possible', () => {
		const r = finish(BOX);
		const on = handle(r, 'h_corner_2');
		r.down([300, 200], { ...PEN, on });
		r.move([350, 250], { ...PEN, on });
		r.undo();
		r.up([350, 250], { ...PEN, on });
		for (let i = 0; i < 3; i++) r.undo();
		assert.equal(r.strokes.length, 0);
		r.redo();
		assert.equal(r.strokes.length, 1);
	});
	it('dragging a handle draws no ink', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [360, 450]);
		assert.equal(r.strokes.length, 1);
	});
	it('the old outline is wiped: the redrawn area covers old and new place', () => {
		const r = selected(box(), start);
		r.win.frame();
		r.canvas.calls.length = 0;
		const on = handle(r, 'h_corner_2');
		r.down([300, 400], { ...PEN, on });
		r.move([130, 330], { ...PEN, on });
		r.up([130, 330], { ...PEN, on });
		const [x, y, w, h] = r.canvas.calls.find((c) => c.op === 'fillRect')!.args as number[];
		assert.ok(x! <= 99 && y! <= 299 && x! + w! >= 301 && y! + h! >= 401);
	});
	it('a finger finds the enlarged shape at its new place at once', () => {
		const r = selected(box(), start);
		pull(r, 'h_corner_2', [600, 800]);
		r.tap([700, 200], FINGER);
		assert.equal(handles(r).length, 0);
		r.tap([590, 780], FINGER);
		assert.ok(handles(r).length > 0);
	});
	it('dragging a handle of a shape without a centre does nothing harmful', () => {
		const s: GeometricShape = { type: 'circle', isClosed: true, handles: [{ id: 'h_rad_x', x: 10, y: 0, role: 'radius' }] };
		dragEllipseHandle(s, 'h_rad_x', 50, 0);
		assert.equal(s.radiusX, undefined);
	});
});

describe('turning a shape', () => {
	const wide = () => box(100, 280, 300, 320);
	it('the round button sits 28 px above the middle of the shape', () => {
		const el = selected(wide(), [200, 300]).find('betternotebook-rotate-handle')[0]!;
		assertAt([parseFloat(el.style.left!), parseFloat(el.style.top!)], [200, 252]);
	});
	it('at zoom 2 it keeps that distance on the screen', () => {
		const el = selected(wide(), [200, 300], { zoom: 2 }).find('betternotebook-rotate-handle')[0]!;
		assertAt([parseFloat(el.style.left!), parseFloat(el.style.top!)], [200, 266]);
	});
	it('dragging it a quarter to the right stands the shape up, about its centre', () => {
		const r = selected(wide(), [200, 300]);
		turn(r, [300, 300]);
		assertCorners(shapeOf(r), [[180, 200], [220, 200], [220, 400], [180, 400]]);
		assert.ok(near(shapeOf(r).rotation!, Math.PI / 2, 1e-9));
	});
	it('close to 45° it snaps, further off it does not', () => {
		const angleTo = (deg: number) => {
			const r = selected(wide(), [200, 300]);
			const a = (deg * Math.PI) / 180;
			turn(r, [200 + 100 * Math.sin(a), 300 - 100 * Math.cos(a)]);
			return Math.round(((shapeOf(r).rotation ?? 0) * 180) / Math.PI);
		};
		assert.deepEqual([42, 48, 38, 52].map(angleTo), [45, 45, 38, 52]);
	});
	it('shows the angle while turning and hides it afterwards', () => {
		const r = selected(wide(), [200, 300]);
		const on = r.find('betternotebook-rotate-handle')[0]!;
		r.down([200, 252], { ...PEN, on });
		r.move([100, 300], { ...PEN, on });
		assert.equal(r.find('betternotebook-rotate-angle')[0]!.textContent, '270°');
		r.up([100, 300], { ...PEN, on });
		assert.equal(r.find('betternotebook-rotate-angle').length, 0);
	});
	it('is one undo step', () => {
		const s = wide();
		const r = selected(s, [200, 300]);
		turn(r, [300, 300]);
		r.undo();
		assert.equal(r.strokes[0], s);
		assert.equal(s.shape!.rotation, undefined);
	});
	it('only touching the button is no edit', () => {
		const r = selected(wide(), [200, 300]);
		r.tap([200, 252], { ...PEN, on: r.find('betternotebook-rotate-handle')[0]! });
		assert.equal(r.steps(), 0);
	});
	it('a full turn brings it back without drift', () => {
		const r = selected(wide(), [200, 300]);
		for (let i = 0; i < 4; i++) {
			const el = r.find('betternotebook-rotate-handle')[0]!;
			const [x, y] = [parseFloat(el.style.left!) - 200, parseFloat(el.style.top!) - 300];
			turn(r, [200 - y, 300 + x]);
		}
		assertCorners(shapeOf(r), [[100, 280], [300, 280], [300, 320], [100, 320]], 0.001);
		assert.equal(shapeOf(r).rotation ?? 0, 0);
	});
	it('the edge handle of a turned rectangle works along its own side', () => {
		const r = selected(wide(), [200, 300]);
		turn(r, [300, 300]);
		// The right side of the shape now points down
		pull(r, 'h_edge_r', [260, 480]);
		assertCorners(shapeOf(r), [[180, 200], [220, 200], [220, 480], [180, 480]]);
	});
	it('the corner opposite to the dragged one of a turned rectangle does not move', () => {
		const r = selected(wide(), [200, 300]);
		turn(r, [270, 230]);
		const [a] = [at(shapeOf(r), 'h_corner_0')];
		const [x, y] = at(shapeOf(r), 'h_corner_2');
		pull(r, 'h_corner_2', [x + 40, y + 60]);
		assertAt(at(shapeOf(r), 'h_corner_0'), a, 0.001);
		assertAt(at(shapeOf(r), 'h_corner_2'), [x + 40, y + 60], 0.001);
	});
	it('the width handle of a turned ellipse changes its width only', () => {
		const r = selected(circle(300, 400, 100, 40), [300, 400]);
		turn(r, [420, 400]);
		pull(r, 'h_rad_x', [300, 550]);
		assert.ok(near(shapeOf(r).radiusX!, 150, 1e-6));
		assert.equal(shapeOf(r).radiusY, 40);
		assertAt([shapeOf(r).center!.x, shapeOf(r).center!.y], [300, 400], 1e-6);
	});
	it('a turned ellipse is drawn turned', () => {
		const r = selected(circle(300, 400, 100, 40), [300, 400]);
		turn(r, [420, 400]);
		r.canvas.calls.length = 0;
		r.pc.redrawAll();
		r.win.frame();
		assert.ok(near(r.canvas.calls.find((c) => c.op === 'ellipse')!.args[4] as number, Math.PI / 2, 1e-9));
	});
	it('a finger finds a turned ellipse where it is drawn', () => {
		const r = selected(circle(300, 400, 100, 40), [300, 400], { stylusOnly: true });
		turn(r, [420, 400]);
		r.tap([390, 400], FINGER);
		assert.equal(handles(r).length, 0);
		r.tap([300, 490], FINGER);
		assert.equal(handles(r).length, 3);
	});
	it('a line turns about its middle, the bow stays on its side', () => {
		const r = selected(line([100, 300], [300, 300], [200, 260]), [200, 260]);
		const c = shapeCenter(shapeOf(r));
		turn(r, [c.x + 200, c.y]);
		const s = shapeOf(r);
		assertAt(at(s, 'h_start'), [c.x + (c.y - 300), c.y - 100], 0.001);
		assertAt(at(s, 'h_mid'), [c.x + (c.y - 260), c.y], 0.001);
	});
	it('a second finger does not steer the turn', () => {
		const r = selected(wide(), [200, 300]);
		const on = r.find('betternotebook-rotate-handle')[0]!;
		r.log.ignored.add(9);
		r.down([200, 252], { ...PEN, id: 1, on });
		r.move([300, 300], { ...PEN, id: 1, on });
		r.down([600, 900], { ...FINGER, id: 9 });
		r.move([200, 900], { ...FINGER, id: 9 });
		assert.ok(near(shapeOf(r).rotation!, Math.PI / 2, 1e-9));
	});
	it('the right mouse button does not turn', () => {
		const r = selected(wide(), [200, 300]);
		const on = r.find('betternotebook-rotate-handle')[0]!;
		r.drag([[200, 252], [300, 300]], { device: 'mouse', button: 2, buttons: 2, on });
		assert.equal(shapeOf(r).rotation, undefined);
	});
	it('turning works out the frame anew, so nothing of the turned shape is cut off', () => {
		const r = selected(wide(), [200, 300]);
		turn(r, [300, 300]);
		assert.deepEqual(r.strokes[0]!.bbox, computeShapeBoundingBox(shapeOf(r), 2));
		assert.ok(r.strokes[0]!.bbox!.maxY >= 401);
	});
	it('a turn by a damaged angle does not reach saved numbers of other shapes', () => {
		const [a, b] = [box(), box()];
		rotateShapeAbout(a.shape!, { x: 0, y: 0 }, NaN);
		assertCorners(b.shape!, [[100, 300], [300, 300], [300, 400], [100, 400]]);
	});
});

describe('bar of a selected shape', () => {
	const pick = (s = box(), o: RigOptions = {}) => selected(s, [200, 350], o);
	it('the line style button goes solid, dashed, dotted, solid; each a step', () => {
		const r = pick();
		const seen: string[] = [];
		for (const label of ['Solid', 'Dashed', 'Dotted']) {
			r.click(button(r, label));
			seen.push(shapeOf(r).dashStyle!);
		}
		assert.deepEqual(seen, ['dashed', 'dotted', 'solid']);
		assert.ok(button(r, 'Solid'));
		assert.equal(r.steps(), 3);
	});
	it('a dashed shape is drawn with gaps', () => {
		const r = pick();
		r.click(button(r, 'Solid'));
		r.canvas.calls.length = 0;
		r.win.frame();
		assert.ok(r.canvas.calls.some((c) => c.op === 'setLineDash' && (c.args[0] as number[]).length === 2));
	});
	it('fill on and off; the first fill takes the line colour lightly', () => {
		const s = box();
		s.style.color = '#d92525';
		const r = pick(s);
		r.click(button(r, 'No fill'));
		assert.deepEqual([shapeOf(r).hasFill, shapeOf(r).fillColor, shapeOf(r).fillOpacity], [true, '#d92525', 0.25]);
		assert.ok(button(r, 'Filled').classes.has('is-active'));
		r.click(button(r, 'Filled'));
		assert.equal(shapeOf(r).hasFill, false);
		assert.equal(s.shape!.hasFill, undefined, 'the object kept for undo is untouched');
	});
	it('filling again keeps the fill colour that was chosen', () => {
		const s = box();
		Object.assign(s.shape!, { hasFill: false, fillColor: '#00ff00', fillOpacity: 0.8 });
		const r = pick(s);
		r.click(button(r, 'No fill'));
		assert.deepEqual([shapeOf(r).fillColor, shapeOf(r).fillOpacity], ['#00ff00', 0.8]);
	});
	it('the fill is painted under the outline', () => {
		const r = pick();
		r.click(button(r, 'No fill'));
		r.canvas.calls.length = 0;
		r.win.frame();
		const ops = r.canvas.calls.filter((c) => (c.op === 'fill' || c.op === 'stroke') && (c.strokeStyle === '#242424' || c.fillStyle === '#242424'));
		assert.deepEqual(ops.map((c) => [c.op, c.globalAlpha]), [['fill', 0.25], ['stroke', 1]]);
	});
	it('a line has no fill button', () => {
		const r = selected(line([100, 300], [300, 300]), [200, 300]);
		assert.ok(!bars(r)[0]!.findAll('betternotebook-shape-bar-btn').some((b) => b.title === 'Toggle fill'));
	});
	it('delete removes the shape and its handles, undo brings it back', () => {
		Notice.shown.length = 0;
		const s = box();
		const r = pick(s);
		r.click(button(r, 'Delete shape'));
		assert.equal(r.strokes.length, 0);
		assert.equal(handles(r).length + bars(r).length, 0);
		assert.deepEqual(Notice.shown, ['Shape deleted']);
		r.undo();
		assert.deepEqual(r.strokes, [s]);
	});
	it('delete after an edit deletes the edited shape in a step of its own', () => {
		const r = pick();
		r.click(button(r, 'Solid'));
		r.click(button(r, 'Delete shape'));
		assert.equal(r.strokes.length, 0);
		r.undo();
		assert.equal(shapeOf(r).dashStyle, 'dashed');
	});
	it('stands above the shape and clear of the round button', () => {
		const b = bars(pick())[0]!;
		assert.equal(parseFloat(b.style.left!), 200);
		assert.ok(parseFloat(b.style.top!) < 300 - 28 - 20);
		assert.ok(!b.classes.has('is-flipped-below'));
	});
	it('at the top of the page it stands below the shape', () => {
		const b = bars(selected(box(100, 20, 300, 120), [200, 60]))[0]!;
		assert.ok(b.classes.has('is-flipped-below'));
		assert.ok(parseFloat(b.style.top!) > 120);
	});
	for (const [name, x0, x1] of [['left', 0, 30], ['right', 764, 794]] as const) {
		it(`at the ${name} edge it stays on the page as a whole`, () => {
			const left = parseFloat(bars(selected(box(x0, 500, x1, 600), [(x0 + x1) / 2, 550]))[0]!.style.left!);
			assert.ok(left - 50 >= 0 && left + 50 <= 794, String(left));
		});
	}
	it('follows the shape while a handle is dragged', () => {
		const r = pick();
		pull(r, 'h_edge_r', [500, 350]);
		assert.equal(parseFloat(bars(r)[0]!.style.left!), 300);
	});
	it('buttons of a bar whose shape was undone do nothing', () => {
		const r = finish(BOX);
		const del = button(r, 'Delete shape');
		r.undo();
		r.click(del);
		assert.equal(r.strokes.length, 0);
		r.redo();
		assert.equal(r.strokes.length, 1);
	});
});

describe('locking a shape', () => {
	const locked = (o: RigOptions = {}) => rigWith([box(100, 300, 300, 400, { isLocked: true })], o);
	const badge = (r: PageRig) => r.find('betternotebook-shape-lock-badge')[0];
	it('the bar locks it: handles go, a badge comes, one step', () => {
		Notice.shown.length = 0;
		const r = selected(box(), [200, 350]);
		r.click(button(r, 'Lock'));
		assert.equal(r.strokes[0]!.isLocked, true);
		assert.equal(handles(r).length + bars(r).length, 0);
		assert.ok(badge(r));
		assert.deepEqual(Notice.shown, ['Shape locked – you can now write on it']);
		assert.equal(r.steps(), 1);
	});
	for (const [name, p, tool] of [['finger', FINGER, 'pen'], ['mouse', MOUSE, 'pen'], ['pen with the shape tool', PEN, 'shape']] as const) {
		it(`the ${name} draws over a locked shape instead of selecting it`, () => {
			const r = locked({ tool });
			r.drag([[150, 350], [250, 360]], p);
			assert.equal(r.strokes.length, 2);
			assert.equal(r.strokes[0]!.isLocked, true);
		});
	}
	it('a shape locked only inside its shape data counts as locked too', () => {
		const s = box();
		s.shape!.isLocked = true;
		const r = rigWith([s], { stylusOnly: true });
		r.tap([200, 350], FINGER);
		assert.equal(handles(r).length, 0);
		assert.ok(badge(r));
	});
	it('the badge shows when the mouse comes near the corner and hides away from it', () => {
		const r = locked();
		r.move([310, 295], { ...MOUSE, buttons: 0 });
		assert.ok(badge(r)!.classes.has('is-visible'));
		r.move([150, 390], { ...MOUSE, buttons: 0 });
		assert.ok(!badge(r)!.classes.has('is-visible'));
	});
	it('a click on the badge unlocks and selects', () => {
		const r = locked();
		r.click(badge(r)!);
		assert.equal(r.strokes[0]!.isLocked, false);
		assert.equal(shapeOf(r).isLocked, false);
		assert.ok(handles(r).length > 0);
		assert.equal(badge(r), undefined);
	});
	it('undo of locking makes it selectable again, without a badge', () => {
		const r = selected(box(), [200, 350]);
		r.click(button(r, 'Lock'));
		r.undo();
		assert.equal(badge(r), undefined);
		r.tap([200, 350], FINGER);
		assert.ok(handles(r).length > 0);
	});
	it('a badge kept from before an undo does not unlock a shape that is gone', () => {
		const r = locked();
		const old = badge(r)!;
		r.page.strokes = [];
		r.click(old);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('the badge follows into the page after a reload', () => {
		const r = locked();
		const strokes = NotebookEngine.deserialize(r.engine.serialize()).pages[0]!.strokes;
		assert.ok(badge(rigWith(strokes)));
	});
	it('"Edit shape" in the menu of a locked shape does not make it movable', () => {
		const r = locked();
		r.contextMenu([200, 300]);
		Menu.last!.pick('Edit shape…');
		for (const id of ['h_corner_2']) {
			const el = handles(r).find((h) => h.attrs.get('data-handle-id') === id);
			if (el) r.drag([[300, 400], [400, 500]], { ...PEN, on: el });
		}
		assertCorners(shapeOf(r), [[100, 300], [300, 300], [300, 400], [100, 400]]);
	});
});

describe('context menu of a shape', () => {
	const open = (r: PageRig, p: XY) => {
		Menu.last = null;
		const e = r.contextMenu(p);
		return { menu: Menu.last as Menu | null, e };
	};
	it('offers lock, edit and delete', () => {
		const { menu, e } = open(rigWith([box()]), [200, 350]);
		assert.deepEqual(menu!.titles(), ['Lock position', 'Edit shape…', 'Delete shape']);
		assert.ok(e.defaultPrevented);
	});
	it('a locked shape offers to unlock, and does', () => {
		const r = rigWith([box(100, 300, 300, 400, { isLocked: true })]);
		open(r, [200, 350]).menu!.pick('Unlock position');
		assert.equal(r.strokes[0]!.isLocked, false);
	});
	it('delete removes the clicked shape only', () => {
		const other = circle(500, 700, 40);
		const r = rigWith([box(), other]);
		open(r, [200, 350]).menu!.pick('Delete shape');
		assert.deepEqual(r.strokes, [other]);
		assert.equal(r.steps(), 1);
	});
	it('works for the upper of two stacked shapes', () => {
		const lower = box();
		const r = rigWith([lower, circle(200, 350, 30)]);
		open(r, [200, 350]).menu!.pick('Delete shape');
		assert.deepEqual(r.strokes, [lower]);
	});
	it('on empty paper no shape menu opens', () => {
		assert.equal(open(rigWith([box()]), [600, 900]).menu, null);
	});
	it('on handwriting no shape menu opens', () => {
		assert.equal(open(rigWith([ink([[100, 300], [300, 300]])]), [200, 300]).menu, null);
	});
});

describe('edit dialog of a shape', () => {
	function opened(s = box(), tapAt: XY = [200, 350]): PageRig {
		dialog = null;
		const r = rigWith([s]);
		(r.win as unknown as { app: object }).app = {};
		r.tap(tapAt, FINGER);
		r.click(button(r, 'Edit'));
		assert.ok(dialog, 'the dialog is open');
		return r;
	}
	it('a second tap on the selected shape opens it', () => {
		dialog = null;
		const r = rigWith([box()]);
		(r.win as unknown as { app: object }).app = {};
		r.tap([200, 350], FINGER);
		assert.equal(dialog, null);
		r.tap([200, 350], FINGER);
		assert.ok(dialog);
	});
	it('names the shape in its title', () => {
		opened();
		assert.equal(dialog!.contentEl.children[0]!.textContent, 'Adjust Rectangle');
		opened(line([100, 300], [300, 300]), [200, 300]);
		assert.equal(dialog!.contentEl.children[0]!.textContent, 'Adjust Line / arc');
	});
	it('shows the present values', () => {
		const s = box();
		Object.assign(s.style, { width: 7, color: '#1a56db', opacity: 0.5, dashStyle: 'dotted' });
		opened(s);
		assert.deepEqual(['Line width', 'Line color', 'Line opacity', 'Line style'].map((n) => setting(n).value), [7, '#1a56db', 50, 'dotted']);
	});
	it('width, colour, opacity and line style change the page at once, all in one undo step', () => {
		const s = box();
		const r = opened(s);
		setting('Line width').change(9);
		setting('Line color').change('#d92525');
		setting('Line opacity').change(40);
		setting('Line style').change('dashed');
		r.canvas.calls.length = 0;
		r.win.frame();
		const drawn = r.canvas.calls.find((c) => c.op === 'stroke' && c.strokeStyle === '#d92525')!;
		assert.deepEqual([drawn.lineWidth, drawn.globalAlpha], [9, 0.4]);
		dialog!.close();
		assert.equal(shapeOf(r).dashStyle, 'dashed');
		assert.equal(shapeOf(r).opacity, 0.4);
		r.undo();
		assert.equal(r.strokes[0], s);
		assert.equal(s.style.width, 2);
	});
	it('the fill rows appear with the fill and set colour and opacity', () => {
		const r = opened();
		assert.ok(!Setting.all.some((x) => x.name === 'Fill color'));
		setting('Fill shape').change(true);
		assert.equal(shapeOf(r).fillColor, '#242424');
		setting('Fill color').change('#00ff00');
		setting('Fill opacity').change(70);
		assert.deepEqual([shapeOf(r).fillColor, shapeOf(r).fillOpacity], ['#00ff00', 0.7]);
	});
	it('a line has no fill rows', () => {
		opened(line([100, 300], [300, 300]), [200, 300]);
		assert.ok(!Setting.all.some((x) => x.name === 'Fill shape'));
	});
	it('locking there locks the shape and hides the handles', () => {
		const r = opened();
		setting('Lock position').change(true);
		dialog!.close();
		assert.equal(r.strokes[0]!.isLocked && shapeOf(r).isLocked, true);
		assert.equal(handles(r).length, 0);
		assert.equal(r.find('betternotebook-shape-lock-badge').length, 1);
	});
	const press = (label: string) => {
		const b = dialog!.contentEl.querySelectorAll('button').find((x) => x.textContent.includes(label))!;
		b.on.run({ type: 'click', halted: false } as never, false);
	};
	it('delete there closes the dialog and removes the shape', () => {
		const s = box();
		const r = opened(s);
		press('Delete shape');
		assert.equal(dialog, null);
		assert.equal(r.strokes.length, 0);
		r.undo();
		assertCorners(shapeOf(r), [[100, 300], [300, 300], [300, 400], [100, 400]]);
	});
	it('looking at the dialog without changing anything is no edit', () => {
		const r = opened();
		press('Done');
		assert.equal(r.steps(), 0);
	});
	it('delete there is one undo step', () => {
		const r = opened();
		press('Delete shape');
		assert.equal(r.steps(), 1);
	});
	it('handles still work after the dialog was closed', () => {
		const r = opened();
		setting('Line width').change(5);
		press('Done');
		pull(r, 'h_corner_2', [360, 450]);
		assertCorners(shapeOf(r), [[100, 300], [360, 300], [360, 450], [100, 450]]);
		assert.equal(r.strokes[0]!.style.width, 5);
	});
});

describe('damaged or hostile shapes', () => {
	it('markup in a fill colour is only ever a colour', () => {
		const evil = 'url(javascript:alert(1))"><img src=x onerror=alert(1)>';
		const s = box();
		Object.assign(s.shape!, { hasFill: true, fillColor: evil });
		const r = selected(s, [200, 350]);
		assert.equal(r.pageEl.querySelectorAll('img').length, 0);
		assert.equal(shapeOf(r).fillColor, evil);
	});
	it('markup in an id stays an attribute of the lock badge', () => {
		const id = '"><script>alert(1)</script>';
		const r = rigWith([box(100, 300, 300, 400, { id, isLocked: true })]);
		const b = r.find('betternotebook-shape-lock-badge')[0]!;
		assert.equal(b.attrs.get('data-stroke-id'), id);
		assert.equal(r.pageEl.querySelectorAll('script').length, 0);
		r.click(b);
		assert.equal(r.strokes[0]!.isLocked, false);
	});
	it('a handle id with quotes does not break dragging', () => {
		const s = poly('triangle', [[200, 300], [300, 450], [100, 450]]);
		s.shape!.handles[0]!.id = 'a"]b';
		const r = selected(s, [200, 400]);
		assert.doesNotThrow(() => pull(r, 'a"]b', [120, 280]));
	});
	it('a handle called "__proto__" gets no foreign class and changes no built-in', () => {
		const s = box();
		s.shape!.handles[0]!.id = '__proto__';
		const r = selected(s, [200, 350]);
		pull(r, '__proto__', [80, 280]);
		assert.equal(({} as Record<string, unknown>).x, undefined);
		assertAt(at(shapeOf(r), 'h_corner_2'), [300, 400]);
	});
	it('a rectangle with a missing corner can be selected and deleted', () => {
		const s = box();
		s.shape!.handles.pop();
		const r = selected(s, [250, 320]);
		r.click(button(r, 'Delete shape'));
		assert.equal(r.strokes.length, 0);
	});
	it('a rectangle without any handle does not keep the page from being drawn and used', () => {
		const s = box();
		s.shape!.handles = [];
		const r = rigWith([s, box()]);
		r.tap([200, 350], FINGER);
		assert.equal(handles(r).length, 8);
	});
	it('a circle without a centre is not found and does not stop others', () => {
		const s = circle(200, 350, 50);
		delete s.shape!.center;
		s.shape!.handles = [];
		const r = rigWith([box(), s]);
		r.tap([200, 350], FINGER);
		assert.equal(handles(r).length, 8);
	});
	it('an unknown kind of shape is treated by its corners', () => {
		const s = poly('polygon', [[200, 300], [300, 450], [100, 450]]);
		(s.shape as unknown as { type: string }).type = 'blob';
		assert.equal(handles(selected(s, [200, 400])).length, 3);
	});
	for (const [name, rx] of [['negative', -80], ['NaN', NaN], ['1e308', 1e308]] as const) {
		it(`a circle with a radius of ${name} is drawn and the page still works`, () => {
			const s = circle(300, 300, 50);
			s.shape!.radiusX = rx;
			const r = rigWith([s, box(100, 600, 300, 700)]);
			r.tap([200, 600], PEN);
			assert.equal(r.strokes.length, 3);
			for (const c of r.canvas.calls.filter((x) => x.op === 'ellipse')) assert.ok(!((c.args[2] as number) < 0), 'a negative radius throws in a browser');
		});
	}
	it('a polygon with 20,000 corners opens and is hit-tested without a noticeable wait', () => {
		const pts = Array.from({ length: 20_000 }, (_, i) => [400 + 300 * Math.cos(i / 3183), 500 + 300 * Math.sin(i / 3183)] as XY);
		const r = rigWith([poly('polygon', pts)]);
		const t0 = Date.now();
		for (let i = 0; i < 20; i++) r.contextMenu([400, 500 + i]);
		assert.ok(Date.now() - t0 < 2000);
	});
	it('one shape without a list of handles does not keep the page from opening', () => {
		const s = box();
		delete (s.shape as unknown as Record<string, unknown>).handles;
		const file = JSON.stringify({ version: 1, groups: ['Standard'], pages: [{ id: 'p', strokes: [s, box()], images: [] }] });
		const r = rigWith(NotebookEngine.deserialize(file).pages[0]!.strokes);
		r.tap([200, 350], FINGER);
		assert.ok(handles(r).length > 0);
	});
});

describe('angles snap', () => {
	const NO_SNAP = { angleSnap: { enabled: false, step: 45, range: 3 } };
	/** Draws and holds still, the pen stays down. */
	const held = (path: XY[], o: RigOptions = {}) => {
		const r = pageRig({ tool: 'pen', ...o });
		draw(r, path);
		r.win.wait(600);
		return r;
	};
	const label = (r: PageRig) => r.find('betternotebook-rotate-angle')[0];

	it('a held line that is nearly level becomes level', () => {
		const r = held([[100, 300], [300, 306]]);
		assert.equal(label(r)!.textContent, '0°');
		assert.ok(label(r)!.classes.has('is-snapped'));
		r.up([300, 306]);
		assert.equal(at(shapeOf(r), 'h_end')[1], 300);
		assert.equal(label(r), undefined);
	});
	it('a held line that is nearly upright becomes upright', () => {
		const r = held([[100, 300], [105, 500]]);
		r.up([105, 500]);
		assertAt(at(shapeOf(r), 'h_end'), [100, 500], 0.2);
	});
	it('a held line that stands clearly askew is left alone', () => {
		const r = held([[100, 300], [300, 340]]);
		r.up([300, 340]);
		assertAt(at(shapeOf(r), 'h_end'), [300, 340]);
	});
	it('switched off a held line stays as drawn', () => {
		const r = held([[100, 300], [300, 306]], { ink: NO_SNAP });
		r.up([300, 306]);
		assertAt(at(shapeOf(r), 'h_end'), [300, 306]);
	});
	it('a held line can be turned on: it snaps on the way and lets go again', () => {
		const r = held([[100, 300], [300, 340]]);
		r.move([300, 304]);
		assert.ok(label(r)!.classes.has('is-snapped'));
		r.move([300, 360]);
		assert.ok(!label(r)!.classes.has('is-snapped'));
		r.up([300, 360]);
		assertAt(at(shapeOf(r), 'h_end'), [300, 360]);
	});
	it('the shape tool levels a line on release', () => {
		const r = pageRig({ tool: 'shape' });
		draw(r, [[100, 300], [300, 306]]);
		r.up([300, 306]);
		assert.equal(at(shapeOf(r), 'h_end')[1], 300);
	});
	it('a dragged end snaps to the other one, which stays', () => {
		for (const [id, to, want] of [['h_end', [300, 304], [300, 300]], ['h_start', [100, 496], [100, 500]]] as [string, XY, XY][]) {
			const r = selected(line([100, 300], [300, 500]), [200, 400]);
			pull(r, id, to);
			assertAt(at(shapeOf(r), id), want, 0.2);
			assertAt(at(shapeOf(r), id === 'h_end' ? 'h_start' : 'h_end'), id === 'h_end' ? [100, 300] : [300, 500]);
		}
	});
	it('a corner shows its angle while it is dragged', () => {
		const r = selected(poly('triangle', [[200, 300], [300, 450], [100, 450]]), [200, 400]);
		const on = handle(r, 'h_corner_0');
		r.down([200, 300], { ...PEN, on });
		r.move([103, 255], { ...PEN, on });
		assert.equal(label(r)!.textContent, '45°');
		r.up([103, 255], { ...PEN, on });
		// Upright on one side and diagonal on the other: both are caught
		assertAt(corners(shapeOf(r))[0]!, [100, 250], 0.2);
		assert.equal(label(r), undefined);
	});
	it('turning a line snaps the line itself and shows its angle', () => {
		// 20° below level; a quarter turn of the button's own would leave it askew
		const a = (20 * Math.PI) / 180;
		const c: XY = [300, 400];
		const r = selected(line([c[0] - 100 * Math.cos(a), c[1] - 100 * Math.sin(a)], [c[0] + 100 * Math.cos(a), c[1] + 100 * Math.sin(a)]), c);
		const on = r.find('betternotebook-rotate-handle')[0]!;
		const from: XY = [parseFloat(on.style.left!), parseFloat(on.style.top!)];
		const by = (-19 * Math.PI) / 180;
		const to: XY = [c[0] + (from[0] - c[0]) * Math.cos(by) - (from[1] - c[1]) * Math.sin(by), c[1] + (from[0] - c[0]) * Math.sin(by) + (from[1] - c[1]) * Math.cos(by)];
		r.down(from, { ...PEN, on });
		r.move(to, { ...PEN, on });
		assert.equal(label(r)!.textContent, '0°');
		r.up(to, { ...PEN, on });
		assert.ok(near(at(shapeOf(r), 'h_start')[1], at(shapeOf(r), 'h_end')[1], 1e-6));
	});
});

describe('moving a line', () => {
	const mover = (r: PageRig) => r.find('role-move')[0];
	const move = (r: PageRig, dx: number, dy: number, p: PressOptions = PEN) => {
		const el = mover(r)!;
		const from: XY = [parseFloat(el.style.left!), parseFloat(el.style.top!)];
		r.drag([from, [from[0] + dx, from[1] + dy]], { ...p, on: el });
	};
	it('its handle takes the whole line along, bow included, in one undo step', () => {
		for (const p of [PEN, FINGER]) {
			const s = line([100, 300], [300, 300], [200, 340]);
			const r = selected(s, [200, 340]);
			move(r, 50, 100, p);
			const now = shapeOf(r);
			assertAt(at(now, 'h_start'), [150, 400]);
			assertAt(at(now, 'h_mid'), [250, 440]);
			assertAt(at(now, 'h_end'), [350, 400]);
			r.undo();
			assert.equal(r.strokes[0], s);
		}
	});
	it('many small moves add up without drifting', () => {
		const r = selected(line([100, 300], [300, 300]), [200, 300]);
		const el = mover(r)!;
		const from: XY = [parseFloat(el.style.left!), parseFloat(el.style.top!)];
		r.down(from, { ...PEN, on: el });
		for (let i = 1; i <= 40; i++) r.move([from[0] + i, from[1] + i], { ...PEN, on: el });
		r.up([from[0] + 40, from[1] + 40], { ...PEN, on: el });
		assertAt(at(shapeOf(r), 'h_start'), [140, 340]);
	});
	it('the line stays on the page', () => {
		const r = selected(line([100, 300], [300, 300]), [200, 300]);
		move(r, -5000, -5000);
		assertAt(at(shapeOf(r), 'h_start'), [0, 0]);
		assertAt(at(shapeOf(r), 'h_end'), [200, 0]);
	});
	it('the middle handle only bends: both ends stay', () => {
		const r = selected(line([100, 300], [300, 300]), [200, 300]);
		pull(r, 'h_mid', [200, 380]);
		assertAt(at(shapeOf(r), 'h_start'), [100, 300]);
		assertAt(at(shapeOf(r), 'h_end'), [300, 300]);
		assertAt(at(shapeOf(r), 'h_mid'), [200, 380]);
	});
	it('the move handle keeps clear of the line, its handles, the rotate button and the page edge', () => {
		for (const [a, b] of [[[100, 300], [300, 300]], [[100, 300], [100, 500]], [[100, 300], [300, 500]], [[300, 300], [100, 500]], [[100, 300], [130, 300]], [[100, 1095], [300, 1095]]] as [XY, XY][]) {
			const mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
			const r = selected(line(a, b), mid);
			const el = mover(r)!;
			const p: XY = [parseFloat(el.style.left!), parseFloat(el.style.top!)];
			const turnEl = r.find('betternotebook-rotate-handle')[0]!;
			for (const q of [a, b, mid, [parseFloat(turnEl.style.left!), parseFloat(turnEl.style.top!)] as XY]) assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) >= 24, `${p} is too close to ${q}`);
			assert.ok(p[0] > 0 && p[0] < 794 && p[1] > 0 && p[1] < 1123, `${p} is off the page`);
		}
	});
	it('only lines have it', () => {
		assert.equal(mover(selected(box(), [200, 300])), undefined);
	});
});
