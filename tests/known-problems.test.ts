/**
 * Problems that happened (CHANGELOG, fix commits) or that handwriting plugins in Obsidian are known
 * for: iPads running out of canvas memory, a sync that reloads the file while it is open, saving in
 * the middle of a line, a release the system never reports, popout windows, browsers without newer
 * functions, things left over after closing, dark theme and right-to-left languages.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { ItemView, Menu, Modal, Notice, TextFileView, TFile } from './mocks/obsidian';
import { RigElement, RigWindow, XY, dispatch, ink, near, pageRig, picture, rectShape, RigOptions } from './helpers/page-rig';
import { parseRules, splitSelectors } from './helpers/css-rules';
import { DrawingView } from '../src/ui/drawing-view';
import { EmbedContext, NotebookPageEmbed } from '../src/ui/page-embed';
import { PenPopover } from '../src/ui/tool-popovers';
import { LassoPopover } from '../src/ui/lasso-popover';
import { RadialMenu } from '../src/ui/radial-menu';
import type { ZoomController } from '../src/ui/zoom-controller';
import type { PageCanvas } from '../src/engine/page-canvas';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { LassoManager } from '../src/engine/lasso-manager';
import { pdfSourceFor } from '../src/pdf/pdf-source';
import { BetterNotebookSettings, DEFAULT_LASSO_FILTER, DEFAULT_SETTINGS, NotebookPage, PageTape, StrokeStyle } from '../src/types';
import { SUPPORTED_LANGUAGES, setLanguage, t } from '../src/i18n';

// ── what the rig and the mock leave out ──

const g = globalThis as Record<string, unknown>;
Object.assign(RigElement.prototype, {
	setAttr(this: RigElement, k: string, v: string) { this.attrs.set(k, v); },
	setCssProps(this: RigElement, p: Record<string, string>) { Object.assign(this.style, p); },
	instanceOf(this: RigElement, c: new () => unknown) { return this instanceof c; },
	scrollBy() {},
	scrollTo(this: RigElement, o: { top?: number }) { (this as unknown as { scrollTop: number }).scrollTop = o.top ?? 0; },
	clientWidth: 800,
	clientHeight: 1000,
	offsetTop: 0,
	offsetLeft: 0,
	scrollTop: 0,
	scrollWidth: 0,
	scrollHeight: 0,
});
class Observer {
	static all: Observer[] = [];
	seen = new Set<RigElement>();
	constructor(readonly tell: (entries: unknown[]) => void) { Observer.all.push(this); }
	observe(el: RigElement) { this.seen.add(el); }
	unobserve(el: RigElement) { this.seen.delete(el); }
	disconnect() { this.seen.clear(); }
}
g.Element = g.HTMLElement = RigElement;
g.CSS = { escape: (x: string) => x };
g.HTMLInputElement = g.HTMLTextAreaElement = class {};
g.ResizeObserver = g.IntersectionObserver = Observer;
g.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', columnGap: '0', fontFamily: 'sans-serif', getPropertyValue: () => '' });
Modal.prototype.open = function (this: Modal) { lastModal = this; };
let lastModal: Modal | null = null;

let win: RigWindow;
let body: RigElement;
/** Every test starts long after the last one: the palm check remembers when a pen was seen. */
let clock = 0;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

/** A fresh browser window without anything in it. */
function freshWindow(): void {
	const r = pageRig();
	win = r.win;
	win.now = clock += 1_000_000;
	let e = r.pageEl;
	while (e.parent) e = e.parent as RigElement;
	body = e;
	r.destroy();
	Object.assign(win, { innerWidth: 1200, innerHeight: 1400, requestIdleCallback: () => 1, cancelIdleCallback: () => {} });
	Observer.all.length = 0;
}
beforeEach(() => {
	freshWindow();
	setLanguage('en');
	Notice.shown.length = 0;
	Menu.last = null;
	lastModal = null;
});
afterEach(() => setLanguage('en'));

/** Private parts a test has to look at. */
interface Inside {
	engine: NotebookEngine;
	pageCanvases: Map<string, PageCanvas>;
	zoomController: ZoomController;
	activePageId: string | null;
	contentEl: RigElement;
	scrollContainerEl: RigElement & { scrollTop: number };
	file: TFile | null;
	save(clear?: boolean): Promise<void>;
	historyStep(redo: boolean): void;
	insertImageToActivePage(dataUrl: string, vaultPath?: string): void;
	openRadialMenu(): void;
	togglePenPopover(el: unknown): void;
}
const timersOf = (w: RigWindow) => (w as unknown as { timers: Map<number, unknown> }).timers.size;
const framesOf = (w: RigWindow) => (w as unknown as { frames: Map<number, unknown> }).frames.size;
const elements = (el: RigElement): number => 1 + (el.children as RigElement[]).reduce((n, c) => n + elements(c), 0);
const tfile = (path: string) => {
	const name = path.split('/').pop()!;
	return Object.assign(new TFile(), { path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop()! });
};

/** A notebook file with `pages` pages; each page carries one line at its page number × 10. */
function notebookFile(pages: number, change?: (p: NotebookPage[]) => void): string {
	const e = new NotebookEngine();
	while (e.getPages().length < pages) e.createPage('a4', 'portrait', 'blank');
	e.getPages().forEach((p, i) => {
		p.id = `page-${i + 1}`;
		p.background = 'blank';
		p.strokes = [ink([[10, (i + 1) * 10], [90, (i + 1) * 10]], { id: `line-${i + 1}` })];
	});
	change?.(e.getPages());
	return e.serialize();
}

/** The notebook view, opened and closed the way Obsidian does it; the disk is `disk.text`. */
async function openView(o: { settings?: Partial<BetterNotebookSettings>; text?: string; path?: string } = {}) {
	const settings = { ...structuredClone(DEFAULT_SETTINGS), ...o.settings } as BetterNotebookSettings;
	const disk = { text: o.text ?? notebookFile(1), writes: 0, fail: '', files: new Map<string, unknown>(), failBinary: false };
	const events: { name: string; fn: (...a: never[]) => void }[] = [];
	const on = (name: string, fn: (...a: never[]) => void) => { const r = { name, fn }; events.push(r); return r; };
	const offref = (r: unknown) => { const i = events.indexOf(r as never); if (i >= 0) events.splice(i, 1); };
	const cleanup: (() => void)[] = [];
	const app = {
		vault: {
			on, offref, getName: () => 'Vault',
			getAbstractFileByPath: (p: string) => disk.files.get(p) ?? null,
			createBinary: async (p: string) => {
				if (disk.failBinary) throw new Error('disk full');
				disk.files.set(p, tfile(p));
			},
			readBinary: async () => new ArrayBuffer(8),
		},
		workspace: { on, offref, getLeavesOfType: () => [] as unknown[] },
		metadataCache: { getFirstLinkpathDest: () => null },
		fileManager: {
			generateMarkdownLink: (f: TFile, _s: string, sub: string) => `[[${f.name}${sub}]]`,
			getAvailablePathForAttachment: async (n: string) => `Files/${disk.files.size}-${n}`,
		},
	};
	const plugin = { app, settings, saveSettings: async () => {}, applyLiveSettings: () => view.applyLiveSettings() };
	Object.assign(ItemView.prototype, {
		app,
		registerEvent(r: unknown) { cleanup.push(() => offref(r)); },
		registerDomEvent(el: RigElement, name: string, fn: never) {
			el.addEventListener(name, fn);
			cleanup.push(() => el.removeEventListener(name, fn));
		},
		requestSave() { asked.save++; },
		onResize() {},
		onClose: async () => {},
		setEphemeralState() {},
	});
	const asked = { save: 0 };
	Object.assign(TextFileView.prototype, {
		// Like Obsidian: writes only what differs from the file
		async save(this: { getViewData(): string }) {
			const now = this.getViewData();
			if (now === disk.text) return;
			if (disk.fail) throw new Error(disk.fail);
			disk.text = now;
			disk.writes++;
		},
		async onUnloadFile(this: { save(clear: boolean): Promise<void> }) { await this.save(true); },
	});
	const view = new DrawingView({} as never, plugin as never);
	const v = view as unknown as Inside;
	const host = body.createDiv();
	Object.assign(v, { containerEl: host, contentEl: host.createDiv(), file: tfile(o.path ?? 'Notebooks/Mathe.bnp') });
	await view.onOpen();
	view.setViewData(disk.text, true);
	await settle();

	const io = () => Observer.all.find((ob) => [...ob.seen].some((e) => e.hasClass?.('betternotebook-page')))!;
	const canvasOf = (i: number) => [...v.pageCanvases.values()][i]!.canvas as unknown as RigElement;
	/** The browser reports which pages (by index) are near the visible area. */
	const show = (...shown: number[]) => {
		const pages = [...v.pageCanvases.values()];
		io().tell(pages.map((pc, i) => ({ target: pc.pageEl, isIntersecting: shown.includes(i) })));
		win.frame();
	};
	const pen = (p: XY, down = true) => ({ clientX: p[0], clientY: p[1], pointerType: 'pen', buttons: down ? 1 : 0 });
	return {
		view, v, disk, settings, events, app, asked, host, show, canvasOf, io, pen,
		root: v.contentEl,
		pages: () => v.engine.getPages(),
		saved: () => NotebookEngine.deserialize(disk.text),
		draw: (page: number, points: XY[], pointerType = 'pen') => {
			const c = canvasOf(page);
			dispatch(c, 'pointerdown', { ...pen(points[0]!), pointerType });
			for (const p of points) dispatch(c, 'pointermove', { ...pen(p), pointerType });
			dispatch(c, 'pointerup', { ...pen(points.at(-1)!, false), pointerType });
			win.frame();
		},
		/** Pages (by index) whose canvas holds pixels. */
		inMemory: () => [...v.pageCanvases.values()].flatMap((pc, i) => (pc.canvas.width * pc.canvas.height > 0 ? [i] : [])),
		status: () => (v.contentEl.findAll('betternotebook-save-label')[0]!.children.find((c) => !c.classes.has('is-off')))!.textContent,
		indicator: () => (v as unknown as { pageIndicatorEl: RigElement }).pageIndicatorEl.textContent,
		sync: async (text: string) => { disk.text = text; view.setViewData(text, false); await settle(); },
		openOther: async (path: string, text: string) => {
			await view.onUnloadFile(v.file as never);
			view.clear();
			Object.assign(v, { file: tfile(path) });
			disk.text = text;
			view.setViewData(text, true);
			await settle();
		},
		close: async () => {
			await view.onUnloadFile(v.file as never);
			await view.onClose();
			cleanup.forEach((f) => f());
			host.remove();
		},
	};
}
const inkCalls = (c: RigElement) => c.calls.filter((x) => (x.op === 'stroke' || x.op === 'fill') && x.strokeStyle !== '#e2e8f0');

// ── memory of the page canvases ──────────────────────────────────────────

const A4 = 794 * 1123;
const IPAD_LIMIT = 16_777_216;

