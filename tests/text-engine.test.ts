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

describe('loading texts: crafted or damaged boxes', () => {
	const load = (texts: unknown) => {
		const engine = new NotebookEngine();
		const doc = JSON.parse(engine.serialize()) as { pages: Record<string, unknown>[] };
		doc.pages[0]!.texts = texts;
		return NotebookEngine.deserialize(JSON.stringify(doc)).pages[0]!.texts;
	};

	it('a texts value that is no array holds no boxes', () => {
		assert.deepEqual(load({ id: 'x' }), []);
		assert.deepEqual(load('boxes'), []);
	});

	it('drops boxes without a valid id, x, y or width', () => {
		const ok = makeText('ok');
		const texts = load([ok, null, 5, { ...ok, id: '' }, { ...ok, x: 'a' }, { ...ok, width: null }, { ...ok, id: 'y', y: undefined }]);
		assert.deepEqual(texts?.map((t) => t.id), ['ok']);
	});

	it('repairs a missing style, blocks and runs with defaults', () => {
		const { style: _s, blocks: _b, ...rest } = makeText('a');
		const [a] = load([rest])!;
		assert.deepEqual(a!.blocks, [{ type: 'p', runs: [{ text: '' }] }]);
		assert.equal(a!.style.padding, 4);
		assert.equal(typeof a!.style.radius, 'number');
	});

	it('repairs broken blocks and runs', () => {
		const [b] = load([{ ...makeText('b'), blocks: [{ type: 'h', level: 9 }, 'x', { type: 'li', list: 'zz', indent: 7, runs: [{ text: 3 }, null] }] }])!;
		assert.deepEqual(b!.blocks, [
			{ type: 'h', level: 1, runs: [{ text: '' }] },
			{ type: 'li', list: 'bullet', indent: 0, runs: [{ text: '' }] },
		]);
	});

	it('clamps sizes, width and padding; keeps x and y finite', () => {
		const t = makeText('c');
		const [c] = load([
			{
				...t,
				x: -5,
				fontSize: 1e9,
				width: 1e9,
				style: { ...t.style, padding: 1e6, borderWidth: -3, backgroundOpacity: 7 },
				blocks: [{ type: 'p', runs: [{ text: 'a', size: 5000 }, { text: 'b', size: 0.01 }, { text: 'c', size: -1 }] }],
			},
		])!;
		assert.equal(c!.x, -5);
		assert.equal(c!.fontSize, 400);
		assert.equal(c!.width, 20000);
		assert.equal(c!.style.padding, 200);
		assert.equal(c!.style.borderWidth, 0);
		assert.equal(c!.style.backgroundOpacity, 1);
		assert.deepEqual(c!.blocks[0]!.runs.map((r) => r.size), [400, 1, undefined]);
		assert.equal(load([{ ...t, width: 2 }])![0]!.width, 40);
	});

	it('keeps a valid callout and its cleaned title, drops an unknown one', () => {
		const t = makeText('d');
		const [d, e] = load([
			{ ...t, style: { ...t.style, callout: 'tip', calloutTitle: 'a\nb' } },
			{ ...t, id: 'e', style: { ...t.style, callout: 'nope', calloutTitle: 'x' } },
		])!;
		assert.equal(d!.style.callout, 'tip');
		assert.equal(d!.style.calloutTitle, 'a b');
		assert.equal(e!.style.callout, undefined);
		assert.equal(e!.style.calloutTitle, undefined);
	});
});
