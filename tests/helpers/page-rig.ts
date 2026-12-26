/**
 * A real PageCanvas on a small fake browser: elements with capture and bubbling, a window with a
 * clock the test controls, and canvases that log what is drawn. Tests use a page the way a person
 * does (pen, finger, mouse) and look at the notebook afterwards.
 */
import { PageCanvas, PageCanvasEvents, InkSettings } from '../../src/engine/page-canvas';
import { NotebookEngine } from '../../src/engine/notebook-engine';
import { LassoManager } from '../../src/engine/lasso-manager';
import type { NotebookPage, Stroke, StrokeStyle, DrawingTool, PageImage } from '../../src/types';
import { FakeElement } from './fake-dom';
import { Call, installPath2D, recordingContext } from './recording-context';

type Fn = (e: RigEvent) => void;
interface Entry { type: string; fn: Fn; capture: boolean }
const isCapture = (o: unknown) => o === true || (typeof o === 'object' && o !== null && (o as { capture?: boolean }).capture === true);

class Listeners {
	list: Entry[] = [];
	add(type: string, fn: Fn, o?: unknown): void { this.list.push({ type, fn, capture: isCapture(o) }); }
	remove(type: string, fn: Fn, o?: unknown): void {
		this.list = this.list.filter((e) => !(e.type === type && e.fn === fn && e.capture === isCapture(o)));
	}
	run(e: RigEvent, capture: boolean): void {
		for (const l of this.list.slice()) if (!e.halted && this.list.includes(l) && l.type === e.type && l.capture === capture) l.fn(e);
	}
}

export interface RigEvent {
	type: string;
	target: RigElement | null;
	currentTarget: RigElement | null;
	stopped: boolean;
	halted: boolean;
	defaultPrevented: boolean;
	[key: string]: unknown;
}

/** Browser window with a clock that only moves when the test says so. */
export class RigWindow {
	now = 1000;
	listeners = new Listeners();
	devicePixelRatio = 1;
	innerWidth = 1200;
	innerHeight = 1400;
	private timers = new Map<number, { at: number; fn: () => void }>();
	private frames = new Map<number, () => void>();
	private id = 0;
	addEventListener = (t: string, f: Fn, o?: unknown) => this.listeners.add(t, f, o);
	removeEventListener = (t: string, f: Fn, o?: unknown) => this.listeners.remove(t, f, o);
	setTimeout = (fn: () => void, ms = 0): number => { this.timers.set(++this.id, { at: this.now + ms, fn }); return this.id; };
	clearTimeout = (id: number) => void this.timers.delete(id);
	requestAnimationFrame = (fn: () => void): number => { this.frames.set(++this.id, fn); return this.id; };
	cancelAnimationFrame = (id: number) => void this.frames.delete(id);
	getComputedStyle = () => ({ getPropertyValue: () => '', fontFamily: 'sans-serif' });
	matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	/** Runs waiting animation frames. */
	frame(): void {
		const run = [...this.frames.values()];
		this.frames.clear();
		run.forEach((f) => f());
	}
	/** Lets time pass; timers fire in order. */
	wait(ms: number): void {
		const end = this.now + ms;
		for (;;) {
			const next = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
			if (!next) break;
			this.timers.delete(next[0]);
			this.now = Math.max(this.now, next[1].at);
			next[1].fn();
		}
		this.now = end;
		this.frame();
	}
	listenerCount(): number { return this.listeners.list.length; }
}

let win = new RigWindow();
const body = () => rigBody;
let rigBody: RigElement;

