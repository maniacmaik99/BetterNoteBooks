import { sanitizeHTMLToDom } from 'obsidian';
import { Align, PageText, TextBlock } from '../types';
import { calloutOf } from './callouts';
import { ptToPx } from './fonts';
import { applyShortcuts, fromMarkdown, toMarkdown } from './markdown';
import { CALLOUT_HEADER_SPACE } from './text-metrics';
import {
	blocksToHtml,
	CALLOUT_HEADER_ATTR,
	deleteRange,
	domFromPos,
	isCanonical,
	MiniNode,
	posFromDom,
	readBlocks,
	sliceBlocks,
	spliceBlocks,
	structureKey,
} from './text-dom';
import * as model from './text-model';
import { BlockType, Mark, Pos, Range } from './text-model';

export type EditorMarks = ReturnType<typeof model.marksAt>;

export interface TextEditorOptions {
	defaultStack: string;
	onChange(blocks: TextBlock[]): void;
	onCommit(): void;
	/** The selection's formats and its paragraph type and alignment. */
	onSelection(marks: EditorMarks, block: model.BlockInfo): void;
}

/** A pending mark value; `null` clears the property for the next typed text. */
type Pending = Partial<Record<keyof Mark, unknown>>;

interface Snapshot {
	blocks: TextBlock[];
	sel: Range;
}

const FLAGS = ['bold', 'italic', 'underline', 'strike'] as const;
const HISTORY_LIMIT = 100;
/** Typing within this time is one undo step. */
const TYPING_MERGE_MS = 1000;

export type ShortcutAction = 'bold' | 'italic' | 'underline' | 'undo' | 'redo';

/** The editor's own key shortcut of a keydown (Mod+B/I/U, Mod+Z, Mod+Shift+Z, Mod+Y), or null. */
export function shortcutAction(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): ShortcutAction | null {
	if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
	const key = e.key.toLowerCase();
	if (key === 'b' && !e.shiftKey) return 'bold';
	if (key === 'i' && !e.shiftKey) return 'italic';
	if (key === 'u' && !e.shiftKey) return 'underline';
	if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
	if (key === 'y' && !e.shiftKey) return 'redo';
	return null;
}

/**
 * The text a composition inserted: between `at` (the caret when it began)
 * and the unchanged text after it. Found from the text before and after,
 * not from the caret, which may be in an intermediate place. Null when the
 * text around `at` changed (the keyboard rewrote a word) or nothing was added.
 */
export function composedRange(before: TextBlock[], after: TextBlock[], at: Pos): Range | null {
	if (before.length !== after.length) return null;
	const b = before[at.block];
	const a = after[at.block];
	if (!b || !a) return null;
	const was = model.blockText(b);
	const now = model.blockText(a);
	const tail = was.length - at.offset;
	if (at.offset > was.length || now.length <= was.length) return null;
	if (now.slice(0, at.offset) !== was.slice(0, at.offset) || now.slice(now.length - tail) !== was.slice(at.offset)) return null;
	return { start: at, end: { block: at.block, offset: now.length - tail } };
}

function mini(n: Node): MiniNode {
	return n as unknown as MiniNode;
}

function collapsed(r: Range): boolean {
	return r.start.block === r.end.block && r.start.offset === r.end.offset;
}

function samePos(a: Pos, b: Pos): boolean {
	return a.block === b.block && a.offset === b.offset;
}

function ordered(r: Range): Range {
	const { start, end } = r;
	const swap = start.block > end.block || (start.block === end.block && start.offset > end.offset);
	return swap ? { start: end, end: start } : r;
}

function px(n: number): string {
	return `${n}px`;
}

/**
 * A contenteditable over one text box. It mirrors the model: edits are read
 * back with `readBlocks`, structural edits (Enter, Backspace at a block
 * start, marks, block types) go through the model and re-render.
 */
