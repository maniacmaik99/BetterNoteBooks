import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { NotebookDocument, NotebookPage, PageImage, Stroke } from '../src/types';

// Characterization tests for the engine: file round trip and undo/redo.

const stroke = (id: string, x: number): Stroke => ({
	id,
	points: [0, 5, 10].map((d, i) => ({ x: x + d, y: 10 + d, pressure: 0.4, time: i })),
	style: { color: '#123456', width: 2.5, tool: 'pen', smoothing: 0.35, pressureSensitivity: 2, dashStyle: 'dashed', opacity: 0.8 },
	bbox: { minX: x, minY: 10, maxX: x + 10, maxY: 20 },
});
const shape = (): Stroke => ({
	id: 'shape',
	points: [],
	style: { color: '#d92525', width: 2, tool: 'shape', smoothing: 0, hasFill: true, fillColor: '#ffcccc', fillOpacity: 0.25 },
	shape: {
		type: 'circle',
		handles: [{ id: 'h1', x: 50, y: 50, role: 'radius' }],
		isClosed: true,
		center: { x: 50, y: 50 },
		radiusX: 20,
		radiusY: 10,
		rotation: 0.4,
		isLocked: true,
	},
	isLocked: true,
});
const image = (id: string, over: Partial<PageImage> = {}): PageImage => ({ id, src: `data:${id}`, x: 1, y: 2, width: 30, height: 20, ...over });

/** What a user sees of a document; text boxes are compared as "none" when absent or empty. */
function state(doc: NotebookDocument): unknown {
	return JSON.parse(
		JSON.stringify(doc, (key, value: unknown) => (key === 'texts' && Array.isArray(value) && value.length === 0 ? undefined : value)),
	);
}
const pagesState = (e: NotebookEngine) => state({ ...e.getDocument(), updatedAt: 0 });

function fullDocument(): NotebookDocument {
	const engine = new NotebookEngine(undefined, 'a5', 'landscape', 'grid');
	const p1 = engine.getPages()[0]!;
	p1.title = 'Erste Seite';
	p1.strokes.push(stroke('s1', 10), stroke('s2', 100), shape());
	p1.images.push(
		image('i1', { rotation: 0.7, layer: 'front', isLocked: true, vaultPath: 'Notebooks/img/a.png', originalSrc: 'data:o' }),
		image('i2'),
	);
	const p2 = engine.createPage('letter', 'portrait', 'pdf', 'Mathe');
	p2.pdf = { path: 'docs/a.pdf', page: 3 };
	p2.size = { width: 612, height: 792 };
	const p3 = engine.createPage('a4', 'portrait', 'image', 'Mathe', image('bg', { x: 0, y: 0, width: 794, height: 1123 }));
	p3.title = 'Mit Papierbild';
	engine.addGroup('Mathe');
	return engine.getDocument();
}

