/**
 * The view around the pages: the real DrawingView with its toolbar, popovers, sidebar and zoom on
 * the rig's fake browser, plus the settings tab, the dialogs and the translations.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { ItemView, Menu, MenuItem, Modal, Notice, PluginSettingTab, Scope, Setting, TextFileView, TFile } from './mocks/obsidian';
import { FakeElement } from './helpers/fake-dom';
import { RigElement, RigWindow, XY, dispatch, ink, pageRig } from './helpers/page-rig';
import { DrawingView } from '../src/ui/drawing-view';
import { ZoomController } from '../src/ui/zoom-controller';
import { toolbarNeedsTwoRows } from '../src/ui/toolbar-fit';
import { EraserPopover, HighlighterPopover, PenPopover, ShapePopover, SizeAdjustmentPopover, TextPopover } from '../src/ui/tool-popovers';
import { LassoPopover } from '../src/ui/lasso-popover';
import { ColorPickerModal, PRESET_COLOR_PALETTES } from '../src/ui/color-picker-modal';
import { ConfirmModal } from '../src/ui/confirm-modal';
import { PromptModal } from '../src/ui/prompt-modal';
import { NotebookSidebar } from '../src/ui/notebook-sidebar';
import { PenDiagnostics } from '../src/ui/pen-diagnostics';
import { renderSaveStatus, SaveStatus } from '../src/ui/save-status';
import { BetterNotebookSettingTab } from '../src/settings';
import { checkSettings } from '../src/settings-check';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { LassoManager } from '../src/engine/lasso-manager';
import type { PageCanvas } from '../src/engine/page-canvas';
import { BarPlacement, pageAreaInView, placeBarElement, placeFloatingBar } from '../src/utils/floating-bar';
import { BetterNotebookSettings, DEFAULT_LASSO_FILTER, DEFAULT_SETTINGS, DrawingTool, LassoFilterSettings, StrokeStyle, TextDefaults } from '../src/types';
import { SUPPORTED_LANGUAGES, getEffectiveLanguage, getLanguageSetting, isRtl, setLanguage, t } from '../src/i18n';
import type { TranslationDict } from '../src/i18n';

// ── the parts of the browser and of Obsidian that the rig and the mock leave out ──

const proto = RigElement.prototype as unknown as Record<string, unknown>;
Object.assign(proto, {
	setAttr(this: RigElement, k: string, v: string) { this.attrs.set(k, v); },
	setCssProps(this: RigElement, p: Record<string, string>) { Object.assign(this.style, p); },
	instanceOf(this: RigElement, c: new () => unknown) { return this instanceof c; },
	scrollBy() {},
	scrollTo() {},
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
	seen = new Set<unknown>();
	constructor(readonly tell: (entries: unknown[]) => void) { Observer.all.push(this); }
	observe(el: unknown) { this.seen.add(el); }
	unobserve(el: unknown) { this.seen.delete(el); }
	disconnect() { this.seen.clear(); }
}
const g = globalThis as Record<string, unknown>;
g.Element = g.HTMLElement = RigElement;
g.HTMLInputElement = g.HTMLTextAreaElement = class {};
g.ResizeObserver = g.IntersectionObserver = Observer;
g.getComputedStyle = () => ({ paddingLeft: '0', paddingRight: '0', columnGap: '0', fontFamily: 'sans-serif', getPropertyValue: () => '' });

/** Settings rows whose controls work like Obsidian's: options, limits, disabled buttons, an input. */
interface Control { kind: string; value?: unknown; options: Record<string, string>; limits?: number[]; label?: string; disabled: boolean; change?: (v: unknown) => unknown; click?: () => unknown; inputEl: RigElement }
const controlsOf = (s: Setting) => s.controls as unknown as Control[];
(Setting.prototype as unknown as { control: unknown }).control = function (this: Setting, kind: string, f: (c: unknown) => unknown) {
	const state: Control = { kind, options: {}, disabled: false, inputEl: new RigElement('input') };
	const c: Record<string, unknown> = {
		inputEl: state.inputEl,
		addOption(k: string, v: string) { state.options[k] = v; return c; },
		addOptions(o: Record<string, string>) { Object.assign(state.options, o); return c; },
		setValue(v: unknown) { state.value = v; return c; },
		setLimits(...l: number[]) { state.limits = l; return c; },
		setButtonText(l: string) { state.label = l; return c; },
		setDisabled(d: boolean) { state.disabled = d; return c; },
		onChange(fn: (v: unknown) => unknown) { state.change = fn; return c; },
		onClick(fn: () => unknown) { state.click = fn; return c; },
		setDynamicTooltip: () => c, setPlaceholder: () => c, setCta: () => c, setTooltip: () => c, setIcon: () => c,
	};
	f(c);
	(this.controls as unknown[]).push(state);
	(this.settingEl as unknown as Record<string, unknown>).insertAdjacentElement = () => null;
	return this;
};

/** Dialogs open for real: their content is built and the last one can be used. */
type OpenModal = Modal & { contentEl: RigElement; onOpen(): void; onClose(): void; isOpen: boolean };
let modal: OpenModal | null = null;
Modal.prototype.open = function (this: Modal) {
	const m = this as OpenModal;
	m.contentEl = new RigElement();
	m.isOpen = true;
	modal = m;
	m.onOpen();
};
Modal.prototype.close = function (this: Modal) {
	(this as OpenModal).isOpen = false;
};
(MenuItem.prototype as unknown as Record<string, unknown>).setWarning = function () { return this; };

const keys = new Map<string, (e: unknown) => unknown>();
Scope.prototype.register = function (mods: string[], key: string, fn?: (e: unknown) => unknown) {
	keys.set([...mods, key].join('+'), fn!);
} as never;

let win: RigWindow;
let body: RigElement;
/** Runs what waits on timers and promises. */
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => {
	const r = pageRig();
	win = r.win;
	let e = r.pageEl;
	while (e.parent) e = e.parent as RigElement;
	body = e;
	r.destroy();
	Object.assign(win, { innerWidth: 1200, innerHeight: 1400, requestIdleCallback: () => 1, cancelIdleCallback: () => {} });
	setLanguage('en');
	Notice.shown.length = 0;
	Setting.all.length = 0;
	Menu.last = null;
	modal = null;
	keys.clear();
	Observer.all.length = 0;
});
afterEach(() => setLanguage('en'));

const click = (el: RigElement | undefined) => { assert.ok(el, 'nothing to click'); return dispatch(el, 'click'); };
const rightClick = (el: RigElement) => dispatch(el, 'contextmenu', { button: 2 });
/** What a person's press does: the press itself, then the click. */
const press = (el: RigElement) => { dispatch(el, 'pointerdown'); dispatch(el, 'pointerup'); click(el); };
const escape = () => dispatch(body, 'keydown', { key: 'Escape' });
const textOf = (el: FakeElement): string => el.textContent + el.children.map(textOf).join('');
const type = (el: RigElement, value: string, event = 'input') => { el.value = value; dispatch(el, event); };
const every = (el: RigElement): RigElement[] => el.querySelectorAll('*');
const byText = (root: RigElement, text: string) => every(root).filter((e) => textOf(e) === text && !e.children.length);

interface Internals {
	engine: NotebookEngine;
	currentStyle: StrokeStyle;
	pageCanvases: Map<string, PageCanvas>;
	zoomController: ZoomController;
	activePageId: string | null;
	contentEl: RigElement;
	file: TFile | null;
	save(clear?: boolean): Promise<void>;
}

/** The whole notebook view, opened like Obsidian does it. */
async function openView(settings: Partial<BetterNotebookSettings> = {}, pages = 1) {
	const st = { ...structuredClone(DEFAULT_SETTINGS), ...settings } as BetterNotebookSettings;
	const log = { settingsSaved: 0, fileSaves: 0, failSave: false, duringSave: null as (() => void) | null };
	const app = {
		vault: { on: () => ({}), getName: () => 'Vault', getAbstractFileByPath: () => null },
		workspace: { on: () => ({}), offref: () => {}, getLeavesOfType: () => [] },
		metadataCache: {},
	};
	const plugin = { app, settings: st, saveSettings: async () => void log.settingsSaved++, applyLiveSettings: () => view.applyLiveSettings() };
	Object.assign(ItemView.prototype, {
		app,
		contentEl: undefined,
		registerEvent() {},
		registerDomEvent(el: RigElement, name: string, fn: never) { el.addEventListener(name, fn); },
		requestSave() {},
	});
	(TextFileView.prototype as unknown as { save: () => Promise<void> }).save = async () => {
		log.fileSaves++;
		log.duringSave?.();
		if (log.failSave) throw new Error('disk full');
	};
	const view = new DrawingView({} as never, plugin as never);
	const v = view as unknown as Internals;
	const host = body.createDiv();
	Object.assign(v, { containerEl: host, contentEl: host.createDiv() });
	for (let i = 1; i < pages; i++) v.engine.createPage('a4', 'portrait', 'ruled');
	await view.onOpen();
	const root = v.contentEl;
	const tools = () => root.findAll('betternotebook-tool-dropdown-wrapper');
	const ORDER = ['pen', 'highlighter', 'eraser', 'shape', 'text', 'lasso', 'tape'];
	const toolBtn = (tool: DrawingTool) => tools()[ORDER.indexOf(tool)]!.findAll('betternotebook-tool-btn')[0]!;
	return {
		view, v, st, log, root, toolBtn,
		caret: (tool: DrawingTool) => tools()[ORDER.indexOf(tool)]!.findAll('betternotebook-tool-caret-btn')[0]!,
		pick: (tool: DrawingTool) => { if (v.currentStyle.tool !== tool) click(toolBtn(tool)); },
		activeTools: () => ORDER.filter((_, i) => tools()[i]!.hasClass('is-active')),
		page: () => v.pageCanvases.get(v.activePageId!)!,
		/** What the next stroke on the page uses. */
		style: () => (v.pageCanvases.values().next().value as unknown as { currentStyle: StrokeStyle }).currentStyle,
		draw: (points: XY[]) => {
			const c = [...v.pageCanvases.values()][0]!.canvas as unknown as RigElement;
			const at = (p: XY, down = true) => ({ clientX: p[0], clientY: p[1], pointerType: 'pen', buttons: down ? 1 : 0 });
			dispatch(c, 'pointerdown', at(points[0]!));
			for (const p of points) dispatch(c, 'pointermove', at(p));
			dispatch(c, 'pointerup', at(points.at(-1)!, false));
			win.frame();
		},
		colors: () => root.findAll('betternotebook-color-btn'),
		slots: () => root.findAll('betternotebook-width-btn'),
		popover: () => body.findAll('betternotebook-tool-popover')[0] ?? body.findAll('betternotebook-lasso-popover')[0] ?? null,
		status: () => root.findAll('betternotebook-save-label')[0]!.children.find((c) => !c.classes.has('is-off'))!.textContent,
	};
}

// ── zoom ─────────────────────────────────────────────────────────────────

/** A scroll area of 1000 × 800 with one page column of 800 × 2000. */
function zoomArea(o: { stylusOnly?: boolean; pageWidth?: number; height?: number } = {}) {
	const scroll = body.createDiv();
	const sizer = scroll.createDiv();
	const content = sizer.createDiv();
	Object.assign(scroll, { clientWidth: 1000, clientHeight: 800, scrollLeft: 0, scrollTop: 0 });
	scroll.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as never;
	Object.assign(content, { scrollHeight: o.height ?? 2000 });
	const log = { zooms: [] as number[], ends: 0 };
	const zc = new ZoomController({
		scrollContainerEl: scroll as never, zoomSizerEl: sizer as never, zoomContentEl: content as never,
		stylusOnlyMode: o.stylusOnly, onZoomChanged: (z) => void log.zooms.push(z), onGestureEnd: () => void log.ends++,
	});
	zc.updateLayout(o.pageWidth ?? 800);
	const el = scroll as unknown as { scrollLeft: number; scrollTop: number };
	return {
		zc, scroll, el, sizer, content, log,
		/** The place on the paper that is under a point of the screen. */
		under: ([x, y]: XY) => [
			(el.scrollLeft + x - parseFloat(content.style.left!)) / zc.zoom,
			(el.scrollTop + y - parseFloat(content.style.top!)) / zc.zoom,
		],
		wheel: (deltaY: number, at: XY = [500, 400]) => dispatch(scroll, 'wheel', { deltaY, ctrlKey: true, clientX: at[0], clientY: at[1] }),
	};
}