describe('sharpness and memory of a page', () => {
	const DEVICES: [string, Partial<RigOptions>, number, [number, number]][] = [
		['an ordinary monitor', {}, 1, [794, 1123]],
		['a monitor at 125 %', {}, 1.25, [993, 1404]],
		['an iPad', {}, 2, [1588, 2246]],
		['an iPad set to "performance"', { ink: { renderQuality: 'performance' } }, 2, [1290, 1825]],
		['a phone with 3 pixels per point', {}, 3, [1886, 2667]],
		['a phone set to "quality"', { ink: { renderQuality: 'quality' } }, 3, [2382, 3369]],
		['an iPad zoomed out to 25 %', { zoom: 0.25 }, 2, [397, 562]],
		['an iPad zoomed in to 400 %', { zoom: 4 }, 2, [1886, 2667]],
	];
	for (const [name, opts, dpr, want] of DEVICES) {
		it(`${name} (${dpr}x) gets a page of ${want.join(' x ')} pixels`, () => {
			const r = pageRig(opts);
			r.win.devicePixelRatio = dpr;
			r.pc.updateResolution();
			assert.deepEqual([r.canvas.width, r.canvas.height], want);
		});
	}
	for (const renderQuality of ['performance', 'balanced', 'quality'] as const) {
		it(`"${renderQuality}" never asks an iPad for more than it can give, whatever the paper and zoom`, () => {
			for (const size of [undefined, { width: 200, height: 200 }, { width: 3179, height: 4494 }, { width: 400, height: 6000 }]) {
				const r = pageRig({ ink: { renderQuality }, zoom: 4, page: { size } });
				r.win.devicePixelRatio = 3;
				r.pc.updateResolution();
				assert.ok(r.canvas.width * r.canvas.height <= IPAD_LIMIT, `${r.canvas.width} x ${r.canvas.height}`);
				assert.ok(Math.max(r.canvas.width, r.canvas.height) <= 16384);
				assert.ok(r.canvas.width > 0);
			}
		});
	}
	it('an unknown quality from a synced settings file works like "balanced"', () => {
		const r = pageRig({ ink: { renderQuality: 'ultra' as never } });
		r.win.devicePixelRatio = 3;
		r.pc.updateResolution();
		assert.equal(r.canvas.width, 1886);
	});
	it('moving the window to a sharper monitor makes the page sharp with the next line', () => {
		const r = pageRig();
		r.win.devicePixelRatio = 2;
		r.drag([[10, 10], [60, 60]]);
		assert.equal(r.canvas.width, 1588);
		assert.equal(r.strokes[0]!.points[0]!.x, 10);
	});
	it('a tiny zoom step keeps the canvas instead of building a new one', () => {
		const r = pageRig({ zoom: 1 });
		const before = r.canvas.calls.length;
		r.pc.setZoom(1.03);
		r.win.frame();
		assert.equal(r.canvas.width, 794);
		assert.equal(r.canvas.calls.length, before);
	});
	it('while fingers pinch the page keeps its pixels, and gets new ones once at the end', () => {
		const r = pageRig();
		r.log.gesture = true;
		for (const z of [1.3, 1.7, 2]) r.pc.setZoom(z);
		assert.equal(r.canvas.width, 794);
		r.log.gesture = false;
		r.pc.updateResolution();
		assert.equal(r.canvas.width, 1588);
	});
	it('a zoomed page is redrawn completely, not left empty', () => {
		const r = pageRig({ page: { strokes: [ink([[10, 10], [90, 90]])] } });
		r.canvas.calls.length = 0;
		r.pc.setZoom(2);
		assert.ok(inkCalls(r.canvas).length > 0);
	});
	it('a page that turns to landscape gets a canvas of the new shape and keeps its ink', () => {
		const r = pageRig({ page: { strokes: [ink([[10, 10], [90, 90]])] } });
		r.canvas.calls.length = 0;
		r.page.orientation = 'landscape';
		r.pc.updateDimensions();
		assert.deepEqual([r.canvas.width, r.canvas.height], [1123, 794]);
		assert.equal(r.pageEl.style.width, '1123px');
		assert.ok(inkCalls(r.canvas).length > 0);
	});
	it('a page out of view holds no pixels, neither its own nor the preview layer', () => {
		const r = pageRig();
		r.drag([[10, 10], [60, 60]]);
		assert.equal(r.find('betternotebook-live-canvas').length, 1);
		r.pc.setVisibility(false);
		assert.deepEqual([r.canvas.width, r.canvas.height], [0, 0]);
		assert.equal(r.find('betternotebook-live-canvas').length, 0);
	});
	it('changes to a page out of view cost no drawing and are there when it returns', () => {
		const r = pageRig();
		r.pc.setVisibility(false);
		r.canvas.calls.length = 0;
		r.page.strokes.push(ink([[10, 10], [90, 90]]));
		r.pc.refresh();
		r.pc.updateResolution();
		r.win.wait(1000);
		assert.equal(r.canvas.calls.length, 0);
		r.pc.setVisibility(true);
		assert.ok(inkCalls(r.canvas).length > 0);
	});
	it('a waiting redraw is dropped when the page leaves the view', () => {
		const r = pageRig();
		r.pc.redrawAll();
		r.pc.setVisibility(false);
		assert.equal(framesOf(r.win), 0);
	});
	it('a line that goes on while its page scrolls away and back is finished', () => {
		const r = pageRig();
		r.down([10, 10]);
		r.move([40, 40]);
		r.pc.setVisibility(false);
		r.pc.setVisibility(true);
		r.move([80, 80]);
		r.up([80, 80]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.points.at(-1)!.x, 80);
	});
	it('a closed page gives its pixels back', () => {
		const r = pageRig();
		r.destroy();
		assert.deepEqual([r.canvas.width, r.canvas.height, r.canvas.isConnected], [0, 0, false]);
	});
	it('a page left alone does not keep the processor busy', () => {
		const r = pageRig({ page: { strokes: [ink([[10, 10], [90, 90]])] } });
		r.drag([[10, 100], [90, 100]]);
		r.win.wait(2000);
		const before = r.canvas.calls.length;
		r.win.wait(60_000);
		assert.deepEqual([framesOf(r.win), timersOf(r.win), r.canvas.calls.length], [0, 0, before]);
	});
	it('a tablet at 200 % needs no more pixels than the limit of its quality', () => {
		for (const [renderQuality, budget] of [['performance', 2.5e6], ['balanced', 5e6], ['quality', 1e7]] as const) {
			const r = pageRig({ ink: { renderQuality }, zoom: 2 });
			r.win.devicePixelRatio = 2;
			r.pc.updateResolution();
			// Rounded to steps of 1/8, so up to 6 % above
			assert.ok(r.canvas.width * r.canvas.height < budget * 1.06, renderQuality);
			assert.ok(r.canvas.width * r.canvas.height > A4, renderQuality);
		}
	});
});

describe('a notebook with many pages', () => {
	it('opens without giving any page pixels before it is seen', async () => {
		const n = await openView({ text: notebookFile(100) });
		assert.equal(n.v.pageCanvases.size, 100);
		assert.deepEqual(n.inMemory(), []);
	});
	it('only the pages near the view hold pixels while scrolling from first to last', async () => {
		const n = await openView({ text: notebookFile(60) });
		for (let i = 0; i < 60; i++) {
			const near = [i - 1, i, i + 1].filter((x) => x >= 0 && x < 60);
			n.show(...near);
			assert.deepEqual(n.inMemory(), near);
		}
	});
	it('preview layers of pages written on do not pile up', async () => {
		const n = await openView({ text: notebookFile(10) });
		for (let i = 0; i < 10; i++) {
			n.show(i);
			n.draw(i, [[10, 500], [90, 500]]);
		}
		assert.equal(n.root.findAll('betternotebook-live-canvas').length, 1);
	});
	it('ink written before scrolling away is on the page after scrolling back', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		n.show(2);
		n.canvasOf(0).calls.length = 0;
		n.show(0);
		assert.equal(inkCalls(n.canvasOf(0)).length, 2);
	});
	it('undo on a page that is out of view is visible after scrolling back', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		n.show(2);
		n.v.historyStep(false);
		n.canvasOf(0).calls.length = 0;
		n.show(0);
		assert.equal(inkCalls(n.canvasOf(0)).length, 1);
	});
	it('zooming builds new pixels for the visible page only', async () => {
		const n = await openView({ text: notebookFile(20) });
		n.show(4);
		n.v.zoomController.setZoom(2);
		assert.deepEqual(n.inMemory(), [4]);
		assert.equal(n.canvasOf(4).width, 1588);
	});
	it('a page first seen after zooming in is sharp at once', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.v.zoomController.setZoom(2);
		n.show(2);
		assert.equal(n.canvasOf(2).width, 1588);
	});
	it('a lower quality in the settings gives memory back at once, without waking other pages', async () => {
		const n = await openView({ text: notebookFile(5) });
		win.devicePixelRatio = 3;
		n.show(1);
		const before = n.canvasOf(1).width;
		n.settings.renderQuality = 'performance';
		n.view.refreshRendering();
		assert.ok(n.canvasOf(1).width < before);
		assert.deepEqual(n.inMemory(), [1]);
	});
	it('300 pages open without a long wait', async () => {
		const text = notebookFile(300);
		const start = process.hrtime.bigint();
		const n = await openView({ text });
		const ms = Number(process.hrtime.bigint() - start) / 1e6;
		assert.equal(n.v.pageCanvases.size, 300);
		assert.ok(ms < 3000, `${Math.round(ms)} ms`);
	});
	it('a deleted page gives its pixels back and is no longer watched', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.show(1);
		const gone = n.canvasOf(1);
		const pageEl = gone.parent as RigElement;
		assert.ok(n.io().seen.has(pageEl));
		n.view.deletePage('page-2');
		assert.equal(gone.width, 0);
		assert.equal(n.io().seen.has(pageEl), false);
	});
	it('a page brought back by undo is watched again, so it appears', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.deletePage('page-2');
		n.v.historyStep(false);
		n.show(1);
		assert.deepEqual(n.inMemory(), [1]);
		assert.ok(inkCalls(n.canvasOf(1)).length > 0);
	});
	it('pages that were replaced are no longer watched, so the browser can free them', { todo: 'BUG: renderAllPages destroys page canvases without unobserve; reload, duplicate and undo leave the old pages in the IntersectionObserver' }, async () => {
		const n = await openView({ text: notebookFile(3) });
		const old = [...n.v.pageCanvases.values()].map((pc) => pc.pageEl as unknown as RigElement);
		await n.sync(notebookFile(3, (p) => (p[0]!.title = 'x')));
		assert.deepEqual(old.map((el) => n.io().seen.has(el)), [false, false, false]);
	});
	it('hundreds of page changes leave neither listeners nor elements behind', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.view.duplicatePage('page-1');
		win.wait(100);
		const before = [win.listenerCount(), elements(n.host)];
		for (let i = 0; i < 40; i++) {
			n.v.historyStep(false);
			n.v.historyStep(true);
		}
		win.wait(100);
		assert.deepEqual([win.listenerCount(), elements(n.host)], before);
	});
	it('pages and pictures out of view load nothing until they are seen', async () => {
		let loaded = 0;
		const Plain = g.Image as new () => object;
		const n = await openView({ text: notebookFile(20, (ps) => ps.forEach((p, i) => p.images.push(picture(0, 0, 50, 50, { src: `data:image/png;base64,${i}` })))) });
		g.Image = class extends Plain { constructor() { super(); loaded++; } };
		n.show(3);
		assert.equal(loaded, 1);
	});
});

// ── the file changes on disk while it is open ────────────────────────────