describe('regression: serialize and deserialize', () => {
	it('round-trips strokes, images, groups, PDF pages and page settings deep-equal', () => {
		const engine = new NotebookEngine(fullDocument());
		const back = NotebookEngine.deserialize(engine.serialize());
		assert.deepEqual(state(back), state(engine.getDocument()));
		const [p1, p2, p3] = back.pages;
		assert.equal(p1!.format, 'a5');
		assert.equal(p1!.orientation, 'landscape');
		assert.equal(p1!.background, 'grid');
		assert.deepEqual(p1!.images[0], image('i1', { rotation: 0.7, layer: 'front', isLocked: true, vaultPath: 'Notebooks/img/a.png', originalSrc: 'data:o' }));
		assert.equal(p1!.strokes[2]!.shape!.rotation, 0.4);
		assert.deepEqual(p2!.pdf, { path: 'docs/a.pdf', page: 3 });
		assert.deepEqual(p2!.size, { width: 612, height: 792 });
		assert.equal(p2!.group, 'Mathe');
		assert.equal(p3!.backgroundImage!.id, 'bg');
		assert.deepEqual(back.groups, ['Standard', 'Mathe']);
	});

	it('round-trips pretty-printed output too', () => {
		const engine = new NotebookEngine(fullDocument());
		assert.deepEqual(state(NotebookEngine.deserialize(engine.serialize(true))), state(engine.getDocument()));
	});

	it('keeps unknown page fields and unknown top-level fields', () => {
		const raw = JSON.parse(new NotebookEngine(fullDocument()).serialize()) as Record<string, unknown> & { pages: Record<string, unknown>[] };
		raw.futureTopLevel = { a: [1, 2, { b: 3 }] };
		raw.pages[0]!.futurePageField = 'keep me';
		raw.pages[1]!.anotherOne = { nested: true };
		const back = NotebookEngine.deserialize(JSON.stringify(raw)) as unknown as typeof raw;
		assert.deepEqual(back.futureTopLevel, { a: [1, 2, { b: 3 }] });
		assert.equal(back.pages[0]!.futurePageField, 'keep me');
		assert.deepEqual(back.pages[1]!.anotherOne, { nested: true });
		// and they survive another save
		const again = JSON.parse(new NotebookEngine(back as unknown as NotebookDocument).serialize()) as typeof raw;
		assert.deepEqual(again.futureTopLevel, { a: [1, 2, { b: 3 }] });
		assert.equal(again.pages[0]!.futurePageField, 'keep me');
	});

	it('fills in missing page fields from defaults on load', () => {
		const doc = NotebookEngine.deserialize(JSON.stringify({ id: 'n', title: 't', pages: [{ title: 'x' }, { id: 'keep', pageNumber: 9 }] }));
		assert.deepEqual(doc.groups, ['Standard']);
		const [a, b] = doc.pages as [NotebookPage, NotebookPage];
		assert.ok(a.id);
		assert.equal(a.format, 'a4');
		assert.equal(a.orientation, 'portrait');
		assert.equal(a.background, 'ruled');
		assert.deepEqual(a.strokes, []);
		assert.deepEqual(a.images, []);
		assert.equal(a.pageNumber, 1);
		assert.equal(b.id, 'keep');
		assert.equal(b.pageNumber, 2, 'numbered by position');
	});

	it('gives images stored as files an empty src', () => {
		const doc = NotebookEngine.deserialize(
			JSON.stringify({ pages: [{ id: 'p', images: [{ id: 'i', vaultPath: 'a.png', x: 0, y: 0, width: 1, height: 1 }], backgroundImage: { id: 'b', x: 0, y: 0, width: 1, height: 1 } }] }),
		);
		assert.equal(doc.pages[0]!.images[0]!.src, '');
		assert.equal(doc.pages[0]!.backgroundImage!.src, '');
	});

	it('rejects a file without pages', () => {
		assert.throws(() => NotebookEngine.deserialize('{"title":"x"}'));
		assert.throws(() => NotebookEngine.deserialize('not json'));
	});

	it('restores a missing group list to the default group', () => {
		assert.deepEqual(NotebookEngine.deserialize('{"pages":[],"groups":[]}').groups, ['Standard']);
	});
});