export class TextEditor {
	readonly el: HTMLDivElement;
	private box: PageText;
	private blocks: TextBlock[];
	private renderedKey = '';
	private pending: Pending = {};
	private pendingAt: Pos | null = null;
	private composing = false;
	/** A model-driven re-render waits for the end of an IME composition. */
	private renderDeferred = false;
	/** Model edits asked for during a composition; run on the composed text at its end. */
	private deferredEdits: ((blocks: TextBlock[], sel: Range) => TextBlock[])[] = [];
	/** A composition ended; its text is read once the browser has committed it (see finishComposition). */
	private finishing: { done: boolean; at: Pos | null; pending: Pending | null } | null = null;
	private finishTimer: number | null = null;
	/** Keydowns already handled through the view's keymap scope (Obsidian takes Mod+B before the editor). */
	private handledKeys = new WeakSet<KeyboardEvent>();
	private lastSel: Range = { start: { block: 0, offset: 0 }, end: { block: 0, offset: 0 } };
	private undoStack: Snapshot[] = [];
	private redoStack: Snapshot[] = [];
	private lastTypingAt = 0;
	/** `lastSel` has been set from a real selection in the editor. */
	private selKnown = false;
	private cleanups: (() => void)[] = [];

	constructor(
		host: HTMLElement,
		box: PageText,
		private opts: TextEditorOptions,
	) {
		this.box = box;
		this.blocks = model.normalize(box.blocks);
		this.el = host.createDiv({
			cls: 'betternotebook-text-editor',
			attr: { contenteditable: 'true', spellcheck: 'true' },
		});
		this.updateFrame();
		this.render();

		this.on(this.el, 'beforeinput', (e) => this.onBeforeInput(e as InputEvent));
		this.on(this.el, 'input', (e) => this.onInput(e as InputEvent));
		this.on(this.el, 'compositionstart', () => (this.composing = true));
		this.on(this.el, 'compositionend', (e) => this.onCompositionEnd(e as CompositionEvent));
		this.on(this.el, 'keydown', (e) => this.onKeyDown(e as KeyboardEvent));
		this.on(this.el, 'paste', (e) => this.onPaste(e as ClipboardEvent));
		this.on(this.el, 'drop', (e) => this.onDropEvent(e as DragEvent));
		this.on(this.el, 'copy', (e) => this.onCopy(e as ClipboardEvent, false));
		this.on(this.el, 'cut', (e) => this.onCopy(e as ClipboardEvent, true));
		this.on(this.el, 'pointerdown', (e) => this.onPointerDown(e as PointerEvent));
		this.on(this.el.ownerDocument, 'selectionchange', () => this.onSelectionChange());
	}

	getBlocks(): TextBlock[] {
		if (this.composing) return readBlocks(mini(this.el));
		this.sync(false);
		return this.blocks;
	}

	/** The box's frame (position, width, design, default font) changed; the text stays. */
	setBox(box: PageText): void {
		const sel = this.readSelection();
		this.box = box;
		this.updateFrame();
		if (this.composing) {
			this.renderDeferred = true;
			return;
		}
		this.render();
		if (sel) this.writeSelection(sel);
	}

	/** On the selection; with a collapsed caret it is kept for the next typed text. */
	applyMark(mark: Mark): void {
		const sel = this.currentSelection();
		if (!collapsed(sel)) {
			this.edit((blocks, at) => model.applyMark(blocks, at, mark));
			return;
		}
		const base = model.marksAt(this.blocks, sel);
		for (const key of Object.keys(mark) as (keyof Mark)[]) {
			const value = mark[key];
			if ((FLAGS as readonly string[]).includes(key) && value) {
				const on = key in this.pending ? !!this.pending[key] : !!base[key];
				this.pending[key] = on ? null : true;
			} else {
				this.pending[key] = value ?? null;
			}
		}
		this.pendingAt = sel.start;
		this.emitSelection(sel);
	}

	setBlockType(type: BlockType): void {
		this.edit((blocks, sel) => model.setBlockType(blocks, sel, type));
	}

