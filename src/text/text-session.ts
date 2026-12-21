import { PageSnapshot } from '../engine/notebook-engine';
import { PageText, TextBlock } from '../types';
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
		if (!isEmpty(text)) this.writeText(text);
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
		return next;
	}

	/** Ends editing; an empty box is removed. True when an undo step was recorded. */
	end(blocks: TextBlock[]): boolean {
		const text = normalize(blocks);
		if (isEmpty(text)) this.store.setTexts(this.store.texts().filter((b) => b.id !== this.id));
		else this.writeText(text);
		return this.snap ? this.history.commitPageEdit(this.snap) : false;
	}

	/** Deletes the box. True when an undo step was recorded (none for a box new in this session). */
	remove(): boolean {
		this.store.setTexts(this.store.texts().filter((b) => b.id !== this.id));
		return this.snap ? this.history.commitPageEdit(this.snap) : false;
	}
}