describe('a sync replaces the file while the notebook is open', () => {
	it('shows what the other device wrote', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		await n.sync(notebookFile(1, (p) => p[0]!.strokes.push(ink([[5, 5], [50, 50]]))));
		n.show(0);
		assert.equal(inkCalls(n.canvasOf(0)).length, 2);
	});
	it('the old pages give their pixels back', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.show(0, 1);
		const old = [n.canvasOf(0), n.canvasOf(1)];
		await n.sync(notebookFile(3));
		assert.deepEqual(old.map((c) => [c.width, c.isConnected]), [[0, false], [0, false]]);
	});
	it('late news about a page that was replaced do not blank the new one', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		const old = [...n.v.pageCanvases.values()][0]!.pageEl;
		await n.sync(notebookFile(1, (p) => (p[0]!.title = 'x')));
		const now = [...n.v.pageCanvases.values()][0]!.pageEl;
		// The browser reports in the order the pages were watched
		n.io().tell([{ target: old, isIntersecting: false }, { target: now, isIntersecting: true }]);
		assert.ok(n.canvasOf(0).width > 0);
	});
	it('thirty syncs leave no listener and no element behind', async () => {
		const n = await openView({ text: notebookFile(2) });
		await n.sync(notebookFile(2, (p) => (p[0]!.title = 'start')));
		const before = [win.listenerCount(), elements(n.host)];
		for (let i = 0; i < 30; i++) await n.sync(notebookFile(2, (p) => (p[0]!.title = `t${i}`)));
		assert.deepEqual([win.listenerCount(), elements(n.host)], before);
	});
	it('the page in work stays the current one', async () => {
		const n = await openView({ text: notebookFile(4) });
		n.view.scrollToPage('page-3');
		await n.sync(notebookFile(4, (p) => (p[0]!.title = 'x')));
		assert.equal(n.v.activePageId, 'page-3');
		assert.deepEqual(n.root.findAll('betternotebook-page-card').filter((c) => c.hasClass('is-active')).map((c) => c.attrs.get('data-page-id')), ['page-3']);
	});
	it('the page counter shows pages the other device added', { todo: 'BUG: setViewData does not update the page indicator; it keeps the old total until the current page changes' }, async () => {
		const n = await openView({ text: notebookFile(2) });
		n.show(0);
		await n.sync(notebookFile(5));
		n.show(0);
		assert.equal(n.indicator(), 'Page 1 / 5');
	});
	it('pages the other device added are listed in the sidebar', async () => {
		const n = await openView({ text: notebookFile(2) });
		await n.sync(notebookFile(5));
		assert.equal(n.root.findAll('betternotebook-page-card').length, 5);
	});
	it('when the current page was deleted elsewhere, writing and pictures go to a page that exists', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.scrollToPage('page-3');
		await n.sync(notebookFile(2));
		n.show(0);
		assert.equal(n.v.activePageId, 'page-1');
		LassoManager.clipboard = { strokes: [ink([[5, 5], [50, 50]])], images: [], texts: [], tapes: [] } as never;
		assert.equal(n.view.pasteLassoClipboard(), true);
		LassoManager.clipboard = null;
		assert.equal(n.pages()[0]!.strokes.length, 2);
	});
	it('a sync in the middle of a line neither fails nor blocks the pen', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([10, 300]));
		dispatch(c, 'pointermove', n.pen([50, 300]));
		await n.sync(notebookFile(1, (p) => (p[0]!.title = 'new')));
		dispatch(c, 'pointermove', n.pen([90, 300]));
		dispatch(c, 'pointerup', n.pen([90, 300], false));
		win.wait(1000);
		n.show(0);
		n.draw(0, [[10, 400], [90, 400]]);
		assert.equal(n.pages()[0]!.strokes.length, 2);
		assert.equal(n.pages()[0]!.title, 'new');
	});
	it('a half-written file keeps the notebook as it was, with everything drawn', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		const quiet = console.error;
		console.error = () => {};
		try {
			await n.sync(notebookFile(2).slice(0, 200));
		} finally {
			console.error = quiet;
		}
		assert.equal(n.pages().length, 2);
		assert.equal(n.pages()[0]!.strokes.length, 2);
	});
	it('a file that is empty for a moment keeps the notebook as it was', async () => {
		const n = await openView({ text: notebookFile(2) });
		await n.sync('');
		assert.equal(n.pages().length, 2);
		assert.equal(n.pages()[1]!.strokes.length, 1);
	});
	it('undo after a sync does not bring back strokes the other device removed', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		await n.sync(notebookFile(1, (p) => (p[0]!.strokes = [])));
		n.v.historyStep(false);
		assert.equal(n.pages()[0]!.strokes.length, 0);
	});
	it('zoom stays as it was', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.v.zoomController.setZoom(2);
		await n.sync(notebookFile(2));
		n.show(1);
		assert.equal(n.v.zoomController.zoom, 2);
		assert.equal(n.canvasOf(1).width, 1588);
	});
	it('"stylus only" still holds on the new pages', async () => {
		const n = await openView({ text: notebookFile(1), settings: { stylusOnlyMode: true } });
		await n.sync(notebookFile(1, (p) => (p[0]!.title = 'x')));
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]], 'touch');
		assert.equal(n.pages()[0]!.strokes.length, 1);
		n.draw(0, [[10, 400], [90, 400]], 'pen');
		assert.equal(n.pages()[0]!.strokes.length, 2);
	});
	it('the chosen tool and colour stay in the hand', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.view.selectTool('highlighter');
		n.view.selectColor('#1a56db');
		await n.sync(notebookFile(1, (p) => (p[0]!.title = 'x')));
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		const s = n.pages()[0]!.strokes.at(-1)!;
		assert.deepEqual([s.style.tool, s.style.color.toLowerCase()], ['highlighter', '#1a56db']);
	});
	it('says "saved", because the file is what is shown', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		await n.sync(notebookFile(1));
		assert.equal(n.status(), t('save_status_saved'));
	});
});

describe('another notebook in the same tab', () => {
	it('shows its own pages, the old ones are saved first', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		let written = '';
		const save = n.v.save.bind(n.v);
		n.v.save = async (c?: boolean) => { await save(c); written ||= n.disk.text; };
		await n.openOther('Notebooks/Bio.bnp', notebookFile(3));
		assert.equal(NotebookEngine.deserialize(written).pages[0]!.strokes.length, 2);
		assert.equal(n.pages().length, 3);
	});
	it('undo cannot reach back into the notebook before', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 500], [90, 500]]);
		const other = notebookFile(1, (p) => (p[0]!.title = 'Bio'));
		await n.openOther('Notebooks/Bio.bnp', other);
		n.v.historyStep(false);
		assert.equal(n.view.getViewData(), other);
	});
	it('a page of the notebook before that finishes late writes into neither', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([10, 300]));
		dispatch(c, 'pointermove', n.pen([50, 300]));
		const other = notebookFile(1);
		await n.openOther('Notebooks/Bio.bnp', other);
		dispatch(c, 'pointerup', n.pen([90, 300], false));
		assert.equal(n.view.getViewData(), other);
	});
	it('twenty switches leave no listener and no element behind', async () => {
		const n = await openView({ text: notebookFile(2) });
		await n.openOther('A.bnp', notebookFile(2));
		const before = [win.listenerCount(), elements(n.host)];
		for (let i = 0; i < 20; i++) await n.openOther(`${i}.bnp`, notebookFile(2));
		assert.deepEqual([win.listenerCount(), elements(n.host)], before);
	});
	it('its first page becomes the current one, so pictures and pasting go there', async () => {
		const n = await openView({ text: notebookFile(1) });
		await n.openOther('B.bnp', notebookFile(1, (p) => (p[0]!.id = 'other')));
		n.show(0);
		assert.equal(n.v.activePageId, 'other');
	});
	it('is remembered as the one to open next time', async () => {
		const n = await openView({ text: notebookFile(1) });
		await n.openOther('Uni/Bio.bnp', notebookFile(1));
		assert.equal(n.settings.lastActiveNotebookPath, 'Uni/Bio.bnp');
	});
	it('a picture of the notebook before that arrives late does not redraw the new one', async () => {
		const n = await openView({ text: notebookFile(1) });
		const before = n.pages();
		before[0]!.images.push(picture(0, 0, 50, 50, { src: '', vaultPath: 'late.png' }));
		const late = n.disk.files;
		const pending = (n.view as unknown as { loadImageFiles(): Promise<void> }).loadImageFiles();
		late.set('late.png', tfile('late.png'));
		await n.openOther('B.bnp', notebookFile(1));
		n.show(0);
		n.canvasOf(0).calls.length = 0;
		await pending;
		win.frame();
		assert.equal(n.canvasOf(0).calls.length, 0);
	});
});

// ── saving ───────────────────────────────────────────────────────────────

describe('saving while working', () => {
	it('opening and closing a notebook does not change its file, so nothing is synced', async () => {
		const text = notebookFile(3, (ps) => {
			ps[0]!.images.push(picture(5, 5, 50, 40, { rotation: 0.3 }));
			ps[1]!.strokes.push(rectShape(100, 100, 200, 200));
			ps[2]!.title = 'Übung';
		});
		const n = await openView({ text, settings: { storeImagesAsFiles: false } });
		n.show(0, 1, 2);
		await n.close();
		// Seen once, every stroke has its stored frame, as it has after being drawn
		const seen = n.disk.text;
		const again = await openView({ text: seen, settings: { storeImagesAsFiles: false } });
		again.show(0, 1, 2);
		await again.close();
		assert.equal(again.disk.writes, 0);
		assert.equal(again.disk.text, seen);
	});
	it('only looking at a notebook whose strokes have no stored frame does not rewrite it', { todo: 'BUG: PageCanvas.strokeBounds stores the frame it computes for drawing in the stroke itself, so it is saved: just viewing changes the file' }, async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		await n.close();
		assert.equal(n.disk.writes, 0);
	});
	it('looking around is no change: zoom, scrolling, selecting, menus and page jumps', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.show(0);
		n.v.zoomController.setZoom(2);
		n.v.zoomController.setZoom(1);
		n.view.scrollToPage('page-3');
		n.show(2);
		n.show(0);
		n.view.selectTool('lasso');
		n.draw(0, [[0, 0], [200, 0], [200, 60], [0, 60], [0, 0]]);
		n.v.openRadialMenu();
		n.view.onLanguageChanged();
		n.view.refreshRendering();
		n.view.onResize();
		win.wait(1000);
		assert.equal(n.asked.save, 0);
		assert.equal(n.status(), t('save_status_saved'));
	});
	it('a save in the middle of a line stores no half line and does not end it', async () => {
		const n = await openView({ text: notebookFile(1), settings: { smoothingFactor: 0 } });
		n.show(0);
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([10, 300]));
		dispatch(c, 'pointermove', n.pen([50, 300]));
		await n.v.save();
		assert.equal(n.saved().pages[0]!.strokes.length, 1);
		dispatch(c, 'pointermove', n.pen([90, 300]));
		dispatch(c, 'pointerup', n.pen([90, 300], false));
		await n.v.save();
		assert.deepEqual(n.saved().pages[0]!.strokes[1]!.points.map((p) => p.x), [10, 50, 90]);
	});
	it('a save in the middle of erasing keeps the rest of the swipe one undo step', async () => {
		const n = await openView({ text: notebookFile(1, (p) => (p[0]!.strokes = [ink([[100, 0], [100, 100]]), ink([[200, 0], [200, 100]])])) });
		n.show(0);
		n.view.selectTool('eraser');
		n.view.setEraserMode('stroke');
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([60, 50]));
		dispatch(c, 'pointermove', n.pen([110, 50]));
		await n.v.save();
		assert.equal(n.saved().pages[0]!.strokes.length, 1);
		dispatch(c, 'pointermove', n.pen([210, 50]));
		dispatch(c, 'pointerup', n.pen([210, 50], false));
		assert.equal(n.pages()[0]!.strokes.length, 0);
		n.v.historyStep(false);
		assert.equal(n.pages()[0]!.strokes.length, 2);
	});
	it('a save in the middle of dragging a selection leaves the drag going', async () => {
		const n = await openView({ text: notebookFile(1, (p) => (p[0]!.strokes = [ink([[100, 100], [150, 150]])])) });
		n.show(0);
		n.view.selectTool('lasso');
		n.draw(0, [[80, 80], [180, 80], [180, 180], [80, 180], [80, 80]]);
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([120, 120]));
		dispatch(c, 'pointermove', n.pen([140, 120]));
		await n.v.save();
		assert.doesNotThrow(() => n.saved());
		dispatch(c, 'pointermove', n.pen([170, 120]));
		dispatch(c, 'pointerup', n.pen([170, 120], false));
		assert.equal(n.pages()[0]!.strokes[0]!.points[0]!.x, 150);
		n.v.historyStep(false);
		assert.equal(n.pages()[0]!.strokes[0]!.points[0]!.x, 100);
	});
	it('after a failed save the next one still writes everything', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		n.disk.fail = 'no space';
		await assert.rejects(n.v.save(), /no space/);
		n.draw(0, [[10, 400], [90, 400]]);
		n.disk.fail = '';
		await n.v.save();
		assert.equal(n.saved().pages[0]!.strokes.length, 3);
		assert.equal(n.status(), t('save_status_saved'));
	});
	it('closing with an unsaved line writes it', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		await n.close();
		assert.equal(n.saved().pages[0]!.strokes.length, 2);
	});
	it('a picture that cannot be stored as a file stays inside the notebook', async () => {
		const n = await openView({ text: notebookFile(1, (p) => p[0]!.images.push(picture(0, 0, 50, 50))) });
		n.disk.failBinary = true;
		const quiet = console.error;
		console.error = () => {};
		try {
			n.view.addNewPage();
			await n.v.save();
		} finally {
			console.error = quiet;
		}
		assert.equal(n.saved().pages[0]!.images[0]!.src, 'data:image/png;base64,AAAA');
	});
	it('a picture moves into a file once; later saves write no second copy', async () => {
		const n = await openView({ text: notebookFile(1, (p) => p[0]!.images.push(picture(0, 0, 50, 50))) });
		for (let i = 0; i < 4; i++) {
			n.view.addNewPage();
			await n.v.save();
		}
		assert.equal(n.disk.files.size, 1);
		assert.equal(n.saved().pages[0]!.images[0]!.vaultPath, [...n.disk.files.keys()][0]);
		assert.doesNotMatch(n.disk.text, /base64/);
	});
	it('undo after a picture became a file does not store it a second time', async () => {
		const n = await openView({ text: notebookFile(1, (p) => p[0]!.images.push(picture(100, 100, 50, 50))) });
		n.show(0);
		(n.v.pageCanvases.get('page-1') as unknown as { deleteImage(id: string): void }).deleteImage(n.pages()[0]!.images[0]!.id);
		await n.v.save();
		n.v.historyStep(false);
		await n.v.save();
		n.v.historyStep(true);
		n.v.historyStep(false);
		await n.v.save();
		assert.equal(n.disk.files.size, 1);
	});
	it('with "store images as files" off, no file is made', async () => {
		const n = await openView({ settings: { storeImagesAsFiles: false }, text: notebookFile(1, (p) => p[0]!.images.push(picture(0, 0, 50, 50))) });
		n.view.addNewPage();
		await n.v.save();
		assert.equal(n.disk.files.size, 0);
		assert.match(n.disk.text, /base64/);
	});
	it('two saves at once end with the newest state on disk', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		const first = n.v.save();
		n.draw(0, [[10, 400], [90, 400]]);
		await Promise.all([first, n.v.save()]);
		assert.equal(n.saved().pages[0]!.strokes.length, 3);
	});
	it('a renamed PDF is written into the open notebook, not only shown', async () => {
		const n = await openView({ text: notebookFile(1, (p) => Object.assign(p[0]!, { background: 'pdf', pdf: { path: 'PDF/alt.pdf', page: 1 }, size: { width: 600, height: 800 } })) });
		n.view.onPdfRenamed('PDF', 'Skripte');
		assert.equal(n.asked.save, 1);
		await n.v.save();
		assert.equal(n.saved().pages[0]!.pdf!.path, 'Skripte/alt.pdf');
		assert.deepEqual(n.view.pdfPaths(), ['Skripte/alt.pdf']);
	});
	it('another renamed PDF changes nothing in this notebook', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.view.onPdfRenamed('PDF/a.pdf', 'PDF/b.pdf');
		assert.equal(n.asked.save, 0);
	});
	it('the notebook keeps its place for the next start when its folder is renamed', async () => {
		const n = await openView({ path: 'Notebooks/Uni/Mathe.bnp' });
		n.v.file!.path = 'Notebooks/Studium/Mathe.bnp';
		n.events.filter((e) => e.name === 'rename').forEach((e) => e.fn({ path: 'Notebooks/Studium' } as never));
		assert.equal(n.settings.lastActiveNotebookPath, 'Notebooks/Studium/Mathe.bnp');
	});
	it('renaming some other note does not touch it', async () => {
		const n = await openView({ path: 'Notebooks/Mathe.bnp' });
		n.settings.lastActiveNotebookPath = 'x';
		n.events.filter((e) => e.name === 'rename').forEach((e) => e.fn({ path: 'Notebooks/Mathe' } as never));
		assert.equal(n.settings.lastActiveNotebookPath, 'x');
	});
});

