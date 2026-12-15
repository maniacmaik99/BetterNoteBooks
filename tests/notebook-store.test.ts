import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TFile, TFolder } from 'obsidian';
import { FolderExistsError, NotebookStore } from '../src/storage/notebook-store';
import type BetterNotebookPlugin from '../src/main';
import { fakeVault } from './helpers/fake-vault';

function setup(paths: string[]) {
	const vault = fakeVault(paths);
	const plugin = { settings: { notebooksFolder: 'Notebooks' } } as unknown as BetterNotebookPlugin;
	const store = new NotebookStore(vault.app, plugin);
	return { store, get: vault.get };
}

test('createFolder turns illegal characters into one folder, never a nested pair', async () => {
	const { store, get } = setup(['Notebooks/']);
	const created = await store.createFolder('IT/Sicherheit');
	assert.equal(created.path, 'Notebooks/IT_Sicherheit');
	assert.ok(get('Notebooks/IT_Sicherheit') instanceof TFolder);
	assert.equal(get('Notebooks/IT'), null);
});

test('createFolder and renameFolder refuse a name that is taken', async () => {
	const { store, get } = setup(['Notebooks/Mathe/', 'Notebooks/Physik/']);
	await assert.rejects(store.createFolder('Mathe'), FolderExistsError);
	await assert.rejects(store.renameFolder(get('Notebooks/Physik') as TFolder, 'Mathe'), FolderExistsError);
	assert.ok(get('Notebooks/Physik') instanceof TFolder);
});

test('renameFolder renames in place and refuses the notebooks folder itself', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp']);
	assert.equal(await store.renameFolder(get('Notebooks/Mathe') as TFolder, 'Analysis'), 'Notebooks/Analysis');
	assert.ok(get('Notebooks/Analysis/V1.bnp') instanceof TFile);
	await assert.rejects(store.renameFolder(get('Notebooks') as TFolder, 'x'));
});

test('empty names are refused', async () => {
	const { store } = setup(['Notebooks/']);
	await assert.rejects(store.createFolder('   '), /empty name/);
});

test('createNewNotebookFile creates the notebook in the given folder', async () => {
	const { store } = setup(['Notebooks/Mathe/']);
	const created = await store.createNewNotebookFile('V1', undefined, undefined, undefined, 'Notebooks/Mathe');
	assert.equal(created.path, 'Notebooks/Mathe/V1.bnp');
});

test('renameNotebookFile keeps the notebook in its folder', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp']);
	const newPath = await store.renameNotebookFile(get('Notebooks/Mathe/V1.bnp') as TFile, 'V2');
	assert.equal(newPath, 'Notebooks/Mathe/V2.bnp');
	assert.ok(get('Notebooks/Mathe/V2.bnp') instanceof TFile);
});

test('moveNotebook picks a free name instead of overwriting', async () => {
	const { store, get } = setup(['Notebooks/V1.bnp', 'Notebooks/Mathe/V1.bnp']);
	const moved = await store.moveNotebook(get('Notebooks/V1.bnp') as TFile, 'Notebooks/Mathe');
	assert.equal(moved.path, 'Notebooks/Mathe/V1 2.bnp');
	assert.ok(get('Notebooks/Mathe/V1.bnp') instanceof TFile);
});

test('moveNotebook into its own folder changes nothing', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp']);
	const f = get('Notebooks/Mathe/V1.bnp') as TFile;
	const moved = await store.moveNotebook(f, 'Notebooks/Mathe');
	assert.equal(moved, f);
	assert.equal(moved.path, 'Notebooks/Mathe/V1.bnp');
});

test('listNotebookFiles lists one folder, or every folder without a path', async () => {
	const { store } = setup(['Notebooks/A.bnp', 'Notebooks/Mathe/B.bnp', 'Notebooks/Mathe/C.pdf']);
	assert.deepEqual((await store.listNotebookFiles('Notebooks/Mathe')).map((f) => f.path), ['Notebooks/Mathe/B.bnp']);
	assert.deepEqual((await store.listNotebookFiles()).map((f) => f.path).sort(), ['Notebooks/A.bnp', 'Notebooks/Mathe/B.bnp']);
});

