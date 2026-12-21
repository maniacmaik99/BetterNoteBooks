import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { fitToPage } from '../src/engine/stroke-renderer';
import { drawPdfPage, MAX_TEXT_RASTER_PIXELS, MAX_TEXT_RASTER_SIDE, textRasterScale } from '../src/export/notebook-export';
import { packLossless, PdfDocument, pdfColor, splitRgba } from '../src/export/pdf-writer';
import { freeName } from '../src/export/export-target';
import { parsePageRange } from '../src/export/page-range';
import { NotebookPage, PAGE_PATTERNS, PageImage, PageText, Stroke, StrokeStyle } from '../src/types';
import { PdfImage, PdfPage } from '../src/export/pdf-writer';
import { defaultStyle } from '../src/text/presets';
import { getPageDimensions } from '../src/utils/geometry';

const style = (over: Partial<StrokeStyle> = {}): StrokeStyle => ({ color: '#1a56db', width: 3, tool: 'pen', smoothing: 0, ...over });

function wave(y: number, over: Partial<StrokeStyle> = {}): Stroke {
	const points = Array.from({ length: 60 }, (_, i) => ({
		x: 100 + i * 8,
		y: y + Math.sin(i / 4) * 30,
		pressure: 0.2 + (i / 60) * 0.8,
		time: i,
	}));
	return { id: `s${y}`, points, style: style(over) };
}

/** Text of a PDF with its compressed streams unpacked. */
function readable(pdf: Uint8Array): string {
	const raw = Buffer.from(pdf);
	const text = raw.toString('latin1');
	return text.replace(/\/FlateDecode \/Length (\d+) >>\nstream\n/g, (head, length: string, at: number) => {
		const start = at + head.length;
		return `${head}${inflateSync(raw.subarray(start, start + Number(length))).toString('latin1')}\n`;
	});
}

async function samplePdf(): Promise<Uint8Array> {
	const engine = new NotebookEngine();
	const pdf = new PdfDocument('Übung: Größe');
	for (const pattern of PAGE_PATTERNS) {
		const page = engine.createPage('a4', pattern === 'weekly' ? 'landscape' : 'portrait', pattern);
		page.strokes.push(
			wave(200, { pressureSensitivity: 1 }),
			wave(300, { dashStyle: 'dashed', color: '#d92525' }),
			wave(400, { dashStyle: 'dotted', color: '#16a34a' }),
			wave(200, { tool: 'highlighter', color: '#eab308', width: 24 }),
			{ id: 'dot', points: [{ x: 60, y: 60, pressure: 0.5, time: 0 }], style: style({ width: 12 }) },
			{
				id: 'circle',
				points: [],
				style: style(),
				shape: { type: 'circle', handles: [], isClosed: true, center: { x: 300, y: 560 }, radiusX: 120, radiusY: 60, hasFill: true },
			},
		);
		const { width, height } = getPageDimensions(page.format, page.orientation);
		drawPdfPage(pdf.addPage(width, height), page, [], true);
	}
	return pdf.build();
}