describe('zoom', () => {
	it('starts at 100 % with the page centred', () => {
		const z = zoomArea();
		assert.equal(z.zc.zoom, 1);
		assert.equal(z.content.style.left, '100px');
	});
	it('a step in and a step out lead back to 100 %', () => {
		const z = zoomArea();
		z.zc.zoomIn();
		assert.equal(z.zc.zoom, 1.25);
		z.zc.zoomOut();
		assert.equal(z.zc.zoom, 1);
	});
	it('stops at 400 % and 25 % and reports nothing once there', () => {
		const z = zoomArea();
		for (let i = 0; i < 20; i++) z.zc.zoomIn();
		assert.equal(z.zc.zoom, 4);
		const n = z.log.zooms.length;
		z.zc.zoomIn();
		assert.equal(z.log.zooms.length, n);
		for (let i = 0; i < 30; i++) z.zc.zoomOut();
		assert.equal(z.zc.zoom, 0.25);
	});
	for (const [from, to, at] of [[2, 3, [500, 400]], [2, 4, [800, 100]], [3, 1.5, [300, 700]], [1.5, 1.6, [10, 790]]] as [number, number, XY][]) {
		it(`from ${from} to ${to} the paper under ${at} stays under it`, () => {
			const z = zoomArea();
			z.zc.setZoom(from);
			Object.assign(z.el, { scrollLeft: 400, scrollTop: 1500 });
			const before = z.under(at);
			z.zc.setZoom(to, ...at);
			const after = z.under(at);
			// Page edges and scroll positions are whole pixels
			assert.ok(Math.abs(before[0]! - after[0]!) < 1 && Math.abs(before[1]! - after[1]!) < 1, `${before} -> ${after}`);
		});
	}
	it('the zoom buttons keep the middle of the view in place', () => {
		const z = zoomArea();
		z.zc.setZoom(2);
		Object.assign(z.el, { scrollLeft: 400, scrollTop: 1500 });
		const before = z.under([500, 400]);
		z.zc.zoomIn();
		const after = z.under([500, 400]);
		assert.ok(Math.abs(before[1]! - after[1]!) < 1);
	});
	it('zooming out at the top left corner never scrolls to a negative place', () => {
		const z = zoomArea();
		z.zc.setZoom(4);
		z.zc.setZoom(0.25, 990, 790);
		assert.ok(z.el.scrollLeft >= 0 && z.el.scrollTop >= 0);
	});
	it('the scroll area is large enough to reach the end of the page at every zoom', () => {
		const z = zoomArea();
		for (const zoom of [0.25, 0.8, 1, 2.5, 4]) {
			z.zc.setZoom(zoom);
			assert.ok(parseFloat(z.sizer.style.width!) >= Math.max(1000, 800 * zoom), `width at ${zoom}`);
			assert.ok(parseFloat(z.sizer.style.height!) >= Math.max(800, 2000 * zoom + 40), `height at ${zoom}`);
			assert.ok(parseFloat(z.content.style.left!) + 800 * zoom <= parseFloat(z.sizer.style.width!), `right edge at ${zoom}`);
		}
	});
	it('menus on the page undo the zoom, so they keep their size', () => {
		const z = zoomArea();
		z.zc.setZoom(4);
		assert.equal(z.content.style['--bnb-ui-scale'], '0.25');
		assert.equal(z.content.style.transform, 'scale(4)');
	});
	it('without pages it still lays out a sheet', () => {
		const z = zoomArea({ height: 0 });
		z.zc.updateLayout();
		assert.ok(parseFloat(z.sizer.style.height!) > 1000);
	});
	it('takes the widest page as its measure', () => {
		const z = zoomArea();
		for (const w of [500, 900, 700]) Object.assign(z.content.createDiv({ cls: 'betternotebook-page' } as never), { offsetWidth: w });
		z.zc.updateLayout();
		assert.equal(z.content.style.left, '50px');
	});
	it('Ctrl + wheel: up zooms in, down zooms out by the same amount', () => {
		const z = zoomArea();
		z.wheel(-50);
		const inZoom = z.zc.zoom;
		assert.ok(inZoom > 1);
		z.wheel(50);
		assert.ok(Math.abs(z.zc.zoom - 1) < 1e-9);
	});
	for (const [name, delta, want] of [['far in', -1e308, 4], ['far out', 1e308, 0.25]] as const) {
		it(`a senseless wheel step ${name} ends at the limit`, () => {
			const z = zoomArea();
			z.wheel(delta);
			assert.equal(z.zc.zoom, want);
			assert.doesNotMatch(z.content.style.left!, /NaN|Infinity/);
		});
	}
	it('during a wheel zoom pages wait; they are redrawn once, after it', () => {
		const z = zoomArea();
		for (let i = 0; i < 10; i++) {
			z.wheel(-10);
			win.wait(100);
		}
		assert.equal(z.zc.isGestureActive(), true);
		assert.equal(z.log.ends, 0);
		win.wait(300);
		assert.equal(z.zc.isGestureActive(), false);
		assert.equal(z.log.ends, 1);
	});
	it('closing the view during a wheel zoom fires nothing later', () => {
		const z = zoomArea();
		z.wheel(-10);
		z.zc.destroy();
		win.wait(1000);
		assert.equal(z.log.ends, 0);
		z.wheel(-10);
		assert.equal(z.log.zooms.length, 1);
	});
});

// ── toolbar ──────────────────────────────────────────────────────────────

describe('toolbar rows', () => {
	it('gaps count: zones that fit only without them need a second row', () => {
		assert.equal(toolbarNeedsTwoRows([300, 300, 300], 900, 0), false);
		assert.equal(toolbarNeedsTwoRows([300, 300, 300], 900, 8), true);
	});
	it('a single zone or none has no gap', () => {
		assert.equal(toolbarNeedsTwoRows([500], 500, 50), false);
		assert.equal(toolbarNeedsTwoRows([], 0, 50), false);
	});
});

describe('toolbar: tools', () => {
	for (const tool of ['highlighter', 'eraser', 'shape', 'text', 'lasso', 'tape'] as DrawingTool[]) {
		it(`a click on "${tool}" selects it alone, on every page`, async () => {
			const o = await openView({}, 3);
			click(o.toolBtn(tool));
			assert.deepEqual(o.activeTools(), [tool]);
			for (const pc of o.v.pageCanvases.values()) assert.equal((pc as unknown as Internals).currentStyle.tool, tool);
		});
	}
	it('a second click on the pen opens its options, a third closes them', async () => {
		const o = await openView();
		press(o.toolBtn('pen'));
		assert.ok(o.popover());
		press(o.caret('pen'));
		assert.equal(o.popover(), null);
	});
	it('the arrow of another tool selects it and opens its options', async () => {
		const o = await openView();
		press(o.caret('eraser'));
		assert.deepEqual(o.activeTools(), ['eraser']);
		assert.ok(o.popover()!.hasClass('is-eraser-popover'));
	});
	it('a right click on a tool does the same', async () => {
		const o = await openView();
		const e = rightClick(o.toolBtn('shape'));
		assert.equal(e.defaultPrevented, true);
		assert.deepEqual(o.activeTools(), ['shape']);
		assert.ok(o.popover()!.hasClass('is-shape-popover'));
	});
	it('only one set of options is open at a time', async () => {
		const o = await openView();
		press(o.caret('pen'));
		press(o.caret('highlighter'));
		assert.equal(body.findAll('betternotebook-tool-popover').length, 1);
		press(o.caret('lasso'));
		assert.equal(body.findAll('betternotebook-tool-popover').length, 0);
		assert.equal(body.findAll('betternotebook-lasso-popover').length, 1);
	});
	it('the pen draws opaque after the highlighter was made see-through', async () => {
		const o = await openView();
		press(o.caret('highlighter'));
		click(byText(o.popover()!, '50%')[0]);
		assert.equal(o.style().opacity, 0.5);
		click(o.toolBtn('pen'));
		assert.equal(o.style().opacity, 1);
		click(o.toolBtn('highlighter'));
		assert.equal(o.style().opacity, 0.5);
	});
	it('every tool keeps its own line style', async () => {
		const o = await openView({ penDashStyle: 'dotted', highlighterDashStyle: 'solid', shapeDashStyle: 'dashed' });
		const seen: unknown[] = [];
		for (const tool of ['highlighter', 'shape', 'eraser', 'pen'] as DrawingTool[]) {
			o.pick(tool);
			seen.push(o.style().dashStyle);
		}
		assert.deepEqual(seen, ['solid', 'dashed', 'solid', 'dotted']);
	});
	it('a command can switch the tool too', async () => {
		const o = await openView();
		o.view.selectTool('lasso');
		assert.deepEqual(o.activeTools(), ['lasso']);
	});
	it('switching between text and pen keeps the number of width buttons, hidden for text', async () => {
		const o = await openView();
		const n = o.slots().length;
		o.pick('text');
		assert.equal(o.slots().length, n);
		assert.equal(o.root.findAll('stroke-widths')[0]!.hasClass('is-placeholder'), true);
		o.pick('pen');
		assert.equal(o.root.findAll('stroke-widths')[0]!.hasClass('is-placeholder'), false);
	});
	it('zoom buttons and the percentage work together', async () => {
		const o = await openView();
		const [out, plus] = o.root.findAll('zoom-controls')[0]!.findAll('betternotebook-action-btn');
		const badge = o.root.findAll('betternotebook-zoom-badge')[0]!;
		click(plus);
		assert.equal(badge.textContent, '125%');
		click(out);
		click(out);
		assert.equal(badge.textContent, '80%');
		click(badge);
		assert.equal(badge.textContent, '100%');
		assert.equal(o.v.zoomController.zoom, 1);
	});
	it('hiding the toolbar offers a way back and is remembered', async () => {
		const o = await openView();
		o.view.toggleToolbar();
		assert.equal(o.st.toolbarHidden, true);
		const [, show] = o.root.findAll('betternotebook-floating-btn');
		click(show);
		assert.equal(o.st.toolbarHidden, false);
		assert.equal(o.root.findAll('betternotebook-floating-btn').length, 0);
	});
	it('the radial menu offers the study tape, and then its own colours', async () => {
		const o = await openView();
		const menu = () => (o.view as unknown as { radialMenu: { opts: { tools: { tool: string; label: string }[]; colors: string[]; activeTool: string; onTool(t: string): void } } }).radialMenu.opts;
		o.view.openRadialMenu();
		assert.deepEqual(menu().tools.map((x) => x.tool), ['pen', 'highlighter', 'eraser', 'shape', 'lasso', 'tape']);
		assert.equal(menu().tools.at(-1)!.label, t('toolbar_tape'));
		const inks = menu().colors;
		menu().onTool('tape');
		o.view.openRadialMenu();
		assert.equal(menu().activeTool, 'tape');
		assert.notDeepEqual(menu().colors, inks);
	});
	it('with a hidden toolbar the floating button opens the radial menu', async () => {
		const o = await openView({ toolbarHidden: true });
		click(o.root.findAll('betternotebook-floating-btn')[0]);
		assert.equal(body.findAll('betternotebook-radial').length, 1);
		o.view.openRadialMenu();
		assert.equal(body.findAll('betternotebook-radial').length, 1, 'a second one replaces the first');
	});
	it('the page counter follows the active page and stops at both ends', async () => {
		const o = await openView({}, 2);
		const badge = o.root.findAll('betternotebook-page-counter-badge')[0]!;
		const [prev, next] = o.root.findAll('page-controls')[0]!.findAll('is-directional');
		assert.equal(badge.textContent, 'Page 1 / 2');
		assert.deepEqual([prev!.disabled, next!.disabled], [true, false]);
		o.v.activePageId = o.v.engine.getPages()[1]!.id;
		o.view.updatePageIndicator();
		assert.equal(badge.textContent, 'Page 2 / 2');
		assert.deepEqual([prev!.disabled, next!.disabled], [false, true]);
	});
	it('Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y undo and redo what was drawn', async () => {
		const o = await openView();
		o.draw([[100, 100], [200, 100]]);
		const strokes = () => o.v.engine.getPages()[0]!.strokes.length;
		const e = { target: body, key: 'z' };
		assert.equal(strokes(), 1);
		keys.get('Mod+z')!(e);
		assert.equal(strokes(), 0);
		keys.get('Mod+Shift+z')!(e);
		assert.equal(strokes(), 1);
		keys.get('Mod+z')!(e);
		keys.get('Mod+y')!(e);
		assert.equal(strokes(), 1);
	});
	it('rebuilding the toolbar again and again leaves no listener behind', async () => {
		const o = await openView();
		const n = win.listenerCount();
		for (let i = 0; i < 5; i++) o.view.onLanguageChanged();
		assert.equal(win.listenerCount(), n);
	});
});

