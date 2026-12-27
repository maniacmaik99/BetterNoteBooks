/**
 * Excerpts of a page and whole pages in Obsidian notes, as a person uses them: circled with the lasso,
 * moved and resized on a real page (page rig), and shown in a note by the real embed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { App, Keymap, Notice, TFile } from 'obsidian';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { ClipCorner, clipSubpath, cutClip, findClip, fitClip, isClipRef, itemsInClip, resizeClip, sanitizeClips } from '../src/clips/page-clips';
import { EmbedContext, findEmbeddedPage, NotebookPageEmbed, pdfRenderScale } from '../src/ui/page-embed';
import { pdfSourceFor } from '../src/pdf/pdf-source';
import { defaultStyle } from '../src/text/presets';
import { NotebookDocument, NotebookPage, PageClip, PageImage, PageTape, PageText } from '../src/types';
import type { Layout } from '../src/text/text-layout';
import { FakeElement } from './helpers/fake-dom';
import { Device, dispatch, ink, near, pageRig, picture, PageRig, rectShape, RigElement, RigOptions, XY } from './helpers/page-rig';
import { recordingContext } from './helpers/recording-context';

const A4 = { width: 794, height: 1123 };
let serial = 0;
const clip = (over: Partial<PageClip> = {}): PageClip => ({ id: `c${++serial}`, name: 'Trick', x: 100, y: 200, width: 300, height: 150, ...over });
const box = (x: number, y: number, over: Partial<PageText> = {}): PageText => ({
	id: `t${++serial}`, x, y, width: 80, blocks: [{ type: 'p', runs: [{ text: 'word' }] }], fontFamily: 'default', fontSize: 12, color: '#1f2937', style: defaultStyle(), ...over,
});
const tape = (x: number, y: number): PageTape => ({ id: `tape${++serial}`, points: [x, x + 60].map((px, i) => ({ x: px, y, pressure: 0.5, time: i })), width: 20, color: '#FDE9A9', strokes: [] });
const rectOf = (c: PageClip) => [c.x, c.y, c.width, c.height].map((n) => Math.round(n * 10) / 10);

/** A page with the lasso and the given contents. */
function lassoPage(page: Partial<NotebookPage> = {}, o: RigOptions = {}) {
	const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page, ...o });
	const x = {
		r,
		get clips() { return r.page.clips ?? []; },
		labels: () => r.find('betternotebook-clip-label'),
		frames: () => r.find('betternotebook-clip-frame'),
		handle: (c: ClipCorner) => r.find(`role-${c}`)[0]!,
		bar: () => r.find('betternotebook-clip-bar')[0] ?? null,
		press(action: string) {
			const b = x.bar()?.findAll('betternotebook-lasso-action-btn').find((e) => e.dataset.action === action);
			assert.ok(b, `no button ${action}`);
			r.click(b);
		},
		/** The lasso bar's "Embed in note". */
		embed() {
			const b = r.find('betternotebook-lasso-action-btn').find((e) => e.title === 'Embed in note');
			assert.ok(b, 'no "Embed in note" button');
			r.click(b);
		},
		/** Drags the label of a frame. */
		pull(points: XY[], p: { device?: Device; button?: number } = {}, i = 0) { r.drag(points, { on: x.labels()[i]!, ...p }); },
		size(c: ClipCorner, points: XY[], p: { device?: Device } = {}) { r.drag(points, { on: x.handle(c), ...p }); },
		select(i = 0) { r.tap([0, 0], { on: x.labels()[i]! }); },
	};
	return x;
}
const word = () => ink([[150, 250], [250, 260]]);
const labelText = (l: RigElement) => l.findAll('betternotebook-clip-label-text')[0]!.textContent;

