import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookStore } from '../src/storage/notebook-store';
import { rewritePdfPaths } from '../src/pdf/pdf-references';
import type BetterNotebookPlugin from '../src/main';
import type { NotebookDocument, NotebookPage } from '../src/types';
import { fakeVault } from './helpers/fake-vault';

function pdfPage(path: string, page = 1): NotebookPage {
	return {
		id: `p${page}`, pageNumber: page, title: '', format: 'a4', orientation: 'landscape',
		background: 'pdf', pdf: { path, page }, strokes: [], images: [],
	};
}
function doc(...pages: NotebookPage[]): NotebookDocument {
	return { id: 'd', title: 't', createdAt: 0, updatedAt: 0, version: 1, pages, groups: ['Standard'] };
}

test('rewritePdfPaths follows a renamed file and a renamed folder, nothing else', () => {
	const d = doc(pdfPage('Uni/a.pdf'), pdfPage('Notebooks/IT/b.pdf', 2), pdfPage('Notebooks/IT2/c.pdf', 3));
	assert.equal(rewritePdfPaths(d, 'Uni/a.pdf', 'Notebooks/IT/a.pdf'), true);
	assert.equal(d.pages[0]!.pdf!.path, 'Notebooks/IT/a.pdf');
	assert.equal(rewritePdfPaths(d, 'Notebooks/IT', 'Notebooks/ITS'), true);
	assert.deepEqual(d.pages.map((p) => p.pdf!.path), ['Notebooks/ITS/a.pdf', 'Notebooks/ITS/b.pdf', 'Notebooks/IT2/c.pdf']);
	assert.equal(rewritePdfPaths(d, 'Other/x.pdf', 'Other/y.pdf'), false);
});

test('rewritePdfReferences changes only notebooks that use the PDF, skipping open ones', async () => {
	const vault = fakeVault(['Notebooks/']);
	const uses = JSON.stringify(doc(pdfPage('Uni/a.pdf')));
	const other = JSON.stringify(doc(pdfPage('Uni/z.pdf')));
	vault.write('Notebooks/A.bnp', uses);
	vault.write('Notebooks/IT/B.bnp', other);
	vault.write('Notebooks/IT/Open.bnp', uses);
	const plugin = { settings: { notebooksFolder: 'Notebooks' } } as unknown as BetterNotebookPlugin;
	const store = new NotebookStore(vault.app, plugin);

	const changed = await store.rewritePdfReferences('Uni/a.pdf', 'Notebooks/IT/a.pdf', new Set(['Notebooks/IT/Open.bnp']));
	assert.equal(changed, 1);
	assert.deepEqual(vault.writes, ['Notebooks/A.bnp']);
	assert.equal((JSON.parse(vault.read('Notebooks/A.bnp')!) as NotebookDocument).pages[0]!.pdf!.path, 'Notebooks/IT/a.pdf');
	assert.equal(vault.read('Notebooks/IT/B.bnp'), other);
	assert.equal(vault.read('Notebooks/IT/Open.bnp'), uses);
});
