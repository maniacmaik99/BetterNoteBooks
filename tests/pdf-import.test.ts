import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TFile } from 'obsidian';
import { NotebookStore } from '../src/storage/notebook-store';
import { importTarget } from '../src/pdf/pdf-import';
import { parsePageRange } from '../src/export/page-range';
import type BetterNotebookPlugin from '../src/main';
import { fakeVault } from './helpers/fake-vault';

function setup(paths: string[]) {
	const vault = fakeVault(paths);
	const plugin = { settings: { notebooksFolder: 'Notebooks' } } as unknown as BetterNotebookPlugin;
	return { store: new NotebookStore(vault.app, plugin), get: vault.get };
}

test('a PDF from the computer is copied into the folder under a free name', async () => {
	const { store, get } = setup(['Notebooks/IT/Skript.pdf']);
	const placed = await store.placePdf({ name: 'Skript.pdf', data: new ArrayBuffer(4) }, 'Notebooks/IT');
	assert.equal(placed.path, 'Notebooks/IT/Skript 2.pdf');
	assert.ok(get('Notebooks/IT/Skript.pdf') instanceof TFile);
});

test('a computer PDF name is made safe and keeps its .pdf ending', async () => {
	const { store } = setup(['Notebooks/IT/']);
	const placed = await store.placePdf({ name: 'Blatt 1/2.PDF', data: new ArrayBuffer(4) }, 'Notebooks/IT');
	assert.equal(placed.path, 'Notebooks/IT/Blatt 1_2.pdf');
});

test('a vault PDF outside the notebooks folder is moved into the folder', async () => {
	const { store, get } = setup(['Uni/Skript.pdf', 'Notebooks/IT/']);
	const pdf = get('Uni/Skript.pdf') as TFile;
	const placed = await store.placePdf({ vaultFile: pdf }, 'Notebooks/IT');
	assert.equal(placed.path, 'Notebooks/IT/Skript.pdf');
	assert.equal(get('Uni/Skript.pdf'), null);
});

test('a vault PDF that is moved gets a free name when the folder has one', async () => {
	const { store, get } = setup(['Uni/Skript.pdf', 'Notebooks/IT/skript.pdf']);
	const placed = await store.placePdf({ vaultFile: get('Uni/Skript.pdf') as TFile }, 'Notebooks/IT');
	assert.equal(placed.path, 'Notebooks/IT/Skript 2.pdf');
});

test('a vault PDF already inside the notebooks folder stays where it is', async () => {
	const { store, get } = setup(['Notebooks/Mathe/x.pdf', 'Notebooks/IT/']);
	const pdf = get('Notebooks/Mathe/x.pdf') as TFile;
	const placed = await store.placePdf({ vaultFile: pdf }, 'Notebooks/IT');
	assert.equal(placed, pdf);
	assert.equal(placed.path, 'Notebooks/Mathe/x.pdf');
});

test('importTarget: the open notebook folder, else the PDF folder inside the root, else the root', () => {
	assert.equal(importTarget({ folderPath: 'Notebooks/IT' }, 'Uni/a.pdf', 'Notebooks'), 'Notebooks/IT');
	assert.equal(importTarget(null, 'Notebooks/Mathe/a.pdf', 'Notebooks'), 'Notebooks/Mathe');
	assert.equal(importTarget(null, 'Notebooks/a.pdf', 'Notebooks'), 'Notebooks');
	assert.equal(importTarget(null, 'Uni/a.pdf', 'Notebooks'), 'Notebooks');
});

test('the page range field reuses the export parser', () => {
	assert.deepEqual(parsePageRange('2-3', 5), [2, 3]);
});
