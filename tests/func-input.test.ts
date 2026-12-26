/**
 * Pointer input as a person meets it: pen, finger and mouse on a real page, with the view's zoom
 * controller and the radial menu attached like in Obsidian.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Menu, Notice } from './mocks/obsidian';
import { Device, PageRig, RigElement, RigEvent, RigOptions, XY, dispatch, ink, pageRig, picture, rectShape } from './helpers/page-rig';
import { ZoomController } from '../src/ui/zoom-controller';
import { RadialMenu, RadialToolItem } from '../src/ui/radial-menu';
import { resetPenActivity } from '../src/engine/palm-rejection';
import { LassoManager } from '../src/engine/lasso-manager';
import { LongPress } from '../src/engine/long-press';
import { watchTouchEnds } from '../src/engine/touch-ends';
import { mouseRightClick } from '../src/engine/mouse-buttons';
import type { DrawingTool, NotebookPage, PenButtonAction, StrokeStyle } from '../src/types';

const realDateNow = Date.now;
const FINGER = { device: 'touch' as const };
const MOUSE = { device: 'mouse' as const, id: 9 };
const RIGHT = { device: 'mouse' as const, id: 9, button: 2, buttons: 2 };
const finger = (id: number) => ({ device: 'touch' as const, id });
const BARREL = { button: 2, buttons: 2 };
const TIP_WITH_BARREL = { button: 0, buttons: 3 };
const ERASER_END = { button: 5, buttons: 32 };

/** The page's content without generated ids. */
const drawn = (r: PageRig) => r.strokes.map((s) => s.style.tool);
const ends = (r: PageRig, i = 0): XY[] => {
	const p = r.strokes[i]!.points;
	return [[p[0]!.x, p[0]!.y], [p.at(-1)!.x, p.at(-1)!.y]];
};
const toolOf = (r: PageRig) => (r.pc as unknown as { currentStyle: StrokeStyle }).currentStyle;
const lineAt = (y: number, id: string) => ink([[100, y], [300, y]], { id });

beforeEach(() => {
	resetPenActivity();
	Menu.last = null;
	Notice.shown.length = 0;
});
afterEach(() => {
	Date.now = realDateNow;
});

/** A page inside its scroll area, with the zoom controller that tells hands from fingers. */
function view(o: RigOptions = {}) {
	const zc: { it?: ZoomController } = {};
	const r = pageRig({
		...o,
		events: { isTouchIgnored: (id) => zc.it!.isTouchIgnored(id), isGestureActive: () => zc.it?.isGestureActive() ?? false, ...o.events },
	});
	Date.now = () => r.win.now;
	const scroll = r.pageEl.parent as RigElement;
	Object.assign(scroll, { clientWidth: 800, clientHeight: 1000, scrollLeft: 500, scrollTop: 500 });
	const log = { starts: 0, ends: 0, zooms: [] as number[] };
	zc.it = new ZoomController({
		scrollContainerEl: scroll as unknown as HTMLElement,
		zoomSizerEl: new RigElement() as unknown as HTMLElement,
		zoomContentEl: new RigElement() as unknown as HTMLElement,
		stylusOnlyMode: o.stylusOnly,
		cancelActiveStrokes: () => r.pc.cancelCurrentStroke(),
		onGestureStart: () => void log.starts++,
		onGestureEnd: () => void log.ends++,
		onZoomChanged: (z) => {
			log.zooms.push(z);
			r.pc.setZoom(z);
		},
	});
	zc.it.updateLayout(794);
	const at = scroll as unknown as { scrollLeft: number; scrollTop: number };
	/** A touch with a contact size, which the rig itself does not send. */
	const contact = (p: XY, id: number, size: number, w = size) =>
		dispatch(r.canvas, 'pointerdown', { clientX: p[0], clientY: p[1], pointerId: id, pointerType: 'touch', width: w, height: size });
	return { r, zoom: zc.it, scroll: at, log, contact };
}

const TOOLS: RadialToolItem[] = (['pen', 'highlighter', 'eraser', 'shape', 'lasso'] as const).map((tool) => ({ tool, icon: tool, label: tool }));

/** A page whose radial menu is the real one and really changes the tool. */
function withMenu(o: RigOptions = {}, m: { colors?: string[]; canUndo?: () => boolean; zoom?: boolean } = {}) {
	const got = { tools: [] as DrawingTool[], colors: [] as string[], undo: 0, redo: 0, closed: 0 };
	const box: { menu?: RadialMenu; r?: PageRig } = {};
	const events = {
		onOpenRadialMenu: (clientX: number, clientY: number, pointerId: number | null) => {
			box.menu = new RadialMenu({
				clientX, clientY, pointerId,
				tools: TOOLS,
				activeTool: 'pen',
				colors: m.colors ?? ['#ff0000', '#00ff00', '#0000ff', '#ffff00'],
				activeColor: '#00FF00',
				labels: { undo: 'Undo', redo: 'Redo', close: 'Close' },
				canUndo: m.canUndo ?? (() => true),
				canRedo: () => false,
				onTool: (tool) => { got.tools.push(tool); box.r!.tool(tool); },
				onColor: (hex) => { got.colors.push(hex); box.r!.style({ color: hex }); },
				onUndo: () => void got.undo++,
				onRedo: () => void got.redo++,
				onClose: () => void got.closed++,
			});
			box.menu.open();
		},
	};
	const v = m.zoom ? view({ ...o, events }) : null;
	const r = v?.r ?? pageRig({ ...o, events });
	box.r = r;
	const body = () => {
		let e = r.pageEl as RigElement;
		while (e.parent) e = e.parent as RigElement;
		return e;
	};
	const backdrop = () => body().findAll('betternotebook-radial-backdrop')[0] ?? null;
	return {
		r, got, view: v, backdrop,
		isOpen: () => box.menu?.isOpen() ?? false,
		/** Tap on the open menu (its backdrop covers the window). */
		tap: (p: XY, id = 40) => {
			r.down(p, { ...finger(id), on: backdrop()! });
			r.up(p, { ...finger(id), on: backdrop() ?? r.canvas });
		},
		segments: (cls: string) => backdrop()!.findAll('betternotebook-radial-seg').filter((e) => e.hasClass(cls)),
	};
}

/** Point in the middle of item `i` of `n` on a ring around `c`; the first item is at the top. */
const item = (c: XY, i: number, n: number, ring: 'tool' | 'color'): XY => {
	const a = ((-90 + (i * 360) / n) * Math.PI) / 180;
	const d = ring === 'tool' ? 60 : 109;
	return [c[0] + Math.cos(a) * d, c[1] + Math.sin(a) * d];
};
const MID: XY = [400, 400];
/** Pen, highlighter, eraser, shape, lasso, undo, redo. */
const RING = 7;

