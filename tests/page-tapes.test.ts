import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import {
	copyTapes, coveredTapeAt, createTape, eraseOnLayers, moveTape, recolorTape, rotateTape, sanitizeTapes, scaleTape,
	tapeAt, tapeBox, tapeInkBox, tapeStrokes, tapesTouched, writeOnLayers,
} from '../src/tape/page-tapes';
import type { NotebookPage, PageTape, Point, Stroke } from '../src/types';

const p = (x: number, y: number): Point => ({ x, y, pressure: 0.5, time: 0 });
const pen = (id: string, points: Point[], over: Partial<Stroke> = {}): Stroke => ({
	id, points, style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 }, ...over,
});
/** A strip from (100,y) to (300,y), 40 px high. */
const strip = (y = 100): PageTape => createTape([p(100, y), p(300, y)], 40, '#FDE9A9');
const none: ReadonlySet<string> = new Set();
const pageWith = (strokes: Stroke[], tapes: PageTape[]) => ({ strokes, tapes }) as unknown as NotebookPage;
const ends = (s: Stroke) => [s.points[0]!, s.points[s.points.length - 1]!];
const box = (id: string, x0: number, y0: number, x1: number, y1: number): Stroke => pen(id, [p(x0, y0), p(x1, y1)], {
	shape: { type: 'rectangle', isClosed: true, handles: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y], i) => ({ id: `c${i}`, x: x!, y: y!, role: 'corner' as const })) },
});

describe('study tape: hit test', () => {
	it('takes the topmost covered strip, and for a tap an open one when none is covered', () => {
		const [a, b] = [strip(100), strip(120)];
		assert.equal(coveredTapeAt([a, b], none, 200, 110), b);
		assert.equal(coveredTapeAt([a, b], new Set([b.id]), 200, 110), a);
		assert.equal(tapeAt([a, b], new Set([b.id]), 200, 110), a);
		assert.equal(tapeAt([a, b], new Set([a.id, b.id]), 200, 110), b);
		assert.equal(tapeAt([a, b], none, 200, 200), null);
		assert.equal(coveredTapeAt(undefined, none, 0, 0), null);
	});
	it('names the strips a line passes over', () => {
		const [a, b] = [strip(100), strip(300)];
		assert.deepEqual(tapesTouched([a, b], [p(200, 0), p(200, 200)]), [a.id]);
		assert.deepEqual(tapesTouched([a, b], [p(200, 300)]), [b.id]);
	});
});

describe('study tape: writing', () => {
	it('leaves a stroke that is all on the page or all on the strip in one piece', () => {
		const t = strip();
		const off = pen('off', [p(100, 200), p(300, 200)]);
		assert.deepEqual(writeOnLayers([t], none, off), { page: [off], tapes: null });
		const on = pen('on', [p(150, 100), p(250, 105)]);
		const r = writeOnLayers([t], none, on);
		assert.deepEqual(r.page, []);
		assert.equal(r.tapes![0]!.strokes[0], on);
		assert.equal(t.strokes.length, 0, 'the history keeps the original');
		assert.equal(r.tapes![0]!.id, t.id);
	});
	it('cuts a stroke at the edge of the strip', () => {
		const t = strip();
		const r = writeOnLayers([t], none, pen('s', [p(200, 40), p(200, 160)]));
		assert.equal(r.page.length, 2);
		assert.equal(r.tapes![0]!.strokes.length, 1);
		const [top, bottom] = ends(r.tapes![0]!.strokes[0]!);
		assert.ok(Math.abs(top!.y - 80) < 0.1 && Math.abs(bottom!.y - 120) < 0.1);
		assert.ok(Math.abs(ends(r.page[0]!)[1]!.y - 80) < 0.1);
		assert.ok(Math.abs(ends(r.page[1]!)[0]!.y - 120) < 0.1);
		const ids = [...r.page, ...r.tapes![0]!.strokes].map((s) => s.id);
		assert.equal(new Set(ids).size, 3);
	});
	it('writes on the page under an open strip', () => {
		const t = strip();
		const s = pen('s', [p(150, 100), p(250, 100)]);
		assert.deepEqual(writeOnLayers([t], new Set([t.id]), s), { page: [s], tapes: null });
	});
	it('writes on the topmost of two strips', () => {
		const [a, b] = [strip(100), strip(110)];
		const r = writeOnLayers([a, b], none, pen('s', [p(150, 105), p(250, 105)]));
		assert.equal(r.tapes![0], a);
		assert.equal(r.tapes![1]!.strokes.length, 1);
	});
	it('never cuts a shape: its centre decides', () => {
		const t = strip();
		const on = box('on', 180, 60, 220, 145);
		assert.equal(writeOnLayers([t], none, on).tapes![0]!.strokes[0], on);
		const off = box('off', 180, 110, 220, 180);
		assert.deepEqual(writeOnLayers([t], none, off), { page: [off], tapes: null });
	});
	it('puts a dot on the strip it lands on', () => {
		const t = strip();
		assert.equal(writeOnLayers([t], none, pen('dot', [p(200, 100)])).tapes![0]!.strokes[0]!.id, 'dot');
	});
});

