/**
 * Text boxes as a person uses them: the Text tool on a real page, typing in the real editor (a small
 * fake contenteditable), the format bar, and the pure parts (model, Markdown, layout, drawing, loading).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import type { Device, RigElement as RigEl, RigOptions, XY } from './helpers/page-rig';
import type { Align, NotebookPage, PageText, TextBlock, TextBoxStyle, TextRun } from '../src/types';
import type { MiniNode } from '../src/text/text-dom';
import type { Mark, Pos, Range } from '../src/text/text-model';
import type { Layout, Measure } from '../src/text/text-layout';
import { parseHtml, TNode } from './helpers/mini-dom';
import { Call, recordingContext } from './helpers/recording-context';

// The Obsidian mock has no sanitizeHTMLToDom: give the editor a fragment of fake elements instead.
// This must happen before anything loads the mock, so the sources are imported below.
type Load = (url: string, context: unknown, next: (url: string, context: unknown) => { source?: unknown }) => unknown;
const registerHooks = (nodeModule as unknown as { registerHooks?: (h: { load: Load }) => void }).registerHooks;
registerHooks?.({
	load(url, context, next) {
		const r = next(url, context);
		if (!url.split('?')[0]!.endsWith('tests/mocks/obsidian.ts')) return r;
		const code = typeof r.source === 'string' ? r.source : Buffer.from(r.source as Uint8Array).toString('utf8');
		return { ...r, source: code.replace(/throw new Error\((['"])sanitizeHTMLToDom[^)]*\)/, 'return globalThis.__htmlToDom(arguments[0])') };
	},
});
const { pageRig, dispatch, RigElement, ink, picture, near } = await import('./helpers/page-rig');
const dom = await import('../src/text/text-dom');
const model = await import('../src/text/text-model');
const { applyShortcuts, fromMarkdown, toMarkdown } = await import('../src/text/markdown');
const { hitTestBox, layoutText } = await import('../src/text/text-layout');
const { drawTextBox, drawTextLayer, textBoxBounds } = await import('../src/text/text-render');
const { defaultStyle, PRESETS } = await import('../src/text/presets');
const { CALLOUTS, withCallout } = await import('../src/text/callouts');
const { sanitizeText, sanitizeTexts } = await import('../src/text/text-sanitize');
const { panelPlacement, parseFontSize } = await import('../src/text/size-combo');
const { NotebookEngine } = await import('../src/engine/notebook-engine');
const { drawWholePage } = await import('../src/engine/page-thumbnail');
const { textEditorShortcut } = await import('../src/text/text-controller');

// ── a small contenteditable ──────────────────────────────────────────────

const G = globalThis as Record<string, unknown>;
G.HTMLElement = RigElement;
type FakeWindow = { now: number };
Date.now = () => 1_700_000_000_000 + ((G.window as FakeWindow | undefined)?.now ?? 0);

interface FakeDoc {
	defaultView: unknown;
	body: unknown;
	activeElement: RigEl | null;
	listeners: Map<string, ((e: unknown) => void)[]>;
	selection: { anchorNode: RigEl | null; anchorOffset: number; focusNode: RigEl | null; focusOffset: number; rangeCount: number; moved: boolean };
	addEventListener(t: string, f: (e: unknown) => void): void;
	removeEventListener(t: string, f: (e: unknown) => void): void;
	getSelection(): unknown;
}
let doc: FakeDoc;
function newDoc(): FakeDoc {
	const listeners: FakeDoc['listeners'] = new Map();
	const selection: FakeDoc['selection'] & { setBaseAndExtent(a: RigEl, ao: number, f: RigEl, fo: number): void } = {
		anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0, moved: false,
		setBaseAndExtent(a, ao, f, fo) {
			Object.assign(selection, { anchorNode: a, anchorOffset: ao, focusNode: f, focusOffset: fo, rangeCount: 1, moved: true });
		},
	};
	return {
		get defaultView() { return G.window; },
		get body() { return (G.document as { body: unknown }).body; },
		activeElement: null,
		listeners,
		selection,
		addEventListener: (t, f) => void listeners.set(t, [...(listeners.get(t) ?? []), f]),
		removeEventListener: (t, f) => void listeners.set(t, (listeners.get(t) ?? []).filter((x) => x !== f)),
		getSelection: () => selection,
	};
}

const isText = (e: RigEl) => e.tag === '#text';
Object.defineProperties(RigElement.prototype, {
	nodeType: { get(this: RigEl) { return isText(this) ? 3 : 1; } },
	nodeName: { get(this: RigEl) { return isText(this) ? '#text' : this.tag.toUpperCase(); } },
	childNodes: { get(this: RigEl) { return this.children; } },
	parentElement: { get(this: RigEl) { return this.parent; } },
	firstElementChild: { get(this: RigEl) { return (this.children as RigEl[]).find((c) => !isText(c)) ?? null; } },
	ownerDocument: { get() { return doc; } },
	hasAttribute: { value(this: RigEl, k: string) { return this.attrs.has(k); } },
	setAttr: { value(this: RigEl, k: string, v: string) { this.attrs.set(k, String(v)); if (k === 'title') this.title = v; } },
	setCssProps: { value(this: RigEl, p: Record<string, string>) { Object.assign(this.style, p); } },
	replaceChildren: { value(this: RigEl, ...from: RigEl[]) { this.empty(); from.forEach((f) => (f.children.slice() as RigEl[]).forEach((c) => this.appendChild(c))); } },
	focus: { value(this: RigEl) {
		const was = doc.activeElement;
		if (was === this) return;
		doc.activeElement = this;
		if (was) dispatch(was, 'blur');
		dispatch(this, 'focus');
	} },
	blur: { value(this: RigEl) { if (doc.activeElement === this) { doc.activeElement = null; dispatch(this, 'blur'); } } },
});

function toRig(n: TNode): RigEl {
	const e = new RigElement(n.nodeType === 3 ? '#text' : n.nodeName.toLowerCase());
	if (n.nodeType === 3) e.textContent = n.textContent ?? '';
	for (const [k, v] of Object.entries(n.attrs)) {
		e.attrs.set(k, v);
		if (k === 'class') v.split(' ').forEach((c) => e.classes.add(c));
		if (k.startsWith('data-')) e.dataset[k.slice(5)] = v;
	}
	n.childNodes.forEach((c) => e.appendChild(toRig(c)));
	return e;
}
G.__htmlToDom = (html: string) => toRig(parseHtml(html));

const mini = (e: RigEl) => e as unknown as MiniNode;

/** Text nodes and <br>s below `e`, in order. */
function leaves(e: RigEl): RigEl[] {
	return (e.children as RigEl[]).flatMap((c) => (isText(c) || c.tag === 'br' ? [c] : leaves(c)));
}
const leafLen = (l: RigEl) => (l.tag === 'br' ? 1 : l.textContent.length);

/** What a browser does with the DOM when characters of one block are deleted. */
function cut(block: RigEl, from: number, to: number): void {
	let at = 0;
	const all = leaves(block);
	const total = all.reduce((n, l) => n + leafLen(l), 0) - (all.at(-1)?.tag === 'br' ? 1 : 0);
	const end = Math.min(to, total);
	for (const l of all) {
		const len = leafLen(l);
		const a = Math.max(from, at) - at;
		const b = Math.min(end, at + len) - at;
		at += len;
		if (b <= a) continue;
		if (l.tag === 'br') l.remove();
		else l.textContent = l.textContent.slice(0, a) + l.textContent.slice(b);
	}
	if (leaves(block).every((l) => leafLen(l) === 0)) ((block.children[0] as RigEl | undefined) ?? block).appendChild(new RigElement('br'));
}

type Editing = ReturnType<typeof start>;

let last: { destroy(): void } | null = null;

/** A page with the Text tool. */
function start(o: RigOptions = {}) {
	// Only one box is open across all pages: close what an earlier test left open
	last?.destroy();
	doc = newDoc();
	const r = pageRig({ tool: 'text', ...o });
	last = r;
	(G.window as Record<string, unknown>).getComputedStyle = () => ({ getPropertyValue: () => '', fontFamily: 'sans-serif', direction: 'ltr', paddingLeft: '24px', paddingRight: '0px' });
	const editor = () => r.find('betternotebook-text-editor')[0] ?? null;
	const el = () => {
		const e = editor();
		assert.ok(e, 'no text box is open');
		return e;
	};
	/** Browsers report a changed selection after the event that changed it. */
	const settle = () => {
		if (!doc.selection.moved) return;
		doc.selection.moved = false;
		(doc.listeners.get('selectionchange') ?? []).slice().forEach((f) => f({}));
	};
	const blockEls = () => (el().children as RigEl[]).filter((c) => !c.attrs.has('data-bn-callout'));
	const range = (): { start: Pos; end: Pos } => {
		const s = doc.selection;
		const a = dom.posFromDom(mini(el()), mini(s.anchorNode!), s.anchorOffset);
		const b = dom.posFromDom(mini(el()), mini(s.focusNode!), s.focusOffset);
		return a.block > b.block || (a.block === b.block && a.offset > b.offset) ? { start: b, end: a } : { start: a, end: b };
	};
	const put = (p: Pos) => {
		const at = dom.domFromPos(mini(el()), p) as unknown as { node: RigEl; offset: number };
		Object.assign(doc.selection, { anchorNode: at.node, anchorOffset: at.offset, focusNode: at.node, focusOffset: at.offset, rangeCount: 1, moved: true });
	};
	const same = (x: Range) => x.start.block === x.end.block && x.start.offset === x.end.offset;
	const nativeDelete = (x: Range) => {
		const b = blockEls();
		if (x.start.block === x.end.block) cut(b[x.start.block]!, x.start.offset, x.end.offset);
		else {
			const [first, last] = [b[x.start.block]!, b[x.end.block]!];
			cut(first, x.start.offset, Infinity);
			cut(last, 0, x.end.offset);
			(last.children.slice() as RigEl[]).forEach((c) => first.appendChild(c));
			b.slice(x.start.block + 1, x.end.block + 1).forEach((e) => e.remove());
		}
		put(x.start);
	};
	const nativeInsert = (text: string) => {
		if (!same(range())) nativeDelete(range());
		const s = doc.selection;
		const node = s.anchorNode!;
		if (isText(node)) {
			node.textContent = node.textContent.slice(0, s.anchorOffset) + text + node.textContent.slice(s.anchorOffset);
			Object.assign(s, { anchorOffset: s.anchorOffset + text.length, focusOffset: s.anchorOffset + text.length, moved: true });
			return;
		}
		const t = new RigElement('#text');
		t.textContent = text;
		t.parent = node;
		const next = node.children[s.anchorOffset] as RigEl | undefined;
		node.children.splice(s.anchorOffset, 0, t);
		// The placeholder of an empty block goes when text is there
		const block = blockEls().find((x) => x.contains(node));
		if (next?.tag === 'br' && block && leaves(block).at(-1) === next && leaves(block).every((l) => l === next || l === t)) next.remove();
		Object.assign(s, { anchorNode: t, anchorOffset: text.length, focusNode: t, focusOffset: text.length, moved: true });
	};
	/** beforeinput, the browser's own change unless it was prevented, input. */
	const input = (inputType: string, data: string | null, native: () => void, more: Record<string, unknown> = {}) => {
		const e = dispatch(el(), 'beforeinput', { inputType, data, isComposing: false, ...more });
		if (!e.defaultPrevented) {
			native();
			dispatch(el(), 'input', { inputType, data, isComposing: false, ...more });
		}
		settle();
		return e;
	};
	const clip = (type: string, data: Record<string, string>) => {
		const out: Record<string, string> = {};
		const e = dispatch(el(), type, { clipboardData: { getData: (k: string) => data[k] ?? '', setData: (k: string, v: string) => (out[k] = v) } });
		settle();
		return { e, out };
	};
	const barButton = (label: string): RigEl => {
		const b = r.find('betternotebook-text-bar-btn').find((x) => (x.attrs.get('aria-label') ?? '').startsWith(label));
		assert.ok(b, `no button "${label}" in the bar`);
		return b;
	};
	const inPanel = (label: string): RigEl => {
		const p = r.find('betternotebook-text-panel')[0];
		assert.ok(p, 'no panel is open');
		const hits = [...p.findAll('betternotebook-text-panel-item'), ...p.findAll('betternotebook-text-preset'), ...p.findAll('betternotebook-text-swatch')];
		const b = hits.find((x) => x.textContent === label || x.attrs.get('aria-label') === label || x.attrs.get('title') === label);
		assert.ok(b, `no "${label}" in the panel`);
		return b;
	};
	const press = (e: RigEl) => {
		dispatch(e, 'pointerdown');
		r.click(e);
		settle();
	};
	const t = {
		r, editor, el, settle, press, barButton, inPanel, range,
		get texts(): PageText[] { return r.page.texts ?? []; },
		get box(): PageText { assert.equal(t.texts.length, 1, 'exactly one box expected'); return t.texts[0]!; },
		get open() { return editor() !== null; },
		tap(at: XY, device: Device = 'pen') { r.tap(at, { device }); if (editor()) settle(); return t; },
		/** Types like a keyboard: one character after the other. */
		type(s: string) {
			for (const ch of Array.from(s)) {
				if (ch === '\n') t.enter();
				else input('insertText', ch, () => nativeInsert(ch));
			}
			return t;
		},
		enter() { input('insertParagraph', null, () => assert.fail('Enter is handled by the editor')); return t; },
		softBreak() { input('insertLineBreak', null, () => assert.fail('Shift+Enter is handled by the editor')); return t; },
		backspace(n = 1) {
			for (let i = 0; i < n; i++) {
				input('deleteContentBackward', null, () => {
					const x = range();
					if (!same(x)) return nativeDelete(x);
					if (x.start.offset === 0) return assert.fail('Backspace at a block start is handled by the editor');
					const text = leaves(blockEls()[x.start.block]!).map((l) => (l.tag === 'br' ? '\n' : l.textContent)).join('');
					const size = Array.from(text.slice(0, x.start.offset)).at(-1)!.length;
					nativeDelete({ start: { block: x.start.block, offset: x.start.offset - size }, end: x.start });
				});
			}
			return t;
		},
		del() {
			input('deleteContentForward', null, () => {
				const x = range();
				nativeDelete(same(x) ? { start: x.start, end: { ...x.start, offset: x.start.offset + 1 } } : x);
			});
			return t;
		},
		key(key: string, mods: Record<string, boolean> = {}) { const e = dispatch(el(), 'keydown', { key, isComposing: false, ...mods }); settle(); return e; },
		select(b0: number, o0: number, b1 = b0, o1 = o0) {
			const a = dom.domFromPos(mini(el()), { block: b0, offset: o0 }) as unknown as { node: RigEl; offset: number };
			const f = dom.domFromPos(mini(el()), { block: b1, offset: o1 }) as unknown as { node: RigEl; offset: number };
			Object.assign(doc.selection, { anchorNode: a.node, anchorOffset: a.offset, focusNode: f.node, focusOffset: f.offset, rangeCount: 1, moved: true });
			settle();
			return t;
		},
		all() { const last = blockEls().length - 1; return t.select(0, 0, last, 1e6); },
		paste(text: string, html = '') { return clip('paste', { 'text/plain': text, 'text/html': html }).e; },
		copy() { return clip('copy', {}).out['text/plain']; },
		cut() { return clip('cut', {}).out['text/plain']; },
		/** An input method (Japanese, or an Android keyboard): the text appears while it is composed. */
		compose(text: string, end: { data?: string } = {}) {
			dispatch(el(), 'compositionstart');
			input('insertCompositionText', text, () => nativeInsert(text), { isComposing: true });
			dispatch(el(), 'compositionend', { data: end.data ?? text });
			r.win.wait(5);
			settle();
			return t;
		},
		/** A button of the bar. */
		bar(label: string) { press(barButton(label)); return t; },
		/** An entry of a bar panel; opens the panel first. */
		pick(button: string, entry: string) {
			if (!r.find('betternotebook-text-panel').length) press(barButton(button));
			press(inPanel(entry));
			return t;
		},
		closePanels() { const p = r.find('betternotebook-text-panel')[0]; if (p) press(barButton('Design')); return t; },
		font(id: string) { const s = r.find('betternotebook-text-font')[0]!; s.value = id; dispatch(s, 'change'); settle(); return t; },
		get size() { return r.find('betternotebook-text-size')[0]!; },
		setSize(v: string) { t.size.focus(); t.size.value = v; dispatch(t.size, 'keydown', { key: 'Enter' }); settle(); return t; },
		esc() { t.key('Escape'); return t; },
		/** What the editor holds right now, as the page would save it. */
		now(): TextBlock[] { r.pc.syncTextForSave(); return t.box.blocks; },
		css: (k: string) => el().style[k],
		/** Drags a handle of the open box. */
		handle(cls: string, points: XY[], p: { id?: number; device?: Device; button?: number } = {}) {
			r.drag(points, { on: r.find(cls)[0]!, device: 'mouse', ...p });
			return t;
		},
		/** Text drawn on the page since the last call. */
		drawn(): string[] {
			r.win.frame();
			const out = r.canvas.calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
			r.canvas.calls.length = 0;
			return out;
		},
	};
	return t;
}