// ── pages, undo and the parts of the view that follow ────────────────────

describe('adding, removing and undoing pages', () => {
	const marked = (root: RigElement) => root.findAll('betternotebook-page-card').filter((c) => c.hasClass('is-active')).map((c) => c.attrs.get('data-page-id'));
	it('the pages on screen are in the order of the notebook after copying the first of three', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.duplicatePage('page-1');
		const onScreen = n.root.findAll('betternotebook-page').map((e) => e.attrs.get('data-page-id'));
		assert.deepEqual(onScreen, n.pages().map((p) => p.id));
		assert.equal(onScreen[0], 'page-1');
		assert.equal(onScreen[2], 'page-2');
	});
	it('the "new page" button stays below the last page after every change', async () => {
		const n = await openView({ text: notebookFile(2) });
		const last = () => (n.root.findAll('betternotebook-zoom-content')[0]!.children.at(-1) as RigElement).hasClass('betternotebook-bottom-add-container');
		for (const act of [() => n.view.addNewPage(), () => n.view.duplicatePage('page-1'), () => n.view.deletePage('page-1'), () => n.v.historyStep(false), () => n.v.historyStep(true)]) {
			act();
			assert.ok(last());
			assert.equal(n.root.findAll('betternotebook-bottom-add-container').length, 1);
		}
	});
	it('undoing a new page marks a page that is still there', { todo: 'BUG: applyHistory does not call sidebar.setActivePageId, so no page is marked after undoing the current page' }, async () => {
		const n = await openView({ text: notebookFile(2) });
		n.view.addNewPage();
		n.v.historyStep(false);
		assert.deepEqual(marked(n.root), ['page-1']);
	});
	it('undoing a new page leaves the counter right', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.view.addNewPage();
		assert.equal(n.indicator(), 'Page 3 / 3');
		n.v.historyStep(false);
		assert.equal(n.indicator(), 'Page 1 / 2');
	});
	it('undoing a deleted page keeps the place in the notebook', async () => {
		const n = await openView({ text: notebookFile(5) });
		n.view.deletePage('page-2');
		n.v.scrollContainerEl.scrollTop = 3000;
		n.v.historyStep(false);
		assert.equal(n.v.scrollContainerEl.scrollTop, 3000);
	});
	it('deleting another page does not move the current one', async () => {
		const n = await openView({ text: notebookFile(4) });
		n.view.scrollToPage('page-3');
		n.view.deletePage('page-1');
		assert.equal(n.v.activePageId, 'page-3');
		assert.equal(n.indicator(), 'Page 2 / 3');
	});
	it('page numbers on the paper follow after a page before was deleted', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.deletePage('page-1');
		assert.deepEqual(n.root.findAll('betternotebook-page-label').map((e) => e.textContent), ['Page 1 • Standard', 'Page 2 • Standard']);
	});
	it('undo reaches a page drawn on before other pages were added', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		n.view.addNewPage();
		n.v.historyStep(false);
		n.v.historyStep(false);
		assert.equal(n.pages().length, 1);
		assert.equal(n.pages()[0]!.strokes.length, 1);
		// The page on screen was rebuilt: writing on it still reaches the notebook
		n.show(0);
		n.draw(0, [[10, 600], [90, 600]]);
		assert.equal(n.pages()[0]!.strokes.length, 2);
	});
	it('inserted PDF pages appear after the current page, which is then the first of them', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.scrollToPage('page-2');
		n.view.insertPdfPages('a.pdf', [{ page: 1, size: { width: 600, height: 800 } }, { page: 2, size: { width: 600, height: 800 } }]);
		assert.deepEqual(n.pages().map((p) => p.pdf?.page ?? 0), [0, 0, 1, 2, 0]);
		win.wait(100);
		assert.equal(n.indicator(), 'Page 3 / 5');
		assert.deepEqual(marked(n.root), [n.pages()[2]!.id]);
	});
	it('a page added at once to a hidden sidebar and toolbar is still opened', async () => {
		const n = await openView({ text: notebookFile(1), settings: { toolbarHidden: true } });
		const p = n.view.addNewPage();
		win.wait(100);
		assert.equal(n.v.activePageId, p.id);
	});
	it('a new page follows the paper, format and direction of the settings', async () => {
		const n = await openView({ settings: { defaultPageFormat: 'a5', defaultOrientation: 'landscape', defaultBackground: 'dots' as never } });
		const p = n.view.addNewPage();
		assert.deepEqual([p.format, p.orientation, p.background], ['a5', 'landscape', 'dots']);
	});
	it('"clear page" empties the page in view, not the first one', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.scrollToPage('page-2');
		n.view.clearActivePageStrokes();
		assert.deepEqual(n.pages().map((p) => p.strokes.length), [1, 0, 1]);
	});
	it('a pasted picture goes onto the page in view and not over its edge', async () => {
		const n = await openView({ text: notebookFile(3) });
		n.view.scrollToPage('page-3');
		let made: { onload: (() => void) | null; naturalWidth: number; naturalHeight: number } | undefined;
		const Plain = g.Image as new () => NonNullable<typeof made>;
		g.Image = class extends Plain { constructor() { super(); this.naturalWidth = 400; this.naturalHeight = 1600; made ??= this; } };
		n.v.insertImageToActivePage('data:image/png;base64,AAAA', 'Files/a.png');
		made!.onload!();
		assert.deepEqual(n.pages().map((p) => p.images.length), [0, 0, 1]);
		const img = n.pages()[2]!.images[0]!;
		assert.deepEqual([img.width, img.height], [85, 340]);
		n.v.historyStep(false);
		assert.equal(n.pages()[2]!.images.length, 0);
	});
});

// ── settings of an open notebook ─────────────────────────────────────────

describe('settings changed while a notebook is open', () => {
	it('smoothing: the next line is smoothed, "off" leaves the points alone', async () => {
		const n = await openView({ settings: { smoothingFactor: 0.8 } });
		n.show(0);
		const zigzag: XY[] = [[100, 300], [120, 340], [140, 300], [160, 340]];
		n.draw(0, zigzag);
		assert.ok(n.pages()[0]!.strokes[1]!.points[1]!.y < 330);
		n.settings.smoothingFactor = 0;
		n.draw(0, zigzag);
		assert.deepEqual(n.pages()[0]!.strokes[2]!.points.map((p) => p.y), [300, 340, 300, 340]);
	});
	it('pressure: off means a line of even width', async () => {
		const n = await openView({ settings: { pressureSensitivity: 1 } });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		n.settings.pressureSensitivity = 0;
		n.draw(0, [[10, 400], [90, 400]]);
		assert.deepEqual(n.pages()[0]!.strokes.slice(1).map((s) => s.style.pressureSensitivity), [1, undefined]);
	});
	it('shape recognition: switched off, holding the pen no longer straightens a line', async () => {
		const n = await openView();
		n.show(0);
		const hold = () => {
			const c = n.canvasOf(0);
			dispatch(c, 'pointerdown', n.pen([100, 300]));
			for (let x = 110; x <= 300; x += 10) dispatch(c, 'pointermove', n.pen([x, 300 + (x % 20 ? 1 : 0)]));
			win.wait(1000);
			dispatch(c, 'pointerup', n.pen([300, 300], false));
		};
		hold();
		n.settings.shapeRecognitionEnabled = false;
		hold();
		assert.deepEqual(n.pages()[0]!.strokes.slice(1).map((s) => s.shape?.type), ['line', undefined]);
	});
	it('hold time: a longer time needs a longer hold', async () => {
		const n = await openView({ settings: { shapeHoldDurationMs: 1200 } });
		n.show(0);
		const c = n.canvasOf(0);
		dispatch(c, 'pointerdown', n.pen([100, 300]));
		for (let x = 110; x <= 300; x += 10) dispatch(c, 'pointermove', n.pen([x, 300]));
		win.wait(700);
		dispatch(c, 'pointerup', n.pen([300, 300], false));
		assert.equal(n.pages()[0]!.strokes[1]!.shape, undefined);
	});
	it('the finger menu can be switched off without reopening', async () => {
		const n = await openView();
		n.show(0);
		const press = () => {
			dispatch(n.canvasOf(0), 'pointerdown', { ...n.pen([400, 400]), pointerType: 'touch' });
			win.wait(1500);
			const open = body.findAll('betternotebook-radial').length;
			dispatch(n.canvasOf(0), 'pointerup', { ...n.pen([400, 400], false), pointerType: 'touch' });
			dispatch(body, 'keydown', { key: 'Escape' });
			return open;
		};
		assert.equal(press(), 1);
		n.settings.radialLongPress = false;
		assert.equal(press(), 0);
	});
	it('a colour removed in the settings disappears from the selection colours too', async () => {
		const n = await openView({ settings: { customColors: ['#111111', '#222222'] } });
		n.settings.customColors = ['#111111'];
		const events = (n.v.pageCanvases.get('page-1') as unknown as { events: { getCustomColors(): string[] } }).events;
		assert.deepEqual(events.getCustomColors(), ['#111111']);
	});
	it('switching a lasso kind off from the toolbar menu does not drop text boxes and tape', async () => {
		const n = await openView();
		n.view.toggleLassoFilter('images');
		const filter = (n.v.pageCanvases.get('page-1') as unknown as { currentStyle: StrokeStyle }).currentStyle.lassoFilter!;
		assert.deepEqual([filter.images, filter.texts, filter.tapes, filter.handwriting], [false, true, true, true]);
	});
});

// ── closing ──────────────────────────────────────────────────────────────