describe('making an excerpt with the lasso', () => {
	it('circle, "Embed in note": the frame holds all of it with a margin, and the link is copied', () => {
		const x = lassoPage({ strokes: [word()] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		const c = x.clips[0]!;
		assert.ok(c.x < 149 && c.y < 249 && c.x + c.width > 251 && c.y + c.height > 261, String(rectOf(c)));
		assert.ok(c.x >= 130 && c.x + c.width <= 270, 'but not much more than that');
		assert.deepEqual(x.r.log.copied, [c.id]);
		assert.equal(x.r.steps(), 1);
	});
	const things: [string, Partial<NotebookPage>][] = [
		['a shape', { strokes: [rectShape(150, 230, 250, 280)] }],
		['a picture', { images: [picture(150, 230, 100, 50)] }],
		['a text box', { texts: [box(150, 230)] }],
		['a strip of study tape', { tapes: [tape(150, 250)] }],
	];
	for (const [name, page] of things) {
		it(`works for ${name} alone`, () => {
			const x = lassoPage(page);
			x.r.drag([[100, 180], [320, 320]]);
			x.embed();
			assert.equal(x.clips.length, 1);
			const [cx, cy] = [x.clips[0]!.x + x.clips[0]!.width / 2, x.clips[0]!.y + x.clips[0]!.height / 2];
			assert.ok(cx > 170 && cx < 230 && cy > 235 && cy < 270, `${cx}, ${cy}`);
		});
	}
	it('a single dot gives a frame that is big enough to grab', () => {
		const x = lassoPage({ strokes: [ink([[200, 250], [200.5, 250]])] });
		x.r.drag([[150, 200], [260, 300]]);
		x.embed();
		assert.ok(x.clips[0]!.width >= 24 && x.clips[0]!.height >= 24);
	});
	it('writing in the page corner gives a frame that ends at the page', () => {
		const x = lassoPage({ strokes: [ink([[2, 2], [60, 20]])] });
		x.r.drag([[0, 0], [100, 60]]);
		x.embed();
		assert.deepEqual([x.clips[0]!.x, x.clips[0]!.y], [0, 0]);
	});
	it('embedding the same thing twice copies the same link again', () => {
		const x = lassoPage({ strokes: [word()] });
		for (let i = 0; i < 2; i++) {
			x.r.drag([[100, 200], [300, 300]]);
			x.embed();
		}
		assert.equal(x.clips.length, 1);
		assert.deepEqual(x.r.log.copied, [x.clips[0]!.id, x.clips[0]!.id]);
		assert.equal(x.r.steps(), 1);
	});
	it('after the frame was resized, embedding the writing makes a second frame', () => {
		const x = lassoPage({ strokes: [word()] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		const c = x.clips[0]!;
		x.size('br', [[c.x + c.width, c.y + c.height], [500, 500]]);
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		assert.deepEqual(x.clips.map((k) => k.name), ['Excerpt 1', 'Excerpt 2']);
	});
	it('a new frame never gets the name of one that is there', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip({ name: 'Excerpt 1', y: 600 }), clip({ name: 'Excerpt 3', y: 800 })] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		assert.equal(x.clips.at(-1)!.name, 'Excerpt 2');
	});
	it('the frame is selected instead of the writing', () => {
		const x = lassoPage({ strokes: [word()] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		assert.equal(x.r.lasso.getActiveSelection() ?? null, null);
		assert.ok(x.bar());
		assert.equal(x.frames()[0]!.hasClass('is-selected'), true);
	});
	it('undo takes the frame away, redo brings back the one the copied link points to', () => {
		const x = lassoPage({ strokes: [word()] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		x.r.undo();
		assert.equal(x.frames().length, 0);
		assert.ok(!x.bar(), 'no bar');
		x.r.redo();
		assert.ok(findClip(x.r.engine.getDocument(), clipSubpath(x.r.log.copied[0]!)));
		assert.equal(x.r.strokes.length, 1);
	});
	it('making a frame moves and changes nothing on the page', () => {
		const s = word();
		const x = lassoPage({ strokes: [s] });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		assert.equal(x.r.strokes[0], s);
	});
});

describe('a frame on the page', () => {
	for (const device of ['pen', 'touch', 'mouse'] as const) {
		it(`the ${device} selects a frame with a tap on its label and moves it by dragging`, () => {
			const x = lassoPage({ strokes: [word()], clips: [clip()] });
			x.r.tap([110, 190], { on: x.labels()[0]!, device });
			assert.ok(x.bar());
			x.pull([[110, 190], [150, 240]], { device });
			assert.deepEqual(rectOf(x.clips[0]!), [140, 250, 300, 150]);
			assert.deepEqual([x.r.strokes[0]!.points[0]!.x, x.r.strokes[0]!.points[0]!.y], [190, 300]);
			assert.equal(x.r.steps(), 1);
		});
	}
	it('the right mouse button moves nothing', () => {
		const x = lassoPage({ clips: [clip()] });
		x.pull([[110, 190], [200, 300]], { device: 'mouse', button: 2 });
		assert.equal(x.clips[0]!.x, 100);
		assert.equal(x.r.steps(), 0);
	});
	it('with "stylus only" a finger cannot move or resize a frame, the pen can', () => {
		const x = lassoPage({ clips: [clip()] }, { stylusOnly: true });
		x.pull([[110, 190], [200, 300]], { device: 'touch' });
		assert.equal(x.clips[0]!.x, 100);
		x.pull([[110, 190], [200, 190]], { device: 'pen' });
		assert.equal(x.clips[0]!.x, 190);
	});
	it('a resting hand does not move a frame', () => {
		const x = lassoPage({ clips: [clip()] });
		x.r.log.ignored.add(1);
		x.pull([[110, 190], [200, 300]], { device: 'touch' });
		assert.equal(x.clips[0]!.x, 100);
	});

	const inside: [string, Partial<NotebookPage>, (r: PageRig) => number[]][] = [
		['handwriting', { strokes: [word()] }, (r) => [r.strokes[0]!.points[0]!.x, r.strokes[0]!.points[0]!.y]],
		['a shape', { strokes: [rectShape(150, 250, 200, 280)] }, (r) => [r.strokes[0]!.shape!.handles[0]!.x, r.strokes[0]!.shape!.handles[0]!.y]],
		['a picture', { images: [picture(150, 250, 60, 40)] }, (r) => [r.page.images[0]!.x, r.page.images[0]!.y]],
		['a text box', { texts: [box(150, 250)] }, (r) => [r.page.texts![0]!.x, r.page.texts![0]!.y]],
		['study tape', { tapes: [tape(150, 250)] }, (r) => [r.tapes[0]!.points[0]!.x, r.tapes[0]!.points[0]!.y]],
	];
	for (const [name, page, where] of inside) {
		it(`${name} inside moves along exactly; undo and redo move both`, () => {
			const x = lassoPage({ ...page, clips: [clip()] });
			const item = () => [x.r.page.strokes, x.r.page.images, x.r.page.texts ?? [], x.r.tapes].flat()[0]!;
			const original = item();
			const copy = structuredClone(original);
			x.pull([[110, 190], [133, 231]]);
			assert.deepEqual(where(x.r), [173, 291]);
			x.r.undo();
			assert.deepEqual(where(x.r), [150, 250]);
			assert.deepEqual(rectOf(x.clips[0]!), [100, 200, 300, 150]);
			x.r.redo();
			assert.deepEqual(where(x.r), [173, 291]);
			assert.deepEqual(rectOf(x.clips[0]!), [123, 241, 300, 150]);
			assert.deepEqual(original, copy, 'the original in the history is untouched');
		});
	}
	const locked: [string, Partial<NotebookPage>][] = [
		['handwriting', { strokes: [{ ...word(), isLocked: true }] }],
		['shape', { strokes: [(() => { const s = rectShape(150, 250, 200, 280); return { ...s, shape: { ...s.shape!, isLocked: true } }; })()] }],
		['picture', { images: [picture(150, 250, 60, 40, { isLocked: true })] }],
		['text box', { texts: [box(150, 250, { isLocked: true })] }],
	];
	for (const [name, page] of locked) {
		it(`a locked ${name} stays when its frame is moved`, () => {
			const x = lassoPage({ ...page, clips: [clip()] });
			const before = structuredClone([x.r.page.strokes, x.r.page.images, x.r.page.texts ?? []]);
			x.pull([[110, 190], [210, 290]]);
			assert.equal(x.clips[0]!.x, 200);
			assert.deepEqual([x.r.page.strokes, x.r.page.images, x.r.page.texts ?? []], before);
		});
	}
	const edges: [string, XY, number[]][] = [
		['left', [-900, 190], [0, 200]], ['right', [2000, 190], [494, 200]], ['top', [110, -900], [100, 0]], ['bottom', [110, 3000], [100, 973]],
	];
	for (const [name, to, want] of edges) {
		it(`dragged far over the ${name} edge, the frame stops there and its contents keep their place in it`, () => {
			const x = lassoPage({ strokes: [word()], clips: [clip()] });
			x.pull([[110, 190], to]);
			const c = x.clips[0]!;
			assert.deepEqual([c.x, c.y, c.width, c.height], [...want, 300, 150]);
			const s = x.r.strokes[0]!.points[0]!;
			assert.ok(near(s.x - c.x, 50, 1e-6) && near(s.y - c.y, 50, 1e-6));
		});
	}
	it('dragged to the edge and back again, nothing has shifted', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip()] });
		x.pull([[110, 190], [-700, 190], [115, 190]]);
		assert.deepEqual(rectOf(x.clips[0]!), [105, 200, 300, 150]);
		assert.ok(near(x.r.strokes[0]!.points[0]!.x, 155, 1e-6));
	});
	it('a frame that overlaps stays where it is; only contents and the dragged frame move', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip(), clip({ x: 140, y: 240 })] });
		x.pull([[110, 190], [160, 190]]);
		assert.deepEqual(x.clips.map((c) => c.x), [150, 140]);
	});
	it('contents under the frame on the way are not picked up', () => {
		const other = ink([[500, 270], [520, 270]]);
		const x = lassoPage({ strokes: [word(), other], clips: [clip()] });
		x.pull([[110, 190], [360, 190], [110, 220]]);
		assert.equal(x.r.strokes.find((s) => s.id === other.id)!.points[0]!.x, 500);
	});
	it('a tap that shakes a little selects and does not move', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip()] });
		x.pull([[110, 190], [112, 192]]);
		assert.equal(x.clips[0]!.x, 100);
		assert.ok(x.bar());
		assert.equal(x.r.steps(), 0);
	});
	it('zoomed in, a small drag already counts: the slop is measured on screen', () => {
		const x = lassoPage({ clips: [clip()] });
		x.r.pc.setZoom(4);
		x.pull([[110, 190], [112, 190]]);
		assert.equal(x.clips[0]!.x, 102);
	});
	for (const how of ['pointercancel', 'tool change', 'pinch', 'undo button'] as const) {
		it(`a drag interrupted by a ${how} leaves one clean step, and the next drag works`, () => {
			const x = lassoPage({ strokes: [word()], clips: [clip()] });
			const label = x.labels()[0]!;
			x.r.down([110, 190], { on: label });
			x.r.move([160, 190], { on: label });
			if (how === 'pointercancel') x.r.cancel([160, 190], { on: label });
			if (how === 'tool change') x.r.tool('pen');
			if (how === 'pinch') x.r.pc.cancelCurrentStroke();
			x.r.undo();
			assert.equal(x.clips[0]!.x, 100, 'one undo leads back');
			assert.equal(x.r.strokes[0]!.points[0]!.x, 150);
			x.r.up([160, 190], { on: label });
			x.r.tool('lasso');
			x.pull([[110, 190], [130, 190]]);
			assert.equal(x.clips[0]!.x, 120);
			assert.equal(x.r.steps(), 1);
		});
	}
	it('moving the pointer over a label without a press does nothing', () => {
		const x = lassoPage({ clips: [clip()] });
		dispatch(x.labels()[0]!, 'pointermove', { clientX: 400, clientY: 400, pointerType: 'mouse', buttons: 0 });
		assert.equal(x.clips[0]!.x, 100);
	});
	it('a frame without contents can be moved too', () => {
		const x = lassoPage({ clips: [clip()] });
		x.pull([[110, 190], [120, 200]]);
		assert.deepEqual(rectOf(x.clips[0]!), [110, 210, 300, 150]);
	});
	it('moving writing with a normal lasso leaves the frame where it is', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip()] });
		x.r.drag([[120, 220], [300, 300]]);
		x.r.drag([[200, 255], [200, 555]]);
		assert.equal(x.r.strokes[0]!.points[0]!.y, 550);
		assert.deepEqual(rectOf(x.clips[0]!), [100, 200, 300, 150]);
	});
	it('the pen writes through a frame, the eraser erases in it; the frame does not change', () => {
		const c = clip();
		const x = lassoPage({ clips: [c] }, { tool: 'pen' });
		x.r.drag([[80, 210], [380, 330]]);
		assert.equal(x.r.strokes.length, 1);
		x.r.tool('eraser', { eraserMode: 'stroke' });
		x.r.drag([[200, 200], [200, 330]]);
		assert.equal(x.r.strokes.length, 0);
		assert.deepEqual(x.clips, [c]);
	});
	it('a press on the page ends the selection of a frame', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		assert.ok(x.bar());
		x.r.down([600, 900]);
		assert.ok(!x.bar(), 'no bar');
		assert.equal(x.r.find('betternotebook-lasso-handle').length, 0);
	});
	it('another tool ends the selection of a frame: no bar or handle is in the way of the pen', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		x.r.tool('pen');
		assert.ok(!x.bar());
		assert.equal(x.r.find('betternotebook-lasso-handle').length, 0);
		x.r.tool('lasso');
		assert.ok(!x.bar(), 'and it does not come back by itself');
	});
	it('selecting another frame moves the bar and the handles over to it', () => {
		const x = lassoPage({ clips: [clip(), clip({ y: 600 })] });
		x.select(0);
		x.select(1);
		assert.equal(x.r.find('betternotebook-clip-bar').length, 1);
		assert.deepEqual(x.frames().map((f) => f.hasClass('is-selected')), [false, true]);
		assert.equal(x.handle('tl').style.top, '593px');
	});
	it('the label goes inside a frame at the top of the page', () => {
		const x = lassoPage({ clips: [clip({ y: 5 }), clip({ y: 300 })] });
		assert.deepEqual(x.labels().map((l) => l.hasClass('is-inside')), [true, false]);
	});
	it('frames can be hidden while writing and still show with the lasso', () => {
		const x = lassoPage({ clips: [clip()] });
		x.r.pc.setClipsShown(false);
		const root = x.r.find('betternotebook-clip-overlay')[0]!;
		assert.equal(root.hasClass('is-shown'), true);
		x.r.tool('pen');
		assert.equal(root.hasClass('is-shown'), false);
		x.r.tool('lasso');
		assert.equal(root.hasClass('is-shown'), true);
	});
	it('a link from a note flashes its frame for a moment, only the newest one', () => {
		const x = lassoPage({ clips: [clip({ id: 'one' }), clip({ id: 'two', y: 600 })] });
		x.r.pc.flashClip('one');
		x.r.pc.flashClip('two');
		assert.deepEqual(x.frames().map((f) => f.hasClass('is-flashing')), [false, true]);
		x.r.win.wait(3000);
		assert.deepEqual(x.frames().map((f) => f.hasClass('is-flashing')), [false, false]);
		x.r.pc.flashClip('gone');
		assert.equal(x.r.find('is-flashing').length, 0);
	});
	it('closing the page in the middle of a drag keeps what was moved as one step', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip()] });
		const label = x.labels()[0]!;
		x.r.down([110, 190], { on: label });
		x.r.move([160, 190], { on: label });
		x.r.destroy();
		assert.equal(x.clips[0]!.x, 150);
		assert.equal(x.r.steps(), 1);
		assert.equal(x.r.win.listenerCount(), 0);
	});
	it('frames are never painted onto the page itself', () => {
		const x = lassoPage({ clips: [clip({ name: 'Secret name' })] });
		x.r.win.frame();
		assert.equal(x.r.canvas.calls.some((c) => JSON.stringify(c.args).includes('Secret name')), false);
		assert.equal(x.r.canvas.calls.some((c) => c.op === 'strokeRect'), false);
	});
});

