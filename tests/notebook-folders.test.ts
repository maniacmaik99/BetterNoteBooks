import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allNotebooks, folderContents, folderLabel, listFolders, notebooksIn } from '../src/storage/notebook-folders';
import { file, folder } from './helpers/vault-tree';

function tree() {
	const uebungen = folder('Notebooks/IT Sicherheit/Übungen', [file('Notebooks/IT Sicherheit/Übungen/Blatt 1.bnp', 5)]);
	const it = folder('Notebooks/IT Sicherheit', [
		file('Notebooks/IT Sicherheit/Vorlesung 1.bnp', 1),
		file('Notebooks/IT Sicherheit/Vorlesung 2.bnp', 3),
		file('Notebooks/IT Sicherheit/Skript.pdf', 9),
		uebungen,
	]);
	const mathe = folder('Notebooks/Mathe');
	const trash = folder('Notebooks/.trash', [file('Notebooks/.trash/Alt.bnp', 7)]);
	const root = folder('Notebooks', [mathe, it, file('Notebooks/Matheheft.bnp', 2), trash]);
	return { root, it };
}

test('listFolders lists the root first, then every subfolder by label, skipping hidden ones', () => {
	const result = listFolders(tree().root);
	assert.deepEqual(
		result.map((f) => f.label),
		['', 'IT Sicherheit', 'IT Sicherheit / Übungen', 'Mathe'],
	);
	assert.deepEqual(
		result.map((f) => f.path),
		['Notebooks', 'Notebooks/IT Sicherheit', 'Notebooks/IT Sicherheit/Übungen', 'Notebooks/Mathe'],
	);
});

test('folderLabel is relative to the root, or the vault path outside it', () => {
	assert.equal(folderLabel('Notebooks', 'Notebooks'), '');
	assert.equal(folderLabel('Notebooks', 'Notebooks/A/B'), 'A / B');
	assert.equal(folderLabel('Notebooks', 'Uni/Skripte'), 'Uni/Skripte');
	assert.equal(folderLabel('Notebooks', 'Notebooks2'), 'Notebooks2');
});

test('notebooksIn lists only the notebooks directly in a folder, newest first', () => {
	assert.deepEqual(
		notebooksIn(tree().it).map((f) => f.basename),
		['Vorlesung 2', 'Vorlesung 1'],
	);
});

test('allNotebooks lists the notebooks of every level, newest first', () => {
	assert.deepEqual(
		allNotebooks(tree().root).map((f) => f.basename),
		['Blatt 1', 'Vorlesung 2', 'Matheheft', 'Vorlesung 1'],
	);
});

test('folderContents counts notebooks and other files on every level', () => {
	assert.deepEqual(folderContents(tree().it), { notebooks: 3, otherFiles: 1 });
});