describe('colours', () => {
	it('a click on a colour is used for the next stroke and marked', async () => {
		const o = await openView();
		click(o.colors()[2]);
		o.draw([[100, 100], [200, 100]]);
		assert.equal(o.page().page.strokes[0]!.style.color, o.st.customColors[2]);
		assert.deepEqual(o.colors().map((c, i) => (c.hasClass('is-active') ? i : -1)).filter((i) => i >= 0), [2]);
	});
	it('the study tape has a list of its own; the pen gets its colours back', async () => {
		const o = await openView();
		o.pick('tape');
		assert.equal(o.colors().length, o.st.tapeColors.length);
		click(o.colors()[3]);
		assert.equal(o.st.tapeColor, o.st.tapeColors[3]);
		o.pick('pen');
		assert.equal(o.colors().length, o.st.customColors.length);
		assert.equal(o.style().color, '#242424');
	});
	it('a colour is removed by its right-click menu and stays removed', async () => {
		const o = await openView();
		rightClick(o.colors()[1]!);
		await Menu.last!.items[0]!.run!();
		assert.equal(o.colors().length, 7);
		assert.equal(o.st.customColors.includes('#1a56db'), false);
		assert.equal(o.log.settingsSaved > 0, true);
	});
	it('a removed colour stays in the line drawn with it', async () => {
		const o = await openView();
		click(o.colors()[1]);
		o.draw([[100, 100], [200, 100]]);
		rightClick(o.colors()[1]!);
		await Menu.last!.items[0]!.run!();
		assert.equal(o.page().page.strokes[0]!.style.color, '#1a56db');
	});
	it('a new colour is added at the end, selected and saved', async () => {
		const o = await openView();
		click(o.root.findAll('betternotebook-add-color-btn')[0]);
		type(modal!.contentEl.findAll('betternotebook-hex-input')[0]!, '#123456');
		click(modal!.contentEl.findAll('betternotebook-modal-footer')[0]!.findAll('mod-cta')[0]);
		await settle();
		assert.equal(o.st.customColors.at(-1), '#123456');
		assert.equal(o.colors().at(-1)!.hasClass('is-active'), true);
		assert.equal(o.style().color, '#123456');
	});
	it('a colour that is already there is selected, not added twice', async () => {
		const o = await openView();
		click(o.root.findAll('betternotebook-add-color-btn')[0]);
		type(modal!.contentEl.findAll('betternotebook-hex-input')[0]!, '#1A56DB');
		click(modal!.contentEl.findAll('betternotebook-modal-footer')[0]!.findAll('mod-cta')[0]);
		await settle();
		assert.equal(o.colors().length, 8);
		assert.equal(o.colors()[1]!.hasClass('is-active'), true);
	});
	it('swiping along the colours picks none', async () => {
		const o = await openView();
		const strip = o.root.findAll('betternotebook-color-slider-viewport')[0]!;
		dispatch(strip, 'pointerdown', { clientX: 200 });
		dispatch(strip, 'pointermove', { clientX: 120 });
		dispatch(strip, 'pointerup', { clientX: 120 });
		click(o.colors()[4]);
		assert.equal(o.style().color, '#242424');
		assert.equal((strip as unknown as { scrollLeft: number }).scrollLeft, 80);
		win.wait(100);
		click(o.colors()[4]);
		assert.equal(o.style().color, o.st.customColors[4]);
	});
	it('an empty colour list leaves the toolbar usable', async () => {
		const o = await openView({ customColors: [] });
		assert.equal(o.colors().length, 0);
		o.draw([[100, 100], [200, 100]]);
		assert.equal(o.page().page.strokes.length, 1);
	});
	it('a stored colour with markup is shown as plain text', async () => {
		const evil = '"><img src=x onerror=alert(1)>';
		const o = await openView({ customColors: ['#111111', evil] });
		assert.ok(o.colors()[1]!.title.startsWith(evil));
		assert.equal(o.colors()[1]!.children.length, 0);
	});
	it('changing colours and sizes never changes the built-in defaults', async () => {
		const before = structuredClone(DEFAULT_SETTINGS);
		try {
			// As the plugin loads them without a settings file
			const o = await openView({ customColors: DEFAULT_SETTINGS.customColors, penWidthSlots: DEFAULT_SETTINGS.penWidthSlots });
			rightClick(o.slots()[0]!);
			click(byText(o.popover()!, '6.0')[0]);
			click(o.root.findAll('betternotebook-add-color-btn')[0]);
			type(modal!.contentEl.findAll('betternotebook-hex-input')[0]!, '#123456');
			click(modal!.contentEl.findAll('betternotebook-modal-footer')[0]!.findAll('mod-cta')[0]);
			await settle();
			assert.deepEqual(DEFAULT_SETTINGS, before);
		} finally {
			DEFAULT_SETTINGS.customColors.splice(0, Infinity, ...before.customColors);
			DEFAULT_SETTINGS.penWidthSlots.splice(0, 2, ...before.penWidthSlots);
		}
	});
});

describe('two sizes per tool', () => {
	it('the second width is used by the next stroke and remembered', async () => {
		const o = await openView();
		click(o.slots()[1]);
		o.draw([[100, 100], [200, 100]]);
		assert.equal(o.page().page.strokes[0]!.style.width, 4);
		assert.equal(o.st.penActiveSlotIndex, 1);
	});
	it('pen and eraser keep separate sizes', async () => {
		const o = await openView();
		o.pick('eraser');
		click(o.slots()[1]);
		assert.equal(o.style().eraserRadius, 28);
		o.pick('pen');
		assert.equal(o.style().width, 1.8);
		assert.equal(o.slots()[0]!.hasClass('is-active'), true);
	});
	it('a click on the active size opens its slider; the value goes to that slot only', async () => {
		const o = await openView();
		press(o.slots()[0]!);
		type(every(o.popover()!).find((e) => e.tag === 'input')!, '7.5');
		assert.deepEqual(o.st.penWidthSlots, [7.5, 4]);
		assert.equal(o.style().width, 7.5);
	});
	it('a right click opens the slider of an inactive size', async () => {
		const o = await openView();
		rightClick(o.slots()[1]!);
		click(byText(o.popover()!, '2.0')[0]);
		assert.deepEqual(o.st.penWidthSlots, [1.8, 2]);
	});
	it('adjusting the size of an inactive slot leaves the pen on the active one', async () => {
		const o = await openView();
		rightClick(o.slots()[1]!);
		click(byText(o.popover()!, '6.0')[0]);
		assert.equal(o.slots()[0]!.hasClass('is-active'), true);
		assert.equal(o.style().width, 1.8);
	});
	it('the same for the eraser: the size in use changes only with its own slot', async () => {
		const o = await openView();
		o.pick('eraser');
		rightClick(o.slots()[1]!);
		type(every(o.popover()!).find((e) => e.tag === 'input')!, '50');
		assert.deepEqual([o.st.eraserRadiusSlots, o.style().eraserRadius], [[12, 50], 12]);
		click(o.slots()[1]);
		assert.equal(o.style().eraserRadius, 50);
	});
	it('after changing a size its button still closes the slider', async () => {
		const o = await openView();
		press(o.slots()[0]!);
		type(every(o.popover()!).find((e) => e.tag === 'input')!, '7.5');
		press(o.slots()[0]!);
		assert.equal(o.popover(), null);
	});
	it('a tape size changes the tape and not the pen', async () => {
		const o = await openView();
		o.pick('tape');
		press(o.slots()[0]!);
		type(every(o.popover()!).find((e) => e.tag === 'input')!, '77');
		assert.equal(o.st.tapeWidthSlots[0], 77);
		assert.deepEqual(o.st.penWidthSlots, [1.8, 4]);
	});
	it('the eraser size of the options goes into the active slot', async () => {
		const o = await openView({ eraserActiveSlotIndex: 1 });
		press(o.caret('eraser'));
		click(row(o.popover()!, 1)[0]);
		assert.deepEqual(o.st.eraserRadiusSlots, [12, 8]);
		assert.equal(o.style().eraserRadius, 8);
	});
});

// ── popovers ─────────────────────────────────────────────────────────────

const style = (over: Partial<StrokeStyle> = {}): StrokeStyle => ({ color: '#ff0000', width: 2, tool: 'pen', smoothing: 0.35, ...over });
const anchorAt = (left: number, bottom = 40) => {
	const a = body.createEl('button');
	a.getBoundingClientRect = () => ({ left, right: left + 30, top: bottom - 30, bottom, width: 30, height: 30 }) as never;
	return a;
};
const active = (el: RigElement) => el.findAll('is-active').map(textOf);
/** The buttons of the n-th row of choices. */
const row = (el: RigElement, n: number) => el.findAll('betternotebook-lasso-segmented')[n]!.children as RigElement[];

function penPopover(over: Partial<StrokeStyle> = {}, more: { dash?: 'solid' | 'dashed' | 'dotted'; stylus?: boolean; at?: number } = {}) {
	const got = { dash: [] as string[], smooth: [] as number[], stylus: 0, closed: 0 };
	const anchor = anchorAt(more.at ?? 400);
	const p = new PenPopover({
		anchorEl: anchor as never, currentStyle: style(over), currentDashStyle: more.dash ?? 'solid', stylusOnlyMode: more.stylus ?? false,
		onToggleStylusOnly: () => void got.stylus++, onSmoothingChange: (s) => void got.smooth.push(s),
		onDashStyleChange: (d) => void got.dash.push(d), onClose: () => void got.closed++,
	});
	p.open();
	return { p, got, anchor, el: () => body.findAll('is-pen-popover')[0]! };
}

describe('options windows in general', () => {
	it('opens below its button, centred on it', () => {
		const { el } = penPopover();
		assert.equal(el().style.left, `${400 + 15 - 50}px`);
		assert.equal(el().style.top, '48px');
	});
	it('stays inside the window at both edges', () => {
		assert.equal(penPopover({}, { at: 0 }).el().style.left, '12px');
		body.findAll('is-pen-popover')[0]!.remove();
		assert.equal(penPopover({}, { at: 1190 }).el().style.left, `${1200 - 100 - 12}px`);
	});
	it('moves along when the window gets smaller', () => {
		const { el } = penPopover({}, { at: 1000 });
		win.innerWidth = 500;
		dispatch(body, 'resize');
		assert.equal(el().style.left, `${500 - 100 - 12}px`);
	});
	it('a press outside closes it, one inside or on its button does not', () => {
		const { p, el, anchor } = penPopover();
		dispatch(el().children[0] as RigElement, 'pointerdown');
		dispatch(anchor, 'pointerdown');
		assert.equal(p.isOpen(), true);
		dispatch(body, 'pointerdown');
		assert.equal(p.isOpen(), false);
	});
	it('Escape closes it and does not reach Obsidian', () => {
		const { p } = penPopover();
		assert.equal(escape().stopped, true);
		assert.equal(p.isOpen(), false);
	});
	it('the cross closes it; closing twice reports once and leaves no listener', () => {
		const n = win.listenerCount();
		const { p, el, got } = penPopover();
		click(el().findAll('betternotebook-lasso-popover-close')[0]);
		p.close();
		assert.equal(got.closed, 1);
		assert.equal(win.listenerCount(), n);
	});
	it('opening twice shows one window', () => {
		const { p } = penPopover();
		p.open();
		assert.equal(body.findAll('is-pen-popover').length, 1);
	});
	it('reads from right to left in Arabic', () => {
		setLanguage('ar');
		assert.equal(penPopover().el().attrs.get('dir'), 'rtl');
	});
	it('after choosing an eraser mode the arrow still closes the options', async () => {
		const o = await openView();
		press(o.caret('eraser'));
		press(row(o.popover()!, 0)[1]!);
		press(o.caret('eraser'));
		assert.ok(!o.popover(), 'still open');
	});
});