// ── shared building blocks ───────────────────────────────────────────────

const run = (text: string, m: Mark = {}): TextRun => ({ text, ...m });
const p = (...runs: (string | TextRun)[]): TextBlock => ({ type: 'p', runs: runs.map((x) => (typeof x === 'string' ? run(x) : x)) });
const h = (level: 1 | 2 | 3, text: string): TextBlock => ({ type: 'h', level, runs: [run(text)] });
const li = (list: 'bullet' | 'number' | 'check', text: string, indent: 0 | 1 | 2 = 0): TextBlock => ({ type: 'li', list, indent, runs: [run(text)] });
const plain = (blocks: TextBlock[]) => blocks.map(model.blockText);
const at = (b0: number, o0: number, b1 = b0, o1 = o0): Range => ({ start: { block: b0, offset: o0 }, end: { block: b1, offset: o1 } });

let serial = 0;
const makeBox = (blocks: TextBlock[] | string, over: Partial<PageText> = {}): PageText => ({
	id: `box${++serial}`, x: 100, y: 100, width: 200, blocks: typeof blocks === 'string' ? [p(blocks)] : blocks,
	fontFamily: 'default', fontSize: 12, color: '#1f2937', style: defaultStyle(), ...over,
});
const withBoxes = (...texts: PageText[]): RigOptions => ({ page: { texts } as Partial<NotebookPage> });
/** 10 px per character at 16 px, growing with the font size. */
const measure: Measure = (text, font) => text.length * 0.625 * Number(/([\d.]+)px/.exec(font)![1]);
const lay = (blocks: TextBlock[] | string, over: Partial<PageText> = {}): Layout => layoutText(makeBox(blocks, { style: { ...defaultStyle(), padding: 0 }, ...over }), measure, 'Body');
const lineTexts = (l: Layout) => l.lines.map((x) => x.runs.map((q) => q.text).join(''));

const NEEDS_HOOKS = registerHooks ? {} : { skip: 'needs node 22.15 or later' };
/** A test that opens the editor. */
const ui = (name: string, fn: () => void, o: { todo?: string } = {}) => it(name, { ...NEEDS_HOOKS, ...o }, fn);

describe('Text tool: making a box', () => {
	for (const device of ['pen', 'touch', 'mouse'] as const) {
		ui(`a tap with the ${device} makes a box there; typing and Esc leave one undo step`, () => {
			const t = start();
			t.tap([100, 200], device).type('Hello').esc();
			assert.deepEqual([t.box.x, t.box.y], [100, 200]);
			assert.deepEqual(plain(t.box.blocks), ['Hello']);
			assert.equal(t.open, false);
			t.r.undo();
			assert.equal(t.texts.length, 0);
			t.r.redo();
			assert.deepEqual(plain(t.box.blocks), ['Hello']);
			assert.equal(t.r.steps(), 1);
		});
	}
	ui('the right mouse button makes no box', () => {
		const t = start();
		t.r.tap([100, 200], { device: 'mouse', button: 2, buttons: 2 });
		assert.equal(t.open, false);
		assert.equal(t.texts.length, 0);
	});
	ui('dragging to the right sets the width and shows a guide meanwhile', () => {
		const t = start();
		t.r.down([100, 200], { device: 'mouse' });
		t.r.move([330, 260], { device: 'mouse' });
		const guide = t.r.find('betternotebook-text-guide')[0]!;
		assert.equal(guide.style['--bn-text-width'], '230px');
		t.r.up([350, 260], { device: 'mouse' });
		assert.equal(t.box.width, 250);
		assert.equal(t.box.y, 200, 'the box starts where the press began');
		assert.equal(t.r.find('betternotebook-text-guide').length, 0);
	});
	ui('dragging back to the start takes the guide away and gives the normal width', () => {
		const t = start();
		t.r.down([300, 200], { device: 'mouse' });
		t.r.move([400, 200], { device: 'mouse' });
		t.r.move([200, 200], { device: 'mouse' });
		assert.equal(t.r.find('betternotebook-text-guide').length, 0);
		t.r.up([200, 200], { device: 'mouse' });
		assert.deepEqual([t.box.x, t.box.width], [300, 454], 'up to 40 px before the right edge of the A4 page');
	});
	ui('a tap close to the right edge still gives a box wide enough to type in', () => {
		const t = start();
		t.tap([760, 200]);
		assert.equal(t.box.width, 120);
	});
	ui('a cancelled press makes no box and leaves no guide', () => {
		const t = start();
		t.r.down([100, 200]);
		t.r.move([300, 200]);
		t.r.cancel([300, 200]);
		assert.equal(t.open, false);
		assert.equal(t.r.find('betternotebook-text-guide').length, 0);
		assert.equal(t.r.steps(), 0);
	});
	ui('a pinch with two fingers makes no box', () => {
		const t = start();
		t.r.down([100, 200], { device: 'touch', id: 1 });
		t.r.down([300, 400], { device: 'touch', id: 2 });
		t.r.pc.cancelCurrentStroke(); // what the zoom controller does when a pinch starts
		t.r.move([90, 190], { device: 'touch', id: 1 });
		t.r.up([90, 190], { device: 'touch', id: 1 });
		t.r.up([310, 410], { device: 'touch', id: 2 });
		assert.equal(t.texts.length, 0);
	});
	ui('with "stylus only" a finger makes no box, the pen does', () => {
		const t = start({ stylusOnly: true });
		t.tap([100, 200], 'touch');
		assert.equal(t.texts.length, 0);
		t.tap([100, 200], 'pen');
		assert.equal(t.open, true);
	});
	ui('with "stylus only" a finger still opens a box that is there', () => {
		const t = start({ stylusOnly: true, ...withBoxes(makeBox('Task')) });
		t.tap([110, 110], 'touch').type('!').esc();
		assert.deepEqual(plain(t.box.blocks), ['Task!']);
	});
	ui('a box left empty is gone and leaves nothing to undo', () => {
		const t = start();
		t.tap([100, 200]).esc();
		assert.deepEqual(t.texts, []);
		assert.equal(t.r.steps(), 0);
	});
	ui('text typed and deleted again also leaves nothing', () => {
		const t = start();
		t.tap([100, 200]).type('ab').backspace(2).esc();
		assert.deepEqual(t.texts, []);
		assert.equal(t.r.steps(), 0);
	});
	ui('a new box uses font, size and design from the options, with the text colour of the design', () => {
		const t = start({ events: { getTextDefaults: () => ({ font: 'times', size: 20, preset: 'warning' }) } });
		t.tap([100, 200]).type('x').esc();
		assert.deepEqual([t.box.fontFamily, t.box.fontSize, t.box.color, t.box.style.preset], ['times', 20, '#9b1c1c', 'warning']);
	});
	ui('a plain box takes the pen colour', () => {
		const t = start({ style: { color: '#d92525' } });
		t.tap([100, 200]).type('x').esc();
		assert.equal(t.box.color, '#d92525');
	});
	ui('a new quote box is typed in italics', () => {
		const t = start({ events: { getTextDefaults: () => ({ font: 'default', size: 12, preset: 'quote' }) } });
		t.tap([100, 200]).type('To be').esc();
		assert.deepEqual(t.box.blocks, [p(run('To be', { italic: true }))]);
	});
	ui('zoomed out or in, the box lands under the pointer and its text size stays the same', () => {
		for (const zoom of [0.5, 2]) {
			const t = start({ zoom });
			const rect = t.r.canvas.getBoundingClientRect() as unknown as { width: number };
			const k = rect.width / 794;
			t.tap([200 * k, 300 * k]).type('x').esc();
			assert.ok(near(t.box.x, 200) && near(t.box.y, 300), `${zoom}: ${t.box.x}, ${t.box.y}`);
			assert.equal(t.box.fontSize, 12);
		}
	});
});

