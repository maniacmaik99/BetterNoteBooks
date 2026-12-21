import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { drawPdfPage } from '../src/export/notebook-export';
import { PdfDocument, PdfImage, PdfPage, pdfColor } from '../src/export/pdf-writer';
import { NotebookPage, PageImage, Stroke } from '../src/types';
import { Call, installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

// Characterization tests for the PDF layer order (drawPdfPage) and the PDF writer.

const INK = '#112233';
const MARKER = '#ffee00';

const ink = (): Stroke => ({
	id: 'ink',
	points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 30, pressure: 0.5, time: i })),
	style: { color: INK, width: 3, tool: 'pen', smoothing: 0 },
});
const marker = (): Stroke => ({
	id: 'marker',
	points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 60, pressure: 0.5, time: i })),
	style: { color: MARKER, width: 20, tool: 'highlighter', smoothing: 0 },
});
const placed = (id: string, over: Partial<PageImage> = {}): { image: PdfImage; at: PageImage } => ({
	image: { width: 2, height: 2, jpeg: new Uint8Array([1, 2, 3]), tag: id } as PdfImage,
	at: { id, src: '', x: 10, y: 20, width: 50, height: 40, ...over },
});
const page = (over: Partial<NotebookPage> = {}): NotebookPage => ({
	id: 'p',
	pageNumber: 1,
	title: '',
	format: 'a4',
	orientation: 'portrait',
	background: 'ruled',
	strokes: [],
	images: [],
	...over,
});

function label(c: Call): string | null {
	if (c.op === 'stroke' && c.strokeStyle === '#e2e8f0') return 'pattern';
	if (c.op === 'drawImage') return `image:${(c.args[0] as unknown as { tag: string }).tag}`;
	if ((c.op === 'stroke' && c.strokeStyle === INK) || (c.op === 'fill' && c.fillStyle === INK)) return 'ink';
	if ((c.op === 'stroke' && c.strokeStyle === MARKER) || (c.op === 'fill' && c.fillStyle === MARKER)) return 'highlighter';
	return null;
}

function drawn(p: NotebookPage, images: ReturnType<typeof placed>[], withPattern: boolean) {
	const rec = recordingContext();
	const out = Object.assign(rec.ctx, { width: 794, height: 1123 }) as unknown as PdfPage;
	rec.values.width = 794;
	rec.values.height = 1123;
	drawPdfPage(out, p, images, withPattern);
	const names: string[] = [];
	for (const c of rec.calls) {
		const l = label(c);
		if (l && names[names.length - 1] !== l) names.push(l);
	}
	return { names, calls: rec.calls };
}

describe('regression: drawPdfPage layer order', () => {
	const all = () => ({
		p: page({ strokes: [ink(), marker()] }),
		images: [placed('front', { layer: 'front' }), placed('behind')],
	});

	it('draws pattern, images behind, highlighter, ink, images in front', () => {
		const { p, images } = all();
		assert.deepEqual(drawn(p, images, true).names, ['pattern', 'image:behind', 'highlighter', 'ink', 'image:front']);
	});

	it('leaves out the pattern without withPattern', () => {
		const { p, images } = all();
		assert.deepEqual(drawn(p, images, false).names, ['image:behind', 'highlighter', 'ink', 'image:front']);
	});

	it('keeps several images of a layer in array order', () => {
		const p = page({ background: 'blank' });
		const images = [placed('a'), placed('b', { layer: 'front' }), placed('c'), placed('d', { layer: 'front' })];
		assert.deepEqual(drawn(p, images, true).names, ['image:a', 'image:c', 'image:b', 'image:d']);
	});

	it('draws a blank page with no pattern at all', () => {
		assert.deepEqual(drawn(page({ background: 'blank' }), [], true).names, []);
	});

	it('hands each image its box and rotation to the writer', () => {
		const p = page({ background: 'blank' });
		const images = [placed('turned', { x: 5, y: 6, width: 70, height: 30, rotation: 0.5 }), placed('flat', { x: 1, y: 2, width: 3, height: 4 })];
		const calls = drawn(p, images, true).calls.filter((c) => c.op === 'drawImage');
		assert.deepEqual(calls[0]!.args.slice(1), [5, 6, 70, 30, 0.5]);
		assert.deepEqual(calls[1]!.args.slice(1), [1, 2, 3, 4, 0]);
	});

	it('writes the same order into a real PDF page', () => {
		const doc = new PdfDocument('t');
		const out = doc.addPage(794, 1123);
		const front = placed('front', { layer: 'front' });
		const behind = placed('behind');
		drawPdfPage(out, page({ strokes: [ink(), marker()] }), [front, behind], true);
		const content = out.content;
		const at = (needle: string) => content.indexOf(needle);
		const patternAt = at(`${pdfColor('#e2e8f0')} RG`);
		const markerAt = at(`${pdfColor(MARKER)} RG`);
		const inkAt = at(`${pdfColor(INK)} RG`);
		assert.ok(patternAt > 0 && markerAt > patternAt && inkAt > markerAt, `${patternAt} ${markerAt} ${inkAt}`);
		const dos = [...content.matchAll(/\/(I\d+) Do/g)].map((m) => ({ name: m[1]!, at: m.index! }));
		assert.equal(dos.length, 2);
		// behind image first (I0 is the first image the page named: the one drawn first)
		assert.ok(dos[0]!.at < markerAt, 'image behind comes before the highlighter');
		assert.ok(dos[1]!.at > inkAt, 'image in front comes after the ink');
	});
});

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const opaque = (): PdfImage => ({ width: 3, height: 2, jpeg });
const translucent = (): PdfImage => ({ width: 5, height: 4, jpeg, alpha: new Uint8Array(20).fill(128) });