describe('changing the area of a frame', () => {
	const start: Record<ClipCorner, XY> = { tl: [100, 200], tr: [400, 200], br: [400, 350], bl: [100, 350] };
	const by20: Record<ClipCorner, number[]> = {
		tl: [120, 230, 280, 120], tr: [100, 230, 320, 120], br: [100, 200, 320, 180], bl: [120, 200, 280, 180],
	};
	const smallest: Record<ClipCorner, number[]> = {
		tl: [376, 326, 24, 24], tr: [100, 326, 24, 24], br: [100, 200, 24, 24], bl: [376, 200, 24, 24],
	};
	const largest: Record<ClipCorner, number[]> = {
		tl: [0, 0, 400, 350], tr: [100, 0, 694, 350], br: [100, 200, 694, 923], bl: [0, 200, 400, 923],
	};
	for (const corner of ['tl', 'tr', 'br', 'bl'] as const) {
		const [sx, sy] = start[corner];
		it(`corner ${corner}: the opposite corner stays, contents stay, one step`, () => {
			const x = lassoPage({ strokes: [word()], clips: [clip()] });
			x.select();
			x.size(corner, [start[corner], [sx + 20, sy + 30]]);
			assert.deepEqual(rectOf(x.clips[0]!), by20[corner]);
			assert.equal(x.r.strokes[0]!.points[0]!.x, 150);
			assert.equal(x.r.steps(), 1);
			assert.deepEqual(rectOf(x.clips[0]!), [100, 200, 300, 150]);
		});
		it(`corner ${corner}: pulled across the frame it stops at the smallest size and does not flip`, () => {
			const x = lassoPage({ clips: [clip()] });
			x.select();
			const far: XY = [corner.endsWith('l') ? 780 : 1, corner.startsWith('t') ? 1100 : 1];
			x.size(corner, [start[corner], far]);
			assert.deepEqual(rectOf(x.clips[0]!), smallest[corner]);
		});
		it(`corner ${corner}: pulled off the page it stops at the page edge`, () => {
			const x = lassoPage({ clips: [clip()] });
			x.select();
			x.size(corner, [start[corner], [corner.endsWith('l') ? -500 : 5000, corner.startsWith('t') ? -500 : 5000]]);
			assert.deepEqual(rectOf(x.clips[0]!), largest[corner]);
		});
	}
	it('a tap on a corner is no step', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		x.r.tap([400, 350], { on: x.handle('br') });
		assert.equal(x.r.steps(), 0);
	});
	it('the frame, label and handles follow while the corner is dragged', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		const h = x.handle('tl');
		x.r.down([100, 200], { on: h });
		x.r.move([60, 150], { on: h });
		const f = x.frames()[0]!;
		assert.deepEqual([f.style.left, f.style.top, f.style.width, f.style.height], ['60px', '150px', '340px', '200px']);
		assert.deepEqual([x.labels()[0]!.style.left, x.labels()[0]!.style.top], ['60px', '150px']);
		assert.equal(x.handle('br').style.left, '393px');
	});
	it('undo in the middle of a resize gives the old area and the handles still work', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		x.r.down([400, 350], { on: x.handle('br') });
		x.r.move([500, 450], { on: x.handle('br') });
		x.r.undo();
		assert.deepEqual(rectOf(x.clips[0]!), [100, 200, 300, 150]);
		x.select();
		x.size('br', [[400, 350], [410, 350]]);
		assert.equal(x.clips[0]!.width, 310);
	});
	it('what lies in the frame after it grew moves with it from then on', () => {
		const x = lassoPage({ strokes: [ink([[500, 250], [540, 250]])], clips: [clip()] });
		x.pull([[110, 190], [110, 210]]);
		assert.equal(x.r.strokes[0]!.points[0]!.y, 250, 'not inside yet');
		x.size('br', [[400, 370], [600, 370]]);
		x.pull([[110, 210], [110, 220]]);
		assert.equal(x.r.strokes[0]!.points[0]!.y, 260);
	});
});

