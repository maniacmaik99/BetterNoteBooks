/**
 * Pictures on a page as a person uses them (drag, resize, turn, lock, crop, layers, menus), and how
 * they are stored as files in the vault.
 */
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { App, Menu, Modal, Notice, TFile } from 'obsidian';
import { ink, pageRig, PageRig, picture, PressOptions, RigElement, RigOptions, XY } from './helpers/page-rig';
import { PageImage, NotebookDocument, Stroke } from '../src/types';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { downscaleImage, ImageFiles, MAX_IMAGE_SIDE, mimeForExtension } from '../src/storage/image-files';
import { frontImageOverlaps, splitImageLayers } from '../src/utils/image-layers';
import { drawPlacedImage, imageBounds, imageCorners, imageSizeForWidth, pointInImage, resizeImageKeepingCorner, rotateImageAbout } from '../src/utils/rotation';
import { resetPenActivity } from '../src/engine/palm-rejection';
import { DrawingView } from '../src/ui/drawing-view';
import { ZoomController } from '../src/ui/zoom-controller';

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
g.CSS ??= { escape: (s: string) => s };

type Mock = { last: { titles(): string[]; pick(t: string): unknown; items: { title: string }[] } | null };
const menu = () => (Menu as unknown as Mock).last;
const shown = () => (Notice as unknown as { shown: string[] }).shown;

const LOCK = 'Lock position';
const UNLOCK = 'Unlock position';
const FRONT = 'Bring to front (over the ink)';
const BACK = 'Send to back (under the ink)';
const CROP = 'Crop image…';
const DELETE = 'Delete image';
const FINGER: PressOptions = { device: 'touch' };
const MOUSE: PressOptions = { device: 'mouse' };
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

beforeEach(() => {
	(Menu as unknown as Mock).last = null;
	shown().length = 0;
});

const page = (images: PageImage[], o: RigOptions = {}, strokes: Stroke[] = []) => pageRig({ ...o, page: { images, strokes } });
/** One picture at 100..200 x 100..180. */
const one = (over: Partial<PageImage> = {}, o: RigOptions = {}) => page([picture(100, 100, 100, 80, over)], o);
const img = (r: PageRig, i = 0) => r.page.images[i]!;
const place = (r: PageRig, i = 0) => [img(r, i).x, img(r, i).y];
const size = (r: PageRig, i = 0) => [img(r, i).width, img(r, i).height];
const wrapper = (r: PageRig, i = 0) => r.find('betternotebook-image-wrapper')[i]!;
const part = (r: PageRig, name: string) => r.find(`betternotebook-image-${name}`)[0]!;
const resize = (r: PageRig, by: XY, p: PressOptions = MOUSE) => r.drag([[200, 180], [200 + by[0], 180 + by[1]]], { ...p, on: part(r, 'resize-handle') });
const barButtons = (r: PageRig) => r.find('betternotebook-shape-bar-btn');
const barPress = (r: PageRig, title: string) => {
	const b = barButtons(r).find((x) => x.title === title);
	assert.ok(b, `no bar button "${title}"`);
	r.click(b);
};
const barOpen = (r: PageRig) => barButtons(r).length > 0;
/** Holds a finger (or pen) still on the page until the long press fires. */
function hold(r: PageRig, at: XY = [150, 140], p: PressOptions = FINGER, ms = 650): void {
	r.down(at, p);
	r.win.wait(ms);
	r.up(at, p);
}
const close = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 0.01, `${what} expected ${b}, got ${a}`);
/** Which things a full redraw paints, in order. */
function painted(r: PageRig): string[] {
	r.win.frame();
	r.canvas.calls.length = 0;
	r.pc.redrawAll();
	r.win.frame();
	const out: string[] = [];
	for (const c of r.canvas.calls) {
		if (c.op === 'drawImage') out.push(`image ${(c.args[0] as { src: string }).src}`);
		// The paper's lines are stroked without setLineDash
		else if (c.op === 'setLineDash') out.push('ink');
	}
	return out;
}
/** Shows the page as if it were zoomed on screen. */
function onScreen(r: PageRig, zoom: number): void {
	const [w, h] = [r.pc.cssWidth * zoom, r.pc.cssHeight * zoom];
	r.canvas.getBoundingClientRect = () => ({ top: 0, left: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 }) as never;
}

