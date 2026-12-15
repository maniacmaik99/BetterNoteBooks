import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';
import { annotationPlacement, mergeWithOriginals } from '../src/export/pdf-merge';
import type { NotebookPage } from '../src/types';

test('annotationPlacement puts the upright annotation page onto the CropBox of a rotated page', () => {
	const crop = { x: 10, y: 20, width: 600, height: 800 };
	assert.deepEqual(annotationPlacement(crop, 0), { x: 10, y: 20, rotate: 0 });
	assert.deepEqual(annotationPlacement(crop, 90), { x: 610, y: 20, rotate: 90 });
	assert.deepEqual(annotationPlacement(crop, 180), { x: 610, y: 820, rotate: 180 });
	assert.deepEqual(annotationPlacement(crop, 270), { x: 10, y: 820, rotate: 270 });
	assert.deepEqual(annotationPlacement(crop, -90), { x: 10, y: 820, rotate: 270 });
});

/** All stream contents of a PDF, inflated where possible, as one string. */
function streamsText(bytes: Uint8Array): string {
	const raw = Buffer.from(bytes);
	const out: string[] = [];
	let at = 0;
	for (;;) {
		const start = raw.indexOf('stream', at);
		if (start < 0) break;
		const dataStart = raw[start + 6] === 0x0d ? start + 8 : start + 7;
		const end = raw.indexOf('endstream', dataStart);
		if (end < 0) break;
		const data = raw.subarray(dataStart, end);
		try {
			out.push(inflateSync(data).toString('latin1'));
		} catch {
			out.push(data.toString('latin1'));
		}
		at = end + 9;
	}
	return out.join('\n');
}

async function original(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage([595.5, 842.25]);
	const p2 = doc.addPage([700, 900]);
	p2.setCropBox(10, 20, 595.5, 842.25);
	p2.drawText('MARKER_ORIGINAL', { x: 50, y: 400, size: 12 });
	const uri = doc.context.obj({
		Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10],
		A: { S: 'URI', URI: PDFString.of('https://example.org') },
	});
	const goTo = doc.context.obj({
		Type: 'Annot', Subtype: 'Link', Rect: [20, 20, 30, 30],
		A: { S: 'GoTo', D: [doc.getPage(0).ref, PDFName.of('Fit')] },
	});
	const dest = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [40, 40, 50, 50], Dest: [doc.getPage(0).ref, PDFName.of('Fit')] });
	p2.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(uri), doc.context.register(goTo), doc.context.register(dest)]));
	const p3 = doc.addPage([595.5, 842.25]);
	p3.setRotation(degrees(90));
	return doc.save();
}

async function annotations(sizes: [number, number][]): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (const [w, h] of sizes) {
		const page = doc.addPage([w, h]);
		page.drawText('MARKER_INK', { x: 5, y: 5, size: 8 });
	}
	return doc.save();
}

function page(over: Partial<NotebookPage>): NotebookPage {
	return { id: 'x', pageNumber: 1, title: '', format: 'a4', orientation: 'portrait', background: 'ruled', strokes: [], images: [], ...over };
}

test('mergeWithOriginals puts PDF pages under the ink and keeps other pages as they are', async () => {
	const orig = await original();
	const ink = await annotations([[595.5, 842.25], [595.5, 842.25]]);
	const pages = [
		page({ background: 'pdf', pdf: { path: 'a.pdf', page: 2 }, size: { width: 794, height: 1123 } }),
		page({}),
	];
	let reads = 0;
	const merged = await mergeWithOriginals(ink, pages, async () => {
		reads++;
		return orig;
	});
	const out = await PDFDocument.load(merged);
	assert.equal(out.getPageCount(), 2);
	const crop = out.getPage(0).getCropBox();
	assert.deepEqual([crop.x, crop.y, crop.width, crop.height], [10, 20, 595.5, 842.25]);
	assert.deepEqual(out.getPage(1).getSize(), { width: 595.5, height: 842.25 });
	// pdf-lib writes text as hex strings: <4D41…> Tj
	const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
	const text = streamsText(merged).toUpperCase();
	assert.ok(text.includes(hex('MARKER_ORIGINAL')), 'original page content is kept');
	assert.ok(text.includes(hex('MARKER_INK')), 'annotations are drawn');
	assert.equal(reads, 1);
});

test('links inside the original document are removed, web links stay', async () => {
	const orig = await original();
	const ink = await annotations([[595.5, 842.25]]);
	const merged = await mergeWithOriginals(ink, [page({ background: 'pdf', pdf: { path: 'a.pdf', page: 2 } })], async () => orig);
	const out = await PDFDocument.load(merged);
	const annots = out.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
	assert.equal(annots.size(), 1);
	const kept = annots.lookup(0, PDFDict);
	const action = kept.lookup(PDFName.of('A'), PDFDict);
	assert.equal(action.get(PDFName.of('S')), PDFName.of('URI'));
	assert.equal(out.getPageCount(), 1, 'no pages of the original are pulled in through links');
});

test('a rotated original keeps its rotation', async () => {
	const orig = await original();
	const ink = await annotations([[842.25, 595.5]]);
	const merged = await mergeWithOriginals(ink, [page({ background: 'pdf', pdf: { path: 'a.pdf', page: 3 } })], async () => orig);
	const out = await PDFDocument.load(merged);
	assert.equal(out.getPage(0).getRotation().angle, 90);
});
