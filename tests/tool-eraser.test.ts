import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ink, near, pageRig, picture, rectShape, PageRig, PressOptions, RigOptions, XY } from './helpers/page-rig';
import { eraseFromStroke, eraseStrokes, newStrokeId } from '../src/utils/eraser';
import { computeBoundingBox, computeShapeBoundingBox } from '../src/utils/geometry';
import { rotateShapeAbout } from '../src/utils/rotation';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { LassoManager } from '../src/engine/lasso-manager';
import { createBox } from '../src/text/text-controller';
import { Menu } from './mocks/obsidian';
import { DEFAULT_TEXT_DEFAULTS } from '../src/types';
import type { EraserMode, GeometricShape, PageTape, Stroke, StrokeStyle } from '../src/types';

const PEN: PressOptions = { device: 'pen' };
const FINGER: PressOptions = { device: 'touch' };
const MOUSE: PressOptions = { device: 'mouse' };

type Over = Omit<Partial<Stroke>, 'style'> & { style?: Partial<StrokeStyle> };
/** A straight line from (100,100) to (300,100) with a point every 10 px. */
const row = (y = 100, over: Over = {}): Stroke =>
	ink(Array.from({ length: 21 }, (_, i) => [100 + i * 10, y] as XY), over as never);
/** The same line made of its two ends only. */
const bar = (y = 100, over: Over = {}): Stroke => ink([[100, y], [300, y]], over as never);

/** Left and right end of every stroke, left to right. */
const spans = (strokes: Stroke[]): XY[] =>
	strokes
		.map((s) => [Math.min(...s.points.map((p) => p.x)), Math.max(...s.points.map((p) => p.x))] as XY)
		.sort((a, b) => a[0] - b[0]);

/** Checks a horizontal line that was cut once: nothing left inside (from, to), at most `slack` lost outside. */
function assertGap(strokes: Stroke[], from: number, to: number, slack = 4): void {
	const s = spans(strokes);
	assert.equal(s.length, 2, `two pieces, not ${JSON.stringify(s)}`);
	assert.ok(s[0]![1] <= from + 0.01 && s[0]![1] >= from - slack, `left piece ends at ${s[0]![1]}, expected about ${from}`);
	assert.ok(s[1]![0] >= to - 0.01 && s[1]![0] <= to + slack, `right piece begins at ${s[1]![0]}, expected about ${to}`);
}

function circle(cx: number, cy: number, rx: number, ry = rx, over: Partial<Stroke> = {}): Stroke {
	const shape: GeometricShape = {
		type: 'circle', isClosed: true, center: { x: cx, y: cy }, radiusX: rx, radiusY: ry,
		handles: [
			{ id: 'h_center', x: cx, y: cy, role: 'corner' },
			{ id: 'h_rad_x', x: cx + rx, y: cy, role: 'radius' },
			{ id: 'h_rad_y', x: cx, y: cy + ry, role: 'radius' },
		],
	};
	return ink([[cx + rx, cy], [cx, cy + ry]], { shape, ...over });
}

function lineShape(a: XY, b: XY, mid: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], over: Partial<Stroke> = {}): Stroke {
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
	});
}

function triangle(a: XY, b: XY, c: XY): Stroke {
	return ink([a, b, c], {
		shape: { type: 'triangle', isClosed: true, handles: [a, b, c].map(([x, y], i) => ({ id: `h_corner_${i}`, x, y, role: 'corner' as const })) },
	});
}

const strip = (id: string, a: XY, b: XY, width: number, strokes: Stroke[] = []): PageTape =>
	({ id, points: [a, b].map(([x, y]) => ({ x, y, pressure: 0.5, time: 0 })), width, color: '#FDE9A9', strokes }) as PageTape;

const eraser = (strokes: Stroke[], o: RigOptions & { mode?: EraserMode; radius?: number } = {}): PageRig =>
	pageRig({
		tool: 'eraser',
		...o,
		page: { ...o.page, strokes },
		style: { eraserMode: o.mode ?? 'precision', eraserRadius: o.radius ?? 10, ...o.style },
	});

const cursor = (r: PageRig) => r.find('betternotebook-eraser-cursor')[0]!;
const isShown = (r: PageRig) => cursor(r).classes.has('is-active');

// ----------------------------------------------------------------------------

