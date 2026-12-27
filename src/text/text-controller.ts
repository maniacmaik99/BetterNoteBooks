import { App } from 'obsidian';
import { t } from '../i18n';
import { createRotateButton, placeRotateButton, ROTATE_BUTTON_OFFSET } from '../engine/rotate-button';
import { ColorPickerModal } from '../ui/color-picker-modal';
import { Box, placeFloatingBar } from '../utils/floating-bar';
import { pageDimensions } from '../utils/geometry';
import { rotatePoint } from '../utils/rotation';
import { AngleSnap, snapAngle } from '../utils/angle-snap';
import { DEFAULT_TEXT_DEFAULTS, NotebookPage, PageText, TextBoxStyle, TextDefaults } from '../types';
import { FONTS } from './fonts';
import { FormatBarActions, MAX_FONT_SIZE, MIN_FONT_SIZE, TextFormatBar } from './format-bar';
import { boxLayout } from './layout-cache';
import { calloutFields, withCallout, withCalloutTitle } from './callouts';
import { defaultStyle, PRESETS } from './presets';
import { TextEditor } from './text-editor';
import { hitTestBox, Measure } from './text-layout';
import { BlockInfo, isEmpty } from './text-model';
import { BoxSession, TextHistory, TextStore } from './text-session';

type P = { x: number; y: number };

/** The narrowest a box gets, page px. */
export const MIN_BOX_WIDTH = 40;
/** A new box is at least this wide, page px. */
const MIN_NEW_BOX_WIDTH = 120;
/** Distance from the right page edge for a new box, page px. */
const RIGHT_MARGIN = 40;
/** Pointer travel (page px) that turns a tap into a drag. */
const DRAG_SLOP = 6;
/** Pointer travel (screen px) after which a press is no tap (a scroll, a pinch). */
const TAP_SLOP = 10;
/** Typing pauses this long (ms) before a save is requested. */
const TYPING_SAVE_DELAY = 300;

// ── pure helpers (tested) ────────────────────────────────────────────────

/** A new box runs from the tap to the right margin, at least 120 px wide. */
export function defaultBoxWidth(pageWidth: number, x: number): number {
	return Math.max(MIN_NEW_BOX_WIDTH, pageWidth - x - RIGHT_MARGIN);
}

/** Width set by pressing at `startX` and dragging to `x`; null for a tap or a drag to the left. */
export function dragWidth(startX: number, x: number): number | null {
	const d = x - startX;
	if (d < DRAG_SLOP) return null;
	return Math.max(MIN_BOX_WIDTH, d);
}

export interface NewBoxDefaults {
	font: string;
	size: number;
	preset: string;
	color: string;
}

