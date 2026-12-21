import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	CALLOUT_BAR_WIDTH,
	CHECKBOX_RADIUS,
	CHECKBOX_SIDE,
	CHECKBOX_TOP,
	LINE_HEIGHT,
	LIST_INDENT_EM,
} from '../src/text/text-metrics';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
	const at = css.indexOf(`${selector} {`);
	assert.ok(at >= 0, `missing rule ${selector}`);
	return css.slice(at, css.indexOf('}', at));
}

describe('styles.css matches the shared text metrics', () => {
	it('list marker column and line height', () => {
		const marker = rule(".betternotebook-text-block[data-type='li']::before");
		assert.match(marker, new RegExp(`calc\\(var\\(--bn-text-indent\\) - ${LIST_INDENT_EM} \\* var\\(--bn-text-em\\)\\)`));
		assert.match(marker, new RegExp(`line-height: calc\\(${LINE_HEIGHT} \\* var\\(--bn-text-em\\)\\)`));
	});

	it('checkbox top, side and radius', () => {
		const check = rule(".betternotebook-text-block[data-list='check']::before");
		assert.match(check, new RegExp(`top: calc\\(${CHECKBOX_TOP} \\* var\\(--bn-text-em\\)\\)`));
		assert.match(check, new RegExp(`width: calc\\(${CHECKBOX_SIDE} \\* var\\(--bn-text-em\\)\\)`));
		assert.match(check, new RegExp(`height: calc\\(${CHECKBOX_SIDE} \\* var\\(--bn-text-em\\)\\)`));
		const radius = Number((CHECKBOX_SIDE * CHECKBOX_RADIUS).toFixed(4));
		assert.match(check, new RegExp(`border-radius: calc\\(${radius} \\* var\\(--bn-text-em\\)\\)`));
	});

	it('callout accent bar width', () => {
		assert.match(rule('.betternotebook-text-editor.is-callout'), new RegExp(`inset ${CALLOUT_BAR_WIDTH}px 0 0`));
		assert.match(rule('.betternotebook-text-editor.is-callout.is-callout-rtl'), new RegExp(`inset -${CALLOUT_BAR_WIDTH}px 0 0`));
	});

	it('justify widens only spaces, as the layout does', () => {
		assert.match(rule('.betternotebook-text-editor'), /text-justify: inter-word;/);
	});

	it('images do not catch the pointer while the Text tool is active', () => {
		assert.match(rule('.betternotebook-page.is-text-tool .betternotebook-image-overlay *'), /pointer-events: none;/);
	});
});