describe('closing a notebook leaves nothing behind', () => {
	const SITUATIONS: [string, (n: Awaited<ReturnType<typeof openView>>) => unknown][] = [
		['in the middle of a line', (n) => {
			dispatch(n.canvasOf(0), 'pointerdown', n.pen([10, 300]));
			dispatch(n.canvasOf(0), 'pointermove', n.pen([90, 300]));
		}],
		['in the middle of erasing', (n) => {
			n.view.selectTool('eraser');
			dispatch(n.canvasOf(0), 'pointerdown', n.pen([50, 10]));
		}],
		['with two fingers on the page', (n) => {
			for (const pointerId of [1, 2]) dispatch(n.canvasOf(0), 'pointerdown', { ...n.pen([100 * pointerId, 300]), pointerId, pointerType: 'touch' });
		}],
		['while a finger rests and the menu is about to open', (n) => dispatch(n.canvasOf(0), 'pointerdown', { ...n.pen([100, 300]), pointerType: 'touch' })],
		['with the radial menu open', (n) => n.v.openRadialMenu()],
		['with the pen options open', (n) => n.v.togglePenPopover(n.root)],
		['with something selected', (n) => {
			n.view.selectTool('lasso');
			n.draw(0, [[0, 0], [200, 0], [200, 60], [0, 60], [0, 0]]);
			assert.equal(n.root.findAll('betternotebook-lasso-box').length, 1);
		}],
		['while the selection is being dragged', (n) => {
			n.view.selectTool('lasso');
			n.draw(0, [[0, 0], [200, 0], [200, 60], [0, 60], [0, 0]]);
			const box = n.root.findAll('betternotebook-lasso-box')[0]!;
			dispatch(box, 'pointerdown', n.pen([50, 10]));
			dispatch(box, 'pointermove', n.pen([80, 40]));
		}],
		['with a drawn shape and its handles', (n) => {
			n.view.selectTool('shape');
			n.draw(0, [[100, 300], [200, 300], [300, 300]]);
			assert.ok(n.root.findAll('betternotebook-shape-handle').length > 0);
		}],
		['while a shape is being turned', (n) => {
			n.view.selectTool('shape');
			n.draw(0, [[100, 300], [200, 300], [300, 300]]);
			dispatch(n.root.findAll('betternotebook-rotate-handle')[0]!, 'pointerdown', n.pen([200, 270]));
		}],
		['during a wheel zoom', (n) => dispatch(n.v.scrollContainerEl, 'wheel', { deltaY: -50, ctrlKey: true, clientX: 100, clientY: 100 })],
		['right after adding a page', (n) => n.view.addNewPage()],
		['with study tape on the page', (n) => {
			n.view.selectTool('tape');
			n.draw(0, [[100, 300], [300, 300]]);
			assert.equal(n.pages()[0]!.tapes?.length, 1);
		}],
	];
	for (const [name, act] of SITUATIONS) {
		it(name, async () => {
			const before = [win.listenerCount(), elements(body)];
			const n = await openView({ text: notebookFile(2) });
			n.show(0, 1);
			const canvases = n.root.findAll('betternotebook-canvas');
			act(n);
			await n.close();
			// The hand leaves the screen afterwards
			for (const pointerId of [1, 2]) dispatch(body, 'pointerup', { pointerId, buttons: 0 });
			assert.doesNotThrow(() => win.wait(5000));
			assert.deepEqual([win.listenerCount(), elements(body)], before);
			assert.ok(canvases.every((c) => c.width === 0));
			assert.ok(Observer.all.every((o) => o.seen.size === 0), 'observers are disconnected');
			assert.deepEqual([framesOf(win), timersOf(win)], [0, 0]);
			assert.equal(n.events.length, 0, 'no vault or workspace event is still listened to');
			assert.doesNotThrow(() => n.saved());
		});
	}
	it('twenty notebooks opened and closed one after the other leave the window as it was', async () => {
		const before = [win.listenerCount(), elements(body)];
		for (let i = 0; i < 20; i++) {
			const n = await openView({ text: notebookFile(2) });
			n.show(0);
			n.draw(0, [[10, 300], [90, 300]]);
			await n.close();
		}
		win.wait(5000);
		assert.deepEqual([win.listenerCount(), elements(body)], before);
	});
	it('two open notebooks do not share strokes, tools or undo', async () => {
		const a = await openView({ text: notebookFile(1), path: 'a.bnp' });
		const b = await openView({ text: notebookFile(1), path: 'b.bnp' });
		// The stand-in hands out the observers in opening order
		for (const n of [a, b]) for (const pc of n.v.pageCanvases.values()) pc.setVisibility(true);
		a.view.selectTool('highlighter');
		b.draw(0, [[10, 300], [90, 300]]);
		assert.equal(b.pages()[0]!.strokes[1]!.style.tool, 'pen');
		a.v.historyStep(false);
		assert.deepEqual([a.pages()[0]!.strokes.length, b.pages()[0]!.strokes.length], [1, 2]);
	});
	it('closing one of two open notebooks leaves the other one working', async () => {
		const a = await openView({ text: notebookFile(1), path: 'a.bnp' });
		const b = await openView({ text: notebookFile(1), path: 'b.bnp' });
		for (const pc of b.v.pageCanvases.values()) pc.setVisibility(true);
		await a.view.onClose();
		b.draw(0, [[10, 300], [90, 300]]);
		assert.equal(b.pages()[0]!.strokes.length, 2);
		assert.ok(b.canvasOf(0).width > 0);
	});
	it('PDFs nobody shows any more are closed a moment later, those of other notebooks stay', async () => {
		const pdf = (path: string) => notebookFile(1, (p) => Object.assign(p[0]!, { background: 'pdf', pdf: { path, page: 1 } }));
		const a = await openView({ text: pdf('a.pdf') });
		const b = await openView({ text: pdf('b.pdf') });
		const source = pdfSourceFor(a.app as never);
		const kept: string[][] = [];
		source.retainOnly = (s: Set<string>) => void kept.push([...s]);
		a.app.workspace.getLeavesOfType = () => [{ view: a.view }, { view: b.view }];
		// Both views share one Obsidian in reality
		(a.view as unknown as { app: unknown }).app = a.app;
		await a.view.onClose();
		assert.deepEqual(kept, []);
		win.wait(2500);
		assert.deepEqual(kept, [['b.pdf']]);
	});
});

// ── a release the system never reports ───────────────────────────────────

/** Lets one pointer drag from `a` to `b` without the release arriving. */
function dragWithoutRelease(el: RigElement, a: XY, b: XY, pointerId = 1): void {
	const at = (p: XY) => ({ clientX: p[0], clientY: p[1], pointerType: 'mouse', pointerId });
	dispatch(el, 'pointerdown', at(a));
	for (let i = 1; i <= 4; i++) dispatch(el, 'pointermove', at([a[0] + ((b[0] - a[0]) * i) / 4, a[1] + ((b[1] - a[1]) * i) / 4]));
}
const lassoed = (over: Partial<RigOptions> = {}) => {
	const r = pageRig({ tool: 'lasso', page: { strokes: [ink([[100, 100], [200, 200]])] }, ...over });
	r.drag([[80, 80], [220, 80], [220, 220], [80, 220], [80, 80]]);
	assert.equal(r.find('betternotebook-lasso-box').length, 1);
	return r;
};
const shaped = () => {
	const r = pageRig({ tool: 'shape', page: { strokes: [rectShape(100, 100, 300, 200)] } });
	r.tap([100, 150], { device: 'mouse' });
	assert.ok(r.find('betternotebook-shape-handle').length > 0);
	return r;
};

describe('a release that never arrives', () => {
	it('a finger line left hanging does not stop the pen', () => {
		const r = pageRig();
		r.down([10, 10], { device: 'touch', id: 7 });
		r.move([50, 50], { device: 'touch', id: 7 });
		r.drag([[100, 300], [200, 300]], { id: 2 });
		assert.equal(r.strokes.length, 1);
		assert.equal(r.strokes[0]!.points[0]!.y, 300);
	});
	it('a pen line left hanging does not stop the next pen line', { todo: 'BUG: onPointerDown ignores every pen press while a pen stroke is open, also of a new pointer; after one lost release the pen is dead until the window loses focus' }, () => {
		const r = pageRig();
		r.down([10, 10], { id: 1 });
		r.move([50, 50], { id: 1 });
		r.win.wait(3000);
		const c = r.canvas;
		for (const [type, x] of [['pointerdown', 100], ['pointermove', 200], ['pointerup', 200]] as const) {
			dispatch(c, type, { clientX: x, clientY: 300, pointerType: 'pen', pointerId: 2, buttons: type === 'pointerup' ? 0 : 1 });
		}
		assert.ok(r.strokes.some((s) => s.points[0]!.y === 300));
	});
	it('coming back from another window frees a pen line left hanging', () => {
		const r = pageRig();
		r.down([10, 10]);
		r.move([50, 50]);
		dispatch(null, 'blur');
		r.drag([[100, 300], [200, 300]], { id: 2 });
		assert.equal(r.strokes.length, 1);
	});
	it('coming back from another window ends a lasso left hanging', () => {
		const r = pageRig({ tool: 'lasso', page: { strokes: [ink([[100, 100], [200, 200]])] } });
		r.down([80, 80]);
		r.move([220, 80]);
		dispatch(null, 'blur');
		assert.equal(r.lasso.isLassoDrawing, false);
	});
	const HOVER: [string, () => { r: ReturnType<typeof pageRig>; el: RigElement; from: XY; state: () => unknown }][] = [
		['a picture', () => {
			const r = pageRig({ page: { images: [picture(100, 100)] } });
			return { r, el: r.find('betternotebook-image-wrapper')[0]!, from: [150, 140], state: () => [r.page.images[0]!.x, r.page.images[0]!.y] };
		}],
		['the corner of a picture', () => {
			const r = pageRig({ page: { images: [picture(100, 100)] } });
			return { r, el: r.find('betternotebook-image-resize-handle')[0]!, from: [200, 180], state: () => r.page.images[0]!.width };
		}],
		['a selection', () => {
			const r = lassoed();
			return { r, el: r.find('betternotebook-lasso-box')[0]!, from: [150, 150], state: () => r.strokes[0]!.points[0]!.x };
		}],
		['the corner of a selection', () => {
			const r = lassoed();
			return { r, el: r.find('role-br')[0]!, from: [208, 208], state: () => r.strokes[0]!.points[1]!.x };
		}],
		['the handle of a shape', () => {
			const r = shaped();
			return { r, el: r.find('betternotebook-shape-handle')[0]!, from: [100, 100], state: () => JSON.stringify(r.strokes[0]!.shape!.handles) };
		}],
		['the turn button of a shape', () => {
			const r = shaped();
			return { r, el: r.find('betternotebook-rotate-handle')[0]!, from: [200, 72], state: () => JSON.stringify(r.strokes[0]!.shape!.handles) };
		}],
	];
	for (const [name, setup] of HOVER) {
		it(`${name} does not follow the mouse once its button is up`, { todo: 'BUG: drags on pictures, selections and shapes ignore that a move reports no pressed button; after a lost release the object sticks to the mouse' }, () => {
			const { el, from, state } = setup();
			dragWithoutRelease(el, from, [from[0] + 40, from[1] + 40]);
			const dropped = state();
			for (const d of [80, 120]) dispatch(el, 'pointermove', { clientX: from[0] + d, clientY: from[1] + d, pointerType: 'mouse', pointerId: 1, buttons: 0 });
			assert.deepEqual(state(), dropped);
		});
		it(`${name}: a drag that never ended is still one undo step once the page is closed`, () => {
			const { r, el, from, state } = setup();
			const start = state();
			dragWithoutRelease(el, from, [from[0] + 40, from[1] + 40]);
			assert.notDeepEqual(state(), start);
			r.destroy();
			r.engine.undo();
			assert.deepEqual(state(), start);
		});
	}
});

// ── a notebook in a window of its own ────────────────────────────────────

/** Main window that is still there but not the one the notebook is in. */
function popout(): RigWindow {
	const main = new RigWindow();
	main.now = win?.now ?? 0;
	Object.assign(main, { innerWidth: 3000 });
	g.window = main;
	return main;
}

const penOptions = (anchorEl: RigElement) => new PenPopover({ anchorEl, currentStyle: { smoothing: 0 }, currentDashStyle: 'solid', stylusOnlyMode: false, onClose() {} } as never);

