import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { drawPdfPage } from '../src/export/notebook-export';
import { PdfDocument, PdfImage } from '../src/export/pdf-writer';
import type { PageImage, Stroke } from '../src/types';
import { splitImageLayers } from '../src/utils/image-layers';

const img = (id: string, layer?: 'front'): PageImage => ({ id, src: 'x', x: 10, y: 10, width: 50, height: 50, ...(layer ? { layer } : {}) });
const stroke: Stroke = {
	id: 's',
	points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 30, pressure: 0.5, time: i })),
	style: { color: '#000', width: 3, tool: 'pen', smoothing: 0 },
};

test('splitImageLayers keeps the order and puts only front images in front', () => {
	const { behind, front } = splitImageLayers([img('a'), img('b', 'front'), img('c'), img('d', 'front')]);
	assert.deepEqual(behind.map((i) => i.id), ['a', 'c']);
	assert.deepEqual(front.map((i) => i.id), ['b', 'd']);
});

// Node has no Path2D: a path that accepts every call is enough here
(globalThis as { Path2D?: unknown }).Path2D ??= class {
	moveTo(): void {}
	lineTo(): void {}
	quadraticCurveTo(): void {}
	bezierCurveTo(): void {}
	arc(): void {}
	ellipse(): void {}
	rect(): void {}
	closePath(): void {}
	addPath(): void {}
};

/** Records the names of drawing calls on a 2D context. */
function recordingContext(calls: string[]): CanvasRenderingContext2D {
	const values: Record<string | symbol, unknown> = { canvas: { width: 100, height: 100 } };
	return new Proxy(values, {
		get: (target, prop) => {
			if (prop in target) return target[prop];
			return (...args: unknown[]) => {
				calls.push(prop === 'drawImage' ? `image:${(args[0] as { id: string }).id}` : String(prop));
				if (prop === 'createLinearGradient' || prop === 'createPattern') return { addColorStop: () => undefined };
				if (prop === 'getLineDash') return [];
				return undefined;
			};
		},
		set: (target, prop, value) => {
			target[prop] = value;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
}

function inkCalls(calls: string[]): number[] {
	return calls.flatMap((c, i) => (c === 'fill' || c === 'stroke' ? [i] : []));
}

test('drawWholePage draws front images over the ink and others under it', () => {
	const page = new NotebookEngine().getPages()[0]!;
	page.background = 'blank';
	page.strokes.push(stroke);
	page.images.push(img('under'), img('over', 'front'));
	const calls: string[] = [];
	drawWholePage(recordingContext(calls), page, 1, (i) => ({ id: i.id, complete: true, naturalWidth: 50 }) as unknown as HTMLImageElement, false);
	const ink = inkCalls(calls);
	assert.ok(ink.length > 0, 'the stroke was drawn');
	assert.ok(calls.indexOf('image:under') < ink[0]!);
	assert.ok(calls.indexOf('image:over') > ink[ink.length - 1]!);
});

test('drawPdfPage draws front images over the ink and others under it', () => {
	const page = new NotebookEngine().getPages()[0]!;
	page.strokes.push(stroke);
	const out = new PdfDocument('t').addPage(794, 1123);
	const calls: string[] = [];
	const spy = out as unknown as Record<string, (...args: unknown[]) => unknown>;
	for (const name of ['fill', 'stroke', 'drawImage'] as const) {
		const original = spy[name]!.bind(out);
		spy[name] = (...args: unknown[]) => {
			calls.push(name === 'drawImage' ? `image:${(args[0] as { tag: string }).tag}` : name);
			return original(...args);
		};
	}
	const pic = (tag: string) => ({ width: 1, height: 1, jpeg: new Uint8Array([0xff, 0xd8]), tag }) as PdfImage & { tag: string };
	drawPdfPage(out, page, [{ image: pic('under'), at: img('under') }, { image: pic('over'), at: img('over', 'front') }], false);
	const ink = inkCalls(calls);
	assert.ok(ink.length > 0, 'the stroke was drawn');
	assert.ok(calls.indexOf('image:under') < ink[0]!);
	assert.ok(calls.indexOf('image:over') > ink[ink.length - 1]!);
});

test('frontImageOverlaps: only images in front that touch the stroke count', async () => {
	const { frontImageOverlaps } = await import('../src/utils/image-layers');
	const box = { minX: 0, minY: 0, maxX: 20, maxY: 20 };
	assert.equal(frontImageOverlaps(box, [img('under')]), false);
	assert.equal(frontImageOverlaps(box, [img('over', 'front')]), true);
	assert.equal(frontImageOverlaps({ minX: 100, minY: 100, maxX: 120, maxY: 120 }, [img('over', 'front')]), false);
});
