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
