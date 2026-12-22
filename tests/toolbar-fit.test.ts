import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toolbarNeedsTwoRows } from '../src/ui/toolbar-fit';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

/**
 * The toolbar used to switch to two rows at a fixed pane width (1440px). Its content width depends on
 * the tool, the colours and the platform (larger fonts on iPad), so just above that width the pen case
 * spilled into the page controls and icons overlapped.
 */
describe('toolbar rows', () => {
	it('stays in one row when the three zones fit side by side', () => {
		// 400 + 560 + 470 + 2 gaps of 12 = 1454
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1454, 12), false);
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1600, 12), false);
	});

	it('switches to two rows as soon as they do not fit, whatever the pane width', () => {
		assert.equal(toolbarNeedsTwoRows([394, 603, 468], 1460, 12), true);
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1453, 12), true);
	});

	it('ignores sub-pixel rounding', () => {
		assert.equal(toolbarNeedsTwoRows([400.3, 560, 470], 1454, 12), false);
	});

	it('the two-row layout follows the measured fit, not a fixed pane width', () => {
		assert.ok(css.includes('.betternotebook-toolbar.is-stacked {'), 'is-stacked layout missing');
		assert.ok(!css.includes('@container bn-root (max-width: 1440px)'), 'fixed 1440px switch still there');
	});
});

describe('toolbar keeps its places', () => {
	it('the stroke widths stay in place, invisible, for tools without a width', () => {
		const at = css.indexOf('.betternotebook-toolbar-group.is-placeholder {');
		assert.ok(at >= 0, 'placeholder rule missing');
		const rule = css.slice(at, css.indexOf('}', at));
		assert.match(rule, /visibility: hidden;/);
		assert.doesNotMatch(rule, /display: none/);
	});
});