export class RigElement extends FakeElement {
	on = new Listeners();
	width = 0;
	height = 0;
	calls: Call[] = [];
	disabled = false;
	value = '';
	title = '';
	type = '';
	scrollLeft = 0;
	offsetHeight = 30;
	private context: CanvasRenderingContext2D | null = null;
	private make2(tag: string, o?: unknown): RigElement {
		const el = rigCreate(tag, o);
		el.parent = this;
		this.children.push(el);
		return el;
	}
	override createDiv(o?: never): RigElement { return this.make2('div', o); }
	override createSpan(o?: never): RigElement { return this.make2('span', o); }
	override createEl(tag: string, o?: never): RigElement { return this.make2(tag, o); }
	override createSvg(tag: string, o?: never): RigElement { return this.make2(tag, o); }
	appendChild(el: RigElement): RigElement { el.remove(); el.parent = this; this.children.push(el); return el; }
	append(...els: RigElement[]): void { els.forEach((e) => this.appendChild(e)); }
	insertAdjacentElement(_where: string, el: RigElement): void {
		const sib = this.parent!.children;
		el.parent = this.parent;
		sib.splice(sib.indexOf(this) + 1, 0, el);
	}
	insertBefore(el: RigElement, ref: RigElement | null): void {
		el.remove();
		el.parent = this;
		const i = ref ? this.children.indexOf(ref) : -1;
		if (i < 0) this.children.push(el);
		else this.children.splice(i, 0, el);
	}
	getContext(): CanvasRenderingContext2D {
		if (!this.context) {
			const r = recordingContext();
			(r.values as { canvas: unknown }).canvas = this;
			r.values.measureText = (s: string) => ({ width: s.length * 6 });
			this.calls = r.calls;
			this.context = r.ctx;
		}
		return this.context;
	}
	override get ownerDocument(): never {
		return { defaultView: win, body: body(), fonts: undefined, activeElement: null } as never;
	}
	override get win(): unknown { return win; }
	get doc(): unknown { return this.ownerDocument; }
	get isConnected(): boolean { let e: FakeElement = this; while (e.parent) e = e.parent; return e === rigBody; }
	override addEventListener(type: string, fn: never, o?: unknown): void { this.on.add(type, fn, o); }
	override removeEventListener(type: string, fn: never, o?: unknown): void { this.on.remove(type, fn, o); }
	addClasses(c: string[]): void { c.forEach((x) => this.addClass(x)); }
	override closest(sel: string): FakeElement | null {
		const hit = sel.split(',').some((s) => {
			const x = s.trim();
			return x.startsWith('.') ? x.slice(1).split('.').every((c) => this.classes.has(c)) : x === this.tag;
		});
		return hit ? this : (this.parent?.closest(sel) ?? null);
	}
	matches(sel: string): boolean { return this.closest(sel) === (this as FakeElement); }
	querySelectorAll(sel: string): RigElement[] {
		const all = (this.children as RigElement[]).flatMap((c) => [c, ...c.querySelectorAll('*')]);
		return sel === '*' ? all : all.filter((e) => e.matches(sel));
	}
	querySelector(sel: string): RigElement | null { return this.querySelectorAll(sel)[0] ?? null; }
	get firstChild(): RigElement | null { return (this.children[0] as RigElement) ?? null; }
	replaceChildren(): void { this.empty(); }
	removeAttribute(k: string): void { this.attrs.delete(k); }
	toggle(on: boolean): void { this.classes[on ? 'delete' : 'add']('is-hidden'); }
	focus(): void {}
	blur(): void {}
	/** Page elements sit where the rig puts them: page px = client px (zoom 1). */
	override getBoundingClientRect() {
		const page = this.closest('.betternotebook-page');
		const w = page && (this as FakeElement).tag === 'canvas' ? parseFloat(page.style.width ?? '') || 0 : 100;
		const h = page && (this as FakeElement).tag === 'canvas' ? parseFloat(page.style.height ?? '') || 0 : 30;
		return { top: 0, left: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 } as never;
	}
	captured = new Set<number>();
	override setPointerCapture(id?: number): void { captures.set(id!, this); this.captured.add(id!); }
	override releasePointerCapture(id?: number): void { if (captures.get(id!) === this) captures.delete(id!); this.captured.delete(id!); }
	hasPointerCapture(id: number): boolean { return this.captured.has(id); }
	override findAll(cls: string): RigElement[] { return super.findAll(cls) as RigElement[]; }
}

const captures = new Map<number, RigElement>();

function rigCreate(tag: string, o?: unknown): RigElement {
	const el = new RigElement(tag);
	const opts = (typeof o === 'string' ? { cls: o } : (o ?? {})) as { cls?: string | string[]; text?: string; title?: string; attr?: Record<string, string> };
	const cls = Array.isArray(opts.cls) ? opts.cls.join(' ') : (opts.cls ?? '');
	cls.split(/\s+/).filter(Boolean).forEach((c) => el.classes.add(c));
	if (opts.text) el.textContent = opts.text;
	if (opts.title) el.title = opts.title;
	for (const [k, v] of Object.entries(opts.attr ?? {})) {
		el.attrs.set(k, v);
		if (k === 'title') el.title = v;
		if (k.startsWith('data-')) el.dataset[k.slice(5).replace(/-(\w)/g, (_m, c: string) => c.toUpperCase())] = v;
	}
	return el;
}

/** Sends one event through window and elements like a browser: capture down, bubble up. */
export function dispatch(target: RigElement | null, type: string, init: Record<string, unknown> = {}): RigEvent {
	const e = {
		type, target, currentTarget: null, stopped: false, halted: false, defaultPrevented: false,
		button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', pressure: 0.5, clientX: 0, clientY: 0, isPrimary: true,
		timeStamp: win.now, relatedTarget: null, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
		getCoalescedEvents: () => [],
		...init,
	} as unknown as RigEvent;
	e.stopPropagation = () => { e.stopped = true; };
	e.stopImmediatePropagation = () => { e.stopped = true; e.halted = true; };
	e.preventDefault = () => { e.defaultPrevented = true; };
	const path: RigElement[] = [];
	for (let el: FakeElement | null = target; el; el = el.parent) path.push(el as RigElement);
	win.listeners.run(e, true);
	for (const el of path.slice().reverse()) if (!e.stopped) { e.currentTarget = el; el.on.run(e, true); }
	for (const el of path) if (!e.stopped) { e.currentTarget = el; el.on.run(e, false); }
	if (!e.stopped) win.listeners.run(e, false);
	return e;
}