describe('the bar of a selected frame', () => {
	const renaming = (names: string[]): RigOptions => ({ events: { onRenameClip: (_c: PageClip, done: (n: string) => void) => names.forEach(done) } });
	it('Copy link copies the same link every time, without a step', () => {
		const x = lassoPage({ clips: [clip({ id: 'abc' })] });
		x.select();
		x.press('copy');
		x.press('copy');
		assert.deepEqual(x.r.log.copied, ['abc', 'abc']);
		assert.equal(x.r.steps(), 0);
	});
	it('Rename changes the label and keeps the link, the area and the selection', () => {
		const x = lassoPage({ clips: [clip({ id: 'abc' })] }, renaming(['Pythagoras']));
		x.select();
		x.press('rename');
		assert.equal(labelText(x.labels()[0]!), 'Pythagoras');
		assert.deepEqual(x.clips, [{ ...clip(), id: 'abc', name: 'Pythagoras' }]);
		assert.ok(x.bar());
		assert.equal(x.r.steps(), 1);
	});
	it('the old name again is no step', () => {
		const x = lassoPage({ clips: [clip()] }, renaming(['Trick']));
		x.select();
		x.press('rename');
		assert.equal(x.r.steps(), 0);
	});
	it('a name typed after the frame was undone changes nothing', () => {
		let done: (n: string) => void = () => {};
		const x = lassoPage({ strokes: [word()] }, { events: { onRenameClip: (_c: PageClip, d: (n: string) => void) => void (done = d) } });
		x.r.drag([[100, 200], [300, 300]]);
		x.embed();
		x.press('rename');
		x.r.undo();
		done('Late');
		assert.deepEqual(x.clips, []);
		assert.equal(x.r.engine.canRedo(), true);
	});
	it('a name with HTML is shown as typed and adds no element', () => {
		const evil = '<img src=x onerror=alert(1)>';
		const x = lassoPage({ clips: [clip()] }, renaming([evil]));
		x.select();
		x.press('rename');
		assert.equal(labelText(x.labels()[0]!), evil);
		assert.equal(x.labels()[0]!.findAll('betternotebook-clip-label-text')[0]!.children.length, 0);
	});
	it('Remove frame keeps the writing, says so, and undo makes the link work again', () => {
		const x = lassoPage({ strokes: [word()], clips: [clip({ id: 'abc' }), clip({ y: 600 })] });
		x.select();
		Notice.shown.length = 0;
		x.press('remove');
		assert.equal(x.clips.length, 1);
		assert.equal(x.r.strokes.length, 1);
		assert.ok(!x.bar(), 'no bar');
		assert.match(Notice.shown.join(), /handwriting stays/);
		x.r.undo();
		assert.ok(findClip(x.r.engine.getDocument(), '#clip-abc'));
		assert.equal(x.frames().length, 2);
	});
	it('a press on the bar does not reach the page below', () => {
		const x = lassoPage({ clips: [clip()] });
		x.select();
		const b = x.bar()!.findAll('betternotebook-lasso-action-btn')[0]!;
		dispatch(b, 'pointerdown', { clientX: 200, clientY: 190 });
		assert.ok(x.bar(), 'still selected');
		assert.equal(x.r.lasso.isLassoDrawing, false);
	});
	it('the bar stands above the frame, and below it when there is no room', () => {
		const x = lassoPage({ clips: [clip({ y: 400 }), clip({ y: 10 })] });
		x.select(0);
		assert.equal(x.bar()!.hasClass('is-above'), true);
		assert.ok(parseFloat(x.bar()!.style.top!) < 400);
		x.select(1);
		assert.equal(x.bar()!.hasClass('is-above'), false);
		assert.ok(parseFloat(x.bar()!.style.top!) > 160);
	});
});

describe('where a frame can be', () => {
	const cuts: [string, Partial<PageClip>, number[] | null][] = [
		['inside', {}, [100, 200, 300, 150]], ['over the left edge', { x: -50 }, [0, 200, 250, 150]], ['over the top', { y: -20 }, [100, 0, 300, 130]],
		['larger than the page on every side', { x: -10, y: -10, width: 5000, height: 5000 }, [0, 0, 794, 1123]],
		['right of the page', { x: 794 }, null], ['above the page', { y: -150 }, null], ['with only a hair on the page', { x: 793.5 }, null],
	];
	for (const [name, over, want] of cuts) {
		it(`a frame ${name} shows ${want ? 'only what is on the page' : 'nothing'}`, () => {
			const c = cutClip(clip(over), A4);
			assert.deepEqual(c && rectOf(c), want);
		});
	}
	it('cutting keeps the name and the link and leaves the saved frame alone', () => {
		const c = clip({ x: -50, id: 'abc' });
		assert.deepEqual([cutClip(c, A4)!.id, cutClip(c, A4)!.name, c.x], ['abc', 'Trick', -50]);
	});
	it('a frame larger than the page is fitted to it', () => {
		assert.deepEqual(rectOf(fitClip(clip({ x: 50, width: 2000, height: 3000 }), A4)), [0, 0, 794, 1123]);
	});
	it('on a page smaller than the smallest frame everything stays finite and starts at the corner', () => {
		const c = fitClip(clip(), { width: 10, height: 10 });
		assert.deepEqual([c.x, c.y], [0, 0]);
		const s = resizeClip(clip({ x: 0, y: 0, width: 10, height: 10 }), 'br', 500, 500, { width: 10, height: 10 });
		assert.ok(s.width > 0 && s.height > 0);
	});
	const layout = () => ({ width: 80, height: 20 }) as Layout;
	const page = (over: Partial<NotebookPage>) => ({ strokes: [], images: [], ...over }) as unknown as NotebookPage;
	it('something whose centre lies exactly on the frame counts as inside', () => {
		const got = itemsInClip(page({ images: [picture(50, 220, 100, 40), picture(48, 220, 100, 40)] }), clip(), layout);
		assert.deepEqual(got.images.map((i) => i.x), [50]);
	});
	it('a turned picture counts by its centre', () => {
		const got = itemsInClip(page({ images: [picture(60, 220, 100, 40, { rotation: 1 })] }), clip(), layout);
		assert.equal(got.images.length, 1);
	});
	it('a long line that only passes through the frame stays behind', () => {
		const got = itemsInClip(page({ strokes: [ink([[380, 250], [790, 250]])] }), clip(), layout);
		assert.equal(got.strokes.length, 0);
	});
	it('a shape counts by the middle of what is drawn, not by its first point', () => {
		const got = itemsInClip(page({ strokes: [rectShape(90, 190, 200, 300), rectShape(390, 340, 600, 500)] }), clip(), layout);
		assert.equal(got.strokes.length, 1);
	});
	it('a page without text boxes and tape works', () => {
		assert.deepEqual(itemsInClip(page({}), clip(), layout), { strokes: [], images: [], texts: [], tapes: [] });
	});
});