describe('a notebook in a popout window', () => {
	it('the line under the pen is drawn by the window it is in', () => {
		const r = pageRig();
		const main = popout();
		r.down([10, 10]);
		r.move([60, 60]);
		r.win.frame();
		const live = r.find('betternotebook-live-canvas')[0]!;
		assert.ok(inkCalls(live).length > 0);
		assert.deepEqual([framesOf(main), timersOf(main), main.listenerCount()], [0, 0, 0]);
		r.up([60, 60]);
		assert.equal(r.strokes.length, 1);
	});
	it('holding the pen straightens a line', () => {
		const r = pageRig();
		const main = popout();
		r.down([100, 100]);
		for (let x = 110; x <= 300; x += 10) r.move([x, 100 + (x % 20 ? 1 : 0)]);
		r.win.wait(600);
		r.up([300, 100]);
		assert.equal(r.strokes[0]!.shape?.type, 'line');
		assert.equal(timersOf(main), 0);
	});
	it('a finger long press opens the menu, again and again', () => {
		const r = pageRig();
		popout();
		for (let i = 1; i <= 3; i++) {
			r.down([400, 400], { device: 'touch', id: i });
			r.win.wait(1000);
			// Lifted over the menu, which lies above the page
			dispatch(null, 'pointerup', { pointerId: i, pointerType: 'touch', buttons: 0 });
			assert.equal(r.log.radial.length, i);
		}
	});
	for (const [name, setup] of [['a selection is moved', () => {
		const r = lassoed();
		return { r, el: r.find('betternotebook-lasso-box')[0]!, from: [150, 150] as XY, now: () => r.strokes[0]!.points[0]!.x, want: 140 };
	}], ['a selection is scaled', () => {
		const r = lassoed();
		return { r, el: r.find('role-br')[0]!, from: [208, 208] as XY, now: () => r.strokes[0]!.points[0]!.x > 100 && r.strokes[0]!.points[1]!.x > 205, want: true };
	}], ['a shape is pulled at its corner', () => {
		const r = shaped();
		return { r, el: r.find('betternotebook-shape-handle').find((h) => h.attrs.get('data-handle-id') === 'h_corner_2')!, from: [300, 200] as XY, now: () => r.strokes[0]!.shape!.handles.find((h) => h.id === 'h_corner_2')!.x, want: 340 };
	}], ['a picture is moved', () => {
		const r = pageRig({ page: { images: [picture(100, 100)] } });
		return { r, el: r.find('betternotebook-image-wrapper')[0]!, from: [150, 140] as XY, now: () => r.page.images[0]!.x, want: 140 };
	}]] as [string, () => { r: ReturnType<typeof pageRig>; el: RigElement; from: XY; now: () => unknown; want: unknown }][]) {
		it(`${name}, and nothing is left behind in either window`, () => {
			const { r, el, from, now, want } = setup();
			const main = popout();
			dragWithoutRelease(el, from, [from[0] + 40, from[1] + 40]);
			dispatch(el, 'pointerup', { clientX: from[0] + 40, clientY: from[1] + 40, buttons: 0 });
			assert.deepEqual(now(), want);
			assert.equal(main.listenerCount(), 0);
			r.destroy();
			assert.equal(r.win.listenerCount(), 0);
		});
	}
	it('in the main window a press beside the tool options and Escape close them', () => {
		for (const act of [() => dispatch(body, 'pointerdown'), () => dispatch(body, 'keydown', { key: 'Escape' })]) {
			const p = penOptions(body.createDiv());
			p.open();
			act();
			assert.equal(p.isOpen(), false);
		}
	});
	it('a press beside the tool options closes them', { todo: 'BUG: tool-popovers.ts and lasso-popover.ts listen on the global window; in a popout window outside presses never arrive there' }, () => {
		popout();
		const p = penOptions(body.createDiv());
		p.open();
		assert.equal(p.isOpen(), true);
		dispatch(body, 'pointerdown');
		assert.equal(p.isOpen(), false);
	});
	it('Escape closes the lasso options', { todo: 'BUG: tool-popovers.ts and lasso-popover.ts listen on the global window; in a popout window Escape never arrives there' }, () => {
		popout();
		const p = new LassoPopover({ anchorEl: body.createDiv(), currentStyle: { lassoFilter: { ...DEFAULT_LASSO_FILTER } }, clipsShown: true, onClose() {} } as never);
		p.open();
		assert.equal(p.isOpen(), true);
		dispatch(body, 'keydown', { key: 'Escape' });
		assert.equal(p.isOpen(), false);
	});
	it('the tool options stay inside a small window', { todo: 'BUG: updatePosition measures the global window, not the one the options are in' }, () => {
		popout();
		win.innerWidth = 600;
		const anchor = body.createDiv();
		anchor.getBoundingClientRect = () => ({ left: 560, right: 590, top: 10, bottom: 40, width: 30, height: 30 }) as never;
		const p = penOptions(anchor);
		p.open();
		const el = body.findAll('betternotebook-tool-popover')[0]!;
		assert.ok(parseFloat(el.style.left!) + el.offsetWidth <= 600);
	});
	it('the radial menu opens in that window, listens there and lets go again', () => {
		const main = popout();
		const before = win.listenerCount();
		const menu = new RadialMenu({ clientX: 500, clientY: 500, pointerId: null, tools: [{ tool: 'pen', icon: 'x', label: 'Pen' }], activeTool: 'pen', colors: [], activeColor: '', labels: { undo: '', redo: '', close: '' }, canUndo: () => true, canRedo: () => true, onTool() {}, onColor() {}, onUndo() {}, onRedo() {} } as never);
		menu.open();
		assert.ok(win.listenerCount() > before);
		assert.equal(main.listenerCount(), 0);
		dispatch(body, 'keydown', { key: 'Escape' });
		assert.equal(menu.isOpen(), false);
		assert.equal(win.listenerCount(), before);
	});
	it('swiping along the colours scrolls them', { todo: 'BUG: DrawingView registers the swipe on the global window (onOpen), so it does nothing in a popout window' }, async () => {
		popout();
		const n = await openView();
		const strip = (n.view as unknown as { colorSliderViewportEl: RigElement }).colorSliderViewportEl;
		dispatch(strip, 'pointerdown', { clientX: 100 });
		dispatch(strip, 'pointermove', { clientX: 60 });
		assert.equal(strip.scrollLeft, 40);
	});
	it('a page moved to another window leaves no listener in the old one when it closes', { todo: 'BUG: PageCanvas removes its window listeners from the window it is in now; after "Move to new window" those in the old window stay and keep the page alive' }, () => {
		const r = pageRig();
		const old = r.win;
		const getter = Object.getOwnPropertyDescriptor(RigElement.prototype, 'ownerDocument')!;
		const next = new RigWindow();
		Object.defineProperty(RigElement.prototype, 'ownerDocument', { configurable: true, get: () => ({ defaultView: next, body, fonts: undefined, activeElement: null }) });
		try {
			r.destroy();
		} finally {
			Object.defineProperty(RigElement.prototype, 'ownerDocument', getter);
		}
		assert.equal(old.listenerCount(), 0);
	});
});

// ── browsers that lack something ─────────────────────────────────────────

