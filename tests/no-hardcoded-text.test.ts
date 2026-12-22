import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Text the user sees comes from the translations. The crop and shape dialogs once showed German
 * text in every language because the strings were typed into the code.
 */
const root = new URL('..', import.meta.url).pathname;
function walk(dir: string): string[] {
	return readdirSync(join(root, dir)).flatMap((n) => {
		const p = join(dir, n);
		return statSync(join(root, p)).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
	});
}

// A literal with two words (or one capitalised word) handed to something that shows it
const SHOWN = /(new Notice\(|setText\(|\btext: |placeholder: |\.setName\(|\.setDesc\(|\.setTitle\(|\.setButtonText\(|\.setPlaceholder\(|\.setTooltip\(|title: |push\()(['`])([^'`$]*[A-Za-zÄÖÜäöüß]{2,}[^'`$]*)\2/g;
// Developer tools that are not part of the user interface
// 'Aa' is a font sample, not a word; MIME types are not shown
const ALLOWED = new Set(['Run performance benchmark (test tool)', 'Aa', 'text/plain', 'text/html']);

describe('no hard-coded text in the user interface', () => {
	it('the scan finds a typed-in string (self-check)', () => {
		assert.ok([..."new Notice('Bild erfolgreich zugeschnitten');".matchAll(SHOWN)].length === 1);
		assert.ok([..."new Notice(t('crop_done'));".matchAll(SHOWN)].length === 0);
	});

	it('every visible string goes through t()', () => {
		const found: string[] = [];
		for (const f of walk('src').filter((p) => !p.includes('/i18n/'))) {
			const lines = readFileSync(join(root, f), 'utf8').split('\n');
			lines.forEach((line, i) => {
				if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
				for (const m of line.matchAll(SHOWN)) {
					const text = m[3]!;
					if (ALLOWED.has(text) || !/[a-zäöüß]/i.test(text) || /^[\w-]+$/.test(text) && !/^[A-ZÄÖÜ]/.test(text)) continue;
					found.push(`${f}:${i + 1}  ${text}`);
				}
			});
		}
		assert.deepEqual(found, []);
	});

	it('no German words outside the translations (the plugin speaks 14 languages)', () => {
		const GERMAN = /['`"][^'`"\n]*(\b(Notizbuch|Kopie|Seite|Bild|zuschneiden|Fehler|anpassen|Linie|Farbe|Neues|Mein|wählen|löschen|Speichern|Abbrechen)\b|[äöüßÄÖÜ])[^'`"\n]*['`"]/;
		const found: string[] = [];
		for (const f of walk('src').filter((p) => !p.includes('/i18n/'))) {
			readFileSync(join(root, f), 'utf8').split('\n').forEach((line, i) => {
				const code = line.replace(/\/\/.*$/, '');
				if (code.trim().startsWith('*')) return;
				if (GERMAN.test(code)) found.push(`${f}:${i + 1}  ${code.trim().slice(0, 80)}`);
			});
		}
		assert.deepEqual(found, []);
	});
});