describe('links to excerpts and pages', () => {
	const notebook = (n: number): NotebookDocument => {
		const e = new NotebookEngine();
		while (e.getPages().length < n) e.createPage();
		return e.getDocument();
	};
	for (const [ref, ok] of [
		['#clip-abc1', true], ['clip-abc1', true], ['#CLIP-ABC1', true], [' #clip-abc ', true], ['#clip-', false], ['#clip', false], ['#clip-a b', false],
		['#clip-../../x', false], ['#clip-a#clip-b', false], ['#my clip-abc', false], ['', false], ['#clip-<script>', false],
	] as const) it(`${JSON.stringify(ref)} is ${ok ? 'a' : 'no'} link to an excerpt`, () => assert.equal(isClipRef(ref), ok));
	it('a link leads to the page the frame is on now, also after a page before it was deleted', () => {
		const d = notebook(3);
		d.pages[1]!.clips = [clip({ id: 'abc' })];
		const target = d.pages[1]!;
		d.pages.splice(0, 1);
		assert.equal(findEmbeddedPage(d, '#clip-abc'), target);
	});
	it('ids are told apart by upper and lower case, so no other frame is shown', () => {
		const d = notebook(1);
		d.pages[0]!.clips = [clip({ id: 'abc' })];
		assert.equal(findClip(d, '#clip-ABC'), null);
	});
	it('names of built-in properties are no frames', () => {
		const d = notebook(2);
		for (const id of ['constructor', 'toString', 'prototype']) assert.equal(findClip(d, `#clip-${id}`), null);
	});
	for (const [ref, index] of [
		['#1', 0], ['#3', 2], ['#Page 2', 1], ['#Seite 2', 1], ['#p. 3', 2], ['#  2 ', 1], ['#Seite%202', 1],
		['#0', -1], ['#clip-2', -1], ['#4', -1], ['#2.5', -1], ['#1e1', -1], ['#99999999999999999999999', -1], ['#Page', -1],
	] as const) {
		it(`"${ref}" shows ${index < 0 ? 'no page' : `page ${index + 1}`} of three`, () => {
			const d = notebook(3);
			assert.equal(findEmbeddedPage(d, ref), index < 0 ? null : d.pages[index]);
		});
	}
	it('a title that is a number wins over the page with that number', () => {
		const d = notebook(3);
		d.pages[2]!.title = '1';
		assert.equal(findEmbeddedPage(d, '#1'), d.pages[2]);
	});
	it('titles are found with spaces around them, in any case, with umlauts and encoded', () => {
		const d = notebook(3);
		d.pages[1]!.title = '  Übung Größen ';
		for (const ref of ['#übung größen', '#%C3%9Cbung%20Gr%C3%B6%C3%9Fen']) assert.equal(findEmbeddedPage(d, ref), d.pages[1]);
	});
	it('a title that ends in a number is found before the number is read as a page', () => {
		const d = notebook(3);
		d.pages[0]!.title = 'Chapter 3';
		assert.equal(findEmbeddedPage(d, '#Chapter 3'), d.pages[0]);
	});
	for (const title of ['100%', '50% off', '%zz']) {
		it(`the page titled "${title}" can be embedded`, { todo: 'BUG: findEmbeddedPage throws "URI malformed" for a percent sign in the link' }, () => {
			const d = notebook(2);
			d.pages[1]!.title = title;
			assert.equal(findEmbeddedPage(d, `#${title}`), d.pages[1]);
		});
	}
	it('an absurdly long link does not freeze the note', () => {
		const d = notebook(2);
		const t0 = process.hrtime.bigint();
		for (const ref of [`#${'1'.repeat(100000)}x`, `#${'a'.repeat(100000)}`, `#clip-${'a'.repeat(100000)}!`]) assert.equal(findEmbeddedPage(d, ref), null);
		assert.ok(Number(process.hrtime.bigint() - t0) < 1e9);
	});
});

// ── in a note ────────────────────────────────────────────────────────────

/** Pictures load at once, or fail for a broken source. */
class LoadedImage {
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	complete = true;
	naturalWidth = 100;
	naturalHeight = 50;
	private from = '';
	get src() { return this.from; }
	set src(v: string) {
		this.from = v;
		if (v.includes('broken')) this.naturalWidth = 0;
		queueMicrotask(() => (v.includes('broken') ? this.onerror?.() : this.onload?.()));
	}
}

interface NoteOptions { print?: boolean; width?: string; room?: number; dpr?: number; file?: string; app?: App; hidden?: boolean }