async function build(fill: (doc: PdfDocument) => void): Promise<{ raw: Buffer; text: string }> {
	const doc = new PdfDocument('Titel');
	fill(doc);
	const raw = Buffer.from(await doc.build());
	return { raw, text: raw.toString('latin1') };
}

describe('regression: PdfDocument', () => {
	it('writes the header, trailer and one /Type /Page per page', async () => {
		const { text } = await build((d) => {
			d.addPage(100, 200);
			d.addPage(300, 400);
			d.addPage(50, 50);
		});
		assert.ok(text.startsWith('%PDF-1.4\n'));
		assert.ok(text.endsWith('%%EOF\n'));
		assert.equal(text.match(/\/Type \/Page /g)?.length, 3);
		assert.equal(text.match(/\/Type \/Pages /g)?.length, 1);
		assert.match(text, /\/Count 3 /);
		assert.match(text, /\/Type \/Catalog/);
		assert.match(text, /\/Producer \(BetterNoteBooks\)/);
	});

	it('sizes pages in points (0.75 per page unit)', async () => {
		const { text } = await build((d) => d.addPage(800, 400));
		assert.match(text, /\/MediaBox \[0 0 600 300\]/);
	});

	it('has an xref table whose offsets point at their objects', async () => {
		const { text } = await build((d) => {
			d.addPage(100, 100).drawImage(opaque(), 0, 0, 10, 10);
			d.addPage(100, 100).drawImage(translucent(), 0, 0, 10, 10);
		});
		const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
		assert.equal(text.slice(xref, xref + 4), 'xref');
		const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
		assert.ok(offsets.length >= 6);
		offsets.forEach((offset, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, offset), `object ${i + 1}`));
		assert.match(text, new RegExp(`xref\\n0 ${offsets.length + 1}\\n`));
		assert.match(text, new RegExp(`/Size ${offsets.length + 1} `));
	});

	it('stores a JPEG image as DCTDecode with its width and height and no SMask when opaque', async () => {
		const { text } = await build((d) => d.addPage(100, 100).drawImage(opaque(), 0, 0, 10, 10));
		assert.equal(text.match(/\/Filter \/DCTDecode/g)?.length, 1);
		assert.match(text, /\/Subtype \/Image \/Width 3 \/Height 2 \/BitsPerComponent 8 \/ColorSpace \/DeviceRGB/);
		assert.doesNotMatch(text, /\/SMask/);
	});

	it('adds a grey soft mask only for images with alpha', async () => {
		const { text, raw } = await build((d) => d.addPage(100, 100).drawImage(translucent(), 0, 0, 10, 10));
		assert.equal(text.match(/\/SMask \d+ 0 R/g)?.length, 1);
		assert.match(text, /\/Width 5 \/Height 4 \/BitsPerComponent 8 \/ColorSpace \/DeviceGray/);
		// the mask object is the one /SMask names, and its bytes are the 20 opacity values
		const id = /\/SMask (\d+) 0 R/.exec(text)![1]!;
		const head = text.indexOf(`${id} 0 obj`);
		const dict = text.slice(head, text.indexOf('stream\n', head));
		const length = Number(/\/Length (\d+)/.exec(dict)![1]);
		const start = head + dict.length + 'stream\n'.length;
		const body = raw.subarray(start, start + length);
		const data = /FlateDecode/.test(dict) ? inflateSync(body) : body;
		assert.deepEqual([...data], new Array(20).fill(128));
	});

	it('stores an image drawn on two pages once', async () => {
		const image = translucent();
		const { text } = await build((d) => {
			d.addPage(100, 100).drawImage(image, 0, 0, 10, 10);
			d.addPage(100, 100).drawImage(image, 20, 20, 30, 30);
		});
		assert.equal(text.match(/\/Filter \/DCTDecode/g)?.length, 1);
		assert.equal(text.match(/\/SMask \d+ 0 R/g)?.length, 1);
		assert.equal(text.match(/\/Type \/Page /g)?.length, 2);
	});

	it('stores two different image objects separately', async () => {
		const { text } = await build((d) => {
			const page = d.addPage(100, 100);
			page.drawImage(opaque(), 0, 0, 10, 10);
			page.drawImage(opaque(), 0, 0, 10, 10);
		});
		assert.equal(text.match(/\/Filter \/DCTDecode/g)?.length, 2);
	});

	it('turns a rotated image about its centre in the content stream', async () => {
		const doc = new PdfDocument('t');
		const out = doc.addPage(100, 100);
		out.drawImage(opaque(), 10, 20, 40, 20, Math.PI / 2);
		// centre (30, 30); a quarter turn: matrix [w cos, w sin, h sin, -h cos, e, f]
		const cm = /(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) cm\n\/I0 Do/.exec(out.content)!;
		const m = cm.slice(1).map(Number);
		const expected = [0, 40, 20, 0, 20, 10];
		m.forEach((v, i) => assert.ok(Math.abs(v - expected[i]!) < 1e-3, `m[${i}]=${v} expected ${expected[i]}`));
	});

	it('writes the title as UTF-16 hex', async () => {
		const { text } = await build((d) => d.addPage(10, 10));
		assert.match(text, /\/Title <FEFF0054006900740065006C>/);
	});
});