test('name clashes are found regardless of case', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp', 'Notebooks/v1.bnp', 'Notebooks/Physik/']);
	await assert.rejects(store.createFolder('mathe'), FolderExistsError);
	await assert.rejects(store.renameFolder(get('Notebooks/Physik') as TFolder, 'MATHE'), FolderExistsError);
	const moved = await store.moveNotebook(get('Notebooks/v1.bnp') as TFile, 'Notebooks/Mathe');
	assert.equal(moved.path, 'Notebooks/Mathe/v1 2.bnp');
});

test('a folder can change only the case of its own name', async () => {
	const { store, get } = setup(['Notebooks/mathe/']);
	assert.equal(await store.renameFolder(get('Notebooks/mathe') as TFolder, 'Mathe'), 'Notebooks/Mathe');
});

test('renameFolder refuses the vault root', async () => {
	const { store, get } = setup(['Notebooks/']);
	await assert.rejects(store.renameFolder(get('/') as TFolder, 'x'), /vault root/);
});

test('hidden or dot-only folder names are refused', async () => {
	const { store } = setup(['Notebooks/']);
	await assert.rejects(store.createFolder('.privat'), /empty name|invalid name/);
	await assert.rejects(store.createFolder('..'), /empty name|invalid name/);
});

test('notebooks without a name get the default name and a free number', async () => {
	const { store } = setup(['Notebooks/Mathe/']);
	const a = await store.createNewNotebookFile('', undefined, undefined, undefined, 'Notebooks/Mathe');
	const b = await store.createNewNotebookFile('', undefined, undefined, undefined, 'Notebooks/Mathe');
	const c = await store.createNewNotebookFile('  ', undefined, undefined, undefined, 'Notebooks/Mathe');
	assert.deepEqual([a.path, b.path, c.path], [
		'Notebooks/Mathe/Neues Notizbuch.bnp',
		'Notebooks/Mathe/Neues Notizbuch 2.bnp',
		'Notebooks/Mathe/Neues Notizbuch 3.bnp',
	]);
});

test('a new notebook gets a free number when only the case differs', async () => {
	const { store } = setup(['Notebooks/vorlesung.bnp']);
	const created = await store.createNewNotebookFile('Vorlesung');
	assert.equal(created.path, 'Notebooks/Vorlesung 2.bnp');
});

test('deleteFolder moves a folder below the notebooks folder to the trash', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp', 'Notebooks/Mathe/Skript.pdf', 'Notebooks/Mathe/Alt/V0.bnp']);
	await store.deleteFolder(get('Notebooks/Mathe') as TFolder);
	assert.equal(get('Notebooks/Mathe'), null);
	assert.equal(get('Notebooks/Mathe/Alt/V0.bnp'), null);
	assert.ok(get('Notebooks') instanceof TFolder);
});

test('deleteFolder refuses the notebooks folder, the vault root and folders outside', async () => {
	const { store, get } = setup(['Notebooks/', 'Uni/Skripte/']);
	await assert.rejects(store.deleteFolder(get('Notebooks') as TFolder));
	await assert.rejects(store.deleteFolder(get('/') as TFolder));
	await assert.rejects(store.deleteFolder(get('Uni/Skripte') as TFolder));
	assert.ok(get('Uni/Skripte') instanceof TFolder);
});

test('deleteNotebook moves a notebook to the trash and refuses other files', async () => {
	const { store, get } = setup(['Notebooks/Mathe/V1.bnp', 'Notebooks/Mathe/Skript.pdf']);
	await store.deleteNotebook(get('Notebooks/Mathe/V1.bnp') as TFile);
	assert.equal(get('Notebooks/Mathe/V1.bnp'), null);
	await assert.rejects(store.deleteNotebook(get('Notebooks/Mathe/Skript.pdf') as TFile));
	assert.ok(get('Notebooks/Mathe/Skript.pdf') instanceof TFile);
});
