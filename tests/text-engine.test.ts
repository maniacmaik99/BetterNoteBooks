import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { PageText } from '../src/types';

function makeText(id = 't1'): PageText {
	return {
		id,
		x: 10,
		y: 20,
		width: 300,
		blocks: [
			{
				type: 'p',
				align: 'center',
				runs: [
					{
						text: 'Hello',
						bold: true,
						italic: true,
						underline: true,
						strike: true,
						color: '#ff0000',
						highlight: '#ffff00',
						font: 'georgia',
						size: 14,
					},
					{ text: ' world' },
				],
			},
			{ type: 'h', level: 2, align: 'right', runs: [{ text: 'Title' }] },
			{
				type: 'li',
				list: 'check',
				indent: 1,
				checked: true,
				align: 'justify',
				runs: [{ text: 'Item' }],
			},
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: 'b' }] },
			{ type: 'li', list: 'number', indent: 2, align: 'left', runs: [{ text: 'n' }] },
		],
		fontFamily: 'default',
		fontSize: 12,
		color: '#000000',
		style: {
			radius: 6,
			borderColor: '#333333',
			borderWidth: 2,
			background: '#eeeeee',
			backgroundOpacity: 0.5,
			padding: 8,
			preset: 'note',
		},
		rotation: 0.5,
		layer: 'front',
		isLocked: true,
	};
}

describe('text boxes in the engine', () => {
	it('snapshot and undo restore texts', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const snap = engine.snapshotPage(page.id)!;
		page.texts = [...(page.texts ?? []), makeText()];
		assert.equal(engine.commitPageEdit(snap), true);
		engine.undo();
		assert.deepEqual(engine.getPage(page.id)!.texts, []);
		engine.redo();
		assert.equal(engine.getPage(page.id)!.texts?.length, 1);
	});

	it('recordTextAdded records one undo step', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const text = makeText();
		page.texts = [text];
		engine.recordTextAdded(page.id, text);
		engine.undo();
		assert.deepEqual(engine.getPage(page.id)!.texts, []);
		engine.redo();
		assert.equal(engine.getPage(page.id)!.texts?.[0], text);
	});

	it('commitPageEdit with no text change records nothing', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const snap = engine.snapshotPage(page.id)!;
		assert.equal(engine.commitPageEdit(snap), false);
	});

	it('serialize round trip keeps texts', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		page.texts = [makeText()];
		const doc = NotebookEngine.deserialize(engine.serialize());
		assert.deepEqual(doc.pages[0]!.texts, [makeText()]);
	});

	it('a page without texts loads', () => {
		const engine = new NotebookEngine();
		const json = engine.serialize();
		assert.ok(!json.includes('"texts"'));
		const doc = NotebookEngine.deserialize(json);
		assert.deepEqual(doc.pages[0]!.texts ?? [], []);
		const loaded = new NotebookEngine(doc);
		assert.deepEqual(loaded.getPages()[0]!.texts ?? [], []);
	});

	it('duplicatePage copies texts with new ids', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		page.texts = [makeText()];
		const copy = engine.duplicatePage(page.id)!;
		assert.equal(copy.texts?.length, 1);
		assert.notEqual(copy.texts![0]!.id, page.texts[0]!.id);
		assert.deepEqual({ ...copy.texts![0]!, id: 't1' }, page.texts[0]);
		assert.notEqual(copy.texts![0], page.texts[0]);
		assert.notEqual(copy.texts![0]!.blocks, page.texts[0]!.blocks);
	});
});
