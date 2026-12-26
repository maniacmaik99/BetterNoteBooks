import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addTapeColor, removeTapeColor, selectTapeColor, setTapeWidth, tapeColorsOf, tapeDotSize, tapeStyleOf } from '../src/tape/tape-settings';
import { BetterNotebookSettings, DEFAULT_SETTINGS, DEFAULT_TAPE_COLORS } from '../src/types';

/** Like the plugin loads them: the arrays are still the default ones. */
const fresh = (over: Partial<BetterNotebookSettings> = {}): BetterNotebookSettings => ({ ...DEFAULT_SETTINGS, ...over });

describe('tape colours and sizes', () => {
	it('starts with the pastel colours and the first size', () => {
		assert.deepEqual(tapeColorsOf(fresh()), DEFAULT_TAPE_COLORS);
		assert.deepEqual(tapeStyleOf(fresh()), { color: '#FDE9A9', width: 28 });
		assert.deepEqual(tapeStyleOf(fresh({ tapeActiveSlotIndex: 1 })), { color: '#FDE9A9', width: 48 });
	});

	it('adds a colour once, selects it and leaves the defaults and the pen alone', () => {
		const s = fresh();
		addTapeColor(s, '#ABCDEF');
		addTapeColor(s, '#abcdef');
		assert.deepEqual(s.tapeColors, [...DEFAULT_TAPE_COLORS, '#ABCDEF']);
		assert.equal(s.tapeColor, '#abcdef');
		assert.equal(DEFAULT_SETTINGS.tapeColors.length, 6);
		assert.equal(s.customColors, DEFAULT_SETTINGS.customColors);
		assert.equal(s.defaultColor, DEFAULT_SETTINGS.defaultColor);
	});

	it('keeps strips opaque and in the stored form whatever the picker returns', () => {
		const s = fresh();
		addTapeColor(s, '#abc');
		assert.equal(s.tapeColor, '#aabbcc');
		addTapeColor(s, '#11223344');
		assert.equal(s.tapeColor, '#112233');
		assert.deepEqual(s.tapeColors.slice(-2), ['#aabbcc', '#112233']);
	});

	it('removing the active colour selects another one, removing a different one does not', () => {
		const s = fresh();
		removeTapeColor(s, '#f8c8dc');
		assert.equal(s.tapeColor, '#FDE9A9');
		removeTapeColor(s, '#fde9a9');
		assert.equal(s.tapeColor, '#BFDDF5');
		assert.equal(s.tapeColors.length, 4);
		assert.equal(DEFAULT_SETTINGS.tapeColors.length, 6);
	});

	it('brings the pastel colours back when the last one is removed', () => {
		const s = fresh({ tapeColors: ['#111111'], tapeColor: '#111111' });
		removeTapeColor(s, '#111111');
		assert.deepEqual(tapeColorsOf(s), DEFAULT_TAPE_COLORS);
		assert.notEqual(s.tapeColors, DEFAULT_SETTINGS.tapeColors);
		assert.equal(tapeStyleOf(s).color, '#FDE9A9');
	});

	it('works with damaged or missing settings', () => {
		const s = fresh({ tapeColors: undefined, tapeColor: '', tapeWidthSlots: undefined, tapeActiveSlotIndex: 7 } as never);
		assert.deepEqual(tapeColorsOf(s), DEFAULT_TAPE_COLORS);
		assert.deepEqual(tapeStyleOf(s), { color: '#FDE9A9', width: 28 });
	});

	it('changes one size slot without touching the defaults or the pen sizes', () => {
		const s = fresh();
		setTapeWidth(s, 1, 80);
		assert.deepEqual(s.tapeWidthSlots, [28, 80]);
		assert.deepEqual(DEFAULT_SETTINGS.tapeWidthSlots, [28, 48]);
		assert.deepEqual(s.penWidthSlots, [1.8, 4.0]);
	});

	it('selects a colour', () => {
		const s = fresh();
		selectTapeColor(s, '#BFDDF5');
		assert.equal(tapeStyleOf(s).color, '#BFDDF5');
	});

	it('draws dots that fit the button and tell the sizes apart', () => {
		const sizes = [10, 28, 48, 120].map(tapeDotSize);
		assert.ok(sizes.every((d) => d >= 4 && d <= 18));
		assert.ok(sizes[1]! < sizes[2]!);
	});
});
