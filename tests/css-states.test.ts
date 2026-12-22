import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compare, parseRules, specificity, splitSelectors } from './helpers/css-rules';

const rules = parseRules(readFileSync(new URL('../styles.css', import.meta.url), 'utf8'));

/**
 * The flat-button reset (`button { box-shadow: none }` for the plugin's views) once outranked the
 * selected state of the segmented controls: in the tool menus nobody could see which line style or
 * smoothing was chosen. Every selected/active state has to win against every broad button reset.
 */
describe('selected states win against broad resets', () => {
	it('the specificity helper counts like the browser', () => {
		assert.deepEqual(specificity('.a .b'), [0, 2, 0]);
		assert.deepEqual(specificity(':is(.a, #b) button'), [1, 0, 1]);
		assert.deepEqual(specificity(':where(.a) button'), [0, 0, 1]);
		assert.deepEqual(specificity('button:not(.x):not(.y)'), [0, 2, 1]);
		assert.deepEqual(specificity('.a::before'), [0, 1, 1]);
		assert.deepEqual(specificity('[data-x="1"].b:hover'), [0, 3, 0]);
	});

	// Broad resets: rules whose target is any <button> (no own class on the button itself)
	const resets = rules.flatMap((r) =>
		splitSelectors(r.selector)
			.filter((s) => /(^|\s|>)button(:not\([^)]*\))*$/.test(s))
			.map((s) => ({ s, decls: r.decls })),
	);

	it('finds the broad button resets it guards against', () => {
		assert.ok(resets.some((r) => r.decls.has('box-shadow')), 'flat-button reset not found');
	});

	for (const prop of ['box-shadow', 'background', 'background-color', 'color', 'border-color', 'outline']) {
		it(`every selected state that sets ${prop} outranks the resets of ${prop}`, () => {
			const losers: string[] = [];
			for (const r of rules) {
				if (!r.decls.has(prop)) continue;
				for (const s of splitSelectors(r.selector)) {
					if (!/\.is-active|\[aria-(pressed|checked|selected)/.test(s)) continue;
					if (!/betternotebook/.test(s)) continue;
					for (const reset of resets) {
						if (!reset.decls.has(prop)) continue;
						if (compare(specificity(s), specificity(reset.s)) <= 0) losers.push(`${s}  loses to  ${reset.s}`);
					}
				}
			}
			assert.deepEqual(losers, []);
		});
	}
});
