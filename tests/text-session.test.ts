import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { BoxSession, mergeOpenTexts, TextHistory, TextStore } from '../src/text/text-session';
import { createBox } from '../src/text/text-controller';
import { NotebookPage, PageText, TextBlock } from '../src/types';

const typed = (text: string): TextBlock[] => [{ type: 'p', runs: [{ text }] }];
const empty = typed('');

function setup(existing: PageText[] = []) {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.texts = existing.slice();
	const history: TextHistory = {
		snapshotPage: () => engine.snapshotPage(page.id),
		commitPageEdit: (s) => engine.commitPageEdit(s),
	};
	const store: TextStore = {
		texts: () => page.texts ?? [],
		setTexts: (t) => (page.texts = t),
	};
	return { engine, page, history, store };
}

const newBox = () => createBox({ x: 10, y: 10 }, { font: 'default', size: 12, preset: 'plain', color: '#000000' }, 200);

describe('text session: undo steps', () => {
	it('a new box committed empty is removed and leaves no undo step', () => {
		const { engine, page, history, store } = setup();
		const s = BoxSession.create(history, store, newBox());
		assert.equal(page.texts!.length, 1);
		assert.equal(s.end(empty), false);
		assert.equal(page.texts!.length, 0);
		assert.equal(engine.canUndo(), false);
	});

	it('a new box with text is one undo step that removes it', () => {
		const { engine, page, history, store } = setup();
		const s = BoxSession.create(history, store, newBox());
		assert.equal(s.end(typed('hi')), true);
		assert.deepEqual(page.texts![0]!.blocks, typed('hi'));
		engine.undo();
		assert.equal(page.texts!.length, 0);
		assert.equal(engine.canUndo(), false);
	});

	it('opening and committing an unchanged box reports no change and no step', () => {
		const box = { ...newBox(), blocks: typed('keep') };
		const { engine, history, store } = setup([box]);
		const s = BoxSession.open(history, store, box.id)!;
		assert.equal(s.end(typed('keep')), false);
		assert.equal(engine.canUndo(), false);
	});

	it('emptying an existing box removes it as one step', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { engine, page, history, store } = setup([box]);
		const s = BoxSession.open(history, store, box.id)!;
		assert.equal(s.end(empty), true);
		assert.equal(page.texts!.length, 0);
		engine.undo();
		assert.equal(page.texts![0], box);
	});

	it('a design change on a new, still empty box is part of creating it', () => {
		const { engine, page, history, store } = setup();
		const s = BoxSession.create(history, store, newBox());
		const moved = s.action(empty, (b) => ({ ...b, x: 99 }));
		assert.equal(moved!.x, 99);
		assert.equal(engine.canUndo(), false);
		s.end(typed('t'));
		engine.undo();
		assert.equal(page.texts!.length, 0);
	});

	it('a move after typing records the text first, then the move: two steps', () => {
		const { engine, page, history, store } = setup();
		const s = BoxSession.create(history, store, newBox());
		s.action(typed('a'), (b) => ({ ...b, x: 50 }));
		assert.equal(s.end(typed('a')), false); // nothing after the move
		assert.equal(page.texts![0]!.x, 50);
		engine.undo(); // the move
		assert.equal(page.texts![0]!.x, 10);
		assert.deepEqual(page.texts![0]!.blocks, typed('a'));
		engine.undo(); // the creation with its text
		assert.equal(page.texts!.length, 0);
	});

	it('remove: none for a new box, one step for an existing one', () => {
		const a = setup();
		assert.equal(BoxSession.create(a.history, a.store, newBox()).remove(), false);
		assert.equal(a.engine.canUndo(), false);
		const box = newBox();
		const b = setup([box]);
		assert.equal(BoxSession.open(b.history, b.store, box.id)!.remove(), true);
		b.engine.undo();
		assert.equal(b.page.texts![0], box);
	});

	it('sync writes the text for saving without an undo step; the commit still is one', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { engine, page, history, store } = setup([box]);
		const s = BoxSession.open(history, store, box.id)!;
		s.sync(typed('new'));
		assert.deepEqual(page.texts![0]!.blocks, typed('new'));
		assert.equal(engine.canUndo(), false);
		assert.equal(s.end(typed('new')), true);
		engine.undo();
		assert.equal(page.texts![0], box);
	});

	it('sync never writes an empty text', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { page, history, store } = setup([box]);
		BoxSession.open(history, store, box.id)!.sync(empty);
		assert.equal(page.texts![0], box);
	});

	it('open returns null for a missing or locked box', () => {
		const locked = { ...newBox(), isLocked: true as const };
		const { history, store } = setup([locked]);
		assert.equal(BoxSession.open(history, store, 'nope'), null);
		assert.equal(BoxSession.open(history, store, locked.id), null);
	});
});