describe('pictures: moving', () => {
	for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} drags a picture; its element follows; one undo step; no ink`, () => {
			const r = one();
			r.drag([[150, 140], [190, 200]], p);
			assert.deepEqual(place(r), [140, 160]);
			assert.deepEqual([wrapper(r).style.left, wrapper(r).style.top], ['140px', '160px']);
			assert.equal(r.strokes.length, 0);
			assert.equal(r.steps(), 1);
		});
	}
	for (const [name, to, want] of [
		['left edge', [-300, 140], [0, 100]],
		['top edge', [150, -300], [100, 0]],
		['right edge', [2000, 140], [744, 100]],
		['bottom edge', [150, 3000], [100, 1073]],
	] as [string, XY, XY][]) {
		it(`cannot be lost over the ${name} of the page`, () => {
			const r = one();
			r.drag([[150, 140], to], MOUSE);
			assert.deepEqual(place(r), want);
		});
	}
	it('stays under the pointer again after it was pushed against an edge', () => {
		const r = one();
		r.drag([[150, 140], [-300, 140], [170, 140]], MOUSE);
		assert.deepEqual(place(r), [120, 100]);
	});
	it('undo puts it back, redo moves it again, with its elements', () => {
		const r = one();
		r.drag([[150, 140], [190, 160]], MOUSE);
		r.undo();
		assert.deepEqual(place(r), [100, 100]);
		assert.equal(wrapper(r).style.left, '100px');
		r.redo();
		assert.deepEqual(place(r), [140, 120]);
		assert.equal(wrapper(r).style.left, '140px');
	});
	it('the original object is not changed, so the history stays right', () => {
		const p = picture(100, 100);
		const r = page([p]);
		r.drag([[150, 140], [190, 160]], MOUSE);
		assert.equal(p.x, 100);
		assert.notEqual(img(r), p);
	});
	it('a picture can be dragged again after undo (it is a new object then)', () => {
		const r = one();
		r.drag([[150, 140], [190, 160]], MOUSE);
		r.undo();
		r.drag([[150, 140], [170, 140]], MOUSE);
		assert.deepEqual(place(r), [120, 100]);
	});
	it('two drags in a row add up and are two steps', () => {
		const r = one();
		r.drag([[150, 140], [170, 140]], MOUSE);
		r.drag([[170, 140], [200, 150]], MOUSE);
		assert.deepEqual(place(r), [150, 110]);
		assert.equal(r.steps(), 2);
	});
	for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`a click with the ${name} selects the picture without an undo step or a save`, () => {
			const r = one();
			r.tap([150, 140], p);
			assert.ok(wrapper(r).classes.has('is-selected'));
			assert.equal(r.steps(), 0);
			assert.equal(r.log.changed, 0);
		});
	}
	it('only one picture is selected at a time', () => {
		const r = page([picture(100, 100), picture(400, 100)]);
		r.tap([150, 140], MOUSE);
		r.tap([450, 140], MOUSE);
		assert.deepEqual(r.find('betternotebook-image-wrapper').map((w) => w.classes.has('is-selected')), [false, true]);
	});
	it('writing beside a picture deselects it', () => {
		const r = one();
		r.tap([150, 140], MOUSE);
		r.drag([[400, 400], [500, 400]]);
		assert.ok(!wrapper(r).classes.has('is-selected'));
	});
	it('other pictures and the order of pictures stay as they were', () => {
		const r = page([picture(100, 100, 100, 80, { id: 'a' }), picture(400, 100, 100, 80, { id: 'b' }), picture(100, 400, 100, 80, { id: 'c' })]);
		r.drag([[150, 140], [160, 160]], MOUSE);
		assert.deepEqual(r.page.images.map((i) => i.id), ['a', 'b', 'c']);
		assert.deepEqual([place(r, 1), place(r, 2)], [[400, 100], [100, 400]]);
	});
	it('where two pictures overlap, the upper one is moved', () => {
		const r = page([picture(100, 100), picture(120, 110)]);
		r.drag([[150, 140], [170, 140]], MOUSE);
		assert.deepEqual([place(r, 0), place(r, 1)], [[100, 100], [140, 110]]);
	});
	it('ink on top of a picture stays where it is', () => {
		const r = page([picture(100, 100)], {}, [ink([[110, 110], [150, 110]])]);
		r.drag([[150, 140], [190, 160]], MOUSE);
		assert.equal(r.strokes[0]!.points[0]!.x, 110);
	});
	it('works at 200 % zoom: a way on screen is half as far on the page', () => {
		const r = one({}, { zoom: 2 });
		onScreen(r, 2);
		r.drag([[300, 280], [380, 300]], { ...MOUSE, on: wrapper(r) });
		assert.deepEqual(place(r), [140, 110]);
	});
	it('works at 50 % zoom: a way on screen is twice as far on the page', () => {
		const r = one({}, { zoom: 0.5 });
		onScreen(r, 0.5);
		r.drag([[75, 70], [95, 80]], { ...MOUSE, on: wrapper(r) });
		assert.deepEqual(place(r), [140, 120]);
	});
	it('a turned picture moves along the page, not along its own axes', () => {
		const r = one({ rotation: Math.PI / 2 });
		r.drag([[150, 140], [190, 140]], MOUSE);
		assert.deepEqual(place(r), [140, 100]);
		assert.equal(img(r).rotation, Math.PI / 2);
	});
	it('a small wobble does not move it (the press may become a long press)', () => {
		const r = one();
		r.drag([[150, 140], [155, 143]], FINGER);
		assert.deepEqual(place(r), [100, 100]);
		assert.equal(r.steps(), 0);
	});
	it('a cancelled drag closes its undo step: the next stroke is undone alone', () => {
		const r = one();
		r.down([150, 140], FINGER);
		r.move([190, 160], FINGER);
		r.cancel([190, 160], FINGER);
		r.drag([[400, 400], [500, 400]]);
		r.undo();
		assert.equal(r.strokes.length, 0);
		assert.deepEqual(place(r), [140, 120]);
	});
	it('after lifting, moving on does not drag the picture along', () => {
		const r = one();
		r.drag([[150, 140], [190, 160]], MOUSE);
		r.move([300, 300], { ...MOUSE, on: wrapper(r) });
		assert.deepEqual(place(r), [140, 120]);
	});
	it('closing the notebook in the middle of a drag keeps the change in the history', () => {
		const r = one();
		r.down([150, 140], MOUSE);
		r.move([190, 160], MOUSE);
		r.destroy();
		assert.ok(r.engine.canUndo());
	});
	it('moving reports the change once, so the notebook is saved', () => {
		const r = one();
		r.drag([[150, 140], [190, 160]], MOUSE);
		assert.equal(r.log.changed, 1);
	});
	it('a finger that joins a running drag does not switch off undo for the rest of the session', () => {
		const r = one({ width: 300, height: 300 });
		const on = wrapper(r);
		r.down([150, 150], { ...FINGER, id: 1, on });
		r.move([175, 150], { ...FINGER, id: 1, on });
		r.down([300, 300], { ...FINGER, id: 2, on });
		r.move([320, 300], { ...FINGER, id: 2, on });
		r.up([175, 150], { ...FINGER, id: 1, on });
		r.up([320, 300], { ...FINGER, id: 2, on });
		r.drag([[500, 600], [600, 600]]);
		assert.ok(r.steps() >= 1, 'the new stroke can be undone');
	});
	it('zooming with two fingers on a picture does not move it', () => {
		const r = one({ width: 300, height: 300 });
		const on = wrapper(r);
		r.down([150, 150], { ...FINGER, id: 1, on });
		r.down([300, 300], { ...FINGER, id: 2, on });
		r.pc.cancelCurrentStroke();
		r.log.gesture = true;
		for (let i = 1; i <= 5; i++) {
			r.move([150 - i * 8, 150 - i * 8], { ...FINGER, id: 1, on });
			r.move([300 + i * 8, 300 + i * 8], { ...FINGER, id: 2, on });
		}
		r.up([110, 110], { ...FINGER, id: 1, on });
		r.up([340, 340], { ...FINGER, id: 2, on });
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a resting hand does not push a picture away', () => {
		const r = one();
		r.log.ignored.add(1);
		r.drag([[150, 140], [190, 160]], FINGER);
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a wobbly right click opens the menu without moving the picture', () => {
		const r = one();
		r.drag([[150, 140], [164, 146]], { ...MOUSE, button: 2, buttons: 2 });
		assert.deepEqual(place(r), [100, 100]);
	});
	it('in stylus-only mode a finger does not move or resize a picture (it scrolls), but resting it opens the bar', () => {
		const r = pageRig({ stylusOnly: true, page: { images: [picture(100, 100)] } });
		r.drag([[150, 140], [190, 160]], FINGER);
		r.drag([[200, 180], [260, 230]], { ...FINGER, on: r.find('betternotebook-image-resize-handle')[0]! });
		assert.deepEqual([r.page.images[0]!.x, r.page.images[0]!.y, r.page.images[0]!.width], [100, 100, 100]);
		r.down([150, 140], FINGER);
		r.win.wait(600);
		r.up([150, 140], FINGER);
		assert.equal(r.find('betternotebook-shape-floating-bar').length, 1);
	});
	it('a palm that lands while the pen drags a picture does not end the drag', () => {
		const r = one();
		r.tap([600, 600], FINGER);
		r.down([150, 140]);
		r.move([180, 140]);
		r.log.ignored.add(7);
		r.down([400, 600], { ...FINGER, id: 7, on: r.canvas });
		r.move([190, 160]);
		r.up([190, 160]);
		assert.deepEqual(place(r), [140, 120]);
	});
	it('a finger that drags a picture does not scroll the notebook as well', () => {
		const r = one();
		const scroller = r.pageEl.parent as RigElement & { scrollTop: number };
		resetPenActivity();
		scroller.scrollLeft = 100;
		scroller.scrollTop = 100;
		const zoom = new ZoomController({ scrollContainerEl: scroller, zoomSizerEl: new RigElement(), zoomContentEl: new RigElement() } as never);
		r.drag([[150, 140], [190, 160]], FINGER);
		const scrolled = [scroller.scrollLeft, scroller.scrollTop];
		zoom.destroy();
		assert.deepEqual(place(r), [140, 120]);
		assert.deepEqual(scrolled, [100, 100]);
	});
});

describe('pictures: resizing', () => {
	for (const [name, p] of [['pen', {}], ['finger', FINGER], ['mouse', MOUSE]] as const) {
		it(`the ${name} drags the corner: proportions stay, the top left corner stays, one step`, () => {
			const r = one();
			resize(r, [50, 0], p);
			assert.deepEqual(size(r), [150, 120]);
			assert.deepEqual(place(r), [100, 100]);
			assert.deepEqual([wrapper(r).style.width, wrapper(r).style.height], ['150px', '120px']);
			assert.equal(r.steps(), 1);
		});
	}
	it('gets smaller the other way', () => {
		const r = one();
		resize(r, [-25, 0]);
		assert.deepEqual(size(r), [75, 60]);
	});
	it('stops at the smallest size and keeps its proportions there', () => {
		const r = one({ width: 200, height: 50 });
		r.drag([[300, 150], [-500, 150]], { ...MOUSE, on: part(r, 'resize-handle') });
		assert.deepEqual(size(r), [120, 30]);
	});
	it('stops at the right edge of the page', () => {
		const r = one();
		resize(r, [5000, 0]);
		assert.equal(img(r).x + img(r).width, r.pc.cssWidth);
		close(img(r).width / img(r).height, 100 / 80, 'proportions');
	});
	it('back and forth in one go does not wear the proportions down', () => {
		const r = one({ width: 137, height: 61 });
		r.drag([[237, 161], [180, 161], [600, 161], [237, 161]], { ...MOUSE, on: part(r, 'resize-handle') }, 25);
		assert.deepEqual(size(r), [137, 61]);
	});
	it('a click on the corner handle changes nothing', () => {
		const r = one({ width: 40, height: 20 });
		r.tap([140, 120], { ...MOUSE, on: part(r, 'resize-handle') });
		assert.deepEqual(size(r), [40, 20]);
		assert.equal(r.steps(), 0);
	});
	it('a click on the corner handle with a trembling hand changes nothing', () => {
		const r = one({ width: 40, height: 20 });
		r.drag([[140, 120], [141, 121]], { ...MOUSE, on: part(r, 'resize-handle') });
		assert.deepEqual(size(r), [40, 20]);
		assert.equal(r.steps(), 0);
	});
	it('holding the corner handle still opens no bar', () => {
		const r = one();
		hold(r, [200, 180], { ...FINGER, on: part(r, 'resize-handle') });
		assert.equal(barOpen(r), false);
	});
	it('undo and redo restore both sizes', () => {
		const r = one();
		resize(r, [100, 0]);
		r.undo();
		assert.deepEqual(size(r), [100, 80]);
		r.redo();
		assert.deepEqual(size(r), [200, 160]);
	});
	it('works at 200 % zoom', () => {
		const r = one({}, { zoom: 2 });
		onScreen(r, 2);
		r.drag([[400, 360], [500, 360]], { ...MOUSE, on: part(r, 'resize-handle') });
		assert.deepEqual(size(r), [150, 120]);
	});
	it('a picture on its side grows along its own width; its own corner stays in place', () => {
		const r = one({ rotation: Math.PI / 2 });
		const corner = imageCorners(img(r))[0]!;
		// Its width runs down the page now
		resize(r, [0, 50]);
		assert.deepEqual(size(r), [150, 120]);
		const after = imageCorners(img(r))[0]!;
		close(after.x, corner.x);
		close(after.y, corner.y);
	});
	it('a turned picture ignores a drag across its width', () => {
		const r = one({ rotation: Math.PI / 2 });
		resize(r, [60, 0]);
		close(img(r).width, 100);
	});
	it('a turned picture ends at the same size after a detour', () => {
		const r = one({ rotation: 0.6 });
		const before = JSON.stringify(imageCorners(img(r)).map((c) => [Math.round(c.x), Math.round(c.y)]));
		r.drag([[200, 180], [330, 300], [120, 90], [200, 180]], { ...MOUSE, on: part(r, 'resize-handle') }, 20);
		assert.equal(JSON.stringify(imageCorners(img(r)).map((c) => [Math.round(c.x), Math.round(c.y)])), before);
	});
	it('a picture stored without a height (damaged) gets a finite size', () => {
		const r = one({ height: 0 });
		r.drag([[200, 100], [260, 100]], { ...MOUSE, on: part(r, 'resize-handle') });
		assert.ok(size(r).every((v) => Number.isFinite(v) && v >= 30));
	});
});

describe('pictures: turning', () => {
	// Bar open on 100..200 x 100..180: centre (150,140), button at (150,72)
	function turned(to: XY, over: Partial<PageImage> = {}): PageRig {
		const r = one(over);
		hold(r);
		const b = r.find('betternotebook-rotate-handle')[0]!;
		r.drag([[parseFloat(b.style.left!), parseFloat(b.style.top!)], to], { on: b }, 1);
		return r;
	}
	it('the button sits above the picture while its bar is open', () => {
		const r = one();
		assert.equal(r.find('betternotebook-rotate-handle').length, 0);
		hold(r);
		const b = r.find('betternotebook-rotate-handle')[0]!;
		assert.deepEqual([b.style.left, b.style.top], ['150px', '72px']);
	});
	it('the button is not part of the clipped picture layer, so it stays whole at the top of the page', () => {
		const r = page([picture(300, 0)]);
		hold(r, [350, 40]);
		assert.equal(r.find('betternotebook-rotate-handle')[0]!.closest('.betternotebook-image-overlay'), null);
	});
	it('at 200 % the button is half as far away on the page', () => {
		const r = one({}, { zoom: 2 });
		hold(r);
		assert.equal(r.find('betternotebook-rotate-handle')[0]!.style.top, '86px');
	});
	for (const [name, to, angle] of [['right', [300, 140], Math.PI / 2], ['left', [0, 140], -Math.PI / 2], ['upside down', [150, 300], Math.PI]] as [string, XY, number][]) {
		it(`a turn ${name} is exact, about the middle, one step`, () => {
			const r = turned(to);
			close(img(r).rotation!, angle);
			assert.deepEqual([...place(r), ...size(r)], [100, 100, 100, 80]);
			assert.equal(r.steps(), 1);
		});
	}
	it('snaps back to straight close to 0° and then has no angle at all', () => {
		const a = (-88 * Math.PI) / 180;
		// Starts at 90°, button on the right; goes back to about 2°
		const r = turned([150 + 100 * Math.cos(a), 140 + 100 * Math.sin(a)], { rotation: Math.PI / 2 });
		assert.equal(img(r).rotation, undefined);
	});
	it('a turned picture turns on from its angle', () => {
		const r = turned([150, 300], { rotation: Math.PI / 2 });
		close(img(r).rotation!, Math.PI);
	});
	it('shows the angle of the picture itself', () => {
		const r = one({ rotation: Math.PI / 2 });
		hold(r);
		const b = r.find('betternotebook-rotate-handle')[0]!;
		r.down([parseFloat(b.style.left!), parseFloat(b.style.top!)], { on: b });
		r.move([150, 300]);
		assert.equal(r.find('betternotebook-rotate-angle')[0]!.textContent, '180°');
	});
	it('a tap on the button leaves no undo step', () => {
		const r = one();
		hold(r);
		r.tap([150, 72], { on: r.find('betternotebook-rotate-handle')[0]! });
		assert.equal(r.steps(), 0);
	});
	it('undo makes it straight again, and its element too', () => {
		const r = turned([300, 140]);
		r.undo();
		assert.equal(img(r).rotation, undefined);
		assert.ok(!wrapper(r).style.transform);
	});
	it('a turned picture is shown turned after reopening', () => {
		assert.equal(wrapper(one({ rotation: 0.5 })).style.transform, 'rotate(0.5rad)');
	});
	it('the bar and the button stay with the picture after the turn', () => {
		const r = turned([300, 140]);
		assert.ok(barOpen(r));
		close(parseFloat(r.find('betternotebook-rotate-handle')[0]!.style.left!), 218);
	});
	it('a locked picture has no button to turn it', () => {
		const r = one({ isLocked: true });
		hold(r);
		assert.ok(barOpen(r));
		assert.equal(r.find('betternotebook-rotate-handle').length, 0);
	});
});

describe('pictures: long press and bar', () => {
	for (const [name, p] of [['finger', FINGER], ['pen', {}], ['mouse', MOUSE]] as const) {
		it(`holding the ${name} on a picture opens its bar, not the radial menu`, () => {
			const r = one();
			hold(r, [150, 140], p);
			assert.deepEqual(barButtons(r).map((b) => b.title), [LOCK, FRONT, CROP, DELETE]);
			assert.equal(r.log.radial.length, 0);
			assert.equal(r.steps(), 0);
		});
	}
	it('holding a finger on a locked picture opens the same bar, with "Unlock"', () => {
		const r = one({ isLocked: true });
		hold(r);
		assert.deepEqual(barButtons(r).map((b) => b.title), [UNLOCK, FRONT, CROP, DELETE]);
		assert.equal(r.log.radial.length, 0);
	});
	it('holding a finger beside the picture opens the radial menu as always', () => {
		const r = one();
		hold(r, [500, 500]);
		assert.equal(barOpen(r), false);
		assert.equal(r.log.radial.length, 1);
	});
	it('a turned locked picture is found where it is drawn, not in its old box', () => {
		const r = one({ isLocked: true, width: 200, height: 20, rotation: Math.PI / 2 });
		// Upright now: 190..210 x 10..210
		hold(r, [200, 30]);
		assert.ok(barOpen(r));
		const q = one({ isLocked: true, width: 200, height: 20, rotation: Math.PI / 2 });
		hold(q, [110, 110]);
		assert.equal(barOpen(q), false);
	});
	it('a short press opens nothing', () => {
		const r = one();
		hold(r, [150, 140], FINGER, 300);
		r.win.wait(1000);
		assert.equal(barOpen(r), false);
	});
	it('dragging first and then resting opens nothing', () => {
		const r = one();
		r.down([150, 140], FINGER);
		r.move([190, 140], FINGER);
		r.win.wait(1000);
		r.up([190, 140], FINGER);
		assert.equal(barOpen(r), false);
		assert.deepEqual(place(r), [140, 100]);
	});
	it('after the bar opened, the same finger no longer drags', () => {
		const r = one();
		r.down([150, 140], FINGER);
		r.win.wait(600);
		r.move([300, 300], FINGER);
		r.up([300, 300], FINGER);
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a second finger before the time is up is a pinch: no bar', () => {
		const r = one();
		r.down([150, 140], { ...FINGER, id: 1 });
		r.down([170, 150], { ...FINGER, id: 2 });
		r.win.wait(1000);
		assert.equal(barOpen(r), false);
	});
	it('deleting the picture by undo while a finger is held does not open a bar for nothing', () => {
		const r = page([]);
		r.pc.addImage(picture(100, 100));
		r.down([150, 140], FINGER);
		r.undo();
		r.win.wait(1000);
		assert.equal(barOpen(r), false);
	});
	it('the contextmenu event a touch screen sends after a long press opens no second menu', () => {
		const r = one();
		r.down([150, 140], FINGER);
		r.win.wait(550);
		r.contextMenu([150, 140]);
		assert.equal(menu(), null);
	});
	it('a tap on the page closes the bar', () => {
		const r = one();
		hold(r);
		r.down([500, 500]);
		assert.equal(barOpen(r), false);
		assert.equal(r.find('betternotebook-rotate-handle').length, 0);
	});
	it('touching the picture again closes the bar', () => {
		const r = one();
		hold(r);
		r.tap([150, 140], FINGER);
		assert.equal(barOpen(r), false);
	});
	it('there is one bar only, for the last picture held', () => {
		const r = page([picture(100, 100), picture(400, 400)]);
		hold(r);
		hold(r, [450, 440]);
		assert.equal(barButtons(r).length, 4);
		barPress(r, DELETE);
		assert.deepEqual(place(r), [100, 100]);
	});
	it('pressing the bar itself does not reach the page', () => {
		const r = one();
		hold(r);
		r.tap([150, 60], { on: barButtons(r)[0]! });
		assert.ok(barOpen(r));
		assert.equal(r.strokes.length, 0);
	});
	it('lock from the bar: the bar stays and offers "Unlock"; then back again', () => {
		const r = one();
		hold(r);
		barPress(r, LOCK);
		assert.equal(img(r).isLocked, true);
		assert.equal(barButtons(r)[0]!.title, UNLOCK);
		assert.equal(r.find('betternotebook-rotate-handle').length, 0);
		barPress(r, UNLOCK);
		assert.ok(!img(r).isLocked);
		assert.equal(r.find('betternotebook-rotate-handle').length, 1);
		assert.equal(r.steps(), 2);
	});
	it('front and back from the bar', () => {
		const r = one();
		hold(r);
		barPress(r, FRONT);
		assert.equal(img(r).layer, 'front');
		barPress(r, BACK);
		assert.ok(!('layer' in img(r)), 'as in notebooks from before layers');
		assert.equal(r.steps(), 2);
	});
	it('delete from the bar removes picture, bar and button', () => {
		const r = one();
		hold(r);
		barPress(r, DELETE);
		assert.equal(r.page.images.length, 0);
		assert.equal(barOpen(r), false);
		assert.equal(r.find('betternotebook-rotate-handle').length, 0);
	});
	it('undo closes the bar', () => {
		const r = one();
		hold(r);
		barPress(r, FRONT);
		r.undo();
		assert.equal(barOpen(r), false);
	});
	it('at the top of the page the bar goes below the picture', () => {
		const r = page([picture(300, 5)]);
		hold(r, [350, 45]);
		assert.ok(parseFloat(r.find('betternotebook-shape-floating-bar')[0]!.style.top!) >= 85);
	});
});

describe('pictures: right-click menu', () => {
	it('an unlocked picture offers lock, front, crop and delete', () => {
		const r = one();
		const e = r.contextMenu([150, 140]);
		assert.deepEqual(menu()!.titles(), [LOCK, FRONT, CROP, DELETE]);
		assert.ok(e.defaultPrevented);
	});
	it('a locked picture in front offers the way back', () => {
		const r = one({ isLocked: true, layer: 'front' });
		r.contextMenu([150, 140]);
		assert.deepEqual(menu()!.titles(), [UNLOCK, BACK, CROP, DELETE]);
	});
	it('every entry does what it says', () => {
		const r = one();
		r.contextMenu([150, 140]);
		menu()!.pick(LOCK);
		assert.equal(img(r).isLocked, true);
		r.contextMenu([150, 140]);
		menu()!.pick(FRONT);
		assert.equal(img(r).layer, 'front');
		r.contextMenu([150, 140]);
		menu()!.pick(DELETE);
		assert.equal(r.page.images.length, 0);
		assert.equal(r.steps(), 3);
	});
	it('the right click opens no radial menu on a picture', () => {
		for (const isLocked of [false, true]) {
			const r = one({ isLocked });
			r.down([150, 140], { ...MOUSE, button: 2, buttons: 2 });
			r.up([150, 140], { ...MOUSE, button: 2 });
			r.contextMenu([150, 140]);
			assert.equal(r.log.radial.length, 0);
			assert.ok(menu(), `locked: ${isLocked}`);
			(Menu as unknown as Mock).last = null;
		}
	});
	it('on overlapping pictures it is the menu of the upper one', () => {
		const r = page([picture(100, 100, 100, 80, { id: 'low', isLocked: true }), picture(100, 100, 100, 80, { id: 'high', isLocked: true })]);
		r.contextMenu([150, 140]);
		menu()!.pick(DELETE);
		assert.deepEqual(r.page.images.map((i) => i.id), ['low']);
	});
	it('an entry picked after the picture was deleted does nothing', () => {
		const r = one();
		r.contextMenu([150, 140]);
		r.click(part(r, 'delete-btn'));
		menu()!.pick(LOCK);
		menu()!.pick(FRONT);
		menu()!.pick(DELETE);
		assert.equal(r.page.images.length, 0);
		assert.equal(r.steps(), 1);
	});
	it('an entry picked after the picture was moved acts on the moved picture', () => {
		const r = one();
		r.contextMenu([150, 140]);
		r.drag([[150, 140], [190, 160]], MOUSE);
		menu()!.pick(LOCK);
		assert.deepEqual(place(r), [140, 120]);
		assert.equal(img(r).isLocked, true);
	});
});

describe('pictures: locking', () => {
	it('the pen writes on a locked picture and does not move it', () => {
		const r = one({ isLocked: true });
		r.drag([[110, 140], [190, 140]]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a locked picture has no buttons and no corner to resize, only its badge', () => {
		const r = one({ isLocked: true });
		for (const name of ['delete-btn', 'lock-btn', 'crop-btn', 'resize-handle']) assert.equal(r.find(`betternotebook-image-${name}`).length, 0, name);
		assert.equal(r.find('betternotebook-image-lock-badge').length, 1);
	});
	it('the lock button on the picture locks it, the badge unlocks it; two steps', () => {
		const r = one();
		r.click(part(r, 'lock-btn'));
		assert.equal(img(r).isLocked, true);
		r.click(part(r, 'lock-badge'));
		assert.ok(!img(r).isLocked);
		assert.deepEqual(shown(), ['Image locked – you can now write on it', 'Image unlocked']);
		assert.equal(r.steps(), 2);
	});
	it('undo unlocks it again and brings its buttons back', () => {
		const r = one();
		r.click(part(r, 'lock-btn'));
		r.undo();
		assert.ok(!img(r).isLocked);
		assert.ok(part(r, 'lock-btn'));
	});
	it('the badge shows up near the top right corner only', () => {
		const r = one({ isLocked: true, width: 300, height: 300 });
		const visible = (x: number, y: number) => {
			r.move([x, y], { ...MOUSE, on: r.canvas });
			return part(r, 'lock-badge').classes.has('is-visible');
		};
		assert.equal(visible(390, 110), true);
		assert.equal(visible(410, 90), true, 'a little outside');
		assert.equal(visible(200, 250), false);
		assert.equal(visible(110, 110), false);
	});
	it('on a turned picture the badge follows its own top right corner', () => {
		const r = one({ isLocked: true, width: 300, height: 300, rotation: Math.PI / 2 });
		// A quarter turn right: the top right corner is at the lower right now
		r.move([390, 390], { ...MOUSE, on: r.canvas });
		assert.ok(part(r, 'lock-badge').classes.has('is-visible'));
		r.move([390, 110], { ...MOUSE, on: r.canvas });
		assert.ok(!part(r, 'lock-badge').classes.has('is-visible'));
	});
	it('the badge disappears when the pointer leaves the page', () => {
		const r = one({ isLocked: true });
		r.move([195, 105], { ...MOUSE, on: r.canvas });
		assert.ok(part(r, 'lock-badge').classes.has('is-visible'));
		(r.canvas.on as { run(e: unknown, capture: boolean): void }).run({ type: 'pointerleave', relatedTarget: null, halted: false }, false);
		assert.ok(!part(r, 'lock-badge').classes.has('is-visible'));
	});
	it('the eraser wipes ink from a locked picture and leaves the picture', () => {
		const r = page([picture(100, 100, 100, 80, { isLocked: true })], { tool: 'eraser' }, [ink([[110, 140], [190, 140]])]);
		r.drag([[150, 120], [150, 160]]);
		assert.equal(r.strokes.length, 2);
		assert.equal(r.page.images.length, 1);
	});
	it('clearing the ink of a page keeps its pictures', () => {
		const r = page([picture(100, 100)], {}, [ink([[1, 1], [9, 9]])]);
		r.pc.clearStrokes();
		assert.equal(r.page.images.length, 1);
		assert.equal(r.strokes.length, 0);
	});
});

describe('pictures: adding and deleting', () => {
	it('an added picture is on the page with its element, in one undoable step', () => {
		const r = page([]);
		r.pc.addImage(picture(10, 20));
		assert.equal(r.find('betternotebook-image-wrapper').length, 1);
		r.undo();
		assert.equal(r.page.images.length, 0);
		assert.equal(r.find('betternotebook-image-wrapper').length, 0);
		r.redo();
		assert.deepEqual(place(r), [10, 20]);
	});
	it('the ✕ on the picture deletes just this one; undo brings it back in its place', () => {
		const r = page([picture(100, 100, 100, 80, { id: 'a' }), picture(300, 100, 100, 80, { id: 'b' }), picture(500, 100, 100, 80, { id: 'c' })]);
		r.click(r.find('betternotebook-image-delete-btn')[1]!);
		assert.deepEqual(r.page.images.map((i) => i.id), ['a', 'c']);
		r.undo();
		assert.deepEqual(r.page.images.map((i) => i.id), ['a', 'b', 'c']);
	});
	it('pressing the ✕ does not begin a drag', () => {
		const r = one();
		r.drag([[195, 105], [250, 200]], { ...MOUSE, on: part(r, 'delete-btn') });
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a deleted picture is no longer painted; after undo it is', () => {
		const r = one({ src: 'data:x' });
		r.click(part(r, 'delete-btn'));
		assert.deepEqual(painted(r), []);
		r.undo();
		assert.deepEqual(painted(r), ['image data:x']);
	});
	it('ink on a deleted picture stays', () => {
		const r = page([picture(100, 100)], {}, [ink([[110, 110], [150, 110]])]);
		r.click(part(r, 'delete-btn'));
		assert.equal(r.strokes.length, 1);
	});
	it('deleting does not delete another picture with the same id', () => {
		const r = page([picture(100, 100, 100, 80, { id: 'x' }), picture(400, 400, 100, 80, { id: 'x' })]);
		r.click(part(r, 'delete-btn'));
		assert.equal(r.page.images.length, 1);
	});
	/** Inserts through the view, like a paste or a picked file. */
	async function insert(w: number, h: number, vaultPath?: string): Promise<{ r: PageRig; registered: string[][] }> {
		const r = page([]);
		const waiting: (() => void)[] = [];
		g.Image = class {
			naturalWidth = w;
			naturalHeight = h;
			onload: (() => void) | null = null;
			dataset = {};
			complete = true;
			set src(_v: string) { waiting.push(() => this.onload?.()); }
		};
		const registered: string[][] = [];
		const self = {
			activePageId: r.page.id, engine: r.engine, pageCanvases: new Map([[r.page.id, r.pc]]),
			imageFiles: { register: (...a: string[]) => void registered.push(a) },
		};
		(DrawingView.prototype as unknown as { insertImageToActivePage(this: unknown, d: string, p?: string): void }).insertImageToActivePage.call(self, 'data:image/svg+xml,x', vaultPath);
		waiting[0]!();
		return { r, registered };
	}
	for (const [name, w, h, want] of [
		['a small picture keeps its size', 120, 60, [120, 60]],
		['a wide photo is fitted to 340 px', 4000, 1000, [340, 85]],
		['a tall photo is fitted by its height', 1000, 4000, [85, 340]],
		['exactly 340 px stays', 340, 340, [340, 340]],
		['a graphic without a size of its own gets 340 px', 0, 0, [340, 340]],
	] as [string, number, number, number[]][]) {
		it(`insert: ${name}, centred at the top of the page`, async () => {
			const { r } = await insert(w, h);
			assert.deepEqual(size(r), want);
			assert.ok(Math.abs(img(r).x + want[0]! / 2 - r.pc.cssWidth / 2) <= 1);
			assert.equal(img(r).y, 100);
			assert.equal(r.steps(), 1);
			assert.deepEqual(shown(), ['Image inserted']);
		});
	}
	it('insert from the vault remembers the file, so no copy is made', async () => {
		const { r, registered } = await insert(100, 100, 'pics/a.svg');
		assert.equal(img(r).vaultPath, 'pics/a.svg');
		assert.deepEqual(registered, [['pics/a.svg', img(r).src]]);
	});
});

describe('pictures: layers', () => {
	const two = () => page([picture(100, 100, 100, 80, { src: 'behind' }), picture(100, 100, 100, 80, { src: 'front', layer: 'front' })], {}, [ink([[100, 100], [200, 100]])]);
	it('ink lies between the pictures behind and in front', () => {
		assert.deepEqual(painted(two()), ['image behind', 'ink', 'image front']);
	});
	it('bringing a picture to the front covers the ink at once, undo uncovers it', () => {
		const r = page([picture(100, 100, 100, 80, { src: 'a' })], {}, [ink([[100, 100], [200, 100]])]);
		r.contextMenu([150, 140]);
		menu()!.pick(FRONT);
		assert.deepEqual(painted(r), ['ink', 'image a']);
		r.undo();
		assert.deepEqual(painted(r), ['image a', 'ink']);
	});
	it('ink written later on a locked front picture still lies under it', () => {
		const r = page([picture(100, 100, 100, 80, { src: 'a', layer: 'front', isLocked: true })]);
		r.drag([[110, 120], [190, 120]]);
		assert.deepEqual(painted(r), ['ink', 'image a']);
	});
	it('a front picture covers new ink as soon as the pen lifts, without any other redraw', () => {
		const r = page([picture(100, 100, 100, 80, { src: 'a', layer: 'front', isLocked: true })]);
		r.win.frame();
		r.canvas.calls.length = 0;
		r.drag([[110, 120], [190, 120]]);
		r.win.frame();
		const ops = r.canvas.calls.map((c) => c.op);
		assert.ok(ops.includes('setLineDash'), 'the ink was painted');
		assert.ok(ops.lastIndexOf('drawImage') > ops.lastIndexOf('setLineDash'));
	});
	it('several pictures keep their own order within a layer', () => {
		const names = ['a', 'b', 'c', 'd'];
		const r = page(names.map((src, i) => picture(100, 100, 100, 80, { src, ...(i % 2 ? { layer: 'front' as const } : {}) })));
		assert.deepEqual(painted(r), ['image a', 'image c', 'image b', 'image d']);
	});
	it('an unknown layer (newer or damaged notebook) counts as behind', () => {
		const { behind, front } = splitImageLayers([{ layer: 'top' as never }, { layer: '__proto__' as never }, {}]);
		assert.deepEqual([behind.length, front.length], [3, 0]);
	});
	it('splitting does not change the list of the page', () => {
		const list = [picture(0, 0, 1, 1, { layer: 'front' }), picture(0, 0)];
		const copy = list.slice();
		splitImageLayers(list);
		assert.deepEqual(list, copy);
	});
	it('a front picture that only touches an area does not cover it', () => {
		const p = [picture(100, 100, 100, 80, { layer: 'front' })];
		assert.equal(frontImageOverlaps({ minX: 200, minY: 100, maxX: 300, maxY: 200 }, p), false);
		assert.equal(frontImageOverlaps({ minX: 199, minY: 100, maxX: 300, maxY: 200 }, p), true);
	});
	it('a turned picture is painted turned about its middle, at its own size', () => {
		const calls: unknown[][] = [];
		const log = (n: string) => (...a: unknown[]) => void calls.push([n, ...a]);
		drawPlacedImage({ save: log('save'), restore: log('restore'), translate: log('translate'), rotate: log('rotate'), drawImage: log('draw') }, 'x', picture(100, 100, 100, 80, { rotation: 0.5 }));
		assert.deepEqual(calls, [['save'], ['translate', 150, 140], ['rotate', 0.5], ['draw', 'x', -50, -40, 100, 80], ['restore']]);
	});
	it('a picture that is not loaded yet is left out instead of breaking the page', () => {
		const r = page([], {}, [ink([[100, 100], [200, 100]])]);
		g.Image = class { dataset = {}; complete = false; naturalWidth = 0; src = ''; };
		r.pc.addImage(picture(100, 100));
		assert.deepEqual(painted(r), ['ink']);
	});
	it('a picture that finishes loading later is painted then', () => {
		const r = page([]);
		const made: { complete: boolean; naturalWidth: number; onload?: () => void }[] = [];
		g.Image = class { dataset = {}; complete = false; naturalWidth = 0; src = ''; constructor() { made.push(this); } };
		r.pc.addImage(picture(100, 100));
		r.win.frame();
		r.canvas.calls.length = 0;
		Object.assign(made[0]!, { complete: true, naturalWidth: 10 });
		made[0]!.onload!();
		r.win.frame();
		assert.equal(r.canvas.calls.filter((c) => c.op === 'drawImage').length, 1);
	});
});

describe('pictures: cropping', () => {
	interface CropDialog { contentEl: RigElement; imgEl: RigElement & { naturalWidth: number; naturalHeight: number; onload(): void }; onOpen(): void; closed?: boolean }
	/** Opens the crop dialog of a picture with a real size of 1000 x 800 and gives its parts. */
	function crop(r: PageRig, natural: XY = [1000, 800], open: () => unknown = () => r.click(part(r, 'crop-btn'))) {
		(r.win as unknown as { app: object }).app = {};
		const proto = Modal.prototype as unknown as { open(): void; close(): void };
		const { open: oldOpen, close: oldClose } = proto;
		let dialog: CropDialog | null = null;
		proto.open = function (this: CropDialog) { dialog = this; };
		proto.close = function (this: CropDialog) { this.closed = true; };
		(RigElement.prototype as unknown as { toDataURL(): string }).toDataURL = function (this: RigElement) { return `data:image/png;base64,cut${this.width}x${this.height}`; };
		open();
		proto.open = oldOpen;
		assert.ok(dialog, 'the dialog opened');
		const d = dialog as CropDialog;
		d.contentEl = new RigElement();
		d.onOpen();
		d.imgEl.naturalWidth = natural[0];
		d.imgEl.naturalHeight = natural[1];
		d.imgEl.onload();
		const buttonOf = (text: string) => d.contentEl.querySelectorAll('button').find((b) => b.textContent === text);
		const frame = d.contentEl.findAll('betternotebook-crop-box')[0]!;
		return {
			d, frame, buttonOf,
			box: () => ['left', 'top', 'width', 'height'].map((k) => parseFloat(frame.style[k]!)),
			pull: (what: string | null, by: XY) => {
				const on = what ? frame.children.find((c) => c.attrs.get('data-handle') === what)! as RigElement : frame;
				r.drag([[0, 0], by], { ...MOUSE, on });
			},
			apply: () => { r.click(buttonOf('Crop & apply')!); proto.close = oldClose; },
			cancel: () => { r.click(buttonOf('Cancel')!); proto.close = oldClose; },
			restore: () => { r.click(buttonOf('Restore original')!); proto.close = oldClose; },
		};
	}
	// 1000 x 800 is shown at 450 x 360; the frame begins 5 % inside: 23, 18, 404, 324
	it('the dialog shows the whole picture fitted, with a frame a little inside', () => {
		const c = crop(one());
		assert.deepEqual([c.d.imgEl.style.width, c.d.imgEl.style.height], ['450px', '360px']);
		assert.deepEqual(c.box(), [23, 18, 404, 324]);
	});
	it('a small picture is not blown up in the dialog', () => {
		const c = crop(one(), [200, 100]);
		assert.equal(c.d.imgEl.style.width, '200px');
	});
	for (const [handle, by, want] of [
		['se', [-104, -124], [23, 18, 300, 200]],
		['nw', [100, 60], [123, 78, 304, 264]],
		['ne', [-100, 60], [23, 78, 304, 264]],
		['sw', [100, -60], [123, 18, 304, 264]],
		['se', [900, 900], [23, 18, 427, 342]],
		['nw', [-900, -900], [0, 0, 427, 342]],
		['se', [-900, -900], [23, 18, 25, 25]],
		['nw', [900, 900], [402, 317, 25, 25]],
	] as [string, XY, number[]][]) {
		it(`corner ${handle} pulled by ${by.join('/')} px gives the frame ${want.join('/')}`, () => {
			const c = crop(one());
			c.pull(handle, by);
			assert.deepEqual(c.box(), want);
		});
	}
	it('the frame can be moved, but not out of the picture', () => {
		const c = crop(one());
		c.pull(null, [10, 5]);
		assert.deepEqual(c.box(), [33, 23, 404, 324]);
		c.pull(null, [900, 900]);
		assert.deepEqual(c.box(), [46, 36, 404, 324]);
		c.pull(null, [-900, -900]);
		assert.deepEqual(c.box(), [0, 0, 404, 324]);
	});
	it('apply: the cut-out in full resolution replaces the picture, same width, right height, one step', () => {
		const r = one();
		const c = crop(r);
		c.pull('se', [-104, -124]);
		c.apply();
		// 300 x 200 of the shown 450 x 360 is 667 x 444 of the real picture
		assert.equal(img(r).src, 'data:image/png;base64,cut667x444');
		assert.deepEqual(size(r), [100, 67]);
		assert.deepEqual(place(r), [100, 100]);
		assert.equal(c.d.closed, true);
		assert.equal(r.steps(), 1);
	});
	it('the first crop keeps the original and its file; the cut-out has no file yet', () => {
		const r = one({ src: 'data:orig', vaultPath: 'a.png' });
		crop(r).apply();
		const { originalSrc, originalVaultPath, vaultPath } = img(r);
		assert.deepEqual({ originalSrc, originalVaultPath, vaultPath }, { originalSrc: 'data:orig', originalVaultPath: 'a.png', vaultPath: undefined });
	});
	it('a second crop starts from the original again and keeps it', () => {
		const r = one({ src: 'data:orig', vaultPath: 'a.png' });
		crop(r).apply();
		const c = crop(r);
		assert.equal(c.d.imgEl.attrs.get('src'), 'data:orig');
		c.pull('se', [-104, -124]);
		c.apply();
		assert.equal(img(r).originalSrc, 'data:orig');
		assert.equal(img(r).originalVaultPath, 'a.png');
	});
	it('"Restore original" is offered only after a crop, and brings picture and file back', () => {
		const r = one({ src: 'data:orig', vaultPath: 'a.png' });
		assert.equal(crop(r).buttonOf('Restore original'), undefined);
		crop(r).apply();
		const c = crop(r);
		let original: { onload?: () => void } | null = null;
		g.Image = class { naturalWidth = 1000; naturalHeight = 800; dataset = {}; complete = true; src = ''; constructor() { original ??= this as never; } };
		c.restore();
		original!.onload!();
		assert.equal(img(r).src, 'data:orig');
		assert.equal(img(r).vaultPath, 'a.png');
		assert.deepEqual(size(r), [100, 80]);
	});
	it('cancel changes nothing', () => {
		const r = one();
		const before = JSON.stringify(img(r));
		const c = crop(r);
		c.pull('se', [-104, -124]);
		c.cancel();
		assert.equal(JSON.stringify(img(r)), before);
		assert.equal(r.steps(), 0);
	});
	it('undo brings the uncropped picture back, and it is painted again', () => {
		const r = one({ src: 'data:orig' });
		crop(r).apply();
		assert.match(painted(r)[0]!, /cut/);
		r.undo();
		assert.deepEqual(painted(r), ['image data:orig']);
		assert.equal(img(r).originalSrc, undefined);
	});
	it('a turned picture keeps its angle and its own top left corner', () => {
		const r = one({ rotation: 0.7 });
		const corner = imageCorners(img(r))[0]!;
		const c = crop(r);
		c.pull('se', [-104, -124]);
		c.apply();
		assert.equal(img(r).rotation, 0.7);
		const after = imageCorners(img(r))[0]!;
		close(after.x, corner.x);
		close(after.y, corner.y);
	});
	it('layer, lock and place are kept when cropping from the bar of a locked picture', () => {
		const r = one({ isLocked: true, layer: 'front' });
		hold(r);
		crop(r, [1000, 800], () => barPress(r, CROP)).apply();
		assert.equal(img(r).isLocked, true);
		assert.equal(img(r).layer, 'front');
		assert.match(img(r).src, /cut/);
	});
	it('a picture deleted while the dialog is open does not come back', () => {
		const r = one();
		const c = crop(r);
		r.undo();
		r.click(part(r, 'delete-btn'));
		c.apply();
		assert.equal(r.page.images.length, 0);
	});
	it('a picture that could not be loaded is not cut to nothing', () => {
		const r = one();
		const c = crop(r);
		Object.assign(c.d, { imgDisplayWidth: 0, imgDisplayHeight: 0 });
		const before = img(r);
		c.apply();
		assert.equal(img(r), before);
	});
});

describe('pictures: with other tools', () => {
	for (const tool of ['pen', 'highlighter', 'shape', 'eraser'] as const) {
		it(`with the ${tool} a free picture is moved, not written on`, () => {
			const r = one({}, { tool });
			r.drag([[150, 140], [190, 160]]);
			assert.deepEqual(place(r), [140, 120]);
			assert.equal(r.strokes.length, 0);
			assert.equal(r.steps(), 1);
		});
	}
	it('a stroke that begins beside a picture may cross it', () => {
		const r = one();
		r.drag([[50, 140], [250, 140]]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(place(r), [100, 100]);
	});
	it('a duplicated page has its own pictures: moving one leaves the other', () => {
		const r = one();
		const copy = r.engine.duplicatePage(r.page.id)!;
		r.drag([[150, 140], [190, 160]], MOUSE);
		assert.equal(copy.images[0]!.x, 100);
	});
	it('a closed page removes everything it put in the window', () => {
		const r = one();
		hold(r);
		r.drag([[150, 72], [300, 140]], { on: r.find('betternotebook-rotate-handle')[0]! });
		r.destroy();
		assert.equal(r.win.listenerCount(), 0);
	});
});

describe('picture geometry', () => {
	it('a point beside a turned picture, but inside its outer box, is not on it', () => {
		const p = picture(100, 100, 200, 20, { rotation: Math.PI / 4 });
		const b = imageBounds(p);
		assert.equal(pointInImage(p, b.maxX - 5, b.minY + 5), false);
		assert.equal(pointInImage(p, 200, 110), true);
	});
	it('the edge of a picture belongs to it', () => {
		const p = picture(100, 100);
		for (const [x, y] of [[100, 100], [200, 180], [200, 100]] as XY[]) assert.ok(pointInImage(p, x, y));
		assert.equal(pointInImage(p, 200.5, 140), false);
	});
	it('a full turn in small steps ends where it began', () => {
		const p = picture(100, 100);
		for (let i = 0; i < 360; i++) rotateImageAbout(p, { x: 400, y: 300 }, Math.PI / 180);
		close(p.x, 100);
		close(p.y, 100);
		close(p.rotation ?? 0, 0);
	});
	it('growing a turned picture and shrinking it again gives the same place', () => {
		const p = picture(100, 100, 100, 80, { rotation: 1 });
		resizeImageKeepingCorner(p, 300, 240);
		resizeImageKeepingCorner(p, 100, 80);
		close(p.x, 100);
		close(p.y, 100);
	});
	it('impossible proportions never give an endless or empty size', () => {
		for (const a of [NaN, Infinity, -Infinity, 0, -1]) {
			const s = imageSizeForWidth(100, a);
			assert.ok(s.width >= 50 && s.width < 1e4 && s.height >= 30 && s.height < 1e4, String(a));
		}
	});
});

describe('pictures: stored as files in the vault', () => {
	interface Fake { app: App; files: Map<string, ArrayBuffer>; asked: string[]; fail: Set<string>; moved: Map<string, string>; reads: string[] }
	function vault(): Fake {
		const files = new Map<string, ArrayBuffer>();
		const asked: string[] = [];
		const reads: string[] = [];
		const fail = new Set<string>();
		const moved = new Map<string, string>();
		const fileAt = (path: string | undefined) => {
			if (!path || !files.has(path)) return null;
			const f = new TFile();
			f.path = path;
			f.extension = path.split('.').pop()!;
			return f;
		};
		const app = {
			vault: {
				getAbstractFileByPath: fileAt,
				createBinary: async (p: string, data: ArrayBuffer) => {
					if (fail.has('write')) throw new Error('disk full');
					files.set(p, data);
				},
				readBinary: async (f: TFile) => {
					reads.push(f.path);
					if (fail.has(f.path)) throw new Error('unreadable');
					return files.get(f.path)!;
				},
			},
			fileManager: { getAvailablePathForAttachment: async (name: string) => { asked.push(name); return `att/${name}`; } },
			metadataCache: { getFirstLinkpathDest: (name: string) => fileAt(moved.get(name)) },
		} as unknown as App;
		return { app, files, asked, fail, moved, reads };
	}
	const doc = (images: PageImage[], over: object = {}) => ({ pages: [{ id: 'p1', images, ...over }] }) as unknown as NotebookDocument;
	const pic = (over: Partial<PageImage>): PageImage => picture(0, 0, 10, 10, { src: PNG, ...over });
	const saved = (d: NotebookDocument, f: ImageFiles) => (JSON.parse(JSON.stringify(d, f.replacer())) as NotebookDocument).pages[0]!.images;
	/** A browser that loads pictures of a given size at once; URLs are counted. */
	function browser(w = 10, h = 10): { live: Set<string> } {
		pageRig();
		const live = new Set<string>();
		let n = 0;
		(URL as unknown as G).createObjectURL = () => { const u = `blob:${++n}`; live.add(u); return u; };
		(URL as unknown as G).revokeObjectURL = (u: string) => void live.delete(u);
		g.Image = class { naturalWidth = w; naturalHeight = h; onload: (() => void) | null = null; set src(_v: string) { queueMicrotask(() => this.onload?.()); } };
		return { live };
	}
	for (const [mime, ext] of [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/svg+xml', 'svg'], ['image/bmp', 'bmp'], ['image/avif', 'avif']] as const) {
		it(`a ${mime} is written as .${ext}`, async () => {
			const v = vault();
			const d = doc([pic({ src: `data:${mime};base64,AQID` })]);
			assert.equal(await new ImageFiles(v.app).externalize(d, 'A.bnp', 'Notes'), true);
			assert.match(d.pages[0]!.images[0]!.vaultPath!, new RegExp(`^att/Notes-\\w+\\.${ext}$`));
			assert.deepEqual([...new Uint8Array([...v.files.values()][0]!)], [1, 2, 3]);
		});
	}
	it('an SVG that is written as text is stored as that text', async () => {
		const v = vault();
		await new ImageFiles(v.app).externalize(doc([pic({ src: `data:image/svg+xml,${encodeURIComponent('<svg>ä</svg>')}` })]), 'A.bnp', 'A');
		assert.equal(new TextDecoder().decode([...v.files.values()][0]!), '<svg>ä</svg>');
	});
	it('two pictures get two files, the same picture twice only one', async () => {
		const v = vault();
		const other = 'data:image/png;base64,AQID';
		const d = doc([pic({}), pic({ src: other }), pic({})]);
		await new ImageFiles(v.app).externalize(d, 'A.bnp', 'A');
		assert.equal(v.files.size, 2);
		const [a, b, c] = d.pages[0]!.images;
		assert.equal(a!.vaultPath, c!.vaultPath);
		assert.notEqual(a!.vaultPath, b!.vaultPath);
	});
	it('two saves at the same time write each picture once', async () => {
		const v = vault();
		const f = new ImageFiles(v.app);
		const d = doc([pic({})]);
		assert.deepEqual(await Promise.all([f.externalize(d, 'A.bnp', 'A'), f.externalize(d, 'A.bnp', 'A')]), [true, false]);
		assert.equal(v.files.size, 1);
	});
	it('a file deleted by the user is written again from the data still in memory', async () => {
		const v = vault();
		const f = new ImageFiles(v.app);
		const d = doc([pic({})]);
		await f.externalize(d, 'A.bnp', 'A');
		v.files.clear();
		await f.externalize(doc([pic({})]), 'A.bnp', 'A');
		assert.equal(v.files.size, 1);
	});
	it('when the disk is full the picture stays in the notebook, and a later save tries again', async () => {
		const v = vault();
		const f = new ImageFiles(v.app);
		const d = doc([pic({})]);
		v.fail.add('write');
		const error = console.error;
		console.error = () => {};
		assert.equal(await f.externalize(d, 'A.bnp', 'A'), false);
		console.error = error;
		assert.equal(saved(d, f)[0]!.src, PNG);
		v.fail.clear();
		assert.equal(await f.externalize(d, 'A.bnp', 'A'), true);
		assert.equal(saved(d, f)[0]!.src, undefined);
	});
	it('a blob URL is never saved when there is a file, and is kept out of nothing else', () => {
		const f = new ImageFiles(vault().app);
		const out = saved(doc([pic({ src: 'blob:1', vaultPath: 'a.png' }), pic({ src: 'https://x/y', vaultPath: undefined })]), f);
		assert.equal(out[0]!.src, undefined);
		assert.equal(out[0]!.vaultPath, 'a.png');
		assert.equal(out[1]!.src, 'https://x/y');
	});
	it('only "src" and "originalSrc" of pictures are left out when saving, nothing else in the notebook', () => {
		const f = new ImageFiles(vault().app);
		f.register('a.png', PNG);
		const d = { src: PNG, note: PNG, pages: [{ images: [pic({ vaultPath: 'a.png' })], src: PNG }] };
		const out = JSON.parse(JSON.stringify(d, f.replacer())) as typeof d;
		assert.equal(out.src, PNG);
		assert.equal(out.note, PNG);
		assert.equal(out.pages[0]!.src, PNG);
		assert.equal(out.pages[0]!.images[0]!.src, undefined);
	});
	it('loading fills in the picture and tells which page to redraw', async () => {
		browser();
		const v = vault();
		v.files.set('a.png', new ArrayBuffer(3));
		const d = doc([pic({ src: '', vaultPath: 'a.png' })]);
		assert.deepEqual([...(await new ImageFiles(v.app).loadDocument(d, 'A.bnp'))], ['p1']);
		assert.match(d.pages[0]!.images[0]!.src, /^blob:/);
	});
	it('a page whose pictures are all there is not redrawn', async () => {
		const v = vault();
		assert.equal((await new ImageFiles(v.app).loadDocument(doc([pic({ vaultPath: 'a.png' })]), 'A.bnp')).size, 0);
		assert.deepEqual(v.reads, []);
	});
	it('a file that was moved in the vault is found by its name, and the new path is kept', async () => {
		browser();
		const v = vault();
		v.files.set('new/place/a.png', new ArrayBuffer(3));
		v.moved.set('a.png', 'new/place/a.png');
		const d = doc([pic({ src: '', vaultPath: 'old/a.png' })]);
		await new ImageFiles(v.app).loadDocument(d, 'A.bnp');
		assert.equal(d.pages[0]!.images[0]!.vaultPath, 'new/place/a.png');
	});
	it('a missing or unreadable file leaves the reference in place and the other pictures load', async () => {
		browser();
		const v = vault();
		v.files.set('bad.png', new ArrayBuffer(1));
		v.files.set('good.png', new ArrayBuffer(1));
		v.fail.add('bad.png');
		const d = doc([pic({ src: '', vaultPath: 'gone.png' }), pic({ src: '', vaultPath: 'bad.png' }), pic({ src: '', vaultPath: 'good.png' })]);
		const error = console.error;
		console.error = () => {};
		const f = new ImageFiles(v.app);
		await f.loadDocument(d, 'A.bnp');
		console.error = error;
		const out = saved(d, f);
		assert.deepEqual(out.map((i) => i.vaultPath), ['gone.png', 'bad.png', 'good.png']);
		assert.match(d.pages[0]!.images[2]!.src, /^blob:/);
	});
	it('the uncropped original is loaded too, so it can be restored after reopening', async () => {
		browser();
		const v = vault();
		v.files.set('cut.png', new ArrayBuffer(1));
		v.files.set('orig.png', new ArrayBuffer(1));
		const d = doc([pic({ src: '', vaultPath: 'cut.png', originalVaultPath: 'orig.png' })]);
		await new ImageFiles(v.app).loadDocument(d, 'A.bnp');
		const i = d.pages[0]!.images[0]!;
		assert.match(i.originalSrc!, /^blob:/);
		assert.notEqual(i.originalSrc, i.src);
	});
	it('the same file on many pages is read once', async () => {
		browser();
		const v = vault();
		v.files.set('a.png', new ArrayBuffer(3));
		await new ImageFiles(v.app).loadDocument(doc(Array.from({ length: 20 }, () => pic({ src: '', vaultPath: 'a.png' }))), 'A.bnp');
		assert.deepEqual(v.reads, ['a.png']);
	});
	it('closing the notebook frees every picture URL', async () => {
		const { live } = browser();
		const v = vault();
		v.files.set('a.png', new ArrayBuffer(3));
		v.files.set('b.png', new ArrayBuffer(3));
		const f = new ImageFiles(v.app);
		await f.loadDocument(doc([pic({ src: '', vaultPath: 'a.png' }), pic({ src: '', vaultPath: 'b.png' })]), 'A.bnp');
		assert.equal(live.size, 2);
		f.dispose();
		assert.equal(live.size, 0);
	});
	it('a photo larger than 1600 px is shown smaller, at its proportions; its large copy is freed', async () => {
		const { live } = browser(4000, 1000);
		const made: RigElement[] = [];
		const create = g.createEl as (t: string) => RigElement;
		g.createEl = (t: string) => { const e = create(t); made.push(e); return e; };
		const sizes: number[][] = [];
		(RigElement.prototype as unknown as { toDataURL(t: string): string }).toDataURL = function (this: RigElement, t) { sizes.push([this.width, this.height]); return `data:${t};base64,small`; };
		const v = vault();
		v.files.set('a.jpg', new ArrayBuffer(3));
		const d = doc([pic({ src: '', vaultPath: 'a.jpg' })]);
		await new ImageFiles(v.app).loadDocument(d, 'A.bnp');
		assert.deepEqual(sizes, [[MAX_IMAGE_SIDE, 400]]);
		assert.equal(d.pages[0]!.images[0]!.src, 'data:image/jpeg;base64,small');
		assert.equal(live.size, 0);
		assert.deepEqual([made[0]!.width, made[0]!.height], [0, 0], 'the helper canvas gives its memory back');
	});
	it('a small photo, an SVG and a picture of unknown size are not converted', () => {
		browser();
		const el = (w: number, h: number) => ({ naturalWidth: w, naturalHeight: h }) as HTMLImageElement;
		assert.equal(downscaleImage(el(1600, 900), PNG), PNG);
		assert.equal(downscaleImage(el(9000, 9000), 'data:image/svg+xml,x'), 'data:image/svg+xml,x');
		assert.equal(downscaleImage(el(0, 0), PNG), PNG);
	});
	it('a large PNG stays a PNG (transparency); when the smaller one takes more space, the original is kept', () => {
		browser();
		const el = { naturalWidth: 3200, naturalHeight: 10 } as HTMLImageElement;
		const long = `data:image/png;base64,${'A'.repeat(500)}`;
		(RigElement.prototype as unknown as { toDataURL(t: string): string }).toDataURL = (t) => `data:${t};base64,${'B'.repeat(100)}`;
		assert.match(downscaleImage(el, long), /^data:image\/png;base64,B/);
		assert.equal(downscaleImage(el, PNG), PNG);
	});
	it('the kind of a file is told by its ending, in any case; unknown endings count as PNG', () => {
		assert.deepEqual(['JPG', 'jpeg', 'Svg', 'xyz', ''].map(mimeForExtension), ['image/jpeg', 'image/jpeg', 'image/svg+xml', 'image/png', 'image/png']);
	});

	// ---- Crafted notebooks ----
	for (const [name, base] of [
		['a path upwards', '../../../.obsidian/plugins/evil'],
		['a Windows path', '..\\..\\evil'],
		['a drive', 'C:\\Windows\\x'],
		['an absolute path', '/etc/passwd'],
		['link characters', 'a#b^c[[d]]|e'],
		['only bad characters', '<>:"?*'],
	] as const) {
		it(`the notebook name cannot lead a picture out of the attachment folder: ${name}`, async () => {
			const v = vault();
			await new ImageFiles(v.app).externalize(doc([pic({})]), 'A.bnp', base);
			assert.equal(v.asked.length, 1);
			assert.doesNotMatch(v.asked[0]!, /[\\/:*?"<>|#^[\]]/);
			assert.match(v.asked[0]!, /\.png$/);
		});
	}
	it('data of a kind that is no picture is never written into the vault', async () => {
		const v = vault();
		const f = new ImageFiles(v.app);
		const d = doc(['data:text/html,<script>1</script>', 'data:application/javascript;base64,AAAA', 'data:', 'data:image/png', 'data:image/../../x.js;base64,AAAA', 'data:IMAGE/x-exe,1'].map((src) => pic({ src })));
		assert.equal(await f.externalize(d, 'A.bnp', 'A'), false);
		assert.deepEqual(v.asked, []);
	});
	it('a kind named like a built-in property is no picture either', async () => {
		const v = vault();
		await new ImageFiles(v.app).externalize(doc(['data:constructor,1', 'data:__proto__,1', 'data:toString,1'].map((src) => pic({ src }))), 'A.bnp', 'A');
		assert.deepEqual(v.asked, []);
	});
	it('one picture with damaged data does not keep the others from being stored', async () => {
		const v = vault();
		const d = doc([pic({ src: 'data:image/svg+xml,%' }), pic({})]);
		await new ImageFiles(v.app).externalize(d, 'A.bnp', 'A').catch(() => undefined);
		assert.equal(v.files.size, 1);
	});
	it('a crafted path is only looked up inside the vault: nothing else is read', async () => {
		browser();
		const v = vault();
		const paths = ['../../etc/passwd', '/etc/passwd', 'file:///etc/passwd', 'https://evil.example/x.png', '__proto__', ''];
		const d = doc(paths.map((vaultPath) => pic({ src: '', vaultPath })));
		assert.equal((await new ImageFiles(v.app).loadDocument(d, 'A.bnp')).size, 0);
		assert.deepEqual(v.reads, []);
		assert.ok(d.pages[0]!.images.every((i) => i.src === ''));
	});
	it('a page without a picture list does not stop loading or saving', async () => {
		const v = vault();
		const d = { pages: [{ id: 'x' }] } as unknown as NotebookDocument;
		const f = new ImageFiles(v.app);
		assert.equal((await f.loadDocument(d, 'A.bnp')).size, 0);
		assert.equal(await f.externalize(d, 'A.bnp', 'A'), false);
	});
});

describe('pictures: damaged and hostile notebooks', () => {
	const open = (images: unknown) => NotebookEngine.deserialize(JSON.stringify({ pages: [{ id: 'p', images }] })).pages[0]!;

	it('a picture without data opens as an empty place, not as an error', () => {
		assert.deepEqual(open([{ id: 'a' }, { id: 'b', src: 5 }, { id: 'c', src: null }]).images.map((i) => i.src), ['', '', '']);
	});
	it('an empty entry in the picture list does not keep the notebook from opening', () => {
		assert.doesNotThrow(() => open([null, { id: 'a', src: '' }]));
	});
	it('a picture list that is no list does not keep the notebook from opening', () => {
		for (const bad of [{}, 7, true]) assert.doesNotThrow(() => open(bad));
	});
	for (const [name, v] of [['NaN', NaN], ['Infinity', Infinity], ['1e308', 1e308], ['a negative size', -500]] as const) {
		it(`a picture with ${name} as its numbers does not stop the rest of the page from being drawn`, () => {
			const r = page([picture(v, v, v, v, { src: 'bad' }), picture(100, 100, 100, 80, { src: 'good' })], {}, [ink([[100, 100], [200, 100]])]);
			const order = painted(r);
			assert.ok(order.includes('image good') && order.includes('ink'));
			hold(r);
			assert.ok(barOpen(r), 'the good picture can still be used');
			r.drag([[150, 140], [170, 140]], { ...MOUSE, on: wrapper(r, 1) });
			assert.equal(img(r, 1).x, 120);
		});
	}
	it('an id with quotes and markup is only ever text', () => {
		const id = '"]<img src=x onerror=alert(1)>';
		const r = one({ id });
		assert.equal(wrapper(r).attrs.get('data-image-id'), id);
		hold(r);
		barPress(r, LOCK);
		assert.equal(img(r).isLocked, true);
		assert.ok(r.pageEl.querySelectorAll('*').every((e) => e.tag !== 'img' && !e.textContent.includes('onerror')));
	});
	it('a picture address in a crafted notebook is not fetched from the internet', () => {
		const r = page([]);
		const asked: string[] = [];
		g.Image = class { dataset = {}; complete = false; naturalWidth = 0; set src(v: string) { asked.push(v); } };
		const { images } = open([{ id: 'a', src: 'https://evil.example/track.png', x: 100, y: 100, width: 50, height: 50 }]);
		if (images[0]) r.pc.addImage(images[0]);
		r.pc.redrawAll();
		r.win.frame();
		assert.deepEqual(asked, []);
	});
	it('the page asks for no address outside the device, however it is written, but still for vault files', () => {
		const asked: string[] = [];
		const outside = ['https://evil.example/a.png', ' https://evil.example/a.png', '//evil.example/a.png', '\\\\evil.example\\a.png', 'ht\ntps://evil.example/a.png', 'http://localhost/other', 'file:///etc/passwd'];
		const inside = ['data:image/png;base64,AAAA', 'blob:app://obsidian.md/1', 'app://x/pic.png', 'capacitor://localhost/_capacitor_file_/a.png', 'http://localhost/_capacitor_file_/a.png'];
		const draw = (list: string[]) => {
			asked.length = 0;
			const r = page([]);
			g.Image = class { dataset = {}; complete = false; naturalWidth = 0; set src(v: string) { asked.push(v); } };
			for (const src of list) r.pc.addImage(picture(100, 100, 50, 50, { src }));
			r.pc.redrawAll();
			r.win.frame();
			return asked.slice();
		};
		assert.deepEqual(draw(outside), []);
		assert.deepEqual([...new Set(draw(inside))].sort(), inside.slice().sort());
	});
	it('2000 pictures on one page are shown and one of them moves without a freeze', () => {
		const r = page(Array.from({ length: 2000 }, (_, i) => picture(i % 700, i % 1000, 20, 20)));
		const start = process.hrtime.bigint();
		r.drag([[1500 % 700 + 5, 1500 % 1000 + 5], [300, 300]], { ...MOUSE, on: wrapper(r, 1500) });
		assert.deepEqual(place(r, 1500), [1500 % 700 + 195, 1500 % 1000 - 205]);
		assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 3000);
	});
	it('keys named __proto__ in a picture survive a copy without touching other objects', () => {
		const evil = JSON.parse('{"id":"a","src":"","x":1,"y":1,"width":60,"height":60,"__proto__":{"polluted":1}}') as PageImage;
		const r = page([evil]);
		r.drag([[30, 30], [60, 60]], { ...MOUSE, on: wrapper(r) });
		assert.equal(({} as { polluted?: number }).polluted, undefined);
		assert.deepEqual(place(r), [31, 31]);
	});
});
