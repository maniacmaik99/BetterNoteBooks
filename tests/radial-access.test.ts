import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { t, setLanguage, SUPPORTED_LANGUAGES } from '../src/i18n';

const view = readFileSync(new URL('../src/ui/drawing-view.ts', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');

/**
 * On iPad the Apple Pencil's double tap and squeeze never reach plugins, and with a mouse there is no
 * long press: without a visible way in, the radial menu could hardly be opened there.
 */
describe('radial menu can always be opened', () => {
	it('the toolbar has a radial menu button next to undo and redo', () => {
		const at = view.indexOf("cls: 'betternotebook-toolbar-group history'");
		const tools = view.indexOf("cls: 'betternotebook-toolbar-group tools'");
		const history = view.slice(at, tools);
		assert.match(history, /title: t\('toolbar_radial'\)/);
		assert.match(history, /setIcon\(radialBtn, 'pie-chart'\)/);
		assert.match(history, /this\.openRadialMenu\(/);
	});

	it('the settings explain every way to open it, including the iPad limit', () => {
		assert.match(settings, /setName\(t\('settings_radial_info'\)\)/);
		assert.match(settings, /setDesc\(t\('settings_radial_info_desc'\)\)/);
		setLanguage('en');
		assert.match(t('settings_radial_info_desc'), /toolbar/i);
		assert.match(t('settings_radial_info_desc'), /iPad/);
		assert.match(t('toolbar_radial'), /finger/i);
	});

	it('every language has the button tooltip and the hint', () => {
		for (const lang of SUPPORTED_LANGUAGES) {
			const code = typeof lang === 'string' ? lang : (lang as { code: string }).code;
			if (code === 'auto') continue;
			setLanguage(code as Parameters<typeof setLanguage>[0]);
			for (const key of ['toolbar_radial', 'settings_radial_info', 'settings_radial_info_desc'] as const) {
				assert.ok(t(key).trim().length > 0, `${code}: ${key} empty`);
			}
			if (code !== 'en') {
				const own = t('settings_radial_info_desc');
				setLanguage('en');
				assert.notEqual(own, t('settings_radial_info_desc'), `${code}: hint not translated`);
			}
		}
		setLanguage('en');
	});
});