describe('study tape: erasing', () => {
	for (const mode of ['stroke', 'precision'] as const) {
		it(`${mode}: on a covered strip only what is written on it goes`, () => {
			const t = { ...strip(), strokes: [pen('ink', [p(190, 100), p(210, 100)])] };
			const under = pen('under', [p(190, 101), p(210, 101)]);
			const r = eraseOnLayers(pageWith([under], [t]), none, 200, 100, 15, mode)!;
			assert.equal(r.strokes, null);
			assert.equal(r.tapes![0]!.strokes.length, 0);
			assert.equal(t.strokes.length, 1);
		});
		it(`${mode}: on an open strip only what is under it goes`, () => {
			const t = { ...strip(), strokes: [pen('ink', [p(190, 100), p(210, 100)])] };
			const r = eraseOnLayers(pageWith([pen('under', [p(190, 101), p(210, 101)])], [t]), new Set([t.id]), 200, 100, 15, mode)!;
			assert.equal(r.tapes, null);
			assert.deepEqual(r.strokes, []);
		});
		it(`${mode}: beside the strip, the part hidden under it stays`, () => {
			const t = strip();
			// Runs down from under the strip (80..120) to 160; the eraser at 125 reaches up to 110
			const r = eraseOnLayers(pageWith([pen('s', [p(200, 90), p(200, 160)])], [t]), none, 200, 125, 15, mode)!;
			const hidden = r.strokes![0]!;
			assert.ok(Math.abs(ends(hidden)[0]!.y - 90) < 0.1);
			assert.ok(ends(hidden)[1]!.y > 112, `kept up to the edge, got ${ends(hidden)[1]!.y}`);
			assert.equal(r.strokes!.length, mode === 'stroke' ? 1 : 2);
		});
		it(`${mode}: a stroke or shape that is hidden completely is safe`, () => {
			const strokes = [pen('s', [p(190, 115), p(210, 115)]), box('b', 185, 100, 215, 116)];
			assert.equal(eraseOnLayers(pageWith(strokes, [strip()]), none, 200, 125, 15, mode), null);
		});
	}
	it('spares writing on a lower strip that a higher one hides', () => {
		const low = { ...strip(100), strokes: [pen('ink', [p(190, 100), p(210, 100)])] };
		assert.equal(eraseOnLayers(pageWith([], [low, strip(105)]), none, 200, 100, 10, 'stroke'), null);
	});
	it('whole strokes: a part hidden far away from the eraser stays as well', () => {
		const r = eraseOnLayers(pageWith([pen('s', [p(200, 100), p(200, 600)])], [strip()]), none, 200, 500, 10, 'stroke')!;
		assert.equal(r.strokes!.length, 1);
		assert.ok(ends(r.strokes![0]!)[1]!.y <= 120);
	});
	it('works as before without strips', () => {
		assert.deepEqual(eraseOnLayers(pageWith([pen('s', [p(0, 0), p(20, 0)])], []), none, 10, 0, 5, 'stroke')!.strokes, []);
	});
	it('leaves locked strokes alone', () => {
		assert.equal(eraseOnLayers(pageWith([pen('s', [p(0, 0), p(20, 0)], { isLocked: true })], []), none, 10, 0, 5, 'stroke'), null);
	});
});

describe('study tape: changing strips', () => {
	const written = () => ({ ...strip(), strokes: [pen('ink', [p(150, 100), p(200, 100)])] });
	it('moves, turns and recolours with the writing, without touching the original', () => {
		const t = written();
		const m = moveTape(t, 10, 20);
		assert.deepEqual([m.id, m.points[0]!.x, m.points[0]!.y, m.strokes[0]!.points[0]!.x], [t.id, 110, 120, 160]);
		const turned = rotateTape(t, { x: 100, y: 100 }, Math.PI / 2);
		assert.ok(Math.abs(turned.points[1]!.x - 100) < 1e-6 && Math.abs(turned.points[1]!.y - 300) < 1e-6);
		assert.ok(Math.abs(turned.strokes[0]!.points[0]!.y - 150) < 1e-6);
		assert.equal(recolorTape(t, '#ffffff').color, '#ffffff');
		assert.deepEqual([t.points[0]!.x, t.strokes[0]!.points[0]!.x, t.color], [100, 150, '#FDE9A9']);
	});
	it('gets thicker across its direction only', () => {
		const t = written();
		assert.equal(scaleTape(t, { x: 100, y: 100 }, 2, 1).width, 40);
		assert.equal(scaleTape(t, { x: 100, y: 100 }, 1, 2).width, 80);
		assert.equal(scaleTape(t, { x: 100, y: 100 }, 2, 1).strokes[0]!.points[0]!.x, 200);
	});
	it('copies get ids of their own', () => {
		const t = written();
		const [c] = copyTapes([t], 5, 5);
		assert.notEqual(c!.id, t.id);
		assert.notEqual(c!.strokes[0]!.id, t.strokes[0]!.id);
		assert.equal(c!.points[0]!.x, 105);
	});
	it('knows its boxes and its drawing order', () => {
		const hl = pen('hl', [p(150, 100), p(200, 150)]);
		hl.style.tool = 'highlighter';
		const t = { ...strip(), strokes: [pen('ink', [p(150, 100)]), hl] };
		assert.deepEqual(tapeBox(t), { minX: 80, minY: 80, maxX: 320, maxY: 120 });
		assert.ok(tapeInkBox(t).maxY >= 150);
		assert.deepEqual(tapeStrokes(t).slice(1).map((s) => s.id), ['hl', 'ink']);
		assert.equal(tapeStrokes(t)[0]!.style.color, '#FDE9A9');
	});
});