function newId(): string {
	return `text_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

function presetStyle(id: string): TextBoxStyle {
	const p = PRESETS.find((x) => x.id === id);
	return p ? { ...p.style } : defaultStyle();
}

export function createBox(p: P, defaults: NewBoxDefaults, width: number): PageText {
	return {
		id: newId(),
		x: p.x,
		y: p.y,
		width,
		blocks: [{ type: 'p', runs: [{ text: '' }] }],
		fontFamily: defaults.font,
		fontSize: defaults.size,
		color: defaults.color,
		style: presetStyle(defaults.preset),
	};
}

/** Text colour of a new box: the pen colour for the plain design, the preset's own otherwise. */
export function defaultTextColor(presetId: string, penColor: string): string {
	if (presetId === 'plain') return penColor;
	return PRESETS.find((p) => p.id === presetId)?.color ?? penColor;
}

/** In stylus-only mode a finger never creates a box (a resting palm must not spawn boxes). */
export function shouldCreate(e: { pointerType: string }, stylusOnly: boolean): boolean {
	return !(stylusOnly && e.pointerType === 'touch');
}

export function canEdit(box: PageText): boolean {
	return !box.isLocked;
}

/** A new box with another width; sizes never change. */
export function resizeWidth(box: PageText, newWidth: number): PageText {
	return { ...box, width: Math.max(MIN_BOX_WIDTH, newWidth) };
}

/** The Text tool's defaults from settings; old settings without them, or broken values, get the defaults. */
export function textDefaultsOf(settings: { textDefaults?: Partial<TextDefaults> }): TextDefaults {
	const d = settings.textDefaults ?? {};
	const font = FONTS.some((f) => f.id === d.font) ? d.font! : DEFAULT_TEXT_DEFAULTS.font;
	const size =
		typeof d.size === 'number' && Number.isFinite(d.size) && d.size >= MIN_FONT_SIZE && d.size <= MAX_FONT_SIZE
			? d.size
			: DEFAULT_TEXT_DEFAULTS.size;
	const preset = PRESETS.some((p) => p.id === d.preset) ? d.preset! : DEFAULT_TEXT_DEFAULTS.preset;
	return { font, size, preset };
}

// ── controller ───────────────────────────────────────────────────────────

export type { TextHistory } from './text-session';

export interface TextControllerDeps {
	page(): NotebookPage;
	engine: TextHistory;
	/** A page-sized layer inside the page element (page px, scaled with the zoom). */
	overlay: HTMLElement;
	toClient(p: P): P;
	toPage(clientX: number, clientY: number): P;
	requestRender(): void;
	defaults(): NewBoxDefaults;
	stylusOnly(): boolean;
	angleSnap?(): AngleSnap;
	measure(): Measure;
	defaultStack(): string;
	/** Hides the edited box on the canvas (null: none). */
	setEditingId(id: string | null): void;
	/** The page content changed: save, refresh thumbnails. */
	onChanged(): void;
	/** Text is being typed into the open box: request a (debounced) save only, no thumbnails. */
	onTyping?(): void;
	/** Screen px → page px (1 / zoom). */
	uiScale(): number;
	/** The visible part of the page, page px. */
	visibleArea(): Box;
	palette(): string[];
	app?: App;
}

interface Session {
	id: string;
	/** Undo steps of this session. */
	log: BoxSession;
	/** Listeners of handle drags in progress; removed when the session closes. */
	cleanups: (() => void)[];
	editor: TextEditor;
	frame: HTMLElement;
	bar: TextFormatBar;
	rotate: HTMLElement;
	resize: ResizeObserver | null;
	/** Live frame values while a handle is dragged. */
	live: { x: number; y: number; width: number; rotation: number } | null;
}

/** Only one box is edited at a time, across all pages. */
const active: { controller: TextBoxController | null } = { controller: null };

/**
 * A key shortcut for the open text box (Mod+B/I/U, undo, redo) while its
 * editor has the focus; true when handled. The notebook view calls it from
 * its keymap scope: Obsidian's own hotkeys (Mod+B = toggle bold) would take
 * the key before the editor sees it.
 */
export function textEditorShortcut(e: KeyboardEvent): boolean {
	return active.controller?.shortcut(e) ?? false;
}

/**
 * The Text tool on one page: creates, opens and commits boxes and runs the
 * frame (move, width, rotate) and the formatting bar.
 */
export class TextBoxController {
	private session: Session | null = null;
	private lockedBar: { id: string; el: HTMLElement } | null = null;
	private gestureCleanup: (() => void) | null = null;
	private guideEl: HTMLElement | null = null;
	private typingTimer: number | null = null;

	constructor(private deps: TextControllerDeps) {}

	/** See textEditorShortcut. */
	shortcut(e: KeyboardEvent): boolean {
		const editor = this.session?.editor;
		if (!editor || !editor.el.contains(editor.el.ownerDocument.activeElement)) return false;
		return editor.handleShortcut(e);
	}

	isEditing(): string | null {
		return this.session?.id ?? null;
	}

	/** Text-tool pointer down on the page; true when handled. */
	pointerDown(e: PointerEvent, p: P): boolean {
		if (e.pointerType === 'mouse' && e.button !== 0) return false;
		this.cancelGesture();
		this.hideLockedBar();
		const hit = hitTestBox(this.texts(), p.x, p.y, (b) => this.layoutOf(b));
		const open = active.controller;
		if (open) {
			e.preventDefault();
			// A finger only ends editing with a tap: a scroll or a pinch keeps the box open
			if (e.pointerType === 'touch') {
				this.onTap(e, () => this.tapWhileOpen(open, hit, null));
			} else {
				this.tapWhileOpen(open, hit, e);
			}
			return true;
		}
		if (hit) {
			e.preventDefault();
			if (!canEdit(hit)) {
				// Like opening: only a tap, not a press that turns into a scroll
				const id = hit.id;
				this.onTap(e, () => this.showLockedBar(id));
				return true;
			}
			const id = hit.id;
			// Opened on release: the press would otherwise take the focus away again
			this.onTap(e, () => this.openExisting(id));
			return true;
		}
		if (!shouldCreate(e, this.deps.stylusOnly())) return false;
		e.preventDefault();
		this.startCreate(e, p);
		return true;
	}

	/**
	 * A tap while a box is open (here or on another page) commits it. On
	 * another box of this page it opens that one: at once after a finger
	 * tap (`press` null), on release after a pen or mouse press.
	 */
	private tapWhileOpen(open: TextBoxController, hit: PageText | null, press: PointerEvent | null): void {
		const editing = open.isEditing();
		open.commit();
		if (!hit || (open === this && hit.id === editing)) return;
		const id = hit.id;
		if (!canEdit(hit)) {
			if (press) this.onTap(press, () => this.showLockedBar(id));
			else this.showLockedBar(id);
			return;
		}
		if (press) this.onTap(press, () => this.openExisting(id));
		else this.openExisting(id);
	}

	/** Toolbar palette colour while editing: the text colour of the selection or of what is typed next. */
	applyColor(hex: string): void {
		const s = this.session;
		if (!s) return;
		s.editor.applyMark({ color: hex });
		s.editor.focus();
	}

	/** Ends a press-and-drag that has not created a box yet (e.g. a long press opened the menu). */
	cancelGesture(): void {
		this.gestureCleanup?.();
		this.gestureCleanup = null;
		this.guideEl?.remove();
		this.guideEl = null;
	}

	/** Keeps the bar and handles in place after a scroll or zoom. */
	refreshChrome(): void {
		this.placeChrome();
		if (this.lockedBar) this.placeLockedBar();
	}

	/** Ends editing: writes the text into the box (one undo step); an empty box is removed. */
	commit(): void {
		this.hideLockedBar();
		const s = this.session;
		if (!s) return;
		s.bar.flushFields();
		const blocks = s.editor.getBlocks();
		this.closeSession(s);
		if (s.log.end(blocks)) this.changed();
	}

	/**
	 * The open box with the text typed so far, when the session changed it
	 * (for a reload from disk while typing); null otherwise.
	 */
	openEdit(): PageText | null {
		const s = this.session;
		return s ? s.log.edited(s.editor.getBlocks()) : null;
	}

	/** Puts the text being typed into the page so a save includes it; editing goes on. */
	syncForSave(): void {
		const s = this.session;
		if (s) s.log.sync(s.editor.getBlocks());
	}

	destroy(): void {
		this.cancelGesture();
		this.commit();
	}

	// ── page data ────────────────────────────────────────────────────────

	private texts(): PageText[] {
		return this.deps.page().texts ?? [];
	}

	private current(id: string): PageText | undefined {
		return this.texts().find((b) => b.id === id);
	}

	private replaceBox(next: PageText): void {
		const page = this.deps.page();
		page.texts = this.texts().map((b) => (b.id === next.id ? next : b));
	}

	private store(): TextStore {
		return {
			texts: () => this.texts(),
			setTexts: (texts) => (this.deps.page().texts = texts),
		};
	}

	private layoutOf(box: PageText) {
		return boxLayout(box, this.deps.measure(), this.deps.defaultStack());
	}

	private changed(): void {
		this.deps.requestRender();
		this.deps.onChanged();
	}

	// ── gestures ─────────────────────────────────────────────────────────

	/** Calls `fn` when this pointer is released (not when it is cancelled). */
	private onRelease(e: PointerEvent, fn: (up: PointerEvent) => void): void {
		const win = activeWindow;
		const id = e.pointerId;
		const up = (ev: PointerEvent) => {
			if (ev.pointerId !== id) return;
			this.cancelGesture();
			if (ev.type === 'pointerup') fn(ev);
		};
		win.addEventListener('pointerup', up, true);
		win.addEventListener('pointercancel', up, true);
		this.gestureCleanup = () => {
			win.removeEventListener('pointerup', up, true);
			win.removeEventListener('pointercancel', up, true);
		};
	}

	/** Like onRelease, but a press that travels (a scroll, a pinch) is no tap. */
	private onTap(e: PointerEvent, fn: () => void): void {
		const win = activeWindow;
		const id = e.pointerId;
		const x = e.clientX;
		const y = e.clientY;
		const move = (ev: PointerEvent) => {
			if (ev.pointerId === id && Math.hypot(ev.clientX - x, ev.clientY - y) > TAP_SLOP) this.cancelGesture();
		};
		win.addEventListener('pointermove', move, true);
		this.onRelease(e, () => fn());
		const releaseCleanup = this.gestureCleanup;
		this.gestureCleanup = () => {
			win.removeEventListener('pointermove', move, true);
			releaseCleanup?.();
		};
	}

	/** Press on empty paper: a tap creates a default-width box, a drag sets the width. */
	private startCreate(e: PointerEvent, start: P): void {
		const win = activeWindow;
		const id = e.pointerId;
		const move = (ev: PointerEvent) => {
			if (ev.pointerId !== id) return;
			const p = this.deps.toPage(ev.clientX, ev.clientY);
			const w = dragWidth(start.x, p.x);
			if (w === null) {
				this.guideEl?.remove();
				this.guideEl = null;
				return;
			}
			this.guideEl ??= this.deps.overlay.createDiv({ cls: 'betternotebook-text-guide' });
			this.guideEl.setCssProps({
				'--bn-text-x': `${start.x}px`,
				'--bn-text-y': `${start.y}px`,
				'--bn-text-width': `${w}px`,
			});
		};
		win.addEventListener('pointermove', move, true);
		this.onRelease(e, (up) => {
			const p = this.deps.toPage(up.clientX, up.clientY);
			const width = dragWidth(start.x, p.x) ?? defaultBoxWidth(pageDimensions(this.deps.page()).width, start.x);
			this.create(start, width);
		});
		const releaseCleanup = this.gestureCleanup;
		this.gestureCleanup = () => {
			win.removeEventListener('pointermove', move, true);
			releaseCleanup?.();
		};
	}

	/** Follows one pointer from a handle; `move` gets the page-px offset from the press. */
	private dragHandle(
		s: Session,
		e: PointerEvent,
		el: HTMLElement,
		move: (dx: number, dy: number) => void,
		end: (moved: boolean) => void,
	): void {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const win = activeWindow;
		const start = this.deps.toPage(e.clientX, e.clientY);
		let moved = false;
		try {
			el.setPointerCapture(e.pointerId);
		} catch {
			// capture unsupported
		}
		el.addClass('is-dragging');
		const stop = () => {
			win.removeEventListener('pointermove', onMove);
			win.removeEventListener('pointerup', onUp);
			win.removeEventListener('pointercancel', onUp);
			el.removeClass('is-dragging');
			s.cleanups = s.cleanups.filter((c) => c !== stop);
		};
		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			if (this.session !== s) return stop();
			const p = this.deps.toPage(ev.clientX, ev.clientY);
			const dx = p.x - start.x;
			const dy = p.y - start.y;
			if (!moved && Math.hypot(dx, dy) < 2) return;
			moved = true;
			move(dx, dy);
		};
		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== e.pointerId) return;
			stop();
			// The session may have closed meanwhile (Esc, undo, another tool)
			if (this.session === s) end(moved && ev.type === 'pointerup');
		};
		s.cleanups.push(stop);
		win.addEventListener('pointermove', onMove);
		win.addEventListener('pointerup', onUp);
		win.addEventListener('pointercancel', onUp);
	}

	// ── sessions ─────────────────────────────────────────────────────────

	private create(at: P, width: number): void {
		this.closeOthers();
		const box = createBox(at, this.deps.defaults(), width);
		this.open(box, BoxSession.create(this.deps.engine, this.store(), box));
		const preset = PRESETS.find((p) => p.id === box.style.preset);
		if (preset?.italic) this.session?.editor.applyMark({ italic: true });
	}

	private openExisting(id: string): void {
		this.closeOthers();
		const log = BoxSession.open(this.deps.engine, this.store(), id);
		const box = this.current(id);
		if (log && box) this.open(box, log);
	}

	/** Only one box is open: commit any other before a session starts (and takes its snapshot). */
	private closeOthers(): void {
		if (active.controller && active.controller !== this) active.controller.commit();
		this.commit();
	}

	private open(box: PageText, log: BoxSession): void {
		active.controller = this;

		const overlay = this.deps.overlay;
		const frame = overlay.createDiv({ cls: 'betternotebook-text-frame' });
		const editor = new TextEditor(overlay, box, {
			defaultStack: this.deps.defaultStack(),
			onChange: (blocks) => {
				editor.el.toggleClass('is-empty', isEmpty(blocks));
				this.typed();
			},
			onCommit: () => this.commit(),
			onSelection: (marks, block: BlockInfo) => this.session?.bar.showMarks(marks, block),
		});
		editor.el.setAttr('data-placeholder', t('text_placeholder'));
		editor.el.toggleClass('is-empty', isEmpty(box.blocks));

		const moveHandle = frame.createDiv({
			cls: 'betternotebook-text-move',
			attr: { 'aria-label': t('text_move'), title: t('text_move') },
		});
		const widthHandle = frame.createDiv({
			cls: 'betternotebook-text-width-handle',
			attr: { 'aria-label': t('text_width'), title: t('text_width') },
		});
		const bar = new TextFormatBar(overlay, box, this.barActions());
		const rotate = this.createRotate();

		const session: Session = { id: box.id, log, cleanups: [], editor, frame, bar, rotate, resize: null, live: null };
		this.session = session;
		if (typeof ResizeObserver !== 'undefined') {
			// The frame follows the editor's height without touching the editor
			const ro = new ResizeObserver(() => this.placeChrome());
			ro.observe(editor.el);
			session.resize = ro;
		}

		moveHandle.addEventListener('pointerdown', (e) => this.startMove(e, moveHandle));
		widthHandle.addEventListener('pointerdown', (e) => this.startWidth(e, widthHandle));

		this.deps.setEditingId(box.id);
		this.placeChrome();
		editor.focus();
	}

	/** Typing marks the notebook unsaved (getViewData syncs the open text); thumbnails follow on commit. */
	private typed(): void {
		if (!this.deps.onTyping || this.typingTimer !== null) return;
		this.typingTimer = window.setTimeout(() => {
			this.typingTimer = null;
			if (this.session) this.deps.onTyping?.();
		}, TYPING_SAVE_DELAY);
	}

	/** Removes the editor and its chrome; the page data is left as it is. */
	private closeSession(s: Session): void {
		if (this.typingTimer !== null) window.clearTimeout(this.typingTimer);
		this.typingTimer = null;
		if (this.session === s) this.session = null;
		if (active.controller === this) active.controller = null;
		for (const stop of s.cleanups.slice()) stop();
		s.resize?.disconnect();
		s.bar.destroy();
		s.rotate.remove();
		s.frame.remove();
		s.editor.destroy();
		this.deps.setEditingId(null);
	}

	/**
	 * A frame or design change: its own undo step. The text typed so far is
	 * recorded first as the session's step. While a new box is still empty the
	 * change is part of creating it (an empty box leaves no step at all).
	 */
	private boxAction(mutate: (b: PageText) => PageText): void {
		const s = this.session;
		if (!s) return;
		const next = s.log.action(s.editor.getBlocks(), mutate);
		if (!next) return;
		s.live = null;
		s.editor.setBox(next);
		s.bar.showBox(next);
		this.placeChrome();
		this.changed();
	}

	private startMove(e: PointerEvent, handle: HTMLElement): void {
		const s = this.session;
		const box = s && this.current(s.id);
		if (!s || !box) return;
		this.dragHandle(
			s,
			e,
			handle,
			(dx, dy) => {
				s.live = { x: box.x + dx, y: box.y + dy, width: box.width, rotation: box.rotation ?? 0 };
				this.showLive(s);
			},
			(moved) => {
				const live = s.live;
				if (!moved || !live) {
					this.dropLive(s);
					return;
				}
				this.boxAction((b) => ({ ...b, x: live.x, y: live.y }));
			},
		);
	}

	private startWidth(e: PointerEvent, handle: HTMLElement): void {
		const s = this.session;
		const box = s && this.current(s.id);
		if (!s || !box) return;
		const rot = box.rotation ?? 0;
		const cos = Math.cos(rot);
		const sin = Math.sin(rot);
		this.dragHandle(
			s,
			e,
			handle,
			(dx, dy) => {
				// Along the box's own x axis; the left edge stays where it is
				const width = Math.max(MIN_BOX_WIDTH, box.width + dx * cos + dy * sin);
				const dw = width - box.width;
				s.live = { x: box.x + (dw / 2) * (cos - 1), y: box.y + (dw / 2) * sin, width, rotation: rot };
				this.showLive(s);
			},
			(moved) => {
				const live = s.live;
				if (!moved || !live) {
					this.dropLive(s);
					return;
				}
				this.boxAction((b) => ({ ...resizeWidth(b, live.width), x: live.x, y: live.y }));
			},
		);
	}

	private createRotate(): HTMLElement {
		let start = 0;
		let base: PageText | null = null;
		let owner: Session | null = null;
		return createRotateButton(this.deps.overlay, {
			toPage: (e) => this.deps.toPage(e.clientX, e.clientY),
			center: () => this.frameGeometry()?.center ?? { x: 0, y: 0 },
			begin: () => {
				const s = this.session;
				owner = s;
				base = s ? (this.current(s.id) ?? null) : null;
				if (!s || !base) return false;
				start = base.rotation ?? 0;
				return true;
			},
			turn: (delta) => {
				const s = this.session;
				if (!s || s !== owner || !base) return 0;
				const rotation = snapAngle(start + delta, this.deps.angleSnap?.());
				s.live = { x: base.x, y: base.y, width: base.width, rotation };
				this.showLive(s);
				return rotation;
			},
			end: () => {
				const s = this.session;
				const live = s?.live;
				const same = s !== null && s === owner;
				base = null;
				owner = null;
				if (!s || !same || !live) return;
				this.boxAction((b) => {
					const next = { ...b };
					if (live.rotation) next.rotation = live.rotation;
					else delete next.rotation;
					return next;
				});
			},
		});
	}

	/** A cancelled handle drag: the editor goes back to the box. */
	private dropLive(s: Session): void {
		const box = this.current(s.id);
		const hadLive = s.live !== null;
		s.live = null;
		if (hadLive && box) s.editor.setBox(box);
		this.placeChrome();
	}

	/** Shows a handle drag on the editor before it is recorded. */
	private showLive(s: Session): void {
		const l = s.live;
		if (!l) return;
		s.editor.el.setCssProps({
			'--bn-text-x': `${l.x}px`,
			'--bn-text-y': `${l.y}px`,
			'--bn-text-width': `${l.width}px`,
			'--bn-text-rotation': `${l.rotation}rad`,
		});
		this.placeChrome();
	}

	// ── chrome: frame, rotate button and bar ─────────────────────────────

	private frameGeometry(): { x: number; y: number; width: number; height: number; rotation: number; center: P } | null {
		const s = this.session;
		const box = s && this.current(s.id);
		if (!s || !box) return null;
		const l = s.live;
		const x = l?.x ?? box.x;
		const y = l?.y ?? box.y;
		const width = l?.width ?? box.width;
		const rotation = l?.rotation ?? box.rotation ?? 0;
		// The editor's own layout height (transforms do not change it)
		const height = s.editor.el.offsetHeight || this.layoutOf(box).height;
		return { x, y, width, height, rotation, center: { x: x + width / 2, y: y + height / 2 } };
	}

	private placeChrome(): void {
		const s = this.session;
		const g = this.frameGeometry();
		if (!s || !g) return;
		s.frame.setCssProps({
			'--bn-text-x': `${g.x}px`,
			'--bn-text-y': `${g.y}px`,
			'--bn-text-width': `${g.width}px`,
			'--bn-text-height': `${g.height}px`,
			'--bn-text-rotation': `${g.rotation}rad`,
		});
		const ui = this.deps.uiScale();
		const at = rotatePoint({ x: g.center.x, y: g.y - ROTATE_BUTTON_OFFSET * ui }, g.center, g.rotation);
		placeRotateButton(s.rotate, at, g.rotation);
		const b = rotatedBounds(g);
		const r = 20 * ui;
		this.placeBar(s.bar.el, {
			minX: Math.min(b.minX, at.x - r),
			minY: Math.min(b.minY, at.y - r),
			maxX: Math.max(b.maxX, at.x + r),
			maxY: Math.max(b.maxY, at.y + r),
		});
		s.bar.placePanel();
	}

	private placeBar(bar: HTMLElement, box: Box): void {
		const ui = this.deps.uiScale();
		const p = placeFloatingBar({
			box,
			barWidth: (bar.offsetWidth || 520) * ui,
			barHeight: (bar.offsetHeight || 34) * ui,
			visible: this.deps.visibleArea(),
			margin: 14 * ui,
			gap: 14 * ui,
		});
		bar.setCssProps({ '--bn-bar-x': `${p.x}px`, '--bn-bar-y': `${p.y}px` });
		bar.toggleClass('is-flipped-below', p.below);
	}

	// ── bar actions ──────────────────────────────────────────────────────

	private barActions(): FormatBarActions {
		const editor = () => this.session?.editor;
		return {
			mark: (mark) => {
				editor()?.applyMark(mark);
				editor()?.focus();
			},
			blockType: (type) => {
				this.session?.bar.closePanel();
				editor()?.setBlockType(type);
				editor()?.focus();
			},
			align: (align) => {
				this.session?.bar.closePanel();
				editor()?.setAlign(align);
				editor()?.focus();
			},
			design: (change) => {
				this.boxAction((b) => {
					const style: TextBoxStyle = { ...b.style, ...change };
					delete style.preset;
					for (const k of Object.keys(style) as (keyof TextBoxStyle)[]) {
						if (style[k] === undefined) delete style[k];
					}
					return { ...b, style };
				});
				editor()?.focus();
			},
			preset: (id) => {
				const p = PRESETS.find((x) => x.id === id);
				if (!p) return;
				// A callout stays a callout: the preset gives the design, the header and bar remain
				this.boxAction((b) => ({ ...b, style: { ...p.style, ...calloutFields(b.style) }, color: p.color }));
				const s = this.session;
				if (p.italic && s && isEmpty(s.editor.getBlocks())) s.editor.applyMark({ italic: true });
				editor()?.focus();
			},
			callout: (type) => {
				this.boxAction((b) => ({ ...b, style: withCallout(b.style, type) }));
				editor()?.focus();
			},
			calloutTitle: (title) => {
				this.boxAction((b) => ({ ...b, style: withCalloutTitle(b.style, title) }));
			},
			toggleLayer: () => {
				this.boxAction((b) => {
					const next = { ...b };
					if (b.layer === 'front') delete next.layer;
					else next.layer = 'front';
					return next;
				});
				editor()?.focus();
			},
			lock: () => this.lockEdited(),
			remove: () => this.removeEdited(),
			pickColor: (initial, done) => {
				const app = this.deps.app;
				if (!app) return;
				new ColorPickerModal(app, initial, (hex) => {
					done(hex);
					editor()?.focus();
				}).open();
			},
			palette: () => this.deps.palette(),
			refocus: () => editor()?.focus(),
		};
	}

	/** Deletes the edited box: one undo step (none for a box created in this session). */
	private removeEdited(): void {
		const s = this.session;
		if (!s) return;
		this.closeSession(s);
		if (s.log.remove()) this.changed();
	}

	private lockEdited(): void {
		const id = this.session?.id;
		if (!id) return;
		this.commit();
		const box = this.current(id);
		if (!box) return;
		this.recordChange(() => this.replaceBox({ ...box, isLocked: true }));
	}

	private recordChange(fn: () => void): void {
		const snap = this.deps.engine.snapshotPage();
		fn();
		if (!snap || this.deps.engine.commitPageEdit(snap)) this.changed();
	}

	// ── locked boxes ─────────────────────────────────────────────────────

	private showLockedBar(id: string): void {
		this.hideLockedBar();
		const el = this.deps.overlay.createDiv({ cls: 'betternotebook-shape-floating-bar betternotebook-text-bar is-locked' });
		el.addEventListener('pointerdown', (e) => {
			e.stopPropagation();
			e.preventDefault();
		});
		const btn = el.createEl('button', {
			cls: 'betternotebook-shape-bar-btn',
			text: `🔓 ${t('text_unlock')}`,
			attr: { type: 'button' },
		});
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			this.hideLockedBar();
			const box = this.current(id);
			if (!box) return;
			const next = { ...box };
			delete next.isLocked;
			this.recordChange(() => this.replaceBox(next));
			this.openExisting(id);
		});
		this.lockedBar = { id, el };
		this.placeLockedBar();
	}

	private placeLockedBar(): void {
		const lb = this.lockedBar;
		const box = lb && this.current(lb.id);
		if (!lb || !box) {
			this.hideLockedBar();
			return;
		}
		const l = this.layoutOf(box);
		this.placeBar(
			lb.el,
			rotatedBounds({
				width: l.width,
				height: l.height,
				rotation: box.rotation ?? 0,
				center: { x: box.x + l.width / 2, y: box.y + l.height / 2 },
			}),
		);
	}

	private hideLockedBar(): void {
		this.lockedBar?.el.remove();
		this.lockedBar = null;
	}
}

function rotatedBounds(g: { width: number; height: number; rotation: number; center: P }): Box {
	const cos = Math.abs(Math.cos(g.rotation));
	const sin = Math.abs(Math.sin(g.rotation));
	const hw = (g.width * cos + g.height * sin) / 2;
	const hh = (g.width * sin + g.height * cos) / 2;
	return { minX: g.center.x - hw, minY: g.center.y - hh, maxX: g.center.x + hw, maxY: g.center.y + hh };
}