describe('regression: undo and redo', () => {
	it('undoes and redoes adding a page and keeps the numbering', () => {
		const engine = new NotebookEngine();
		const before = pagesState(engine);
		const added = engine.createPage('a4', 'portrait', 'dotted');
		const afterAdd = pagesState(engine);
		assert.equal(engine.undo()!.type, 'add_page');
		assert.deepEqual(pagesState(engine), before);
		engine.redo();
		assert.deepEqual(pagesState(engine), afterAdd);
		assert.equal(engine.getPages()[1]!.id, added.id);
		assert.deepEqual(engine.getPages().map((p) => p.pageNumber), [1, 2]);
	});

	it('undoes and redoes deleting a page at its old position with its content', () => {
		const engine = new NotebookEngine();
		const p2 = engine.createPage();
		p2.strokes.push(stroke('on-p2', 5));
		engine.createPage();
		const before = pagesState(engine);
		assert.equal(engine.deletePage(p2.id), true);
		assert.deepEqual(engine.getPages().map((p) => p.pageNumber), [1, 2]);
		const afterDelete = pagesState(engine);
		assert.equal(engine.undo()!.type, 'delete_page');
		assert.deepEqual(pagesState(engine), before);
		assert.equal(engine.getPages()[1]!.id, p2.id);
		engine.redo();
		assert.deepEqual(pagesState(engine), afterDelete);
	});

	it('undoes and redoes duplicating a page', () => {
		const engine = new NotebookEngine();
		const p1 = engine.getPages()[0]!;
		p1.strokes.push(stroke('a', 1));
		p1.images.push(image('img', { rotation: 0.3 }));
		const before = pagesState(engine);
		const copy = engine.duplicatePage(p1.id)!;
		assert.equal(copy.strokes.length, 1);
		assert.equal(copy.images.length, 1);
		assert.equal(copy.images[0]!.rotation, 0.3);
		assert.notEqual(copy.id, p1.id);
		assert.equal(copy.pageNumber, 2);
		const afterCopy = pagesState(engine);
		engine.undo();
		assert.deepEqual(pagesState(engine), before);
		engine.redo();
		assert.deepEqual(pagesState(engine), afterCopy);
	});

	it('a duplicated page does not share its strokes or images with the original', () => {
		const engine = new NotebookEngine();
		const p1 = engine.getPages()[0]!;
		p1.strokes.push(stroke('a', 1));
		p1.images.push(image('img'));
		const copy = engine.duplicatePage(p1.id)!;
		copy.strokes[0]!.style.color = '#ffffff';
		copy.images[0]!.x = 999;
		assert.equal(p1.strokes[0]!.style.color, '#123456');
		assert.equal(p1.images[0]!.x, 1);
	});

	it('undoes and redoes a page edit, in order, with several steps', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const states = [pagesState(engine)];
		for (const id of ['a', 'b', 'c']) {
			const snap = engine.snapshotPage(page.id)!;
			page.strokes.push(stroke(id, 1));
			engine.commitPageEdit(snap);
			states.push(pagesState(engine));
		}
		for (let i = 2; i >= 0; i--) {
			engine.undo();
			assert.deepEqual(pagesState(engine), states[i]);
		}
		assert.equal(engine.canUndo(), false);
		for (let i = 1; i <= 3; i++) {
			engine.redo();
			assert.deepEqual(pagesState(engine), states[i]);
		}
		assert.equal(engine.canRedo(), false);
	});

	it('restores exactly the earlier state across a mixed sequence of edits and page operations', () => {
		const engine = new NotebookEngine();
		const p1 = engine.getPages()[0]!;
		const states = [pagesState(engine)];
		const record = () => states.push(pagesState(engine));

		let snap = engine.snapshotPage(p1.id)!;
		p1.strokes.push(stroke('a', 1));
		engine.commitPageEdit(snap);
		record();

		const p2 = engine.createPage('a4', 'portrait', 'blank');
		record();

		snap = engine.snapshotPage(p2.id)!;
		p2.images.push(image('i'));
		engine.commitPageEdit(snap);
		record();

		engine.duplicatePage(p1.id);
		record();

		engine.deletePage(p2.id);
		record();

		snap = engine.snapshotPage(p1.id)!;
		p1.strokes = [];
		engine.commitPageEdit(snap);
		record();

		for (let i = states.length - 2; i >= 0; i--) {
			assert.ok(engine.undo());
			assert.deepEqual(pagesState(engine), states[i], `undo to state ${i}`);
		}
		assert.equal(engine.undo(), null);
		for (let i = 1; i < states.length; i++) {
			assert.ok(engine.redo());
			assert.deepEqual(pagesState(engine), states[i], `redo to state ${i}`);
		}
		assert.equal(engine.redo(), null);
	});

	it('clears the redo stack on a new edit', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		let snap = engine.snapshotPage(page.id)!;
		page.strokes.push(stroke('a', 1));
		engine.commitPageEdit(snap);
		engine.undo();
		assert.equal(engine.canRedo(), true);
		snap = engine.snapshotPage(page.id)!;
		page.strokes.push(stroke('b', 1));
		engine.commitPageEdit(snap);
		assert.equal(engine.canRedo(), false);
		assert.equal(engine.redo(), null);
		assert.deepEqual(page.strokes.map((s) => s.id), ['b']);
	});

	it('clears the redo stack when a page is added or deleted', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const snap = engine.snapshotPage(page.id)!;
		page.strokes.push(stroke('a', 1));
		engine.commitPageEdit(snap);
		engine.undo();
		engine.createPage();
		assert.equal(engine.canRedo(), false);
		engine.undo();
		engine.createPage();
		engine.undo();
		assert.equal(engine.canRedo(), true);
		engine.createPage();
		assert.equal(engine.canRedo(), false);
	});

	it('undoes inserting PDF pages as one step', () => {
		const engine = new NotebookEngine();
		const before = pagesState(engine);
		const created = engine.insertPdfPages(null, 'a.pdf', [
			{ page: 1, size: { width: 595, height: 842 } },
			{ page: 2, size: { width: 595, height: 842 } },
		]);
		assert.equal(created.length, 2);
		assert.equal(engine.getPages().length, 3);
		assert.equal(created[0]!.background, 'pdf');
		assert.deepEqual(created[0]!.pdf, { path: 'a.pdf', page: 1 });
		assert.equal(engine.undo()!.type, 'add_pages');
		assert.deepEqual(pagesState(engine), before);
		engine.redo();
		assert.equal(engine.getPages().length, 3);
		assert.deepEqual(engine.getPages().map((p) => p.pageNumber), [1, 2, 3]);
	});

	it('keeps at most 35 undo steps', () => {
		const engine = new NotebookEngine();
		for (let i = 0; i < 40; i++) engine.createPage();
		let steps = 0;
		while (engine.undo()) steps++;
		assert.equal(steps, 35);
	});

	it('does not record anything for a snapshot of a page that is gone', () => {
		const engine = new NotebookEngine();
		assert.equal(engine.snapshotPage('nope'), null);
	});

	it('recordStrokeAdded and recordImageAdded make one undoable step each', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const s = stroke('s', 1);
		page.strokes.push(s);
		engine.recordStrokeAdded(page.id, s);
		const i = image('i');
		page.images.push(i);
		engine.recordImageAdded(page.id, i);
		engine.undo();
		assert.equal(page.images.length, 0);
		assert.equal(page.strokes.length, 1);
		engine.undo();
		assert.equal(page.strokes.length, 0);
		assert.equal(engine.canUndo(), false);
	});
});