describe('study tape: notebook', () => {
	it('drops damaged entries on load', () => {
		const good = { ...strip(), strokes: [pen('ok', [p(1, 1)]), { id: 'bad' }, pen('nan', [{ x: NaN, y: 0, pressure: 0, time: 0 }])] };
		const list = sanitizeTapes([good, good, null, 7, { ...good, id: 'a', points: [] }, { ...good, id: 'b', width: -1 }, { ...good, id: 'c', points: [{ x: 1 }] }, { ...good, id: 'd', strokes: 'x', color: 5 }]);
		assert.deepEqual(list.map((t) => t.id), [good.id, 'd']);
		assert.deepEqual(list[0]!.strokes.map((s) => s.id), ['ok']);
		assert.deepEqual([list[1]!.strokes, list[1]!.color], [[], '#FDE9A9']);
		assert.deepEqual(sanitizeTapes('x'), []);
	});
	it('undoes and redoes, and leaves old notebooks without the field', () => {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const plain = engine.snapshotPage(page.id)!;
		page.strokes = [pen('s', [p(1, 1)])];
		engine.commitPageEdit(plain);
		engine.undo();
		assert.equal('tapes' in page, false);
		const snap = engine.snapshotPage(page.id)!;
		page.tapes = [strip()];
		assert.equal(engine.commitPageEdit(snap), true);
		engine.undo();
		assert.deepEqual(page.tapes, []);
		engine.redo();
		assert.equal(page.tapes!.length, 1);
		const copy = engine.duplicatePage(page.id)!;
		assert.notEqual(copy.tapes![0]!.id, page.tapes![0]!.id);
		const again = NotebookEngine.deserialize(engine.serialize());
		assert.equal(again.pages[0]!.tapes!.length, 1);
	});
});

describe('measuring a strip with much writing on it', () => {
	/** A strip whose writing counts how often its points are read. */
	const counted = () => {
		let reads = 0;
		const points = Array.from({ length: 50 }, (_, k) => ({ x: 100 + k, y: 100, pressure: 0.5, time: k }));
		const stroke = { id: 'w', style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 } } as unknown as Stroke;
		Object.defineProperty(stroke, 'points', { enumerable: true, get: () => (reads++, points) });
		const tape: PageTape = { id: 't', points: [{ x: 90, y: 100, pressure: 0.5, time: 0 }, { x: 200, y: 100, pressure: 0.5, time: 1 }], width: 36, color: '#FDE9A9', strokes: [stroke] };
		return { tape, reads: () => reads };
	};
	it('the writing is measured once, however often the strip is shown', () => {
		const { tape, reads } = counted();
		const first = tapeInkBox(tape);
		const after = reads();
		for (let i = 0; i < 20; i++) assert.deepEqual(tapeInkBox(tape), first);
		assert.equal(reads(), after);
	});
	it('changing the returned box does not change the next one', () => {
		const { tape } = counted();
		const first = { ...tapeInkBox(tape) };
		tapeInkBox(tape).minX = -999;
		assert.deepEqual(tapeInkBox(tape), first);
	});
	it('new writing on the strip is measured', () => {
		const { tape } = counted();
		const before = tapeInkBox(tape);
		const more: Stroke = { id: 'n', points: [{ x: 150, y: 400, pressure: 0.5, time: 0 }], style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 } };
		assert.ok(tapeInkBox({ ...tape, strokes: [...tape.strokes, more] }).maxY > before.maxY + 200);
	});
	it('loading gives the writing its true frame, whatever the file says', () => {
		const wrong = { minX: 9e9, minY: 9e9, maxX: 9e9, maxY: 9e9 };
		const [tape] = sanitizeTapes([{ id: 't', points: [{ x: 90, y: 100 }, { x: 200, y: 100 }], width: 36, color: '#FDE9A9', strokes: [{ id: 'w', points: [{ x: 100, y: 100, pressure: 0.5, time: 0 }, { x: 150, y: 110, pressure: 0.5, time: 1 }], style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 }, bbox: wrong }] }]);
		const box = tape!.strokes[0]!.bbox!;
		assert.ok(box.minX <= 100 && box.minX > 90 && box.maxX >= 150 && box.maxX < 160 && box.maxY >= 110 && box.maxY < 120, JSON.stringify(box));
	});
});
