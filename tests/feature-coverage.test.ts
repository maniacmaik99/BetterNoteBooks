import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every function of the plugin is listed in scripts/demo/features.mjs with the checks that prove
 * it works. This test finds the functions in the source code and fails when one is not listed,
 * or when a listed check does not exist: nothing new can slip in untested.
 */

const root = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(root, p), 'utf8');

function walk(dir: string): string[] {
	return readdirSync(join(root, dir)).flatMap((n) => {
		const p = join(dir, n);
		return statSync(join(root, p)).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
	});
}

const src = walk('src').filter((p) => !p.includes('/i18n/'));
const code = src.map(read).join('\n');

/** Functions as the code shows them. */
function found(): Set<string> {
	const out = new Set<string>();
	const all = (re: RegExp, f: (m: RegExpExecArray) => string) => {
		for (const m of code.matchAll(re)) out.add(f(m as RegExpExecArray));
	};
	all(/addCommand\(\{\s*id: '([\w-]+)'/g, (m) => `command:${m[1]}`);
	all(/setTitle\(t\('(\w+)'\)/g, (m) => `menu:${m[1]}`);
	all(/(?:title|aria-label|ariaLabel)['"]?\s*[:=]\s*`?\$?\{?t\('(\w+)'\)/g, (m) => `button:${m[1]}`);
	all(/class (\w+) extends (?:Modal|FuzzySuggestModal|SuggestModal)\b/g, (m) => `modal:${m[1]}`);
	all(/t\('(text_\w+)'\)/g, (m) => `text:${m[1]}`);
	all(/\.on\('(rename|delete|modify|file-open|file-menu|css-change|create)'/g, (m) => `event:${m[1]}`);
	// Keyboard shortcuts of the view and of the text editor
	all(/scope\.register\(\[[^\]]*\], '([a-z])'/g, (m) => `key:${m[1]}`);
	all(/for \(const key of \[([^\]]+)\]\) this\.scope\.register/g, (m) => m[1]!.match(/[a-z]/g)!.map((k) => `key:${k}`).join(' '));
	for (const m of read('src/text/text-editor.ts').matchAll(/key === '([a-z])'/g)) out.add(`key:${m[1]}`);
	// Clipboard and drag-and-drop
	all(/addEventListener\('(paste|copy|cut|drop)'/g, (m) => `event:${m[1]}`);
	all(/registerDomEvent\([^,]+, '(paste|copy|cut|drop)'/g, (m) => `event:${m[1]}`);
	all(/this\.on\([^,]+, '(paste|copy|cut|drop)'/g, (m) => `event:${m[1]}`);
	for (const x of [...out]) if (x.includes(' ')) { out.delete(x); for (const y of x.split(' ')) out.add(y); }
	for (const m of read('src/settings.ts').matchAll(/setName\(t\('(\w+)'\)/g)) out.add(`setting:${m[1]}`);
	return out;
}

describe('every function has a check', async () => {
	const { FEATURES } = (await import('../scripts/demo/features.mjs')) as {
		FEATURES: { id: string; sources: string[]; checks: string[] }[];
	};
	const listed = new Set(FEATURES.flatMap((f) => f.sources));
	const fc = [read('scripts/demo/function-check.mjs'), ...readdirSync(join(root, 'scripts/demo/checks')).map((f) => read(`scripts/demo/checks/${f}`))].join('\n');
	const ui = read('scripts/demo/ui-check.mjs');

	it('finds the functions in the code (the scan itself works)', () => {
		const f = found();
		for (const sample of ['command:add-new-page', 'menu:lasso_delete', 'button:toolbar_undo', 'modal:ExportModal', 'setting:settings_mouse_right', 'text:text_design', 'event:rename']) {
			assert.ok(f.has(sample), `scan misses ${sample}`);
		}
	});

	it('every command, menu entry, button, dialog, setting, text function, shortcut and file event is listed', () => {
		const missing = [...found()].filter((x) => !listed.has(x)).sort();
		assert.deepEqual(missing, [], 'add these to scripts/demo/features.mjs, each with a check');
	});

	it('every listed source still exists in the code', () => {
		const f = found();
		const gone = [...listed].filter((x) => !f.has(x)).sort();
		assert.deepEqual(gone, [], 'remove these from scripts/demo/features.mjs');
	});

	it('every feature has a check that runs in Obsidian or a unit test, not only "hardware"', () => {
		const weak = FEATURES.filter((f) => !f.checks.some((c) => /^(fc|ui|unit):/.test(c))).map((f) => f.id);
		assert.deepEqual(weak, []);
	});

	it('every check named in the list exists', () => {
		const missing: string[] = [];
		for (const f of FEATURES) {
			for (const c of f.checks) {
				const [kind, ...rest] = c.split(':');
				const name = rest.join(':');
				const ok =
					kind === 'fc' ? fc.includes(`step('${name}'`) :
					kind === 'ui' ? ui.includes(`async function ${name}(`) :
					kind === 'unit' ? existsSync(join(root, name)) :
					kind === 'hardware' ? name.length > 10 : false;
				if (!ok) missing.push(`${f.id}: ${c}`);
			}
		}
		assert.deepEqual(missing, []);
	});
});
