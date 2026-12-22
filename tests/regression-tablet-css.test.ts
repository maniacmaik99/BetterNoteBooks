import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

/**
 * On iPad, Obsidian's `.is-tablet button:not(.clickable-icon) { padding: 4px 20px }` (specificity 0,2,1)
 * outranked the plugin's button rules (0,2,0): icon buttons kept no room and their icons vanished.
 */
describe('iPad toolbar icons', () => {
	it('icon buttons get their own padding back on tablets', () => {
		const at = css.indexOf('.is-tablet :is(');
		assert.ok(at >= 0, 'tablet padding rule missing');
		const rule = css.slice(at, css.indexOf('}', at));
		for (const cls of ['betternotebook-tool-btn', 'betternotebook-action-btn', 'betternotebook-tool-caret-btn', 'betternotebook-card-btn', 'betternotebook-size-combo-toggle']) {
			assert.ok(rule.includes(`.${cls}`), `${cls} not covered`);
		}
		assert.match(rule, /:not\(\.clickable-icon\)\s*\{\s*padding: 0;/);
	});

	it('icons never shrink away on mobile', () => {
		assert.match(css, /\.is-mobile button\[class\*='betternotebook-'\] > svg \{\s*flex-shrink: 0;/);
	});
});

/**
 * On iPad the text menus broke: Obsidian's mobile theme sets `--input-height: 44px` and a pill-shaped
 * `--input-radius`, and `.is-mobile input[type="text"] { width: 100% }` stretched the font size field
 * until the format bar overflowed.
 */
describe('iPad text menus', () => {
	const ruleFor = (selector: string) => {
		const at = css.indexOf(selector);
		assert.ok(at >= 0, `${selector} missing`);
		return css.slice(at, css.indexOf('}', at));
	};

	it('the text menus keep desktop-sized fields on mobile', () => {
		const rule = ruleFor('.is-mobile :is(.betternotebook-shape-floating-bar, .betternotebook-lasso-floating-bar, .betternotebook-text-panel, .betternotebook-tool-popover.is-text-popover)');
		assert.match(rule, /--input-height: 30px;/);
		assert.match(rule, /--input-radius: 5px;/);
	});

	it('the font size field keeps its width on mobile', () => {
		assert.match(ruleFor('.is-mobile .betternotebook-size-combo .betternotebook-text-size'), /width: 40px;/);
	});

	it('size list entries get their own padding back on tablets', () => {
		assert.match(ruleFor('.is-tablet .betternotebook-size-combo .betternotebook-size-list-item:not(.clickable-icon)'), /padding: 3px 10px;/);
	});

	it('lasso, shape and image bar buttons get their own padding back on tablets', () => {
		const rule = ruleFor('.is-tablet :is(.betternotebook-shape-bar-btn, .betternotebook-lasso-action-btn):not(.clickable-icon)');
		assert.match(rule, /padding: 4px 8px;/);
		// The text bar's narrower padding must still win: it comes later with the same weight
		assert.ok(css.indexOf('.is-tablet .betternotebook-text-bar-btn:not(.clickable-icon)') > css.indexOf('.is-tablet :is(.betternotebook-shape-bar-btn'));
	});

	it('bar separators never shrink away', () => {
		assert.match(ruleFor('.betternotebook-shape-bar-sep {'), /flex: none;/);
	});
});