describe('every device can use every tool', () => {
	for (const device of ['pen', 'touch', 'mouse'] as Device[]) {
		for (const tool of ['pen', 'highlighter'] as const) {
			it(`${device} draws with the ${tool} from press to release`, () => {
				const r = pageRig({ tool });
				r.drag([[100, 200], [260, 330]], { device });
				assert.deepEqual(drawn(r), [tool]);
				assert.deepEqual(ends(r), [[100, 200], [260, 330]]);
				assert.equal(r.steps(), 1);
			});
		}
		it(`${device} erases what it passes and leaves the rest`, () => {
			const r = pageRig({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a'), lineAt(300, 'b')] } });
			r.drag([[200, 60], [200, 140]], { device });
			assert.deepEqual(r.strokes.map((s) => s.id), ['b']);
			assert.equal(r.steps(), 1);
		});
		it(`${device} selects with the lasso`, () => {
			const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a'), lineAt(300, 'b')] } });
			r.drag([[50, 50], [350, 150]], { device });
			assert.deepEqual(r.lasso.getActiveSelection()?.strokes.map((s) => s.id), ['a']);
			assert.equal(r.steps(), 0);
		});
		it(`${device} lays a strip of study tape`, () => {
			const r = pageRig({ tool: 'tape' });
			r.drag([[100, 200], [300, 200]], { device });
			assert.equal(r.tapes.length, 1);
			assert.equal(r.strokes.length, 0);
		});
	}
	it('only a pen gives pressure-sensitive ink', () => {
		const kinds = (['pen', 'touch', 'mouse'] as Device[]).map((device) => {
			const r = pageRig({ ink: { pressureSensitivity: 2 } });
			r.drag([[100, 100], [200, 100]], { device });
			return r.strokes[0]!.style.pressureSensitivity;
		});
		assert.deepEqual(kinds, [2, undefined, undefined]);
	});
	it('a pen that is only hovering leaves no ink', () => {
		const r = pageRig();
		for (let x = 100; x < 200; x += 10) dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: x, clientY: 100, buttons: 0, pressure: 0 });
		assert.equal(r.strokes.length, 0);
	});
	for (const [name, button, buttons] of [['middle', 1, 4], ['back', 3, 8], ['forward', 4, 16]] as const) {
		it(`the ${name} mouse button neither draws nor opens the radial menu`, () => {
			const r = pageRig();
			r.drag([[100, 100], [200, 100]], { ...MOUSE, button, buttons });
			assert.equal(r.strokes.length, 0);
			assert.equal(r.log.radial.length, 0);
		});
	}
	it('a pen tap leaves a dot where it touched', () => {
		const r = pageRig();
		r.tap([120, 130]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual([r.strokes[0]!.points[0]!.x, r.strokes[0]!.points[0]!.y], [120, 130]);
	});
	it('fast writing keeps the points the browser bundles into one event', () => {
		const r = pageRig();
		r.down([100, 100]);
		const at = (x: number, y: number) => ({ clientX: x, clientY: y, pressure: 0.5, timeStamp: 1 });
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 160, clientY: 100, getCoalescedEvents: () => [at(120, 140), at(140, 60), at(160, 100)] });
		r.up([160, 100]);
		assert.deepEqual(r.strokes[0]!.points.map((p) => [p.x, p.y]), [[100, 100], [120, 140], [140, 60], [160, 100]]);
	});
	it('a fast eraser swipe with a single move event still hits the line in between', () => {
		const r = pageRig({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(300, 'a')] } });
		r.drag([[200, 50], [200, 700]], {}, 1);
		assert.equal(r.strokes.length, 0);
	});
	it('the page finds the point under the pen when it is shown at another size', () => {
		const r = pageRig();
		r.canvas.getBoundingClientRect = () => ({ left: 50, top: 20, width: r.pc.cssWidth * 2, height: r.pc.cssHeight * 2 }) as never;
		r.drag([[250, 220], [450, 420]]);
		assert.deepEqual(ends(r), [[100, 100], [200, 200]]);
	});
});

describe('stylus-only mode', () => {
	for (const tool of ['pen', 'highlighter', 'shape', 'tape'] as const) {
		it(`a finger with the ${tool} leaves nothing on the page`, () => {
			const r = pageRig({ tool, stylusOnly: true });
			r.drag([[100, 100], [300, 220]], FINGER);
			assert.equal(r.strokes.length + r.tapes.length, 0);
			assert.equal(r.log.changed, 0);
		});
	}
	it('a finger does not erase', () => {
		const r = pageRig({ tool: 'eraser', stylusOnly: true, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[200, 60], [200, 140]], FINGER);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 0);
	});
	it('a finger does not select with the lasso', () => {
		const r = pageRig({ tool: 'lasso', stylusOnly: true, style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]], FINGER);
		assert.equal(r.lasso.getActiveSelection(), null);
	});
	it('a finger does not create a text box', () => {
		const r = pageRig({ tool: 'text', stylusOnly: true });
		r.tap([200, 200], FINGER);
		assert.equal(r.find('betternotebook-text-editor').length, 0);
		assert.equal(r.page.texts?.length ?? 0, 0);
	});
	for (const device of ['pen', 'mouse'] as Device[]) {
		it(`the ${device} still draws`, () => {
			const r = pageRig({ stylusOnly: true });
			r.drag([[100, 100], [300, 220]], { device });
			assert.equal(r.strokes.length, 1);
		});
	}
	it('a finger tap still selects a shape', () => {
		const r = pageRig({ stylusOnly: true, page: { strokes: [rectShape(100, 100, 200, 200)] } });
		r.tap([100, 150], FINGER);
		assert.ok(r.find('betternotebook-shape-handle').length >= 4);
	});
	it('a finger tap still uncovers study tape', () => {
		const { r } = view({ stylusOnly: true, page: { tapes: [{ id: 't', points: [{ x: 100, y: 200, pressure: 0.5, time: 0 }, { x: 300, y: 200, pressure: 0.5, time: 1 }], width: 40, color: '#FDE9A9', strokes: [] }] } });
		r.tap([200, 200], FINGER);
		assert.deepEqual([...r.openTapes], ['t']);
	});
	it('a resting finger still opens the radial menu', () => {
		const { r } = view({ stylusOnly: true });
		r.down([300, 300], FINGER);
		r.win.wait(500);
		assert.deepEqual(r.log.radial, [[300, 300, 1]]);
	});
	it('a finger scrolls the view by exactly its way', () => {
		const { r, scroll } = view({ stylusOnly: true });
		r.drag([[300, 300], [260, 180]], FINGER);
		assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [540, 620]);
		assert.equal(r.strokes.length, 0);
	});
	it('with the mode off a finger on the page draws and the view stays', () => {
		const { r, scroll } = view();
		r.drag([[300, 300], [260, 180]], FINGER);
		assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [500, 500]);
		assert.equal(r.strokes.length, 1);
	});
	it('takes effect at once and can be switched off again', () => {
		const r = pageRig();
		r.pc.setStylusOnlyMode(true);
		r.drag([[100, 100], [200, 100]], FINGER);
		assert.equal(r.strokes.length, 0);
		r.pc.setStylusOnlyMode(false);
		r.drag([[100, 100], [200, 100]], FINGER);
		assert.equal(r.strokes.length, 1);
	});
	it('a finger can move what the pen selected with the lasso', () => {
		const r = pageRig({ tool: 'lasso', stylusOnly: true, style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]]);
		r.drag([[200, 100], [200, 160]], { ...FINGER, id: 2 });
		assert.equal(r.strokes[0]!.points[0]!.y, 160);
		assert.equal(r.steps(), 1);
	});
});