describe('precision eraser: what is cut out of one stroke', () => {
	const cuts: [string, number, number, number][] = [
		['a fine eraser on a thin line', 8, 1, 8.5],
		['a medium eraser on a thin line', 16, 2, 17],
		['a broad eraser on a thin line', 28, 2, 29],
		['a fine eraser on a thick line', 8, 12, 14],
		['a tiny eraser on a hairline', 1, 0.5, 1.25],
	];
	for (const [name, radius, width, reach] of cuts) {
		it(`${name} leaves a gap as wide as the circle plus the ink`, () => {
			const left = eraseFromStroke(row(100, { style: { width } }), 200, 100, radius)!;
			assertGap(left, 200 - reach, 200 + reach, Math.max(0.6, reach / 3 + 0.1));
		});
	}
	it('off centre the gap is narrower: the circle only grazes the line', () => {
		const centre = spans(eraseFromStroke(bar(), 200, 100, 20)!);
		const graze = spans(eraseFromStroke(bar(), 200, 118, 20)!);
		assert.ok(graze[1]![0] - graze[0]![1] < centre[1]![0] - centre[0]![1] - 10);
	});
	it('a line whose ink edge ends exactly where the circle begins is left whole', () => {
		assert.equal(eraseFromStroke(bar(), 200, 111.01, 10), null);
	});
	it('the merest touch between two points neither cuts nor replaces the line', () => {
		assert.equal(eraseFromStroke(bar(), 200, 110.98, 10), null);
	});
	it('ink just inside the circle is cut although the centre line is outside it', () => {
		const left = eraseFromStroke(bar(100, { style: { width: 10 } }), 200, 112, 10);
		assert.equal(left?.length, 2);
	});
	it('erasing the first end leaves one shorter stroke', () => {
		const left = eraseFromStroke(row(), 100, 100, 10)!;
		assert.equal(left.length, 1);
		assert.ok(spans(left)[0]![0] >= 111 && spans(left)[0]![0] <= 120);
		assert.equal(spans(left)[0]![1], 300);
	});
	it('erasing the last end leaves one shorter stroke', () => {
		const left = eraseFromStroke(row(), 300, 100, 10)!;
		assert.equal(left.length, 1);
		assert.equal(spans(left)[0]![0], 100);
		assert.ok(spans(left)[0]![1] <= 289 && spans(left)[0]![1] >= 280);
	});
	it('a dot under the eraser disappears without a rest', () => {
		assert.deepEqual(eraseFromStroke(ink([[50, 50]]), 54, 50, 10), []);
	});
	it('a dot beside the eraser stays', () => {
		assert.equal(eraseFromStroke(ink([[50, 50]]), 70, 50, 10), null);
	});
	it('a stroke that crosses the eraser three times falls into four pieces', () => {
		const zigzag = ink([[0, 0], [100, 0], [100, 10], [0, 10], [0, 20], [100, 20]]);
		assert.equal(eraseFromStroke(zigzag, 50, 10, 12)!.length, 4);
	});
	it('a closed loop cut once stays two arms that end at the gap', () => {
		const loop = ink(Array.from({ length: 61 }, (_, i) => [200 + 80 * Math.cos((i * Math.PI) / 30), 200 + 80 * Math.sin((i * Math.PI) / 30)] as XY));
		const left = eraseFromStroke(loop, 120, 200, 10)!;
		assert.equal(left.length, 2);
		for (const p of left.flatMap((s) => s.points)) assert.ok(Math.hypot(p.x - 120, p.y - 200) > 11);
	});
	it('no point that is left lies inside the circle, whatever the stroke looks like', () => {
		const wild = ink(Array.from({ length: 80 }, (_, i) => [200 + 60 * Math.sin(i * 1.7), 200 + 60 * Math.cos(i * 2.3)] as XY));
		const left = eraseFromStroke(wild, 200, 200, 15)!;
		assert.ok(left.length > 5);
		for (const p of left.flatMap((s) => s.points)) assert.ok(Math.hypot(p.x - 200, p.y - 200) > 16);
	});
	it('pieces keep the order in which they were written', () => {
		const left = eraseFromStroke(row(), 200, 100, 10)!;
		const times = left.flatMap((s) => s.points.map((p) => p.time));
		assert.deepEqual(times, times.slice().sort((a, b) => a - b));
	});
	it('the pressure at the new ends lies between that of the old points, so the line does not swell at the cut', () => {
		const s = bar();
		s.points[0]!.pressure = 0.2;
		s.points[1]!.pressure = 0.8;
		const [a, b] = eraseFromStroke(s, 200, 100, 10)!;
		assert.ok(near(a!.points.at(-1)!.pressure, 0.2 + 0.6 * ((a!.points.at(-1)!.x - 100) / 200), 1e-6));
		assert.ok(near(b!.points[0]!.pressure, 0.2 + 0.6 * ((b!.points[0]!.x - 100) / 200), 1e-6));
	});
	it('a diagonal line is cut around the eraser, not beside it', () => {
		const left = eraseFromStroke(ink([[0, 0], [200, 200]]), 100, 100, 10)!;
		const end = left[0]!.points.at(-1)!;
		assert.ok(near(end.x, end.y, 1e-6));
		assert.ok(Math.hypot(end.x - 100, end.y - 100) > 11 && Math.hypot(end.x - 100, end.y - 100) < 15);
	});
	it('untouched far parts keep exactly their points', () => {
		const s = row();
		const left = eraseFromStroke(s, 200, 100, 10)!;
		for (const p of s.points.filter((q) => Math.abs(q.x - 200) > 30)) {
			assert.ok(left.some((t) => t.points.some((q) => q.x === p.x && q.y === p.y && q.time === p.time)));
		}
	});
	it('the frame around a piece holds all its ink', () => {
		for (const piece of eraseFromStroke(row(100, { style: { width: 9 } }), 200, 100, 10)!) {
			const [min, max] = spans([piece])[0]!;
			assert.ok(piece.bbox!.minX <= min - 4.5 && piece.bbox!.maxX >= max + 4.5);
			assert.ok(piece.bbox!.minY <= 95.5 && piece.bbox!.maxY >= 104.5);
		}
	});
	it('a stroke with repeated identical points can be cut', () => {
		const s = ink([[100, 100], [200, 100], [200, 100], [200, 100], [300, 100]]);
		assertGap(eraseFromStroke(s, 200, 100, 10)!, 189, 211);
	});
	it('a rest of a single point is dropped, not left as a dot', () => {
		const s = ink([[100, 100], [112, 100], [120, 100]]);
		const left = eraseFromStroke(s, 114, 100, 10)!;
		assert.ok(left.every((x) => x.points.length >= 2));
	});
	it('a stroke without a stored frame is cut like one with it', () => {
		const s = row();
		const framed = { ...s, bbox: computeBoundingBox(s.points, 2) };
		assert.deepEqual(spans(eraseFromStroke(s, 170, 100, 10)!), spans(eraseFromStroke(framed, 170, 100, 10)!));
	});
	it('a piece can be cut again', () => {
		const first = eraseFromStroke(row(), 200, 100, 10)!;
		const second = eraseFromStroke(first[0]!, 150, 100, 10)!;
		assertGap(second, 139, 161);
	});
	it('ids for pieces do not repeat in a burst of cuts', () => {
		assert.equal(new Set(Array.from({ length: 5000 }, newStrokeId)).size, 5000);
	});
});

describe('one eraser step over a list of strokes', () => {
	it('returns nothing when no stroke is touched, so nothing is redrawn or saved', () => {
		assert.equal(eraseStrokes([row(), row(300)], 200, 200, 10, 'precision'), null);
		assert.equal(eraseStrokes([], 200, 200, 10, 'stroke'), null);
	});
	it('untouched strokes stay the very same objects', () => {
		const [a, b, c] = [row(100), row(200), row(300)];
		const { next } = eraseStrokes([a, b, c], 200, 200, 10, 'precision')!;
		assert.equal(next[0], a);
		assert.equal(next.at(-1), c);
		assert.ok(!next.includes(b));
	});
	it('the pieces take the place of their stroke, so what was on top stays on top', () => {
		const [a, b, c] = [row(100), row(200), row(300)];
		const { next } = eraseStrokes([a, b, c], 200, 200, 10, 'precision')!;
		assert.deepEqual(next.map((s) => s.points[0]!.y), [100, 200, 200, 300]);
	});
	it('the given list is not changed', () => {
		const list = [row(100), row(200)];
		const before = list.slice();
		eraseStrokes(list, 200, 200, 10, 'stroke');
		assert.deepEqual(list, before);
	});
	it('the stroke eraser takes the whole stroke at the slightest touch of its end', () => {
		assert.deepEqual(eraseStrokes([row()], 308, 100, 10, 'stroke')!.next, []);
	});
	it('the stroke eraser takes every stroke at a crossing', () => {
		const other = row(250);
		const { next } = eraseStrokes([row(100), ink([[200, 0], [200, 200]]), other], 200, 100, 10, 'stroke')!;
		assert.deepEqual(next, [other]);
	});
	it('the stroke eraser grabs a long segment between two far points', () => {
		assert.deepEqual(eraseStrokes([ink([[0, 0], [700, 1000]])], 350, 500, 5, 'stroke')!.next, []);
	});
	it('the region to redraw covers the whole touched stroke, not only the circle', () => {
		const { dirty } = eraseStrokes([row()], 200, 100, 10, 'precision')!;
		assert.ok(dirty.minX <= 99 && dirty.maxX >= 301 && dirty.minY <= 99 && dirty.maxY >= 101);
	});
	it('the region to redraw joins all touched strokes and leaves out the others', () => {
		const { dirty } = eraseStrokes([ink([[200, 50], [200, 100]]), ink([[200, 100], [200, 150]]), row(900)], 200, 100, 10, 'stroke')!;
		assert.ok(dirty.minY <= 50 && dirty.maxY >= 150 && dirty.maxY < 300);
	});
	it('the region to redraw holds a whole shape although its stored points are only its diagonal', () => {
		const s = circle(200, 200, 60);
		const { dirty } = eraseStrokes([s], 200, 140, 10, 'precision')!;
		assert.ok(dirty.minX <= 139 && dirty.maxX >= 261 && dirty.minY <= 139 && dirty.maxY >= 261);
	});

	for (const mode of ['precision', 'stroke'] as EraserMode[]) {
		it(`the ${mode} eraser removes a shape as a whole, never in pieces`, () => {
			assert.deepEqual(eraseStrokes([rectShape(100, 100, 200, 200)], 100, 150, 5, mode)!.next, []);
		});
		it(`the ${mode} eraser spares a stroke locked by itself and one whose shape is locked`, () => {
			const shape = rectShape(100, 100, 200, 200);
			shape.shape!.isLocked = true;
			assert.equal(eraseStrokes([row(150, { isLocked: true }), shape], 150, 150, 10, mode), null);
		});
		it(`the ${mode} eraser takes the free stroke and leaves the locked one at the same spot`, () => {
			const locked = row(100, { isLocked: true });
			const { next } = eraseStrokes([locked, row(100)], 200, 100, 10, mode)!;
			assert.ok(next.includes(locked));
			assert.equal(next.length, mode === 'stroke' ? 1 : 3);
		});
	}

	const shapes: [string, Stroke, XY, XY][] = [
		['a circle', circle(200, 200, 80), [285, 200], [300, 200]],
		['a flat ellipse', circle(200, 200, 100, 20), [200, 228], [200, 250]],
		['a triangle', triangle([200, 100], [300, 300], [100, 300]), [200, 305], [120, 150]],
		['a straight line', lineShape([100, 100], [300, 100]), [200, 108], [200, 130]],
		['a line bent into an arc', lineShape([100, 200], [300, 200], [200, 100]), [150, 128], [200, 160]],
	];
	for (const [name, s, hit, miss] of shapes) {
		it(`${name} goes when its drawn line is touched and stays when the eraser passes beside it`, () => {
			assert.deepEqual(eraseStrokes([s], hit[0], hit[1], 10, 'precision')?.next, []);
			assert.equal(eraseStrokes([s], miss[0], miss[1], 10, 'precision'), null);
		});
	}
	it('a turned rectangle is hit where it is drawn, not where it once was', () => {
		const s = rectShape(100, 180, 300, 220);
		rotateShapeAbout(s.shape!, { x: 200, y: 200 }, Math.PI / 2);
		assert.deepEqual(eraseStrokes([s], 200, 105, 5, 'precision')?.next, []);
		assert.equal(eraseStrokes([s], 110, 200, 5, 'precision'), null);
	});
	it('a turned ellipse is hit where it is drawn, not where it once was', () => {
		const s = circle(200, 200, 100, 20);
		rotateShapeAbout(s.shape!, { x: 200, y: 200 }, Math.PI / 2);
		assert.deepEqual(eraseStrokes([s], 200, 295, 5, 'precision')?.next, []);
		assert.equal(eraseStrokes([s], 290, 200, 5, 'precision'), null);
	});
});

