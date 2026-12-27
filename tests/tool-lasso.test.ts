/**
 * The lasso as a person uses it: on a real page with pen, finger and mouse, then a look at the
 * notebook. Study tape has its own tests (tape-lasso.test.ts).
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Menu, Notice } from 'obsidian';
import { ink, pageRig, PageRig, picture, PressOptions, rectShape, RigElement, RigOptions, XY } from './helpers/page-rig';
import { LassoClipboard, LassoManager } from '../src/engine/lasso-manager';
import { DEFAULT_LASSO_FILTER, LassoFilterSettings, LassoSelectionMode, NotebookPage, PageText, Stroke, StrokeStyle } from '../src/types';
import { defaultStyle } from '../src/text/presets';
import {
	computeCombinedBoundingBox,
	duplicateSelectedItems,
	isImageSelectedByLasso,
	isStrokeSelectedByLasso,
	polygonTester,
	shapeOutline,
} from '../src/utils/lasso-geometry';
import { isPointInPolygon } from '../src/utils/geometry';

type Mock = typeof Menu & { last: { titles(): string[]; pick(t: string): unknown } | null };
const menu = () => (Menu as unknown as Mock).last;
const shown = () => (Notice as unknown as { shown: string[] }).shown;

const COPY = 'Copy to clipboard';
const DUPLICATE = 'Duplicate selection (+30px offset)';
const DELETE = 'Delete selected items';
const PASTE = 'Paste copied items';
const COLOR = 'Color';
const EMBED = 'Embed in note';
const BAR_BUTTON = 'betternotebook-lasso-action-btn';
const FINGER: PressOptions = { device: 'touch' };
const MOUSE: PressOptions = { device: 'mouse' };

beforeEach(() => {
	(Menu as unknown as Mock).last = null;
	shown().length = 0;
});

/** A page with the lasso in hand. */
function lasso(page: Partial<NotebookPage>, mode: LassoSelectionMode = 'rectangle', o: RigOptions = {}): PageRig {
	return pageRig({ ...o, tool: 'lasso', style: { lassoMode: mode, ...o.style }, page });
}

/** Draws a rectangle from corner to corner on the page itself. */
const frame = (r: PageRig, a: XY, b: XY, p: PressOptions = {}) => r.drag([a, b], { on: r.canvas, ...p });
/** Circles an area by hand. */
const circle = (r: PageRig, x0: number, y0: number, x1: number, y1: number, p: PressOptions = {}) =>
	r.drag([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], { on: r.canvas, ...p });

/** One line of ink from (100,100) to (200,100), selected. Its box is 90..210 x 90..110. */
function selected(o: RigOptions = {}): PageRig {
	const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] }, 'rectangle', o);
	frame(r, [80, 80], [220, 120]);
	assert.equal(count(r), 1);
	return r;
}

function count(r: PageRig): number {
	const s = r.lasso.getActiveSelection();
	return s ? s.strokes.length + s.images.length + s.texts.length + s.tapes.length : 0;
}
const chosen = (r: PageRig) => {
	const s = r.lasso.getActiveSelection();
	return s ? [...s.strokes, ...s.images, ...s.texts].map((x) => x.id) : [];
};
const button = (r: PageRig, title: string): RigElement => {
	const b = r.find(BAR_BUTTON).find((x) => x.title === title);
	assert.ok(b, `no button "${title}"`);
	return b;
};
const titles = (r: PageRig) => r.find(BAR_BUTTON).map((b) => b.title);
const press = (r: PageRig, title: string) => r.click(button(r, title));
const recolour = (r: PageRig, index: number) => {
	press(r, COLOR);
	r.click(r.find('betternotebook-lasso-color-swatch')[index]!);
};
const handle = (r: PageRig, role: string) => r.find(`role-${role}`)[0]!;
const rotateButton = (r: PageRig) => r.find('betternotebook-rotate-handle')[0]!;

const close = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 0.01, `${what} expected ${b}, got ${a}`);
function at(p: { x: number; y: number } | undefined, x: number, y: number): void {
	assert.ok(p);
	close(p.x, x, 'x');
	close(p.y, y, 'y');
}
function box(r: PageRig, minX: number, minY: number, maxX: number, maxY: number): void {
	const b = r.lasso.getActiveSelection()!.bbox;
	close(b.minX, minX, 'left');
	close(b.minY, minY, 'top');
	close(b.maxX, maxX, 'right');
	close(b.maxY, maxY, 'bottom');
}
/** What is on the page, without the caches a stroke may carry. */
const content = (r: PageRig) =>
	JSON.stringify({ s: r.page.strokes.map((s) => ({ ...s, bbox: 0 })), i: r.page.images, t: r.page.texts ?? [] });

function note(id: string, x: number, y: number, over: Partial<PageText> = {}): PageText {
	return {
		id, x, y, width: 100, blocks: [{ type: 'p', runs: [{ text: 'Hi' }] }],
		fontFamily: 'default', fontSize: 12, color: '#000000', style: defaultStyle(), ...over,
	};
}
const only = (key: keyof LassoFilterSettings): LassoFilterSettings => ({
	all: false, handwriting: false, highlighter: false, shapes: false, images: false, texts: false, tapes: false, [key]: true,
});
function straight(x0: number, y0: number, x1: number, y1: number, over: Partial<Stroke> = {}): Stroke {
	return ink([[x0, y0], [x1, y1]], {
		shape: { type: 'line', isClosed: false, handles: [
			{ id: 'a', x: x0, y: y0, role: 'start' },
			{ id: 'm', x: (x0 + x1) / 2, y: (y0 + y1) / 2, role: 'mid' },
			{ id: 'b', x: x1, y: y1, role: 'end' },
		] },
		...over,
	});
}
function ellipse(x: number, y: number, rx: number, ry: number, over: Partial<Stroke> = {}, rotation?: number): Stroke {
	return ink([[x - rx, y], [x + rx, y]], {
		shape: { type: 'circle', isClosed: true, handles: [{ id: 'r', x: x + rx, y, role: 'radius' }], center: { x, y }, radiusX: rx, radiusY: ry, ...(rotation ? { rotation } : {}) },
		...over,
	});
}
const styled = (points: XY[], style: Partial<StrokeStyle>, id = `i${points[0]![1]}`): Stroke => ink(points, { id, style } as never);
/** Everything the lasso can pick up, in one area (100..400 x 100..400). */
const mixed = () => ({
	strokes: [
		ink([[120, 120], [180, 120]], { id: 'pen' }),
		styled([[120, 160], [180, 160]], { tool: 'highlighter' }, 'marker'),
		rectShape(250, 120, 300, 170, { id: 'shape' }),
	],
	images: [picture(120, 220, 100, 80, { id: 'photo' })],
	texts: [note('text', 260, 260)],
});

