import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { findEmbeddedPage } from '../src/ui/page-embed';

function doc() {
	const engine = new NotebookEngine();
	engine.createPage();
	engine.createPage();
	const d = engine.getDocument();
	d.pages[2]!.title = 'Formeln';
	return d;
}

test('embed links find their page', () => {
	const d = doc();
	assert.equal(findEmbeddedPage(d, ''), d.pages[0]);
	assert.equal(findEmbeddedPage(d, '#2'), d.pages[1]);
	assert.equal(findEmbeddedPage(d, '#Seite 2'), d.pages[1]);
	assert.equal(findEmbeddedPage(d, '#page%203'), d.pages[2]);
	assert.equal(findEmbeddedPage(d, '#formeln'), d.pages[2]);
	assert.equal(findEmbeddedPage(d, '#9'), null);
	assert.equal(findEmbeddedPage(d, '#unbekannt'), null);
});