/** One embed in a note, wired like Obsidian does it. */
async function note(doc: NotebookEngine | string, subpath: string, o: NoteOptions = {}) {
	const g = globalThis as Record<string, unknown>;
	g.Image = LoadedImage;
	let seen: (e: { isIntersecting: boolean }[]) => void = () => {};
	let resized: () => void = () => {};
	let live = 0;
	const observer = (keep: (f: never) => void) => class {
		constructor(f: never) { keep(f); }
		observe() { live++; }
		disconnect() { live--; }
	};
	const saved = [g.IntersectionObserver, g.ResizeObserver];
	g.IntersectionObserver = observer((f) => void (seen = f));
	g.ResizeObserver = observer((f) => void (resized = f));
	const root = new FakeElement();
	if (o.print) root.addClass('print');
	const el = root.createDiv() as FakeElement & { clientWidth: number };
	el.clientWidth = o.room ?? 1000;
	if (o.width) el.setAttribute('width', o.width);
	const file = Object.assign(new TFile(), { path: 'Maths.bnp', basename: 'Maths' });
	const state = { text: o.file ?? '', reads: 0 };
	let modified: (f: { path: string }) => void = () => {};
	const read = () => state.text || (typeof doc === 'string' ? doc : doc.serialize());
	const app = Object.assign(o.app ?? new App(), {
		vault: { on: (_n: string, f: typeof modified) => { modified = f; return {}; }, cachedRead: async () => { state.reads++; return read(); }, getAbstractFileByPath: () => null },
		metadataCache: { getFirstLinkpathDest: () => null },
	});
	const opened: [string, string, boolean][] = [];
	const view = new NotebookPageEmbed({ app, containerEl: el } as unknown as EmbedContext, file, subpath, (f, s, leaf) => opened.push([f.path, s, leaf]));
	const clicks: ((e: unknown) => void)[] = [];
	(view as unknown as Record<string, unknown>).registerDomEvent = (_el: unknown, type: string, f: (e: unknown) => void) => { if (type === 'click') clicks.push(f); };
	view.onload();
	[g.IntersectionObserver, g.ResizeObserver] = saved;
	const canvas = el.findAll('betternotebook-embed-canvas')[0] as FakeElement & { width: number; height: number };
	const rec = recordingContext();
	(rec.values as { canvas: unknown }).canvas = canvas;
	Object.defineProperty(canvas, 'getContext', { value: () => rec.ctx });
	Object.defineProperty(canvas, 'ownerDocument', { value: { defaultView: { devicePixelRatio: o.dpr ?? 1 } } });
	await view.loadFile();
	if (!o.hidden) seen([{ isIntersecting: true }]);
	const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
	return {
		view, el, canvas, calls: rec.calls, state, opened, flush, app,
		caption: () => el.findAll('betternotebook-embed-caption')[0]!.textContent,
		error: () => el.hasClass('is-error'),
		scrollTo: (on: boolean) => seen([{ isIntersecting: on }]),
		resize: (w: number) => { el.clientWidth = w; resized(); },
		async modify(path = 'Maths.bnp') { modified({ path }); await flush(); },
		click() { let stopped = 0; clicks.forEach((f) => f({ preventDefault: () => stopped++, stopPropagation: () => stopped++ })); return stopped; },
		observers: () => live,
		drawn: (op: string) => rec.calls.filter((c) => c.op === op),
		/** Page point at the left top of the picture, and the scale. */
		view0() {
			const t = rec.calls.filter((c) => c.op === 'setTransform' && c.args[0] !== 1).map((c) => c.args as number[]).at(-1) ?? rec.calls.filter((c) => c.op === 'setTransform').map((c) => c.args as number[]).find((a) => a[4] !== 0 || a[5] !== 0) ?? [1, 0, 0, 1, 0, 0];
			return { scale: t[0]!, x: Math.abs(-t[4]! / t[0]!), y: Math.abs(-t[5]! / t[0]!) };
		},
	};
}
const RULING = '#e2e8f0';
function maths(page: Partial<NotebookPage> = {}): NotebookEngine {
	const e = new NotebookEngine();
	Object.assign(e.getPages()[0]!, { strokes: [ink([[150, 250], [200, 250]], { style: { color: '#112233' } } as never)], clips: [clip({ id: 'abc' })], ...page });
	return e;
}