describe('options of the pen', () => {
	(['solid', 'dashed', 'dotted'] as const).forEach((dash, i) => {
		it(`the ${dash} line is reported and marked`, () => {
			const { el, got } = penPopover({}, { dash: dash === 'solid' ? 'dotted' : 'solid' });
			click(row(el(), 0)[i]);
			assert.deepEqual(got.dash, [dash]);
			assert.deepEqual(row(el(), 0).map((b) => b.hasClass('is-active')), [0, 1, 2].map((k) => k === i));
		});
	});
	it('smoothing has three steps with the current one marked', () => {
		const { el, got } = penPopover({ smoothing: 0.65 });
		assert.deepEqual(row(el(), 1).map((b) => b.hasClass('is-active')), [false, false, true]);
		click(row(el(), 1)[0]);
		assert.deepEqual(got.smooth, [0]);
		assert.deepEqual(row(el(), 1).map((b) => b.hasClass('is-active')), [true, false, false]);
	});
	it('a smoothing value from the settings between the steps marks none', () => {
		const { el } = penPopover({ smoothing: 0.5 });
		assert.equal(row(el(), 1).some((b) => b.hasClass('is-active')), false);
	});
	it('the stylus-only switch shows its state and flips on every click', () => {
		const { el, got } = penPopover({}, { stylus: true });
		const sw = () => el().findAll('betternotebook-switch')[0]!.hasClass('is-checked');
		assert.equal(sw(), true);
		click(el().findAll('betternotebook-lasso-filter-row')[0]);
		assert.equal(sw(), false);
		click(el().findAll('betternotebook-lasso-filter-row')[0]);
		assert.equal(sw(), true);
		assert.equal(got.stylus, 2);
	});
	it('in the view: the switch turns finger drawing off everywhere', async () => {
		const o = await openView();
		press(o.toolBtn('pen'));
		click(o.popover()!.findAll('betternotebook-lasso-filter-row')[0]);
		assert.equal(o.st.stylusOnlyMode, true);
		assert.equal(o.v.zoomController.stylusOnlyMode, true);
		assert.deepEqual(Notice.shown, [t('notice_stylus_only_on')]);
	});
	it('in the view: "no smoothing" is still marked after reopening the notebook', async () => {
		const o = await openView({ smoothingFactor: 0 });
		press(o.toolBtn('pen'));
		assert.equal(row(o.popover()!, 1)[0]!.hasClass('is-active'), true);
	});
});

describe('options of highlighter, eraser and shapes', () => {
	const base = () => ({ anchorEl: anchorAt(400) as never, onClose: () => {} });
	for (const [i, value] of [1, 0.75, 0.5].entries()) {
		it(`highlighter opacity ${value * 100} % is reported and marked alone`, () => {
			const got: number[] = [];
			new HighlighterPopover({ ...base(), currentStyle: style({ opacity: 0.6 }), currentDashStyle: 'solid', onDashStyleChange: () => {}, onOpacityChange: (v) => void got.push(v) }).open();
			click(row(body, 1)[i]);
			assert.deepEqual(got, [value]);
			assert.deepEqual(row(body, 1).map((b) => b.hasClass('is-active')), [0, 1, 2].map((k) => k === i));
		});
	}
	it('eraser mode and size are independent choices', () => {
		const got: unknown[] = [];
		new EraserPopover({ ...base(), currentStyle: style({ eraserMode: 'stroke', eraserRadius: 28 }), onModeChange: (m) => void got.push(m), onRadiusChange: (r) => void got.push(r), onClearPage: () => {} }).open();
		assert.deepEqual(active(body).length, 2);
		click(row(body, 0)[0]);
		click(row(body, 1)[0]);
		assert.deepEqual(got, ['precision', 8]);
		assert.deepEqual(row(body, 0).map((b) => b.hasClass('is-active')), [true, false]);
		assert.deepEqual(row(body, 1).map((b) => b.hasClass('is-active')), [true, false, false]);
	});
	it('an eraser size of one\'s own marks none of the three', () => {
		new EraserPopover({ ...base(), currentStyle: style({ eraserRadius: 13 }), onModeChange: () => {}, onRadiusChange: () => {}, onClearPage: () => {} }).open();
		assert.equal(row(body, 1).some((b) => b.hasClass('is-active')), false);
	});
	it('in the view: "clear page" empties the page, closes the window and can be undone', async () => {
		const o = await openView();
		o.draw([[100, 100], [200, 100]]);
		press(o.caret('eraser'));
		click(o.popover()!.findAll('is-danger')[0]);
		const strokes = () => o.v.engine.getPages()[0]!.strokes.length;
		assert.equal(strokes(), 0);
		assert.equal(o.popover(), null);
		o.v.engine.undo();
		assert.equal(strokes(), 1);
	});
	it('in the view: the eraser mode is kept for the next start', async () => {
		const o = await openView();
		o.view.toggleEraserMode();
		assert.deepEqual([o.st.eraserMode, o.style().eraserMode], ['stroke', 'stroke']);
		o.view.toggleEraserMode();
		assert.equal(o.st.eraserMode, 'precision');
	});
	it('shape fill switches on and off', () => {
		let fills = 0;
		new ShapePopover({ ...base(), currentStyle: style({ hasFill: true }), onDashStyleChange: () => {}, onOpacityChange: () => {}, onFillToggle: () => void fills++ }).open();
		const on = () => body.findAll('betternotebook-switch')[0]!.hasClass('is-checked');
		assert.equal(on(), true);
		click(body.findAll('betternotebook-lasso-filter-row')[0]);
		assert.equal(on(), false);
		assert.equal(fills, 1);
	});
	it('in the view: shape options reach the page and the settings, not the pen', async () => {
		const o = await openView();
		press(o.caret('shape'));
		click(row(o.popover()!, 0)[1]);
		click(row(o.popover()!, 1)[1]);
		click(o.popover()!.findAll('betternotebook-lasso-filter-row')[0]);
		assert.deepEqual([o.style().dashStyle, o.style().opacity, o.style().hasFill], ['dashed', 0.75, true]);
		assert.deepEqual([o.st.shapeDashStyle, o.st.defaultOpacity, o.st.defaultShapeFill], ['dashed', 0.75, true]);
		o.pick('pen');
		assert.deepEqual([o.style().dashStyle, o.style().opacity], ['solid', 1]);
	});
});

describe('size window', () => {
	const open = (mode: 'stroke' | 'eraser' | 'tape', value: number) => {
		const got: number[] = [];
		new SizeAdjustmentPopover({ anchorEl: anchorAt(400) as never, mode, currentValue: value, color: '#ff0000', slotLabel: '2', onChange: (v) => void got.push(v), onClose: () => {} }).open();
		const el = body.findAll('betternotebook-size-popover')[0]!;
		return {
			got, el,
			badge: () => el.findAll('betternotebook-size-value-badge')[0]!.textContent,
			dot: () => parseFloat(el.findAll('betternotebook-size-preview-circle')[0]!.style.width!),
			slider: () => every(el).find((e) => e.tag === 'input')! as RigElement & { min: string; max: string },
		};
	};
	for (const [mode, value, badge] of [['stroke', 1.8, '1.8 px'], ['eraser', 12.4, '12 px'], ['tape', 36, '36 px']] as const) {
		it(`${mode}: shows ${value} as "${badge}"`, () => {
			assert.equal(open(mode, value).badge(), badge);
		});
	}
	it('the slider updates number and preview at once', () => {
		const w = open('stroke', 1);
		const small = w.dot();
		type(w.slider(), '9.5');
		assert.equal(w.badge(), '9.5 px');
		assert.ok(w.dot() > small);
		assert.deepEqual(w.got, [9.5]);
	});
	it('the preview never outgrows its frame', () => {
		for (const mode of ['stroke', 'eraser', 'tape'] as const) {
			const w = open(mode, 1e6);
			assert.ok(w.dot() <= 34, mode);
			w.el.remove();
		}
	});
	it('a preset is applied and marked, and leaves its slider in range', () => {
		for (const mode of ['stroke', 'eraser', 'tape'] as const) {
			const w = open(mode, 5);
			for (const p of w.el.findAll('betternotebook-size-preset-btn')) {
				const label = p.textContent;
				click(w.el.findAll('betternotebook-size-preset-btn').find((b) => b.textContent === label));
				assert.deepEqual(w.el.findAll('is-active').map((b) => b.textContent), [label]);
				assert.ok(w.got.at(-1)! >= Number(w.slider().min) && w.got.at(-1)! <= Number(w.slider().max), `${mode} ${label}`);
			}
			w.el.remove();
		}
	});
	it('names the slot it changes', () => {
		assert.match(textOf(open('eraser', 5).el), / 2/);
	});
});

describe('options of the text tool', () => {
	const open = (defaults: TextDefaults) => {
		const got: TextDefaults[] = [];
		new TextPopover({ anchorEl: anchorAt(400) as never, defaults, onChange: (d) => void got.push(d), onClose: () => {} }).open();
		return { got, el: body.findAll('is-text-popover')[0]! };
	};
	it('a design is chosen without losing font and size', () => {
		const given = { font: 'default', size: 18, preset: 'plain' };
		const { got, el } = open(given);
		click(el.findAll('betternotebook-text-preset')[4]);
		assert.deepEqual([got[0]!.font, got[0]!.size], ['default', 18]);
		assert.notEqual(got[0]!.preset, 'plain');
		assert.equal(given.preset, 'plain', 'the caller’s object stays as it was');
		assert.equal(el.findAll('betternotebook-text-preset').findIndex((b) => b.hasClass('is-active')), 4);
	});
	it('a typed size is applied, nonsense shows the old one again', () => {
		const { got, el } = open({ font: 'default', size: 18, preset: 'plain' });
		const input = el.findAll('betternotebook-text-size')[0]!;
		type(input, '21,5', 'change');
		assert.equal(got.at(-1)!.size, 21.5);
		type(input, '<b>9</b>', 'change');
		assert.equal(input.value, '21.5');
		assert.equal(got.length, 1);
	});
	it('Escape closes the open size list first, then the window', () => {
		const { el } = open({ font: 'default', size: 18, preset: 'plain' });
		const input = el.findAll('betternotebook-text-size')[0]!;
		dispatch(input, 'focus');
		assert.equal(el.findAll('betternotebook-size-list').length, 1);
		dispatch(input, 'keydown', { key: 'Escape' });
		assert.equal(el.findAll('betternotebook-size-list').length, 0);
		assert.equal(body.findAll('is-text-popover').length, 1);
		dispatch(input, 'keydown', { key: 'Escape' });
		assert.equal(body.findAll('is-text-popover').length, 0);
	});
	it('in the view: damaged text settings are shown as the defaults', async () => {
		const o = await openView({ textDefaults: { font: '<script>', size: NaN, preset: '__proto__' } });
		press(o.caret('text'));
		assert.equal(o.popover()!.findAll('betternotebook-text-size')[0]!.value, '12');
		assert.equal(o.popover()!.findAll('is-active').length, 1);
	});
});