describe('Text tool: opening, switching, leaving', () => {
	ui('a tap on a box opens it with the caret at the end instead of making a new one', () => {
		const t = start(withBoxes(makeBox('Task')));
		t.tap([110, 110]).type(' 1').esc();
		assert.deepEqual(plain(t.box.blocks), ['Task 1']);
		assert.equal(t.r.steps(), 1);
	});
	ui('opening and closing a box without a change is no undo step and needs no save', () => {
		const box = makeBox('Task');
		const t = start(withBoxes(box));
		const saves = t.r.log.changed;
		t.tap([110, 110]).esc();
		assert.equal(t.box, box, 'the same object');
		assert.equal(t.r.log.changed, saves);
		assert.equal(t.r.steps(), 0);
	});
	ui('editing never changes the object the undo history holds', () => {
		const box = makeBox('Task');
		const copy = structuredClone(box);
		const t = start(withBoxes(box));
		t.tap([110, 110]).all().bar('Bold').type('New').esc();
		assert.deepEqual(box, copy);
		t.r.undo();
		assert.deepEqual(t.box, copy);
	});
	ui('a tap on empty paper ends editing and does not make another box', () => {
		const t = start();
		t.tap([100, 200]).type('A');
		t.tap([400, 700]);
		assert.equal(t.open, false);
		assert.deepEqual(plain(t.box.blocks), ['A']);
	});
	ui('a tap on another box saves the first and opens the second; each is one step', () => {
		const t = start(withBoxes(makeBox('one'), makeBox('two', { y: 400 })));
		t.tap([110, 110]).type('1');
		t.tap([110, 410]).type('2').esc();
		assert.deepEqual(t.texts.map((b) => plain(b.blocks)[0]), ['one1', 'two2']);
		assert.equal(t.r.steps(), 2);
	});
	ui('a finger that scrolls keeps the box open; a finger tap beside it closes it', () => {
		const t = start();
		t.tap([100, 200]).type('A');
		t.r.drag([[400, 700], [400, 600]], { device: 'touch' });
		assert.equal(t.open, true);
		t.tap([400, 700], 'touch');
		assert.equal(t.open, false);
	});
	ui('a finger that scrolls across a box does not open it', () => {
		const t = start(withBoxes(makeBox('Task')));
		t.r.drag([[110, 110], [110, 60]], { device: 'touch' });
		assert.equal(t.open, false);
	});
	for (const tool of ['pen', 'highlighter', 'eraser', 'lasso'] as const) {
		ui(`switching to the ${tool} keeps the typed text and closes the box with its bar`, () => {
			const t = start();
			t.tap([100, 200]).type('kept');
			t.r.tool(tool);
			assert.equal(t.open, false);
			assert.equal(t.r.find('betternotebook-text-bar').length, 0);
			assert.equal(t.r.find('betternotebook-rotate-handle').length, 0);
			assert.deepEqual(plain(t.box.blocks), ['kept']);
			assert.equal(t.r.steps(), 1);
		});
	}
	ui('undo of the notebook while typing takes the whole new box away; redo brings it back', () => {
		const t = start();
		t.tap([100, 200]).type('abc');
		t.r.undo();
		assert.deepEqual([t.open, t.texts.length], [false, 0]);
		t.r.redo();
		assert.deepEqual(plain(t.box.blocks), ['abc']);
	});
	ui('emptying a box deletes it in one step; undo brings it back as it was', () => {
		const box = makeBox('Task', { rotation: 0.3, layer: 'front' });
		const t = start(withBoxes(box));
		t.tap([190, 112]).all().backspace().esc();
		assert.deepEqual(t.texts, []);
		t.r.undo();
		assert.deepEqual(t.box, box);
	});
	ui('removing the page while a box is open keeps its text in the notebook', () => {
		const t = start();
		t.tap([100, 200]).type('kept');
		t.r.destroy();
		assert.deepEqual(plain(t.texts[0]!.blocks), ['kept']);
		assert.equal(t.r.win.listenerCount(), 0);
	});
	ui('of two overlapping boxes the one in front of the ink opens', () => {
		const t = start(withBoxes(makeBox('front', { layer: 'front' }), makeBox('back')));
		t.tap([110, 110]).type('!').esc();
		assert.deepEqual(t.texts.map((b) => plain(b.blocks)[0]), ['front!', 'back']);
	});
	ui('a turned box is hit where it is drawn, not where it would lie unturned', () => {
		// 200 wide, about 30 high, turned upright: it covers x 185..215 around its centre
		const box = makeBox('Task', { rotation: Math.PI / 2 });
		const t = start(withBoxes(box));
		t.tap([200, 190]);
		assert.equal(t.texts.length, 1);
		assert.equal(t.open, true);
		t.esc();
		t.tap([110, 110]);
		assert.equal(t.texts.length, 2, 'the empty corner of the unturned box is paper');
	});
	ui('only one box is open at a time and its text leaves the canvas meanwhile', () => {
		const t = start(withBoxes(makeBox('one'), makeBox('two', { y: 400 })));
		t.drawn();
		t.tap([110, 110]);
		assert.deepEqual(t.drawn(), ['two'], 'the editor shows the open box');
		t.esc();
		assert.deepEqual(t.drawn(), ['one', 'two']);
	});
	ui('a strip of study tape covers a box: a tap on it opens nothing and makes nothing', () => {
		const strip = { id: 'tape1', points: [{ x: 90, y: 115, pressure: 0.5, time: 0 }, { x: 320, y: 115, pressure: 0.5, time: 1 }], width: 60, color: '#FDE9A9', strokes: [] };
		const t = start({ page: { texts: [makeBox('answer')], tapes: [strip] } as Partial<NotebookPage> });
		t.r.down([150, 115], { device: 'mouse' });
		assert.equal(t.open, false);
		t.r.up([150, 115], { device: 'mouse' });
		assert.equal(t.texts.length, 1);
	});
	ui('a palette colour colours the selected text while a box is open, and nothing otherwise', () => {
		const t = start(withBoxes(makeBox('red word')));
		assert.equal(t.r.pc.applyTextColor('#d92525'), false);
		t.tap([110, 110]).select(0, 0, 0, 3);
		assert.equal(t.r.pc.applyTextColor('#d92525'), true);
		assert.deepEqual(t.now(), [p(run('red', { color: '#d92525' }), ' word')]);
	});
});

describe('text boxes and the other tools', () => {
	it('the pen writes over a box without moving or opening it', () => {
		const box = makeBox('Task');
		const r = pageRig({ page: { texts: [box] } as Partial<NotebookPage> });
		r.drag([[110, 110], [180, 115]]);
		assert.equal(r.strokes.length, 1);
		assert.equal(r.page.texts![0], box);
	});
	for (const eraserMode of ['precision', 'stroke'] as const) {
		it(`the eraser (${eraserMode}) takes the ink on a box but never the box`, () => {
			const box = makeBox('Task');
			const r = pageRig({ tool: 'eraser', style: { eraserMode }, page: { texts: [box], strokes: [ink([[110, 110], [130, 110]])] } as Partial<NotebookPage> });
			r.drag([[100, 110], [150, 110]]);
			assert.equal(r.strokes.length, 0);
			assert.deepEqual(r.page.texts, [box]);
		});
	}
	it('a tap with the lasso selects a box; dragging moves it in one step without touching its text', () => {
		const box = makeBox('Task');
		const r = pageRig({ tool: 'lasso', page: { texts: [box] } as Partial<NotebookPage> });
		r.tap([110, 110]);
		assert.equal(r.lasso.getActiveSelection()?.texts.length, 1);
		r.drag([[150, 110], [190, 160]]);
		const moved = r.page.texts![0]!;
		assert.deepEqual([moved.x, moved.y, moved.width], [140, 150, 200]);
		assert.equal(moved.blocks, box.blocks);
		assert.deepEqual([box.x, box.y], [100, 100], 'the history keeps the original');
		assert.equal(r.steps(), 1);
	});
	it('lasso delete takes the box and undo restores its place among the others', () => {
		const boxes = [makeBox('a'), makeBox('b', { y: 300 }), makeBox('c', { y: 500 })];
		const r = pageRig({ tool: 'lasso', page: { texts: boxes.slice() } as Partial<NotebookPage> });
		r.tap([110, 310]);
		r.click(r.find('is-danger')[0]!);
		assert.deepEqual(r.page.texts, [boxes[0], boxes[2]]);
		r.undo();
		assert.deepEqual(r.page.texts, boxes);
	});
	it('a lasso drag that is interrupted leaves one step at most and a usable box', () => {
		const r = pageRig({ tool: 'lasso', page: { texts: [makeBox('Task')] } as Partial<NotebookPage> });
		r.tap([110, 110]);
		r.down([150, 110]);
		r.move([190, 160]);
		r.cancel([190, 160]);
		r.tool('pen');
		assert.ok(r.steps() <= 1);
		assert.deepEqual([r.page.texts![0]!.x, r.page.texts![0]!.y], [100, 100], 'undo leads back to the start');
	});
	it('a locked box stays where it is when everything around it is moved', () => {
		const locked = makeBox('fixed', { isLocked: true });
		const r = pageRig({ tool: 'lasso', style: { lassoMode: 'rectangle' }, page: { texts: [locked], strokes: [ink([[120, 150], [160, 150]])] } as Partial<NotebookPage> });
		r.drag([[50, 50], [400, 300]]);
		r.drag([[140, 150], [240, 250]]);
		assert.equal(r.strokes[0]!.points[0]!.x, 220);
		assert.equal(r.page.texts![0], locked);
	});
	it('a picture behind lets the Text tool through to the box on it', NEEDS_HOOKS, () => {
		const t = start({ page: { images: [picture(80, 80, 300, 200)], texts: [makeBox('label')] } as Partial<NotebookPage> });
		t.r.tap([110, 110], { device: 'mouse', on: t.r.canvas });
		t.settle();
		assert.equal(t.open, true);
		assert.equal(t.r.page.images[0]!.x, 80);
	});
});

