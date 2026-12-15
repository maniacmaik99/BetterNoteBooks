import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { PdfDocument, PdfImage } from '../src/export/pdf-writer';
import { frontImageOverlaps } from '../src/utils/image-layers';
import type { PageImage } from '../src/types';

const pdfImage = { width: 10, height: 10, data: new Uint8Array(300) } as unknown as PdfImage;

function cmOf(content: string): number[] {
	const line = content.split('\n').filter((l) => l.endsWith(' cm')).pop()!;
	return line.split(' ').slice(0, 6).map(Number);
}

test('an unrotated image keeps the old PDF matrix', () => {
	const page = new PdfDocument('t').addPage(200, 200);
	page.drawImage(pdfImage, 10, 20, 100, 50);
	assert.deepEqual(cmOf(page.content), [100, 0, 0, -50, 10, 70]);
});

test('a rotated image is drawn turned about its centre in the PDF', () => {
	const page = new PdfDocument('t').addPage(200, 200);
	page.drawImage(pdfImage, 10, 20, 100, 50, Math.PI / 2);
	// cos 0, sin 1, centre (60,45): [0, 100, 50, 0, 60 - 25, 45 - 50]
	const m = cmOf(page.content);
	const want = [0, 100, 50, 0, 35, -5];
	m.forEach((v, i) => assert.ok(Math.abs(v - want[i]!) < 1e-3, `${i}: ${v} != ${want[i]}`));
});

test('drawWholePage turns a rotated image', () => {
	const page = new NotebookEngine().getPages()[0]!;
	page.background = 'blank';
	page.images.push({ id: 'r', src: 'x', x: 0, y: 0, width: 40, height: 20, rotation: 0.5 });
	const rotations: number[] = [];
	const ctx = new Proxy({ canvas: { width: 100, height: 100 } } as Record<string, unknown>, {
		get: (t, k) =>
			k in t
				? t[k as string]
				: (...args: unknown[]) => {
						if (k === 'rotate') rotations.push(args[0] as number);
						if (k === 'createLinearGradient' || k === 'createPattern') return { addColorStop: () => undefined };
						if (k === 'getLineDash') return [];
						return undefined;
					},
		set: (t, k, v) => {
			t[k as string] = v;
			return true;
		},
	});
	drawWholePage(ctx as unknown as CanvasRenderingContext2D, page, 1, () => ({ complete: true, naturalWidth: 40 }) as unknown as HTMLImageElement, false);
	assert.deepEqual(rotations, [0.5]);
});

test('a stroke over the turned footprint of a front image is found', () => {
	const image: PageImage = { id: 'f', src: '', x: 0, y: 0, width: 100, height: 20, rotation: Math.PI / 2, layer: 'front' };
	// turned upright: covers x 40..60, y -40..60
	assert.equal(frontImageOverlaps({ minX: 45, minY: 50, maxX: 55, maxY: 55 }, [image]), true);
	assert.equal(frontImageOverlaps({ minX: 80, minY: 5, maxX: 95, maxY: 15 }, [image]), false);
});
