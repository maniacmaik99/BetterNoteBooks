import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FONT_SIZES, parseFontSize, sizeIndex, stepSizeIndex } from '../src/text/size-combo';
import * as bar from '../src/text/format-bar';

const at = (size: number) => FONT_SIZES.indexOf(size);

describe('font size list', () => {
	it('lists the Word sizes', () => {
		assert.deepEqual(FONT_SIZES, [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]);
		// The bar and the Text popover still import them from format-bar
		assert.equal(bar.FONT_SIZES, FONT_SIZES);
		assert.equal(bar.parseFontSize, parseFontSize);
	});

	it('highlights the entry of the current value, none for a free size or a mixed selection', () => {
		assert.equal(sizeIndex(12), at(12));
		assert.equal(sizeIndex(72), FONT_SIZES.length - 1);
		assert.equal(sizeIndex(13), -1);
		assert.equal(sizeIndex(10.5), -1);
		assert.equal(sizeIndex(null), -1);
		assert.equal(sizeIndex(parseFontSize('12')), at(12));
	});

	it('ArrowDown and ArrowUp move one entry and stop at the ends', () => {
		assert.equal(stepSizeIndex(at(12), 12, 1), at(14));
		assert.equal(stepSizeIndex(at(12), 12, -1), at(11));
		assert.equal(stepSizeIndex(FONT_SIZES.length - 1, 72, 1), FONT_SIZES.length - 1);
		assert.equal(stepSizeIndex(0, 8, -1), 0);
	});

	it('from a free size the keys go to the next larger or smaller size', () => {
		assert.equal(stepSizeIndex(-1, 13, 1), at(14));
		assert.equal(stepSizeIndex(-1, 13, -1), at(12));
		assert.equal(stepSizeIndex(-1, 100, 1), FONT_SIZES.length - 1);
		assert.equal(stepSizeIndex(-1, 100, -1), at(72));
		assert.equal(stepSizeIndex(-1, 2, -1), 0);
		assert.equal(stepSizeIndex(-1, 2, 1), at(8));
	});

	it('without a value (mixed sizes) the keys start at an end of the list', () => {
		assert.equal(stepSizeIndex(-1, null, 1), 0);
		assert.equal(stepSizeIndex(-1, null, -1), FONT_SIZES.length - 1);
	});

	it('typed values keep the current rules', () => {
		assert.equal(parseFontSize('13'), 13);
		assert.equal(parseFontSize('10,5'), 10.5);
		assert.equal(parseFontSize('abc'), null);
		assert.equal(parseFontSize('0'), null);
		assert.equal(parseFontSize('1000'), 400);
	});
});