describe('eraser on the page', () => {
	for (const [name, p] of [['pen', PEN], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} cuts a hole into a line and undo closes it again`, () => {
			const s = row();
			const r = eraser([s]);
			r.drag([[200, 60], [200, 140]], p);
			assertGap(r.strokes, 189, 211);
			r.undo();
			assert.deepEqual(r.strokes, [s]);
		});
		it(`a short press of the ${name} without moving erases too`, () => {
			const r = eraser([row()]);
			r.tap([200, 100], p);
			assert.equal(r.strokes.length, 2);
			assert.equal(r.steps(), 1);
		});
	}
	it('erasing starts with the press, before the pen moves', () => {
		const r = eraser([row()]);
		r.down([200, 100]);
		assert.equal(r.strokes.length, 2);
		r.up([200, 100]);
	});
	it('stroke mode takes the whole line on the page', () => {
		const other = row(400);
		const r = eraser([row(), other], { mode: 'stroke' });
		r.drag([[200, 60], [200, 140]]);
		assert.deepEqual(r.strokes, [other]);
	});
	it('stroke mode sweeps up all lines on its way in one undo step', () => {
		const r = eraser([row(100), row(200), row(300)], { mode: 'stroke' });
		r.drag([[200, 60], [200, 340]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 1);
	});
	it('wiping along a line removes it completely', () => {
		const r = eraser([row()]);
		r.drag([[90, 100], [310, 100]]);
		assert.equal(r.strokes.length, 0);
	});
	it('wiping along half a line leaves the other half', () => {
		const r = eraser([row()]);
		r.drag([[90, 100], [200, 100]]);
		assert.equal(r.strokes.length, 1);
		assert.ok(near(spans(r.strokes)[0]![0], 212, 4));
	});
	it('a broad eraser cuts a wider hole than a fine one', () => {
		const holes = [8, 16, 28].map((radius) => {
			const r = eraser([row()], { radius });
			r.tap([200, 100]);
			const s = spans(r.strokes);
			return s[1]![0] - s[0]![1];
		});
		assert.ok(holes[0]! >= 18 && holes[1]! >= 34 && holes[2]! >= 58, String(holes));
		assert.ok(holes[0]! < holes[1]! && holes[1]! < holes[2]!);
	});
	it('a size chosen in the menu counts for the next press', () => {
		const r = eraser([row()], { radius: 8 });
		r.style({ eraserRadius: 28 });
		r.tap([200, 100]);
		assertGap(r.strokes, 171, 229, 11);
	});
	it('a mode chosen in the menu counts for the next press', () => {
		const r = eraser([row()]);
		r.style({ eraserMode: 'stroke' });
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 0);
	});
	it('without a stored mode the eraser cuts precisely', () => {
		const r = pageRig({ tool: 'eraser', page: { strokes: [row()] }, style: { eraserMode: undefined } });
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 2);
	});
	it('without a stored size the medium size (16) is used', () => {
		const r = pageRig({ tool: 'eraser', page: { strokes: [row()] }, style: { eraserRadius: undefined } });
		r.tap([200, 100]);
		assertGap(r.strokes, 183, 217, 6);
	});

	const zooms: [number, number][] = [[0.5, 32], [1, 16], [2, 8], [4, 4]];
	for (const [zoom, reach] of zooms) {
		it(`at zoom ${zoom} the eraser keeps its size on the screen: ${reach} px of the page`, () => {
			const r = eraser([row()], { radius: 16, zoom });
			r.tap([200, 100]);
			assertGap(r.strokes, 200 - reach - 1, 200 + reach + 1, reach / 3 + 1);
		});
	}
	it('with zoom-adaptive sizes switched off the eraser keeps its size on the page', () => {
		const r = eraser([row()], { radius: 16, zoom: 2 });
		r.pc.setZoomAdaptive(false);
		r.tap([200, 100]);
		assertGap(r.strokes, 183, 217, 7);
	});

	it('highlighter strokes are cut across their full width', () => {
		const r = eraser([row(100, { style: { tool: 'highlighter', width: 20 } })]);
		r.tap([200, 118]);
		assert.equal(r.strokes.length, 2);
		assert.ok(r.strokes.every((s) => s.style.tool === 'highlighter' && s.style.width === 20));
	});
	it('ink and the highlighter below it are cut together', () => {
		const r = eraser([row(100, { style: { tool: 'highlighter', width: 20 } }), row(100)]);
		r.tap([200, 100]);
		assert.deepEqual(r.strokes.map((s) => s.style.tool), ['highlighter', 'highlighter', 'pen', 'pen']);
	});
	it('pieces keep colour, dash, opacity and pressure of the stroke', () => {
		const style = { color: '#d92525', width: 5, dashStyle: 'dashed' as const, opacity: 0.4, pressureSensitivity: 1.5 };
		const r = eraser([row(100, { style })]);
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 2);
		for (const s of r.strokes) for (const [k, v] of Object.entries(style)) assert.equal(s.style[k as 'color'], v);
	});
	it('recolouring one piece later does not touch the other', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		assert.notEqual(r.strokes[0]!.style, r.strokes[1]!.style);
	});
	it('a locked stroke stays under the eraser and no undo step is made', () => {
		const s = row(100, { isLocked: true });
		const r = eraser([s]);
		r.drag([[90, 100], [310, 100]]);
		assert.deepEqual(r.strokes, [s]);
		assert.equal(r.steps(), 0);
	});
	it('writing on a locked shape can be erased, the shape stays', () => {
		const box = rectShape(50, 50, 350, 150, { isLocked: true });
		const r = eraser([box, row()]);
		r.drag([[90, 100], [310, 100]]);
		assert.deepEqual(r.strokes, [box]);
	});
	it('the pen eraser removes a shape it is pressed on', () => {
		const r = eraser([rectShape(100, 100, 200, 200)]);
		r.tap([100, 150]);
		assert.equal(r.strokes.length, 0);
	});
	it('a finger that wipes in from outside removes a shape', () => {
		const r = eraser([rectShape(100, 100, 200, 200)]);
		r.drag([[60, 150], [120, 150]], FINGER);
		assert.equal(r.strokes.length, 0);
	});
	it('erasing the selected shape takes its handles and bar away', () => {
		const r = eraser([rectShape(100, 100, 200, 200)]);
		r.tap([150, 150], FINGER);
		assert.ok(r.find('betternotebook-shape-handle').length > 0);
		r.drag([[60, 150], [120, 150]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.find('betternotebook-shape-handle').length, 0);
		assert.equal(r.find('betternotebook-shape-floating-bar').length, 0);
	});
	it('the lock badge of a locked shape survives erasing around it', () => {
		const r = eraser([rectShape(100, 100, 200, 200, { isLocked: true }), row(150)]);
		r.drag([[90, 150], [310, 150]]);
		assert.equal(r.find('betternotebook-shape-lock-badge').length, 1);
	});
	it('images stay, whatever the eraser does on them', () => {
		const img = picture(100, 50, 200, 100, { isLocked: true });
		const r = eraser([row()], { page: { images: [img] } });
		r.drag([[90, 100], [310, 100]]);
		assert.deepEqual(r.page.images, [img]);
		assert.equal(r.strokes.length, 0);
	});
	it('text boxes stay under the eraser', () => {
		const text = createBox({ x: 100, y: 80 }, { ...DEFAULT_TEXT_DEFAULTS, color: '#242424' }, 200);
		const r = eraser([row()], { mode: 'stroke' });
		r.page.texts = [text];
		r.drag([[90, 100], [310, 100]]);
		assert.equal(r.page.texts.length, 1);
		assert.equal(r.page.texts[0], text);
		assert.equal(r.strokes.length, 0);
	});
	it('an empty page stays empty and makes no undo step', () => {
		const r = eraser([]);
		r.drag([[90, 100], [310, 100]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('strokes at the page corners are reached', () => {
		const r = eraser([ink([[0, 0], [5, 5]]), ink([[789, 1118], [794, 1123]])]);
		r.tap([0, 0]);
		r.tap([794, 1123]);
		assert.equal(r.strokes.length, 0);
	});
	it('dragging the eraser out of the page and back keeps erasing', () => {
		const r = eraser([row(20), row(60)], { mode: 'stroke' });
		r.drag([[200, 20], [200, -80], [200, 60]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 1);
	});
	it('the page shows the hole: the line is redrawn as two pieces', () => {
		const r = eraser([row()]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.tap([200, 100]);
		assert.equal(r.canvas.calls.filter((c) => c.op === 'stroke' && c.strokeStyle === '#242424').length, 2);
	});
	it('only the area around the erased line is redrawn', () => {
		const r = eraser([row(), row(900)]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.tap([200, 100]);
		const [, y, , h] = r.canvas.calls.find((c) => c.op === 'fillRect')!.args as number[];
		assert.ok(y! >= 80 && y! + h! <= 120);
	});
	it('many moves within one frame redraw the page once', () => {
		const r = eraser([row()]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.drag([[120, 100], [280, 100]], {}, 30);
		assert.equal(r.canvas.calls.filter((c) => c.op === 'fillRect').length, 1);
	});
	it('erasing nothing redraws nothing', () => {
		const r = eraser([row()]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.drag([[120, 400], [280, 400]]);
		assert.equal(r.canvas.calls.length, 0);
	});
	it('every finished erase asks for a save', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		assert.ok(r.log.changed >= 1);
	});
	it('erasing never opens the radial menu or snaps a shape, even when the pen rests', () => {
		const r = eraser([row()]);
		r.down([200, 100]);
		r.win.wait(2000);
		r.up([200, 100]);
		assert.equal(r.log.radial.length, 0);
		assert.ok(r.strokes.every((s) => !s.shape));
	});
});

describe('fast eraser movements', () => {
	it('one jump across the page misses no line on the way', () => {
		const lines = Array.from({ length: 10 }, (_, i) => row(100 + i * 80));
		const r = eraser(lines, { mode: 'stroke' });
		r.down([200, 40]);
		r.move([200, 1000]);
		r.up([200, 1000]);
		assert.equal(r.strokes.length, 0);
	});
	it('a fast precise wipe leaves a clean channel without islands', () => {
		const r = eraser([row()], { radius: 8 });
		r.down([140, 100]);
		r.move([260, 100]);
		r.up([260, 100]);
		assertGap(r.strokes, 131, 269);
	});
	it('a fast diagonal wipe cuts every line at the crossing', () => {
		const r = eraser([row(150), row(200), row(250)]);
		r.down([100, 100]);
		r.move([300, 300]);
		r.up([300, 300]);
		assert.equal(r.strokes.length, 6);
		for (const y of [150, 200, 250]) {
			const s = spans(r.strokes.filter((x) => x.points[0]!.y === y));
			assert.ok(s[0]![1] < y - 5 && s[1]![0] > y + 5, `cut at ${y}`);
		}
	});
	it('samples collected by the browser between two frames all count', () => {
		const r = eraser([row(100), row(300)], { mode: 'stroke' });
		r.down([50, 50]);
		// Out along x=50, over to the lines and back again before the frame ends
		const at = (x: number, y: number) => ({ clientX: x, clientY: y, pressure: 0.5, timeStamp: 0 });
		const e = { getCoalescedEvents: () => [at(200, 50), at(200, 320), at(50, 320), at(50, 50)] };
		const move = (r.canvas as unknown as { on: { list: { type: string; fn: (e: unknown) => void }[] } }).on.list.find((l) => l.type === 'pointermove')!;
		move.fn({ ...at(50, 50), ...e, type: 'pointermove', pointerId: 1, pointerType: 'pen', button: -1, buttons: 1 });
		r.up([50, 50]);
		assert.equal(r.strokes.length, 0);
	});
	it('a new press starts anew: nothing between two presses is erased', () => {
		const middle = row(200);
		const r = eraser([row(100), middle, row(300)], { mode: 'stroke' });
		r.tap([200, 100]);
		r.tap([200, 300]);
		assert.deepEqual(r.strokes, [middle]);
	});
	it('hovering with the pen lifted erases nothing', () => {
		const s = row();
		const r = eraser([s]);
		for (let x = 90; x < 310; x += 10) r.move([x, 100], { buttons: 0 });
		assert.deepEqual(r.strokes, [s]);
	});
	it('ten thousand points are wiped away without a noticeable wait', () => {
		const long = ink(Array.from({ length: 10_000 }, (_, i) => [100 + (i % 200), 100 + Math.floor(i / 200) * 4] as XY));
		const r = eraser([long], { radius: 28 });
		const t0 = Date.now();
		r.drag([[90, 100], [310, 200], [90, 300]]);
		assert.ok(Date.now() - t0 < 3000);
		assert.ok(r.strokes.length > 1);
	});
	it('a wipe across a page with a thousand strokes leaves every untouched one as it was', () => {
		const strokes = Array.from({ length: 1000 }, (_, i) => ink([[(i % 25) * 30, Math.floor(i / 25) * 25], [(i % 25) * 30 + 15, Math.floor(i / 25) * 25]]));
		const r = eraser(strokes, { mode: 'stroke' });
		r.drag([[0, 500], [780, 500]]);
		assert.equal(r.strokes.length, 975);
		assert.ok(r.strokes.every((s) => strokes.includes(s)));
	});
});

describe('eraser: undo and redo', () => {
	it('one wipe over many strokes is one step', () => {
		const strokes = [row(100), row(120), row(140)];
		const r = eraser(strokes);
		r.drag([[200, 80], [200, 160]]);
		assert.equal(r.strokes.length, 6);
		r.undo();
		assert.deepEqual(r.strokes, strokes);
		assert.equal(r.steps(), 0);
	});
	it('two wipes are two steps, undone one after the other', () => {
		const r = eraser([row()]);
		r.tap([150, 100]);
		r.tap([250, 100]);
		assert.equal(r.strokes.length, 3);
		r.undo();
		assertGap(r.strokes, 139, 161);
		r.undo();
		assert.equal(r.strokes.length, 1);
	});
	it('the original stroke object is untouched after erasing', () => {
		const s = row();
		const before = structuredClone(s.points);
		const r = eraser([s]);
		r.drag([[90, 100], [250, 100]]);
		assert.deepEqual(s.points, before);
		r.undo();
		assert.equal(r.strokes[0], s);
	});
	it('redo gives back exactly the same pieces', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		const pieces = r.strokes.slice();
		r.undo();
		r.redo();
		assert.deepEqual(r.strokes, pieces);
	});
	it('undo after erasing a stroke completely puts it back at its place in the stack', () => {
		const strokes = [row(100), row(200), row(300)];
		const r = eraser(strokes, { mode: 'stroke' });
		r.tap([200, 200]);
		r.undo();
		assert.deepEqual(r.strokes, strokes);
	});
	it('undoing and redoing many times leaves no duplicate pieces', () => {
		const r = eraser([row()]);
		r.tap([150, 100]);
		r.tap([250, 100]);
		for (let i = 0; i < 5; i++) { r.undo(); r.undo(); r.redo(); r.redo(); }
		assert.equal(r.strokes.length, 3);
		assert.equal(new Set(r.strokes.map((s) => s.id)).size, 3);
	});
	it('write, erase, undo: the writing is back; undo again: it is gone', () => {
		const r = pageRig();
		r.drag([[100, 100], [300, 100]]);
		r.tool('eraser');
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 2);
		r.undo();
		assert.equal(r.strokes.length, 1);
		r.undo();
		assert.equal(r.strokes.length, 0);
	});
	it('writing after an undo of the eraser drops the redo', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		r.undo();
		r.tool('pen');
		r.drag([[100, 300], [200, 300]]);
		r.redo();
		assert.equal(r.strokes.length, 2);
		assert.equal(r.strokes[0]!.points.length, 21);
	});
	it('undo while the eraser is still down leaves the steps before it intact', () => {
		const [a, b] = [row(100), row(300)];
		const r = eraser([a, b]);
		r.tap([200, 300]);
		r.down([200, 60]);
		r.move([200, 100]);
		r.undo();
		r.up([200, 100]);
		// However the running erase is treated, going back all the way must pass no foreign state
		r.undo();
		r.undo();
		assert.deepEqual(r.strokes, [a, b]);
		r.redo();
		assert.equal(r.strokes.length, 3, 'the first erase can be redone');
	});
});

describe('interrupted erasing', () => {
	const interruptions: [string, (r: PageRig) => void][] = [
		['the system cancels the pen', (r) => void r.cancel([200, 100])],
		['the window loses focus', (r) => r.win.listeners.run({ type: 'blur' } as never, false)],
		['a pinch takes over', (r) => r.pc.cancelCurrentStroke()],
		['the page is closed', (r) => r.destroy()],
	];
	for (const [name, interrupt] of interruptions) {
		it(`${name}: what was erased stays erased as one undo step`, () => {
			const s = row();
			const r = eraser([s, row(300)]);
			r.down([200, 100]);
			r.move([210, 100]);
			interrupt(r);
			assert.equal(r.strokes.length, 3);
			r.engine.undo();
			assert.equal(r.page.strokes[0], s);
			assert.equal(r.steps(), 0);
		});
		if (name === 'the page is closed') continue;
		it(`${name}: moving on erases nothing more, the next press works again`, () => {
			const r = eraser([row(100), row(300)]);
			r.down([200, 100]);
			interrupt(r);
			r.move([200, 300]);
			assert.equal(r.strokes.length, 3);
			r.up([200, 300]);
			r.tap([200, 300]);
			assert.equal(r.strokes.length, 4);
			assert.equal(r.steps(), 2);
		});
	}
	it('a second finger does not take over the eraser of the first', () => {
		const r = eraser([row(100), row(300)], { mode: 'stroke' });
		r.down([200, 60], { ...FINGER, id: 1 });
		r.down([200, 260], { ...FINGER, id: 2 });
		r.move([200, 320], { ...FINGER, id: 2 });
		assert.equal(r.strokes.length, 2);
		r.up([200, 320], { ...FINGER, id: 2 });
		r.move([200, 120], { ...FINGER, id: 1 });
		r.up([200, 120], { ...FINGER, id: 1 });
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [300]);
	});
	it('the pen wins over a palm that began to erase', () => {
		const r = eraser([row(100), row(300)], { mode: 'stroke' });
		r.down([500, 500], { ...FINGER, id: 5 });
		r.down([200, 100], { ...PEN, id: 1 });
		r.move([500, 300], { ...FINGER, id: 5 });
		r.up([200, 100], { ...PEN, id: 1 });
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [300]);
	});
	it('a finger that comes down while the pen erases changes nothing', () => {
		const r = eraser([row(100), row(300)], { mode: 'stroke' });
		r.down([200, 60], { ...PEN, id: 1 });
		r.down([200, 300], { ...FINGER, id: 5 });
		r.up([200, 300], { ...FINGER, id: 5 });
		assert.equal(r.strokes.length, 2);
		r.move([200, 100], { ...PEN, id: 1 });
		r.up([200, 100], { ...PEN, id: 1 });
		assert.equal(r.strokes.length, 1);
	});
	it('a resting hand does not erase', () => {
		const r = eraser([row()]);
		r.log.ignored.add(7);
		r.drag([[200, 60], [200, 140]], { ...FINGER, id: 7 });
		assert.equal(r.strokes.length, 1);
	});
	it('with "pen only" fingers do not erase, the pen still does', () => {
		const r = eraser([row()], { stylusOnly: true });
		r.drag([[200, 60], [200, 140]], FINGER);
		assert.equal(r.strokes.length, 1);
		r.drag([[200, 60], [200, 140]], PEN);
		assert.equal(r.strokes.length, 2);
	});
	it('while two fingers zoom, nothing is erased', () => {
		const r = eraser([row()]);
		r.log.gesture = true;
		r.drag([[200, 60], [200, 140]], FINGER);
		assert.equal(r.strokes.length, 1);
	});
	it('holding a finger still with the eraser opens the radial menu and the wipe ends there', () => {
		const r = eraser([row(300)]);
		r.down([200, 100], FINGER);
		r.win.wait(600);
		assert.equal(r.log.radial.length, 1);
		r.move([200, 300], FINGER);
		r.up([200, 300], FINGER);
		assert.equal(r.strokes.length, 1);
	});
	it('changing to the pen in the middle of a wipe does not leave the wipe open', () => {
		const r = eraser([row()]);
		r.down([200, 60]);
		r.move([200, 100]);
		r.tool('pen');
		r.up([200, 100]);
		assert.equal(r.steps(), 1);
	});
	it('after such a change the pen writes', () => {
		const r = eraser([row()]);
		r.down([200, 100]);
		r.tool('pen');
		r.up([200, 100]);
		r.drag([[100, 400], [200, 400]]);
		assert.equal(r.strokes.at(-1)!.points[0]!.y, 400);
	});
});

describe('eraser held by a button', () => {
	const BACK: PressOptions = { device: 'pen', button: 5, buttons: 32 };
	const SIDE: PressOptions = { device: 'pen', button: 2, buttons: 2 };
	const RIGHT: PressOptions = { device: 'mouse', button: 2, buttons: 2 };

	it('the eraser end of the pen erases while the pen tool is chosen', () => {
		const r = pageRig({ page: { strokes: [row()] }, style: { eraserRadius: 10 } });
		r.drag([[200, 60], [200, 140]], BACK);
		assertGap(r.strokes, 189, 211);
	});
	it('after the eraser end is lifted the tip writes again', () => {
		const r = pageRig({ page: { strokes: [row()] } });
		r.drag([[200, 60], [200, 140]], BACK);
		r.drag([[100, 400], [200, 400]], PEN);
		assert.equal(r.strokes.length, 3);
		assert.equal(r.strokes.at(-1)!.style.tool, 'pen');
	});
	it('the eraser end uses the chosen mode', () => {
		const r = pageRig({ page: { strokes: [row()] }, style: { eraserMode: 'stroke' } });
		r.tap([200, 100], BACK);
		assert.equal(r.strokes.length, 0);
	});
	it('the eraser end works from the highlighter and returns to it', () => {
		const r = pageRig({ tool: 'highlighter', page: { strokes: [row()] }, style: { eraserMode: 'stroke' } });
		r.tap([200, 100], BACK);
		r.drag([[100, 400], [200, 400]], PEN);
		assert.deepEqual(r.strokes.map((s) => s.style.tool), ['highlighter']);
	});
	it('the eraser end set to "highlighter" marks instead of erasing', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { penEraserAction: 'highlighter' } });
		r.drag([[100, 300], [300, 300]], BACK);
		assert.deepEqual(r.strokes.map((s) => s.style.tool), ['pen', 'highlighter']);
	});
	it('the eraser end set to "nothing" writes like the tip', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { penEraserAction: 'none' } });
		r.drag([[200, 60], [200, 140]], BACK);
		assert.deepEqual(r.strokes.map((s) => s.style.tool), ['pen', 'pen']);
	});
	it('the side button erases when it is set to the eraser', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { penBarrelAction: 'eraser' } });
		r.drag([[200, 60], [200, 140]], SIDE);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.log.radial.length, 0);
	});
	it('the side button opens the radial menu by default and erases nothing', () => {
		const r = pageRig({ page: { strokes: [row()] } });
		r.drag([[200, 60], [200, 140]], SIDE);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.log.radial.length, 1);
	});
	it('the eraser button of the pen still counts when the system reports it on an emulated mouse', () => {
		const r = pageRig({ page: { strokes: [row()] } });
		r.move([200, 60], { ...PEN, buttons: 0 });
		r.down([200, 60], { device: 'mouse', id: 9, button: 5, buttons: 32 });
		r.drag([[200, 60], [200, 140]], PEN);
		assert.equal(r.strokes.length, 2);
		assert.ok(r.strokes.every((s) => s.points[0]!.y === 100));
	});
	it('the right mouse button erases while held, when it is set to the eraser', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { mouseRightAction: 'eraser' } });
		r.drag([[200, 60], [200, 140]], RIGHT);
		assert.equal(r.strokes.length, 2);
		r.drag([[100, 400], [200, 400]], MOUSE);
		assert.equal(r.strokes.at(-1)!.style.tool, 'pen');
	});
	it('no context menu opens after erasing with the right button', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { mouseRightAction: 'eraser' } });
		Menu.last = null;
		r.drag([[200, 60], [200, 140]], RIGHT);
		assert.equal(r.contextMenu([200, 140]).defaultPrevented, true);
		assert.equal(Menu.last, null);
	});
	it('a shape keeps its right-click menu although the right button erases elsewhere', () => {
		const r = pageRig({ page: { strokes: [rectShape(100, 100, 200, 200)] }, ink: { mouseRightAction: 'eraser' } });
		Menu.last = null;
		r.down([150, 150], RIGHT);
		r.up([150, 150], RIGHT);
		r.contextMenu([150, 150]);
		assert.equal(r.strokes.length, 1);
		assert.ok((Menu.last as Menu | null)?.titles().includes('Delete shape'));
	});
	it('a cancelled press with the eraser end gives the pen back', () => {
		const r = pageRig({ page: { strokes: [row()] } });
		r.down([200, 60], BACK);
		r.cancel([200, 60], BACK);
		r.drag([[100, 400], [200, 400]], PEN);
		assert.equal(r.strokes.at(-1)!.style.tool, 'pen');
		assert.equal(r.strokes.length, 2);
	});
	it('losing the window while the right button erases gives the pen back', () => {
		const r = pageRig({ page: { strokes: [row()] }, ink: { mouseRightAction: 'eraser' } });
		r.down([200, 60], RIGHT);
		r.win.listeners.run({ type: 'blur' } as never, false);
		r.drag([[100, 400], [200, 400]], MOUSE);
		assert.equal(r.strokes.at(-1)!.style.tool, 'pen');
	});
});

describe('eraser cursor', () => {
	it('is a circle of the eraser size around the pointer', () => {
		const r = eraser([], { radius: 16 });
		r.move([200, 150], { ...MOUSE, buttons: 0 });
		assert.ok(isShown(r));
		assert.deepEqual(['left', 'top', 'width', 'height'].map((k) => cursor(r).style[k]), ['200px', '150px', '32px', '32px']);
	});
	it('shows the hole that is really cut at a high zoom', () => {
		const r = eraser([row()], { radius: 16, zoom: 2 });
		r.move([200, 100], { ...MOUSE, buttons: 0 });
		const w = parseFloat(cursor(r).style.width!);
		r.tap([200, 100], MOUSE);
		const s = spans(r.strokes);
		assert.ok(near(s[1]![0] - s[0]![1], w + 2, 7));
	});
	it('follows while erasing', () => {
		const r = eraser([row()]);
		r.down([100, 60]);
		r.move([240, 90]);
		assert.ok(isShown(r));
		assert.equal(cursor(r).style.left, '240px');
		assert.equal(cursor(r).style.top, '90px');
	});
	it('grows as soon as a larger size is chosen', () => {
		const r = eraser([], { radius: 8 });
		r.style({ eraserRadius: 28 });
		r.move([200, 150], { ...MOUSE, buttons: 0 });
		assert.equal(cursor(r).style.width, '56px');
	});
	for (const [name, p, shown] of [['pen', PEN, false], ['finger', FINGER, false], ['mouse', MOUSE, true]] as const) {
		it(`after lifting the ${name} it is ${shown ? 'still there, for the mouse still hovers' : 'gone'}`, () => {
			const r = eraser([row()]);
			r.drag([[200, 60], [200, 140]], p);
			assert.equal(isShown(r), shown);
		});
	}
	it('goes when the pointer leaves the page', () => {
		const r = eraser([]);
		r.move([200, 150], { ...MOUSE, buttons: 0 });
		const leave = (r.canvas as unknown as { on: { list: { type: string; fn: (e: unknown) => void }[] } }).on.list.find((l) => l.type === 'pointerleave')!;
		leave.fn({ type: 'pointerleave', relatedTarget: null });
		assert.equal(isShown(r), false);
	});
	it('goes when another tool is chosen', () => {
		const r = eraser([]);
		r.move([200, 150], { ...MOUSE, buttons: 0 });
		r.tool('pen');
		assert.equal(isShown(r), false);
	});
	it('stays when only the eraser size changes', () => {
		const r = eraser([]);
		r.move([200, 150], { ...MOUSE, buttons: 0 });
		r.style({ eraserRadius: 28 });
		assert.ok(isShown(r));
	});
	for (const tool of ['pen', 'highlighter', 'shape', 'lasso', 'text'] as const) {
		it(`never shows with the ${tool} tool`, () => {
			const r = pageRig({ tool });
			r.move([200, 150], { ...MOUSE, buttons: 0 });
			assert.equal(isShown(r), false);
		});
	}
	it('shows while the eraser end of the pen is down and goes with it', () => {
		const back: PressOptions = { device: 'pen', button: 5, buttons: 32 };
		const r = pageRig();
		r.down([200, 60], back);
		r.move([200, 100], back);
		assert.ok(isShown(r));
		r.up([200, 100], back);
		assert.equal(isShown(r), false);
	});
	it('goes after the right button erased', () => {
		const right: PressOptions = { device: 'mouse', button: 2, buttons: 2 };
		const r = pageRig({ ink: { mouseRightAction: 'eraser' } });
		r.drag([[200, 60], [200, 100]], right);
		assert.equal(isShown(r), false);
	});
});

describe('clear page', () => {
	it('removes all writing, one undo brings all of it back', () => {
		const strokes = [row(), rectShape(100, 300, 200, 400), row(500, { style: { tool: 'highlighter' } })];
		const r = eraser(strokes);
		r.pc.clearStrokes();
		assert.equal(r.strokes.length, 0);
		r.undo();
		assert.deepEqual(r.strokes, strokes);
		assert.equal(r.steps(), 0);
	});
	it('redo clears again', () => {
		const r = eraser([row()]);
		r.pc.clearStrokes();
		r.undo();
		r.redo();
		assert.equal(r.strokes.length, 0);
	});
	it('images stay', () => {
		const img = picture(300, 300);
		const r = eraser([row()], { page: { images: [img] } });
		r.pc.clearStrokes();
		assert.deepEqual(r.page.images, [img]);
	});
	it('an empty page makes no undo step', () => {
		const r = eraser([]);
		r.pc.clearStrokes();
		assert.equal(r.steps(), 0);
	});
	it('takes the handles and bar of a selected shape away', () => {
		const r = eraser([rectShape(100, 100, 200, 200)]);
		r.tap([150, 150], FINGER);
		r.pc.clearStrokes();
		assert.equal(r.find('betternotebook-shape-handle').length + r.find('betternotebook-rotate-handle').length, 0);
	});
	it('takes the badge of a locked shape away', () => {
		const r = eraser([rectShape(100, 100, 200, 200, { isLocked: true })]);
		assert.equal(r.find('betternotebook-shape-lock-badge').length, 1);
		r.pc.clearStrokes();
		assert.equal(r.find('betternotebook-shape-lock-badge').length, 0);
	});
	it('the page is drawn empty afterwards', () => {
		const r = eraser([row()]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.pc.clearStrokes();
		r.win.frame();
		assert.ok(r.canvas.calls.some((c) => c.op === 'fillRect'));
		assert.equal(r.canvas.calls.filter((c) => c.op === 'stroke' && c.strokeStyle === '#242424').length, 0);
	});
	it('one can write on after clearing', () => {
		const r = pageRig({ page: { strokes: [row()] } });
		r.pc.clearStrokes();
		r.drag([[100, 400], [200, 400]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 2);
	});
});

describe('eraser together with other tools', () => {
	it('starting to erase lets go of a lasso selection without deleting it', () => {
		const r = pageRig({ tool: 'lasso', page: { strokes: [row()] }, style: { lassoMode: 'rectangle' } });
		r.drag([[80, 80], [320, 120]]);
		assert.equal(r.lasso.getActiveSelection()?.strokes.length, 1);
		r.tool('eraser');
		assert.equal(r.lasso.getActiveSelection(), null);
		assert.equal(r.strokes.length, 1);
	});
	it('what was copied can still be pasted after the original was erased', () => {
		const r = pageRig({ tool: 'lasso', page: { strokes: [row()] }, style: { lassoMode: 'rectangle', eraserMode: 'stroke' } });
		r.drag([[80, 80], [320, 120]]);
		r.lasso.copySelectionToClipboard();
		r.tool('eraser');
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 0);
		assert.ok(LassoManager.hasClipboardContent());
		r.pc.pasteLassoClipboard({ x: 300, y: 300 });
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.points.length, 21);
	});
	it('a piece can be selected and moved without its sibling', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		r.tool('lasso', { lassoMode: 'rectangle' });
		r.drag([[80, 80], [195, 120]]);
		r.drag([[150, 100], [150, 200]]);
		assert.deepEqual(r.strokes.map((s) => Math.round(s.points[0]!.y)).sort(), [100, 200]);
	});
	it('ink hidden by covered tape is not erased, the visible rest is', () => {
		const r = eraser([row()], { mode: 'stroke', page: { tapes: [strip('t', [100, 100], [200, 100], 30)] } });
		r.drag([[260, 60], [260, 140]]);
		assert.equal(r.strokes.length, 1);
		const [from, to] = spans(r.strokes)[0]!;
		assert.ok(from === 100 && to > 195 && to < 220);
	});
	it('under an uncovered tape everything can be erased', () => {
		const r = eraser([row()], { page: { tapes: [strip('t', [150, 100], [250, 100], 30)] } });
		r.openTapes.add('t');
		r.drag([[200, 40], [200, 160]]);
		assert.equal(r.strokes.length, 2);
	});
	it('writing on a covered tape is erased, the tape itself stays', () => {
		const r = eraser([], { page: { tapes: [strip('t', [100, 100], [300, 100], 40, [row(100)])] } });
		r.drag([[200, 40], [200, 160]]);
		assert.equal(r.tapes.length, 1);
		assert.equal(r.tapes[0]!.strokes.length, 2);
		r.undo();
		assert.equal(r.tapes[0]!.strokes.length, 1);
	});
	it('a dot of an i set with the pen can be erased alone', () => {
		const r = pageRig({ style: { eraserRadius: 8 } });
		r.tap([200, 80]);
		r.drag([[200, 110], [200, 160]]);
		r.tool('eraser');
		r.tap([200, 80]);
		assert.equal(r.strokes.length, 1);
		assert.ok(r.strokes[0]!.points[0]!.y >= 110);
	});
	it('erasing on a page leaves its duplicate alone', () => {
		const r = eraser([row()]);
		const other = r.engine.duplicatePage(r.page.id)!;
		r.tap([200, 100]);
		assert.equal(other.strokes.length, 1);
		assert.equal(other.strokes[0]!.points.length, 21);
	});
	it('the erased page is saved without the erased part', () => {
		const r = eraser([row()]);
		r.tap([200, 100]);
		const saved = NotebookEngine.deserialize(r.engine.serialize());
		assertGap(saved.pages[0]!.strokes, 189, 211);
	});
});

describe('eraser on damaged or hostile notebooks', () => {
	const good = () => row(300);

	it('a stroke without any points is skipped and the others are erased', () => {
		const empty = ink([]);
		const r = eraser([empty, row()]);
		r.tap([200, 100]);
		assert.equal(r.strokes.length, 3);
		assert.equal(r.strokes[0], empty);
	});
	const numbers: [string, unknown][] = [['null', null], ['Infinity (1e999)', Infinity], ['1e308', 1e308], ['text', '<img src=x>'], ['missing', undefined]];
	for (const [name, v] of numbers) {
		it(`a coordinate that is ${name} neither stops the eraser nor touches other strokes`, () => {
			const bad = ink([[100, 100], [110, 100]]);
			(bad.points[1] as unknown as Record<string, unknown>).y = v;
			const other = good();
			const { next } = eraseStrokes([row(100), bad, other], 200, 100, 10, 'precision')!;
			assert.ok(next.includes(other));
			assert.ok(next.filter((s) => s !== bad && s !== other).length >= 2);
		});
	}
	it('a shape without handles is skipped', () => {
		const s = ink([[100, 100]], { shape: { type: 'rectangle', isClosed: true, handles: [] } });
		assert.equal(eraseStrokes([s], 100, 100, 10, 'precision'), null);
	});
	it('a line shape that has lost an end is skipped', () => {
		const s = lineShape([100, 100], [300, 100]);
		s.shape!.handles.pop();
		assert.equal(eraseStrokes([s], 200, 100, 10, 'stroke'), null);
	});
	it('a frame that lies about the stroke does not make the eraser take ink it never touched', () => {
		const s = row();
		s.bbox = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
		assert.equal(eraseStrokes([s], 200, 900, 10, 'stroke'), null);
	});
	it('strokes that share one id are erased by position, not by name', () => {
		const [a, b] = [row(100, { id: 'x' }), row(300, { id: 'x' })];
		const r = eraser([a, b], { mode: 'stroke' });
		r.tap([200, 100]);
		assert.deepEqual(r.strokes, [b]);
	});
	it('"__proto__" as an id changes nothing outside the page', () => {
		const r = eraser([row(100, { id: '__proto__' })]);
		r.tap([200, 100]);
		assert.equal(({} as Record<string, unknown>).points, undefined);
		assert.equal(r.strokes.length, 2);
	});
	it('a colour with markup stays plain text in the pieces', () => {
		const color = '"><script>alert(1)</script>';
		const r = eraser([row(100, { style: { color } })]);
		r.tap([200, 100]);
		assert.deepEqual(r.strokes.map((s) => s.style.color), [color, color]);
		assert.equal(r.pageEl.querySelectorAll('script').length, 0);
	});
	it('a very thick line (1e6 px) is erased as a whole, quickly', () => {
		const t0 = Date.now();
		assert.deepEqual(eraseStrokes([row(100, { style: { width: 1e6 } })], 200, 500, 10, 'precision')!.next, []);
		assert.ok(Date.now() - t0 < 500);
	});
	it('a line of negative width is still erased or skipped without an error', () => {
		assert.doesNotThrow(() => eraseStrokes([row(100, { style: { width: -4 } })], 200, 100, 10, 'precision'));
	});
	for (const [name, radius] of [['NaN', NaN], ['zero', 0]] as const) {
		it(`an eraser size of ${name} in the settings falls back to a usable eraser`, () => {
			const r = eraser([row()], { radius });
			r.tap([200, 100]);
			assertGap(r.strokes, 183, 217, 6);
		});
	}
	it('a point far outside the page does not blow up the notebook when the line is cut', () => {
		const left = eraseFromStroke(ink([[0, 100], [1e6, 100]]), 200, 100, 10)!;
		assert.equal(left.length, 2);
		assert.ok(left.reduce((n, s) => n + s.points.length, 0) < 1000, 'only points near the cut are needed');
	});
	it('the stroke eraser under tape copes with a point far outside the page', () => {
		const s = ink([[0, 100], [1e6, 100]]);
		let asked = 0;
		eraseStrokes([s], 200, 100, 10, 'stroke', () => { asked++; return false; });
		assert.ok(asked < 100_000, `asked ${asked} times`);
	});
	for (const [name, bad] of [
		['without points', { id: 'x', style: { color: '#000', width: 2, tool: 'pen', smoothing: 0 } }],
		['without a style', { id: 'x', points: [{ x: 1, y: 1, pressure: 0.5, time: 0 }] }],
	] as const) {
		it(`one stroke ${name} in the file does not keep the page from opening`, () => {
			const file = JSON.stringify({ version: 1, groups: ['Standard'], pages: [{ id: 'p', strokes: [bad, good()], images: [] }] });
			const strokes = NotebookEngine.deserialize(file).pages[0]!.strokes;
			const r = eraser(strokes);
			r.tap([200, 300]);
			assert.ok(r.strokes.length >= 2);
		});
	}
	it('a frame computed from the stroke is used when the file has none', () => {
		const s = circle(200, 200, 50);
		assert.equal(s.bbox, undefined);
		const { dirty } = eraseStrokes([s], 200, 150, 5, 'stroke')!;
		assert.deepEqual(dirty, computeShapeBoundingBox(s.shape!, 2));
	});
});