describe('lasso: circling things', () => {
	for (const mode of ['rectangle', 'freehand'] as const) {
		for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
			it(`${mode}: the ${name} selects ink inside and leaves ink outside`, () => {
				const r = lasso({ strokes: [ink([[100, 100], [200, 100]], { id: 'in' }), ink([[100, 400], [200, 400]], { id: 'out' })] }, mode);
				if (mode === 'rectangle') frame(r, [80, 80], [220, 120], p);
				else circle(r, 80, 80, 220, 120, p);
				assert.deepEqual(chosen(r), ['in']);
				assert.equal(r.strokes.length, 2, 'the lasso leaves no ink of its own');
			});
		}
		// A line of 100 px with a certain part inside
		for (const [part, taken] of [[25, false], [50, false], [57, false], [63, true], [100, true]] as const) {
			it(`${mode}: ink that is ${part} % inside is ${taken ? '' : 'not '}selected`, () => {
				const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] }, mode);
				if (mode === 'rectangle') frame(r, [50, 50], [100 + part, 150]);
				else circle(r, 50, 50, 100 + part, 150);
				assert.equal(count(r), taken ? 1 : 0);
			});
		}
	}
	for (const [name, a, b] of [
		['bottom right to top left', [220, 120], [80, 80]],
		['top right to bottom left', [220, 80], [80, 120]],
		['bottom left to top right', [80, 120], [220, 80]],
	] as [string, XY, XY][]) {
		it(`a rectangle may be drawn from ${name}`, () => {
			const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
			frame(r, a, b);
			assert.equal(count(r), 1);
		});
	}
	it('a loop that is not closed is closed with a straight line', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] }, 'freehand');
		r.drag([[80, 80], [220, 80], [220, 120], [80, 120]]);
		assert.equal(count(r), 1);
	});
	it('ink in the notch of a C-shaped loop is not selected, although it is inside its outer box', () => {
		const r = lasso({ strokes: [ink([[200, 200], [280, 200]], { id: 'notch' }), ink([[110, 200], [120, 200]], { id: 'arm' })] }, 'freehand');
		r.drag([[80, 80], [300, 80], [300, 120], [150, 120], [150, 280], [300, 280], [300, 320], [80, 320]]);
		assert.deepEqual(chosen(r), ['arm']);
	});
	it('a rectangle counts only from its first to its last corner, not the way in between', () => {
		const r = lasso({ strokes: [ink([[300, 300], [350, 300]])] });
		r.drag([[80, 80], [400, 400], [200, 150]]);
		assert.equal(count(r), 0);
	});
	it('an empty area selects nothing and shows no bar', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
		frame(r, [300, 300], [500, 500]);
		assert.equal(r.lasso.hasActiveSelection(), false);
		assert.equal(r.find('betternotebook-lasso-box').length, 0);
		assert.equal(r.find(BAR_BUTTON).length, 0);
	});
	it('a tiny rectangle (under 8 px) counts as a slip, not as a selection', () => {
		const r = lasso({ strokes: [ink([[102, 102], [104, 102]])] });
		frame(r, [100, 100], [106, 106]);
		assert.equal(count(r), 0);
	});
	it('a flat but wide rectangle still selects a horizontal line', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
		frame(r, [90, 98], [210, 103]);
		assert.equal(count(r), 1);
	});
	it('a dot is selected when it lies inside', () => {
		const r = lasso({ strokes: [ink([[150, 150]], { id: 'dot' }), ink([[300, 150]], { id: 'far' })] }, 'freehand');
		circle(r, 100, 100, 200, 200);
		assert.deepEqual(chosen(r), ['dot']);
	});
	it('the whole page can be selected with a rectangle that leaves the paper', () => {
		const r = lasso(mixed());
		frame(r, [-50, -50], [900, 1300]);
		assert.equal(count(r), 5);
	});
	it('ink at the very edge of the paper is selected', () => {
		const r = lasso({ strokes: [ink([[0, 0], [0, 60]], { id: 'corner' }), ink([[794, 1100], [794, 1123]], { id: 'end' })] });
		frame(r, [0, 0], [20, 80]);
		assert.deepEqual(chosen(r), ['corner']);
		frame(r, [780, 1090], [794, 1123]);
		assert.deepEqual(chosen(r), ['end']);
	});
	it('selecting is no change: no undo step and no save', () => {
		const r = selected();
		assert.equal(r.steps(), 0);
		assert.equal(r.log.changed, 0);
	});
	it('the drawn line follows the pen and is gone after lifting', () => {
		const r = lasso({ strokes: [] }, 'freehand');
		r.down([10, 20]);
		r.move([40, 20]);
		r.move([40, 60]);
		const line = r.find('betternotebook-lasso-path')[0]!;
		assert.equal(line.attrs.get('d'), 'M 10 20 L 40 20 L 40 60');
		assert.ok(line.classes.has('is-visible'));
		r.up([40, 60]);
		assert.ok(!line.classes.has('is-visible'));
	});
	it('the preview of a rectangle drawn backwards has a positive size', () => {
		const r = lasso({ strokes: [] });
		r.down([200, 150]);
		r.move([120, 60]);
		const a = r.find('betternotebook-lasso-rect')[0]!.attrs;
		assert.deepEqual(['x', 'y', 'width', 'height'].map((k) => a.get(k)), ['120', '60', '80', '90']);
	});
	it('a new lasso replaces the old selection', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]], { id: 'a' }), ink([[100, 400], [200, 400]], { id: 'b' })] });
		frame(r, [80, 80], [220, 120]);
		frame(r, [80, 380], [220, 420]);
		assert.deepEqual(chosen(r), ['b']);
		assert.equal(r.find('betternotebook-lasso-box').length, 1);
	});
	it('a tap beside the selection lets it go', () => {
		const r = selected();
		r.tap([500, 500]);
		assert.equal(r.lasso.hasActiveSelection(), false);
		assert.equal(r.find('betternotebook-lasso-floating-bar').length, 0);
	});
	it('taking another tool lets the selection go', () => {
		for (const tool of ['pen', 'highlighter', 'eraser', 'shape', 'text'] as const) {
			const r = selected();
			r.tool(tool);
			assert.equal(r.lasso.hasActiveSelection(), false, tool);
		}
	});
	it('changing only the pen colour keeps the selection', () => {
		const r = selected();
		r.style({ color: '#ff0000' });
		assert.equal(count(r), 1);
	});
	it('with "stylus only" a finger draws no lasso, the pen still does', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] }, 'rectangle', { stylusOnly: true });
		frame(r, [80, 80], [220, 120], FINGER);
		assert.equal(count(r), 0);
		frame(r, [80, 80], [220, 120]);
		assert.equal(count(r), 1);
	});
	it('the pen side button lassos while held and gives the pen back afterwards', () => {
		const r = pageRig({ ink: { penBarrelAction: 'lasso' }, style: { lassoMode: 'rectangle' }, page: { strokes: [ink([[100, 100], [200, 100]])] } });
		r.drag([[80, 80], [220, 120]], { button: 2, buttons: 2 });
		assert.equal(count(r), 1);
		assert.equal(r.strokes.length, 1);
		r.drag([[300, 300], [400, 300]]);
		assert.equal(r.strokes.length, 2, 'the pen writes again');
	});
	it('the right mouse button lassos while held when set so', () => {
		const r = pageRig({ ink: { mouseRightAction: 'lasso' }, style: { lassoMode: 'rectangle' }, page: { strokes: [ink([[100, 100], [200, 100]])] } });
		r.drag([[80, 80], [220, 120]], { device: 'mouse', button: 2, buttons: 2 });
		assert.equal(count(r), 1);
	});
	it('ink written with the pen just before can be lassoed right away', () => {
		const r = pageRig({ style: { lassoMode: 'rectangle' } });
		r.drag([[100, 100], [200, 100]]);
		r.tool('lasso');
		frame(r, [80, 80], [220, 120]);
		assert.equal(count(r), 1);
	});
	it('a handled touch that is a resting hand starts no lasso', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
		r.log.ignored.add(5);
		frame(r, [80, 80], [220, 120], { ...FINGER, id: 5 });
		assert.equal(count(r), 0);
	});
});

describe('lasso: how much of a shape has to be inside', () => {
	type Row = [name: string, make: () => Stroke, rect: [number, number, number, number], taken: boolean];
	const rows: Row[] = [
		['a line, two thirds inside', () => straight(100, 100, 400, 100), [80, 80, 300, 120], true],
		['a line, half inside', () => straight(100, 100, 400, 100), [80, 80, 250, 120], false],
		['a diagonal line, all inside', () => straight(100, 100, 300, 300), [90, 90, 310, 310], true],
		['a rectangle with one side outside', () => rectShape(100, 100, 200, 200), [80, 80, 190, 220], true],
		['a rectangle with only its left half inside', () => rectShape(100, 100, 200, 200), [80, 80, 150, 220], false],
		['a large rectangle around the lasso', () => rectShape(100, 100, 500, 500), [200, 200, 400, 400], false],
		['an ellipse that is mostly inside', () => ellipse(200, 200, 80, 40), [100, 100, 240, 300], true],
		['an ellipse that only just reaches in', () => ellipse(200, 200, 80, 40), [100, 100, 150, 300], false],
		['a filled rectangle whose middle alone is circled', () => rectShape(100, 100, 300, 300, { style: { color: '#000000', width: 2, tool: 'shape', smoothing: 0, hasFill: true } }), [150, 150, 250, 250], false],
	];
	for (const [name, make, [x0, y0, x1, y1], taken] of rows) {
		it(`${name} is ${taken ? '' : 'not '}selected`, () => {
			const r = lasso({ strokes: [make()] });
			frame(r, [x0, y0], [x1, y1]);
			assert.equal(count(r), taken ? 1 : 0);
		});
	}
	it('a turned ellipse is judged as it is drawn', () => {
		// 160 wide and 20 high, turned upright: it reaches from y 120 to y 280
		const r = lasso({ strokes: [ellipse(200, 200, 80, 10, {}, Math.PI / 2)] });
		frame(r, [180, 100], [220, 300]);
		assert.equal(count(r), 1);
		frame(r, [110, 180], [290, 220]);
		assert.equal(count(r), 0);
	});
	it('a bent line is judged along its curve, not its chord', () => {
		const bent = straight(100, 300, 300, 300);
		bent.shape!.handles[1]!.y = 200;
		const r = lasso({ strokes: [bent] });
		frame(r, [80, 295], [320, 320]);
		assert.equal(count(r), 0, 'the chord alone');
		frame(r, [80, 190], [320, 320]);
		assert.equal(count(r), 1);
	});
	it('a slowly written part counts by its points as well', () => {
		// 10 of 13 points inside, but only a third of the length
		const dense: XY[] = Array.from({ length: 10 }, (_, i) => [100 + i * 5, 100]);
		const r = lasso({ strokes: [ink([...dense, [180, 100], [210, 100], [240, 100]])] });
		frame(r, [80, 80], [150, 120]);
		assert.equal(count(r), 1);
	});
});