	setAlign(align: Align | undefined): void {
		this.edit((blocks, sel) => model.setAlign(blocks, sel, align));
	}

	indent(): void {
		this.edit((blocks, sel) => model.indent(blocks, sel));
	}

	outdent(): void {
		this.edit((blocks, sel) => model.outdent(blocks, sel));
	}

	/**
	 * Focuses the editor and puts back its last selection (a toolbar field may
	 * have taken it); the first time, the caret goes to the end. Pending marks
	 * stay: the restored caret is where they were set.
	 */
	focus(): void {
		if (this.el.ownerDocument.activeElement === this.el && this.readSelection()) return;
		this.el.focus();
		if (this.selKnown) {
			this.writeSelection(this.lastSel);
		} else {
			const last = this.blocks.length - 1;
			const end = { block: last, offset: model.blockText(this.blocks[last]!).length };
			this.writeSelection({ start: end, end });
		}
	}

	/**
	 * A key shortcut that Obsidian's keymap gets before the editor (Mod+B is
	 * "toggle bold" in Markdown): the view's scope passes it here. True when
	 * handled; the same event then reaches onKeyDown and is ignored there.
	 */
	handleShortcut(e: KeyboardEvent): boolean {
		if (e.isComposing || this.composing) return false;
		const action = shortcutAction(e);
		if (!action) return false;
		this.handledKeys.add(e);
		e.preventDefault();
		if (action === 'undo') this.restore(this.undoStack, this.redoStack);
		else if (action === 'redo') this.restore(this.redoStack, this.undoStack);
		else this.applyMark({ [action]: true });
		return true;
	}

	destroy(): void {
		if (this.finishTimer !== null) window.clearTimeout(this.finishTimer);
		this.finishTimer = null;
		this.finishing = null;
		for (const c of this.cleanups) c();
		this.cleanups = [];
		this.el.remove();
	}

	// ── internals ────────────────────────────────────────────────────────

	private on(target: EventTarget, type: string, fn: (e: Event) => void): void {
		target.addEventListener(type, fn);
		this.cleanups.push(() => target.removeEventListener(type, fn));
	}

	private updateFrame(): void {
		const b = this.box;
		const s = b.style;
		this.el.setCssProps({
			'--bn-text-x': px(b.x),
			'--bn-text-y': px(b.y),
			'--bn-text-width': px(b.width),
			'--bn-text-rotation': `${b.rotation ?? 0}rad`,
			'--bn-text-padding': px(s.padding),
			'--bn-text-border-width': px(s.borderWidth),
			'--bn-text-border-color': s.borderColor ?? 'transparent',
			'--bn-text-radius': px(s.radius),
			'--bn-text-bg': s.background ?? 'transparent',
			'--bn-text-bg-opacity': String(s.backgroundOpacity),
			'--bn-text-color': b.color,
			'--bn-callout-color': calloutOf(s)?.color ?? 'transparent',
			// Header line plus the paragraph gap, as in text-layout.ts
			'--bn-callout-offset': px(
				calloutOf(s) ? CALLOUT_HEADER_SPACE * ptToPx(Number.isFinite(b.fontSize) && b.fontSize > 0 ? b.fontSize : 12) : 0,
			),
		});
		this.el.toggleClass('is-callout', !!calloutOf(s));
	}

	/**
	 * A model edit of the selection. During an IME composition the DOM must not
	 * be replaced: the edit runs on the composed text when the composition ends.
	 */
	private edit(op: (blocks: TextBlock[], sel: Range) => TextBlock[]): void {
		if (this.composing) {
			this.deferredEdits.push(op);
			return;
		}
		const sel = this.currentSelection();
		this.change(op(this.blocks, sel), sel);
	}

