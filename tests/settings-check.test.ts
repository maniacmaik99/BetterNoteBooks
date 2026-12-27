import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings } from '../src/settings-check';
import { BetterNotebookSettings, DEFAULT_SETTINGS } from '../src/types';

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof BetterNotebookSettings)[];

describe('settings are checked when they are loaded', () => {
	it('covers every setting: a wrong type anywhere gives its default', () => {
		// No setting is a function or a symbol, so neither can pass a check by chance
		for (const key of KEYS) assert.deepEqual(checkSettings({ [key]: () => 1 })[key], DEFAULT_SETTINGS[key], key);
	});
	for (const [what, value] of [['null', null], ['a list', []], ['a text', '<b>'], ['a number', 7], ['an object', {}], ['true', true]] as const) {
		it(`every setting still has its type when ${what} is stored for all of them`, () => {
			const settings = checkSettings(Object.fromEntries(KEYS.map((k) => [k, value])));
			for (const key of KEYS) {
				assert.equal(typeof settings[key], typeof DEFAULT_SETTINGS[key], key);
				assert.equal(Array.isArray(settings[key]), Array.isArray(DEFAULT_SETTINGS[key]), key);
			}
			for (const pair of [settings.penWidthSlots, settings.eraserRadiusSlots, settings.tapeWidthSlots]) assert.ok(pair.length === 2 && pair.every((n) => n > 0));
		});
	}
	for (const stored of [null, undefined, [], 'x', 7]) {
		it(`a file holding only ${JSON.stringify(stored)} gives the defaults`, () => assert.deepEqual(checkSettings(stored), DEFAULT_SETTINGS));
	}
	it('the defaults pass their own check', () => assert.deepEqual(checkSettings(structuredClone(DEFAULT_SETTINGS)), DEFAULT_SETTINGS));
	it('what a user really chose is kept', () => {
		const chosen: Partial<BetterNotebookSettings> = {
			defaultColor: '#ABC', customColors: ['#fff', '#12345678'], penWidthSlots: [0.5, 40], eraserRadiusSlots: [4, 120], tapeWidthSlots: [12, 300],
			smoothingFactor: 0, defaultOpacity: 0.1, penBarrelAction: 'none', mouseRightAction: 'lasso', defaultBackground: 'cornell', language: 'ckb',
			notebooksFolder: 'Uni/Notes', penActiveSlotIndex: 1, tapeActiveSlotIndex: 1, textDefaults: { font: 'default', size: 20, preset: 'plain' },
		};
		assert.deepEqual(checkSettings(chosen), { ...DEFAULT_SETTINGS, ...chosen });
	});
	it('settings of a newer version are kept', () => {
		assert.deepEqual((checkSettings({ future: { a: [1] } }) as unknown as Record<string, unknown>).future, { a: [1] });
	});
	it('only the wrong part of a pair or a list is replaced', () => {
		const s = checkSettings({ penWidthSlots: ['x', 6], customColors: ['#111111', null, 'red', 'url(x)', '#12345'] });
		assert.deepEqual([s.penWidthSlots, s.customColors], [[DEFAULT_SETTINGS.penWidthSlots[0], 6], ['#111111']]);
	});
	it('a palette the user emptied stays empty, one with only nonsense becomes the default', () => {
		assert.deepEqual(checkSettings({ customColors: [] }).customColors, []);
		assert.deepEqual(checkSettings({ customColors: [1, 'x'] }).customColors, DEFAULT_SETTINGS.customColors);
	});
	for (const bad of [NaN, Infinity, -1, 1e308, '3']) {
		it(`${String(bad)} is no size, smoothing or time`, () => {
			const s = checkSettings({ defaultWidth: bad, smoothingFactor: bad, shapeHoldDurationMs: bad, penWidthSlots: [bad, bad], eraserRadius: bad });
			assert.deepEqual(s, DEFAULT_SETTINGS);
		});
	}
	it('crafted button actions become the defaults', () => {
		for (const bad of ['format-disk', '__proto__', 'pen']) {
			const s = checkSettings({ penBarrelAction: bad, penEraserAction: bad, mouseRightAction: bad });
			assert.deepEqual([s.penBarrelAction, s.penEraserAction, s.mouseRightAction], ['radial', 'eraser', 'radial']);
		}
	});
	it('no list or object is shared with the defaults or between two loads', () => {
		const [a, b] = [checkSettings(null), checkSettings({ customColors: 'x', penWidthSlots: null, textDefaults: 1 })];
		for (const key of KEYS) {
			if (typeof DEFAULT_SETTINGS[key] !== 'object') continue;
			assert.notEqual(a[key], DEFAULT_SETTINGS[key], key);
			assert.notEqual(b[key], DEFAULT_SETTINGS[key], key);
			assert.notEqual(a[key], b[key], key);
		}
	});
});