describe('text boxes: the frame of an open box', () => {
	const MOVE = 'betternotebook-text-move';
	const WIDTH = 'betternotebook-text-width-handle';
	const ROTATE = 'betternotebook-rotate-handle';
	const opened = (over: Partial<PageText> = {}, blocks: TextBlock[] | string = 'Task') => {
		const t = start(withBoxes(makeBox(blocks, over)));
		const b = t.box;
		t.tap([b.x + b.width / 2, b.y + 14]);
		assert.equal(t.open, true);
		return t;
	};
	ui('dragging the top edge moves the box as one step, text typed before it is another', () => {
		const t = opened();
		t.type('!').handle(MOVE, [[200, 100], [250, 130]]);
		assert.deepEqual([t.box.x, t.box.y], [150, 130]);
		assert.equal(t.open, true, 'one goes on typing');
		t.type('?').esc();
		assert.deepEqual(plain(t.box.blocks), ['Task!?']);
		assert.equal(t.r.steps(), 3);
	});
	ui('the editor follows the pointer while the box is dragged', () => {
		const t = opened();
		const el = t.r.find(MOVE)[0]!;
		t.r.down([200, 100], { on: el, device: 'mouse' });
		t.r.move([240, 90], { on: el, device: 'mouse' });
		assert.deepEqual([t.css('--bn-text-x'), t.css('--bn-text-y')], ['140px', '90px']);
		assert.equal(t.box.x, 100, 'not recorded yet');
	});
	ui('a cancelled drag puts the box back and is no step', () => {
		const t = opened();
		const el = t.r.find(MOVE)[0]!;
		t.r.down([200, 100], { on: el, device: 'touch' });
		t.r.move([260, 160], { on: el, device: 'touch' });
		t.r.cancel([260, 160], { on: el, device: 'touch' });
		assert.equal(t.css('--bn-text-x'), '100px');
		t.esc();
		assert.equal(t.box.x, 100);
		assert.equal(t.r.steps(), 0);
	});
	ui('a press on the edge that shakes by a pixel is no move', () => {
		const t = opened();
		t.handle(MOVE, [[200, 100], [201, 101]]).esc();
		assert.equal(t.box.x, 100);
		assert.equal(t.r.steps(), 0);
	});
	ui('Esc in the middle of a drag ends it: moving on does nothing', () => {
		const t = opened();
		const el = t.r.find(MOVE)[0]!;
		const listening = t.r.win.listenerCount();
		t.r.down([200, 100], { on: el, device: 'mouse' });
		t.r.move([250, 100], { on: el, device: 'mouse' });
		t.esc();
		assert.ok(t.r.win.listenerCount() <= listening, 'nothing of the drag is left in the window');
		t.r.move([400, 400], { on: el, device: 'mouse' });
		t.r.up([400, 400], { on: el, device: 'mouse' });
		assert.deepEqual([t.box.x, t.box.y], [100, 100]);
		assert.equal(t.r.steps(), 0);
	});
	ui('a second finger does not take over the drag', () => {
		const t = opened();
		const el = t.r.find(MOVE)[0]!;
		t.r.down([200, 100], { on: el, device: 'touch', id: 1 });
		t.r.move([220, 100], { on: el, device: 'touch', id: 1 });
		dispatch(t.r.canvas, 'pointermove', { pointerId: 9, pointerType: 'touch', clientX: 700, clientY: 900 });
		t.r.up([220, 100], { on: el, device: 'touch', id: 1 });
		assert.equal(t.box.x, 120);
	});
	ui('the right mouse button drags nothing', () => {
		const t = opened();
		t.handle(MOVE, [[200, 100], [300, 300]], { button: 2 }).esc();
		assert.equal(t.box.x, 100);
	});
	ui('the right edge makes the box narrower, the text wraps again and keeps its size', () => {
		const t = opened({ width: 400 }, 'one two three four');
		t.handle(WIDTH, [[500, 110], [160, 110]]);
		t.drawn();
		t.esc();
		assert.equal(t.box.width, 60);
		assert.equal(t.box.fontSize, 12);
		assert.deepEqual(t.drawn(), ['one two', 'three', 'four']);
	});
	ui('the box cannot be made narrower than 40 px', () => {
		const t = opened();
		t.handle(WIDTH, [[300, 110], [0, 110]]).esc();
		assert.deepEqual([t.box.x, t.box.width], [100, 40]);
	});
	ui('the width of an upright box changes along the box, and its left edge stays put', () => {
		const t = opened({ rotation: Math.PI / 2 });
		// Upright, the box's own left edge is the top: half a width above the centre
		const [x0, y0] = [t.box.x + t.box.width / 2, t.box.y - t.box.width / 2];
		t.handle(WIDTH, [[200, 210], [200, 270]]).esc();
		assert.equal(t.box.width, 260);
		assert.ok(near(t.box.x + t.box.width / 2, x0) && near(t.box.y - t.box.width / 2, y0), `${t.box.x}, ${t.box.y}`);
	});
	ui('the round button turns the box, snapping to a right angle, in one step', () => {
		const t = opened();
		const btn = t.r.find(ROTATE)[0]!;
		const [x, y] = [parseFloat(btn.style.left!), parseFloat(btn.style.top!)];
		const c = { x: 200, y: 115 };
		t.handle(ROTATE, [[x, y], [c.x + (c.y - y), c.y + 2]]).esc();
		assert.ok(near(t.box.rotation!, Math.PI / 2, 1e-9), String(t.box.rotation));
		assert.equal(t.r.steps(), 1);
	});
	ui('turning back to upright leaves no rotation behind', () => {
		const t = opened({ rotation: Math.PI / 2 });
		const btn = t.r.find(ROTATE)[0]!;
		const [x, y] = [parseFloat(btn.style.left!), parseFloat(btn.style.top!)];
		assert.ok(x > 210, 'the button turned with the box');
		t.handle(ROTATE, [[x, y], [200, 115 - (x - 200)]]).esc();
		assert.equal('rotation' in t.box, false);
	});
	ui('a tap on the round button is no step', () => {
		const t = opened();
		t.r.tap([200, 70], { on: t.r.find(ROTATE)[0]!, device: 'touch' });
		t.esc();
		assert.equal(t.r.steps(), 0);
	});
	ui('moving a new box that is still empty leaves nothing behind when it is given up', () => {
		const t = start();
		t.tap([100, 200]).handle(MOVE, [[200, 200], [300, 300]]);
		assert.equal(t.box.x, 200);
		t.esc();
		assert.deepEqual(t.texts, []);
		assert.equal(t.r.steps(), 0);
	});
});

describe('format bar: the selected text', () => {
	const opened = (blocks: TextBlock[] | string, over: Partial<PageText> = {}) => start(withBoxes(makeBox(blocks, { width: 500, ...over }))).tap([110, 110]);

	for (const [label, mark] of [['Bold', 'bold'], ['Italic', 'italic'], ['Underline', 'underline'], ['Strikethrough', 'strike']] as const) {
		ui(`${label} formats only the selected letters, a second press takes it off again`, () => {
			const t = opened('one two');
			t.select(0, 4, 0, 7).bar(label);
			assert.deepEqual(t.now(), [p('one ', run('two', { [mark]: true }))]);
			assert.equal(t.barButton(label).hasClass('is-active'), true);
			t.bar(label);
			assert.deepEqual(t.now(), [p('one two')]);
			assert.equal(t.barButton(label).hasClass('is-active'), false);
		});
	}
	ui('the selection stays after a format, so formats can be combined', () => {
		const t = opened('one two');
		t.select(0, 0, 0, 3).bar('Bold').bar('Underline').pick('Text color', '#d92525');
		assert.deepEqual(t.now(), [p(run('one', { bold: true, underline: true, color: '#d92525' }), ' two')]);
	});
	ui('a selection dragged from right to left is formatted the same', () => {
		const t = opened('one two');
		t.select(0, 7, 0, 4).bar('Italic');
		assert.deepEqual(t.now(), [p('one ', run('two', { italic: true }))]);
	});
	ui('a format over several paragraphs reaches from the first to the last selected letter', () => {
		const t = opened([p('abc'), li('bullet', 'def'), p('ghi')]);
		t.select(0, 1, 2, 2).bar('Bold');
		const b = { bold: true } as const;
		assert.deepEqual(t.now().map((x) => x.runs), [[run('a'), run('bc', b)], [run('def', b)], [run('gh', b), run('i')]]);
	});
	ui('with nothing selected a format applies to what is typed next', () => {
		const t = opened('a');
		t.bar('Bold').type('b').bar('Bold').type('c');
		assert.deepEqual(t.now(), [p('a', run('b', { bold: true }), 'c')]);
	});
	ui('a format chosen at the caret is forgotten when the caret moves away', () => {
		const t = opened('abcd');
		t.bar('Bold').select(0, 2).type('x');
		assert.deepEqual(t.now(), [p('abxcd')]);
	});
	ui('a font for some words; the box font again leaves no mark behind', () => {
		const t = opened('one two');
		t.select(0, 0, 0, 3).font('courier');
		assert.deepEqual(t.now(), [p(run('one', { font: 'courier' }), ' two')]);
		t.select(0, 0, 0, 3).font('default');
		assert.deepEqual(t.now(), [p('one two')]);
	});
	for (const [typed, size] of [['18', 18], ['13,5', 13.5], ['9.3', 9.5], ['9999', 400], ['0.2', 1]] as const) {
		ui(`size "${typed}" makes the selection ${size} pt`, () => {
			const t = opened('one two');
			t.select(0, 0, 0, 3).setSize(typed);
			assert.deepEqual(t.now(), [p(run('one', { size }), ' two')]);
		});
	}
	for (const bad of ['', 'abc', '-4', '0', 'NaN', 'Infinity', '1e999']) {
		ui(`"${bad}" is no size: the field shows the old one and the text stays`, () => {
			const t = opened('one two');
			t.select(0, 0, 0, 3).setSize(bad);
			assert.deepEqual(t.now(), [p('one two')]);
			assert.equal(t.size.value, '12');
		});
	}
	ui('the size of the box is no mark: later text keeps following the box', () => {
		const t = opened([p(run('one', { size: 30 }))]);
		t.all().setSize('12');
		assert.deepEqual(t.now(), [p('one')]);
	});
	ui('a size picked from the list applies once and closes the list', () => {
		const t = opened('one');
		t.all();
		t.press(t.r.find('betternotebook-size-combo-toggle')[0]!);
		const item = t.r.find('betternotebook-size-list-item').find((x) => x.textContent === '24')!;
		t.press(item);
		assert.equal(t.r.find('betternotebook-size-list').length, 0);
		assert.deepEqual(t.now(), [p(run('one', { size: 24 }))]);
		t.esc();
		assert.equal(t.r.steps(), 1);
	});
	ui('Esc closes the open size list first, the box stays open', () => {
		const t = opened('one');
		t.press(t.r.find('betternotebook-size-combo-toggle')[0]!);
		t.key('Escape');
		assert.equal(t.r.find('betternotebook-size-list').length, 0);
		assert.equal(t.open, true);
		t.esc();
		assert.equal(t.open, false);
	});
	ui('text colour: a swatch colours, "Box color" clears it again', () => {
		const t = opened('one');
		t.all().pick('Text color', '#1a56db');
		assert.deepEqual(t.now(), [p(run('one', { color: '#1a56db' }))]);
		t.pick('Text color', 'Box color');
		assert.deepEqual(t.now(), [p('one')]);
	});
	ui('highlight: a swatch marks, "No highlight" clears it and keeps the text colour', () => {
		const t = opened([p(run('one', { color: '#d92525' }))]);
		t.all().pick('Highlight', '#1a56db');
		assert.deepEqual(t.now(), [p(run('one', { color: '#d92525', highlight: '#1a56db' }))]);
		t.pick('Highlight', 'No highlight');
		assert.deepEqual(t.now(), [p(run('one', { color: '#d92525' }))]);
	});
	ui('the bar shows font and size at the caret, and empty fields for a mixed selection', () => {
		const t = opened([p(run('big', { size: 30, font: 'times' }), run('small'))]);
		const font = t.r.find('betternotebook-text-font')[0]!;
		t.select(0, 2);
		assert.deepEqual([font.value, t.size.value], ['times', '30']);
		t.select(0, 6);
		assert.deepEqual([font.value, t.size.value], ['default', '12']);
		t.all();
		assert.deepEqual([font.value, t.size.value], ['', '']);
	});
	ui('a half bold selection does not show as bold', () => {
		const t = opened([p(run('a', { bold: true }), 'b')]);
		t.all();
		assert.equal(t.barButton('Bold').hasClass('is-active'), false);
		t.bar('Bold');
		assert.deepEqual(t.now(), [p(run('ab', { bold: true }))], 'the press makes all of it bold');
	});
});

describe('format bar: paragraphs', () => {
	const opened = (blocks: TextBlock[]) => start(withBoxes(makeBox(blocks, { width: 500 }))).tap([110, 110]);
	const kinds: [string, TextBlock][] = [
		['Heading 1', h(1, 'one')], ['Heading 2', h(2, 'one')], ['Heading 3', h(3, 'one')],
		['Bulleted list', li('bullet', 'one')], ['Numbered list', li('number', 'one')], ['Checklist', li('check', 'one')],
	];
	for (const [label, want] of kinds) {
		ui(`${label} changes the whole paragraph with the caret, "Normal text" changes it back`, () => {
			const t = opened([p('one'), p('two')]);
			t.select(0, 1).pick('Paragraph type', label);
			assert.deepEqual(t.now(), [want, p('two')]);
			assert.match(t.barButton('Paragraph type').attrs.get('aria-label')!, new RegExp(label));
			t.pick('Paragraph type', 'Normal text');
			assert.deepEqual(t.now(), [p('one'), p('two')]);
		});
	}
	for (const [label, align] of [['Align left', 'left'], ['Center', 'center'], ['Align right', 'right'], ['Justify', 'justify']] as [string, Align][]) {
		ui(`"${label}" aligns every selected paragraph and no other`, () => {
			const t = opened([p('one'), h(1, 'two'), p('three')]);
			t.select(0, 1, 1, 1).pick('Alignment', label);
			assert.deepEqual(t.now().map((b) => b.align), [align, align, undefined]);
		});
	}
	ui('the alignment and the formats survive a change of the paragraph type', () => {
		const t = opened([{ ...p(run('one', { bold: true })), align: 'center' }]);
		t.pick('Paragraph type', 'Heading 2').pick('Paragraph type', 'Bulleted list');
		assert.deepEqual(t.now(), [{ type: 'li', list: 'bullet', indent: 0, align: 'center', runs: [run('one', { bold: true })] }]);
	});
	ui('Arabic text shows as right-aligned in the bar without storing an alignment', () => {
		const t = opened([p('مرحبا')]);
		t.bar('Alignment');
		assert.equal(t.inPanel('Align right').hasClass('is-active'), true);
		assert.equal(t.now()[0]!.align, undefined);
	});
});