describe('a whole page in a note', () => {
	for (const [format, orientation, w, h] of [['a4', 'portrait', 794, 1123], ['a4', 'landscape', 1123, 794], ['a5', 'portrait', 559, 794]] as const) {
		it(`${format} ${orientation} has its own proportions and is as large as the paper when there is room`, async () => {
			const n = await note(maths({ format, orientation }), '#1', { room: 3000 });
			assert.equal(Math.round(parseFloat(n.canvas.style.width!)), w);
			assert.ok(near(parseFloat(n.canvas.style.height!), h, 1), n.canvas.style.height);
		});
	}
	it('a page from a PDF has the size of its PDF page', async () => {
		const n = await note(maths({ size: { width: 960, height: 540 } }), '#1', { room: 3000 });
		assert.deepEqual([n.canvas.style.width, n.canvas.style.height], ['960px', '540px']);
	});
	it('gets smaller in a narrow note, and a wide |width never makes it larger than the paper', async () => {
		assert.equal((await note(maths(), '#1', { room: 397 })).canvas.style.width, '397px');
		assert.equal((await note(maths(), '#1', { width: '300' })).canvas.style.width, '300px');
		assert.equal((await note(maths(), '#1', { width: '5000', room: 6000 })).canvas.style.width, '794px');
	});
	for (const width of ['abc', '-300', 'NaN', '0']) {
		it(`a width of "${width}" still shows the page`, async () => {
			const n = await note(maths(), '#1', { width });
			assert.ok(parseFloat(n.canvas.style.width!) >= 1);
			assert.ok(n.canvas.width >= 1 && n.canvas.height >= 1, `${n.canvas.width} x ${n.canvas.height}`);
		});
	}
	it('is sharp on a high resolution screen but never needs a giant picture', async () => {
		assert.equal((await note(maths(), '#1', { width: '400', dpr: 2 })).canvas.width, 800);
		const huge = await note(maths({ size: { width: 9000, height: 3000 } }), '#1', { room: 9000, dpr: 3 });
		assert.ok(huge.canvas.width <= 1600);
		assert.ok(near(huge.canvas.width / huge.canvas.height, 3, 0.01));
	});
	it('without a page in the link the first page shows', async () => {
		assert.equal((await note(maths(), '')).caption(), 'Maths · Page 1');
	});
	it('shows pictures, text boxes and ink together', async () => {
		const n = await note(maths({ images: [picture(10, 10)], texts: [box(100, 100)] }), '#1');
		assert.equal(n.drawn('drawImage').length, 1);
		assert.deepEqual(n.drawn('fillText').map((c) => c.args[0]), ['word']);
		assert.ok(n.calls.some((c) => c.strokeStyle === '#112233' || c.fillStyle === '#112233'));
	});
	it('a picture that cannot be loaded does not keep the page from showing', async () => {
		const n = await note(maths({ images: [picture(10, 10, 100, 80, { src: 'broken.png' } as Partial<PageImage>)] }), '#1');
		assert.equal(n.error(), false);
		assert.equal(n.drawn('drawImage').length, 0);
		assert.ok(n.calls.some((c) => c.strokeStyle === '#112233' || c.fillStyle === '#112233'));
	});
	it('notes show what is under study tape', async () => {
		const n = await note(maths({ tapes: [tape(150, 250)] }), '#1');
		assert.equal(n.calls.some((c) => c.strokeStyle === '#FDE9A9' || c.fillStyle === '#FDE9A9'), false);
	});
	it('the frames of excerpts are not in it', async () => {
		const n = await note(maths(), '#1');
		assert.equal(JSON.stringify(n.calls.map((c) => c.args.filter((a) => typeof a !== 'object'))).includes('Trick'), false);
		assert.equal(n.el.hasClass('is-clip'), false);
	});
	it('a page that is gone is named, with the link, instead of an empty space', async () => {
		const n = await note(maths(), '#7');
		assert.equal(n.error(), true);
		assert.match(n.caption(), /Maths#7: page not found/);
		assert.equal(n.calls.length, 0);
	});
});

describe('an excerpt in a note', () => {
	it('shows exactly the framed part, in its original size', async () => {
		const n = await note(maths(), '#clip-abc');
		assert.deepEqual([n.canvas.style.width, n.canvas.style.height], ['300px', '150px']);
		const v = n.view0();
		assert.deepEqual([v.x, v.y], [100, 200]);
	});
	it('enlarged with |600 it shows the same part, twice as large', async () => {
		const n = await note(maths(), '#clip-abc', { width: '600' });
		assert.deepEqual([n.canvas.width, n.canvas.height], [600, 300]);
		assert.deepEqual(n.view0(), { scale: 2, x: 100, y: 200 });
	});
	it('in a narrow note it shrinks with its proportions', async () => {
		const n = await note(maths(), '#clip-abc', { room: 150 });
		assert.deepEqual([n.canvas.style.width, n.canvas.style.height], ['150px', '75px']);
	});
	it('follows the width of the note while the window is resized', async () => {
		const n = await note(maths(), '#clip-abc');
		n.resize(200);
		assert.equal(n.canvas.style.width, '200px');
		const calls = n.calls.length;
		n.resize(200.4);
		assert.equal(n.calls.length, calls, 'nothing to redraw for less than a pixel');
		n.resize(900);
		assert.equal(n.canvas.style.width, '300px');
	});
	for (const background of ['ruled', 'grid', 'dotted', 'cornell', 'music', 'weekly'] as const) {
		it(`leaves out the ${background} paper, which a whole page shows`, async () => {
			const paint = (n: Awaited<ReturnType<typeof note>>) => n.calls.filter((c) => c.op === 'stroke' || c.op === 'fill' || c.op === 'fillRect' || c.op === 'arc').length;
			const [bare, ex] = [await note(maths({ background: 'blank' } as Partial<NotebookPage>), '#clip-abc'), await note(maths({ background }), '#clip-abc')];
			assert.equal(paint(ex), paint(bare));
			assert.equal(ex.calls.some((c) => c.op === 'stroke' && c.strokeStyle === RULING), false);
			assert.ok(paint(await note(maths({ background }), '#1')) > paint(await note(maths({ background: 'blank' } as Partial<NotebookPage>), '#1')));
		});
	}
	it('has white paper, also in the dark theme', async () => {
		const n = await note(maths(), '#clip-abc');
		const first = n.drawn('fillRect')[0]!;
		assert.equal(first.fillStyle, '#ffffff');
		assert.deepEqual(first.args, [0, 0, 300, 150]);
	});
	it('keeps a picture that is used as paper', async () => {
		const n = await note(maths({ background: 'image', backgroundImage: picture(0, 0, 794, 1123) }), '#clip-abc');
		assert.equal(n.drawn('drawImage').length, 1);
	});
	it('has no caption; notebook and name are in the tooltip, as plain text', async () => {
		const n = await note(maths({ clips: [clip({ id: 'abc', name: '"><img src=x onerror=alert(1)>' })] }), '#clip-abc');
		assert.equal(n.caption(), '');
		assert.equal(n.el.getAttribute('title'), 'Maths · "><img src=x onerror=alert(1)>');
		assert.deepEqual(n.el.children.map((c) => c.tag), ['div', 'div']);
	});
	it('two notes with two links show two parts of the same page', async () => {
		const e = maths({ clips: [clip({ id: 'abc' }), clip({ id: 'def', x: 10, y: 20, width: 50, height: 60 })] });
		const [a, b] = [await note(e, '#clip-abc'), await note(e, '#clip-def')];
		assert.deepEqual([a.canvas.style.width, b.canvas.style.width], ['300px', '50px']);
	});
	it('more writing inside the frame shows after the notebook was saved', async () => {
		const e = maths();
		const n = await note(e, '#clip-abc');
		n.calls.length = 0;
		e.getPages()[0]!.strokes.push(ink([[160, 300], [180, 300]], { style: { color: '#abcdef' } } as never));
		await n.modify();
		assert.ok(n.calls.some((c) => c.strokeStyle === '#abcdef' || c.fillStyle === '#abcdef'));
	});
	it('a saved change of another file is none of its business', async () => {
		const n = await note(maths(), '#clip-abc');
		const reads = n.state.reads;
		await n.modify('Physics.bnp');
		assert.equal(n.state.reads, reads);
	});
	it('a renamed frame has its new name in the tooltip, a resized one its new size', async () => {
		const e = maths();
		const n = await note(e, '#clip-abc');
		e.getPages()[0]!.clips = [clip({ id: 'abc', name: 'New', width: 120, height: 60 })];
		await n.modify();
		assert.equal(n.el.getAttribute('title'), 'Maths · New');
		assert.deepEqual([n.canvas.style.width, n.canvas.style.height], ['120px', '60px']);
	});
	it('says so when its frame or page is deleted, and never shows other content instead', async () => {
		const e = maths();
		e.createPage();
		const n = await note(e, '#clip-abc');
		e.deletePage(e.getPages()[0]!.id);
		n.calls.length = 0;
		await n.modify();
		assert.equal(n.error(), true);
		assert.match(n.caption(), /excerpt not found/);
		assert.equal(n.el.hasClass('is-clip'), false);
		n.resize(400);
		assert.equal(n.calls.length, 0);
	});
	it('a frame copied with its page keeps the link on the original', async () => {
		const e = maths();
		const copy = e.duplicatePage(e.getPages()[0]!.id)!;
		copy.strokes = [];
		copy.clips = copy.clips!.map((c) => ({ ...c, name: 'Copy' }));
		const n = await note(e, '#clip-abc');
		assert.equal(n.el.getAttribute('title'), 'Maths · Trick');
	});
	it('waits with drawing until it is scrolled into view', async () => {
		const n = await note(maths(), '#clip-abc', { hidden: true });
		assert.equal(n.calls.length, 0);
		n.scrollTo(true);
		assert.ok(n.calls.length > 0);
	});
	it('a click opens the notebook at the excerpt, with Ctrl in a new tab, and not the link below it', async () => {
		const n = await note(maths(), '#clip-abc');
		assert.equal(n.click(), 2);
		const plain = Keymap.isModEvent;
		(Keymap as { isModEvent: () => unknown }).isModEvent = () => 'tab';
		try {
			n.click();
		} finally {
			(Keymap as { isModEvent: () => unknown }).isModEvent = plain;
		}
		assert.deepEqual(n.opened, [['Maths.bnp', '#clip-abc', false], ['Maths.bnp', '#clip-abc', true]]);
	});
	it('closing the note frees the picture and stops watching', async () => {
		const n = await note(maths(), '#clip-abc');
		assert.equal(n.observers(), 2);
		n.view.onunload();
		assert.equal(n.observers(), 0);
		assert.deepEqual([n.canvas.width, n.canvas.height], [0, 0]);
	});
});

describe('when the page changes its size', () => {
	it('a frame that is half off the smaller page shows the half that is left, on the page and in the note', async () => {
		const e = maths({ clips: [clip({ id: 'abc', y: 700, height: 200 })], orientation: 'landscape' });
		const n = await note(e, '#clip-abc');
		assert.deepEqual([n.canvas.style.width, n.canvas.style.height], ['300px', '94px']);
		const x = lassoPage({ clips: [clip({ y: 700, height: 200 })], orientation: 'landscape' });
		assert.equal(x.frames()[0]!.style.height, '94px');
	});
	it('a frame that is off the page is hidden, not deleted: with the old size it is back', () => {
		const c = clip({ y: 900 });
		const x = lassoPage({ clips: [c], orientation: 'landscape' });
		assert.equal(x.frames().length, 0);
		assert.deepEqual(x.clips, [c]);
		x.r.page.orientation = 'portrait';
		x.r.pc.updateDimensions();
		assert.equal(x.frames().length, 1);
		assert.deepEqual(x.clips, [c]);
	});
	it('a selected frame that falls off the page loses its bar', () => {
		const x = lassoPage({ clips: [clip({ y: 900 })] });
		x.select();
		x.r.page.orientation = 'landscape';
		x.r.pc.updateDimensions();
		assert.ok(!x.bar(), 'no bar');
	});
	it('moving a frame that is cut by the page moves its contents by the same way', () => {
		const x = lassoPage({ strokes: [ink([[150, 730], [200, 730]])], clips: [clip({ y: 700, height: 200 })], orientation: 'landscape' });
		x.pull([[110, 690], [110, 590]]);
		assert.equal(x.clips[0]!.y, 600);
		assert.equal(x.r.strokes[0]!.points[0]!.y, 630);
	});
	it('a note tells when the whole excerpt is off the page', async () => {
		const n = await note(maths({ clips: [clip({ id: 'abc', y: 900 })], orientation: 'landscape' }), '#clip-abc');
		assert.match(n.caption(), /excerpt not found/);
	});
});

describe('notes as PDF', () => {
	const pdfPage: Partial<NotebookPage> = { background: 'pdf', pdf: { path: 'script.pdf', page: 4 } };
	/** An app whose PDF pages are rendered by the test. */
	const withPdf = (render: (ref: unknown, scale: number) => Promise<unknown>) => {
		const app = new App();
		(pdfSourceFor(app) as unknown as Record<string, unknown>).render = render;
		return app;
	};
	for (const ref of ['#1', '#clip-abc']) {
		it(`${ref} is drawn at once although nobody scrolls to it, twice as fine as the screen`, async () => {
			const n = await note(maths(), ref, { print: true, hidden: true });
			assert.ok(n.drawn('fillRect').length > 0);
			assert.equal(n.canvas.width, ref === '#1' ? 1588 : 600);
			assert.match(n.canvas.style.maxWidth!, /100%/);
			assert.equal(n.canvas.style.height, undefined, 'the style sheet keeps a page on one sheet');
		});
		it(`${ref} waits for its PDF page before the note is printed`, async () => {
			const asked: number[] = [];
			const app = withPdf(async (_r, scale) => { asked.push(scale); await new Promise((r) => setTimeout(r, 5)); return { pdf: true }; });
			const n = await note(maths(pdfPage), ref, { print: true, hidden: true, app });
			assert.deepEqual(n.drawn('drawImage').map((c) => c.args[0]), [{ pdf: true }]);
			assert.deepEqual(asked, [2]);
		});
	}
	it('a PDF that is missing still prints the writing', async () => {
		const n = await note(maths(pdfPage), '#clip-abc', { print: true, hidden: true, app: withPdf(() => Promise.reject(new Error('gone'))) });
		assert.equal(n.drawn('drawImage').length, 0);
		assert.ok(n.calls.some((c) => c.strokeStyle === '#112233' || c.fillStyle === '#112233'));
	});
	it('on screen the writing shows first and the PDF page is added when it is ready', async () => {
		let ready: (c: unknown) => void = () => {};
		const n = await note(maths(pdfPage), '#clip-abc', { app: withPdf(() => new Promise((r) => (ready = r))) });
		assert.equal(n.drawn('drawImage').length, 0);
		assert.ok(n.drawn('fillRect').length > 0);
		ready({ pdf: true });
		await n.flush();
		assert.equal(n.drawn('drawImage').length, 1);
	});
	it('the PDF page is rendered once, not again for every redraw at the same size', async () => {
		let count = 0;
		const n = await note(maths(pdfPage), '#1', { app: withPdf(async () => { count++; return {}; }) });
		await n.flush();
		await n.modify();
		await n.modify();
		assert.equal(count, 1);
	});
	it('a PDF page is never rendered larger than an iPad can hold, however small the excerpt', () => {
		for (const dims of [A4, { width: 5000, height: 7000 }, { width: 100, height: 100 }]) {
			for (const scale of [0.01, 1, 7, 1000]) {
				const s = pdfRenderScale(scale, dims);
				assert.ok(s >= 0.125 && Number.isInteger(s * 8));
				if (s > 0.125) assert.ok(s * s * dims.width * dims.height <= 12_000_000, `${scale} on ${dims.width}`);
			}
		}
	});
});

describe('excerpts in the notebook file', () => {
	it('frames survive saving and loading with their links; an old notebook without frames loads', () => {
		const e = maths();
		const doc = NotebookEngine.deserialize(e.serialize());
		assert.deepEqual(doc.pages[0]!.clips, e.getPages()[0]!.clips);
		const old = JSON.parse(e.serialize()) as { pages: { clips?: unknown }[] };
		delete old.pages[0]!.clips;
		assert.equal(findClip(NotebookEngine.deserialize(JSON.stringify(old)), '#clip-abc'), null);
	});
	for (const [name, over] of [
		['a path as id', { id: '../../secret' }], ['HTML as id', { id: '<b>' }], ['an empty id', { id: '' }], ['a number as id', { id: 5 }],
		['no width', { width: undefined }], ['a width of 0', { width: 0 }], ['a negative height', { height: -10 }], ['a text as position', { x: '1' }], ['an endless width', { width: Infinity }],
	] as const) {
		it(`a frame with ${name} is dropped, the good one next to it stays`, () => {
			assert.deepEqual(sanitizeClips([{ ...clip(), ...over }, clip({ id: 'good' })]).map((c) => c.id), ['good']);
		});
	}
	it('a frame with an odd name still works', () => {
		const got = sanitizeClips([clip({ id: 'a', name: 7 as never }), clip({ id: 'b', name: 'x'.repeat(100000) })]);
		assert.equal(got[0]!.name, '');
		assert.ok(got[1]!.name.length <= 200);
	});
	it('only the known fields are taken over; "__proto__" changes no other object', () => {
		const [c] = sanitizeClips(JSON.parse('[{"id":"a","name":"n","x":1,"y":2,"width":30,"height":40,"onclick":"evil()","__proto__":{"evil":1}}]'));
		assert.deepEqual(Object.keys(c!).sort(), ['height', 'id', 'name', 'width', 'x', 'y']);
		assert.equal((c as unknown as Record<string, unknown>).evil, undefined);
		assert.equal(({} as Record<string, unknown>).evil, undefined);
	});
	it('a hundred thousand damaged frames do not freeze loading', () => {
		const t0 = process.hrtime.bigint();
		assert.equal(sanitizeClips(Array.from({ length: 100000 }, (_, i) => ({ ...clip({ id: `x${i % 10}` }), width: i % 2 ? 50 : -1 }))).length, 5);
		assert.ok(Number(process.hrtime.bigint() - t0) < 2e9);
	});
	it('a frame of 1e308 px is shown as the whole page and needs no giant picture', async () => {
		const n = await note(maths({ clips: [clip({ id: 'abc', x: -1e308, y: -1e308, width: 1.7e308, height: 1.7e308 })] }), '#clip-abc');
		assert.equal(n.error(), false);
		assert.ok(n.canvas.width <= 1600 && n.canvas.height <= 2400 && n.canvas.width >= 1);
	});
	for (const [name, text] of [['an empty file', ' '], ['text that is no notebook', 'hello <script>'], ['a cut off file', '{"pages":[{"id":"a","stro']] as const) {
		it(`${name}: the note says the notebook cannot be read, the rest of the note works`, async () => {
			const n = await note('', '#1', { file: text });
			assert.equal(n.error(), true);
			assert.match(n.caption(), /could not be read/);
		});
	}
	it('a notebook that is repaired shows again without opening the note anew', async () => {
		const n = await note('', '#clip-abc', { file: '{"broken' });
		assert.equal(n.error(), true);
		n.state.text = maths().serialize();
		await n.modify();
		assert.equal(n.error(), false);
		assert.equal(n.canvas.style.width, '300px');
	});
	it('previews of the page never show the frames', () => {
		const withFrames = maths().getPages()[0]!;
		const ops = (p: NotebookPage) => { const r = recordingContext(56, 79); drawWholePage(r.ctx, p, 0.07, () => null, true); return r.calls.length; };
		assert.equal(ops(withFrames), ops({ ...withFrames, clips: [] }));
	});
});