describe('palm rejection', () => {
	it('a hand laid down right after writing leaves no ink', () => {
		const { r } = view();
		r.drag([[100, 100], [200, 100]]);
		r.win.wait(300);
		r.drag([[400, 500], [440, 520]], finger(2));
		assert.equal(r.strokes.length, 1);
	});
	it('a finger draws again once the pen has been away for a second', () => {
		const { r } = view();
		r.drag([[100, 100], [200, 100]]);
		r.win.wait(1000);
		r.drag([[400, 500], [440, 520]], finger(2));
		assert.equal(r.strokes.length, 2);
	});
	it('a hovering pen announces the hand', () => {
		const { r } = view();
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 300, clientY: 300, buttons: 0 });
		r.win.wait(200);
		r.drag([[400, 500], [440, 520]], finger(2));
		assert.equal(r.strokes.length, 0);
	});
	it('a palm resting while the pen writes changes neither the line nor the page', () => {
		const { r } = view();
		r.down([100, 100]);
		r.move([150, 100]);
		r.down([500, 700], finger(2));
		r.move([520, 740], finger(2));
		r.move([200, 100]);
		r.up([520, 740], finger(2));
		r.move([250, 100]);
		r.up([250, 100]);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(r.strokes[0]!.points.map((p) => [p.x, p.y]), [[100, 100], [150, 100], [200, 100], [250, 100]]);
	});
	for (const [name, w, h, ignored] of [
		['a fingertip', 14, 16, false],
		['the fixed 50 px some drivers report', 50, 50, false],
		['a wide palm', 120, 30, true],
		['a tall palm', 30, 120, true],
	] as const) {
		it(`${name} (${w} × ${h}) ${ignored ? 'is ignored' : 'draws'}`, () => {
			const { r, contact } = view();
			contact([300, 300], 2, h, w);
			r.move([340, 300], finger(2));
			r.up([360, 300], finger(2));
			assert.equal(r.strokes.length, ignored ? 0 : 1);
		});
	}
	it('a palm does not open the radial menu, however long it rests', () => {
		const { r, contact } = view();
		contact([300, 300], 2, 140);
		r.win.wait(3000);
		assert.equal(r.log.radial.length, 0);
	});
	it('fingers of the same hand stay ignored until all have left', () => {
		const { r, contact } = view();
		contact([300, 300], 2, 140);
		r.drag([[500, 300], [560, 320]], finger(3));
		assert.equal(r.strokes.length, 0);
		r.up([300, 300], finger(2));
		r.drag([[500, 300], [560, 320]], finger(4));
		assert.equal(r.strokes.length, 1);
	});
	it('three touches at once are a hand: no ink, and none for the fingers that stay', () => {
		const { r } = view();
		for (const id of [2, 3, 4]) r.down([200 + id * 40, 300], finger(id));
		r.up([360, 300], finger(4));
		r.win.wait(1500);
		for (const id of [2, 3]) {
			r.move([300 + id * 40, 500], finger(id));
			r.up([300 + id * 40, 500], finger(id));
		}
		assert.equal(r.strokes.length, 0);
	});
	it('the pen takes over from a hand that had begun to draw', () => {
		const { r } = view();
		r.down([500, 700], finger(2));
		r.move([530, 720], finger(2));
		r.drag([[100, 100], [200, 100]]);
		r.up([530, 720], finger(2));
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(ends(r), [[100, 100], [200, 100]]);
	});
	it('the pen takes over from a finger that is scrolling', () => {
		const { r, scroll } = view({ stylusOnly: true });
		r.down([500, 700], finger(2));
		r.move([500, 650], finger(2));
		assert.equal(scroll.scrollTop, 550);
		r.down([100, 100]);
		r.move([500, 500], finger(2));
		assert.equal(scroll.scrollTop, 550);
		r.move([150, 100]);
		r.up([200, 100]);
		assert.equal(r.strokes.length, 1);
	});
	it('a finger resting when the pen lands opens no menu under the pen', () => {
		const { r } = view();
		r.down([500, 700], finger(2));
		r.win.wait(300);
		r.down([100, 100]);
		r.win.wait(400);
		assert.equal(r.log.radial.length, 0);
		r.up([100, 100]);
	});
	it('a palm next to the pen does not disturb a lasso that is being drawn', { todo: 'BUG: moves and releases of other pointers go into the running lasso' }, () => {
		const { r } = view({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([50, 50]);
		r.move([200, 120]);
		r.down([600, 800], finger(2));
		r.up([600, 800], finger(2));
		r.move([350, 150]);
		r.up([350, 150]);
		assert.deepEqual(r.lasso.getActiveSelection()?.strokes.map((s) => s.id), ['a']);
	});
	it('a palm next to the pen does not move a selection being dragged', { todo: 'BUG: moves of an ignored touch drag the selection' }, () => {
		const { r } = view({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]]);
		r.down([200, 100]);
		r.move([200, 110]);
		r.down([600, 800], finger(2));
		r.move([640, 860], finger(2));
		r.up([640, 860], finger(2));
		r.move([200, 120]);
		r.up([200, 120]);
		assert.equal(r.strokes[0]!.points[0]!.y, 120);
	});
	it('a palm next to the pen does not pull a shape handle', { todo: 'BUG: a shape handle follows every pointer in the window' }, () => {
		const { r } = view({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		r.tap([100, 150], MOUSE);
		const br = r.find('betternotebook-shape-handle').find((h) => h.dataset.handleId === 'h_corner_2')!;
		r.down([200, 200], { on: br });
		dispatch(r.canvas, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 600, clientY: 700 });
		dispatch(br, 'pointermove', { pointerType: 'pen', pointerId: 1, clientX: 220, clientY: 220 });
		dispatch(r.canvas, 'pointermove', { pointerType: 'touch', pointerId: 7, clientX: 610, clientY: 710 });
		r.up([220, 220], { on: br });
		assert.equal(r.strokes[0]!.shape!.handles.find((h) => h.id === 'h_corner_2')!.x, 220);
	});
});