describe('text session: a save while editing (sync) is never left stale', () => {
	// The controller schedules a save when end() or remove() returns true
	function saver() {
		let saves = 0;
		return { save: (changed: boolean) => (changed ? saves++ : 0), count: () => saves };
	}

	it('A: new box, "abc" saved meanwhile, then emptied: removed, a save, no undo step', () => {
		const { engine, page, history, store } = setup();
		const saves = saver();
		const s = BoxSession.create(history, store, newBox());
		s.sync(typed('abc'));
		saves.save(s.end(empty));
		assert.equal(page.texts!.length, 0);
		assert.equal(saves.count(), 1);
		assert.equal(engine.canUndo(), false);
	});

	it('B: existing "old", "new" saved meanwhile, typed back to "old": a save, no undo step', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { engine, page, history, store } = setup([box]);
		const saves = saver();
		const s = BoxSession.open(history, store, box.id)!;
		s.sync(typed('new'));
		saves.save(s.end(typed('old')));
		assert.deepEqual(page.texts![0]!.blocks, typed('old'));
		assert.equal(saves.count(), 1);
		assert.equal(engine.canUndo(), false);
	});

	it('remove after a sync of a new box: a save, no undo step', () => {
		const { engine, history, store } = setup();
		const saves = saver();
		const s = BoxSession.create(history, store, newBox());
		s.sync(typed('abc'));
		saves.save(s.remove());
		assert.equal(saves.count(), 1);
		assert.equal(engine.canUndo(), false);
	});

	it('without a sync an unchanged box still needs no save', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { history, store } = setup([box]);
		const saves = saver();
		saves.save(BoxSession.open(history, store, box.id)!.end(typed('old')));
		assert.equal(saves.count(), 0);
	});
});

describe('text session: a reload from disk while a box is open', () => {
	it('edited() is the box with the typed text, null while nothing changed', () => {
		const box = { ...newBox(), blocks: typed('old') };
		const { history, store } = setup([box]);
		const s = BoxSession.open(history, store, box.id)!;
		assert.equal(s.edited(typed('old')), null);
		assert.equal(s.edited(empty), null);
		const e = s.edited(typed('new'))!;
		assert.equal(e.id, box.id);
		assert.deepEqual(e.blocks, typed('new'));
	});

	it('a new box with text counts as edited', () => {
		const { history, store } = setup();
		const s = BoxSession.create(history, store, newBox());
		assert.deepEqual(s.edited(typed('hi'))!.blocks, typed('hi'));
	});

	it('mergeOpenTexts replaces the box with its id or adds it to its page', () => {
		const a = { ...newBox(), id: 'a', blocks: typed('remote') };
		const pages = [{ id: 'p1', texts: [a] }, { id: 'p2' }] as unknown as NotebookPage[];
		const mine = { ...a, blocks: typed('typed') };
		const other = { ...newBox(), id: 'b', blocks: typed('new') };
		assert.equal(mergeOpenTexts(pages, [{ pageId: 'p1', box: mine }, { pageId: 'p2', box: other }, { pageId: 'gone', box: other }]), 2);
		assert.deepEqual(pages[0]!.texts, [mine]);
		assert.deepEqual(pages[1]!.texts, [other]);
	});
});
