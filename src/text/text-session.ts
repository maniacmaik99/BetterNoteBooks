import { PageSnapshot } from '../engine/notebook-engine';
import { NotebookPage, PageText, TextBlock } from '../types';
import { isEmpty, normalize } from './text-model';

/** The part of the engine text boxes record undo steps with. */
export interface TextHistory {
	snapshotPage(): PageSnapshot | null;
	/** Records the change since `before`; false when nothing changed. */
	commitPageEdit(before: PageSnapshot): boolean;
}

/** The text boxes of one page. */
export interface TextStore {
	texts(): PageText[];
	setTexts(texts: PageText[]): void;
}

function same(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The undo bookkeeping of editing one box. The whole edit is one step; a
 * frame or design change in between is a step of its own. A box created in
 * the session is added after the snapshot, so an empty one leaves no step.
 */
export class BoxSession {
	/** sync() changed the page since the last recorded step: the file may hold that text. */
	private synced = false;

	private constructor(
		private history: TextHistory,
		private store: TextStore,
		readonly id: string,
		private snap: PageSnapshot | null,
		/** Created in this session and not in `snap` yet. */
		private isNew: boolean,
	) {}

	/** Adds `box` to the page and starts editing it. */
	static create(history: TextHistory, store: TextStore, box: PageText): BoxSession {
		const snap = history.snapshotPage();
		store.setTexts([...store.texts(), box]);
		return new BoxSession(history, store, box.id, snap, true);
	}

	/** Starts editing a box of the page; null when it is missing or locked. */
	static open(history: TextHistory, store: TextStore, id: string): BoxSession | null {
		const box = store.texts().find((b) => b.id === id);
		if (!box || box.isLocked) return null;
		return new BoxSession(history, store, id, history.snapshotPage(), false);
	}

	current(): PageText | undefined {
		return this.store.texts().find((b) => b.id === this.id);
	}

	private replace(next: PageText): void {
		this.store.setTexts(this.store.texts().map((b) => (b.id === next.id ? next : b)));
	}

	private writeText(blocks: TextBlock[]): PageText | undefined {
		const box = this.current();
		if (!box) return undefined;
		if (same(blocks, box.blocks)) return box;
		const next = { ...box, blocks };
		this.replace(next);
		return next;
	}

	/** Puts the text typed so far into the page (for saving); no undo step, never an empty text. */
	sync(blocks: TextBlock[]): void {
		const text = normalize(blocks);
		if (isEmpty(text)) return;
		const before = this.current();
		if (this.writeText(text) !== before) this.synced = true;
	}

	/** An undo step was recorded, or a sync wrote text a save may have stored: the page needs saving. */
	private settle(step: boolean): boolean {
		const dirty = step || this.synced;
		this.synced = false;
		return dirty;
	}

	/**
	 * The box with the text typed so far when the session changed it since
	 * the last recorded step (null otherwise, and for an empty text). Kept
	 * when the file is reloaded from disk while the box is open.
	 */
	edited(blocks: TextBlock[]): PageText | null {
		const text = normalize(blocks);
		const box = this.current();
		if (!box || isEmpty(text)) return null;
		const next = { ...box, blocks: text };
		const original = this.snap?.texts.find((b) => b.id === this.id);
		return original && same(original, next) ? null : next;
	}

	/** A frame or design change as its own undo step; returns the changed box. */
	action(blocks: TextBlock[], mutate: (b: PageText) => PageText): PageText | null {
		const text = normalize(blocks);
		const box = this.current();
		if (!box) return null;
		if (this.isNew && isEmpty(text)) {
			// Still empty: part of creating the box
			const next = mutate(box);
			this.replace(next);
			return next;
		}
		const base = this.writeText(text) ?? box;
		if (this.snap) this.history.commitPageEdit(this.snap);
		const snap = this.history.snapshotPage();
		const next = mutate(base);
		this.replace(next);
		if (snap) this.history.commitPageEdit(snap);
		this.snap = this.history.snapshotPage();
		this.isNew = false;
		// The caller saves after an action
		this.synced = false;
		return next;
	}

	/**
	 * Ends editing; an empty box is removed. True when the page needs saving:
	 * an undo step was recorded, or text written by sync() was changed back.
	 */
	end(blocks: TextBlock[]): boolean {
		const text = normalize(blocks);
		if (isEmpty(text)) this.store.setTexts(this.store.texts().filter((b) => b.id !== this.id));
		else this.restoreIfUnchanged(this.writeText(text));
		return this.settle(this.snap ? this.history.commitPageEdit(this.snap) : false);
	}

	/**
	 * A text synced and then typed back is the box it was at the start: put
	 * that object back, so no empty undo step is recorded.
	 */
	private restoreIfUnchanged(box: PageText | undefined): void {
		const original = box && this.snap?.texts.find((b) => b.id === box.id);
		if (original && original !== box && same(original, box)) this.replace(original);
	}

	/** Deletes the box (no undo step for a box new in this session). True when the page needs saving. */
	remove(): boolean {
		this.store.setTexts(this.store.texts().filter((b) => b.id !== this.id));
		return this.settle(this.snap ? this.history.commitPageEdit(this.snap) : false);
	}
}

/**
 * Puts boxes edited in open sessions into freshly loaded pages (the file was
 * reloaded while typing): a box replaces the one with its id or is added to
 * its page. Returns how many boxes were put back.
 */
export function mergeOpenTexts(pages: NotebookPage[], edits: { pageId: string; box: PageText }[]): number {
	let merged = 0;
	for (const { pageId, box } of edits) {
		const page = pages.find((p) => p.id === pageId);
		if (!page) continue;
		const texts = page.texts ?? [];
		const at = texts.findIndex((b) => b.id === box.id);
		page.texts = at >= 0 ? texts.map((b, i) => (i === at ? box : b)) : [...texts, box];
		merged++;
	}
	return merged;
}