describe('format bar: design, layer, lock, delete', () => {
	const opened = (style: Partial<TextBoxStyle> = {}, blocks: TextBlock[] | string = 'one') =>
		start(withBoxes(makeBox(blocks, { width: 500, style: { ...defaultStyle(), ...style } }))).tap([110, 110]);

	for (const preset of PRESETS) {
		const label = { plain: 'Plain', note: 'Note', key: 'Key point', task: 'Task', warning: 'Warning', quote: 'Quote', card: 'Card' }[preset.id]!;
		ui(`the design "${label}" replaces every design field and the text colour in one step`, () => {
			const t = opened({ background: '#123456', borderColor: '#654321', borderWidth: 3, radius: 6, padding: 16, preset: undefined }, 'one');
			t.pick('Design', label);
			t.esc();
			assert.deepEqual(t.box.style, preset.style);
			assert.equal(t.box.color, preset.color);
			assert.deepEqual(t.box.blocks, [p('one')], 'the text itself stays as it is');
			assert.equal(t.r.steps(), 1);
		});
	}
	ui('changing a preset by hand never changes the preset for the next box', () => {
		const before = structuredClone(PRESETS);
		const t = opened();
		t.pick('Design', 'Note').pick('Design', 'Square').pick('Design', '16').esc();
		assert.deepEqual([t.box.style.radius, t.box.style.padding, t.box.style.preset], [0, 16, undefined]);
		assert.deepEqual(PRESETS, before);
	});
	ui('a border colour alone gives a visible border; "None" takes it away', () => {
		const t = opened();
		t.bar('Design');
		const swatches = t.r.find('betternotebook-text-panel')[0]!.findAll('betternotebook-text-swatches');
		t.press(swatches[0]!.findAll('betternotebook-text-swatch').find((s) => s.attrs.get('title') === '#1a56db')!);
		assert.deepEqual([t.box.style.borderColor, t.box.style.borderWidth], ['#1a56db', 1.5]);
		const again = t.r.find('betternotebook-text-panel')[0]!.findAll('betternotebook-text-swatches');
		t.press(again[0]!.findAll('is-none')[0]!);
		assert.deepEqual(['borderColor' in t.box.style, t.box.style.borderWidth], [false, 0]);
	});
	ui('a border width without a colour uses the text colour', () => {
		const t = opened();
		t.pick('Design', '3');
		assert.deepEqual([t.box.style.borderColor, t.box.style.borderWidth], ['#1f2937', 3]);
	});
	ui('the background opacity is stored between 0 and 1', () => {
		const t = opened({ background: '#1a56db' });
		t.bar('Design');
		const range = t.r.find('betternotebook-text-opacity')[0]!;
		assert.equal(range.value, '100');
		range.value = '35';
		dispatch(range, 'change');
		assert.equal(t.box.style.backgroundOpacity, 0.35);
	});
	ui('in front of the ink and back again: two steps, and the button names what it does', () => {
		const t = opened();
		t.bar('In front of the ink');
		assert.equal(t.box.layer, 'front');
		t.bar('Behind the ink');
		assert.equal('layer' in t.box, false);
		t.esc();
		assert.equal(t.r.steps(), 2);
	});
	ui('Lock closes the box; a tap then offers only "Unlock"', () => {
		const t = opened();
		t.type('!').bar('Lock');
		assert.equal(t.open, false);
		assert.deepEqual([t.box.isLocked, plain(t.box.blocks)[0]], [true, 'one!']);
		t.tap([110, 110]);
		assert.equal(t.open, false);
		assert.equal(t.r.find('is-locked').length, 1);
		assert.equal(t.r.find('betternotebook-text-bar-btn').length, 0);
	});
	ui('Unlock opens the box again; locking and unlocking can be undone one by one', () => {
		const t = opened();
		t.bar('Lock').tap([110, 110]);
		t.r.click(t.r.find('is-locked')[0]!.children[0] as RigEl);
		assert.equal(t.open, true);
		assert.equal('isLocked' in t.box, false);
		t.esc();
		t.r.undo();
		assert.equal(t.box.isLocked, true);
		t.r.undo();
		assert.equal('isLocked' in t.box, false);
	});
	ui('the "Unlock" bar goes away with the next tap on paper', () => {
		const t = start(withBoxes(makeBox('one', { isLocked: true })));
		t.tap([110, 110]);
		assert.equal(t.r.find('is-locked').length, 1);
		t.r.down([400, 700]);
		assert.equal(t.r.find('is-locked').length, 0);
	});
	ui('Delete removes the open box; undo brings back what was saved before', () => {
		const t = opened();
		t.type(' more').bar('Delete text box');
		assert.deepEqual([t.open, t.texts.length], [false, 0]);
		t.r.undo();
		assert.deepEqual(plain(t.box.blocks), ['one']);
	});
	ui('Delete on a box that was just made leaves no step', () => {
		const t = start();
		t.tap([100, 200]).type('oops').bar('Delete text box');
		assert.equal(t.texts.length, 0);
		assert.equal(t.r.steps(), 0);
	});
	ui('a design change keeps text that was just typed, and undo goes back one by one', () => {
		const t = opened();
		t.type('!').pick('Design', 'Note').esc();
		assert.deepEqual([plain(t.box.blocks)[0], t.box.style.preset], ['one!', 'note']);
		t.r.undo();
		assert.deepEqual([plain(t.box.blocks)[0], t.box.style.preset], ['one!', 'plain']);
		t.r.undo();
		assert.equal(plain(t.box.blocks)[0], 'one');
	});

	const callout = (t: Editing, type: string) => {
		if (!t.r.find('betternotebook-text-panel').length) t.bar('Design');
		const s = t.r.find('betternotebook-text-callout-type')[0]!;
		s.value = type;
		dispatch(s, 'change');
		t.settle();
	};
	for (const c of CALLOUTS) {
		ui(`the type "${c.type}" gives the box a header; None makes it a normal box again`, () => {
			const t = opened();
			callout(t, c.type);
			assert.equal(t.box.style.callout, c.type);
			assert.equal(t.box.style.background, c.color);
			assert.equal((t.el().children[0] as RigEl).attrs.get('data-bn-callout'), c.type, 'the editor shows the header');
			callout(t, '');
			assert.equal('callout' in t.box.style, false);
			assert.equal((t.el().children[0] as RigEl).attrs.has('data-bn-callout'), false);
		});
	}
	ui('typing in a callout edits the text below the header, never the header', () => {
		const t = opened({ callout: 'tip' });
		t.select(0, 0).type('A').select(0, 4).type('\nB').esc();
		assert.deepEqual(plain(t.box.blocks), ['Aone', 'B']);
	});
	ui('a title that is still being typed is kept when the box is closed', () => {
		const t = opened({ callout: 'tip' });
		t.bar('Design');
		const field = t.r.find('betternotebook-text-callout-title')[0]!;
		field.focus();
		field.value = 'Remember';
		t.tap([400, 900]);
		assert.equal(t.open, false);
		assert.equal(t.box.style.calloutTitle, 'Remember');
		assert.equal(t.r.steps(), 1);
	});
	ui('None forgets the title: a new callout starts with the name of its type', () => {
		const t = opened({ callout: 'tip', calloutTitle: 'Mine' });
		callout(t, '');
		callout(t, 'warning');
		t.drawn();
		t.esc();
		assert.equal('calloutTitle' in t.box.style, false);
		assert.equal(t.drawn()[0], 'Warning');
	});
	ui('Esc in the title field keeps the old title', () => {
		const t = opened({ callout: 'tip', calloutTitle: 'Old' });
		t.bar('Design');
		const field = t.r.find('betternotebook-text-callout-title')[0]!;
		field.focus();
		field.value = 'New';
		dispatch(field, 'keydown', { key: 'Escape' });
		assert.equal(t.open, true, 'only the field is left');
		t.esc();
		assert.equal(t.box.style.calloutTitle, 'Old');
	});
	ui('a title typed before another design change is not lost', () => {
		const t = opened({ callout: 'tip' });
		t.bar('Design');
		t.r.find('betternotebook-text-callout-title')[0]!.value = 'Draft';
		t.press(t.inPanel('Round'));
		assert.equal(t.r.find('betternotebook-text-callout-title')[0]!.value, 'Draft');
		t.esc();
		assert.deepEqual([t.box.style.calloutTitle, t.box.style.radius], ['Draft', 14]);
	});
});

