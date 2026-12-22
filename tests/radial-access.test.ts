import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t, setLanguage, SUPPORTED_LANGUAGES } from '../src/i18n';

const settings = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');

/**
 * On iPad the Apple Pencil's double tap and squeeze never reach plugins. The settings say how to open
 * the radial menu instead: a resting finger, the right mouse button or the pen's side button.
 */
describe('radial menu: how to open it', () => {
	it('the settings explain every way in, including the iPad limit', () => {
		assert.match(settings, /setName\(t\('settings_radial_info'\)\)/);
		assert.match(settings, /setDesc\(t\('settings_radial_info_desc'\)\)/);
		setLanguage('en');
		const hint = t('settings_radial_info_desc');
		assert.match(hint, /finger/i);
		assert.match(hint, /right mouse button/i);
		assert.match(hint, /side button/i);
		assert.match(hint, /iPad/);
	});

	it('every language has the hint, translated', () => {
		setLanguage('en');
		const en = t('settings_radial_info_desc');
		for (const { code } of SUPPORTED_LANGUAGES) {
			if (code === 'auto' || code === 'en') continue;
			setLanguage(code as Parameters<typeof setLanguage>[0]);
			assert.ok(t('settings_radial_info').trim(), `${code}: name`);
			assert.notEqual(t('settings_radial_info_desc'), en, `${code}: hint not translated`);
		}
		setLanguage('en');
	});
});