	private render(): void {
		this.renderDeferred = false;
		const html = blocksToHtml(this.blocks, this.box, this.opts.defaultStack);
		this.el.replaceChildren(sanitizeHTMLToDom(html));
		this.renderedKey = structureKey(this.blocks);
		const header = this.header();
		const callout = calloutOf(this.box.style);
		if (header && callout) {
			header.setAttr('contenteditable', 'false');
			const icon = header.querySelector('.betternotebook-callout-icon');
			const svg = icon?.createSvg('svg', {
				attr: {
					viewBox: '0 0 24 24',
					fill: 'none',
					stroke: 'currentColor',
					'stroke-width': '2',
					'stroke-linecap': 'round',
					'stroke-linejoin': 'round',
				},
			});
			svg?.createSvg('path', { attr: { d: callout.icon } });
		}
		this.updateDirection();
	}

	/** The callout header, if the box has one and it is still in place. */
	private header(): HTMLElement | null {
		const first = this.el.firstElementChild;
		return first instanceof HTMLElement && first.hasAttribute(CALLOUT_HEADER_ATTR) ? first : null;
	}

	/** Header and accent bar follow the first block's direction (no re-render while typing). */
	private updateDirection(): void {
		const first = this.blocks[0];
		const rtl = !!first && model.isRtlBlock(model.blockText(first));
		this.header()?.setAttr('dir', rtl ? 'rtl' : 'ltr');
		this.el.toggleClass('is-callout-rtl', rtl);
	}

	/** A callout box whose header was removed by the browser (e.g. select all and delete). */
	private headerMissing(): boolean {
		return !!calloutOf(this.box.style) && !this.header();
	}

