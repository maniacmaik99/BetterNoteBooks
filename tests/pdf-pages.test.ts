import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { closestFormat, newPageSize, pageDimensions, pdfPageSize } from '../src/utils/geometry';

test('pdfPageSize converts the CropBox from pt to px and applies the rotation', () => {
	assert.deepEqual(pdfPageSize([0, 0, 595.5, 842.25], 0), { width: 794, height: 1123 });
	assert.deepEqual(pdfPageSize([0, 0, 595.5, 842.25], 90), { width: 1123, height: 794 });
	assert.deepEqual(pdfPageSize([0, 0, 595.5, 842.25], 270), { width: 1123, height: 794 });
	assert.deepEqual(pdfPageSize([10, 20, 605.5, 862.25], 0), { width: 794, height: 1123 });
	assert.deepEqual(pdfPageSize([0, 0, 595.5, 842.25], -90), { width: 1123, height: 794 });
});

test('pageDimensions prefers the page size over format and orientation', () => {
	assert.deepEqual(pageDimensions({ format: 'a4', orientation: 'portrait' }), { width: 794, height: 1123 });
	assert.deepEqual(
		pageDimensions({ format: 'a4', orientation: 'portrait', size: { width: 1280, height: 720 } }),
		{ width: 1280, height: 720 },
	);
});

test('closestFormat picks orientation and the nearest format', () => {
	assert.deepEqual(closestFormat({ width: 1280, height: 720 }), { format: 'a4', orientation: 'landscape' });
	assert.deepEqual(closestFormat({ width: 816, height: 1056 }), { format: 'letter', orientation: 'portrait' });
});

function engineWith(pages: number): NotebookEngine {
	const engine = new NotebookEngine();
	for (let i = 1; i < pages; i++) engine.createPage();
	return engine;
}

test('insertPdfPages inserts after the given page, renumbers, and undoes in one step', () => {
	const engine = engineWith(3);
	const [p1, p2, p3] = engine.getPages();
	const inserted = engine.insertPdfPages(p1!.id, 'Notebooks/IT/Skript.pdf', [
		{ page: 2, size: { width: 1280, height: 720 } },
		{ page: 3, size: { width: 1280, height: 720 } },
	]);
	const pages = engine.getPages();
	assert.deepEqual(pages.map((p) => p.id), [p1!.id, inserted[0]!.id, inserted[1]!.id, p2!.id, p3!.id]);
	assert.deepEqual(pages.map((p) => p.pageNumber), [1, 2, 3, 4, 5]);
	assert.equal(inserted[0]!.background, 'pdf');
	assert.deepEqual(inserted[1]!.pdf, { path: 'Notebooks/IT/Skript.pdf', page: 3 });
	assert.deepEqual(inserted[0]!.size, { width: 1280, height: 720 });
	assert.equal(inserted[0]!.orientation, 'landscape');

	engine.undo();
	assert.deepEqual(engine.getPages().map((p) => p.id), [p1!.id, p2!.id, p3!.id]);
	engine.redo();
	assert.equal(engine.getPages().length, 5);
});

test('insertPdfPages with no page appends at the end', () => {
	const engine = engineWith(1);
	engine.insertPdfPages(null, 'a.pdf', [{ page: 1, size: { width: 794, height: 1123 } }]);
	assert.equal(engine.getPages()[1]!.pdf?.page, 1);
});

test('duplicating a PDF page keeps its PDF and size without sharing them', () => {
	const engine = engineWith(1);
	const [pdfPage] = engine.insertPdfPages(null, 'a.pdf', [{ page: 4, size: { width: 1280, height: 720 } }]);
	const copy = engine.duplicatePage(pdfPage!.id)!;
	assert.deepEqual(copy.pdf, { path: 'a.pdf', page: 4 });
	assert.deepEqual(copy.size, { width: 1280, height: 720 });
	copy.pdf!.path = 'b.pdf';
	assert.equal(pdfPage!.pdf!.path, 'a.pdf');
});

test('a new page after a PDF page gets its size; after a normal page none', () => {
	const engine = engineWith(1);
	const [pdfPage] = engine.insertPdfPages(null, 'a.pdf', [{ page: 1, size: { width: 1280, height: 720 } }]);
	assert.deepEqual(newPageSize(pdfPage), { width: 1280, height: 720 });
	assert.equal(newPageSize(engine.getPages()[0]), undefined);
	assert.equal(newPageSize(undefined), undefined);
	const blank = engine.createPage('a4', 'landscape', 'ruled', undefined, undefined, { size: { width: 1280, height: 720 } });
	assert.deepEqual(blank.size, { width: 1280, height: 720 });
	assert.equal(blank.pdf, undefined);
});
