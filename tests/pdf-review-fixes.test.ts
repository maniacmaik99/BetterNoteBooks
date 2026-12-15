import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TFile } from 'obsidian';
import { PDFDict, PDFDocument, PDFName, PDFRef, StandardFonts } from 'pdf-lib';
import { PdfBackgroundSlot } from '../src/engine/pdf-background-slot';
import { mergeWithOriginals, unreadablePdfs } from '../src/export/pdf-merge';
import { PdfSource } from '../src/pdf/pdf-source';
import type { NotebookPage } from '../src/types';
import { fakeVault } from './helpers/fake-vault';

test('a PDF render that finishes after the page was hidden is not kept', () => {
	const slot = new PdfBackgroundSlot<string>();
	assert.equal(slot.want('a@2'), true);
	assert.equal(slot.want('a@2'), false, 'the same render is not requested twice');
	slot.release();
	assert.equal(slot.deliver('a@2', 'bitmap'), false);
	assert.equal(slot.bitmap, null);
});

test('a PDF render for the current request is kept, an outdated one is not', () => {
	const slot = new PdfBackgroundSlot<string>();
	slot.want('a@1');
	slot.want('a@2');
	assert.equal(slot.deliver('a@1', 'old'), false);
	assert.equal(slot.deliver('a@2', 'new'), true);
	assert.deepEqual(slot.bitmap, { value: 'new', key: 'a@2' });
	assert.equal(slot.want('a@2'), false, 'a page that has its bitmap does not request it again');
});

function page(over: Partial<NotebookPage>): NotebookPage {
	return { id: 'x', pageNumber: 1, title: '', format: 'a4', orientation: 'portrait', background: 'pdf', strokes: [], images: [], ...over };
}

async function twoTextPages(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (const text of ['ONE', 'TWO']) doc.addPage([595.5, 842.25]).drawText(text, { x: 50, y: 400, size: 12, font });
	return doc.save();
}

async function ink(n: number): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let i = 0; i < n; i++) doc.addPage([595.5, 842.25]);
	return doc.save();
}

function fonts(doc: PDFDocument): number {
	return doc.context.enumerateIndirectObjects().filter(([, obj]) => obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Font')).length;
}

test('fonts shared by the original pages are copied once', async () => {
	const orig = await twoTextPages();
	const pages = [page({ pdf: { path: 'a.pdf', page: 1 } }), page({ pdf: { path: 'a.pdf', page: 2 } })];
	const out = await PDFDocument.load(await mergeWithOriginals(await ink(2), pages, async () => orig));
	assert.equal(out.getPageCount(), 2);
	assert.equal(fonts(out), 1);
});

test('a PDF page used twice becomes two pages, each with its own annotations', async () => {
	const orig = await twoTextPages();
	const pages = [page({ pdf: { path: 'a.pdf', page: 1 } }), page({ pdf: { path: 'a.pdf', page: 1 } })];
	const out = await PDFDocument.load(await mergeWithOriginals(await ink(2), pages, async () => orig));
	assert.equal(new Set(out.getPages().map((p) => p.ref.toString())).size, 2);
});

async function encrypted(): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	doc.addPage([595.5, 842.25]).drawText('SECRET', { x: 50, y: 400, size: 12 });
	// An owner-password PDF: readable without a password, but its streams are encrypted
	const enc = doc.context.register(doc.context.obj({ Filter: 'Standard', V: 2, R: 3, O: 'x', U: 'y', P: -4 }));
	doc.context.trailerInfo.Encrypt = enc as PDFRef;
	return doc.save();
}

test('an encrypted original is not copied: the page keeps its annotation page', async () => {
	const orig = await encrypted();
	const pages = [page({ pdf: { path: 'locked.pdf', page: 1 } })];
	assert.deepEqual([...(await unreadablePdfs(pages, async () => orig))], ['locked.pdf']);
	const out = await PDFDocument.load(await mergeWithOriginals(await ink(1), pages, async () => orig));
	assert.equal(out.getPageCount(), 1);
	assert.equal(fonts(out), 0, 'nothing of the encrypted original is in the export');
});

test('a plain original is not reported as unreadable', async () => {
	const orig = await twoTextPages();
	assert.equal((await unreadablePdfs([page({ pdf: { path: 'a.pdf', page: 1 } }), page({ background: 'ruled' })], async () => orig)).size, 0);
});

test('PDFs no open notebook shows are closed and load again when needed', async () => {
	const vault = fakeVault(['a.pdf', 'b.pdf']);
	(vault.app.vault as unknown as { readBinary: (f: TFile) => Promise<ArrayBuffer> }).readBinary = async () => new ArrayBuffer(8);
	const loads: string[] = [];
	const destroyed: number[] = [];
	let n = 0;
	const lib = {
		getDocument: () => {
			const id = ++n;
			loads.push(String(id));
			return { promise: Promise.resolve({ numPages: 0, getPage: () => Promise.reject(new Error('none')), destroy: async () => void destroyed.push(id) }) };
		},
	};
	const source = new PdfSource(vault.app);
	(source as unknown as { lib: Promise<unknown> }).lib = Promise.resolve(lib);
	await source.info('a.pdf');
	await source.info('b.pdf');
	source.retainOnly(new Set(['a.pdf']));
	await new Promise((r) => setTimeout(r, 0));
	assert.deepEqual(destroyed, [2]);
	await source.info('a.pdf');
	assert.equal(loads.length, 2, 'a.pdf stays open');
	await source.info('b.pdf');
	assert.equal(loads.length, 3, 'b.pdf is loaded again');
});
