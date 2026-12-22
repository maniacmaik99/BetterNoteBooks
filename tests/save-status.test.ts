import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeElement } from './helpers/fake-dom';
import { renderSaveStatus } from '../src/ui/save-status';
import { t } from '../src/i18n';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

/**
 * "Saving…", "Saved" and "Unsaved changes" differ in width. The status sits in the right-aligned end
 * of the toolbar, so every save slid the page and zoom buttons beside it, and right at the one/two-row
 * limit it could switch the whole toolbar's layout.
 */
describe('save status keeps its width', () => {
	const render = (status: 'saved' | 'saving' | 'dirty') => {
		const el = new FakeElement('div');
		renderSaveStatus(el as unknown as HTMLElement, status);
		const labels = el.findAll('betternotebook-save-label')[0];
		assert.ok(labels, 'label box missing');
		return { el, texts: labels.children.map((c) => c.textContent), shown: labels.children.filter((c) => !c.classes.has('is-off')) };
	};

	it('always holds all three labels, so it is as wide as the longest one', () => {
		const all = [t('save_status_saved'), t('save_status_saving'), t('save_status_unsaved')];
		for (const s of ['saved', 'saving', 'dirty'] as const) assert.deepEqual(render(s).texts, all);
	});

	it('shows exactly the current label', () => {
		assert.deepEqual(render('saved').shown.map((c) => c.textContent), [t('save_status_saved')]);
		assert.deepEqual(render('saving').shown.map((c) => c.textContent), [t('save_status_saving')]);
		assert.deepEqual(render('dirty').shown.map((c) => c.textContent), [t('save_status_unsaved')]);
	});

	it('marks saving and redraws cleanly on every change', () => {
		const el = new FakeElement('div');
		renderSaveStatus(el as unknown as HTMLElement, 'saving');
		assert.ok(el.classes.has('is-saving'));
		renderSaveStatus(el as unknown as HTMLElement, 'saved');
		assert.ok(!el.classes.has('is-saving'));
		assert.equal(el.findAll('betternotebook-save-label').length, 1);
		assert.equal(el.findAll('betternotebook-save-icon').length, 1);
	});

	it('stacks the labels in one cell and hides the others without freeing their space', () => {
		const box = css.slice(css.indexOf('.betternotebook-save-label {'));
		assert.match(box, /^[^}]*display: grid;/);
		const cell = css.slice(css.indexOf('.betternotebook-save-label > span {'));
		assert.match(cell, /^[^}]*grid-area: 1 \/ 1;/);
		const off = css.slice(css.indexOf('.betternotebook-save-label > .is-off {'));
		assert.match(off, /^[^}]*visibility: hidden;/);
	});
});