describe('tablets and older browsers', () => {
	it('without bundled pointer events (iPad before 18.2) lines, eraser and lasso work', () => {
		const old = (r: ReturnType<typeof pageRig>, pts: XY[]) => {
			const at = (p: XY, buttons = 1) => ({ clientX: p[0], clientY: p[1], pointerType: 'pen', buttons, getCoalescedEvents: undefined });
			dispatch(r.canvas, 'pointerdown', at(pts[0]!));
			for (const p of pts) dispatch(r.canvas, 'pointermove', at(p));
			dispatch(r.canvas, 'pointerup', at(pts.at(-1)!, 0));
		};
		const r = pageRig({ style: { eraserMode: 'stroke' } });
		old(r, [[100, 100], [200, 100], [300, 100]]);
		assert.deepEqual(r.strokes[0]!.points.map((p) => p.x), [100, 200, 300]);
		r.tool('lasso');
		old(r, [[50, 50], [350, 50], [350, 150], [50, 150]]);
		assert.equal(r.find('betternotebook-lasso-box').length, 1);
		r.tool('eraser');
		old(r, [[200, 50], [200, 150]]);
		assert.equal(r.strokes.length, 0);
	});
	it('a browser that refuses to capture the pointer still lets one write, move and pull', () => {
		const set = RigElement.prototype.setPointerCapture;
		RigElement.prototype.setPointerCapture = () => { throw new Error('NotFoundError'); };
		try {
			const r = pageRig({ page: { images: [picture(400, 400)] } });
			r.drag([[10, 10], [90, 90]]);
			assert.equal(r.strokes.length, 1);
			const img = r.find('betternotebook-image-wrapper')[0]!;
			dragWithoutRelease(img, [450, 440], [470, 440]);
			dispatch(img, 'pointerup', { buttons: 0 });
			assert.equal(r.page.images[0]!.x, 420);
			const l = lassoed();
			const box = l.find('betternotebook-lasso-box')[0]!;
			dragWithoutRelease(box, [150, 150], [170, 150]);
			dispatch(box, 'pointerup', { buttons: 0 });
			assert.equal(l.strokes[0]!.points[0]!.x, 120);
		} finally {
			RigElement.prototype.setPointerCapture = set;
		}
	});
	it('a browser without opaque canvases still gets a page', () => {
		const get = RigElement.prototype.getContext;
		const asked: unknown[] = [];
		RigElement.prototype.getContext = function (this: RigElement, ...a: unknown[]) {
			asked.push(a[1]);
			return a[1] ? (null as never) : get.call(this);
		} as never;
		try {
			const r = pageRig();
			r.drag([[10, 10], [90, 90]]);
			assert.equal(r.strokes.length, 1);
			assert.deepEqual(asked.slice(0, 2), [{ alpha: false }, undefined]);
		} finally {
			RigElement.prototype.getContext = get;
		}
	});
	it('fonts that finish loading redraw pages with text only, and closed pages not at all', () => {
		const getter = Object.getOwnPropertyDescriptor(RigElement.prototype, 'ownerDocument')!;
		const heard = new Set<() => void>();
		const fonts = { ready: new Promise(() => {}), addEventListener: (_t: string, f: () => void) => heard.add(f), removeEventListener: (_t: string, f: () => void) => heard.delete(f) };
		Object.defineProperty(RigElement.prototype, 'ownerDocument', { configurable: true, get() { return { ...getter.get!.call(this), fonts }; } });
		try {
			const plain = pageRig();
			plain.win.frame();
			heard.forEach((f) => f());
			assert.equal(framesOf(plain.win), 0);
			plain.destroy();
			assert.equal(heard.size, 0);
			const text = { id: 't', x: 50, y: 50, width: 200, blocks: [{ type: 'p', runs: [{ text: 'Hallo' }] }], fontFamily: 'default', fontSize: 12, color: '#000', style: {} };
			const r = pageRig({ page: { texts: [] } });
			r.page.texts = NotebookEngine.deserialize(JSON.stringify({ pages: [{ id: 'a', texts: [text] }] })).pages[0]!.texts;
			heard.forEach((f) => f());
			assert.equal(framesOf(r.win), 1);
			r.destroy();
			assert.equal(framesOf(r.win), 0);
		} finally {
			Object.defineProperty(RigElement.prototype, 'ownerDocument', getter);
		}
	});
	const clipboard = (value: unknown) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: value } });
	const paste = (n: Awaited<ReturnType<typeof openView>>) => (n.view as unknown as { pasteImageFromClipboard(): Promise<void> }).pasteImageFromClipboard();
	it('a tablet without clipboard access says that nothing could be pasted', async () => {
		const n = await openView();
		const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		try {
			clipboard(undefined);
			await paste(n);
			clipboard({ read: async () => { throw new Error('NotAllowedError'); } });
			await paste(n);
			clipboard({ read: async () => [{ types: ['text/plain'] }] });
			await paste(n);
		} finally {
			if (saved) Object.defineProperty(globalThis, 'navigator', saved);
			else delete g.navigator;
		}
		assert.deepEqual(Notice.shown, [t('img_clipboard_empty'), t('img_clipboard_denied'), t('img_clipboard_empty')]);
	});
	it('a link that cannot be copied is shown, so it can be typed', async () => {
		const n = await openView({ text: notebookFile(2) });
		const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		try {
			clipboard({ writeText: async () => { throw new Error('denied'); } });
			(n.view as unknown as { copyEmbedLink(id: string): void }).copyEmbedLink('page-2');
			await settle();
		} finally {
			if (saved) Object.defineProperty(globalThis, 'navigator', saved);
			else delete g.navigator;
		}
		assert.deepEqual(Notice.shown, ['![[Mathe.bnp#2]]']);
	});
	it('a link to something just drawn is copied only with the drawing on disk', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		try {
			clipboard({ writeText: async () => {} });
			(n.view as unknown as { copyEmbedLink(id: string): void }).copyEmbedLink('page-1');
			await settle();
		} finally {
			if (saved) Object.defineProperty(globalThis, 'navigator', saved);
			else delete g.navigator;
		}
		assert.equal(n.saved().pages[0]!.strokes.length, 2);
	});
	const sources = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
		const p = `${dir}/${f}`;
		return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
	});
	const root = new URL('..', import.meta.url).pathname;
	it('no regular expression looks behind: iPads before 16.4 would not load the plugin at all', () => {
		for (const f of sources(`${root}src`)) assert.doesNotMatch(readFileSync(f, 'utf8'), /\(\?<[=!]/, f);
	});
	it('no function is used that tablets with iPadOS 16 lack', () => {
		for (const f of sources(`${root}src`)) {
			assert.doesNotMatch(readFileSync(f, 'utf8'), /\.(toSpliced|toReversed|isSubsetOf|symmetricDifference|bufferedAmount)\(|(Object|Map)\.groupBy|Promise\.withResolvers|URL\.parse\(|RegExp\.escape/, f);
		}
	});
});

// ── dark theme ───────────────────────────────────────────────────────────

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const rules = parseRules(css);
/** Declared values of a property for every rule that names exactly this class last. */
const valuesOf = (cls: string, prop: string) => rules
	.filter((r) => splitSelectors(r.selector).some((sel) => new RegExp(`\\.${cls}$`).test(sel)))
	.flatMap((r) => (r.decls.has(prop) ? [r.decls.get(prop)!] : []));

describe('dark theme', () => {
	it('a page is drawn exactly as in the light theme: white paper, same ink', () => {
		const drawn = (dark: boolean) => {
			const r = pageRig({ page: { background: 'grid', strokes: [ink([[10, 10], [90, 90]])] } });
			if (dark) (r.pageEl.parent!.parent as RigElement).addClass('theme-dark');
			r.canvas.calls.length = 0;
			r.pc.refresh();
			r.win.frame();
			return JSON.stringify(r.canvas.calls.map((c) => [c.op, c.fillStyle, c.strokeStyle]));
		};
		const light = drawn(false);
		assert.match(light, /#ffffff/);
		assert.equal(drawn(true), light);
	});
	it('the paper of page and embed is white in the style sheet, and no theme rule changes it', () => {
		for (const cls of ['betternotebook-page', 'betternotebook-embed-canvas']) assert.deepEqual(valuesOf(cls, 'background-color'), ['#ffffff'], cls);
		for (const r of rules.filter((x) => /theme-(dark|light)/.test(x.selector))) assert.doesNotMatch(r.selector, /betternotebook-(page|canvas|embed|text|image|tape|live)/);
	});
	it('nothing inverts or dims the paper', () => {
		for (const r of rules) {
			if (/canvas|betternotebook-page(?![\w-])/.test(r.selector)) assert.ok(!r.decls.has('filter') && !r.decls.has('opacity'), r.selector);
		}
	});
	it('a text box being edited keeps its own colour, not the text colour of the dark theme', () => {
		const color = valuesOf('betternotebook-text-editor', 'color');
		assert.ok(color.length > 0);
		for (const c of color) assert.match(c, /--bn-text-color/);
	});
	it('switching the theme redraws pages with text only when their font changed', () => {
		let changed = () => {};
		const app = { workspace: { on: (_n: string, f: () => void) => { changed = f; return {}; }, offref: () => { changed = () => {}; } } };
		let font = 'Inter';
		const r = pageRig({ page: { texts: [{ id: 't', x: 50, y: 50, width: 200, blocks: [{ type: 'p', runs: [{ text: 'Hallo' }] }], fontFamily: 'default', fontSize: 12, color: '#000000', style: { border: 'none' } } as never] } });
		g.activeDocument = { body, defaultView: { getComputedStyle: () => ({ getPropertyValue: () => font }) } };
		const PageCanvasClass = r.pc.constructor as new (...a: unknown[]) => PageCanvas;
		const pc = new PageCanvasClass(body, r.page, { tool: 'pen', width: 2, color: '#000000' }, { getInkSettings: () => r.ink }, app);
		pc.setVisibility(true);
		r.win.frame();
		changed();
		assert.equal(framesOf(r.win), 0, 'same font: nothing to do');
		font = 'Georgia';
		changed();
		assert.equal(framesOf(r.win), 1);
		pc.destroy();
	});
});

// ── languages written from right to left ─────────────────────────────────

describe('right-to-left languages', () => {
	const RTL = ['ar', 'ur', 'ckb', 'sdh'] as const;
	for (const lang of RTL) {
		it(`${lang}: the interface runs right to left, the pen writes where it touches`, async () => {
			setLanguage(lang);
			const n = await openView({ settings: { smoothingFactor: 0 } });
			assert.equal(n.root.findAll('betternotebook-view-root')[0]!.attrs.get('dir'), 'rtl');
			n.show(0);
			n.draw(0, [[100, 300], [200, 310]]);
			assert.deepEqual(n.pages()[0]!.strokes[1]!.points.map((p) => [p.x, p.y]), [[100, 300], [200, 310]]);
		});
	}
	it('the drawing area keeps left-to-right coordinates, also inside an RTL interface', () => {
		assert.deepEqual(valuesOf('betternotebook-scroll-container', 'direction'), ['ltr']);
		for (const cls of ['betternotebook-zoom-content', 'betternotebook-zoom-sizer', 'betternotebook-page', 'betternotebook-canvas']) assert.deepEqual(valuesOf(cls, 'direction'), [], cls);
	});
	it('arrows for the previous and next page point the other way', async () => {
		setLanguage('ar');
		const n = await openView({ text: notebookFile(3) });
		const arrows = n.root.querySelectorAll('.is-directional');
		assert.ok(arrows.length >= 2);
		assert.ok(rules.some((r) => r.selector === "[dir='rtl'] .is-directional svg" && r.decls.get('transform') === 'scaleX(-1)'));
	});
	it('the current direction is taken over while the notebook is open, without rebuilding the pages', async () => {
		const n = await openView({ text: notebookFile(2) });
		n.show(0);
		const before = n.canvasOf(0);
		for (const [lang, dir] of [['ar', 'rtl'], ['de', 'ltr'], ['ur', 'rtl'], ['en', 'ltr']] as const) {
			setLanguage(lang);
			n.view.onLanguageChanged();
			assert.equal(n.root.findAll('betternotebook-view-root')[0]!.attrs.get('dir'), dir);
		}
		assert.equal(n.canvasOf(0), before);
		assert.ok(before.width > 0);
	});
	it('undo history and selection tool survive a change of language', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.draw(0, [[10, 300], [90, 300]]);
		setLanguage('ar');
		n.view.onLanguageChanged();
		n.v.historyStep(false);
		assert.equal(n.pages()[0]!.strokes.length, 1);
	});
	it('untitled pages are named in the language of the app, in all of them, and never saved that way', async () => {
		const n = await openView({ text: notebookFile(1) });
		const before = n.view.getViewData();
		const names = new Set<string>();
		for (const { code } of SUPPORTED_LANGUAGES as { code: string }[]) {
			if (code === 'auto') continue;
			setLanguage(code as never);
			n.view.onLanguageChanged();
			const label = n.root.findAll('betternotebook-page-label')[0]!.textContent;
			assert.ok(label.startsWith(`${t('sidebar_page')} 1`), `${code}: ${label}`);
			names.add(label);
		}
		assert.ok(names.size >= 10, 'languages differ');
		assert.equal(n.view.getViewData(), before);
	});
});

// ── the style sheet on tablets ───────────────────────────────────────────

describe('style sheet on touch screens', () => {
	it('a finger on the pages or on the radial menu never makes the browser scroll or zoom by itself', () => {
		// Counts for everything inside: page, canvas, pictures, frames, handles
		for (const cls of ['betternotebook-scroll-container', 'betternotebook-radial-backdrop']) assert.deepEqual(valuesOf(cls, 'touch-action'), ['none'], cls);
	});
	it('nothing on the page allows the browser its own finger gestures again', () => {
		for (const r of rules.filter((x) => x.decls.has('touch-action') && /-(page|canvas|image|shape|lasso|clip|rotate|text-(editor|overlay|handle)|tape)/.test(x.selector))) {
			// Bars hold buttons only: a quick double tap must not zoom there
			assert.match(r.decls.get('touch-action')!, /^(none|manipulation)$/, r.selector);
		}
	});
	it('whatever only shows under a mouse has a way to show without one', () => {
		// Selectors that hide until hover, and what the (hover: none) blocks bring back
		const hidden = rules.filter((r) => r.decls.get('opacity') === '0' && /caret-btn|card-actions/.test(r.selector));
		assert.equal(hidden.length, 2);
		const touch = [...css.matchAll(/@media \(hover: none\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]!).join('\n');
		for (const name of ['betternotebook-tool-caret-btn', 'betternotebook-page-card-actions']) assert.match(touch, new RegExp(`${name}[^}]*opacity: 1`));
	});
	it('every own variable that is read is set somewhere or has a fallback', () => {
		const set = new Set([...css.matchAll(/^\s*(--bnb?-[\w-]+):/gm)].map((m) => m[1]!));
		const src = ['src/ui', 'src/engine', 'src/text', 'src/tape', 'src/clips'].flatMap((d) => {
			const dir = new URL(`../${d}/`, import.meta.url).pathname;
			return readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(dir + f, 'utf8'));
		}).join('\n');
		for (const m of css.matchAll(/var\((--bnb?-[\w-]+)(,)?/g)) {
			assert.ok(set.has(m[1]!) || m[2] || src.includes(m[1]!), m[1]);
		}
	});
	it('bars, handles and frames on the page keep their size at every zoom', () => {
		for (const cls of ['betternotebook-shape-floating-bar', 'betternotebook-lasso-floating-bar', 'betternotebook-shape-handle', 'betternotebook-lasso-handle', 'betternotebook-rotate-handle', 'betternotebook-image-resize-handle']) {
			const bodyText = rules.filter((r) => splitSelectors(r.selector).some((x) => x.includes(`.${cls}`))).flatMap((r) => [...r.decls.values()]).join(' ');
			assert.match(bodyText, /--bnb-ui-scale/, cls);
		}
	});
	it('animations stop for people who asked their system for less motion', () => {
		assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
	});
});

// ── pages shown in notes ─────────────────────────────────────────────────

/** Embeds of one notebook in a note of 700 px. */
function note(opts: { text?: string } = {}) {
	const file = tfile('Notebooks/Mathe.bnp');
	const disk = { text: opts.text ?? notebookFile(3), reads: 0, wait: null as Promise<void> | null };
	const changed: ((f: TFile) => void)[] = [];
	const opened: unknown[][] = [];
	const app = {
		vault: {
			on: (_n: string, f: (x: TFile) => void) => { changed.push(f); return f; },
			cachedRead: async () => { disk.reads++; await disk.wait; return disk.text; },
			getAbstractFileByPath: () => null,
		},
		metadataCache: { getFirstLinkpathDest: () => null },
	};
	const embed = async (subpath: string, load = true) => {
		const el = Object.assign(body.createDiv(), { clientWidth: 700 });
		const e = new NotebookPageEmbed({ app, containerEl: el } as unknown as EmbedContext, file, subpath, (...a) => void opened.push(a));
		Object.assign(e, { registerDomEvent: (x: RigElement, type: string, f: never) => x.addEventListener(type, f) });
		const from = Observer.all.length;
		e.onload();
		const [io, ro] = Observer.all.slice(from) as [Observer, Observer];
		if (load) await e.loadFile();
		return {
			e, el, io, ro,
			canvas: el.findAll('betternotebook-embed-canvas')[0]!,
			caption: () => el.findAll('betternotebook-embed-caption')[0]!.textContent,
			see: (on = true) => io.tell([{ isIntersecting: on }]),
		};
	};
	return { embed, disk, opened, change: async (f: TFile = file) => { changed.forEach((x) => x(f)); await settle(); }, file };
}

describe('pages shown in notes', () => {
	it('a note with thirty pages draws only those in view', async () => {
		const n = note();
		const all = [];
		for (let i = 0; i < 30; i++) all.push(await n.embed('#1'));
		all[3]!.see();
		all[4]!.see();
		assert.equal(all.filter((x) => x.canvas.width > 0).length, 2);
	});
	it('on a phone a page is drawn with 2 pixels per point at most', async () => {
		const x = await note().embed('#1');
		win.devicePixelRatio = 3;
		x.see();
		assert.deepEqual([x.canvas.style.width, x.canvas.width], ['700px', 1400]);
	});
	it('a wide page in a wide note stays within 1600 pixels', async () => {
		const x = await note({ text: notebookFile(1, (p) => (p[0]!.size = { width: 3000, height: 1000 })) }).embed('#1');
		win.devicePixelRatio = 2;
		Object.assign(x.el, { clientWidth: 2500 });
		x.see();
		assert.deepEqual([x.canvas.width, x.canvas.height], [1600, 533]);
	});
	it('resizing that changes nothing draws nothing, so it cannot run in circles', async () => {
		const x = await note().embed('#1');
		x.see();
		const before = x.canvas.calls.length;
		for (let i = 0; i < 10; i++) x.ro.tell([]);
		assert.equal(x.canvas.calls.length, before);
	});
	it('shows new ink after the notebook was saved', async () => {
		const n = note();
		const x = await n.embed('#1');
		x.see();
		x.canvas.calls.length = 0;
		n.disk.text = notebookFile(3, (p) => p[0]!.strokes.push(ink([[5, 500], [90, 500]])));
		await n.change();
		assert.equal(inkCalls(x.canvas).length, 2);
	});
	it('does not read the notebook when some other file changes', async () => {
		const n = note();
		await n.embed('#1');
		await n.change(tfile('Notebooks/Bio.bnp'));
		assert.equal(n.disk.reads, 1);
	});
	it('a change far down the note is not drawn until one scrolls there', async () => {
		const n = note();
		const x = await n.embed('#1');
		x.see();
		x.see(false);
		x.canvas.calls.length = 0;
		n.disk.text = notebookFile(3, (p) => p[0]!.strokes.push(ink([[5, 500], [90, 500]])));
		await n.change();
		assert.equal(x.canvas.calls.length, 0);
		x.see();
		assert.equal(inkCalls(x.canvas).length, 2);
	});
	it('a file caught in the middle of a sync says so, and the page returns with the next change', async () => {
		const n = note();
		const x = await n.embed('#2');
		x.see();
		const good = n.disk.text;
		n.disk.text = good.slice(0, 100);
		await n.change();
		assert.ok(x.el.hasClass('is-error'));
		assert.ok(x.caption().includes(t('embed_unreadable')));
		n.disk.text = good;
		await n.change();
		assert.ok(!x.el.hasClass('is-error'));
		assert.equal(x.caption(), 'Mathe · Page 2');
	});
	it('a page that was deleted is reported instead of showing its neighbour', async () => {
		const n = note();
		const x = await n.embed('#3');
		n.disk.text = notebookFile(2);
		await n.change();
		assert.ok(x.caption().includes(t('embed_page_not_found')));
	});
	it('a click opens the notebook at that page and does not edit the note', async () => {
		const n = note();
		const x = await n.embed('#2');
		const e = dispatch(x.canvas, 'click');
		assert.deepEqual(n.opened, [[n.file, '#2', false]]);
		assert.ok(e.defaultPrevented && e.stopped);
	});
	it('closing the note frees the pixels and stops watching', async () => {
		const x = await note().embed('#1');
		x.see();
		assert.ok(x.canvas.width > 0);
		x.e.onunload();
		assert.deepEqual([x.canvas.width, x.canvas.height, x.io.seen.size, x.ro.seen.size], [0, 0, 0, 0]);
	});
	it('a note closed while its page is still loading does not take memory afterwards', { todo: 'BUG: loadFile does not notice onunload; it draws into the freed canvas and keeps picture URLs' }, async () => {
		const n = note();
		const x = await n.embed('#1', false);
		x.see();
		let go = () => {};
		n.disk.wait = new Promise((r) => (go = r));
		const loading = x.e.loadFile();
		x.e.onunload();
		go();
		await loading;
		assert.equal(x.canvas.width, 0);
	});
	it('the paper is white and the ink the same in a dark note', async () => {
		body.addClass('theme-dark');
		const x = await note().embed('#1');
		x.see();
		assert.equal(x.canvas.calls.find((c) => c.op === 'fillRect')!.fillStyle, '#ffffff');
		assert.equal(inkCalls(x.canvas)[0]!.strokeStyle, '#242424');
	});
});

// ── fixes that must not come back ────────────────────────────────────────

describe('fixed problems of earlier versions', () => {
	const strip = (id: string): PageTape => ({ id, points: [{ x: 100, y: 100, pressure: 0.5, time: 0 }, { x: 300, y: 100, pressure: 0.5, time: 1 }], color: '#FDE9A9', width: 40, strokes: [] }) as never;
	it('1.0: highlighter over text stays under it after erasing next to both', () => {
		const r = pageRig({ page: { strokes: [ink([[10, 100], [200, 100]], { id: 'text' }), ink([[10, 100], [200, 100]], { id: 'mark', style: { tool: 'highlighter', color: '#ffee00', width: 20 } as StrokeStyle }), ink([[205, 60], [205, 140]], { id: 'x' })] } });
		r.canvas.calls.length = 0;
		r.tool('eraser', { eraserMode: 'stroke', eraserRadius: 3 });
		r.drag([[230, 70], [205, 70]]);
		const order = inkCalls(r.canvas).map((c) => c.strokeStyle);
		assert.ok(order.indexOf('#ffee00') >= 0);
		assert.ok(order.indexOf('#ffee00') < order.indexOf('#242424'));
	});
	it('1.0: undo after precision erasing brings back one stroke, not its pieces as well', () => {
		const r = pageRig({ tool: 'eraser', page: { strokes: [ink([[100, 100], [200, 100], [300, 100]], { id: 'whole' })] } });
		r.drag([[200, 50], [200, 150]]);
		assert.equal(r.strokes.length, 2);
		r.undo();
		assert.deepEqual(r.strokes.map((s) => s.id), ['whole']);
	});
	it('1.0: deleting, locking and cutting a picture act on the picture that is shown after undo', () => {
		const r = pageRig({ page: { images: [picture(100, 100, 100, 80, { id: 'a' })] } });
		r.drag([[150, 140], [250, 240]], { device: 'mouse' });
		r.undo();
		r.redo();
		r.click(r.find('betternotebook-image-lock-btn')[0]!);
		assert.equal(r.page.images[0]!.isLocked, true);
		r.click(r.find('betternotebook-image-lock-badge')[0]!);
		assert.ok(!r.page.images[0]!.isLocked);
		r.click(r.find('betternotebook-image-delete-btn')[0]!);
		assert.equal(r.page.images.length, 0);
	});
	it('1.0: the opacity of the highlighter does not make the pen see-through', async () => {
		const n = await openView({ text: notebookFile(1) });
		n.show(0);
		n.view.selectTool('highlighter');
		(n.view as unknown as { highlighterOpacity: number }).highlighterOpacity = 0.3;
		n.view.selectTool('pen');
		n.draw(0, [[10, 300], [90, 300]]);
		assert.equal(n.pages()[0]!.strokes[1]!.style.opacity, 1);
	});
	it('1.0: a dashed line looks dashed while it is drawn', () => {
		const r = pageRig({ style: { dashStyle: 'dashed' } });
		r.down([10, 10]);
		r.move([90, 90]);
		r.win.frame();
		const live = r.find('betternotebook-live-canvas')[0]!;
		assert.ok(live.calls.some((c) => c.op === 'setLineDash' && (c.args[0] as unknown as number[]).length > 0));
	});
	it('1.0: a line is drawn as one path, not as one per segment (dark dots at every joint)', () => {
		const r = pageRig({ page: { strokes: [ink(Array.from({ length: 50 }, (_, i) => [10 + i * 5, 100 + (i % 3)] as XY), { style: { opacity: 0.5 } as StrokeStyle })] } });
		r.canvas.calls.length = 0;
		r.pc.refresh();
		r.win.frame();
		assert.equal(inkCalls(r.canvas).length, 1);
	});
	it('1.0: the eraser circle is gone when the pen takes over', () => {
		const r = pageRig({ tool: 'eraser' });
		r.move([100, 100], { device: 'mouse', buttons: 0 });
		assert.ok(r.find('betternotebook-eraser-cursor')[0]!.hasClass('is-active'));
		r.tool('pen');
		assert.ok(!r.find('betternotebook-eraser-cursor')[0]!.hasClass('is-active'));
	});
	it('1.3: menus on the page keep their size while the page is zoomed', () => {
		const r = lassoed();
		const bar = () => r.find('betternotebook-lasso-floating-bar')[0]!;
		const at100 = parseFloat(bar().style.maxWidth!);
		r.pc.setZoom(2);
		assert.ok(Math.abs(parseFloat(bar().style.maxWidth!) - (at100 * 2 + 16)) <= 1);
	});
	it('1.6: tapping another shape selects it at once, without a tap on empty paper between', () => {
		const r = pageRig({ page: { strokes: [rectShape(100, 100, 200, 200, { id: 'a' }), rectShape(400, 400, 500, 500, { id: 'b' })] } });
		const active = () => (r.pc as unknown as { activeShapeStroke: { id: string } | null }).activeShapeStroke?.id;
		r.tap([100, 150], { device: 'touch' });
		assert.equal(active(), 'a');
		r.tap([400, 450], { device: 'touch' });
		assert.equal(active(), 'b');
	});
	it('1.9: lines and short strokes that lie mostly inside the loop are selected', () => {
		const r = pageRig({ tool: 'lasso', page: { strokes: [ink([[100, 100], [240, 100]], { id: 'mostly' }), ink([[100, 180], [600, 180]], { id: 'hardly' })] } });
		r.drag([[80, 60], [220, 60], [220, 220], [80, 220], [80, 60]]);
		assert.deepEqual(r.lasso.getActiveSelection()!.strokes.map((s) => s.id), ['mostly']);
	});
	it('1.10: finger drags on frames, boxes and handles tell Obsidian to keep its sidebar shut', () => {
		const r = lassoed();
		for (const cls of ['betternotebook-lasso-box', 'betternotebook-lasso-handle', 'betternotebook-canvas']) {
			assert.ok(r.find(cls)[0]!.closest('.betternotebook-page')!.attrs.get('data-ignore-swipe') === 'true', cls);
		}
	});
	it('1.10: undo while a frame is dragged ends the drag; the next line is a step of its own', () => {
		const r = pageRig({ tool: 'lasso', page: { clips: [{ id: 'c1', name: 'A', x: 100, y: 200, width: 200, height: 100 }] } });
		const label = r.find('betternotebook-clip-label')[0]!;
		dispatch(label, 'pointerdown', { clientX: 110, clientY: 190 });
		for (const d of [20, 40, 60]) dispatch(label, 'pointermove', { clientX: 110 + d, clientY: 190 });
		r.undo();
		assert.equal(r.page.clips![0]!.x, 100);
		dispatch(label, 'pointerup', { clientX: 170, clientY: 190, buttons: 0 });
		r.tool('pen');
		r.drag([[10, 600], [90, 600]]);
		r.undo();
		assert.equal(r.strokes.length, 0);
		assert.equal(r.page.clips![0]!.x, 100);
	});
	it('study tape: covering again after a reload keeps what is under it out of sight', () => {
		const r = pageRig({ page: { tapes: [strip('t1')], strokes: [ink([[150, 100], [250, 100]])] } });
		r.tap([200, 100]);
		assert.ok(r.openTapes.has('t1'));
		r.pc.setVisibility(false);
		r.openTapes.clear();
		r.pc.setVisibility(true);
		r.tool('eraser');
		r.drag([[200, 60], [200, 140]]);
		assert.equal(r.strokes.length, 1);
	});
});