export type Device = 'pen' | 'touch' | 'mouse';
export type XY = [number, number];

export interface PressOptions {
	device?: Device;
	id?: number;
	button?: number;
	buttons?: number;
	pressure?: number;
	/** Element that is pressed; default: the page's canvas (or an image under the point). */
	on?: RigElement;
}

export interface RigOptions {
	tool?: DrawingTool;
	style?: Partial<StrokeStyle>;
	ink?: Partial<InkSettings>;
	stylusOnly?: boolean;
	zoom?: number;
	page?: Partial<NotebookPage>;
	events?: Partial<PageCanvasEvents>;
}

export type PageRig = ReturnType<typeof pageRig>;

export function pageRig(o: RigOptions = {}) {
	win = new RigWindow();
	captures.clear();
	rigBody = new RigElement('body');
	installPath2D();
	LassoManager.clipboard = null;
	const g = globalThis as Record<string, unknown>;
	g.CSS ??= { escape: (x: string) => x.replace(/[^\w-]/g, (c) => `\\${c}`) };
	g.window = win;
	g.activeWindow = win;
	g.activeDocument = { body: rigBody, defaultView: win };
	g.document = g.activeDocument;
	g.createEl = (tag: string, x?: unknown) => rigCreate(tag, x);
	g.createDiv = (x?: unknown) => rigCreate('div', x);
	g.createSpan = (x?: unknown) => rigCreate('span', x);
	g.HTMLElement ??= class {};
	g.Image = class { onload: (() => void) | null = null; src = ''; dataset: Record<string, string> = {}; complete = true; naturalWidth = 100; naturalHeight = 100; addEventListener() {} };
	const clock = win;
	performance.now = () => clock.now;

	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	Object.assign(page, o.page);
	const ink: InkSettings = { pressureSensitivity: 0, smoothing: 0, shapeRecognition: true, shapeHoldMs: 450, renderQuality: 'balanced', ...o.ink };
	const log = { radial: [] as [number, number, number | null][], changed: 0, copied: [] as string[], gesture: false, ignored: new Set<number>() };
	const openTapes = new Set<string>();
	const tape = { color: '#FDE9A9', width: 40 };
	const style: StrokeStyle = {
		color: '#242424', width: 2, tool: 'pen', smoothing: 0, eraserMode: 'precision', eraserRadius: 10, opacity: 1, dashStyle: 'solid', hasFill: false, fillOpacity: 0.25,
		...o.style, ...(o.tool ? { tool: o.tool } : {}),
	};
	const events = {
		snapshotPage: () => engine.snapshotPage(page.id),
		commitPageEdit: (s: never) => engine.commitPageEdit(s),
		onPageChanged: () => void log.changed++,
		isGestureActive: () => log.gesture,
		isTouchIgnored: (id: number) => log.ignored.has(id),
		getCustomColors: () => ['#242424', '#1a56db', '#d92525'],
		getInkSettings: () => ink,
		onOpenRadialMenu: (x: number, y: number, id: number | null) => void log.radial.push([x, y, id]),
		onCopyClipLink: (c: { id: string }) => void log.copied.push(c.id),
		getTapeStyle: () => tape,
		getTapeColors: () => ['#FDE9A9', '#F8C8DC'],
		openTapes,
		...o.events,
	} as PageCanvasEvents;
	const root = new RigElement();
	rigBody.appendChild(root);
	const pc = new PageCanvas(root as unknown as HTMLElement, page, style, events);
	if (o.zoom) pc.setZoom(o.zoom);
	pc.setStylusOnlyMode(o.stylusOnly ?? false);
	pc.setVisibility(true);
	const canvas = pc.canvas as unknown as RigElement;
	const pageEl = pc.pageEl as unknown as RigElement;

	/** Topmost unlocked image element at a point: it catches presses before the canvas does. */
	const under = (x: number, y: number): RigElement => {
		const img = page.images.slice().reverse().find((i) => !i.isLocked && x >= i.x && x <= i.x + i.width && y >= i.y && y <= i.y + i.height);
		return (img && pageEl.findAll('betternotebook-image-wrapper').find((e) => e.attrs.get('data-image-id') === img.id)) || canvas;
	};
	const init = (at: XY, p: PressOptions, down: boolean): Record<string, unknown> => ({
		clientX: at[0], clientY: at[1], pointerId: p.id ?? 1, pointerType: p.device ?? 'pen',
		button: p.button ?? 0, buttons: down ? (p.buttons ?? 1) : 0, pressure: down ? (p.pressure ?? 0.5) : 0,
	});
	const targetOf = (at: XY, p: PressOptions) => captures.get(p.id ?? 1) ?? p.on ?? under(at[0], at[1]);
	const pressed = new Map<number, RigElement>();

	const rig = {
		pc, page, engine, canvas, pageEl, log, ink, openTapes, tape,
		win: clock,
		down(at: XY, p: PressOptions = {}) {
			const t = targetOf(at, p);
			pressed.set(p.id ?? 1, t);
			return dispatch(t, 'pointerdown', init(at, p, true));
		},
		move(at: XY, p: PressOptions = {}) {
			// A finger keeps its element without capture, like in a browser
			const t = captures.get(p.id ?? 1) ?? ((p.device === 'touch' && pressed.get(p.id ?? 1)) || targetOf(at, p));
			return dispatch(t, 'pointermove', init(at, p, true));
		},
		up(at: XY, p: PressOptions = {}) {
			const id = p.id ?? 1;
			const t = captures.get(id) ?? ((p.device === 'touch' && pressed.get(id)) || targetOf(at, p));
			pressed.delete(id);
			const e = dispatch(t, 'pointerup', init(at, p, false));
			captures.delete(id);
			clock.frame();
			return e;
		},
		cancel(at: XY, p: PressOptions = {}) {
			const e = dispatch(targetOf(at, p), 'pointercancel', init(at, p, false));
			captures.delete(p.id ?? 1);
			clock.frame();
			return e;
		},
		/** Short press without movement. */
		tap(at: XY, p: PressOptions = {}, ms = 60) {
			rig.down(at, p);
			clock.wait(ms);
			rig.up(at, p);
		},
		/** Draws through the points, 8 ms per sample, `steps` samples per leg. */
		drag(points: XY[], p: PressOptions = {}, steps = 8) {
			rig.down(points[0]!, p);
			for (let i = 1; i < points.length; i++) {
				const [a, b] = [points[i - 1]!, points[i]!];
				for (let k = 1; k <= steps; k++) {
					clock.now += 8;
					rig.move([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps], p);
				}
			}
			clock.now += 8;
			rig.up(points[points.length - 1]!, p);
		},
		contextMenu(at: XY, p: PressOptions = {}) { return dispatch(p.on ?? under(at[0], at[1]), 'contextmenu', { ...init(at, { device: 'mouse', button: 2, ...p }, false) }); },
		click(el: RigElement) { return dispatch(el, 'click'); },
		tool(tool: DrawingTool, more: Partial<StrokeStyle> = {}) { pc.setStyle({ tool, ...more }); },
		style(more: Partial<StrokeStyle>) { pc.setStyle(more); },
		/** Undo and redo like the view does it. */
		undo() { pc.commitText(); const r = engine.undo(); pc.refresh(); clock.frame(); return r; },
		redo() { pc.commitText(); const r = engine.redo(); pc.refresh(); clock.frame(); return r; },
		/** Number of undo steps; the notebook is back at its start afterwards. */
		steps() { let n = 0; while (engine.undo()) n++; return n; },
		find: (cls: string) => pageEl.findAll(cls),
		get lasso(): LassoManager { return (pc as unknown as { lassoManager: LassoManager }).lassoManager; },
		get strokes() { return page.strokes; },
		get tapes() { return page.tapes ?? []; },
		destroy: () => pc.destroy(),
	};
	return rig;
}

let serial = 0;
/** A pen stroke through points, ready to be put on a page. */
export function ink(points: XY[], over: Partial<Stroke> & { style?: Partial<StrokeStyle> } = {}): Stroke {
	const { style, ...rest } = over;
	return {
		id: `s${++serial}`,
		points: points.map(([x, y], i) => ({ x, y, pressure: 0.5, time: i })),
		...rest,
		style: { color: '#242424', width: 2, tool: 'pen', smoothing: 0, ...style },
	};
}

export function rectShape(x0: number, y0: number, x1: number, y1: number, over: Partial<Stroke> = {}): Stroke {
	return ink([[x0, y0], [x1, y1]], {
		shape: { type: 'rectangle', isClosed: true, handles: ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as XY[]).map(([x, y], i) => ({ id: `h_corner_${i}`, x, y, role: 'corner' })) },
		...over,
	} as never);
}

export function picture(x: number, y: number, width = 100, height = 80, over: Partial<PageImage> = {}): PageImage {
	return { id: `img${++serial}`, src: 'data:image/png;base64,AAAA', x, y, width, height, ...over } as PageImage;
}

/** True when `v` is within `tol` of `want`. */
export const near = (v: number, want: number, tol = 0.6) => Math.abs(v - want) <= tol;
