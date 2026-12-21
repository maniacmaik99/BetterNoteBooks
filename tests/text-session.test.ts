import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { BoxSession, TextHistory, TextStore } from '../src/text/text-session';
import { createBox } from '../src/text/text-controller';
import { PageText, TextBlock } from '../src/types';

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