	private readSelection(): Range | null {
		const sel = this.el.ownerDocument.getSelection();
		if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) return null;
		if (!this.el.contains(sel.anchorNode) || !this.el.contains(sel.focusNode)) return null;
		const root = mini(this.el);
		return {
			start: posFromDom(root, mini(sel.anchorNode), sel.anchorOffset),
			end: posFromDom(root, mini(sel.focusNode), sel.focusOffset),
		};
	}

	/** The selection, or the last one inside the editor (a toolbar click may have taken focus). */
	private currentSelection(): Range {
		return this.readSelection() ?? this.lastSel;
	}

	private writeSelection(r: Range): void {
		const sel = this.el.ownerDocument.getSelection();
		if (!sel) return;
		const root = mini(this.el);
		const a = domFromPos(root, r.start);
		const f = domFromPos(root, r.end);
		sel.setBaseAndExtent(a.node as unknown as Node, a.offset, f.node as unknown as Node, f.offset);
		this.lastSel = r;
		this.selKnown = true;
	}

	private pushHistory(typing: boolean): void {
		const now = Date.now();
		const merge = typing && now - this.lastTypingAt < TYPING_MERGE_MS && this.undoStack.length > 0;
		this.lastTypingAt = typing ? now : 0;
		if (merge) return;
		this.undoStack.push({ blocks: this.blocks, sel: this.lastSel });
		if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
		this.redoStack = [];
	}

	/** Sets the model, re-renders and restores the selection. */
	private change(blocks: TextBlock[], sel: Range, typing = false, render = true): void {
		this.pushHistory(typing);
		this.blocks = blocks;
		if (render && this.composing) {
			// Replacing the DOM would break the composition: re-render at its end
			this.renderDeferred = true;
			this.lastSel = sel;
		} else if (render) {
			this.render();
			this.writeSelection(sel);
		} else {
			this.lastSel = sel;
			this.updateDirection();
		}
		this.opts.onChange(blocks);
		this.emitSelection(sel);
	}

	private restore(from: Snapshot[], to: Snapshot[]): void {
		const snap = from.pop();
		if (!snap) return;
		to.push({ blocks: this.blocks, sel: this.currentSelection() });
		this.blocks = snap.blocks;
		this.lastTypingAt = 0;
		this.render();
		this.writeSelection(snap.sel);
		this.opts.onChange(this.blocks);
		this.emitSelection(snap.sel);
	}

	/**
	 * Reads the DOM into the model. Shortcuts only after an insertion, so a
	 * deletion that leaves "# " never turns a line into a heading.
	 */
	private sync(shortcuts: boolean, marked?: (blocks: TextBlock[], sel: Range) => TextBlock[] | null): void {
		let blocks = readBlocks(mini(this.el));
		let sel = this.readSelection() ?? this.lastSel;
		let shortcut = false;
		const withMarks = marked?.(blocks, sel);
		if (withMarks) {
			blocks = withMarks;
			shortcut = true;
		}
		if (shortcuts && collapsed(sel)) {
			const r = applyShortcuts(blocks, sel.end);
			if (r) {
				blocks = r.blocks;
				sel = { start: r.pos, end: r.pos };
				shortcut = true;
				if (r.marks) this.continueWith(r.marks, r.pos);
			}
		}
		const rerender =
			shortcut || !isCanonical(mini(this.el)) || this.headerMissing() || structureKey(blocks) !== this.renderedKey;
		if (!rerender && JSON.stringify(blocks) === JSON.stringify(this.blocks)) return;
		this.change(blocks, sel, !shortcut, rerender);
	}

	/** Marks for text typed at the caret: the run before it plus the pending marks. */
	private typingMarks(sel: Range): Mark {
		const base = model.marksAt(this.blocks, sel);
		const out: Mark & Record<string, unknown> = {};
		for (const [k, v] of Object.entries(base)) if (v !== undefined && v !== 'mixed') out[k] = v;
		for (const [k, v] of Object.entries(this.pending)) {
			if (v === null || v === undefined || v === false) delete out[k];
			else out[k] = v;
		}
		return out;
	}

	private hasPending(): boolean {
		return Object.keys(this.pending).length > 0;
	}

	private clearPending(): void {
		this.pending = {};
		this.pendingAt = null;
	}

	/** After an inline shortcut: typing at `pos` goes on with the marks from before it. */
	private continueWith(marks: Mark, pos: Pos): void {
		this.pending = {};
		for (const [k, v] of Object.entries(marks)) this.pending[k as keyof Mark] = v ?? null;
		this.pendingAt = pos;
	}

	/** Replaces the selection by text through the model (pending marks, line breaks). */
	private insertAt(sel: Range, text: string, shortcuts: boolean): void {
		const marks = this.typingMarks({ start: ordered(sel).start, end: ordered(sel).start });
		const del = collapsed(sel) ? { blocks: this.blocks, pos: sel.start } : deleteRange(this.blocks, sel);
		let r = model.insertText(del.blocks, del.pos, text, marks);
		const shortcut = shortcuts ? applyShortcuts(r.blocks, r.pos) : null;
		if (shortcut) r = shortcut;
		this.clearPending();
		if (shortcut?.marks) this.continueWith(shortcut.marks, shortcut.pos);
		this.change(r.blocks, { start: r.pos, end: r.pos }, true);
	}

	private onBeforeInput(e: InputEvent): void {
		// The commit of a composition is the browser's; the marks follow in finishComposition
		if (e.isComposing || this.composing || this.finishing) return;
		if (e.inputType === 'insertFromDrop') {
			e.preventDefault();
			this.onDrop(e);
			return;
		}
		const sel = this.readSelection();
		if (!sel) return;
		this.lastSel = sel;
		switch (e.inputType) {
			case 'insertParagraph': {
				e.preventDefault();
				const del = collapsed(sel) ? { blocks: this.blocks, pos: sel.start } : deleteRange(this.blocks, sel);
				const r = model.splitBlock(del.blocks, del.pos);
				this.clearPending();
				this.change(r.blocks, { start: r.pos, end: r.pos });
				return;
			}
			case 'insertLineBreak':
				e.preventDefault();
				this.insertAt(sel, '\n', false);
				return;
			case 'insertText':
				if (this.hasPending() && e.data) {
					e.preventDefault();
					this.insertAt(sel, e.data, true);
				}
				return;
			case 'deleteContentBackward':
			case 'deleteWordBackward':
			case 'deleteSoftLineBackward':
			case 'deleteHardLineBackward':
				// At a block start the model joins blocks or ends a list or heading
				if (collapsed(sel) && sel.start.offset === 0) {
					e.preventDefault();
					const r = model.deleteBackward(this.blocks, sel.start);
					if (r.blocks !== this.blocks) this.change(r.blocks, { start: r.pos, end: r.pos });
				}
				return;
			case 'deleteContentForward':
			case 'deleteWordForward':
			case 'deleteSoftLineForward':
			case 'deleteHardLineForward': {
				// At a block end the next block joins this one, which keeps its type
				const b = this.blocks[sel.start.block];
				if (collapsed(sel) && b && sel.start.offset >= model.blockText(b).length) {
					e.preventDefault();
					const r = model.deleteForward(this.blocks, sel.start);
					if (r.blocks !== this.blocks) this.change(r.blocks, { start: r.pos, end: r.pos });
				}
				return;
			}
			case 'formatBold':
			case 'formatItalic':
			case 'formatUnderline':
			case 'formatStrikeThrough': {
				e.preventDefault();
				const key = { formatBold: 'bold', formatItalic: 'italic', formatUnderline: 'underline', formatStrikeThrough: 'strike' }[
					e.inputType
				] as (typeof FLAGS)[number];
				this.applyMark({ [key]: true });
				return;
			}
			case 'historyUndo':
				e.preventDefault();
				this.restore(this.undoStack, this.redoStack);
				return;
			case 'historyRedo':
				e.preventDefault();
				this.restore(this.redoStack, this.undoStack);
				return;
		}
	}

	/**
	 * The end of an IME composition (also Android keyboards composing Latin
	 * text): the composed text gets the pending marks (bold or a colour chosen
	 * at the caret, a preset's italic, the reset after a shortcut), then the
	 * shortcuts and the edits that waited for it run. A cancelled composition
	 * (no data) applies no shortcut and no marks.
	 */
	private onCompositionEnd(e: CompositionEvent): void {
		this.composing = false;
		this.finishing = { done: !!e.data, at: this.pendingAt, pending: this.hasPending() ? { ...this.pending } : null };
		// The browser may still commit the text (an input after compositionend): read the DOM after that
		if (this.finishTimer !== null) window.clearTimeout(this.finishTimer);
		this.finishTimer = window.setTimeout(() => this.finishComposition(), 0);
	}

	/**
	 * After a composition (also Android keyboards composing Latin text), from
	 * a fresh read of the DOM: the composed text gets the pending marks (bold
	 * or a colour chosen at the caret, a preset's italic, the reset after a
	 * shortcut), then the shortcuts and the edits that waited for it run. A
	 * cancelled composition (no data) applies no shortcut and no marks.
	 */
	private finishComposition(): void {
		if (this.finishTimer !== null) window.clearTimeout(this.finishTimer);
		this.finishTimer = null;
		const f = this.finishing;
		this.finishing = null;
		if (!f || this.composing) return;
		const before = this.blocks;
		this.sync(f.done, (blocks) => {
			if (!f.done || !f.pending || !f.at) return null;
			const range = composedRange(before, blocks, f.at);
			if (!range) return null;
			this.clearPending();
			return model.setMarks(blocks, range, f.pending);
		});
		const edits = this.deferredEdits;
		this.deferredEdits = [];
		for (const op of edits) {
			const sel = this.currentSelection();
			this.change(op(this.blocks, sel), sel);
		}
		if (this.renderDeferred) {
			const sel = this.currentSelection();
			this.render();
			this.writeSelection(sel);
		}
	}

	private onInput(e: InputEvent): void {
		if (e.isComposing || this.composing) return;
		if (this.finishing) {
			// The input that commits the composition: now the DOM holds the final text
			this.finishComposition();
			return;
		}
		this.sync(e.inputType === 'insertText');
	}

	private onKeyDown(e: KeyboardEvent): void {
		if (e.isComposing || this.handledKeys.has(e)) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			this.opts.onCommit();
		} else if (e.key === 'Tab') {
			e.preventDefault();
			e.stopPropagation();
			if (e.shiftKey) this.outdent();
			else this.indent();
		} else {
			// Reached only where no keymap took the key first (outside Obsidian's view scope)
			this.handleShortcut(e);
		}
	}

	private onPaste(e: ClipboardEvent): void {
		e.preventDefault();
		this.insertPlain(e.clipboardData?.getData('text/plain') ?? '', ordered(this.currentSelection()));
	}

	/** Pasted or dropped text: `text/plain` only, read as Markdown. */
	private insertPlain(text: string, at: Range): void {
		if (!text) return;
		const r = spliceBlocks(this.blocks, at, fromMarkdown(text.replace(/\r\n?/g, '\n')));
		this.clearPending();
		this.change(r.blocks, { start: r.pos, end: r.pos });
	}

	/** Drop: only its `text/plain`, spliced in at the drop point. */
	private onDrop(e: InputEvent): void {
		const text = e.dataTransfer?.getData('text/plain') ?? '';
		const target = e.getTargetRanges()[0];
		const root = mini(this.el);
		let at = this.currentSelection();
		if (target && this.el.contains(target.startContainer)) {
			at = {
				start: posFromDom(root, mini(target.startContainer), target.startOffset),
				end: posFromDom(root, mini(target.endContainer), target.endOffset),
			};
		}
		// The dragged text was already removed (deleteByDrag) and the DOM read back.
		this.sync(false);
		this.insertPlain(text, ordered(at));
	}

	/** Files, images or HTML without plain text are never dropped in. */
	private onDropEvent(e: DragEvent): void {
		const types = Array.from(e.dataTransfer?.types ?? []);
		if (!types.includes('text/plain')) e.preventDefault();
	}

	private onCopy(e: ClipboardEvent, cut: boolean): void {
		const sel = this.readSelection();
		if (!sel || collapsed(sel) || !e.clipboardData) return;
		e.preventDefault();
		e.clipboardData.setData('text/plain', toMarkdown(sliceBlocks(this.blocks, sel)));
		if (cut) {
			const r = deleteRange(this.blocks, sel);
			this.change(r.blocks, { start: r.pos, end: r.pos });
		}
	}

	/** A tap on a checkbox marker toggles it. */
	private onPointerDown(e: PointerEvent): void {
		const target = e.target;
		if (!(target instanceof HTMLElement) || target.parentElement !== this.el) return;
		if (target.dataset.list !== 'check') return;
		const cs = target.ownerDocument.defaultView?.getComputedStyle(target);
		if (!cs) return;
		const rtl = cs.direction === 'rtl';
		const pad = parseFloat(rtl ? cs.paddingRight : cs.paddingLeft) || 0;
		const inMarker = rtl ? e.offsetX > target.clientWidth - pad : e.offsetX < pad;
		if (!inMarker) return;
		e.preventDefault();
		const index = Array.prototype.indexOf.call(this.el.children, target) - (this.header() ? 1 : 0);
		this.edit((blocks) =>
			blocks.map((b, i): TextBlock => {
				if (i !== index || b.type !== 'li') return b;
				const { checked, ...rest } = b;
				return checked ? rest : { ...rest, checked: true };
			}),
		);
	}

	private onSelectionChange(): void {
		const sel = this.readSelection();
		if (!sel) return;
		this.lastSel = sel;
		this.selKnown = true;
		// The caret moves while text is composed: the pending marks wait for compositionend
		if (this.pendingAt && !this.composing && !(collapsed(sel) && samePos(sel.start, this.pendingAt))) this.clearPending();
		this.emitSelection(sel);
	}

	private emitSelection(sel: Range): void {
		const marks = model.marksAt(this.blocks, sel);
		if (collapsed(sel)) {
			const out = marks as Record<string, unknown>;
			for (const [k, v] of Object.entries(this.pending)) out[k] = v === null ? undefined : v;
		}
		this.opts.onSelection(marks, model.blockInfo(this.blocks, sel));
	}
}