describe('lasso: images and text boxes', () => {
	type Row = [string, [number, number, number, number], boolean];
	// The picture lies at 200..300 x 200..280
	const rows: Row[] = [
		['fully inside', [180, 180, 320, 300], true],
		['its left part with the centre', [180, 180, 260, 300], true],
		['its left part without the centre', [180, 180, 240, 300], false],
		['only a band through the middle, no corner', [180, 230, 320, 250], false],
		['only one corner and the centre', [180, 180, 260, 250], false],
	];
	for (const [name, [x0, y0, x1, y1], taken] of rows) {
		for (const mode of ['rectangle', 'freehand'] as const) {
			it(`${mode}: a picture with ${name} is ${taken ? '' : 'not '}selected`, () => {
				const r = lasso({ images: [picture(200, 200)] }, mode);
				if (mode === 'rectangle') frame(r, [x0, y0], [x1, y1]);
				else circle(r, x0, y0, x1, y1);
				assert.equal(count(r), taken ? 1 : 0);
			});
		}
	}
	it('a tap on a text box selects exactly that box, with every device', () => {
		for (const device of ['pen', 'touch', 'mouse'] as const) {
			const r = lasso({ texts: [note('a', 100, 100), note('b', 300, 100)] }, 'freehand');
			r.tap([310, 110], { device });
			assert.deepEqual(chosen(r), ['b'], device);
		}
	});
	it('a tap with a slight wobble still selects the text box', () => {
		const r = lasso({ texts: [note('a', 100, 100)] }, 'freehand');
		r.drag([[110, 108], [115, 111]]);
		assert.deepEqual(chosen(r), ['a']);
	});
	it('a tap where two text boxes overlap takes the upper one', () => {
		const r = lasso({ texts: [note('low', 100, 100), note('high', 110, 102)] });
		r.tap([120, 110]);
		assert.deepEqual(chosen(r), ['high']);
	});
	it('a tap on a locked text box selects nothing', () => {
		const r = lasso({ texts: [note('a', 100, 100, { isLocked: true })] });
		r.tap([110, 108]);
		assert.equal(count(r), 0);
	});
	it('a tap on ink or on empty paper selects nothing', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] }, 'freehand');
		r.tap([150, 100]);
		assert.equal(count(r), 0);
		r.tap([600, 600]);
		assert.equal(count(r), 0);
	});
});

describe('lasso: filter and locked things', () => {
	const all = ['pen', 'marker', 'shape', 'photo', 'text'];
	const keys = { pen: 'handwriting', marker: 'highlighter', shape: 'shapes', photo: 'images', text: 'texts' } as const;
	for (const id of all) {
		it(`only "${keys[id as keyof typeof keys]}" on: takes just the ${id}`, () => {
			const r = lasso(mixed(), 'rectangle', { style: { lassoFilter: only(keys[id as keyof typeof keys]) } });
			frame(r, [90, 90], [420, 420]);
			assert.deepEqual(chosen(r), [id]);
		});
		it(`"${keys[id as keyof typeof keys]}" off: takes everything but the ${id}`, () => {
			const r = lasso(mixed(), 'rectangle', { style: { lassoFilter: { ...DEFAULT_LASSO_FILTER, all: false, [keys[id as keyof typeof keys]]: false } } });
			frame(r, [90, 90], [420, 420]);
			assert.deepEqual(chosen(r), all.filter((x) => x !== id));
		});
		it(`a locked ${id} stays behind when everything is circled`, () => {
			const page = mixed();
			for (const x of [...page.strokes, ...page.images, ...page.texts]) if (x.id === id) x.isLocked = true;
			const r = lasso(page);
			frame(r, [90, 90], [420, 420]);
			assert.deepEqual(chosen(r), all.filter((x) => x !== id));
			press(r, DELETE);
			assert.equal(r.strokes.length + r.page.images.length + r.page.texts!.length, 1);
		});
	}
	it('everything off selects nothing', () => {
		const r = lasso(mixed(), 'rectangle', { style: { lassoFilter: { ...only('all'), all: false } } });
		frame(r, [90, 90], [420, 420]);
		assert.equal(count(r), 0);
	});
	it('"all" wins over single rows that are off', () => {
		const r = lasso(mixed(), 'rectangle', { style: { lassoFilter: only('all') } });
		frame(r, [90, 90], [420, 420]);
		assert.equal(count(r), 5);
	});
	it('a filter that is changed between two lassos counts for the second one', () => {
		const r = lasso(mixed());
		frame(r, [90, 90], [420, 420]);
		r.style({ lassoFilter: only('images') });
		r.tap([600, 600]);
		frame(r, [90, 90], [420, 420]);
		assert.deepEqual(chosen(r), ['photo']);
	});
	it('a shape that was locked through the shape itself (older notebooks) stays behind as well', () => {
		const s = rectShape(100, 100, 200, 200);
		s.shape!.isLocked = true;
		const r = lasso({ strokes: [s] });
		frame(r, [80, 80], [220, 220]);
		assert.equal(count(r), 0);
	});
});

