import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { Stroke } from '../src/types';

function mkStroke(id: string, xs: number[]): Stroke {
	return {
		id,
		points: xs.map((x, i) => ({ x, y: 10, pressure: 0.5, time: i })),
		style: { color: '#000', width: 2, tool: 'pen', smoothing: 0.35 },
	};
}

describe('NotebookEngine page edits (snapshot undo)', () => {
	it('undoes a precision erase that split one stroke into segments', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const original = mkStroke('orig', [0, 10, 20, 30, 40, 50]);
		page.strokes.push(original);

		const snap = engine.snapshotPage(page.id)!;
		// eraser removes the middle and leaves two segments
		page.strokes = [mkStroke('segA', [0, 10]), mkStroke('segB', [40, 50])];
		assert.equal(engine.commitPageEdit(snap), true);

		const undone = engine.undo();
		assert.equal(undone?.type, 'page_edit');
		assert.deepEqual(page.strokes.map((s) => s.id), ['orig']);

		engine.redo();
		assert.deepEqual(page.strokes.map((s) => s.id), ['segA', 'segB']);
	});

	it('keeps the original z-order when undoing a stroke removal', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		page.strokes.push(mkStroke('a', [0, 1]), mkStroke('b', [0, 1]), mkStroke('c', [0, 1]));

		const snap = engine.snapshotPage(page.id)!;
		page.strokes = page.strokes.filter((s) => s.id !== 'a');
		engine.commitPageEdit(snap);
		engine.undo();
		assert.deepEqual(page.strokes.map((s) => s.id), ['a', 'b', 'c']);
	});

	it('does not record a history step when nothing changed', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const snap = engine.snapshotPage(page.id)!;
		assert.equal(engine.commitPageEdit(snap), false);
		assert.equal(engine.canUndo(), false);
	});

	it('tracks image changes in the same step as stroke changes', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const snap = engine.snapshotPage(page.id)!;
		page.strokes.push(mkStroke('s', [0, 1]));
		page.images.push({ id: 'img', src: 'data:', x: 0, y: 0, width: 10, height: 10 });
		engine.commitPageEdit(snap);

		engine.undo();
		assert.equal(page.strokes.length, 0);
		assert.equal(page.images.length, 0);
		engine.redo();
		assert.equal(page.strokes.length, 1);
		assert.equal(page.images.length, 1);
	});

	it('reports page-level actions so the view can rebuild page canvases', () => {
		const engine = new NotebookEngine();
		const added = engine.createPage();
		const undone = engine.undo();
		assert.equal(undone?.type, 'add_page');
		assert.equal(engine.getPages().length, 1);
		const redone = engine.redo();
		assert.equal(redone?.type, 'add_page');
		assert.equal(engine.getPages()[1]?.id, added.id);
	});
});