describe('options of the lasso', () => {
	const open = (filter?: LassoFilterSettings, clipsShown = true, mode?: 'freehand' | 'rectangle') => {
		const got = { filters: [] as LassoFilterSettings[], modes: [] as string[], clips: [] as boolean[], pastes: 0, closed: 0 };
		const p = new LassoPopover({
			anchorEl: anchorAt(400) as never, currentStyle: style({ lassoFilter: filter, lassoMode: mode }), clipsShown,
			onModeChange: (m) => void got.modes.push(m), onFilterChange: (f) => void got.filters.push(f),
			onClipsShownChange: (s) => void got.clips.push(s), onPaste: () => void got.pastes++, onClose: () => void got.closed++,
		});
		p.open();
		const el = body.findAll('betternotebook-lasso-popover').at(-1)!;
		return { p, got, el, rows: () => el.findAll('betternotebook-lasso-filter-row'), on: () => el.findAll('betternotebook-switch').map((s) => s.hasClass('is-checked')) };
	};
	(['handwriting', 'highlighter', 'shapes', 'images', 'texts', 'tapes'] as const).forEach((key, i) => {
		it(`switching ${key} off leaves all other kinds on`, () => {
			const w = open();
			click(w.rows()[i]);
			assert.deepEqual(w.got.filters, [{ ...DEFAULT_LASSO_FILTER, all: false, [key]: false }]);
			assert.deepEqual(w.on().slice(0, 6), [0, 1, 2, 3, 4, 5].map((k) => k !== i));
		});
	});
	it('settings from before text boxes and tape existed count them as on', () => {
		const w = open({ all: false, handwriting: false, highlighter: true, shapes: true, images: true });
		assert.deepEqual(w.on().slice(0, 6), [false, true, true, true, true, true]);
		click(w.rows()[5]);
		assert.equal(w.got.filters[0]!.tapes, false);
	});
	it('"all" brings every kind back', () => {
		const w = open({ all: false, handwriting: false, highlighter: false, shapes: false, images: false, texts: false, tapes: false });
		click(w.el.findAll('betternotebook-lasso-all-btn')[0]);
		assert.deepEqual(w.got.filters[0], DEFAULT_LASSO_FILTER);
		assert.deepEqual(w.on().slice(0, 6), Array(6).fill(true));
	});
	it('the caller’s filter and the built-in one stay untouched', () => {
		const mine: LassoFilterSettings = { ...DEFAULT_LASSO_FILTER };
		click(open(mine).rows()[0]);
		assert.deepEqual(mine, DEFAULT_LASSO_FILTER);
		click(open().rows()[0]);
		assert.equal(DEFAULT_LASSO_FILTER.handwriting, true);
	});
	it('free-hand or rectangle: the choice is reported and marked', () => {
		const w = open(undefined, true, 'rectangle');
		assert.deepEqual(row(w.el, 0).map((b) => b.hasClass('is-active')), [false, true]);
		click(row(w.el, 0)[0]);
		assert.deepEqual(w.got.modes, ['freehand']);
		assert.deepEqual(row(w.el, 0).map((b) => b.hasClass('is-active')), [true, false]);
	});
	it('the switch for excerpt frames flips back and forth', () => {
		const w = open(undefined, false);
		click(w.el.findAll('is-clip-switch')[0]);
		click(w.el.findAll('is-clip-switch')[0]);
		assert.deepEqual(w.got.clips, [true, false]);
	});
	it('offers pasting only with something copied, tells how much, and closes after it', () => {
		assert.equal(open().el.findAll('betternotebook-lasso-paste-pop-btn').length, 0);
		LassoManager.clipboard = { strokes: [ink([[0, 0], [9, 9]]), ink([[0, 0], [9, 9]])], images: [], bbox: { minX: 0, minY: 0, maxX: 9, maxY: 9 } } as never;
		const w = open();
		const btn = w.el.findAll('betternotebook-lasso-paste-pop-btn')[0]!;
		assert.match(textOf(btn), /\(2 /);
		click(btn);
		assert.deepEqual([w.got.pastes, w.got.closed], [1, 1]);
		LassoManager.clipboard = null;
	});
	it('in the view: a kind switched off is not selected on the page', async () => {
		const o = await openView();
		o.draw([[100, 100], [200, 100]]);
		press(o.caret('lasso'));
		click(row(o.popover()!, 0)[1]);
		click(o.popover()!.findAll('betternotebook-lasso-filter-row')[0]);
		o.draw([[50, 50], [300, 200]]);
		assert.equal(o.page().getLassoManager().getActiveSelection(), null);
		press(o.caret('lasso'));
		click(o.popover()!.findAll('betternotebook-lasso-filter-row')[0]);
		o.draw([[50, 50], [300, 200]]);
		assert.equal(o.page().getLassoManager().getActiveSelection()?.strokes.length, 1);
	});
});

// ── save status, floating bars ───────────────────────────────────────────

describe('save status', () => {
	it('saved, unsaved after a line, saved again after saving', async () => {
		const o = await openView();
		assert.equal(o.status(), t('save_status_saved'));
		o.draw([[100, 100], [200, 100]]);
		assert.equal(o.status(), t('save_status_unsaved'));
		await o.v.save();
		assert.equal(o.status(), t('save_status_saved'));
	});
	it('shows "saving" meanwhile', async () => {
		const o = await openView();
		let during = '';
		o.log.duringSave = () => { during = o.status(); };
		await o.v.save();
		assert.equal(during, t('save_status_saving'));
	});
	it('a failed save stays unsaved and says why', async () => {
		const o = await openView();
		o.log.failSave = true;
		click(o.root.findAll('save-controls')[0]!.findAll('betternotebook-action-btn')[0]);
		await settle();
		await settle();
		assert.equal(o.status(), t('save_status_unsaved'));
		assert.match(Notice.shown.at(-1)!, /disk full/);
	});
	it('a line drawn while saving is not reported as saved', async () => {
		const o = await openView();
		o.log.duringSave = () => o.draw([[100, 100], [200, 100]]);
		await o.v.save();
		assert.equal(o.status(), t('save_status_unsaved'));
	});
	it('follows a language change', async () => {
		const o = await openView();
		setLanguage('de');
		o.view.onLanguageChanged();
		assert.equal(o.status(), t('save_status_saved'));
		assert.notEqual(o.status(), 'Saved');
	});
	it('an unknown status shows no wrong label', () => {
		const el = new RigElement();
		renderSaveStatus(el as never, '<b>x</b>' as SaveStatus);
		assert.equal(el.findAll('is-off').length, 3);
		assert.doesNotMatch(textOf(el), /</);
	});
});

describe('floating bars', () => {
	const visible = { minX: 0, minY: 0, maxX: 800, maxY: 1000 };
	const place = (box: XY[], over: Partial<Parameters<typeof placeFloatingBar>[0]> = {}): BarPlacement =>
		placeFloatingBar({ box: { minX: box[0]![0], minY: box[0]![1], maxX: box[1]![0], maxY: box[1]![1] }, barWidth: 200, barHeight: 30, visible, margin: 8, gap: 10, ...over });
	it('goes below exactly when one more pixel would push it out at the top', () => {
		assert.equal(place([[300, 48], [400, 100]]).below, false);
		assert.equal(place([[300, 47], [400, 100]]).below, true);
	});
	it('goes below only when all of it fits there, else to the top of the view', () => {
		assert.equal(place([[300, 0], [400, 952]]).y, 962);
		assert.equal(place([[300, 0], [400, 953]]).y, 8);
	});
	it('never covers the object when there is room on one side', () => {
		for (const [y0, y1] of [[0, 40], [20, 500], [500, 990], [950, 1000]] as XY[]) {
			const p = place([[300, y0], [400, y1]]);
			assert.ok(p.below ? p.y >= y1 : p.y <= y0, `${y0}-${y1}`);
		}
	});
	it('stays in the view for objects at every corner', () => {
		for (const x of [0, 790]) for (const y of [0, 990]) {
			const p = place([[x, y], [x + 10, y + 10]]);
			const top = p.below ? p.y : p.y - 30;
			assert.ok(p.x - 100 >= 8 && p.x + 100 <= 792 && top >= 8 && top + 30 <= 992, `${x},${y}`);
		}
	});
	it('an object that only touches the edge of the view still has its bar in view', () => {
		const p = place([[-50, 300], [0, 400]]);
		assert.equal(p.x, 108);
	});
	it('a line without any height gets its bar above it', () => {
		assert.deepEqual(place([[100, 500], [700, 500]]), { x: 400, y: 490, below: false });
	});
	it('wraps in a narrow view and shrinks in page pixels as the zoom grows', () => {
		const at = (zoom: number) => {
			const bar = new RigElement();
			placeBarElement(bar as never, { box: { minX: 300, minY: 500, maxX: 400, maxY: 600 }, visible: { ...visible, maxX: 200 }, zoom, gap: 10 });
			return [bar.style.maxWidth, bar.style.top];
		};
		assert.deepEqual(at(1), ['184px', '490px']);
		assert.deepEqual(at(2), ['384px', '495px']);
	});
	it('a zoom of 0 or less still gives a usable place', () => {
		for (const zoom of [0, -3]) {
			const bar = new RigElement();
			const p = placeBarElement(bar as never, { box: { minX: 300, minY: 500, maxX: 400, maxY: 600 }, visible, zoom, gap: 10 });
			assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
			assert.match(bar.style.maxWidth!, /^\d+px$/);
		}
	});
	it('the visible part never reaches beyond the page', () => {
		const v = pageAreaInView({ left: 0, top: 0, clientLeft: 0, clientTop: 0, clientWidth: 2000, clientHeight: 2000 }, { left: 300, top: 200, width: 400, height: 500 }, 800, 1000);
		assert.deepEqual(v, { minX: 0, minY: 0, maxX: 800, maxY: 1000 });
	});
});

// ── sidebar ──────────────────────────────────────────────────────────────

function sidebar(titles: string[] = ['', 'Analysis', 'Physics <b>1</b>'], groups: (string | undefined)[] = []) {
	const engine = new NotebookEngine();
	titles.forEach((title, i) => {
		const p = i === 0 ? engine.getPages()[0]! : engine.createPage('a4', 'portrait', 'ruled');
		p.title = title;
		if (groups[i]) {
			engine.addGroup(groups[i]!);
			engine.setPageGroup(p.id, groups[i]!);
		}
	});
	const calls: string[] = [];
	const note = (name: string) => (id?: string, x?: string) => void calls.push([name, engine.getPages().findIndex((p) => p.id === id) + 1 || '', x].filter((s) => s !== undefined && s !== '').join(' '));
	const side = new NotebookSidebar({} as never, body as never, engine, {
		onSelectPage: note('select'), onAddPage: note('add'), onDeletePage: note('delete'), onDuplicatePage: note('duplicate'),
		onGroupChanged: (id, grp) => { note('group')(id, grp); engine.setPageGroup(id, grp); },
		onFormatChangeRequested: note('format'), onCopyEmbedLink: note('link'), onExportPage: note('export'),
	});
	const el = body.findAll('betternotebook-sidebar')[0]!;
	return {
		side, engine, calls, el,
		cards: () => el.findAll('betternotebook-page-card'),
		names: () => el.findAll('betternotebook-page-card-title').map(textOf),
		search: (s: string) => type(el.findAll('betternotebook-search-input')[0]!, s),
		suggestions: () => { dispatch(el.findAll('betternotebook-search-input')[0]!, 'focus'); return el.findAll('betternotebook-suggestion-item'); },
	};
}

describe('sidebar', () => {
	it('lists pages in order; one without a title gets its number', () => {
		assert.deepEqual(sidebar().names(), ['1. Page 1', '2. Analysis', '3. Physics <b>1</b>']);
	});
	it('a title with markup is shown letter by letter', () => {
		const s = sidebar(['<img src=x onerror=alert(1)>']);
		const title = s.el.findAll('betternotebook-page-card-title')[0]!;
		assert.equal(every(title).some((e) => e.tag === 'img'), false);
		assert.match(textOf(title), /onerror/);
	});
	it('"Page 7" typed in another language is shown in the current one with the real number', () => {
		assert.deepEqual(sidebar(['Seite 7', 'página 9', 'صفحة 3']).names(), ['1. Page 1', '2. Page 2', '3. Page 3']);
	});
	for (const [query, found] of [['ANALY', 1], ['  physics ', 1], ['page 2', 1], ['seite 3', 1], ['page', 3], ['zzz', 0], ['.*', 0], ['(', 0]] as [string, number][]) {
		it(`searching "${query}" finds ${found}`, () => {
			const s = sidebar();
			s.search(query);
			assert.equal(s.cards().length, found);
			assert.equal(s.el.findAll('betternotebook-empty-state').length, found ? 0 : 1);
		});
	}
	it('searching for "ei" in German finds no page by the word "Seite"', () => {
		setLanguage('de');
		const s = sidebar(['Einkauf', undefined as never]);
		s.search('ei');
		assert.deepEqual(s.names(), ['1. Einkauf']);
		s.search('seite 2');
		assert.equal(s.cards().length, 1);
	});
	it('searching for "it" does not find every page', () => {
		const s = sidebar(['IT security', 'Maths']);
		s.search('it');
		assert.deepEqual(s.names(), ['1. IT security']);
	});
	it('clearing the search brings every page back', () => {
		const s = sidebar();
		s.search('zzz');
		s.search('');
		assert.equal(s.cards().length, 3);
	});
	it('a topic filters the pages, its badge clears the filter', () => {
		const s = sidebar(undefined, ['Maths', undefined, 'Maths']);
		click(s.suggestions().find((i) => textOf(i).startsWith('Maths')));
		assert.deepEqual(s.names(), ['1. Page 1', '3. Physics <b>1</b>']);
		click(s.el.findAll('betternotebook-clear-filter-btn')[0]);
		assert.equal(s.cards().length, 3);
		assert.equal(s.el.findAll('betternotebook-active-filter-badge').length, 0);
	});
	it('the topic list counts its pages', () => {
		const s = sidebar(undefined, ['Maths', undefined, 'Maths']);
		const item = s.suggestions().find((i) => textOf(i).startsWith('Maths'))!;
		assert.equal(item.findAll('betternotebook-suggestion-count')[0]!.textContent, '2');
	});
	it('search and topic together narrow the list', () => {
		const s = sidebar(['alpha 1', 'alpha 2', 'beta'], ['X', undefined, 'X']);
		click(s.suggestions().find((i) => textOf(i).startsWith('X')));
		s.search('alpha');
		assert.deepEqual(s.names(), ['1. alpha 1']);
	});
	it('a topic named "ALL" can be filtered like any other', () => {
		const s = sidebar(undefined, ['ALL']);
		click(s.suggestions().slice(1).find((i) => textOf(i).startsWith('ALL')));
		assert.equal(s.cards().length, 1);
	});
	it('a new topic from the list is created and filtered at once', () => {
		const s = sidebar();
		click(s.suggestions().at(-1));
		controlsOf(Setting.all.at(-1)!)[0]!.change!('  Chemistry ');
		click(modal!.contentEl.findAll('mod-cta')[0]);
		assert.ok(s.engine.getGroups().includes('Chemistry'));
		assert.equal(s.cards().length, 0);
	});
	it('the menu of a page assigns and removes its topic', () => {
		const s = sidebar(undefined, ['Maths']);
		click(s.cards()[1]!.findAll('group')[0]);
		Menu.last!.pick('Maths');
		assert.equal(s.cards()[1]!.findAll('group')[0]!.textContent, 'Maths');
		click(s.cards()[1]!.findAll('group')[0]);
		Menu.last!.pick(t('sidebar_remove_group'));
		assert.equal(s.cards()[1]!.findAll('group').length, 0);
		click(s.cards()[1]!.findAll('add-group')[0]);
		assert.equal(Menu.last!.titles().includes(t('sidebar_remove_group')), false);
	});
	it('a click on a card goes to the page, its buttons act without going there', () => {
		const s = sidebar();
		click(s.cards()[1]);
		const [link, dup, format] = s.cards()[2]!.findAll('betternotebook-card-btn');
		for (const b of [link, dup, format]) click(b);
		assert.deepEqual(s.calls, ['select 2', 'link 3', 'duplicate 3', 'format 3']);
	});
	it('deleting asks first', () => {
		const s = sidebar();
		click(s.cards()[1]!.findAll('delete')[0]);
		assert.deepEqual(s.calls, []);
		Menu.last!.items[0]!.run!();
		assert.deepEqual(s.calls, ['delete 2']);
	});
	it('a right click offers link, copy, format and export', () => {
		const s = sidebar();
		rightClick(s.cards()[0]!);
		Menu.last!.items.forEach((i) => i.run!());
		assert.deepEqual(s.calls, ['link 1', 'duplicate 1', 'format 1', 'export 1']);
	});
	it('marks the active page only, also after the list was rebuilt', () => {
		const s = sidebar();
		const marked = () => s.cards().map((c) => c.hasClass('is-active'));
		s.side.setActivePageId(s.engine.getPages()[1]!.id);
		assert.deepEqual(marked(), [false, true, false]);
		s.side.refresh();
		assert.deepEqual(marked(), [false, true, false]);
	});
	it('thumbnails can be hidden and shown', () => {
		const s = sidebar();
		s.side.setShowThumbnails(false);
		assert.equal(s.el.findAll('betternotebook-page-thumb').length, 0);
		s.side.setShowThumbnails(true);
		assert.equal(s.el.findAll('betternotebook-page-thumb').length, 3);
	});
	it('another notebook shows its own pages', () => {
		const s = sidebar();
		s.side.setEngine(new NotebookEngine());
		assert.equal(s.cards().length, 1);
	});
	it('a language change does not leave a search behind that nobody can see', () => {
		const s = sidebar();
		s.search('analy');
		s.side.refreshAll();
		const shown = s.el.findAll('betternotebook-search-input')[0]!.value;
		assert.equal(s.cards().length, shown === 'analy' ? 1 : 3);
	});
	it('a thousand pages are listed and searched', () => {
		const s = sidebar(Array.from({ length: 1000 }, (_, i) => `n${i}`));
		s.search('n99');
		assert.equal(s.cards().length, 11);
	});
	it('the toggle in the toolbar hides and shows it', async () => {
		const o = await openView();
		const btn = o.root.findAll('is-start')[0]!.children[0] as RigElement;
		const area = o.root.findAll('betternotebook-workspace')[0]!;
		click(btn);
		assert.equal(area.hasClass('sidebar-hidden'), true);
		click(btn);
		assert.equal(area.hasClass('sidebar-hidden'), false);
	});
});

// ── dialogs ──────────────────────────────────────────────────────────────

describe('colour dialog', () => {
	const open = (initial = '#242424') => {
		const got: string[] = [];
		new ColorPickerModal({} as never, initial, (h) => void got.push(h)).open();
		const el = modal!.contentEl;
		return { got, el, hex: el.findAll('betternotebook-hex-input')[0]!, swatch: el.findAll('betternotebook-color-preview-swatch')[0]!, native: el.findAll('betternotebook-hidden-native-color')[0]!, add: () => click(el.findAll('betternotebook-modal-footer')[0]!.findAll('mod-cta')[0]) };
	};
	for (const [typed, want] of [['#abc', '#abc'], ['ff8800', '#ff8800'], ['  #11223344 ', '#11223344'], ['#AbCdEf', '#AbCdEf']] as const) {
		it(`accepts "${typed}"`, () => {
			const d = open();
			type(d.hex, typed);
			assert.equal(d.swatch.style.backgroundColor, want);
			d.add();
			assert.deepEqual(d.got, [want]);
			assert.equal(modal!.isOpen, false);
		});
	}
	for (const typed of ['', 'red', '#12', '#ggg', 'url(javascript:alert(1))', '#fff;background:url(//evil)', '<img src=x>', '#123456789']) {
		it(`refuses "${typed}", says so and stays open`, () => {
			const d = open();
			type(d.hex, typed);
			assert.equal(d.swatch.style.backgroundColor, '#242424');
			d.add();
			assert.deepEqual(d.got, []);
			assert.deepEqual(Notice.shown, [t('color_picker_invalid')]);
			assert.equal(modal!.isOpen, true);
		});
	}
	it('refuses codes with 5 or 7 digits, which are no colours', () => {
		for (const typed of ['#12345', '#1234567']) {
			const d = open();
			type(d.hex, typed);
			d.add();
			assert.deepEqual(d.got, [], typed);
		}
	});
	it('a swatch fills in its code; cancel adds nothing', () => {
		const d = open();
		const sw = d.el.findAll('betternotebook-swatch-item')[3]!;
		click(sw);
		assert.equal(d.hex.value, sw.style.backgroundColor);
		click(d.el.findAll('betternotebook-modal-footer')[0]!.children[0] as RigElement);
		assert.deepEqual(d.got, []);
	});
	it('the system colour field is taken over', () => {
		const d = open();
		type(d.native, '#00ff7f', 'change');
		d.add();
		assert.deepEqual(d.got, ['#00ff7f']);
	});
	it('headings are in the chosen language', () => {
		const heads = (lang: string) => {
			setLanguage(lang);
			return every(open().el).filter((e) => e.tag === 'h4').map(textOf);
		};
		const [en, fr] = [heads('en'), heads('fr')];
		assert.equal(en.length, PRESET_COLOR_PALETTES.length);
		en.forEach((h, i) => assert.notEqual(h, fr[i]));
	});
});

describe('question and name dialogs', () => {
	it('confirming runs the action once, cancelling never', () => {
		let done = 0;
		const ask = () => new ConfirmModal({} as never, 'Delete?', ['<b>Maths</b>'], 'Delete', () => void done++).open();
		ask();
		assert.equal(byText(modal!.contentEl, '<b>Maths</b>').length, 1);
		click(modal!.contentEl.findAll('mod-warning')[0]);
		assert.equal(done, 1);
		ask();
		click(modal!.contentEl.findAll('betternotebook-modal-footer')[0]!.children[0] as RigElement);
		assert.equal(done, 1);
		assert.equal(modal!.isOpen, false);
	});
	const prompt = (empty = false) => {
		const got: string[] = [];
		new PromptModal({} as never, 'Name', 'old', '', (v) => void got.push(v), empty).open();
		return { got, field: controlsOf(Setting.all.at(-1)!)[0]!, ok: () => click(modal!.contentEl.findAll('mod-cta')[0]) };
	};
	it('Enter applies the trimmed name', () => {
		const p = prompt();
		p.field.change!('  new name ');
		dispatch(p.field.inputEl, 'keydown', { key: 'Enter' });
		assert.deepEqual(p.got, ['new name']);
		assert.equal(modal!.isOpen, false);
	});
	it('an empty name is not accepted and the dialog stays', () => {
		const p = prompt();
		p.field.change!('   ');
		p.ok();
		dispatch(p.field.inputEl, 'keydown', { key: 'Enter' });
		assert.deepEqual(p.got, []);
		assert.equal(modal!.isOpen, true);
	});
	it('where an empty name means "default", it is accepted', () => {
		const p = prompt(true);
		p.field.change!('');
		p.ok();
		assert.deepEqual(p.got, ['']);
	});
	it('applying without typing keeps the old name', () => {
		const p = prompt();
		p.ok();
		assert.deepEqual(p.got, ['old']);
	});
});

describe('pen diagnostics', () => {
	it('lists what arrives, newest first, with at most 18 lines, and stops when closed', () => {
		const doc = new RigElement();
		const d = new PenDiagnostics({ ownerDocument: Object.assign(doc, { body }) } as never);
		d.toggle();
		const list = () => body.findAll('betternotebook-pen-diagnostics-list')[0]!.textContent.split('\n');
		for (let i = 0; i < 40; i++) dispatch(doc, 'pointerdown', { pointerType: 'pen', pointerId: i, button: 5, buttons: 32 });
		assert.equal(list().length, 18);
		assert.match(list()[0]!, /pointerdown pen id=39 button=5 buttons=32/);
		d.toggle();
		assert.equal(d.isOpen(), false);
		assert.equal(doc.on.list.length, 0);
	});
	it('a moving pen is listed only when its buttons change', () => {
		const doc = new RigElement();
		new PenDiagnostics({ ownerDocument: Object.assign(doc, { body }) } as never).open();
		const list = () => body.findAll('betternotebook-pen-diagnostics-list')[0]!.textContent.split('\n').length;
		const start = list();
		for (let i = 0; i < 10; i++) dispatch(doc, 'pointermove', { pointerType: 'pen', buttons: 0 });
		assert.equal(list(), start + 1);
		dispatch(doc, 'pointermove', { pointerType: 'pen', buttons: 2 });
		assert.equal(list(), start + 2);
	});
});

// ── settings ─────────────────────────────────────────────────────────────

function settingsTab(over: Partial<BetterNotebookSettings> = {}) {
	const st = { ...structuredClone(DEFAULT_SETTINGS), ...over } as BetterNotebookSettings;
	const log: string[] = [];
	const plugin = {
		settings: st,
		saveSettings: async () => void log.push('save'),
		applyLiveSettings: () => void log.push('live'),
		refreshAllViews: () => void log.push('refresh'),
		notifyLanguageChanged: () => void log.push('language'),
	};
	const tab = new BetterNotebookSettingTab({} as never, plugin as never);
	const el = new RigElement();
	assert.ok(tab instanceof PluginSettingTab);
	(tab as unknown as { containerEl: RigElement }).containerEl = el;
	tab.display();
	return {
		st, log, el,
		row: (key: keyof TranslationDict) => {
			const s = Setting.all.filter((x) => x.name === t(key)).at(-1);
			assert.ok(s, `no setting ${key}`);
			return controlsOf(s);
		},
	};
}

describe('settings tab', () => {
	const ROWS: [keyof TranslationDict, keyof BetterNotebookSettings, unknown, string[]][] = [
		['settings_smoothing', 'smoothingFactor', 0.6, []],
		['settings_pressure', 'pressureSensitivity', 3.5, []],
		['settings_render_quality', 'renderQuality', 'quality', ['refresh']],
		['settings_default_format', 'defaultPageFormat', 'a3', []],
		['settings_default_orientation', 'defaultOrientation', 'landscape', []],
		['settings_default_background', 'defaultBackground', 'cornell', []],
		['settings_default_width', 'defaultWidth', 7, []],
		['settings_default_color', 'defaultColor', '#00ff00', []],
		['settings_shape_recognition', 'shapeRecognitionEnabled', false, []],
		['settings_shape_hold_duration', 'shapeHoldDurationMs', 700, []],
		['settings_stylus_only', 'stylusOnlyMode', true, ['live']],
		['settings_pen_barrel', 'penBarrelAction', 'lasso', []],
		['settings_pen_eraser', 'penEraserAction', 'highlighter', []],
		['settings_mouse_right', 'mouseRightAction', 'none', []],
		['settings_page_thumbnails', 'showPageThumbnails', false, ['refresh']],
		['settings_images_as_files', 'storeImagesAsFiles', false, []],
		['settings_radial_long_press', 'radialLongPress', false, []],
		['settings_zoom_adaptive', 'zoomAdaptiveStrokeWidth', false, ['live']],
		['settings_notebooks_folder', 'notebooksFolder', 'Uni/Notes', []],
	];
	for (const [name, key, value, then] of ROWS) {
		it(`"${key}" shows the stored value and stores a new one`, async () => {
			const s = settingsTab();
			const c = s.row(name)[0]!;
			assert.equal(c.value, DEFAULT_SETTINGS[key]);
			if (c.kind === 'dropdown') assert.ok(String(value) in c.options, 'the new value can be chosen');
			await c.change!(value);
			assert.deepEqual({ ...DEFAULT_SETTINGS, [key]: value }, s.st);
			assert.deepEqual(s.log, ['save', ...then]);
		});
	}
	it('every dropdown can show its default, and every slider reaches it', () => {
		settingsTab();
		for (const s of Setting.all) for (const c of controlsOf(s)) {
			if (c.kind === 'dropdown') assert.ok(String(c.value) in c.options, s.name);
			if (c.kind === 'slider') assert.ok(Number(c.value) >= c.limits![0]! && Number(c.value) <= c.limits![1]!, s.name);
		}
	});
	it('choosing a language rebuilds the tab and the open notebooks in it', async () => {
		const s = settingsTab();
		await controlsOf(Setting.all[0]!)[0]!.change!('fr');
		assert.equal(getEffectiveLanguage(), 'fr');
		assert.equal(s.st.language, 'fr');
		assert.ok(Setting.all.some((x) => x.name === dicts.fr!.settings_smoothing));
		assert.deepEqual(s.log, ['save', 'language']);
	});
	it('offers every language under its own name', () => {
		settingsTab();
		assert.deepEqual(Object.keys(controlsOf(Setting.all[0]!)[0]!.options), SUPPORTED_LANGUAGES.map((l) => l.code));
	});
	it('an emptied folder field falls back to the default folder', async () => {
		const s = settingsTab();
		await s.row('settings_notebooks_folder')[0]!.change!('   ');
		assert.equal(s.st.notebooksFolder, DEFAULT_SETTINGS.notebooksFolder);
	});
	const detect = () => {
		const s = settingsTab();
		const pad = s.el.findAll('betternotebook-pen-detector')[0]!;
		const [radial, eraser] = s.row('settings_pen_detect') as [Control, Control];
		return { s, pad, radial, eraser };
	};
	it('the pen test assigns the side button that was pressed', async () => {
		const d = detect();
		assert.equal(d.eraser.disabled, true);
		dispatch(d.pad, 'pointerdown', { pointerType: 'pen', button: 2, buttons: 2 });
		assert.equal(d.eraser.disabled, false);
		await d.eraser.click!();
		assert.deepEqual([d.s.st.penBarrelAction, d.s.st.penEraserAction], ['eraser', 'eraser']);
	});
	it('the pen test assigns the eraser end that was pressed', async () => {
		const d = detect();
		dispatch(d.pad, 'pointerdown', { pointerType: 'pen', button: 5, buttons: 32 });
		await d.radial.click!();
		assert.deepEqual([d.s.st.penBarrelAction, d.s.st.penEraserAction], ['radial', 'radial']);
	});
	it('the bare tip assigns nothing', async () => {
		const d = detect();
		dispatch(d.pad, 'pointerdown', { pointerType: 'pen', button: 0, buttons: 1 });
		assert.equal(d.radial.disabled, true);
		await d.eraser.click!();
		assert.equal(d.s.st.penBarrelAction, 'radial');
		assert.deepEqual(d.s.log, []);
	});
	it('a right click counts as the side button only where the pen hovers', () => {
		const d = detect();
		const mouse = () => dispatch(d.pad, 'pointerdown', { pointerType: 'mouse', button: 2, clientX: 100, clientY: 100 });
		mouse();
		assert.equal(d.pad.hasClass('is-detected'), false);
		dispatch(d.pad, 'pointermove', { pointerType: 'pen', clientX: 105, clientY: 100 });
		mouse();
		assert.equal(d.pad.hasClass('is-detected'), true);
	});
});

describe('pages and settings of an open notebook', () => {
	it('a deleted page leaves another one marked in the sidebar', async () => {
		const o = await openView({}, 3);
		const pages = o.v.engine.getPages().map((p) => p.id);
		o.v.activePageId = pages[1]!;
		o.view.deletePage(pages[1]!);
		const cards = o.root.findAll('betternotebook-page-card');
		assert.equal(cards.length, 2);
		assert.deepEqual(cards.filter((c) => c.hasClass('is-active')).map((c) => c.attrs.get('data-page-id')), [o.v.activePageId]);
		assert.notEqual(o.v.activePageId, pages[1]);
	});
	it('the only page cannot be deleted and can still be written on', async () => {
		const o = await openView();
		o.view.deletePage(o.v.engine.getPages()[0]!.id);
		o.draw([[100, 100], [200, 100]]);
		assert.equal(o.v.engine.getPages().length, 1);
		assert.equal(o.v.engine.getPages()[0]!.strokes.length, 1);
	});
	it('a copied page appears right after its original', async () => {
		const o = await openView({}, 3);
		const [a, b, c] = o.v.engine.getPages().map((p) => p.id);
		o.view.duplicatePage(a!);
		const ids = o.v.engine.getPages().map((p) => p.id);
		assert.deepEqual([ids[0], ids[2], ids[3]], [a, b, c]);
		assert.deepEqual(o.root.findAll('betternotebook-page-card').map((x) => x.attrs.get('data-page-id')), ids);
	});
	it('zoom-adaptive width takes effect at once: half as wide at 200 %, or unchanged when off', async () => {
		const o = await openView();
		o.v.zoomController.setZoom(2);
		o.draw([[100, 100], [200, 100]]);
		o.st.zoomAdaptiveStrokeWidth = false;
		o.view.applyLiveSettings();
		o.draw([[100, 200], [200, 200]]);
		assert.deepEqual(o.page().page.strokes.map((s) => s.style.width), [0.9, 1.8]);
	});
	it('stylus-only from the settings tab takes effect at once and shows on the pen button', async () => {
		const o = await openView();
		o.st.stylusOnlyMode = true;
		o.view.applyLiveSettings();
		assert.equal(o.v.zoomController.stylusOnlyMode, true);
		assert.equal(o.toolBtn('pen').hasClass('has-stylus-mode'), true);
	});
	it('closing the notebook leaves nothing of it in the window', async () => {
		const n = win.listenerCount();
		const o = await openView({}, 2);
		press(o.caret('pen'));
		o.view.openRadialMenu();
		(TextFileView.prototype as unknown as { onClose: () => Promise<void> }).onClose = async () => {};
		await o.view.onClose();
		assert.equal(body.findAll('betternotebook-tool-popover').length + body.findAll('betternotebook-radial-backdrop').length, 0);
		assert.equal(win.listenerCount(), n);
	});
});

describe('a notebook file that cannot be read', () => {
	const DAMAGED = '{"id":"n","pages":[{"id":"p1","title":"Secret diary"';
	const whole = (title = 'Whole', n = 1) => {
		const e = new NotebookEngine();
		for (let i = 1; i < n; i++) e.createPage('a4', 'portrait', 'ruled');
		e.getPages()[0]!.title = title;
		return e.serialize();
	};
	const message = (o: { root: RigElement }) => o.root.findAll('betternotebook-unreadable');
	/** Opens the file and collects what goes to the console. */
	const opened = async (data = DAMAGED) => {
		const o = await openView();
		o.v.file = Object.assign(new TFile(), { path: 'A.bnp', basename: 'A' });
		let requested = 0;
		Object.assign(o.view, { requestSave: () => void requested++ });
		const logged: string[] = [];
		const load = (text: string, clear: boolean) => {
			const err = console.error;
			console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
			try {
				o.view.setViewData(text, clear);
			} finally {
				console.error = err;
			}
		};
		load(data, true);
		return { ...o, load, logged, requested: () => requested };
	};
	for (const [name, data] of [['cut off', DAMAGED], ['with a sync conflict in it', `<<<<<<< HEAD\n${whole()}\n=======\n${whole('B')}\n>>>>>>> x`], ['without pages', '{"id":"n"}'], ['that is no notebook', 'hello'], ['holding null', 'null']] as const) {
		it(`a file ${name} shows a message and keeps its text`, async () => {
			const o = await opened(data);
			assert.equal(message(o).length, 1);
			assert.match(textOf(message(o)[0]!), /cannot be read/);
			assert.equal(o.v.pageCanvases.size, 0);
			assert.equal(o.view.getViewData(), data);
		});
	}
	it('neither saving nor closing writes it', async () => {
		const o = await opened();
		await o.view.save();
		click(o.root.findAll('betternotebook-action-btn').find((b) => b.title === t('toolbar_save_now')));
		await settle();
		await o.view.save(true);
		assert.equal(o.log.fileSaves, 0);
		assert.ok(!Notice.shown.some((n) => n.startsWith(t('notice_notebook_saved'))));
	});
	it('nothing can be added to it, and no save is asked for', async () => {
		const o = await opened();
		assert.equal(o.view.addNewPage(), null);
		o.view.insertPdfPages('a.pdf', [{ page: 1, size: { width: 100, height: 100 } }]);
		LassoManager.clipboard = { strokes: [ink([[5, 5], [50, 50]])], images: [], texts: [], tapes: [] } as never;
		assert.equal(o.view.pasteLassoClipboard(), false);
		LassoManager.clipboard = null;
		o.view.clearActivePageStrokes();
		o.view.openExport();
		for (const key of ['Mod+z', 'Mod+y']) keys.get(key)!({ key: 'z', ctrlKey: true });
		assert.equal(o.requested(), 0);
		assert.equal(o.view.getViewData(), DAMAGED);
		assert.equal(o.root.findAll('betternotebook-bottom-add-btn').length, 0);
		assert.ok(Notice.shown.every((n) => n.startsWith('BetterNoteBooks: ')), Notice.shown.join());
	});
	it('the tool buttons still work without touching the file', async () => {
		const o = await opened();
		for (const tool of ['eraser', 'lasso', 'text', 'tape', 'pen'] as DrawingTool[]) o.pick(tool);
		press(o.caret('pen'));
		assert.equal(o.view.getViewData(), DAMAGED);
	});
	it('the console says who and what, but quotes nothing of the notebook', async () => {
		const o = await opened('Secret diary');
		assert.equal(o.logged.length, 1);
		assert.match(o.logged[0]!, /^BetterNoteBooks: /);
		assert.doesNotMatch(o.logged[0]!, /Secret|diary|"/);
	});
	it('once the whole file arrives, the notebook is there and can be written in', async () => {
		const o = await opened();
		o.load(whole('Whole', 3), false);
		assert.equal(message(o).length, 0);
		assert.equal(o.v.pageCanvases.size, 3);
		assert.equal(o.v.activePageId, o.v.engine.getPages()[0]!.id);
		o.draw([[100, 100], [200, 100]]);
		assert.ok(o.requested() > 0);
		await o.view.save();
		assert.equal(o.log.fileSaves, 1);
		assert.equal(NotebookEngine.deserialize(o.view.getViewData()).pages[0]!.strokes.length, 1);
	});
	it('a second damaged version replaces the kept text, so an old one is never written back', async () => {
		const o = await opened();
		o.load('{"pages":[', false);
		assert.equal(o.view.getViewData(), '{"pages":[');
		assert.equal(message(o).length, 1);
	});
	it('opening another notebook afterwards works, and a damaged one after a good one shows no old pages', async () => {
		const o = await opened();
		o.load(whole('Good'), true);
		assert.equal(message(o).length, 0);
		o.load(DAMAGED, true);
		assert.equal(o.v.pageCanvases.size, 0);
		assert.equal(o.view.getViewData(), DAMAGED);
	});
	it('a damaged version of a notebook that is open leaves the pages on screen', async () => {
		const o = await opened(whole('Shown'));
		o.load(DAMAGED, false);
		assert.equal(message(o).length, 0);
		assert.equal(NotebookEngine.deserialize(o.view.getViewData()).pages[0]!.title, 'Shown');
	});
	it('the message follows the language', async () => {
		const o = await opened();
		setLanguage('ar');
		o.view.onLanguageChanged();
		assert.equal(message(o).length, 1);
		assert.equal(message(o)[0]!.attrs.get('dir'), 'rtl');
		assert.ok(textOf(message(o)[0]!).startsWith(t('notebook_unreadable')));
	});
});

describe('a damaged settings file', () => {
	/** Loaded as the plugin does it: the notebook opens, the toolbar is there and the pen writes. */
	const usable = async (settings: Record<string, unknown>) => {
		const err = console.error;
		console.error = () => {};
		try {
			const o = await openView(checkSettings(settings));
			assert.equal(o.activeTools().length, 1);
			o.draw([[100, 100], [200, 100]]);
			assert.equal(o.page().page.strokes.length, 1);
			return o;
		} finally {
			console.error = err;
		}
	};
	for (const [name, settings] of [
		['empty lists for the sizes', { penWidthSlots: [], eraserRadiusSlots: [], penActiveSlotIndex: 0 }],
		['a slot number that does not exist', { penActiveSlotIndex: 99, eraserActiveSlotIndex: -1, tapeActiveSlotIndex: 1e308 }],
		['missing values (null)', { penWidthSlots: null, eraserRadiusSlots: null, tapeColors: null, defaultColor: null, customColors: null, textDefaults: null }],
		['an unknown page format and paper', { defaultPageFormat: 'a99', defaultBackground: '<script>' }],
		['__proto__ as a value and as a key', JSON.parse('{"language":"__proto__","__proto__":{"polluted":true}}') as Record<string, unknown>],
	] as [string, Record<string, unknown>][]) {
		it(`with ${name} the notebook still opens and writes`, async () => {
			await usable(settings);
			assert.equal(({} as { polluted?: boolean }).polluted, undefined);
		});
	}
	for (const [name, settings] of [
		['text instead of the pen widths', { penWidthSlots: ['a', 'b'] }],
		['a colour list with something that is no colour', { customColors: ['#111111', null, 5] }],
		['a single text instead of the colour list', { customColors: '#111111' }],
	] as [string, Record<string, unknown>][]) {
		it(`with ${name} the notebook still opens and writes`, async () => {
			await usable(settings);
		});
	}
	it('a language name that every object has is not taken for a language', () => {
		setLanguage('constructor');
		assert.equal(getLanguageSetting(), 'auto');
		assert.equal(getEffectiveLanguage(), 'en');
	});
	it('an unknown language means automatic, and texts stay readable', () => {
		for (const bad of ['xx', '', '<b>', '../en']) {
			setLanguage(bad);
			assert.equal(getLanguageSetting(), 'auto', bad);
			assert.equal(t('toolbar_pen'), 'Pen');
		}
	});
});

// ── translations ─────────────────────────────────────────────────────────

const LANGS = SUPPORTED_LANGUAGES.map((l) => l.code).filter((c) => c !== 'auto');
const src = new URL('../src/', import.meta.url).pathname;
const codeFiles = (dir = src): string[] => readdirSync(dir).flatMap((n) => {
	const p = `${dir}/${n}`;
	return statSync(p).isDirectory() ? (n === 'locales' ? [] : codeFiles(p)) : p.endsWith('.ts') ? [p] : [];
});
const dicts: Record<string, Record<string, string>> = {};
for (const code of LANGS) dicts[code] = ((await import(`../src/i18n/locales/${code}`)) as Record<string, Record<string, string>>)[code]!;
const en = dicts.en!;
const allKeys = Object.keys(en);

describe('translations', () => {
	const SCRIPT: Record<string, RegExp> = {
		ar: /\p{Script=Arabic}/u, ur: /\p{Script=Arabic}/u, ckb: /\p{Script=Arabic}/u, sdh: /\p{Script=Arabic}/u,
		hi: /\p{Script=Devanagari}/u, bn: /\p{Script=Bengali}/u, ru: /\p{Script=Cyrillic}/u, zh: /\p{Script=Han}/u,
	};
	for (const code of LANGS) {
		it(`${code}: has every text, none empty and none left over`, () => {
			assert.deepEqual(Object.keys(dicts[code]!).sort(), allKeys.slice().sort());
			assert.deepEqual(allKeys.filter((k) => !dicts[code]![k]!.trim()), []);
		});
		it(`${code}: is written in its own script, not left in English`, () => {
			const d = dicts[code]!;
			if (code === 'en') return void assert.ok(allKeys.every((k) => /[A-Za-z]/.test(d[k]!)));
			const words = allKeys.filter((k) => /[a-z]{3}/.test(en[k]!));
			const own = words.filter((k) => (SCRIPT[code] ? SCRIPT[code].test(d[k]!) : d[k] !== en[k]));
			assert.ok(own.length / words.length > 0.95, `${own.length} of ${words.length}: ${words.filter((k) => !own.includes(k)).slice(0, 8).join(', ')}`);
		});
	}
	it('placeholders are the same in every language', () => {
		const marks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
		for (const code of LANGS) assert.deepEqual(allKeys.filter((k) => marks(dicts[code]![k]!) !== marks(en[k]!)), [], code);
		assert.equal(marks(en.shape_opt_title!), '{shape}');
	});
	it('no text carries markup, scripts or hidden characters', () => {
		const bad = /<\/?[a-z!]|&[a-z#]\w*;|javascript:|on\w+=|[\u0000-\u0008\u202a-\u202e\u2066-\u2069\ufffd]/i;
		for (const code of LANGS) assert.deepEqual(allKeys.filter((k) => bad.test(dicts[code]![k]!)), [], code);
	});
	it('no text begins or ends with a space (the code joins them)', () => {
		for (const code of LANGS) assert.deepEqual(allKeys.filter((k) => dicts[code]![k] !== dicts[code]![k]!.trim()), [], code);
	});
	it('every text the code asks for exists', () => {
		const used = new Set<string>();
		for (const f of codeFiles()) for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*'(\w+)'\s*\)/g)) used.add(m[1]!);
		assert.ok(used.size > 200, String(used.size));
		assert.deepEqual([...used].filter((k) => !(k in en)), []);
	});
	it('tools, pen actions and papers have different names within a language', () => {
		const sets = [
			['toolbar_pen', 'toolbar_highlighter', 'toolbar_eraser', 'toolbar_shapes', 'toolbar_text', 'toolbar_lasso', 'toolbar_tape'],
			allKeys.filter((k) => k.startsWith('pen_action_')),
			allKeys.filter((k) => k.startsWith('background_')),
			['save_status_saved', 'save_status_saving', 'save_status_unsaved'],
			allKeys.filter((k) => k.startsWith('lasso_filter_') && k !== 'lasso_filter_active'),
		];
		for (const code of LANGS) for (const set of sets) assert.equal(new Set(set.map((k) => dicts[code]![k])).size, set.length, `${code}: ${set[0]}`);
	});
	it('right-to-left is set for exactly the languages in Arabic script', () => {
		const rtl = LANGS.filter((c) => { setLanguage(c); return isRtl(); });
		assert.deepEqual(rtl.sort(), LANGS.filter((c) => SCRIPT[c]?.source.includes('Arabic')).sort());
	});
	it('the open notebook turns to right-to-left and back', async () => {
		const o = await openView();
		const root = o.root.findAll('betternotebook-view-root')[0]!;
		setLanguage('ur');
		o.view.onLanguageChanged();
		assert.equal(root.attrs.get('dir'), 'rtl');
		setLanguage('fr');
		o.view.onLanguageChanged();
		assert.equal(root.attrs.get('dir'), 'ltr');
		assert.equal(o.root.findAll('betternotebook-page-counter-badge')[0]!.textContent, `${dicts.fr!.sidebar_page} 1 / 1`);
	});
	it('the tool in use stays selected through a language change', async () => {
		const o = await openView();
		o.pick('shape');
		setLanguage('zh');
		o.view.onLanguageChanged();
		assert.deepEqual(o.activeTools(), ['shape']);
		assert.ok(o.toolBtn('shape').title.startsWith(dicts.zh!.toolbar_shapes!));
	});
	it('a text missing in a language would fall back to English, not to nothing', () => {
		const de = dicts.de!;
		const kept = de.toolbar_undo!;
		setLanguage('de');
		try {
			delete de.toolbar_undo;
			assert.equal(t('toolbar_undo'), en.toolbar_undo);
		} finally {
			de.toolbar_undo = kept;
		}
	});
});