describe('typing in a box', () => {
	const opened = (blocks: TextBlock[] | string = '', o: RigOptions = {}) => {
		if (blocks === '') return start(o).tap([100, 100]);
		return start({ ...withBoxes(makeBox(blocks, { width: 500 })), ...o }).tap([110, 110]);
	};
	ui('Enter in the middle of a word splits the paragraph and keeps the formats', () => {
		const t = opened([p(run('ab', { bold: true }), 'cd')]);
		t.select(0, 1).enter();
		assert.deepEqual(t.now(), [p(run('a', { bold: true })), p(run('b', { bold: true }), 'cd')]);
		assert.deepEqual(t.range(), at(1, 0));
	});
	ui('Enter after a heading goes on with normal text', () => {
		assert.deepEqual(opened([h(1, 'Title')]).type('\nbody').now(), [h(1, 'Title'), p('body')]);
	});
	ui('Enter goes on with the list; Enter on an empty item ends it', () => {
		const t = opened([li('number', 'one')]);
		t.type('\ntwo\n\nafter');
		assert.deepEqual(t.now(), [li('number', 'one'), li('number', 'two'), p('after')]);
	});
	ui('Enter over a selection replaces it', () => {
		const t = opened([p('one two'), p('three four')]);
		t.select(0, 3, 1, 5).enter();
		assert.deepEqual(plain(t.now()), ['one', ' four']);
	});
	ui('the item after a ticked one starts without a tick', () => {
		const t = opened([{ ...li('check', 'done'), checked: true } as TextBlock]);
		t.type('\nnext');
		assert.deepEqual(t.now(), [{ ...li('check', 'done'), checked: true }, li('check', 'next')]);
	});
	ui('Shift+Enter breaks the line inside the paragraph', () => {
		const t = opened('a');
		t.softBreak().type('b');
		assert.deepEqual(t.now(), [p('a\nb')]);
	});
	ui('Backspace at the start of a list item first ends the list, then joins the lines', () => {
		const t = opened([p('one'), li('bullet', 'two')]);
		t.select(1, 0).backspace();
		assert.deepEqual(t.now(), [p('one'), p('two')]);
		t.backspace().type('-');
		assert.deepEqual(t.now(), [p('one-two')]);
	});
	ui('Backspace at the very start does nothing', () => {
		const t = opened('one');
		t.select(0, 0).backspace().esc();
		assert.deepEqual(plain(t.box.blocks), ['one']);
		assert.equal(t.r.steps(), 0);
	});
	ui('Delete at the end of a line brings the next line up', () => {
		const t = opened([h(2, 'one'), li('bullet', 'two')]);
		t.select(0, 3).del();
		assert.deepEqual(t.now(), [h(2, 'onetwo')]);
	});
	ui('Backspace takes a whole emoji', () => {
		assert.deepEqual(plain(opened('').type('a😀').backspace().now()), ['a']);
	});
	ui('typing over a selection across paragraphs leaves one paragraph', () => {
		const t = opened([p('one'), p('two'), p('three')]);
		t.select(0, 1, 2, 3).type('X');
		assert.deepEqual(plain(t.now()), ['oXee']);
	});
	ui('Tab indents a list item twice at most, Shift+Tab goes back', () => {
		const t = opened([li('bullet', 'a')]);
		const level = () => (t.now()[0] as { indent: number }).indent;
		const seen = [1, 2, 3].map(() => { t.key('Tab'); return level(); });
		assert.deepEqual(seen, [1, 2, 2]);
		t.key('Tab', { shiftKey: true });
		assert.equal(level(), 1);
	});
	ui('Tab never leaves the editor or puts a tab character into the text', () => {
		const t = opened('one');
		assert.equal(t.key('Tab').defaultPrevented, true);
		assert.deepEqual(t.now(), [p('one')]);
	});
	for (const [name, mods] of [['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }]] as const) {
		ui(`${name}+B, I and U format the selection`, () => {
			const t = opened('one');
			t.all();
			for (const k of ['b', 'i', 'u']) assert.equal(t.key(k, mods).defaultPrevented, true, 'the browser must not do it a second time');
			assert.deepEqual(t.now(), [p(run('one', { bold: true, italic: true, underline: true }))]);
		});
	}
	ui('a key that Obsidian hands over first is not handled twice', () => {
		const t = opened('one');
		t.all();
		const e = { key: 'b', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, preventDefault() {}, stopPropagation() {} };
		assert.equal(textEditorShortcut(e as unknown as KeyboardEvent), true);
		// The very same event then arrives at the editor
		(t.el().on.list.filter((l) => l.type === 'keydown')).forEach((l) => l.fn(e as never));
		assert.deepEqual(t.now(), [p(run('one', { bold: true }))]);
	});
	ui('the shortcuts do nothing for a box whose editor has no focus', () => {
		const t = opened('one');
		t.all();
		t.el().blur();
		const e = { key: 'b', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, preventDefault() {} };
		assert.equal(textEditorShortcut(e as unknown as KeyboardEvent), false);
		assert.deepEqual(t.now(), [p('one')]);
	});
	ui('Ctrl+Z takes back what was typed in one go, Ctrl+Shift+Z brings it again; the box stays open', () => {
		const t = opened('one');
		t.type(' two');
		t.key('z', { ctrlKey: true });
		assert.deepEqual(plain(t.now()), ['one']);
		t.key('z', { ctrlKey: true, shiftKey: true });
		assert.deepEqual(plain(t.now()), ['one two']);
		assert.equal(t.open, true);
	});
	ui('after a pause typing is a step of its own', () => {
		const t = opened('');
		t.type('one');
		t.r.win.wait(1500);
		t.type(' two');
		t.key('z', { ctrlKey: true });
		assert.deepEqual(plain(t.now()), ['one']);
	});
	ui('Ctrl+Z after a format takes only the format back', () => {
		const t = opened('one');
		t.type('!').all().bar('Bold').key('z', { ctrlKey: true });
		assert.deepEqual(t.now(), [p('one!')]);
	});
	ui('everything done in one session is one undo step of the notebook', () => {
		const t = opened('');
		t.type('# Title\n- a\nb').all().bar('Bold').pick('Alignment', 'Center').esc();
		assert.equal(t.r.steps(), 1);
	});

	const shortcuts: [string, TextBlock[]][] = [
		['# Title', [h(1, 'Title')]], ['## Title', [h(2, 'Title')]], ['### Title', [h(3, 'Title')]],
		['- item', [li('bullet', 'item')]], ['* item', [li('bullet', 'item')]], ['1. item', [li('number', 'item')]],
		['- [ ] todo', [{ ...li('check', 'todo') }]],
		['- [x] done', [{ ...li('check', 'done'), checked: true } as TextBlock]],
		['a **b** c', [p('a ', run('b', { bold: true }), ' c')]],
		['a *b* c', [p('a ', run('b', { italic: true }), ' c')]],
		['#tag', [p('#tag')]], ['#### four', [p('#### four')]], ['a # b', [p('a # b')]], ['-5 °C', [p('-5 °C')]],
		['3 * 4 * 5', [p('3 * 4 * 5')]], ['snake_case', [p('snake_case')]],
	];
	for (const [typed, want] of shortcuts) {
		ui(`typed "${typed}" becomes ${want[0]!.type}${want[0]!.type === 'p' && want[0]!.runs.length === 1 ? ' and stays as typed' : ''}`, () => {
			assert.deepEqual(opened('').type(typed).now(), want);
		});
	}
	ui('deleting back to "# " does not turn the line into a heading', () => {
		const t = opened('# x');
		t.select(0, 3).backspace();
		assert.deepEqual(t.now(), [p('# ')]);
	});
	ui('a Markdown shortcut can be taken back with Ctrl+Z', () => {
		const t = opened('');
		t.type('# ');
		assert.equal(t.el().children.length, 1);
		t.key('z', { ctrlKey: true });
		t.type('x');
		assert.equal(t.now()[0]!.type, 'p');
	});

	const tapBlock = (t: Editing, i: number, offsetX: number) => {
		const b = (t.el().children as RigEl[])[i]!;
		dispatch(b, 'pointerdown', { offsetX, pointerType: 'touch' });
		t.settle();
	};
	ui('a tap on a checkbox ticks it, another tap clears it; a tap on its text does neither', () => {
		const t = opened([li('check', 'one'), li('check', 'two')]);
		tapBlock(t, 1, 8);
		assert.deepEqual(t.now(), [li('check', 'one'), { ...li('check', 'two'), checked: true }]);
		tapBlock(t, 1, 60);
		assert.equal((t.now()[1] as { checked?: boolean }).checked, true);
		tapBlock(t, 1, 8);
		assert.deepEqual(t.now(), [li('check', 'one'), li('check', 'two')]);
	});
	ui('in a callout the tap ticks the right box although a header comes first', () => {
		const t = start(withBoxes(makeBox([li('check', 'one'), li('check', 'two')], { width: 500, style: { ...defaultStyle(), callout: 'tip' } }))).tap([110, 110]);
		tapBlock(t, 1, 8);
		assert.deepEqual(t.now().map((b) => !!(b as { checked?: boolean }).checked), [true, false]);
	});

	ui('text composed by an input method arrives once', () => {
		assert.deepEqual(opened('').compose('かな').compose('仮名').now(), [p('かな仮名')]);
	});
	ui('bold chosen at the caret also applies to composed text', () => {
		assert.deepEqual(opened('a').bar('Bold').compose('仮名').now(), [p('a', run('仮名', { bold: true }))]);
	});
	ui('Markdown shortcuts work with a keyboard that composes', () => {
		assert.deepEqual(opened('').compose('# ').compose('Title').now(), [h(1, 'Title')]);
	});
	ui('Bold pressed while a word is composed waits and does not break the word', () => {
		const t = opened('ab');
		t.all();
		dispatch(t.el(), 'compositionstart');
		t.bar('Bold');
		assert.equal(leaves(t.el()).map((l) => l.textContent).join(''), 'ab');
		dispatch(t.el(), 'compositionend', { data: 'ab' });
		t.r.win.wait(5);
		assert.deepEqual(t.now(), [p(run('ab', { bold: true }))]);
	});
	ui('closing the box in the middle of a composition keeps the text on screen', () => {
		const t = opened('a');
		dispatch(t.el(), 'compositionstart');
		leaves(t.el())[0]!.textContent = 'a仮';
		t.r.tool('pen');
		assert.deepEqual(plain(t.box.blocks), ['a仮']);
		t.r.win.wait(50);
		assert.deepEqual(plain(t.box.blocks), ['a仮']);
	});

	ui('typing asks for a save soon, once per burst of typing, and for no thumbnail', () => {
		const typed: string[] = [];
		const t = opened('', { events: { onTextTyping: (id: string) => void typed.push(id) } });
		const changed = t.r.log.changed;
		t.type('hello');
		assert.equal(typed.length, 0);
		t.r.win.wait(400);
		assert.deepEqual(typed, [t.r.page.id]);
		assert.equal(t.r.log.changed, changed);
		t.r.win.wait(5000);
		assert.equal(typed.length, 1);
		t.type(' again');
		t.r.win.wait(400);
		assert.equal(typed.length, 2, 'the next burst asks again');
	});
	ui('a save in the middle of typing has the text, and typing goes on', () => {
		const t = opened('');
		t.type('half');
		t.r.pc.syncTextForSave();
		assert.deepEqual(plain(NotebookEngine.deserialize(t.r.engine.serialize()).pages[0]!.texts![0]!.blocks), ['half']);
		t.type(' done').esc();
		assert.deepEqual(plain(t.box.blocks), ['half done']);
		assert.equal(t.r.steps(), 1);
	});
	ui('the text of an open box is known when the file is loaded again', () => {
		const t = opened('one');
		assert.equal(t.r.pc.openTextEdit(), null, 'nothing typed yet');
		t.type('!');
		assert.deepEqual(plain(t.r.pc.openTextEdit()!.blocks), ['one!']);
	});
	ui('zooming keeps the box open with its text and caret', () => {
		const t = opened('one');
		t.type('!');
		t.r.pc.setZoom(2);
		t.type('?');
		assert.deepEqual(plain(t.now()), ['one!?']);
	});
});

describe('clipboard and hostile text in a box', () => {
	const opened = (text = 'one two') => start(withBoxes(makeBox(text, { width: 500 }))).tap([110, 110]);
	/** Every element in the editor; pasted text must never add one of its own. */
	const tags = (e: RigEl): string[] => (e.children as RigEl[]).flatMap((c) => (isText(c) ? [] : [c.tag, ...tags(c)]));

	ui('pasted Markdown becomes headings, lists and bold text', () => {
		const t = opened('x');
		t.all().paste('# Title\n- **a** b\n1. one');
		assert.deepEqual(t.now(), [p('Title'), { ...li('bullet', ''), runs: [run('a', { bold: true }), run(' b')] }, li('number', 'one')], 'the first line joins the paragraph at the caret');
	});
	ui('text pasted into the middle of a line leaves the caret behind it', () => {
		const t = opened();
		t.select(0, 3).paste('XX');
		t.type('!');
		assert.deepEqual(t.now(), [p('oneXX! two')]);
	});
	ui('Windows and old Mac line ends give clean paragraphs', () => {
		const t = opened('x');
		t.all().paste('a\r\nb\rc');
		assert.deepEqual(plain(t.now()), ['a', 'b', 'c']);
	});
	ui('formatted text from a web page comes in as plain text', () => {
		const t = opened('x');
		t.all().paste('Hello', '<b style="font-size:99px">Hello</b><img src=x onerror=alert(1)>');
		assert.deepEqual(t.now(), [p('Hello')]);
	});
	ui('a picture in the clipboard (no plain text) changes nothing and the browser does not insert it', () => {
		const t = opened();
		assert.equal(t.paste('', '<img src="https://example.com/a.png">').defaultPrevented, true);
		assert.deepEqual(t.now(), [p('one two')]);
	});
	ui('a dropped picture or file is refused', () => {
		const t = opened();
		const e = dispatch(t.el(), 'drop', { dataTransfer: { types: ['Files', 'text/html'] } });
		assert.equal(e.defaultPrevented, true);
	});
	for (const evil of [
		'<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '</span></div><iframe src="https://evil.example">',
		'"><svg onload=alert(1)>', '&lt;b&gt;', '[[Note]] ![[x.png]]', '<style>*{display:none}</style>',
	]) {
		ui(`pasted ${evil} is only letters, in the editor and in the saved box`, () => {
			const t = opened('x');
			t.all().paste(evil);
			assert.deepEqual([...new Set(tags(t.el()))].sort(), ['div', 'span']);
			assert.deepEqual(plain(t.now()), [evil]);
		});
	}
	ui('copy gives Markdown of the selected part only', () => {
		const t = start(withBoxes(makeBox([h(2, 'Title'), li('check', 'todo', 1), p('a ', run('bold', { bold: true }))], { width: 500 }))).tap([110, 110]);
		assert.equal(t.all().copy(), '## Title\n  - [ ] todo\na **bold**');
		assert.equal(t.select(2, 2, 2, 4).copy(), '**bo**');
	});
	ui('copying with nothing selected leaves the clipboard alone', () => {
		assert.equal(opened().select(0, 2).copy(), undefined);
	});
	ui('cut removes the selection and pasting puts it back with its formats', () => {
		const t = start(withBoxes(makeBox([p('a ', run('b', { italic: true }), ' c')], { width: 500 }))).tap([110, 110]);
		const text = t.select(0, 2, 0, 5).cut()!;
		assert.deepEqual(plain(t.now()), ['a ']);
		t.paste(text);
		assert.deepEqual(t.now(), [p('a ', run('b', { italic: true }), ' c')]);
	});
	ui('a crafted colour, font or callout title from a file cannot add CSS or elements', () => {
		const bad = 'red; background: url(https://evil.example/x)';
		const box = makeBox([p(run('text', { color: bad, highlight: 'url(https://evil.example/y)', font: '"; background: url(//evil.example/z)' }))], {
			width: 500, style: { ...defaultStyle(), callout: 'tip', calloutTitle: '<img src=x onerror=alert(1)>' },
		});
		const t = start(withBoxes(box)).tap([110, 150]);
		const all = (e: RigEl): RigEl[] => (e.children as RigEl[]).flatMap((c) => [c, ...all(c)]);
		for (const e of all(t.el())) assert.doesNotMatch(e.attrs.get('style') ?? '', /url|evil/);
		assert.equal(tags(t.el()).includes('img'), false);
		assert.ok(leaves(t.el()).some((l) => l.textContent === '<img src=x onerror=alert(1)>'), 'the title shows as typed');
	});
});

describe('text model', () => {
	it('applies a mark to exactly the letters of a range that crosses runs', () => {
		const out = model.applyMark([p(run('ab', { bold: true }), 'cd')], at(0, 1, 0, 3), { color: '#d92525' });
		assert.deepEqual(out, [p(run('a', { bold: true }), run('b', { bold: true, color: '#d92525' }), run('c', { color: '#d92525' }), 'd')]);
	});
	it('a range that ends past the text formats up to the end', () => {
		assert.deepEqual(model.applyMark([p('ab')], at(0, 1, 0, 99), { bold: true }), [p('a', run('b', { bold: true }))]);
	});
	it('empty paragraphs between formatted ones stay empty paragraphs', () => {
		const out = model.applyMark([p('a'), p(''), p('b')], at(0, 0, 2, 1), { italic: true });
		assert.deepEqual(plain(out), ['a', '', 'b']);
		assert.equal(out.length, 3);
	});
	it('every edit leaves the blocks it got as they were', () => {
		const blocks = [h(1, 'Title'), li('check', 'a', 1), p(run('b', { bold: true }), 'c')];
		const copy = structuredClone(blocks);
		const all = at(0, 0, 2, 2);
		model.applyMark(blocks, all, { bold: true });
		model.setBlockType(blocks, all, { type: 'li', list: 'number' });
		model.setAlign(blocks, all, 'center');
		model.indent(blocks, all);
		model.insertText(blocks, { block: 2, offset: 1 }, 'x', {});
		model.splitBlock(blocks, { block: 2, offset: 1 });
		model.deleteBackward(blocks, { block: 2, offset: 0 });
		model.deleteForward(blocks, { block: 0, offset: 5 });
		dom.deleteRange(blocks, all);
		assert.deepEqual(blocks, copy);
	});
	it('the caret after a bold word goes on in bold, at the line start it takes the first letter', () => {
		const blocks = [p(run('ab', { bold: true }), 'cd')];
		assert.equal(model.marksAt(blocks, at(0, 2)).bold, true);
		assert.equal(model.marksAt(blocks, at(0, 3)).bold, undefined);
		assert.equal(model.marksAt(blocks, at(0, 0)).bold, true);
	});
	it('a change from bullets to numbers keeps each level', () => {
		const out = model.setBlockType([li('bullet', 'a'), li('bullet', 'b', 2)], at(0, 0, 1, 1), { type: 'li', list: 'number' });
		assert.deepEqual(out, [li('number', 'a'), li('number', 'b', 2)]);
	});
	it('text between two numbered lists starts the count again, a bullet at a deeper level does not', () => {
		assert.deepEqual(model.listNumbers([li('number', ''), p(''), li('number', ''), li('bullet', '', 1), li('number', '')]), [1, null, 1, null, 2]);
	});
	it('inserting nothing changes nothing', () => {
		const blocks = [p('a')];
		assert.equal(model.insertText(blocks, { block: 0, offset: 1 }, '', { bold: true }).blocks, blocks);
	});
	it('a position in a block that is gone changes nothing', () => {
		const blocks = [p('a')];
		const gone: Pos = { block: 5, offset: 0 };
		for (const f of [model.splitBlock, model.deleteBackward, model.deleteForward]) assert.equal(f(blocks, gone).blocks, blocks);
		assert.equal(dom.deleteRange(blocks, at(0, 0, 5, 0)).blocks, blocks);
	});
	it('Backspace joins a paragraph to a list item, which stays a list item', () => {
		const out = model.deleteBackward([li('bullet', 'a', 1), p('b')], { block: 1, offset: 0 });
		assert.deepEqual(out, { blocks: [li('bullet', 'ab', 1)], pos: { block: 0, offset: 1 } });
	});
	it('the direction comes from the first letter, digits and signs before it do not count', () => {
		assert.equal(model.isRtlBlock('12. שלום world'), true);
		assert.equal(model.isRtlBlock('(a) שלום'), false);
		assert.equal(model.isRtlBlock('123 !?'), false);
	});
	it('several pasted paragraphs keep the text before and after the caret', () => {
		const out = dom.spliceBlocks([p('one two')], at(0, 4), [p('A'), li('bullet', 'B'), h(1, 'C')]);
		assert.deepEqual(out.blocks, [p('one A'), li('bullet', 'B'), h(1, 'Ctwo')]);
		assert.deepEqual(out.pos, { block: 2, offset: 1 });
	});
});

describe('Markdown in and out', () => {
	const same: [string, TextBlock[]][] = [
		['bold next to italic', [p(run('a', { bold: true }), run('b', { italic: true }))]],
		['bold and italic at once', [p('x ', run('both', { bold: true, italic: true }), ' y')]],
		['stars and backslashes in the text', [p('2*3 \\* a\\b **')]],
		['a bold star', [p(run('a*b', { bold: true }))]],
		['all three list kinds on three levels', [li('number', 'a'), li('number', 'b', 1), li('bullet', 'c', 2), { ...li('check', 'd', 1), checked: true } as TextBlock, li('number', 'e')]],
		['empty lines', [p('a'), p(''), p(''), p('b')]],
		['emoji and Arabic', [h(3, '😀 مرحبا')]],
	];
	for (const [name, blocks] of same) {
		it(`${name}: copied and pasted again is the same`, () => {
			const back = fromMarkdown(toMarkdown(blocks)).map((b) => (b.type === 'li' && b.checked === false ? (({ checked: _c, ...rest }) => rest)(b) : b));
			assert.deepEqual(back, blocks);
		});
	}
	it('bold with spaces at its edges keeps the word bold (Markdown has no bold spaces)', () => {
		assert.deepEqual(fromMarkdown(toMarkdown([p('a', run(' b ', { bold: true }), 'c')])), [p('a ', run('b', { bold: true }), ' c')]);
	});
	for (const [name, runs] of [
		['italic directly before bold', [run('a', { italic: true }), run('b', { bold: true })]],
		['italic directly before bold italic', [run('a', { italic: true }), run('b', { bold: true, italic: true })]],
	] as const) {
		it(`${name}: copied and pasted again is the same`, () => {
			assert.deepEqual(fromMarkdown(toMarkdown([p(...runs)])), [p(...runs)]);
		});
	}
	const reads: [string, TextBlock[]][] = [
		['+ plus', [li('bullet', 'plus')]], ['3) three', [li('number', 'three')]], ['\t- tab', [li('bullet', 'tab', 1)]],
		['            - far', [li('bullet', 'far', 2)]], ['- [X] done', [{ ...li('check', 'done'), checked: true } as TextBlock]],
		['- [ ] open', [{ ...li('check', 'open'), checked: false } as TextBlock]],
		['#nospace', [p('#nospace')]], ['a ** b ** c', [p('a ** b ** c')]], ['**open', [p('**open')]], ['****', [p('****')]],
		['*a* and *b*', [p(run('a', { italic: true }), ' and ', run('b', { italic: true }))]],
		['**bold *both* bold**', [p(run('bold ', { bold: true }), run('both', { bold: true, italic: true }), run(' bold', { bold: true }))]],
		['', [p('')]],
	];
	for (const [md, want] of reads) it(`reads ${JSON.stringify(md)}`, () => assert.deepEqual(fromMarkdown(md), want));
	it('a shortcut in the middle of a line keeps what follows the caret', () => {
		const r = applyShortcuts([p('a **b** rest')], { block: 0, offset: 7 })!;
		assert.deepEqual(r.blocks, [p('a ', run('b', { bold: true }), ' rest')]);
		assert.deepEqual(r.pos, { block: 0, offset: 3 });
	});
	it('"# " in front of a written line makes it a heading with its formats', () => {
		const r = applyShortcuts([{ ...p('# a', run('b', { color: '#d92525' })), align: 'right' }], { block: 0, offset: 2 })!;
		assert.deepEqual(r.blocks, [{ type: 'h', level: 1, align: 'right', runs: [run('a'), run('b', { color: '#d92525' })] }]);
	});
	for (const [name, text] of [
		['stars', '*'.repeat(30000)], ['open bold', '**a '.repeat(10000)], ['nested stars', '*a **b '.repeat(6000)], ['backslashes', '\\'.repeat(50000)], ['brackets', '- [ '.repeat(10000)],
	] as const) {
		it(`a huge paste of ${name} does not freeze the app and loses no text`, () => {
			const c0 = process.hrtime.bigint();
			const blocks = fromMarkdown(text);
			assert.ok(Number(process.hrtime.bigint() - c0) < 1.5e9);
			assert.ok(plain(blocks).join('').length > text.length / 3);
		});
	}
	it('copying bold text with a very long gap in it does not freeze the app', () => {
		const c0 = process.hrtime.bigint();
		toMarkdown([p(run(`a${' '.repeat(25000)}b`, { bold: true }))]);
		assert.ok(Number(process.hrtime.bigint() - c0) < 1e8);
	});
});

describe('text layout', () => {
	it('a line that fits exactly is not wrapped, one letter more is', () => {
		assert.deepEqual(lineTexts(lay('aaaa bbbbb', { width: 100 })), ['aaaa bbbbb']);
		assert.deepEqual(lineTexts(lay('aaaa bbbbbb', { width: 100 })), ['aaaa', 'bbbbbb']);
	});
	it('padding and border take room from the text on both sides', () => {
		const l = lay('aaaa bbbbb', { width: 120, style: { ...defaultStyle(), padding: 8, borderWidth: 2 } });
		assert.equal(l.lines.length, 1);
		assert.deepEqual([l.contentX, l.contentY], [10, 10]);
		assert.equal(lay('aaaa bbbbb', { width: 119, style: { ...defaultStyle(), padding: 8, borderWidth: 2 } }).lines.length, 2);
	});
	it('a box narrower than its padding still shows every letter', () => {
		const l = lay('abc', { width: 40, style: { ...defaultStyle(), padding: 60 } });
		assert.deepEqual(lineTexts(l), ['a', 'b', 'c']);
	});
	it('spaces at a wrap are not drawn, spaces at the line start are', () => {
		assert.deepEqual(lineTexts(lay('aaaa      bbbb', { width: 60 })), ['aaaa', 'bbbb']);
		assert.equal(lay('  ab').lines[0]!.runs.map((x) => x.text).join(''), '  ab');
	});
	it('right-aligned text ends at the right edge whatever spaces follow it', () => {
		const l = lay([{ ...p('abcd   '), align: 'right' }], { width: 100 });
		assert.deepEqual([l.lines[0]!.runs[0]!.x, l.lines[0]!.runs[0]!.text], [60, 'abcd']);
	});
	it('a justified word alone on its line stays on the left', () => {
		const l = lay([{ ...p('aaaaaaa bbbbbbbb cc'), align: 'justify' }], { width: 90 });
		assert.deepEqual(l.lines.map((x) => x.runs[0]!.x), [0, 0, 0]);
	});
	it('a justified line before a forced break keeps its normal spaces', () => {
		const l = lay([{ ...p('a b\nc'), align: 'justify' }], { width: 100 });
		assert.equal(l.lines[0]!.runs.reduce((n, x) => n + x.width, 0), 30);
	});
	it('empty paragraphs and trailing breaks take up a line each', () => {
		const one = lay('a').height;
		assert.ok(near(lay([p('a'), p(''), p('b')]).height, 3 * one + 2 * 0.4 * 16, 1e-6));
		assert.equal(lay('a\n').lines.length, 2);
	});
	it('an empty box is one line high', () => {
		assert.ok(near(lay('').height, 1.35 * 16, 1e-9));
	});
	it('text in twice the size needs twice the height', () => {
		assert.ok(near(lay('abc', { fontSize: 24 }).height, 2 * lay('abc').height, 1e-9));
	});
	it('one bigger letter makes only its own line higher', () => {
		const l = lay([p('a ', run('B', { size: 24 }), '\nc')]);
		assert.ok(near(l.lines[0]!.height, 43.2, 1e-9) && near(l.lines[1]!.height, 21.6, 1e-9));
	});
	it('deeper list items stand further right and wrap under their text', () => {
		const l = lay([li('bullet', 'aaaa bbbb'), li('bullet', 'c', 2)], { width: 84 });
		assert.deepEqual(l.lines.map((x) => x.runs[0]!.x), [24, 24, 72]);
		assert.deepEqual(l.markers.map((m) => m.x), [0, 48]);
	});
	it('a numbered list counts across pages of items and shows the number with a dot', () => {
		const l = lay(Array.from({ length: 12 }, (_, i) => li('number', `i${i}`)));
		assert.deepEqual([l.markers[0]!.label, l.markers[11]!.label], ['1.', '12.']);
	});
	it('a right-to-left list has its marker on the right', () => {
		const l = lay([li('bullet', 'אבג')], { width: 200 });
		assert.ok(l.markers[0]!.x > 175);
		assert.equal(l.lines[0]!.runs[0]!.x + l.lines[0]!.runs[0]!.width, 176);
	});
	it('runs of a right-to-left line go from right to left', () => {
		const l = lay([p('אב', run('גד', { bold: true }))], { width: 200 });
		assert.deepEqual(l.lines[0]!.runs.map((x) => x.x), [180, 160]);
	});
	it('wrapping never loses or doubles a letter, at any width', () => {
		const text = 'Der Wasserkraftwerksbetreiber zahlt 3,50 €/kWh — über 日本語のテキスト a-b/c 😀😀😀 ende';
		for (let width = 41; width < 500; width += 23) {
			const got = lineTexts(lay(text, { width })).join('').replace(/ /g, '');
			assert.equal(got, text.replace(/ /g, ''), `width ${width}`);
		}
	});
	it('no line is wider than the box as long as a letter fits', () => {
		const text = 'supercalifragilistic and some-hyphened-words with日本語 inside';
		for (let width = 41; width < 400; width += 19) {
			for (const ln of lay(text, { width }).lines) assert.ok(ln.runs.reduce((n, x) => n + x.width, 0) <= width + 1e-6, `width ${width}`);
		}
	});
	it('an emoji is never cut into halves by a wrap', () => {
		for (const s of lineTexts(lay('😀😀😀😀😀😀', { width: 50 }))) assert.doesNotMatch(s, /(^[\udc00-\udfff])|([\ud800-\udbff]$)/);
	});
	it('a very long text is laid out in reasonable time', () => {
		const c0 = process.hrtime.bigint();
		const l = lay('word '.repeat(20000), { width: 600 });
		assert.ok(l.lines.length > 1000);
		assert.ok(Number(process.hrtime.bigint() - c0) < 2e9);
	});
	it('a point just outside each edge does not hit the box, just inside it does', () => {
		const box = makeBox('Task');
		const l = lay('Task');
		const hit = (x: number, y: number) => hitTestBox([box], x, y, () => l) !== null;
		assert.deepEqual([hit(99, 105), hit(301, 105), hit(150, 99), hit(150, 100 + l.height + 1)], [false, false, false, false]);
		assert.deepEqual([hit(101, 105), hit(299, 105), hit(150, 101), hit(150, 99 + l.height)], [true, true, true, true]);
	});
});

describe('drawing text boxes', () => {
	const draw = (box: PageText): Call[] => {
		const rec = recordingContext();
		drawTextBox(rec.ctx, box, layoutText(box, measure, 'Body'));
		return rec.calls;
	};
	const texts = (calls: Call[]) => calls.filter((c) => c.op === 'fillText');
	it('text stands inside the padding, from the box corner', () => {
		const c = draw(makeBox('ab', { style: { ...defaultStyle(), padding: 12 } }));
		assert.deepEqual(c.find((x) => x.op === 'translate')!.args, [100, 100]);
		assert.equal(texts(c)[0]!.args[1], 12);
	});
	it('a background without opacity and a border without width are not drawn', () => {
		const c = draw(makeBox('ab', { style: { ...defaultStyle(), background: '#ff0000', backgroundOpacity: 0, borderColor: '#00ff00', borderWidth: 0 } }));
		assert.equal(c.some((x) => x.op === 'fill' || x.op === 'stroke'), false);
	});
	it('the text is opaque on a half transparent background', () => {
		const c = draw(makeBox('ab', { style: { ...defaultStyle(), background: '#ff0000', backgroundOpacity: 0.5 } }));
		assert.equal(c.find((x) => x.op === 'fill')!.globalAlpha, 0.5);
		assert.equal(texts(c)[0]!.globalAlpha, 1);
	});
	it('a ticked checkbox has a tick, an open one only its square', () => {
		const strokes = (checked: boolean) => draw(makeBox([{ ...li('check', 'a'), ...(checked ? { checked } : {}) } as TextBlock])).filter((x) => x.op === 'stroke').length;
		assert.equal(strokes(true), strokes(false) + 1);
	});
	it('list markers take the colour of the box, not of the first word', () => {
		const c = draw(makeBox([{ ...li('number', ''), runs: [run('a', { color: '#ff0000' })] }], { color: '#0000ff' }));
		assert.equal(texts(c).find((x) => x.args[0] === '1.')!.fillStyle, '#0000ff');
	});
	it('underline and strikethrough have the colour of their run', () => {
		const c = draw(makeBox([p(run('a', { underline: true, strike: true, color: '#ff0000' }))]));
		assert.deepEqual(c.filter((x) => x.op === 'stroke').map((x) => x.strokeStyle), ['#ff0000', '#ff0000']);
	});
	it('drawing a box leaves transparency and blending of the page alone', () => {
		const rec = recordingContext();
		drawTextBox(rec.ctx, makeBox('ab'), lay('ab'));
		const ops = rec.calls.map((c) => c.op);
		assert.equal(ops.filter((o) => o === 'save').length, ops.filter((o) => o === 'restore').length);
		assert.equal(ops[0], 'save');
		assert.equal(ops.at(-1), 'restore');
	});
	it('a turned box covers the area it is drawn in', () => {
		const box = makeBox('ab', { rotation: Math.PI / 2 });
		const l = lay('ab');
		const b = textBoxBounds(box, l);
		assert.ok(near(b.maxX - b.minX, l.height, 1e-6) && near(b.maxY - b.minY, 200, 1e-6));
		assert.ok(near((b.minX + b.maxX) / 2, 200, 1e-6), 'the centre stays');
	});
	it('previews and notes show the boxes in the same order as the page', () => {
		const e = new NotebookEngine();
		const page = e.getPages()[0]!;
		page.texts = [makeBox('front', { layer: 'front' }), makeBox('one'), makeBox('two')];
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, page, 1, () => null, false);
		assert.deepEqual(texts(rec.calls).map((c) => c.args[0]), ['one', 'two', 'front']);
	});
	it('one box that cannot be drawn does not take the others with it', () => {
		const rec = recordingContext();
		const broken = { ...makeBox('x'), style: undefined } as unknown as PageText;
		const log = console.error;
		console.error = () => {};
		try {
			drawTextLayer(rec.ctx, [broken, makeBox('fine')], 'behind', measure, 'Body');
		} finally {
			console.error = log;
		}
		assert.deepEqual(texts(rec.calls).map((c) => c.args[0]), ['fine']);
	});
});

describe('loading damaged or hostile text boxes', () => {
	const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ ...makeBox('ok'), ...over });
	const load = (box: unknown) => sanitizeText(JSON.parse(JSON.stringify(box)));

	for (const [name, box] of [
		['a string', 'x'], ['an array', [1]], ['null', null], ['no id', raw({ id: undefined })], ['an empty id', raw({ id: '' })], ['a number as id', raw({ id: 7 })],
		['a text as position', raw({ x: '100' })], ['no width', raw({ width: undefined })],
	] as const) it(`${name} is no box and is left out`, () => assert.deepEqual(sanitizeTexts([box, raw({ id: 'good' })]).map((b) => b.id), ['good']));
	for (const n of [NaN, Infinity, -Infinity]) {
		it(`a box at ${n} is left out; a size of ${n} gets the default`, () => {
			assert.equal(sanitizeText(raw({ y: n })), null);
			assert.equal(sanitizeText(raw({ fontSize: n }))!.fontSize, 12);
			assert.equal('rotation' in sanitizeText(raw({ rotation: n }))!, false);
		});
	}
	it('huge and negative numbers are kept within limits, so the box can be drawn', () => {
		const b = load(raw({ width: 1e308, fontSize: 1e308, style: { radius: -5, borderWidth: 1e308, padding: -1, backgroundOpacity: 7 } }))!;
		assert.deepEqual(b.style, { radius: 0, borderWidth: 200, backgroundOpacity: 1, padding: 0 });
		const l = layoutText(b, measure, 'Body');
		assert.ok(Number.isFinite(l.height) && l.height > 0);
		assert.ok(b.width <= 20000 && b.fontSize <= 400);
		assert.equal(load(raw({ width: -50 }))!.width, 40);
	});
	it('a run with a size of 1e308 or -3 cannot blow up the page', () => {
		const b = load(raw({ blocks: [p(run('a', { size: 1e308 }), run('b', { size: -3 }))] }))!;
		assert.deepEqual(b.blocks, [p(run('a', { size: 400 }), 'b')]);
	});
	it('unknown block types, levels, lists and alignments fall back to something that can be read', () => {
		const b = load(raw({ blocks: [
			{ type: 'table', runs: [run('a')] }, { type: 'h', level: 9, runs: [run('b')] }, { type: 'li', list: 'roman', indent: 99, runs: [run('c')] },
			{ type: 'p', align: 'middle', runs: [run('d')] }, { type: 'li', list: 'number', indent: -1, runs: [run('e')] },
		] }))!;
		assert.deepEqual(b.blocks, [p('a'), h(1, 'b'), li('bullet', 'c'), p('d'), li('number', 'e')]);
	});
	it('flags that are not exactly true do not count', () => {
		const b = load(raw({ isLocked: 'yes', layer: 'top', blocks: [{ type: 'p', runs: [{ text: 'a', bold: 'true', italic: 1, underline: true }] }] }))!;
		assert.deepEqual([b.isLocked, b.layer], [undefined, undefined]);
		assert.deepEqual(b.blocks, [p(run('a', { underline: true }))]);
	});
	it('objects where text belongs become empty text, never "[object Object]"', () => {
		const b = load(raw({ blocks: [{ type: 'p', runs: [{ text: { toString: 'x' } }, { text: 5 }, run('a', { color: {} as never })] }], color: ['red'], fontFamily: {} }))!;
		assert.deepEqual(plain(b.blocks), ['a']);
		assert.deepEqual([b.color, b.fontFamily], ['#1f2937', 'default']);
	});
	it('"__proto__" and "constructor" in a file change no other object', () => {
		const text = `[{"id":"a","x":1,"y":2,"width":100,"__proto__":{"isLocked":true},"constructor":{"prototype":{"evil":1}},"style":{"__proto__":{"callout":"tip"},"callout":"__proto__"},"blocks":[{"type":"p","__proto__":{"evil":1},"runs":[{"text":"t","__proto__":{"bold":true}}]}]}]`;
		const [b] = sanitizeTexts(JSON.parse(text));
		assert.equal(b!.isLocked, undefined);
		assert.equal(b!.style.callout, undefined);
		assert.deepEqual(b!.blocks, [p('t')]);
		assert.equal(({} as Record<string, unknown>).evil, undefined);
	});
	it('a box with 20000 paragraphs loads and is laid out without freezing', () => {
		const c0 = process.hrtime.bigint();
		const b = sanitizeText(raw({ blocks: Array.from({ length: 20000 }, (_, i) => p(`line ${i}`)) }))!;
		assert.equal(layoutText(b, measure, 'Body').lines.length, 20000);
		assert.ok(Number(process.hrtime.bigint() - c0) < 3e9);
	});
	it('a hostile box next to good ones: the page opens, draws the good ones and saves them', () => {
		const e = new NotebookEngine();
		e.getPages()[0]!.texts = [makeBox('good')];
		const file = JSON.parse(e.serialize()) as { pages: { texts: unknown[] }[] };
		file.pages[0]!.texts.push(null, { id: 'x' }, { id: 'y', x: 0, y: 0, width: 1e9, blocks: 'no', style: 'none' });
		const doc2 = NotebookEngine.deserialize(JSON.stringify(file));
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, doc2.pages[0]!, 1, () => null, false);
		assert.deepEqual(rec.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]), ['good']);
		assert.equal(doc2.pages[0]!.texts!.length, 2);
	});
	it('two boxes with the same id in a damaged file: editing one leaves the text of the other', { ...NEEDS_HOOKS }, () => {
		const texts = sanitizeTexts([raw({ id: 'twin', blocks: [p('first')] }), raw({ id: 'twin', y: 400, blocks: [p('second')] })]);
		const t = start({ page: { texts } as Partial<NotebookPage> });
		t.tap([110, 110]).type('!').esc();
		assert.deepEqual(t.texts.map((b) => plain(b.blocks)[0]).sort(), ['first!', 'second']);
	});
	it('a callout type or preset that does not exist leaves a normal, usable box', () => {
		const b = load(raw({ style: { ...defaultStyle(), callout: 'constructor', preset: 'gone', calloutTitle: 'x' } }))!;
		assert.equal('callout' in b.style || 'calloutTitle' in b.style, false);
		assert.equal(layoutText(b, measure, 'Body').header, undefined);
	});
	it('a font that is not in the list is drawn in the default font, never as raw CSS', () => {
		const l = lay([p(run('a', { font: 'x; } body { display: none' }))], { fontFamily: '../../evil.ttf' });
		assert.equal(l.lines[0]!.runs[0]!.font, '16px Body');
	});
	it('a title with thousands of letters is cut short in the drawing and stays inside the box', () => {
		const style = { ...withCallout(defaultStyle(), 'tip'), calloutTitle: 'W'.repeat(5000) };
		const box = sanitizeText(raw({ style }))!;
		const rec = recordingContext();
		drawTextBox(rec.ctx, box, layoutText(box, measure, 'Body'));
		const title = String(rec.calls.find((c) => c.op === 'fillText')!.args[0]);
		assert.match(title, /…$/);
		assert.ok(title.length * 6 <= 200, title);
	});
	it('sizes typed in odd ways never give an unusable number', () => {
		for (const v of ['1e3', '0x20', ' 12 ', '12pt', '--', '1,2,3', '１２']) {
			const n = parseFontSize(v);
			assert.ok(n === null || (n >= 1 && n <= 400), `${v}: ${n}`);
		}
	});
	it('a panel always gets some height, even in a tiny pane', () => {
		const at2 = panelPlacement({ barTop: 10, barBottom: 40, viewTop: 0, viewBottom: 60, height: 500, gap: 6, margin: 8 });
		assert.equal(at2.maxHeight, 80);
	});
});