describe('PDF export', () => {
	it('writes a well-formed file with correct object offsets', async () => {
		const pdf = await samplePdf();
		if (process.env.PDF_OUT) writeFileSync(process.env.PDF_OUT, pdf);
		const text = Buffer.from(pdf).toString('latin1');
		assert.ok(text.startsWith('%PDF-1.4'));
		const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
		assert.equal(text.slice(xref, xref + 4), 'xref');
		const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
		offsets.forEach((offset, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, offset), `object ${i + 1}`));
		assert.match(text, new RegExp(`/Count ${PAGE_PATTERNS.length} `));
		// A4 in points
		assert.match(text, /\/MediaBox \[0 0 595\.5 842\.25\]/);
	});

	it('keeps strokes as vectors and blends the highlighter', async () => {
		const text = readable(await samplePdf());
		assert.match(text, /\/BM \/Multiply/);
		assert.match(text, /0\.102 0\.337 0\.859 rg/);
		assert.doesNotMatch(text, /NaN|undefined|Infinity/);
		assert.doesNotMatch(text, /\/Subtype \/Image/);
	});

	it('reuses an image that is on several pages', async () => {
		const pdf = new PdfDocument('x');
		const image = { width: 1, height: 1, jpeg: new Uint8Array([1]), alpha: new Uint8Array([128]) };
		pdf.addPage(100, 100).drawImage(image, 0, 0, 10, 10);
		pdf.addPage(100, 100).drawImage(image, 5, 5, 10, 10);
		const text = Buffer.from(await pdf.build()).toString('latin1');
		assert.equal(text.match(/\/Filter \/DCTDecode/g)?.length, 1);
		assert.equal(text.match(/\/SMask /g)?.length, 1);
	});

	it('stores an rgb image losslessly with Flate', async () => {
		const pdf = new PdfDocument('x');
		const image: PdfImage = { width: 1, height: 1, jpeg: new Uint8Array(), rgb: new Uint8Array([255, 0, 0]), alpha: new Uint8Array([128]) };
		pdf.addPage(100, 100).drawImage(image, 0, 0, 10, 10);
		const bytes = await pdf.build();
		const text = Buffer.from(bytes).toString('latin1');
		const dict = /<< \/Type \/XObject \/Subtype \/Image [^>]*\/ColorSpace \/DeviceRGB[^>]*>>/.exec(text)?.[0] ?? '';
		assert.match(dict, /\/FlateDecode/);
		assert.match(dict, /\/SMask /);
		assert.doesNotMatch(text, /\/DCTDecode/);
		// The pixels survive unchanged
		const pixels = readable(bytes);
		assert.ok(pixels.includes('\xff\x00\x00'));
	});

	it('splitRgba keeps colour and opacity apart, also for a semi-transparent pixel', () => {
		const { rgb, alpha } = splitRgba(new Uint8ClampedArray([255, 0, 0, 255, 10, 20, 30, 128, 0, 0, 0, 0]), 3, 1);
		assert.deepEqual([...rgb], [255, 0, 0, 10, 20, 30, 0, 0, 0]);
		assert.deepEqual([...alpha], [255, 128, 0]);
	});

	it('packLossless compresses at once and build() writes the bytes without deflating again', async () => {
		const rgb = new Uint8Array(300).fill(7);
		const alpha = new Uint8Array(100).fill(128);
		const image = await packLossless(10, 10, rgb, alpha);
		assert.equal(image.flate, true);
		assert.deepEqual([...inflateSync(image.rgb!)], [...rgb]);
		assert.deepEqual([...inflateSync(image.alpha!)], [...alpha]);
		const pdf = new PdfDocument('x');
		pdf.addPage(100, 100).drawImage(image, 0, 0, 10, 10);
		const bytes = Buffer.from(await pdf.build());
		const text = bytes.toString('latin1');
		const streams = [...text.matchAll(/\/Subtype \/Image [^>]*\/FlateDecode \/Length (\d+) >>\nstream\n/g)];
		assert.equal(streams.length, 2);
		for (const m of streams) {
			const start = m.index! + m[0].length;
			// One inflate gives the pixels back: compressed once
			const data = inflateSync(bytes.subarray(start, start + Number(m[1])));
			assert.ok(data.length === 300 || data.length === 100);
		}
	});

	it('packLossless keeps the raw pixels without CompressionStream, and build() still writes them', async () => {
		const saved = globalThis.CompressionStream;
		(globalThis as { CompressionStream?: unknown }).CompressionStream = undefined;
		try {
			const rgb = new Uint8Array([255, 0, 0]);
			const image = await packLossless(1, 1, rgb, new Uint8Array([128]));
			assert.equal(image.flate, undefined);
			assert.equal(image.rgb, rgb);
			const pdf = new PdfDocument('x');
			pdf.addPage(100, 100).drawImage(image, 0, 0, 10, 10);
			const text = Buffer.from(await pdf.build()).toString('latin1');
			assert.ok(text.includes('\xff\x00\x00'));
		} finally {
			globalThis.CompressionStream = saved;
		}
	});

	it('textRasterScale keeps 3x for normal boxes and lowers it for huge ones', () => {
		assert.equal(textRasterScale(300, 100), 3);
		const wide = textRasterScale(20000, 50)!;
		assert.ok(Math.ceil(20000 * wide) <= MAX_TEXT_RASTER_SIDE);
		const big = textRasterScale(15000, 15000)!;
		assert.ok(15000 * big * 15000 * big <= MAX_TEXT_RASTER_PIXELS * 1.0001);
		assert.equal(textRasterScale(0, 10), null);
		assert.equal(textRasterScale(100, NaN), null);
	});

	it('draws text boxes in the layer order', () => {
		const calls: string[] = [];
		const ink = '#112233';
		const marker = '#ffee00';
		const fake = {
			width: 794,
			height: 1123,
			strokeStyle: '#000000',
			fillStyle: '#000000',
			drawImage: (image: { tag: string }) => calls.push(image.tag),
			stroke() {
				calls.push(this.strokeStyle === ink ? 'ink' : this.strokeStyle === marker ? 'highlighter' : 'other');
			},
			fill() {
				calls.push(this.fillStyle === ink ? 'ink' : this.fillStyle === marker ? 'highlighter' : 'other');
			},
		};
		const out = new Proxy(fake, {
			get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : () => undefined),
		}) as unknown as PdfPage;
		const pic = (tag: string) => ({ width: 1, height: 1, jpeg: new Uint8Array(), tag }) as unknown as PdfImage;
		const at = (id: string, over: Partial<PageImage> = {}): PageImage => ({ id, src: '', x: 0, y: 0, width: 10, height: 10, ...over });
		const text = (id: string, over: Partial<PageText> = {}): PageText => ({
			id,
			x: 5,
			y: 5,
			width: 100,
			blocks: [],
			fontFamily: 'default',
			fontSize: 12,
			color: '#000',
			style: defaultStyle(),
			...over,
		});
		const p: NotebookPage = {
			id: 'p',
			pageNumber: 1,
			title: '',
			format: 'a4',
			orientation: 'portrait',
			background: 'blank',
			strokes: [wave(100, { color: ink }), wave(200, { tool: 'highlighter', color: marker })],
			images: [],
		};
		const box = { x: 5, y: 5, width: 100, height: 20 };
		drawPdfPage(
			out,
			p,
			[
				{ image: pic('image:front'), at: at('f', { layer: 'front' }) },
				{ image: pic('image:behind'), at: at('b') },
			],
			false,
			[
				{ image: pic('text:front'), at: text('tf', { layer: 'front' }), box },
				{ image: pic('text:behind'), at: text('tb'), box },
			],
		);
		const order = calls.filter((c, i) => c !== 'other' && calls[i - 1] !== c);
		assert.deepEqual(order, ['image:behind', 'text:behind', 'highlighter', 'ink', 'image:front', 'text:front']);
	});

	it('understands the colour notations in use', () => {
		assert.equal(pdfColor('#ff0000'), '1 0 0');
		assert.equal(pdfColor('#0f0'), '0 1 0');
		assert.equal(pdfColor('rgb(0, 0, 255)'), '0 0 1');
		assert.equal(pdfColor('nonsense'), '0 0 0');
	});
});

describe('page selection', () => {
	it('parses ranges and lists', () => {
		assert.deepEqual(parsePageRange('1-3, 5', 6), [1, 2, 3, 5]);
		assert.deepEqual(parsePageRange('5,2,2', 6), [2, 5]);
		assert.deepEqual(parsePageRange('١-٣، ٥', 6), [1, 2, 3, 5]);
		assert.deepEqual(parsePageRange('۲, ३, ৪', 6), [2, 3, 4]);
	});
	it('rejects anything outside the notebook', () => {
		for (const bad of ['', '0', '7', '3-1', '2-9', 'a', '1,,2']) assert.equal(parsePageRange(bad, 6), null, bad);
	});
});

it('paper images are fitted and centred', () => {
	assert.deepEqual(fitToPage(100, 100, 200, 400), { x: 0, y: 100, width: 200, height: 200 });
});

it('exports never reuse a taken name', () => {
	const taken = new Set(['a.pdf', 'a 2.pdf']);
	assert.equal(freeName('a', '.pdf', (p) => taken.has(p)), 'a 3.pdf');
	assert.equal(freeName('b', '.pdf', (p) => taken.has(p)), 'b.pdf');
});
