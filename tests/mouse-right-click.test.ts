import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mouseRightClick } from '../src/engine/mouse-buttons';
import { DEFAULT_SETTINGS } from '../src/types';
import { t, setLanguage, SUPPORTED_LANGUAGES } from '../src/i18n';

/** The right mouse button works like the pen's side button: radial menu, a tool while held, or nothing. */
describe('right mouse button', () => {
	it('opens the radial menu by default', () => {
		assert.equal(DEFAULT_SETTINGS.mouseRightAction, 'radial');
		assert.deepEqual(mouseRightClick('radial', null), { kind: 'radial' });
		assert.deepEqual(mouseRightClick(undefined, null), { kind: 'radial' });
	});

	it('can hold a tool while pressed, like the pen button', () => {
		assert.deepEqual(mouseRightClick('eraser', null), { kind: 'tool', tool: 'eraser' });
		assert.deepEqual(mouseRightClick('highlighter', null), { kind: 'tool', tool: 'highlighter' });
		assert.deepEqual(mouseRightClick('lasso', null), { kind: 'tool', tool: 'lasso' });
	});

	it('"nothing" keeps the context menu as before', () => {
		assert.deepEqual(mouseRightClick('none', null), { kind: 'context-menu' });
	});

	it('images, shapes and a lasso selection keep their own context menu, whatever the setting', () => {
		for (const action of ['radial', 'eraser', 'highlighter', 'lasso', 'none'] as const) {
			for (const target of ['image', 'shape', 'selection'] as const) {
				assert.deepEqual(mouseRightClick(action, target), { kind: 'context-menu' }, `${action} on ${target}`);
			}
		}
	});

	it('is wired into the page and the settings', () => {
		const canvas = readFileSync(new URL('../src/engine/page-canvas.ts', import.meta.url), 'utf8');
		const view = readFileSync(new URL('../src/ui/drawing-view.ts', import.meta.url), 'utf8');
		const settings = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');
		assert.match(canvas, /mouseRightClick\(/);
		assert.match(view, /mouseRightAction: st\.mouseRightAction \?\? 'radial'/);
		assert.match(settings, /'mouseRightAction'/);
	});

	it('every language names the setting', () => {
		for (const { code } of SUPPORTED_LANGUAGES) {
			if (code === 'auto') continue;
			setLanguage(code as Parameters<typeof setLanguage>[0]);
			assert.ok(t('settings_mouse_right').trim(), `${code}: name`);
			assert.ok(t('settings_mouse_right_desc').trim(), `${code}: description`);
		}
		setLanguage('en');
	});
});