describe('finger and view: one finger does one thing', () => {
	it('dragging an image with a finger does not also scroll the view', { todo: 'BUG: DRAGGED_BY_FINGER leaves out images, so the view scrolls too' }, () => {
		const { r, scroll } = view({ page: { images: [picture(100, 100)] } });
		r.drag([[150, 140], [190, 200]], FINGER);
		assert.ok(r.page.images[0]!.x > 100);
		assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [500, 500]);
	});
	it('dragging a shape handle with a finger does not also scroll the view', { todo: 'BUG: DRAGGED_BY_FINGER leaves out shape handles, so the view scrolls too' }, () => {
		const { r, scroll } = view({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		r.tap([100, 150], FINGER);
		const br = r.find('betternotebook-shape-handle').find((h) => h.dataset.handleId === 'h_corner_2')!;
		r.drag([[200, 200], [240, 260]], { ...FINGER, on: br });
		assert.deepEqual([scroll.scrollLeft, scroll.scrollTop], [500, 500]);
	});
	it('a finger beside the page scrolls', () => {
		const { r, scroll } = view();
		r.drag([[300, 300], [300, 200]], { ...FINGER, on: r.pageEl.parent as RigElement });
		assert.equal(scroll.scrollTop, 600);
		assert.equal(r.strokes.length, 0);
	});
	it('a finger on an open text box selects text instead of scrolling, even in stylus-only mode', () => {
		const { r, scroll } = view({ stylusOnly: true });
		r.drag([[300, 300], [300, 200]], { ...FINGER, on: r.find('betternotebook-text-overlay')[0]! });
		assert.equal(scroll.scrollTop, 500);
	});
	it('the page tells Obsidian to keep its sidebar closed while a finger drags on it', () => {
		assert.equal(pageRig().pageEl.attrs.get('data-ignore-swipe'), 'true');
	});
});

describe('finger long press', () => {
	it('opens the menu once, where the finger rests, and leaves no dot', () => {
		const r = pageRig();
		r.down([321, 432], finger(5));
		r.win.wait(499);
		assert.equal(r.log.radial.length, 0);
		r.win.wait(1);
		r.win.wait(2000);
		r.up([321, 432], finger(5));
		assert.deepEqual(r.log.radial, [[321, 432, 5]]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('works every time, also when the finger is lifted over the menu', () => {
		const m = withMenu({}, { zoom: true });
		for (let i = 0; i < 4; i++) {
			m.r.down(MID, finger(10 + i));
			m.r.win.wait(600);
			assert.equal(m.isOpen(), true, `press ${i + 1}`);
			m.r.up(MID, { ...finger(10 + i), on: m.backdrop()! });
			dispatch(null, 'keydown', { key: 'Escape' });
			assert.equal(m.isOpen(), false);
			m.r.win.wait(300);
		}
	});
	it('a wobbling finger still counts as resting', () => {
		const r = pageRig();
		r.down([300, 300], FINGER);
		for (const [x, y] of [[304, 303], [296, 302], [301, 295]] as XY[]) r.move([x, y], FINGER);
		r.win.wait(500);
		assert.equal(r.log.radial.length, 1);
	});
	it('a finger that moves on draws and opens nothing', () => {
		const r = pageRig();
		r.down([300, 300], FINGER);
		r.move([315, 300], FINGER);
		r.win.wait(800);
		r.up([340, 300], FINGER);
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.strokes.length, 1);
	});
	it('can be switched off in the settings', () => {
		const r = pageRig({ ink: { radialLongPress: false } });
		r.down([300, 300], FINGER);
		r.win.wait(2000);
		assert.equal(r.log.radial.length, 0);
	});
	it('pen and mouse held still open nothing', () => {
		for (const device of ['pen', 'mouse'] as Device[]) {
			const r = pageRig();
			r.down([300, 300], { device });
			r.win.wait(2000);
			r.up([300, 300], { device });
			assert.equal(r.log.radial.length, 0, device);
		}
	});
	it('the lasso keeps the resting finger for itself', () => {
		const r = pageRig({ tool: 'lasso' });
		r.down([300, 300], FINGER);
		r.win.wait(1000);
		assert.equal(r.log.radial.length, 0);
	});
	it('zooming with one finger kept still opens no menu in the middle of the pinch', { todo: 'BUG: the first finger’s long press keeps running, because the second one is ignored before it is counted' }, () => {
		const { r } = view();
		r.down([300, 300], finger(2));
		r.down([500, 300], finger(3));
		for (let i = 1; i <= 10; i++) {
			r.win.wait(60);
			r.move([500 + i * 20, 300], finger(3));
		}
		assert.equal(r.log.radial.length, 0);
	});
	it('two resting fingers on the page itself open nothing, nor does the one that stays', () => {
		const r = pageRig();
		r.down([300, 300], finger(2));
		r.win.wait(100);
		r.down([500, 300], finger(3));
		r.win.wait(100);
		r.up([500, 300], finger(3));
		r.win.wait(2000);
		assert.equal(r.log.radial.length, 0);
	});
	it('on a locked image it opens the image bar instead', () => {
		const r = pageRig({ page: { images: [picture(100, 100, 100, 80, { isLocked: true })] } });
		r.down([150, 140], FINGER);
		r.win.wait(500);
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.find('betternotebook-shape-floating-bar').length, 1);
	});
	it('on study tape it opens the bar of the strip', () => {
		const r = pageRig({ page: { tapes: [{ id: 't', points: [{ x: 100, y: 200, pressure: 0.5, time: 0 }, { x: 300, y: 200, pressure: 0.5, time: 1 }], width: 40, color: '#FDE9A9', strokes: [] }] } });
		r.down([200, 200], FINGER);
		r.win.wait(500);
		r.up([200, 200], FINGER);
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.find('betternotebook-tape-bar').length, 1);
		assert.equal(r.openTapes.size, 0, 'a long press does not uncover');
	});
	it('with the eraser it opens the menu without erasing what lies under the finger', { todo: 'BUG: the ink under the resting finger is gone (kept as an undo step)' }, () => {
		const r = pageRig({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([200, 100], FINGER);
		r.win.wait(500);
		assert.equal(r.log.radial.length, 1);
		assert.equal(r.strokes.length, 1);
	});
	it('a page closed during the press opens nothing', () => {
		const r = pageRig();
		r.down([300, 300], FINGER);
		r.destroy();
		r.win.wait(1000);
		assert.equal(r.log.radial.length, 0);
	});
	it('LongPress starts afresh after a pinch cancelled it', () => {
		let fired = 0;
		const jobs = new Map<number, () => void>();
		let id = 0;
		const p = new LongPress(() => void fired++, { set: (fn) => { jobs.set(++id, fn); return id; }, clear: (n) => void jobs.delete(n) });
		p.down(1, 0, 0);
		p.down(2, 9, 9);
		assert.equal(jobs.size, 0);
		p.up(1);
		p.up(2);
		p.down(3, 0, 0);
		[...jobs.values()].forEach((f) => f());
		assert.equal(fired, 1);
	});
});

describe('radial menu: press, drag, release', () => {
	(['pen', 'highlighter', 'eraser', 'shape', 'lasso'] as const).forEach((tool, i) => {
		it(`side button, slide to "${tool}", let go: the tool is chosen and nothing is drawn`, () => {
			const m = withMenu();
			m.r.drag([MID, item(MID, i, RING, 'tool')], BARREL);
			assert.deepEqual(m.got.tools, [tool]);
			assert.equal(m.isOpen(), false);
			assert.equal(m.r.strokes.length, 0);
			assert.equal(toolOf(m.r).tool, tool);
		});
	});
	['#ff0000', '#00ff00', '#0000ff', '#ffff00'].forEach((hex, i) => {
		it(`sliding to colour ${i + 1} picks ${hex} for the next line`, () => {
			const m = withMenu();
			m.r.drag([MID, item(MID, i, 4, 'color')], BARREL);
			assert.deepEqual(m.got.colors, [hex]);
			m.r.drag([[100, 700], [200, 700]]);
			assert.equal(m.r.strokes[0]!.style.color, hex);
		});
	});
	it('a finger can hold, slide to a tool and let go in one go', () => {
		const m = withMenu({}, { zoom: true });
		m.r.down(MID, FINGER);
		m.r.win.wait(500);
		const to = item(MID, 2, RING, 'tool');
		m.r.move(to, FINGER);
		m.r.up(to, FINGER);
		assert.deepEqual(m.got.tools, ['eraser']);
		assert.equal(m.r.strokes.length, 0);
	});
	it('letting go without sliding keeps the menu open for a tap', () => {
		const m = withMenu();
		m.r.tap(MID, BARREL);
		assert.equal(m.isOpen(), true);
		m.tap(item(MID, 1, RING, 'tool'));
		assert.deepEqual(m.got.tools, ['highlighter']);
		assert.equal(m.isOpen(), false);
	});
	it('sliding back to the middle keeps it open and chooses nothing', () => {
		const m = withMenu();
		m.r.drag([MID, item(MID, 0, RING, 'tool'), MID], BARREL);
		assert.equal(m.isOpen(), true);
		assert.deepEqual(m.got.tools, []);
	});
	it('sliding far outside closes it without a choice', () => {
		const m = withMenu();
		m.r.drag([MID, [700, 700]], BARREL);
		assert.equal(m.isOpen(), false);
		assert.deepEqual([m.got.tools, m.got.colors], [[], []]);
	});
	it('a driver that never reports the release: a move without buttons counts as one', () => {
		const m = withMenu();
		m.r.down(MID, BARREL);
		const to = item(MID, 3, RING, 'tool');
		m.r.move(to, BARREL);
		dispatch(m.r.canvas, 'pointermove', { pointerType: 'pen', pointerId: 1, clientX: to[0], clientY: to[1], buttons: 0 });
		assert.deepEqual(m.got.tools, ['shape']);
	});
	it('another pointer lifting does not choose for the pressed one', () => {
		const m = withMenu();
		m.r.down(MID, BARREL);
		const to = item(MID, 3, RING, 'tool');
		dispatch(m.r.canvas, 'pointerup', { pointerType: 'touch', pointerId: 77, clientX: to[0], clientY: to[1], buttons: 0 });
		assert.equal(m.isOpen(), true);
		assert.deepEqual(m.got.tools, []);
	});
	it('a finger lifted where it pressed near the edge chooses nothing', { todo: 'BUG: the menu moves away from the edge, and lifting in place picks the item now under the finger' }, () => {
		const m = withMenu();
		m.r.down([80, 400], FINGER);
		m.r.win.wait(500);
		m.r.up([80, 400], FINGER);
		assert.deepEqual([m.got.tools, m.got.colors], [[], []]);
		assert.equal(m.isOpen(), true);
	});
});

describe('radial menu: tapping', () => {
	const opened = (o: Parameters<typeof withMenu>[1] = {}) => {
		const m = withMenu({}, o);
		m.r.tap(MID, RIGHT);
		assert.equal(m.isOpen(), true);
		return m;
	};
	it('the right mouse button opens it and its release does not close it', () => {
		const m = opened();
		m.r.win.wait(2000);
		assert.equal(m.isOpen(), true);
	});
	it('undo stays open so it can be repeated', () => {
		const m = opened();
		for (let i = 0; i < 3; i++) m.tap(item(MID, 5, RING, 'tool'));
		assert.equal(m.got.undo, 3);
		assert.equal(m.isOpen(), true);
	});
	it('undo greys out once nothing is left', () => {
		let left = 1;
		const m = opened({ canUndo: () => left-- > 0 });
		left = 1;
		m.tap(item(MID, 5, RING, 'tool'));
		assert.equal(m.segments('is-disabled').length, 2);
	});
	it('a greyed-out entry does nothing and keeps the menu', () => {
		const m = opened();
		m.tap(item(MID, 6, RING, 'tool'));
		assert.equal(m.got.redo, 0);
		assert.equal(m.isOpen(), true);
	});
	it('a tap in the middle closes it', () => {
		const m = opened();
		m.tap(MID);
		assert.equal(m.isOpen(), false);
		assert.equal(m.got.closed, 1);
	});
	it('a tap outside closes it and leaves no ink', () => {
		const m = opened();
		m.tap([700, 900]);
		assert.equal(m.isOpen(), false);
		assert.equal(m.r.strokes.length, 0);
	});
	it('pressing one item and releasing on another chooses neither', () => {
		const m = opened();
		m.r.down(item(MID, 0, RING, 'tool'), { ...finger(3), on: m.backdrop()! });
		m.r.up(item(MID, 2, RING, 'tool'), { ...finger(3), on: m.backdrop()! });
		assert.deepEqual(m.got.tools, []);
		assert.equal(m.isOpen(), true);
	});
	it('a tap the system takes away chooses nothing', () => {
		const m = opened();
		const p = item(MID, 1, RING, 'tool');
		m.r.down(p, { ...finger(3), on: m.backdrop()! });
		dispatch(m.backdrop(), 'pointercancel', { pointerType: 'touch', pointerId: 3 });
		dispatch(m.backdrop(), 'pointerup', { pointerType: 'touch', pointerId: 3, clientX: p[0], clientY: p[1] });
		assert.deepEqual(m.got.tools, []);
	});
	it('Escape closes it and goes no further', () => {
		const m = opened();
		const e = dispatch(m.r.canvas, 'keydown', { key: 'Escape' });
		assert.equal(m.isOpen(), false);
		assert.equal(e.stopped, true);
	});
	it('other keys leave it alone', () => {
		const m = opened();
		const e = dispatch(m.r.canvas, 'keydown', { key: 'a' });
		assert.equal(m.isOpen(), true);
		assert.equal(e.defaultPrevented, false);
	});
	it('closing it gives the window its listeners back', () => {
		const m = withMenu();
		const before = m.r.win.listenerCount();
		m.r.tap(MID, RIGHT);
		assert.ok(m.r.win.listenerCount() > before);
		dispatch(null, 'keydown', { key: 'Escape' });
		assert.equal(m.r.win.listenerCount(), before);
		assert.equal(m.backdrop(), null);
	});
	it('marks the tool and the colour in use, whatever the case of the hex code', () => {
		const m = opened();
		assert.equal(m.segments('is-active').length, 2);
		assert.equal(m.segments('is-active').find((s) => s.hasClass('is-color'))!.style.fill, '#00ff00');
	});
	it('names the item under the pointer', () => {
		const m = opened();
		const label = m.backdrop()!.findAll('betternotebook-radial-label')[0]!;
		const hover = (p: XY) => {
			dispatch(m.backdrop(), 'pointermove', { clientX: p[0], clientY: p[1], buttons: 0, pointerId: 9 });
			return label.textContent;
		};
		assert.equal(hover(item(MID, 4, RING, 'tool')), 'lasso');
		assert.equal(hover(item(MID, 0, 4, 'color')), '#FF0000');
		assert.equal(hover(MID), 'Close');
		assert.equal(hover([800, 900]), '');
	});
	it('stays whole on the screen when opened in a corner', () => {
		for (const at of [[2, 2], [1198, 1398]] as XY[]) {
			const m = withMenu();
			m.r.contextMenu(at);
			m.r.down(at, { ...RIGHT, on: m.r.canvas });
			const s = m.backdrop()!.findAll('betternotebook-radial')[0]!.style;
			const [l, t, w] = [parseFloat(s.left!), parseFloat(s.top!), parseFloat(s.width!)];
			assert.ok(l >= 0 && t >= 0 && l + w <= 1200 && t + w <= 1400, `${at}: ${l}, ${t}`);
		}
	});
	it('works without any colours', () => {
		const m = opened({ colors: [] });
		assert.equal(m.segments('is-color').length, 0);
		m.tap(item(MID, 1, RING, 'tool'));
		assert.deepEqual(m.got.tools, ['highlighter']);
	});
	it('a single colour fills the whole ring', () => {
		const m = opened({ colors: ['#123456'] });
		m.tap([MID[0], MID[1] + 109]);
		assert.deepEqual(m.got.colors, ['#123456']);
	});
	it('a huge palette shows the first dozen and stays usable', () => {
		const colors = Array.from({ length: 5000 }, (_, i) => `#${(i + 1).toString(16).padStart(6, '0')}`);
		const m = opened({ colors });
		assert.equal(m.segments('is-color').length, 12);
		m.tap(item(MID, 3, 12, 'color'));
		assert.deepEqual(m.got.colors, [colors[3]]);
	});
	it('a damaged colour list never leaves an invisible layer over the app', () => {
		const err = console.error;
		console.error = () => {};
		try {
			const m = withMenu({}, { colors: [null as never, 42 as never] });
			const before = m.r.win.listenerCount();
			m.r.tap(MID, RIGHT);
			assert.equal(m.backdrop(), null);
			assert.equal(m.r.win.listenerCount(), before);
		} finally {
			console.error = err;
		}
	});
	it('a colour that is markup is shown as text', () => {
		const evil = '<img src=x onerror=alert(1)>';
		const m = opened({ colors: [evil] });
		dispatch(m.backdrop(), 'pointermove', { clientX: MID[0], clientY: MID[1] - 109, buttons: 0, pointerId: 9 });
		const label = m.backdrop()!.findAll('betternotebook-radial-label')[0]!;
		assert.equal(label.textContent, evil.toUpperCase());
		assert.equal(label.children.length, 0);
	});
});

describe('pen side button and eraser end', () => {
	it('the side button opens the menu by default, with the pointer that holds it', () => {
		const r = pageRig();
		r.down([222, 333], { ...BARREL, id: 6 });
		assert.deepEqual(r.log.radial, [[222, 333, 6]]);
		r.up([222, 333], { id: 6 });
		assert.equal(r.strokes.length, 0);
	});
	it('the side button held while the tip touches counts as well', () => {
		const r = pageRig();
		r.down([222, 333], TIP_WITH_BARREL);
		assert.equal(r.log.radial.length, 1);
	});
	it('the eraser end erases by default', () => {
		const r = pageRig({ style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a'), lineAt(300, 'b')] } });
		r.drag([[200, 60], [200, 140]], ERASER_END);
		assert.deepEqual(r.strokes.map((s) => s.id), ['b']);
	});
	it('the eraser end is known by its button number alone', () => {
		const r = pageRig({ style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.tap([200, 100], { button: 5, buttons: 1 });
		assert.equal(r.strokes.length, 0);
	});
	it('after the eraser end the pen writes again', () => {
		const r = pageRig({ style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[200, 60], [200, 140]], ERASER_END);
		r.drag([[100, 500], [200, 500]]);
		assert.deepEqual(drawn(r), ['pen']);
		assert.equal(r.steps(), 2);
	});
	it('the eraser end wins when both buttons are reported', () => {
		const r = pageRig({ style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[200, 60], [200, 140]], { button: 0, buttons: 1 | 2 | 32 });
		assert.equal(r.strokes.length, 0);
		assert.equal(r.log.radial.length, 0);
	});
	for (const key of ['penBarrelAction', 'penEraserAction'] as const) {
		const held = key === 'penBarrelAction' ? BARREL : ERASER_END;
		const name = key === 'penBarrelAction' ? 'side button' : 'eraser end';
		it(`${name} set to highlighter marks, then the pen is back`, () => {
			const r = pageRig({ ink: { [key]: 'highlighter' } });
			r.drag([[100, 100], [200, 100]], held);
			r.drag([[100, 200], [200, 200]]);
			assert.deepEqual(drawn(r), ['highlighter', 'pen']);
		});
		it(`${name} set to lasso selects, and the selection stays after letting go`, () => {
			const r = pageRig({ ink: { [key]: 'lasso' }, style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
			r.drag([[50, 50], [350, 150]], held);
			assert.equal(r.lasso.getActiveSelection()?.strokes.length, 1);
			assert.equal(toolOf(r).tool, 'pen');
		});
		it(`${name} set to nothing writes like the tip`, () => {
			const r = pageRig({ ink: { [key]: 'none' } });
			r.drag([[100, 100], [200, 100]], held);
			assert.deepEqual(drawn(r), ['pen']);
			assert.equal(r.log.radial.length, 0);
		});
	}
	it('the eraser end can open the radial menu', () => {
		const r = pageRig({ ink: { penEraserAction: 'radial' } });
		r.down([100, 100], ERASER_END);
		assert.equal(r.log.radial.length, 1);
	});
	it('the context menu that some systems send for the side button stays away', () => {
		const r = pageRig({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		r.down([100, 150], BARREL);
		const e = r.contextMenu([100, 150], { device: 'pen' });
		assert.equal(e.defaultPrevented, true);
		assert.equal(Menu.last, null);
	});
	it('a colour picked while the button is held survives the return to the old tool', () => {
		const r = pageRig({ ink: { penBarrelAction: 'highlighter' } });
		r.down([100, 100], BARREL);
		r.style({ color: '#ff0000' });
		r.move([200, 100], BARREL);
		r.up([200, 100]);
		assert.equal(toolOf(r).tool, 'pen');
		assert.equal(toolOf(r).color, '#ff0000');
	});
	it('the eraser circle is gone after the eraser end is lifted', () => {
		const r = pageRig();
		r.down([100, 100], ERASER_END);
		r.move([150, 100], ERASER_END);
		const cursor = r.find('betternotebook-eraser-cursor')[0]!;
		assert.equal(cursor.hasClass('is-active'), true);
		r.up([150, 100]);
		assert.equal(cursor.hasClass('is-active'), false);
	});
	for (const [how, end] of [
		['the system cancels the pen', (r: PageRig) => void r.cancel([200, 100])],
		['the window loses the focus', (r: PageRig) => void dispatch(null, 'blur')],
		['a pinch takes over', (r: PageRig) => r.pc.cancelCurrentStroke()],
	] as [string, (r: PageRig) => void][]) {
		it(`the old tool returns when ${how} during a held button`, () => {
			const r = pageRig({ ink: { penBarrelAction: 'eraser' } });
			r.down([100, 100], BARREL);
			r.move([200, 100], BARREL);
			end(r);
			assert.equal(toolOf(r).tool, 'pen');
			r.drag([[100, 500], [200, 500]], { id: 2 });
			assert.deepEqual(drawn(r), ['pen']);
		});
	}
	it('a held button does not toggle the tape it is pressed on', () => {
		const r = pageRig({ ink: { penBarrelAction: 'highlighter' }, page: { tapes: [{ id: 't', points: [{ x: 100, y: 200, pressure: 0.5, time: 0 }, { x: 300, y: 200, pressure: 0.5, time: 1 }], width: 40, color: '#FDE9A9', strokes: [] }] } });
		r.tap([200, 200], TIP_WITH_BARREL);
		assert.equal(r.openTapes.size, 0);
		r.win.wait(2000);
		r.tap([200, 200]);
		assert.equal(r.openTapes.size, 1);
	});
});

describe('pen buttons that arrive through an emulated mouse', () => {
	const hover = (r: PageRig, at: XY) => void dispatch(r.canvas, 'pointermove', { pointerType: 'pen', pointerId: 1, clientX: at[0], clientY: at[1], buttons: 0 });
	it('a right click at the hovering pen is its side button, whatever the mouse is set to', () => {
		const r = pageRig({ ink: { mouseRightAction: 'none' } });
		hover(r, [300, 300]);
		r.down([305, 302], RIGHT);
		assert.deepEqual(r.log.radial, [[305, 302, 9]]);
	});
	it('a right click far from the pen is the mouse', () => {
		const r = pageRig({ ink: { mouseRightAction: 'none' } });
		hover(r, [300, 300]);
		r.down([400, 300], RIGHT);
		assert.equal(r.log.radial.length, 0);
	});
	it('a right click long after the pen left is the mouse', () => {
		const r = pageRig({ ink: { mouseRightAction: 'none' } });
		hover(r, [300, 300]);
		r.win.wait(400);
		r.down([300, 300], RIGHT);
		assert.equal(r.log.radial.length, 0);
	});
	it('the held side button changes what the tip does, until it is let go', () => {
		const r = pageRig({ ink: { penBarrelAction: 'highlighter' } });
		hover(r, [100, 100]);
		r.down([100, 100], RIGHT);
		r.drag([[100, 100], [200, 100]]);
		r.up([200, 100], MOUSE);
		r.drag([[100, 200], [200, 200]]);
		assert.deepEqual(drawn(r), ['highlighter', 'pen']);
	});
	it('the eraser end reported on the mouse erases with the tip', () => {
		const r = pageRig({ style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		hover(r, [200, 60]);
		r.down([200, 60], { ...MOUSE, button: 5, buttons: 32 });
		r.drag([[200, 60], [200, 140]]);
		assert.equal(r.strokes.length, 0);
	});
	it('a button let go outside the page counts as let go', () => {
		const r = pageRig({ ink: { penBarrelAction: 'eraser' } });
		hover(r, [100, 100]);
		r.down([100, 100], RIGHT);
		dispatch(null, 'pointerup', { pointerType: 'mouse', pointerId: 9, button: 2, buttons: 0 });
		r.drag([[100, 100], [200, 100]]);
		assert.deepEqual(drawn(r), ['pen']);
	});
	it('a button held while the window loses the focus is forgotten', () => {
		const r = pageRig({ ink: { penBarrelAction: 'eraser' } });
		hover(r, [100, 100]);
		r.down([100, 100], RIGHT);
		dispatch(null, 'blur');
		r.drag([[100, 100], [200, 100]]);
		assert.deepEqual(drawn(r), ['pen']);
	});
	it('after the menu was opened this way the tip writes normally', () => {
		const r = pageRig();
		hover(r, [300, 300]);
		r.down([300, 300], RIGHT);
		r.up([300, 300], MOUSE);
		r.drag([[100, 100], [200, 100]]);
		assert.equal(r.log.radial.length, 1);
		assert.deepEqual(drawn(r), ['pen']);
	});
	it('no context menu follows on the shape under the pen', () => {
		const r = pageRig({ page: { strokes: [rectShape(100, 100, 200, 200)] } });
		hover(r, [100, 150]);
		r.down([100, 150], RIGHT);
		r.contextMenu([100, 150]);
		assert.equal(Menu.last, null);
	});
});

describe('right mouse button', () => {
	for (const [action, check] of [
		['highlighter', (r: PageRig) => assert.deepEqual(drawn(r), ['pen', 'pen', 'highlighter'])],
		['eraser', (r: PageRig) => assert.deepEqual(r.strokes.map((s) => s.id), ['b'])],
		['lasso', (r: PageRig) => assert.deepEqual(r.lasso.getActiveSelection()?.strokes.map((s) => s.id), ['a'])],
	] as [PenButtonAction, (r: PageRig) => void][]) {
		it(`set to ${action}: works while held, the left button keeps the pen`, () => {
			const r = pageRig({ ink: { mouseRightAction: action }, style: { eraserMode: 'stroke', lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a'), lineAt(300, 'b')] } });
			r.drag([[90, 60], [310, 150]], RIGHT);
			check(r);
			assert.equal(toolOf(r).tool, 'pen');
			r.drag([[100, 700], [200, 700]], MOUSE);
			assert.equal(r.strokes.at(-1)!.style.tool, 'pen');
		});
	}
	it('a held tool swallows the context menu during and right after the press, not later', () => {
		const r = pageRig({ ink: { mouseRightAction: 'highlighter' }, page: { strokes: [rectShape(400, 400, 500, 500)] } });
		r.down([100, 100], RIGHT);
		r.contextMenu([450, 400]);
		r.move([200, 100], RIGHT);
		r.up([200, 100], MOUSE);
		r.contextMenu([450, 400]);
		assert.equal(Menu.last, null);
		r.win.wait(600);
		r.contextMenu([450, 400]);
		assert.ok(Menu.last);
	});
	for (const [what, page, at] of [
		['a shape', { strokes: [rectShape(100, 100, 200, 200)] }, [100, 150]],
		['a locked shape', { strokes: [rectShape(100, 100, 200, 200, { isLocked: true })] }, [100, 150]],
		['a locked image', { images: [picture(100, 100, 100, 80, { isLocked: true })] }, [150, 140]],
	] as [string, Partial<NotebookPage>, XY][]) {
		it(`on ${what} the item's own menu comes, not the radial one`, () => {
			const r = pageRig({ page });
			r.down(at, RIGHT);
			r.contextMenu(at);
			assert.equal(r.log.radial.length, 0);
			assert.ok(Menu.last!.items.length >= 3);
		});
	}
	it('on a lasso selection it offers copy, duplicate and delete', () => {
		const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]], MOUSE);
		r.down([200, 100], RIGHT);
		r.contextMenu([200, 100]);
		assert.equal(r.log.radial.length, 0);
		assert.equal(Menu.last!.items.length, 3);
	});
	it('on study tape it opens the bar of the strip', () => {
		const r = pageRig({ page: { tapes: [{ id: 't', points: [{ x: 100, y: 200, pressure: 0.5, time: 0 }, { x: 300, y: 200, pressure: 0.5, time: 1 }], width: 40, color: '#FDE9A9', strokes: [] }] } });
		r.down([200, 200], RIGHT);
		r.contextMenu([200, 200]);
		assert.equal(r.log.radial.length, 0);
		assert.equal(r.find('betternotebook-tape-bar').length, 1);
	});
	it('set to nothing, an empty spot offers only pasting, and nothing without a copy', () => {
		const r = pageRig({ ink: { mouseRightAction: 'none' }, tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([500, 500], RIGHT);
		r.contextMenu([500, 500]);
		assert.equal(Menu.last, null);
		r.drag([[50, 50], [350, 150]], MOUSE);
		r.lasso.copySelectionToClipboard();
		r.down([500, 500], RIGHT);
		r.contextMenu([500, 500]);
		assert.equal(Menu.last!.items.length, 1);
		Menu.last!.items[0]!.run!();
		assert.equal(r.strokes.length, 2);
	});
});

describe('two fingers', () => {
	const pinch = (o: RigOptions = {}) => {
		const v = view(o);
		v.r.down([300, 400], finger(2));
		v.r.down([500, 400], finger(3));
		return v;
	};
	it('spreading to twice the distance doubles the zoom', () => {
		const { r, zoom } = pinch();
		r.move([600, 400], finger(3));
		r.move([200, 400], finger(2));
		assert.equal(zoom.zoom, 2);
	});
	it('pinching together to half the distance halves it', () => {
		const { r, zoom } = pinch();
		r.move([400, 400], finger(3));
		assert.equal(zoom.zoom, 0.5);
	});
	it('zoom stops at its limits however far the fingers go', () => {
		const a = pinch();
		a.r.move([9000, 400], finger(3));
		assert.equal(a.zoom.zoom, 4);
		a.r.move([301, 400], finger(3));
		assert.equal(a.zoom.zoom, 0.25);
	});
	it('two fingers on the very same spot neither crash nor give a senseless zoom', () => {
		const { r, zoom } = view();
		r.down([300, 400], finger(2));
		r.down([300, 400], finger(3));
		r.move([300, 400], finger(3));
		assert.equal(zoom.zoom, 1);
		r.move([310, 400], finger(3));
		assert.ok(zoom.zoom >= 0.25 && zoom.zoom <= 4);
	});
	it('moving both fingers in parallel scrolls without zooming', () => {
		const { r, zoom, scroll } = pinch();
		r.move([300, 350], finger(2));
		r.move([500, 350], finger(3));
		assert.ok(Math.abs(zoom.zoom - 1) < 0.02);
		assert.ok(Math.abs(scroll.scrollTop - 550) < 12, String(scroll.scrollTop));
	});
	it('a line the first finger had begun disappears without an undo step', () => {
		const { r } = view();
		r.down([300, 400], finger(2));
		r.move([330, 400], finger(2));
		r.down([500, 400], finger(3));
		r.up([330, 400], finger(2));
		r.up([500, 400], finger(3));
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('that also holds when the second finger lands beside the page', () => {
		const { r } = view();
		r.down([300, 400], finger(2));
		r.move([330, 400], finger(2));
		r.down([900, 400], { ...finger(3), on: r.pageEl.parent as RigElement });
		r.up([330, 400], finger(2));
		assert.equal(r.strokes.length, 0);
	});
	it('neither finger draws during or right after the pinch', () => {
		const { r } = pinch();
		r.move([600, 400], finger(3));
		r.up([600, 400], finger(3));
		r.move([200, 500], finger(2));
		r.up([200, 500], finger(2));
		r.win.wait(50);
		r.drag([[300, 300], [350, 300]], finger(4));
		assert.equal(r.strokes.length, 0);
	});
	it('a moment later a finger draws again', () => {
		const { r } = pinch();
		r.up([500, 400], finger(3));
		r.up([300, 400], finger(2));
		r.win.wait(200);
		r.drag([[300, 300], [350, 300]], finger(4));
		assert.equal(r.strokes.length, 1);
	});
	it('pages are drawn sharp again once, when the pinch ends', () => {
		const { r, log } = pinch();
		r.move([600, 400], finger(3));
		assert.deepEqual([log.starts, log.ends], [1, 0]);
		r.up([600, 400], finger(3));
		r.up([300, 400], finger(2));
		assert.deepEqual([log.starts, log.ends], [1, 1]);
	});
	it('a third touch ends the pinch and further moves do nothing', () => {
		const { r, zoom, log } = pinch();
		r.down([400, 700], finger(4));
		r.move([900, 400], finger(3));
		assert.equal(zoom.zoom, 1);
		assert.equal(log.ends, 1);
	});
	it('the pen ends a pinch: the fingers no longer zoom', () => {
		const { r, zoom } = pinch();
		r.down([100, 100]);
		r.move([900, 400], finger(3));
		assert.equal(zoom.zoom, 1);
		r.up([100, 100]);
	});
	it('the pen writes at once although two parts of the hand already rest on the page', { todo: 'BUG: the pause after a pinch (150 ms) also blocks the pen, so its first line is lost' }, () => {
		const { r } = pinch();
		r.win.wait(400);
		r.drag([[100, 100], [200, 100]]);
		assert.equal(r.strokes.length, 1);
	});
	it('a pinch the system cancels does not leave the page blocked', () => {
		const { r } = pinch();
		r.cancel([300, 400], finger(2));
		r.cancel([500, 400], finger(3));
		r.win.wait(200);
		r.drag([[300, 300], [350, 300]], finger(4));
		assert.equal(r.strokes.length, 1);
	});
	it('erasing that turns into a pinch keeps one undo step for what is gone', () => {
		const { r } = view({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([200, 60], finger(2));
		r.move([200, 120], finger(2));
		r.down([500, 400], finger(3));
		assert.equal(r.strokes.length, 0);
		r.undo();
		assert.deepEqual(r.strokes.map((s) => s.id), ['a']);
	});
	it('a pinch draws no lasso and selects nothing', { todo: 'BUG: cancelCurrentStroke leaves the finger lasso running, so lifting the fingers selects' }, () => {
		const { r } = view({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(420, 'a')] } });
		r.down([50, 380], finger(2));
		r.down([350, 480], finger(3));
		r.move([360, 490], finger(3));
		r.up([360, 490], finger(3));
		r.up([50, 380], finger(2));
		assert.equal(r.lasso.getActiveSelection(), null);
	});
});

describe('interrupted gestures', () => {
	it('a pen line the system cancels keeps what was written, as one step', () => {
		const r = pageRig();
		r.down([100, 100]);
		r.move([150, 100]);
		r.move([200, 100]);
		r.cancel([200, 100]);
		assert.deepEqual(ends(r), [[100, 100], [200, 100]]);
		assert.equal(r.steps(), 1);
	});
	it('switching to another window drops the unfinished line', () => {
		const r = pageRig();
		r.down([100, 100]);
		r.move([200, 100]);
		dispatch(null, 'blur');
		r.up([250, 100]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 0);
	});
	it('switching windows while erasing keeps the erased part undoable', () => {
		const r = pageRig({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([200, 60]);
		r.move([200, 120]);
		dispatch(null, 'blur');
		r.move([200, 300]);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.steps(), 1);
	});
	it('a tool changed in the middle of a line does not change the line already begun', () => {
		const r = pageRig();
		r.down([100, 100]);
		r.move([150, 100]);
		r.tool('highlighter');
		r.move([200, 100]);
		r.up([200, 100]);
		assert.deepEqual(drawn(r), ['pen']);
	});
	it('a mouse moving meanwhile adds nothing to the pen line', () => {
		const r = pageRig();
		r.down([100, 100]);
		dispatch(r.canvas, 'pointermove', { pointerType: 'mouse', pointerId: 9, clientX: 700, clientY: 700 });
		r.up([200, 100]);
		assert.ok(r.strokes[0]!.points.every((p) => p.y === 100));
	});
	it('another pointer lifting does not end the pen line', () => {
		const r = pageRig();
		r.down([100, 100]);
		dispatch(r.canvas, 'pointerup', { pointerType: 'mouse', pointerId: 9, clientX: 700, clientY: 700, buttons: 0 });
		r.move([200, 100]);
		r.up([200, 100]);
		assert.deepEqual(ends(r), [[100, 100], [200, 100]]);
	});
	it('a mouse press does not interrupt the pen', () => {
		const r = pageRig();
		r.down([100, 100]);
		r.tap([600, 600], MOUSE);
		r.move([200, 100]);
		r.up([200, 100]);
		assert.equal(r.strokes.length, 1);
	});
	it('the pen interrupts a mouse line, which is dropped', () => {
		const r = pageRig();
		r.down([600, 600], MOUSE);
		r.move([650, 600], MOUSE);
		r.drag([[100, 100], [200, 100]]);
		r.up([650, 600], MOUSE);
		assert.equal(r.strokes.length, 1);
		assert.deepEqual(ends(r), [[100, 100], [200, 100]]);
	});
	it('the release and the lost capture after it make one line, not two', () => {
		const r = pageRig();
		r.drag([[100, 100], [200, 100]]);
		dispatch(r.canvas, 'lostpointercapture', { pointerType: 'pen', pointerId: 1, buttons: 0 });
		assert.equal(r.strokes.length, 1);
		assert.equal(r.steps(), 1);
	});
	it('a press while two fingers steer the view draws nothing', () => {
		const r = pageRig();
		r.log.gesture = true;
		r.drag([[100, 100], [200, 100]], FINGER);
		assert.equal(r.strokes.length, 0);
	});
	it('a page removed in the middle of erasing leaves the step in the history', () => {
		const r = pageRig({ tool: 'eraser', style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.down([200, 60]);
		r.move([200, 120]);
		r.destroy();
		assert.equal(r.steps(), 1);
		assert.equal(r.win.listenerCount(), 0);
	});
	it('holding with a copied item offers pasting; letting go selects and draws nothing', () => {
		const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]]);
		r.lasso.copySelectionToClipboard();
		assert.equal(LassoManager.clipboardCount(), 1);
		r.down([500, 500]);
		r.win.wait(450);
		r.up([500, 500]);
		assert.equal(Menu.last!.items.length, 1);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.lasso.getActiveSelection(), null);
	});
	it('moving on during that hold draws the lasso instead', () => {
		const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { strokes: [lineAt(100, 'a')] } });
		r.drag([[50, 50], [350, 150]]);
		r.lasso.copySelectionToClipboard();
		r.down([400, 200]);
		r.move([50, 50]);
		r.win.wait(600);
		r.up([50, 50]);
		assert.equal(Menu.last, null);
		assert.equal(r.lasso.getActiveSelection()?.strokes.length, 1);
	});
});

describe('damaged settings and odd events do no harm', () => {
	it('unknown or crafted button actions never become a drawing tool', { todo: 'BUG: any text in the settings is taken as the tool and saved with the stroke' }, () => {
		for (const bad of ['format-disk', '__proto__', '<b>x</b>']) {
			const r = pageRig({ ink: { penBarrelAction: bad as never, mouseRightAction: bad as never } });
			r.drag([[100, 100], [200, 100]], BARREL);
			r.drag([[100, 200], [200, 200]], RIGHT);
			for (const tool of drawn(r)) assert.equal(tool, 'pen', bad);
		}
	});
	it('missing button settings mean the documented defaults', () => {
		const r = pageRig({ ink: { penBarrelAction: undefined, penEraserAction: undefined, mouseRightAction: undefined, radialLongPress: undefined }, style: { eraserMode: 'stroke' }, page: { strokes: [lineAt(100, 'a')] } });
		r.tap([400, 400], BARREL);
		r.drag([[200, 60], [200, 140]], ERASER_END);
		r.tap([400, 400], RIGHT);
		assert.equal(r.strokes.length, 0);
		assert.equal(r.log.radial.length, 2);
	});
	it('an unset action on an item still leaves the item its own menu', () => {
		assert.deepEqual(mouseRightClick(undefined, 'tape'), { kind: 'context-menu' });
	});
	for (const [name, smoothing, hold] of [['NaN', NaN, NaN], ['Infinity', 0, Infinity], ['negative', -5, -1000], ['1e308', 0, 1e308]] as const) {
		it(`writing works with ${name} as smoothing or hold time`, () => {
			const r = pageRig({ ink: { smoothing: smoothing, shapeHoldMs: hold } });
			r.drag([[100, 100], [200, 160], [300, 100]]);
			assert.equal(r.strokes.length, 1);
			assert.ok(r.strokes[0]!.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
		});
	}
	it('a press with a number that is not one leaves the notebook readable', () => {
		const r = pageRig();
		r.drag([[100, 100], [200, 100]]);
		r.down([300, 300], { pressure: NaN });
		r.up([320, 300]);
		const saved = JSON.parse(r.engine.serialize()) as { pages: NotebookPage[] };
		assert.equal(saved.pages[0]!.strokes.length, 2);
	});
	it('hundreds of touches that never end do not stop the pen', () => {
		const { r } = view();
		for (let id = 100; id < 600; id++) r.down([id, 500], finger(id));
		r.win.wait(300);
		r.drag([[100, 100], [200, 100]]);
		assert.equal(r.strokes.length, 1);
	});
	it('one very long stroke of 20 000 samples is kept and stays one step', () => {
		const r = pageRig();
		const samples = Array.from({ length: 20000 }, (_, i) => ({ clientX: 100 + (i % 500), clientY: 100 + Math.floor(i / 500) * 5, pressure: 0.5, timeStamp: i }));
		r.down([100, 100]);
		dispatch(r.canvas, 'pointermove', { pointerType: 'pen', clientX: 599, clientY: 295, getCoalescedEvents: () => samples });
		r.up([599, 295]);
		assert.ok(r.strokes[0]!.points.length > 19000);
		assert.equal(r.steps(), 1);
	});
	it('events without a pointer type are not taken for a finger lifted', () => {
		const r = pageRig();
		const ended: number[] = [];
		const stop = watchTouchEnds(r.win as unknown as Window, (id) => void ended.push(id));
		dispatch(null, 'pointerup', { pointerType: '', pointerId: 4 });
		dispatch(r.canvas, 'pointercancel', { pointerType: 'touch', pointerId: 5 });
		stop();
		assert.deepEqual(ended, [5]);
	});
	it('no gesture leaves a listener behind when the page closes', () => {
		const { r, zoom } = view();
		r.drag([[100, 100], [200, 100]]);
		r.win.wait(1000);
		r.drag([[100, 300], [200, 300]], finger(2));
		r.tap([400, 400], RIGHT);
		r.destroy();
		zoom.destroy();
		assert.equal(r.win.listenerCount(), 0);
	});
	it('a wheel without Ctrl is left to the browser, with Ctrl it zooms at the pointer', () => {
		const { r, zoom } = view();
		const plain: RigEvent = dispatch(r.canvas, 'wheel', { deltaY: -100 });
		assert.equal(plain.defaultPrevented, false);
		assert.equal(zoom.zoom, 1);
		const ctrl = dispatch(r.canvas, 'wheel', { deltaY: -100, ctrlKey: true, clientX: 10, clientY: 10 });
		assert.equal(ctrl.defaultPrevented, true);
		assert.ok(zoom.zoom > 1.9 && zoom.zoom < 2.1);
	});
});