describe('lasso: moving', () => {
	for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} drags the selection box; one undo step`, () => {
			const r = selected();
			r.drag([[150, 100], [190, 160]], { ...p, on: r.find('betternotebook-lasso-box')[0]! });
			at(r.strokes[0]!.points[0], 140, 160);
			box(r, 130, 150, 250, 170);
			assert.equal(r.steps(), 1);
		});
	}
	it('all kinds of content move together, by the same way', () => {
		const r = lasso(mixed());
		frame(r, [90, 90], [420, 420]);
		r.drag([[200, 200], [215, 180]]);
		at(r.strokes[0]!.points[0], 135, 100);
		at(r.strokes[2]!.shape!.handles[0], 265, 100);
		assert.deepEqual([r.page.images[0]!.x, r.page.images[0]!.y], [135, 200]);
		assert.deepEqual([r.page.texts![0]!.x, r.page.texts![0]!.y], [275, 240]);
		assert.equal(r.steps(), 1);
	});
	it('undo brings everything back exactly, redo moves it again', () => {
		const r = lasso(mixed());
		const before = content(r);
		frame(r, [90, 90], [420, 420]);
		r.drag([[200, 200], [317.5, 283.25]]);
		const after = content(r);
		r.undo();
		assert.equal(content(r), before);
		r.redo();
		assert.equal(content(r), after);
	});
	it('the original objects are not touched, so the history stays right', () => {
		const line = ink([[100, 100], [200, 100]]);
		const photo = picture(100, 120);
		const r = lasso({ strokes: [line], images: [photo] });
		frame(r, [80, 80], [220, 220]);
		r.drag([[150, 110], [250, 310]]);
		assert.equal(line.points[0]!.x, 100);
		assert.equal(photo.x, 100);
	});
	it('an ellipse moves with its centre', () => {
		const r = lasso({ strokes: [ellipse(200, 200, 50, 30)] });
		frame(r, [130, 130], [270, 270]);
		r.drag([[200, 200], [230, 190]]);
		at(r.strokes[0]!.shape!.center, 230, 190);
		assert.equal(r.strokes[0]!.shape!.radiusX, 50);
	});
	it('moving forth and back again ends at the old place without drift', () => {
		const r = selected();
		r.drag([[150, 100], [333.3, 217.7], [150, 100]], {}, 37);
		at(r.strokes[0]!.points[0], 100, 100);
		at(r.strokes[0]!.points[1], 200, 100);
	});
	it('ink that is not selected stays where it is, and the order on the page is kept', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]], { id: 'a' }), ink([[100, 300], [200, 300]], { id: 'b' }), ink([[100, 110], [200, 110]], { id: 'c' })] });
		frame(r, [80, 80], [220, 130]);
		r.drag([[150, 105], [150, 205]]);
		assert.deepEqual(r.strokes.map((s) => s.id), ['a', 'b', 'c']);
		at(r.strokes[1]!.points[0], 100, 300);
	});
	it('several moves are several steps, undone one by one', () => {
		const r = selected();
		r.drag([[150, 100], [160, 100]]);
		r.drag([[160, 100], [180, 100]]);
		at(r.strokes[0]!.points[0], 130, 100);
		r.undo();
		at(r.strokes[0]!.points[0], 110, 100);
		r.undo();
		at(r.strokes[0]!.points[0], 100, 100);
	});
	it('after undo no selection is left that would point at old objects', () => {
		const r = selected();
		r.drag([[150, 100], [160, 100]]);
		r.undo();
		assert.equal(r.lasso.hasActiveSelection(), false);
	});
	it('a cancelled drag leaves no open undo step: the next stroke is undone alone', () => {
		const r = selected();
		r.down([150, 100]);
		r.move([170, 100]);
		r.cancel([170, 100]);
		r.tool('pen');
		r.drag([[300, 300], [400, 300]]);
		r.undo();
		assert.equal(r.strokes.length, 1);
		at(r.strokes[0]!.points[0], 120, 100);
	});
	it('changing the tool in the middle of a drag closes the step', () => {
		const r = selected();
		r.down([150, 100]);
		r.move([170, 100]);
		r.tool('pen');
		r.up([170, 100]);
		r.drag([[300, 300], [400, 300]]);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.steps(), 2);
	});
	it('closing the notebook in the middle of a drag keeps the change in the history', () => {
		const r = selected();
		r.down([150, 100]);
		r.move([170, 100]);
		r.destroy();
		assert.ok(r.engine.canUndo());
	});
	it('works at 200 % zoom: a way on screen is half as far on the page', () => {
		const r = selected({ zoom: 2 });
		const [w, h] = [r.pc.cssWidth * 2, r.pc.cssHeight * 2];
		r.canvas.getBoundingClientRect = () => ({ top: 0, left: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 }) as never;
		r.drag([[300, 200], [340, 260]]);
		at(r.strokes[0]!.points[0], 120, 130);
	});
	it('releases its window listeners after a drag', () => {
		const r = selected();
		const before = r.win.listenerCount();
		r.drag([[150, 100], [170, 100]], { on: r.find('betternotebook-lasso-box')[0]! });
		assert.equal(r.win.listenerCount(), before);
	});
	it('a right mouse press on the box does not drag', () => {
		const r = selected();
		r.drag([[150, 100], [190, 160]], { ...MOUSE, button: 2, buttons: 2, on: r.find('betternotebook-lasso-box')[0]! });
		at(r.strokes[0]!.points[0], 100, 100);
	});
	it('a tap on the selection changes nothing and leaves no undo step', () => {
		const r = selected();
		r.tap([150, 100]);
		assert.equal(r.steps(), 0);
	});
	it('a resting hand does not grab the selection while the pen drags it', () => {
		const r = selected();
		r.down([150, 100], { on: r.find('betternotebook-lasso-box')[0]! });
		r.move([170, 100]);
		r.log.ignored.add(7);
		r.down([400, 600], { ...FINGER, id: 7 });
		r.move([403, 600], { ...FINGER, id: 7 });
		r.up([403, 600], { ...FINGER, id: 7 });
		at(r.strokes[0]!.points[0], 120, 100);
		r.move([180, 100]);
		at(r.strokes[0]!.points[0], 130, 100);
	});
	it('a resting hand does not bend or end the loop while the pen draws it', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]], { id: 'in' }), ink([[100, 400], [200, 400]], { id: 'out' })] });
		r.down([80, 80]);
		r.move([220, 120]);
		r.log.ignored.add(7);
		r.down([400, 600], { ...FINGER, id: 7 });
		r.move([403, 600], { ...FINGER, id: 7 });
		r.up([403, 600], { ...FINGER, id: 7 });
		assert.ok(r.lasso.isLassoDrawing, 'the pen is still down');
		r.up([220, 120]);
		assert.deepEqual(chosen(r), ['in']);
	});
	it('a pinch that begins with the first finger on the page selects nothing', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
		r.down([80, 80], { ...FINGER, id: 1 });
		r.move([210, 115], { ...FINGER, id: 1 });
		// What the view does when the second finger lands
		r.pc.cancelCurrentStroke();
		r.log.gesture = true;
		r.down([400, 400], { ...FINGER, id: 2 });
		r.up([400, 400], { ...FINGER, id: 2 });
		r.up([210, 115], { ...FINGER, id: 1 });
		assert.equal(count(r), 0);
	});
});

describe('lasso: scaling at the corners', () => {
	// Box 90..210 x 90..110; to: where the corner is dragged, then where the line ends up
	for (const [role, from, to, start, end] of [
		['br', [210, 110], [330, 130], [110, 110], [310, 110]],
		['tl', [90, 90], [-30, 70], [-10, 90], [190, 90]],
		['tr', [210, 90], [330, 70], [110, 90], [310, 90]],
		['bl', [90, 110], [-30, 130], [-10, 110], [190, 110]],
	] as [string, XY, XY, XY, XY][]) {
		it(`corner ${role}: twice the size, the opposite corner stays; one undo step`, () => {
			const r = selected();
			r.drag([from, to], { on: handle(r, role) });
			at(r.strokes[0]!.points[0], ...start);
			at(r.strokes[0]!.points[1], ...end);
			assert.equal(r.steps(), 1);
		});
	}
	it('each handle is centred on its corner of the box', () => {
		const r = selected();
		// Handles are 14 px wide
		const spots = ['tl', 'tr', 'br', 'bl'].map((k) => [handle(r, k).style.left, handle(r, k).style.top]);
		assert.deepEqual(spots, [['83px', '83px'], ['203px', '83px'], ['203px', '103px'], ['83px', '103px']]);
	});
	it('a corner can also be caught next to its handle, on the page itself', () => {
		const r = selected();
		r.drag([[210, 110], [330, 130]]);
		at(r.strokes[0]!.points[1], 310, 110);
	});
	it('scaling out and back in one go does not wear the content down', () => {
		const r = lasso(mixed());
		const before = JSON.stringify([r.strokes[0]!.points, r.page.images[0], r.page.texts![0]!.width]);
		frame(r, [90, 90], [420, 420]);
		const b = r.lasso.getActiveSelection()!.bbox;
		const corner: XY = [b.maxX, b.maxY];
		r.drag([corner, [150, 150], [700, 900], corner], { on: handle(r, 'br') }, 20);
		assert.equal(JSON.stringify([r.strokes[0]!.points, r.page.images[0], r.page.texts![0]!.width]), before);
	});
	it('dragged onto the opposite corner, the content stays visible instead of collapsing to nothing', () => {
		const r = selected();
		r.drag([[210, 110], [90, 90]], { on: handle(r, 'br') });
		assert.ok(r.strokes[0]!.points[1]!.x - r.strokes[0]!.points[0]!.x >= 4.9);
	});
	it('a picture never gets smaller than 20 px', () => {
		const r = lasso({ images: [picture(100, 100)] });
		frame(r, [80, 80], [220, 200]);
		r.drag([[208, 188], [93, 93]], { on: handle(r, 'br') });
		assert.deepEqual([r.page.images[0]!.width, r.page.images[0]!.height], [20, 20]);
	});
	it('a picture stretches along one side only', () => {
		const r = lasso({ images: [picture(100, 100)] });
		frame(r, [80, 80], [220, 200]);
		// Box 92..208 x 92..188
		r.drag([[208, 188], [324, 188]], { on: handle(r, 'br') });
		close(r.page.images[0]!.width, 200);
		close(r.page.images[0]!.height, 80);
	});
	it('a turned picture keeps its proportions and its angle', () => {
		const r = lasso({ images: [picture(200, 200, 100, 80, { rotation: 0.5 })] });
		frame(r, [150, 150], [350, 350]);
		const b = r.lasso.getActiveSelection()!.bbox;
		r.drag([[b.maxX, b.maxY], [b.maxX + 100, b.maxY]], { on: handle(r, 'br') });
		const i = r.page.images[0]!;
		close(i.width / i.height, 100 / 80);
		assert.ok(i.width > 101);
		assert.equal(i.rotation, 0.5);
	});
	it('a turned rectangle keeps its right angles', () => {
		const s = rectShape(200, 200, 300, 260);
		const turn = (p: { x: number; y: number }) => {
			const [dx, dy] = [p.x - 250, p.y - 230];
			p.x = 250 + dx * Math.cos(0.4) - dy * Math.sin(0.4);
			p.y = 230 + dx * Math.sin(0.4) + dy * Math.cos(0.4);
		};
		s.shape!.handles.forEach(turn);
		s.shape!.rotation = 0.4;
		const r = lasso({ strokes: [s] });
		frame(r, [150, 130], [350, 330]);
		const b = r.lasso.getActiveSelection()!.bbox;
		r.drag([[b.maxX, b.maxY], [b.maxX + 150, b.maxY + 20]], { on: handle(r, 'br') });
		const [a, c, d] = r.strokes[0]!.shape!.handles;
		close((c!.x - a!.x) * (d!.x - c!.x) + (c!.y - a!.y) * (d!.y - c!.y), 0, 'corner is square');
	});
	it('an ellipse is stretched into a wider ellipse', () => {
		const r = lasso({ strokes: [ellipse(200, 200, 50, 30)] });
		frame(r, [130, 130], [270, 270]);
		const b = r.lasso.getActiveSelection()!.bbox;
		r.drag([[b.maxX, b.maxY], [b.maxX + (b.maxX - b.minX), b.maxY]], { on: handle(r, 'br') });
		close(r.strokes[0]!.shape!.radiusX!, 100);
		close(r.strokes[0]!.shape!.radiusY!, 30);
	});
	it('text gets a wider box, not bigger letters', () => {
		const r = lasso({ texts: [note('a', 100, 100)] });
		r.tap([110, 108]);
		const b = r.lasso.getActiveSelection()!.bbox;
		r.drag([[b.maxX, b.maxY], [b.maxX + (b.maxX - b.minX), b.maxY]], { on: handle(r, 'br') });
		close(r.page.texts![0]!.width, 200);
		assert.equal(r.page.texts![0]!.fontSize, 12);
	});
	it('line width stays the same when ink is made bigger', () => {
		const r = selected();
		r.drag([[210, 110], [330, 130]], { on: handle(r, 'br') });
		assert.equal(r.strokes[0]!.style.width, 2);
	});
	it('undo restores the size, and the originals were never touched', () => {
		const line = ink([[100, 100], [200, 100]]);
		const r = lasso({ strokes: [line] });
		frame(r, [80, 80], [220, 120]);
		r.drag([[210, 110], [330, 130]], { on: handle(r, 'br') });
		assert.equal(line.points[1]!.x, 200);
		r.undo();
		at(r.strokes[0]!.points[1], 200, 100);
	});
	it('after scaling, the box fits the new size and can be scaled again', () => {
		const r = selected();
		r.drag([[210, 110], [330, 130]], { on: handle(r, 'br') });
		// Line 110..310 at y 110
		box(r, 100, 100, 320, 120);
		r.drag([[320, 120], [210, 120]], { on: handle(r, 'br') });
		at(r.strokes[0]!.points[1], 205, 110);
	});
	it('a cancelled scale closes its undo step', () => {
		const r = selected();
		r.down([210, 110], { on: handle(r, 'br') });
		r.move([330, 130]);
		r.cancel([330, 130]);
		assert.equal(r.lasso.isScalingSelection, false);
		assert.equal(r.steps(), 1);
	});
	it('touching a corner a little beside its centre does not make the content jump', () => {
		const r = selected();
		r.down([218, 118]);
		r.move([218.2, 118]);
		r.up([218.2, 118]);
		assert.ok(Math.abs(r.strokes[0]!.points[1]!.x - 200) < 1, `jumped to ${r.strokes[0]!.points[1]!.x}`);
	});
	it('at a high zoom the catch area of a corner stays small on the page', () => {
		const r = selected({ zoom: 4 });
		assert.equal(r.lasso.hitTestCornerHandle(212, 112, 16), 'br');
		assert.equal(r.lasso.hitTestCornerHandle(213, 113, 16), null);
	});
	it('at a low zoom a corner is as easy to catch as at 100 %', () => {
		const r = selected({ zoom: 0.5 });
		assert.equal(r.lasso.hitTestCornerHandle(230, 130, 16), 'br');
	});
	it('on a flat selection at a low zoom, a press on the lower right corner takes that corner', () => {
		const r = selected({ zoom: 0.5 });
		assert.equal(r.lasso.hitTestCornerHandle(210, 110, 16), 'br');
	});
});

describe('lasso: turning', () => {
	// The button sits at (150, 62), the centre is (150, 100)
	const turn = (r: PageRig, to: XY, p: PressOptions = {}) => r.drag([[150, 62], to], { ...p, on: rotateButton(r) }, 1);

	it('the button sits centred above the box', () => {
		const r = selected();
		assert.deepEqual([rotateButton(r).style.left, rotateButton(r).style.top], ['150px', '62px']);
	});
	for (const [name, to, a, b] of [
		['a quarter turn right', [188, 100], [150, 50], [150, 150]],
		['a quarter turn left', [112, 100], [150, 150], [150, 50]],
		['upside down', [150, 138], [200, 100], [100, 100]],
	] as [string, XY, XY, XY][]) {
		it(`${name}: exact, one undo step`, () => {
			const r = selected();
			turn(r, to);
			at(r.strokes[0]!.points[0], ...a);
			at(r.strokes[0]!.points[1], ...b);
			assert.equal(r.steps(), 1);
		});
	}
	it('shows the angle while turning and hides it afterwards', () => {
		const r = selected();
		r.down([150, 62], { on: rotateButton(r) });
		r.move([188, 100]);
		assert.equal(r.find('betternotebook-rotate-angle')[0]!.textContent, '90°');
		r.move([112, 100]);
		assert.equal(r.find('betternotebook-rotate-angle')[0]!.textContent, '270°');
		r.up([112, 100]);
		assert.equal(r.find('betternotebook-rotate-angle').length, 0);
	});
	it('snaps to 45° when close to it', () => {
		const r = selected();
		const a = (43 * Math.PI) / 180;
		turn(r, [150 + 100 * Math.sin(a), 100 - 100 * Math.cos(a)]);
		const [p, q] = r.strokes[0]!.points;
		close(Math.atan2(q!.y - p!.y, q!.x - p!.x), Math.PI / 4);
	});
	it('does not snap at 30°', () => {
		const r = selected();
		const a = Math.PI / 6;
		turn(r, [150 + 100 * Math.sin(a), 100 - 100 * Math.cos(a)]);
		const [p, q] = r.strokes[0]!.points;
		close(Math.atan2(q!.y - p!.y, q!.x - p!.x), a);
	});
	it('turning all the way round and back does not deform the ink', () => {
		const r = selected();
		const round: XY[] = Array.from({ length: 73 }, (_, i) => [150 + 60 * Math.sin((i * Math.PI) / 36), 100 - 60 * Math.cos((i * Math.PI) / 36)]);
		r.drag(round, { on: rotateButton(r) }, 1);
		at(r.strokes[0]!.points[0], 100, 100);
		at(r.strokes[0]!.points[1], 200, 100);
	});
	it('a tap on the button changes nothing', () => {
		const r = selected();
		r.tap([150, 62], { on: rotateButton(r) });
		assert.equal(r.steps(), 0);
	});
	it('ink, shape, picture and text turn together about one middle', () => {
		const r = lasso(mixed());
		frame(r, [90, 90], [420, 420]);
		const b = r.lasso.getActiveSelection()!.bbox;
		const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
		r.drag([[c.x, b.minY - 28], [c.x + 200, c.y]], { on: rotateButton(r) }, 1);
		// A quarter turn maps (dx, dy) to (-dy, dx)
		at(r.strokes[0]!.points[0], c.x - (120 - c.y), c.y + (120 - c.x));
		const i = r.page.images[0]!;
		at({ x: i.x + 50, y: i.y + 40 }, c.x - (260 - c.y), c.y + (170 - c.x));
		close(i.rotation!, Math.PI / 2);
		close(r.page.texts![0]!.rotation!, Math.PI / 2);
		assert.equal(r.steps(), 1);
	});
	it('after release the box fits the turned content, with the button above it', () => {
		const r = selected();
		turn(r, [188, 100]);
		box(r, 140, 40, 160, 160);
		assert.deepEqual([rotateButton(r).style.left, rotateButton(r).style.top], ['150px', '12px']);
	});
	it('four quarter turns bring a picture back to no rotation at all', () => {
		const r = lasso({ images: [picture(200, 200, 100, 100)] });
		frame(r, [180, 180], [320, 320]);
		for (let k = 0; k < 4; k++) {
			const b = r.lasso.getActiveSelection()!.bbox;
			r.drag([[250, b.minY - 28], [400, 250]], { on: rotateButton(r) }, 1);
		}
		const i = r.page.images[0]!;
		assert.equal(i.rotation, undefined);
		close(i.x, 200);
		assert.equal(r.steps(), 4);
	});
	it('losing the selection in the middle of a turn leaves no undo step open', () => {
		const r = selected();
		r.down([150, 62], { on: rotateButton(r) });
		r.move([188, 100]);
		r.tool('pen');
		r.up([188, 100]);
		r.drag([[300, 300], [400, 300]]);
		r.undo();
		assert.equal(r.strokes.length, 1);
		r.undo();
		at(r.strokes[0]!.points[0], 100, 100);
	});
	it('a second finger elsewhere neither turns nor ends the turn', () => {
		const r = selected();
		r.down([150, 62], { on: rotateButton(r) });
		r.move([188, 100]);
		r.log.ignored.add(9);
		r.move([600, 700], { ...FINGER, id: 9 });
		r.up([600, 700], { ...FINGER, id: 9 });
		assert.ok(r.lasso.isRotatingSelection);
		at(r.strokes[0]!.points[0], 150, 50);
	});
});

describe('lasso: the bar and its buttons', () => {
	it('offers colour, duplicate, copy, embed and delete; paste only once there is something to paste', () => {
		const r = selected();
		assert.deepEqual(titles(r), [COLOR, DUPLICATE, COPY, EMBED, DELETE]);
		press(r, COPY);
		assert.deepEqual(titles(r), [COLOR, DUPLICATE, COPY, EMBED, PASTE, DELETE]);
	});
	it('every button says in words what it does', () => {
		for (const b of selected().find(BAR_BUTTON)) assert.equal((b.children[0] as RigElement).textContent, b.title);
	});
	it('pressing a button does not start a new lasso or a drag underneath', () => {
		const r = selected();
		r.tap([150, 60], { on: button(r, COPY) });
		assert.equal(count(r), 1);
		assert.equal(r.lasso.isLassoDrawing, false);
		assert.equal(r.lasso.isDraggingSelection, false);
	});
	it('duplicate: the copy lies 30 px right and below, is selected, and can be moved alone', () => {
		const r = selected();
		press(r, DUPLICATE);
		at(r.strokes[1]!.points[0], 130, 130);
		assert.deepEqual(chosen(r), [r.strokes[1]!.id]);
		r.drag([[180, 130], [180, 330]]);
		at(r.strokes[0]!.points[0], 100, 100);
		at(r.strokes[1]!.points[0], 130, 330);
		assert.equal(r.steps(), 2);
	});
	it('duplicating twice makes three separate things with different ids', () => {
		const r = selected();
		press(r, DUPLICATE);
		press(r, DUPLICATE);
		assert.equal(new Set(r.strokes.map((s) => s.id)).size, 3);
		at(r.strokes[2]!.points[0], 160, 160);
	});
	it('a duplicated picture keeps its layer, angle and file', () => {
		const r = lasso({ images: [picture(100, 100, 100, 80, { layer: 'front', rotation: 0.3, vaultPath: 'a/b.png', originalSrc: 'data:,o' })] });
		frame(r, [60, 60], [240, 220]);
		press(r, DUPLICATE);
		const { layer, rotation, vaultPath, originalSrc } = r.page.images[1]!;
		assert.deepEqual({ layer, rotation, vaultPath, originalSrc }, { layer: 'front', rotation: 0.3, vaultPath: 'a/b.png', originalSrc: 'data:,o' });
	});
	it('a duplicated bent line keeps its bend', () => {
		const bent = straight(100, 200, 300, 200);
		bent.shape!.handles[1]!.y = 150;
		const r = lasso({ strokes: [bent] });
		frame(r, [80, 100], [320, 220]);
		press(r, DUPLICATE);
		at(r.strokes[1]!.shape!.handles[1], 230, 180);
	});
	it('undo takes a duplicate away, redo brings the same one back', () => {
		const r = selected();
		press(r, DUPLICATE);
		const id = r.strokes[1]!.id;
		r.undo();
		assert.equal(r.strokes.length, 1);
		r.redo();
		assert.equal(r.strokes[1]!.id, id);
	});
	it('delete removes only what is selected; undo brings it back in its old place in the order', () => {
		const r = lasso({ strokes: [ink([[100, 300], [200, 300]], { id: 'a' }), ink([[100, 100], [200, 100]], { id: 'b' }), ink([[100, 500], [200, 500]], { id: 'c' })] });
		frame(r, [80, 80], [220, 120]);
		press(r, DELETE);
		assert.deepEqual(r.strokes.map((s) => s.id), ['a', 'c']);
		assert.equal(r.lasso.hasActiveSelection(), false);
		r.undo();
		assert.deepEqual(r.strokes.map((s) => s.id), ['a', 'b', 'c']);
	});
	it('delete takes ink, shape, picture and text in one step', () => {
		const r = lasso(mixed());
		frame(r, [90, 90], [420, 420]);
		press(r, DELETE);
		assert.equal(r.strokes.length + r.page.images.length + r.page.texts!.length, 0);
		assert.equal(r.find('betternotebook-image-wrapper').length, 0);
		assert.equal(r.steps(), 1);
	});
	it('recolour offers the colours of the pen case and paints the selection', () => {
		const r = selected();
		press(r, COLOR);
		assert.deepEqual(r.find('betternotebook-lasso-color-swatch').map((s) => s.style.backgroundColor), ['#242424', '#1a56db', '#d92525']);
		r.click(r.find('betternotebook-lasso-color-swatch')[2]!);
		assert.equal(r.strokes[0]!.style.color, '#d92525');
		assert.equal(r.find('betternotebook-lasso-color-popup').length, 0);
		assert.equal(count(r), 1, 'still selected');
		assert.equal(r.steps(), 1);
	});
	it('recolour paints ink, marker, outline and text, and leaves the picture alone', () => {
		const r = lasso(mixed());
		const photo = JSON.stringify(r.page.images[0]);
		frame(r, [90, 90], [420, 420]);
		recolour(r, 1);
		assert.deepEqual(r.strokes.map((s) => s.style.color), ['#1a56db', '#1a56db', '#1a56db']);
		assert.equal(r.page.texts![0]!.color, '#1a56db');
		assert.equal(JSON.stringify(r.page.images[0]), photo);
	});
	it('a shape without a fill does not get one by recolouring', () => {
		const r = lasso({ strokes: [rectShape(100, 100, 200, 200)] });
		frame(r, [80, 80], [220, 220]);
		recolour(r, 1);
		assert.equal(r.strokes[0]!.shape!.fillColor, undefined);
		assert.ok(!r.strokes[0]!.shape!.hasFill);
	});
	it('undo of a recolour restores each single colour', () => {
		const r = lasso({ strokes: [styled([[100, 100], [200, 100]], { color: '#111111' }), styled([[100, 110], [200, 110]], { color: '#222222' })] });
		frame(r, [80, 80], [220, 130]);
		recolour(r, 2);
		r.undo();
		assert.deepEqual(r.strokes.map((s) => s.style.color), ['#111111', '#222222']);
	});
	it('with an empty own palette the standard colours are offered', () => {
		const r = selected({ events: { getCustomColors: () => [] } });
		press(r, COLOR);
		assert.ok(r.find('betternotebook-lasso-color-swatch').length > 0);
	});
	it('a press beside the colours closes them without painting', () => {
		const r = selected();
		press(r, COLOR);
		r.down([600, 600]);
		assert.equal(r.find('betternotebook-lasso-color-popup').length, 0);
		assert.equal(r.strokes[0]!.style.color, '#242424');
	});
	it('the open colours go away together with the selection (undo by keyboard)', () => {
		const r = selected();
		press(r, COLOR);
		r.undo();
		assert.equal(r.find('betternotebook-lasso-color-popup').length, 0);
	});
	it('closing the page with the colours open leaves no listener in the window', () => {
		const r = selected();
		press(r, COLOR);
		r.destroy();
		assert.equal(r.win.listenerCount(), 0);
	});
	it('recolouring only pictures changes nothing and leaves no undo step', () => {
		const r = lasso({ images: [picture(100, 100)] });
		frame(r, [80, 80], [220, 200]);
		recolour(r, 1);
		assert.equal(r.steps(), 0);
	});
	it('"Embed in note" makes an excerpt of exactly the selected area', () => {
		const r = selected();
		press(r, EMBED);
		assert.equal(r.page.clips?.length, 1);
		const c = r.page.clips![0]!;
		assert.ok(c.x <= 100 && c.y <= 100 && c.x + c.width >= 200 && c.y + c.height >= 100);
		assert.equal(r.strokes.length, 1, 'the ink stays');
	});
	it('the bar keeps its size on screen: at 200 % it sits half as far from the box', () => {
		const gap = (zoom: number) => {
			const r = lasso({ strokes: [ink([[300, 500], [400, 500]])] }, 'rectangle', { zoom });
			frame(r, [280, 480], [420, 520]);
			return 490 - parseFloat(r.find('betternotebook-lasso-floating-bar')[0]!.style.top!);
		};
		close(gap(2), gap(1) / 2);
	});
	it('at the top of the page the bar goes below the selection', () => {
		const r = lasso({ strokes: [ink([[300, 20], [400, 20]])] });
		frame(r, [280, 5], [420, 40]);
		const bar = r.find('betternotebook-lasso-floating-bar')[0]!;
		assert.ok(parseFloat(bar.style.top!) > 30);
		assert.ok(!bar.classes.has('is-above'));
	});
	it('tells what was done', () => {
		const r = selected();
		press(r, COPY);
		press(r, DUPLICATE);
		press(r, DELETE);
		assert.deepEqual(shown(), ['1 Items copied', DUPLICATE, 'Selected items deleted']);
	});
});

describe('lasso: copy and paste', () => {
	/** Copies on one page and pastes on another one. */
	function toNextPage(first: PageRig, page: Partial<NotebookPage> = {}): PageRig {
		const clip = LassoManager.clipboard;
		const next = pageRig({ page });
		LassoManager.clipboard = clip;
		assert.notEqual(first.page, next.page);
		return next;
	}
	it('copying changes nothing on the page', () => {
		const r = selected();
		const before = content(r);
		press(r, COPY);
		assert.equal(content(r), before);
		assert.equal(r.steps(), 0);
		assert.equal(LassoManager.clipboardCount(), 1);
	});
	it('paste (bar): 30 px beside the original, selected, one step', () => {
		const r = selected();
		press(r, COPY);
		press(r, PASTE);
		at(r.strokes[1]!.points[0], 130, 130);
		assert.deepEqual(chosen(r), [r.strokes[1]!.id]);
		assert.equal(r.steps(), 1);
	});
	it('the clipboard keeps the state from copying, whatever happens to the original', () => {
		const r = selected();
		press(r, COPY);
		recolour(r, 2);
		r.drag([[150, 100], [150, 400]]);
		press(r, DELETE);
		r.pc.pasteLassoClipboard();
		at(r.strokes[0]!.points[0], 130, 130);
		assert.equal(r.strokes[0]!.style.color, '#242424');
	});
	it('changing a pasted thing does not change what the next paste gives', () => {
		const r = selected();
		press(r, COPY);
		press(r, PASTE);
		r.drag([[180, 130], [180, 530]]);
		recolour(r, 2);
		r.pc.pasteLassoClipboard();
		at(r.strokes[2]!.points[0], 130, 130);
		assert.equal(r.strokes[2]!.style.color, '#242424');
	});
	it('all kinds of content arrive on another page, at the same distance to each other', () => {
		const r = lasso(mixed());
		frame(r, [90, 90], [420, 420]);
		press(r, COPY);
		const n = toNextPage(r);
		assert.ok(n.pc.pasteLassoClipboard());
		assert.equal(n.strokes.length, 3);
		assert.equal(n.page.images[0]!.x - n.strokes[0]!.points[0]!.x, 0);
		assert.equal(n.page.texts![0]!.x - n.page.images[0]!.x, 140);
		assert.equal(n.steps(), 1);
	});
	it('undo on the other page leaves the first page alone', () => {
		const r = selected();
		press(r, COPY);
		const n = toNextPage(r);
		n.pc.pasteLassoClipboard();
		n.undo();
		assert.equal(n.strokes.length, 0);
		assert.equal(r.strokes.length, 1);
	});
	it('a picture keeps its file on another page, so it can be loaded and saved there', () => {
		const r = lasso({ images: [picture(100, 100, 100, 80, { vaultPath: 'img/x.png' })] });
		frame(r, [80, 80], [220, 200]);
		press(r, COPY);
		const n = toNextPage(r);
		n.pc.pasteLassoClipboard();
		assert.equal(n.page.images[0]!.vaultPath, 'img/x.png');
		assert.equal(n.page.images[0]!.src, r.page.images[0]!.src);
	});
	it('a page without text boxes (old notebook) takes a pasted text box', () => {
		const r = lasso({ texts: [note('a', 100, 100)] });
		r.tap([110, 108]);
		press(r, COPY);
		const n = toNextPage(r);
		assert.equal(n.page.texts, undefined);
		n.pc.pasteLassoClipboard();
		assert.equal(n.page.texts!.length, 1);
		n.undo();
		assert.equal(n.page.texts!.length, 0);
	});
	for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`holding the ${name} on empty paper offers to paste right there`, () => {
			const r = selected();
			press(r, COPY);
			r.down([400, 500], p);
			r.win.wait(450);
			r.up([400, 500], p);
			assert.deepEqual(menu()!.titles(), ['Paste copied items (1 Elements)']);
			menu()!.pick('Paste copied items (1 Elements)');
			at(r.strokes[1]!.points[0], 350, 500);
			at(r.strokes[1]!.points[1], 450, 500);
			assert.equal(r.steps(), 1);
		});
	}
	it('a shorter press offers nothing', () => {
		const r = selected();
		press(r, COPY);
		r.tap([400, 500], {}, 300);
		r.win.wait(1000);
		assert.equal(menu(), null);
	});
	it('drawing on during the hold is a lasso, not a paste', () => {
		const r = selected();
		press(r, COPY);
		r.tap([500, 500]);
		r.down([80, 80]);
		r.win.wait(100);
		r.move([220, 120]);
		r.win.wait(1000);
		r.up([220, 120]);
		assert.equal(menu(), null);
		assert.equal(count(r), 1);
	});
	it('a wobble of a few px does not stop the hold', () => {
		const r = selected();
		press(r, COPY);
		r.down([400, 500]);
		r.win.wait(200);
		r.move([404, 503]);
		r.win.wait(300);
		assert.ok(menu());
	});
	it('holding with an empty clipboard offers nothing', () => {
		const r = lasso({ strokes: [] });
		r.down([400, 500]);
		r.win.wait(1000);
		r.up([400, 500]);
		assert.equal(menu(), null);
	});
	it('while the hold menu is open, the pen draws no loop behind it', () => {
		const r = selected();
		press(r, COPY);
		r.down([60, 60]);
		r.win.wait(450);
		r.move([300, 300]);
		assert.equal(r.lasso.isLassoDrawing, false);
		r.up([300, 300]);
		assert.equal(count(r), 0);
	});
	it('after the hold menu the next lasso works as always', () => {
		const r = selected();
		press(r, COPY);
		r.down([400, 500]);
		r.win.wait(450);
		r.up([400, 500]);
		frame(r, [80, 80], [220, 120]);
		assert.equal(count(r), 1);
	});
	it('a pinch or a closed page stops the hold: no menu pops up later', () => {
		const r = selected();
		press(r, COPY);
		r.down([400, 500], FINGER);
		r.pc.cancelCurrentStroke();
		r.win.wait(1000);
		assert.equal(menu(), null);
		r.up([400, 500], FINGER);
		r.down([400, 500]);
		r.destroy();
		r.win.wait(1000);
		assert.equal(menu(), null);
	});
	it('a right click on empty paper pastes at the pointer when the right button keeps its menu', () => {
		const r = selected({ ink: { mouseRightAction: 'none' } });
		press(r, COPY);
		r.contextMenu([600, 700]);
		menu()!.pick('Paste copied items (1 Elements)');
		at(r.strokes[1]!.points[0], 550, 700);
	});
	it('a right click on empty paper with an empty clipboard opens no menu of ours', () => {
		const r = lasso({ strokes: [] });
		const e = r.contextMenu([600, 700]);
		assert.equal(menu(), null);
		assert.equal(e.defaultPrevented, false);
	});
	it('the clipboard survives undo, a tool change and closing the page', () => {
		const r = selected();
		press(r, COPY);
		press(r, PASTE);
		r.undo();
		r.tool('pen');
		r.destroy();
		assert.equal(LassoManager.clipboardCount(), 1);
	});
});

describe('lasso: right-click menu of a selection', () => {
	it('offers copy, duplicate and delete, and paste once something was copied', () => {
		const r = selected();
		r.contextMenu([150, 100]);
		assert.deepEqual(menu()!.titles(), [COPY, DUPLICATE, DELETE]);
		menu()!.pick(COPY);
		r.contextMenu([150, 100]);
		assert.deepEqual(menu()!.titles(), [COPY, DUPLICATE, 'Paste copied items (1 Elements)', DELETE]);
	});
	it('copy, duplicate and delete work from the menu', () => {
		const r = selected();
		r.contextMenu([150, 100]);
		menu()!.pick(DUPLICATE);
		assert.equal(r.strokes.length, 2);
		r.contextMenu([180, 130]);
		menu()!.pick(DELETE);
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.x), [100]);
		assert.equal(r.steps(), 2);
	});
	it('a right click beside the selection does not show its menu', () => {
		const r = selected();
		r.contextMenu([500, 500]);
		assert.equal(menu(), null);
	});
	it('the press before the menu does not drag the selection or open the radial menu', () => {
		const r = selected();
		r.down([150, 100], { ...MOUSE, button: 2, buttons: 2 });
		assert.equal(r.lasso.isDraggingSelection, false);
		assert.equal(r.log.radial.length, 0);
	});
});

describe('lasso: damaged and hostile content', () => {
	const nasty = '<img src=x onerror="globalThis.hacked=1"><script>globalThis.hacked=1</script>';

	for (const [name, make] of [
		['ink without points', () => ink([])],
		['ink at NaN', () => ink([[NaN, NaN], [NaN, 5]])],
		['ink at infinity', () => ink([[Infinity, 0], [-Infinity, 0]])],
		['ink at 1e308', () => ink([[1e308, 1e308], [-1e308, 0]])],
		['a shape without handles', () => ink([], { shape: { type: 'rectangle', isClosed: true, handles: [] } })],
		['a line without its end', () => ink([[1, 1]], { shape: { type: 'line', isClosed: false, handles: [{ id: 'a', x: 150, y: 100, role: 'start' }] } })],
		['a circle without a centre', () => ink([], { shape: { type: 'circle', isClosed: true, handles: [] } })],
		['a shape of an unknown kind', () => ink([], { shape: { type: '__proto__' as never, isClosed: true, handles: [] } })],
	] as [string, () => Stroke][]) {
		it(`${name} is left out and does not disturb selecting the good ink`, () => {
			for (const mode of ['rectangle', 'freehand'] as const) {
				const r = lasso({ strokes: [make(), ink([[100, 100], [200, 100]], { id: 'good' })] }, mode);
				if (mode === 'rectangle') frame(r, [80, 80], [220, 120]);
				else circle(r, 80, 80, 220, 120);
				assert.deepEqual(chosen(r), ['good']);
				r.drag([[150, 100], [170, 100]]);
				at(r.strokes[1]!.points[0], 120, 100);
			}
		});
	}
	it('a picture with broken numbers is left out', () => {
		for (const v of [NaN, Infinity, -Infinity]) {
			const r = lasso({ images: [picture(v, v, v, v)], strokes: [ink([[100, 100], [200, 100]], { id: 'good' })] });
			frame(r, [80, 80], [220, 120]);
			assert.deepEqual(chosen(r), ['good']);
		}
	});
	it('a full page (1500 strokes) and a long loop (600 points) are selected without a noticeable freeze', () => {
		const strokes = Array.from({ length: 1500 }, (_, i) => ink([[100 + (i % 500), 100 + i / 3], [110 + (i % 500), 100 + i / 3]]));
		const r = lasso({ strokes }, 'freehand');
		r.down([350, 20]);
		for (let i = 0; i < 600; i++) r.lasso.updateDrawing(350 + 330 * Math.sin((i * Math.PI) / 300), 350 - 330 * Math.cos((i * Math.PI) / 300), 'freehand');
		const start = process.hrtime.bigint();
		r.up([350, 20]);
		assert.ok(count(r) > 1000);
		assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 3000);
	});
	it('a stroke with 200 000 points can be selected and moved', () => {
		const long: XY[] = Array.from({ length: 200_000 }, (_, i) => [100 + (i % 100), 100 + (i % 7)]);
		const r = lasso({ strokes: [ink(long)] });
		frame(r, [80, 80], [220, 120]);
		assert.equal(count(r), 1);
		r.drag([[150, 100], [160, 100]], {}, 1);
		at(r.strokes[0]!.points[0], 110, 100);
	});
	it('markup in ids, text and colours stays text: nothing runs', () => {
		const g = globalThis as { hacked?: number };
		delete g.hacked;
		const r = lasso(
			{ strokes: [styled([[100, 100], [200, 100]], { color: nasty }, nasty)], texts: [note(nasty, 100, 110, { blocks: [{ type: 'p', runs: [{ text: nasty }] }] })] },
			'rectangle',
			{ events: { getCustomColors: () => [nasty, 'url(javascript:alert(1))'] } },
		);
		frame(r, [50, 50], [320, 400]);
		press(r, COPY);
		press(r, COLOR);
		assert.deepEqual(r.pageEl.querySelectorAll('*').filter((e) => e.tag === 'script' || e.tag === 'img'), []);
		assert.ok(r.pageEl.querySelectorAll('*').every((e) => !e.textContent.includes('<script')));
		assert.equal(g.hacked, undefined);
	});
	it('keys named __proto__ or constructor in copied content do not change other objects', () => {
		const evil = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}') as object;
		const s = Object.assign(ink([[100, 100], [200, 100]]), evil);
		Object.assign(s.style, evil);
		const i = Object.assign(picture(100, 110), evil);
		const t = Object.assign(note('t', 120, 200), evil);
		const r = lasso({ strokes: [s], images: [i], texts: [t] });
		frame(r, [50, 50], [400, 400]);
		press(r, COPY);
		press(r, PASTE);
		press(r, DUPLICATE);
		assert.equal(({} as { polluted?: number }).polluted, undefined);
	});
	it('an empty clipboard object offers no paste and pastes nothing', () => {
		const r = selected({ ink: { mouseRightAction: 'none' } });
		LassoManager.clipboard = { strokes: [], images: [] };
		r.contextMenu([600, 700]);
		assert.equal(menu(), null);
		r.pc.pasteLassoClipboard();
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 0);
	});
	it('a damaged stroke in the clipboard neither stops the good ones nor breaks the page', () => {
		const r = lasso({});
		LassoManager.clipboard = { strokes: [ink([]), ink([[NaN, 1]]), ink([[100, 100], [200, 100]])], images: [] } as LassoClipboard;
		assert.ok(r.pc.pasteLassoClipboard());
		at(r.strokes.at(-1)!.points[0], 130, 130);
		r.undo();
		assert.equal(r.strokes.length, 0);
	});
	it('deleting a stroke does not delete another one that has the same id', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]], { id: 'x' }), ink([[100, 500], [200, 500]], { id: 'x' })] });
		frame(r, [80, 80], [220, 120]);
		press(r, DELETE);
		assert.deepEqual(r.strokes.map((s) => s.points[0]!.y), [500]);
	});
});

describe('lasso geometry on its own', () => {
	const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
	it('a loop of one or two points holds nothing', () => {
		for (const n of [0, 1, 2]) {
			assert.equal(isStrokeSelectedByLasso(ink([[50, 50]]), square.slice(0, n), 'freehand'), false);
			assert.equal(isImageSelectedByLasso(picture(10, 10, 20, 20), square.slice(0, n), 'freehand'), false);
		}
	});
	it('a rectangle lasso without its rectangle holds nothing', () => {
		assert.equal(isStrokeSelectedByLasso(ink([[50, 50]]), square, 'rectangle'), false);
		assert.equal(isImageSelectedByLasso(picture(10, 10, 20, 20), square, 'rectangle'), false);
	});
	it('a loop gives the same answer with and without its known bounds', () => {
		const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
		for (const p of [picture(10, 10, 50, 50), picture(90, 90, 50, 50), picture(300, 0, 5, 5)]) {
			assert.equal(isImageSelectedByLasso(p, square, 'freehand'), isImageSelectedByLasso(p, square, 'freehand', bounds));
		}
	});
	it('a rectangle given with swapped corners works the same', () => {
		const swapped = { minX: 100, minY: 100, maxX: 0, maxY: 0 };
		assert.ok(isStrokeSelectedByLasso(ink([[20, 20], [80, 80]]), [], 'rectangle', swapped));
		assert.ok(isImageSelectedByLasso(picture(10, 10, 50, 50), [], 'rectangle', swapped));
	});
	it('the outline of a rectangle is closed, that of a line is not', () => {
		const o = shapeOutline(rectShape(0, 0, 10, 10).shape!);
		assert.deepEqual([o.length, o[0]!.x, o[0]!.y], [5, o[4]!.x, o[4]!.y]);
		assert.equal(shapeOutline(straight(0, 0, 10, 0).shape!).length, 2);
	});
	it('a duplicated ellipse has its own centre: moving the copy leaves the original', () => {
		const s = ellipse(50, 50, 20, 10);
		const { duplicatedStrokes: [d] } = duplicateSelectedItems([s], [], 5, 5);
		d!.shape!.center!.x = 999;
		d!.shape!.handles[0]!.x = 999;
		assert.equal(s.shape!.center!.x, 50);
		assert.equal(s.shape!.handles[0]!.x, 70);
	});
	it('the common box of a turned picture is as large as the picture is drawn', () => {
		const b = computeCombinedBoundingBox([], [picture(100, 100, 100, 20, { rotation: Math.PI / 2 })], 0)!;
		close(b.maxX - b.minX, 20);
		close(b.maxY - b.minY, 100);
	});
});

describe('lasso: long loops, other pointers and lost releases', () => {
	it('the fast test of a long loop gives the same answer as the plain one, also on corners and edges', () => {
		let seed = 7;
		const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		for (const n of [3, 31, 32, 200, 1500]) {
			// Whole numbers: many points lie exactly at the height of a corner
			const loop = Array.from({ length: n }, () => ({ x: Math.floor(rnd() * 60), y: Math.floor(rnd() * 60) }));
			const fast = polygonTester(loop);
			for (let y = -2; y <= 62; y += 0.5) for (let x = -2; x <= 62; x += 1.5) assert.equal(fast(x, y), isPointInPolygon(loop, x, y), `${n}: ${x}, ${y}`);
		}
	});
	for (const [name, bad] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity]] as const) {
		it(`a loop point of ${name} gives the same answers as before`, () => {
			const loop = Array.from({ length: 100 }, (_, i) => ({ x: 50 + 40 * Math.cos(i / 16), y: i === 40 ? bad : 50 + 40 * Math.sin(i / 16) }));
			const fast = polygonTester(loop);
			for (let y = 0; y <= 100; y += 5) for (let x = 0; x <= 100; x += 5) assert.equal(fast(x, y), isPointInPolygon(loop, x, y));
		});
	}
	it('5000 strokes and a loop of 3000 points take no noticeable time', () => {
		const strokes = Array.from({ length: 5000 }, (_, i) => ink([[100 + (i % 500), 100 + i / 10], [110 + (i % 500), 100 + i / 10]]));
		const r = lasso({ strokes }, 'freehand');
		const start = process.hrtime.bigint();
		r.down([350, 20]);
		for (let i = 0; i < 3000; i++) r.lasso.updateDrawing(350 + 330 * Math.sin((i * Math.PI) / 1500), 350 - 330 * Math.cos((i * Math.PI) / 1500), 'freehand');
		r.up([350, 20]);
		assert.ok(count(r) > 3000);
		assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 3000);
	});
	it('in stylus-only mode a finger on the box, a corner or the turn button moves nothing: it scrolls', () => {
		const r = selected({ stylusOnly: true });
		const before = JSON.stringify(r.strokes[0]!.points);
		for (const [cls, from] of [['betternotebook-lasso-box', [150, 100]], ['role-br', [208, 108]], ['betternotebook-rotate-handle', [150, 62]]] as [string, XY][]) {
			r.drag([from, [from[0] + 60, from[1] + 60]], { ...FINGER, on: r.find(cls)[0]! });
		}
		assert.equal(JSON.stringify(r.strokes[0]!.points), before);
		assert.equal(r.steps(), 0);
	});
	it('a dot moves although its corner handles lie over it', () => {
		const r = lasso({ strokes: [ink([[200, 200]])] });
		frame(r, [150, 150], [250, 250]);
		r.drag([[200, 200], [240, 210]], { on: r.find('role-br')[0]! });
		at(r.strokes[0]!.points[0], 240, 210);
	});
	it('undo in the middle of a drag takes back only the drag, and the page follows the pointer no more', () => {
		const r = selected();
		const on = r.find('betternotebook-lasso-box')[0]!;
		r.down([150, 100], { on });
		r.move([190, 100], { on });
		r.undo();
		at(r.strokes[0]!.points[0], 100, 100);
		r.move([250, 100], { on: r.canvas });
		r.up([250, 100], { on: r.canvas });
		at(r.strokes[0]!.points[0], 100, 100);
		assert.equal(r.steps(), 0);
	});
	it('a finger dragging the selection stops when a second one begins to zoom; what was moved is one step', () => {
		const r = selected();
		const on = r.find('betternotebook-lasso-box')[0]!;
		r.down([150, 100], { ...FINGER, id: 1, on });
		r.move([170, 100], { ...FINGER, id: 1, on });
		r.pc.cancelCurrentStroke();
		r.move([250, 100], { ...FINGER, id: 1, on });
		r.up([250, 100], { ...FINGER, id: 1, on });
		at(r.strokes[0]!.points[0], 120, 100);
		assert.equal(r.steps(), 1);
	});
	it('a pen whose lift was lost can draw a new loop', () => {
		const r = lasso({ strokes: [ink([[100, 100], [200, 100]])] });
		r.down([400, 400], { id: 1 });
		r.move([420, 420], { id: 1 });
		frame(r, [80, 80], [220, 120], { id: 2 });
		assert.equal(count(r), 1);
	});
});
