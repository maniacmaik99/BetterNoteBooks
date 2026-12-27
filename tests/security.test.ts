/**
 * What happens when somebody hands over something hostile: a shared notebook, a PDF, a picture,
 * pasted text, a link in a note or a synced settings file. Nothing may run code, reach outside its
 * folder, freeze the app or destroy other data. The last part reads the source and the release files.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import nodePath from 'node:path';
import { inflateSync } from 'node:zlib';
import { App, Platform, TFile, TFolder } from 'obsidian';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { cutClip, findClip, sanitizeClips } from '../src/clips/page-clips';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { buildStrokeOutline, pressureFactor } from '../src/engine/stroke-renderer';
import { chooseExportTarget } from '../src/export/export-target';
import { ExportOptions, exportName, exportPages } from '../src/export/notebook-export';
import { parsePageRange } from '../src/export/page-range';
import { mergeWithOriginals } from '../src/export/pdf-merge';
import { pdfColor, PdfDocument } from '../src/export/pdf-writer';
import { getEffectiveLanguage, getLanguageSetting, setLanguage, t } from '../src/i18n';
import BetterNotebookPlugin from '../src/main';
import { importTarget } from '../src/pdf/pdf-import';
import { PdfMissingError, PdfSource } from '../src/pdf/pdf-source';
import { ImageFiles, mimeForExtension } from '../src/storage/image-files';
import { NotebookStore } from '../src/storage/notebook-store';
import { sanitizeTapes, writeOnLayers } from '../src/tape/page-tapes';
import { cleanCalloutTitle } from '../src/text/callouts';
import { applyShortcuts, fromMarkdown, toMarkdown } from '../src/text/markdown';
import { defaultStyle } from '../src/text/presets';
import { blocksToHtml, readBlocks } from '../src/text/text-dom';
import { layoutText } from '../src/text/text-layout';
import { blockText } from '../src/text/text-model';
import { sanitizeText, sanitizeTexts } from '../src/text/text-sanitize';
import { DEFAULT_SETTINGS, NotebookDocument, NotebookPage, PageImage, PageText, Stroke, TextRun } from '../src/types';
import { DrawingView } from '../src/ui/drawing-view';
import { EmbedContext, findEmbeddedPage, NotebookPageEmbed, pdfRenderScale } from '../src/ui/page-embed';
import { eraseFromStroke } from '../src/utils/eraser';
import { recognizeShape } from '../src/utils/shape-recognizer';
import { FakeElement } from './helpers/fake-dom';
import { fakeVault } from './helpers/fake-vault';
import { parseHtml } from './helpers/mini-dom';
import { installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

// ----------------------------------------------------
// Helpers
// ----------------------------------------------------

/** Runs `fn` and fails when it takes longer than a person would accept. */
function within<T>(ms: number, fn: () => T): T {
	const start = process.hrtime.bigint();
	const result = fn();
	const took = Number(process.hrtime.bigint() - start) / 1e6;
	assert.ok(took < ms, `took ${Math.round(took)} ms`);
	return result;
}

const textBox = (runs: TextRun[], over: Partial<PageText> = {}): PageText => ({
	id: 't', x: 0, y: 0, width: 300, blocks: [{ type: 'p', runs }], fontFamily: 'default', fontSize: 12, color: '#1f2937', style: defaultStyle(), ...over,
});
/** What the editor would hand to the browser for a box that came out of a notebook file. */
function editorHtml(raw: unknown): string {
	const box = sanitizeText(raw);
	assert.ok(box, 'the box is kept');
	return blocksToHtml(box.blocks, box, 'sans-serif');
}

const ATTRIBUTES = /^(class|dir|style|contenteditable|data-[a-z-]+)$/;
/** Splits HTML like a browser does and refuses every tag, attribute or style that could act. */
function assertHarmless(html: string): void {
	const rest = html.replace(/<(\/?)([a-zA-Z][^\s/>]*)((?:\s+[^\s=>]+="[^"]*")*)\s*>/g, (_all, _close: string, tag: string, attrs: string) => {
		assert.ok(['div', 'span', 'br'].includes(tag), `<${tag}>`);
		for (const [, name, value] of attrs.matchAll(/([^\s=]+)="([^"]*)"/g)) {
			assert.match(name!, ATTRIBUTES);
			if (name === 'style') assert.doesNotMatch(value!, /url|expression|javascript|@import|position|behavior|var\(|[{}<>\\]/i);
		}
		return '';
	});
	assert.doesNotMatch(rest, /[<>]/, 'markup outside the known tags');
}

const page = (over: Partial<NotebookPage> = {}): NotebookPage => ({
	id: 'p1', pageNumber: 1, title: '', format: 'a4', orientation: 'portrait', background: 'blank', strokes: [], images: [], ...over,
});
const notebook = (pages: unknown[], more = ''): string => `{"id":"n","title":"T","version":1,"groups":["Standard"]${more},"pages":${JSON.stringify(pages)}}`;
const load = (pages: unknown[]): NotebookDocument => NotebookEngine.deserialize(notebook(pages));
const line = (points: [number, number][], over: Partial<Stroke['style']> = {}): Stroke => ({
	id: 's', points: points.map(([x, y], i) => ({ x, y, pressure: 0.5, time: i })), style: { color: '#112233', width: 3, tool: 'pen', smoothing: 0, ...over },
});

/** The readable text of a PDF, compressed streams unpacked. */
function readable(pdf: Uint8Array): string {
	const raw = Buffer.from(pdf);
	return raw.toString('latin1').replace(/\/FlateDecode \/Length (\d+) >>\nstream\n/g, (head, length: string, at: number) => {
		const from = at + head.length;
		return `${head}${inflateSync(raw.subarray(from, from + Number(length))).toString('latin1')}\n`;
	});
}

// ----------------------------------------------------
// Text boxes
// ----------------------------------------------------

const SCRIPT = '<script>alert(1)</script>';
const MARKUP: [string, string][] = [
	['a script tag', SCRIPT],
	['a picture with an error handler', '<img src=x onerror=alert(1)>'],
	['an SVG that runs on load', '<svg/onload=alert(1)>'],
	['a frame with a script address', '<iframe src="javascript:alert(1)"></iframe>'],
	['an unfinished tag', '<img src=x onerror=alert(1) '],
	['a closing tag that ends the box early', '</span></div><a href="javascript:alert(1)">x</a>'],
	['a comment and CDATA', '<!--><![CDATA[<script>]]>-->'],
	['a tag broken over two lines', '<scr\nipt>alert(1)</scr\nipt>'],
	['upper case and odd spaces', '<ScRiPt\t>alert(1)</ScRiPt\t>'],
	['ready-made entities', '&lt;script&gt;alert(1)&#60;/script&#62;'],
];

describe('text boxes: markup in a shared notebook is text, never HTML', () => {
	for (const [what, payload] of MARKUP) {
		it(`shows ${what} as the characters it is made of`, () => {
			const html = editorHtml(textBox([{ text: payload }]));
			assertHarmless(html);
			assert.equal(readBlocks(parseHtml(html)).map(blockText).join('|'), payload);
		});
	}

	const BREAKOUT = '"><img src=x onerror=alert(1)>';
	for (const key of ['color', 'highlight', 'font'] as const) {
		it(`a run's ${key} cannot break out of its attribute`, () => {
			const html = editorHtml(textBox([{ text: 'a', [key]: BREAKOUT }]));
			assertHarmless(html);
			assert.doesNotMatch(html, /<img/);
		});
	}
	it('an event handler smuggled in with a quote stays inside the attribute value', () => {
		assertHarmless(editorHtml(textBox([{ text: 'a', color: '" onmouseover="alert(1)' }])));
	});

	const CSS: [string, string][] = [
		['a picture from the network', 'url(https://evil.example/x.png)'],
		['a second declaration', 'red; background: url(//evil.example)'],
		['an old IE expression', 'expression(alert(1))'],
		['a CSS variable', 'var(--secret)'],
		['a url inside rgb()', 'rgb(url(x))'],
		['a line break before the injected part', 'red\n;position:fixed'],
	];
	for (const [what, value] of CSS) {
		it(`${what} as a colour never reaches the style`, () => {
			const html = editorHtml(textBox([{ text: 'a', color: value, highlight: value }]));
			const styles = [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]!).join(' ');
			assert.doesNotMatch(styles, /evil|url|expression|--secret|position|background-color|(^|[; ])color:/);
		});
	}
	it('an unknown font falls back to the note font instead of becoming CSS', () => {
		const html = editorHtml(textBox([{ text: 'a', font: 'x; background: url(//evil.example)' }], { fontFamily: '"; } * { display:none' }));
		assert.match(html, /style="font: 16px sans-serif;/);
		assert.doesNotMatch([...html.matchAll(/style="([^"]*)"/g)].join(' '), /evil|display/);
	});
	it('fonts named like built-in object members are unknown fonts', () => {
		for (const font of ['constructor', '__proto__', 'toString']) assert.match(editorHtml(textBox([{ text: 'a', font }])), /font: 16px sans-serif/);
	});

	const callout = (calloutTitle: unknown, type: unknown = 'tip') => ({ ...textBox([{ text: 'x' }]), style: { ...defaultStyle(), callout: type, calloutTitle } });
	it('a callout title breaking out of the header stays text', () => {
		const html = editorHtml(callout('</span></div><script>alert(1)</script>'));
		assertHarmless(html);
		assert.match(html, /&lt;script&gt;/);
	});
	it('a callout type that is markup makes a normal box', () => {
		assert.doesNotMatch(editorHtml(callout('T', '"><script>')), /callout|script/);
	});
	it('a callout type named like an object member makes a normal box', () => {
		assert.doesNotMatch(editorHtml(callout('T', 'constructor')), /callout/);
	});
	it('a callout title of a megabyte is cut to 200 characters', () => {
		assert.equal(within(500, () => cleanCalloutTitle('<b>'.repeat(400_000))).length, 200);
	});
	it('a callout title that is an object or a list counts as none', () => {
		for (const title of [{ toString: () => SCRIPT }, [SCRIPT], 5, null]) assert.match(editorHtml(callout(title)), />Tip</);
	});

	it('block types, lists and alignment outside the known ones become plain paragraphs or bullets', () => {
		const html = editorHtml({
			...textBox([]),
			blocks: [
				{ type: '"><script>', align: 'x" onclick="a', runs: [{ text: 'a' }] },
				{ type: 'li', list: 'x" onclick="a', indent: '9" x="', runs: [{ text: 'b' }] },
				{ type: 'h', level: '1" onclick="a', runs: [{ text: 'c' }] },
			],
		});
		assertHarmless(html);
		assert.deepEqual([...html.matchAll(/data-(?:type|list|level|indent)="([^"]*)"/g)].map((m) => m[1]), ['p', 'li', 'bullet', '0', 'h', '1']);
	});
	it('a run text that is an object, a number or missing never becomes "[object Object]"', () => {
		const html = editorHtml({ ...textBox([]), blocks: [{ type: 'p', runs: [{ text: { a: 1 } }, { text: 5 }, {}, { text: 'ok' }] }] });
		assert.deepEqual(readBlocks(parseHtml(html)).map(blockText), ['ok']);
	});
	it('elements dropped into the editor are read as their text only', () => {
		const blocks = readBlocks(parseHtml('<div data-type="p"><a href="javascript:alert(1)">Link</a><b>fett</b></div>'));
		assert.deepEqual(blocks, [{ type: 'p', runs: [{ text: 'Linkfett' }] }]);
	});
	it('a forged callout header in the editor is not read into the notebook', () => {
		assert.deepEqual(readBlocks(parseHtml('<div data-bn-callout="x"><span>gone</span></div><div data-type="p"><span>kept</span></div>')).map(blockText), ['kept']);
	});
	it('direction marks and zero bytes in a text do not change the markup around it', () => {
		const text = '\u202Egpj.exe\u0000\u2028end';
		const html = editorHtml(textBox([{ text }]));
		assertHarmless(html);
		assert.equal(blockText(readBlocks(parseHtml(html))[0]!), text);
	});
});

describe('pasted text and Markdown', () => {
	const literal: [string, string][] = [
		['a link to a script', '[click](javascript:alert(1))'],
		['a picture from the network', '![x](https://evil.example/track.png)'],
		['an Obsidian embed', '![[../../secret.md]]'],
		['a wiki link', '[[Note|other]]'],
		['inline HTML', '<b onclick=alert(1)>x</b>'],
		['a code fence with a language', '```dataviewjs'],
		['a table row', '| a | b |'],
		['an autolink', '<https://evil.example>'],
	];
	for (const [what, md] of literal) {
		it(`${what} stays plain text without marks`, () => {
			assert.deepEqual(fromMarkdown(md), [{ type: 'p', runs: [{ text: md }] }]);
			assertHarmless(editorHtml({ ...textBox([]), blocks: fromMarkdown(md) }));
		});
	}
	it('HTML inside bold text and headings is text as well', () => {
		const blocks = fromMarkdown(`# **${SCRIPT}**`);
		assert.deepEqual(blocks, [{ type: 'h', level: 1, runs: [{ text: SCRIPT, bold: true }] }]);
		assertHarmless(editorHtml({ ...textBox([]), blocks }));
	});
	it('copying and pasting hostile text gives the same text, not more marks each time', () => {
		const text = '*a** \\* <i>*b*</i> ***';
		let blocks = [{ type: 'p' as const, runs: [{ text }] }] as ReturnType<typeof fromMarkdown>;
		for (let i = 0; i < 3; i++) blocks = fromMarkdown(toMarkdown(blocks));
		assert.deepEqual(blocks, [{ type: 'p', runs: [{ text }] }]);
	});

	const slow: [string, string][] = [
		['only stars', '*'.repeat(20_000)],
		['many bold starts that never close', '**a '.repeat(5_000)],
		['many single stars that never close', '*a '.repeat(5_000)],
		['only backslashes', '\\'.repeat(50_000)],
		['spaces before a list mark that never comes', ' '.repeat(100_000)],
		['a line of number signs', '#'.repeat(100_000)],
		['a list number with 100 000 digits', `${'1'.repeat(100_000)}x`],
		['many empty lines', '\n'.repeat(20_000)],
		['many tabs', '\t'.repeat(50_000)],
	];
	for (const [what, md] of slow) {
		it(`pasting ${what} is quick and loses nothing`, () => {
			const blocks = within(1500, () => fromMarkdown(md));
			const chars = (s: string) => s.replace(/[\s\\]/g, '').length;
			assert.ok(chars(blocks.map(blockText).join('')) >= chars(md) - 6 || /\\/.test(md));
		});
	}
	it('typing a star after a very long line answers at once', () => {
		for (const text of [`*${'a '.repeat(30_000)}*`, `**${'*a'.repeat(20_000)}**`, '*'.repeat(20_000)]) {
			within(300, () => applyShortcuts([{ type: 'p', runs: [{ text }] }], { block: 0, offset: text.length }));
		}
	});
	it('marks nested a hundred deep neither crash nor hang', () => {
		const md = `${'**a *b '.repeat(100)}x${' c* d**'.repeat(100)}`;
		assert.match(within(1000, () => fromMarkdown(md)).map(blockText).join(''), /x/);
	});
});

describe('text boxes: extreme numbers from a file', () => {
	const values: [string, unknown][] = [['1e308', 1e308], ['a negative number', -5], ['a text', '12px; x'], ['a list', [12]], ['null (NaN in JSON)', null], ['almost zero', 1e-300]];
	for (const [what, v] of values) {
		it(`${what} as width, size, padding and border gives a box that can be laid out`, () => {
			const box = sanitizeText({ ...textBox([{ text: 'hello world', size: v as number }]), fontSize: v, style: { radius: v, borderWidth: v, padding: v, backgroundOpacity: v }, rotation: v })!;
			const out = layoutText(box, (s) => s.length * 6, 'sans-serif');
			assert.ok(Number.isFinite(out.width) && Number.isFinite(out.height) && out.width > 0 && out.height > 0 && out.height < 20_000, `${out.width} × ${out.height}`);
			assertHarmless(blocksToHtml(box.blocks, box, 'sans-serif'));
		});
	}
	it('a word of 100 000 letters is laid out without freezing', () => {
		const out = within(3000, () => layoutText(textBox([{ text: 'w'.repeat(100_000) }]), (s) => s.length * 6, 'sans-serif'));
		assert.ok(out.height > 0);
	});
	it('ten thousand paragraphs are laid out without freezing', () => {
		const box = sanitizeText({ ...textBox([]), blocks: Array.from({ length: 10_000 }, () => ({ type: 'p', runs: [{ text: 'a b c' }] })) })!;
		assert.ok(within(3000, () => layoutText(box, (s) => s.length * 6, 'sans-serif')).height > 100_000);
	});
	it('a text box carries over no unknown fields', () => {
		const box = sanitizeText({ ...textBox([{ text: 'a', onclick: 'x', href: 'javascript:1' } as never]), onload: 'x', style: { ...defaultStyle(), backgroundImage: 'url(x)' } })!;
		assert.doesNotMatch(JSON.stringify(box), /onclick|onload|href|url/);
	});
});

// ----------------------------------------------------
// Prototype pollution
// ----------------------------------------------------

describe('a file cannot change built-in objects', () => {
	const clean = () => {
		const o = {} as Record<string, unknown>;
		assert.equal(o.polluted, undefined);
		assert.equal(o.isLocked, undefined);
		assert.equal(Object.keys(Object.prototype).length, 0);
	};
	const evil = '{"polluted":true,"isLocked":true}';
	const places: [string, string][] = [
		['the notebook', `{"__proto__":${evil},"constructor":{"prototype":${evil}},"pages":[{"id":"p"}]}`],
		['a page', `{"pages":[{"id":"p","__proto__":${evil},"constructor":{"prototype":${evil}}}]}`],
		['a stroke', `{"pages":[{"id":"p","strokes":[{"id":"s","__proto__":${evil},"points":[{"x":1,"y":1}],"style":{"__proto__":${evil},"width":1,"color":"#000","tool":"pen"}}]}]}`],
		['a text box', `{"pages":[{"id":"p","texts":[{"id":"t","x":0,"y":0,"width":99,"__proto__":${evil},"style":{"__proto__":${evil}},"blocks":[{"type":"p","__proto__":${evil},"runs":[{"text":"a","__proto__":${evil}}]}]}]}]}`],
		['study tape', `{"pages":[{"id":"p","tapes":[{"id":"t","width":9,"points":[{"x":1,"y":1}],"__proto__":${evil},"strokes":[{"__proto__":${evil}}]}]}]}`],
		['an excerpt', `{"pages":[{"id":"p","clips":[{"id":"abc","name":"n","x":1,"y":1,"width":9,"height":9,"__proto__":${evil}}]}]}`],
	];
	for (const [what, json] of places) {
		it(`keys such as __proto__ in ${what} stay harmless through load, copy, undo and save`, () => {
			const engine = new NotebookEngine(NotebookEngine.deserialize(json));
			const id = engine.getPages()[0]!.id;
			engine.duplicatePage(id);
			engine.undo();
			engine.redo();
			NotebookEngine.deserialize(engine.serialize());
			clean();
		});
	}
	it('loaded text boxes, tape and excerpts do not even inherit the smuggled values', () => {
		const doc = NotebookEngine.deserialize(`{"pages":[{"id":"p",${[places[3]![1], places[4]![1], places[5]![1]].map((s) => s.slice('{"pages":[{"id":"p",'.length, -3)).join(',')}}]}`);
		const p = doc.pages[0]!;
		for (const item of [p.texts![0], p.tapes![0], p.clips![0]]) assert.equal((item as unknown as Record<string, unknown>).isLocked, undefined);
	});

	async function settingsFrom(json: string) {
		const plugin = Object.create(BetterNotebookPlugin.prototype) as BetterNotebookPlugin;
		(plugin as unknown as { loadData: () => Promise<unknown> }).loadData = async () => JSON.parse(json) as unknown;
		await plugin.loadSettings();
		return plugin.settings;
	}
	it('a settings file with __proto__ neither pollutes nor overrides the defaults', async () => {
		const settings = await settingsFrom(`{"__proto__":{"polluted":true,"stylusOnlyMode":true},"constructor":{"prototype":{"polluted":true}}}`);
		assert.equal(settings.stylusOnlyMode, false);
		clean();
	});
	for (const [what, json] of [['null', 'null'], ['a list', '[]'], ['a text', '"x"'], ['a number', '7']] as const) {
		it(`a settings file that is only ${what} gives the defaults`, async () => {
			const settings = await settingsFrom(json);
			for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof typeof DEFAULT_SETTINGS)[]) assert.deepEqual(settings[key], DEFAULT_SETTINGS[key], key);
		});
	}

	it('a language named like an object member counts as unknown', { todo: 'BUG: `lang in TRANSLATIONS` accepts inherited names such as "constructor" (i18n/index.ts setLanguage)' }, () => {
		try {
			setLanguage('constructor');
			assert.equal(getLanguageSetting(), 'auto');
		} finally {
			setLanguage('en');
		}
	});
	it('odd language values never leave the interface without words', () => {
		for (const lang of ['__proto__', 'toString', '../de', '<b>', 'EN', '']) {
			setLanguage(lang);
			assert.equal(t('sidebar_page'), 'Page', lang);
		}
		setLanguage('en');
		assert.equal(getEffectiveLanguage(), 'en');
	});
	it('a file type named like an object member is shown as a PNG, not as code', { todo: 'BUG: MIME_BY_EXT[ext] finds inherited members, "constructor" gives a function (image-files.ts mimeForExtension)' }, () => {
		assert.equal(mimeForExtension('constructor'), 'image/png');
	});
	it('unknown and script file types get a picture type, never HTML or JavaScript', () => {
		for (const ext of ['html', 'js', 'xhtml', 'php', '', '../png']) assert.equal(mimeForExtension(ext), 'image/png');
	});
});

// ----------------------------------------------------
// Files and folders
// ----------------------------------------------------

const HOSTILE_NAMES = ['../../evil', '..\\..\\evil', '/etc/passwd', 'C:\\Windows\\evil', 'a/../../b', 'a\\b', 'con:stream', '<script>', 'a|b?c*d"e'];

describe('names typed or taken from files stay inside their folder', () => {
	for (const name of HOSTILE_NAMES) {
		it(`a notebook called ${JSON.stringify(name)} lands directly in the notebooks folder`, async () => {
			const v = fakeVault(['Notebooks/']);
			const file = await new NotebookStore(v.app).createNewNotebookFile(name);
			assert.equal(file.parent?.path, 'Notebooks');
			assert.match(file.path, /^Notebooks\/[^/\\:*?"<>|]+\.bnp$/);
		});
	}
	it('renaming a notebook cannot move it out of its folder', async () => {
		for (const name of ['../../evil', '..\\evil', '/evil', 'x/../../evil']) {
			const v = fakeVault(['Notebooks/Mathe/A.bnp']);
			let path = '';
			try {
				path = await new NotebookStore(v.app).renameNotebookFile(v.get('Notebooks/Mathe/A.bnp') as TFile, name);
			} catch {
				path = 'Notebooks/Mathe/A.bnp'; // refused is fine too
			}
			assert.match(path, /^Notebooks\/Mathe\/[^/\\]+\.bnp$/, name);
			assert.ok(v.get(path));
		}
	});
	it('a new folder called ../x or \\x stays one folder below the notebooks folder', async () => {
		for (const name of ['x/../../y', 'x\\..\\y', '/abs']) {
			const v = fakeVault(['Notebooks/']);
			const f = await new NotebookStore(v.app).createFolder(name);
			assert.equal(f.parent?.path, 'Notebooks');
		}
	});
	it('names that are only dots or hidden are refused for folders and notebooks alike', async () => {
		const v = fakeVault(['Notebooks/A.bnp', 'Notebooks/F/']);
		const store = new NotebookStore(v.app);
		for (const name of ['.', '..', '...', '.obsidian', ' .git ']) {
			await assert.rejects(store.createFolder(name), name);
			await assert.rejects(store.renameFolder(v.get('Notebooks/F') as TFolder, name), name);
			await assert.rejects(store.renameNotebookFile(v.get('Notebooks/A.bnp') as TFile, name), name);
		}
		assert.ok(v.get('Notebooks/A.bnp') && v.get('Notebooks/F'));
	});
	it('a new notebook with a refused name gets the default name instead of a hidden file', async () => {
		const v = fakeVault(['Notebooks/']);
		for (const name of ['..', '.obsidian', '   ']) assert.match((await new NotebookStore(v.app).createNewNotebookFile(name)).basename, /^New notebook( \d)?$/);
	});
	it('a PDF from the computer keeps no path from its name', async () => {
		for (const name of ['../../.obsidian/plugins/x.pdf', '..\\x.PDF', '/tmp/x.pdf']) {
			const v = fakeVault(['Notebooks/M/']);
			const f = await new NotebookStore(v.app).placePdf({ name, data: new ArrayBuffer(1) }, 'Notebooks/M');
			assert.match(f.path, /^Notebooks\/M\/[^/\\]+\.pdf$/);
		}
	});
	it('a PDF called ".pdf" or "...pdf" is not stored as a hidden file', async () => {
		for (const name of ['.pdf', '...pdf', '.hidden.pdf']) {
			const v = fakeVault(['Notebooks/']);
			const f = await new NotebookStore(v.app).placePdf({ name, data: new ArrayBuffer(1) }, 'Notebooks');
			assert.equal(f.name, 'PDF.pdf');
		}
	});
	it('a second PDF with the same name never replaces the first', async () => {
		const v = fakeVault(['Notebooks/Skript.pdf']);
		const first = v.get('Notebooks/Skript.pdf');
		const f = await new NotebookStore(v.app).placePdf({ name: 'skript.pdf', data: new ArrayBuffer(1) }, 'Notebooks');
		assert.equal(f.path, 'Notebooks/skript 2.pdf');
		assert.equal(v.get('Notebooks/Skript.pdf'), first);
	});
	it('a new notebook never replaces one with the same name', async () => {
		const v = fakeVault();
		v.write('Notebooks/A.bnp', 'precious');
		await new NotebookStore(v.app).createNewNotebookFile('A');
		assert.equal(v.read('Notebooks/A.bnp'), 'precious');
	});
	it('a folder whose name only begins like the notebooks folder is not deleted', async () => {
		const v = fakeVault(['Notebooks/', 'Notebooks2/A.bnp', 'Notebooks-old/']);
		const store = new NotebookStore(v.app);
		for (const path of ['Notebooks2', 'Notebooks-old']) await assert.rejects(store.deleteFolder(v.get(path) as TFolder));
		assert.ok(v.get('Notebooks2/A.bnp'));
	});
	it('only notebooks can be deleted as notebooks, whatever the name looks like', async () => {
		const v = fakeVault(['a.bnp.md', 'b.bnp ', 'note.md', 'c.BNPX']);
		for (const path of ['a.bnp.md', 'b.bnp ', 'note.md', 'c.BNPX']) await assert.rejects(new NotebookStore(v.app).deleteNotebook(v.get(path) as TFile));
	});
	it('the last notebook in synced settings must exist in the vault, else the usual one opens', async () => {
		for (const lastActiveNotebookPath of ['../../etc/passwd', '/etc/passwd', '.obsidian/app.json', 'Notebooks']) {
			const v = fakeVault(['Notebooks/A.bnp']);
			const store = new NotebookStore(v.app, { settings: { ...DEFAULT_SETTINGS, lastActiveNotebookPath } } as never);
			assert.equal((await store.resolveOrCreateActiveNotebook()).path, 'Notebooks/A.bnp', lastActiveNotebookPath);
		}
	});
	it('a notebooks folder of "../x" in synced settings is not used', { todo: 'BUG: settings.notebooksFolder is passed on with ".." (notebook-store.ts getFolder); only Obsidian itself refuses it' }, async () => {
		const asked: string[] = [];
		const v = fakeVault();
		(v.app as unknown as { vault: { createFolder: (p: string) => Promise<unknown> } }).vault.createFolder = async (p) => void asked.push(p);
		await new NotebookStore(v.app, { settings: { ...DEFAULT_SETTINGS, notebooksFolder: '../../x' } } as never).ensureFolderExists();
		assert.deepEqual(asked.filter((p) => p.includes('..')), []);
	});
	it('a PDF outside the notebooks folder never decides where the import goes', () => {
		assert.equal(importTarget(null, '../../x/a.pdf', 'Notebooks'), 'Notebooks');
		assert.equal(importTarget(null, 'Notebooks2/a.pdf', 'Notebooks'), 'Notebooks');
		assert.equal(importTarget(null, 'a.pdf', 'Notebooks'), 'Notebooks');
	});
});

describe('PDF paths in shared notebooks', () => {
	it('a path that is no file in the vault is reported as missing and nothing is read', async () => {
		const read: string[] = [];
		const app = { vault: { getAbstractFileByPath: (p: string) => (p === 'folder' ? new TFolder() : null), readBinary: async (f: TFile) => void read.push(f.path) } };
		const source = new PdfSource(app as unknown as App);
		for (const path of ['../../secret.pdf', '/etc/passwd', 'folder', '', '__proto__']) await assert.rejects(source.bytes(path), PdfMissingError, path);
		assert.deepEqual(read, []);
	});
	it('renaming a PDF leaves damaged notebooks byte for byte as they are', async () => {
		const v = fakeVault();
		const damaged = '{"pages":[{"pdf":{"path":"Notebooks/a.pdf"';
		v.write('Notebooks/Broken.bnp', damaged);
		assert.equal(await new NotebookStore(v.app).rewritePdfReferences('Notebooks/a.pdf', 'Notebooks/b.pdf'), 0);
		assert.equal(v.read('Notebooks/Broken.bnp'), damaged);
	});
	it('a notebook that only mentions the path in a title is not rewritten', async () => {
		const v = fakeVault();
		const raw = notebook([{ id: 'p', title: 'about Notebooks/a.pdf' }]);
		v.write('Notebooks/A.bnp', raw);
		assert.equal(await new NotebookStore(v.app).rewritePdfReferences('Notebooks/a.pdf', 'x.pdf'), 0);
		assert.equal(v.read('Notebooks/A.bnp'), raw);
	});
	it('one notebook with a senseless PDF entry does not stop the others from following a rename', { todo: 'BUG: path.startsWith / pages null throws in rewritePdfPaths, so later notebooks keep the old path (pdf-references.ts)' }, async () => {
		const v = fakeVault();
		v.write('Notebooks/A.bnp', notebook([null, { id: 'p', pdf: { path: 5, x: 'a.pdf' } }]));
		v.write('Notebooks/B.bnp', notebook([{ id: 'p', pdf: { path: 'a.pdf', page: 1 } }]));
		await new NotebookStore(v.app).rewritePdfReferences('a.pdf', 'b.pdf');
		assert.match(v.read('Notebooks/B.bnp')!, /"path":"b\.pdf"/);
	});
});

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const img = (over: Partial<PageImage> = {}): PageImage => ({ id: 'i', src: PNG, x: 0, y: 0, width: 10, height: 10, ...over });
function imageApp(existing: string[] = []) {
	const written: string[] = [];
	const looked: string[] = [];
	const asFile = (path: string) => Object.assign(new TFile(), { path, extension: 'png' });
	const app = {
		vault: {
			createBinary: async (path: string) => { written.push(path); existing.push(path); },
			getAbstractFileByPath: (path: string) => { looked.push(path); return existing.includes(path) ? asFile(path) : null; },
			readBinary: async () => new ArrayBuffer(4),
		},
		fileManager: { getAvailablePathForAttachment: async (name: string) => `attachments/${name}` },
		metadataCache: { getFirstLinkpathDest: (name: string) => { looked.push(`link:${name}`); return null; } },
	};
	return { files: new ImageFiles(app as unknown as App), written, looked };
}

describe('pictures in shared notebooks', () => {
	it('a vaultPath from the file never decides where a picture is written', async () => {
		for (const vaultPath of ['../../evil.png', '.obsidian/plugins/x/main.js', '/abs.png', 'note.md']) {
			const a = imageApp(['note.md']);
			await a.files.externalize({ pages: [page({ images: [img({ vaultPath, originalSrc: `${PNG}A`, originalVaultPath: vaultPath })] })] } as never, 'Notebooks/A.bnp', 'A');
			assert.equal(a.written.length, 2);
			for (const path of a.written) assert.match(path, /^attachments\/A(-original)?-\w+\.png$/);
		}
	});
	it('the notebook name in the picture name cannot add folders or link characters', async () => {
		for (const name of ['../../evil', 'a\\b', 'x#y^z[1]|2', '..']) {
			const a = imageApp();
			await a.files.externalize({ pages: [page({ images: [img()] })] } as never, 'A.bnp', name);
			assert.match(a.written[0]!, /^attachments\/[^/\\#^[\]|:*?"<>]+\.png$/, name);
		}
	});
	const types: [string, string][] = [
		['HTML', 'data:text/html,<script>alert(1)</script>'],
		['JavaScript', 'data:text/javascript;base64,YWxlcnQoMSk='],
		['a program', 'data:application/octet-stream;base64,TVo='],
		['a type with a path in it', 'data:image/../../x.js;base64,AAAA'],
		['no type at all', 'data:,x'],
	];
	for (const [what, src] of types) {
		it(`${what} dressed up as a picture is not written to the vault and stays in the notebook`, async () => {
			const a = imageApp();
			const doc = { pages: [page({ images: [img({ src })] })] } as unknown as NotebookDocument;
			assert.equal(await a.files.externalize(doc, 'A.bnp', 'A'), false);
			assert.deepEqual(a.written, []);
			assert.match(JSON.stringify(doc, a.files.replacer()), new RegExp(src.slice(0, 12)));
		});
	}
	it('a type named like an object member writes no file', { todo: 'BUG: EXT_BY_MIME[mime] finds inherited members: "data:constructor,x" writes "A-….function Object() …" (image-files.ts write)' }, async () => {
		const a = imageApp();
		await a.files.externalize({ pages: [page({ images: [img({ src: 'data:constructor,x' })] })] } as never, 'A.bnp', 'A');
		assert.deepEqual(a.written, []);
	});
	it('one picture with a damaged address does not keep the others from being stored', { todo: 'BUG: decodeURIComponent is outside the try in ImageFiles.write, "%" rejects the whole run (image-files.ts)' }, async () => {
		const a = imageApp();
		await a.files.externalize({ pages: [page({ images: [img({ src: 'data:image/svg+xml,%' }), img({ id: 'j' })] })] } as never, 'A.bnp', 'A').catch(() => undefined);
		assert.equal(a.written.length, 1);
	});
	it('a new picture is not lost although its vaultPath names another file', () => {
		const a = imageApp(['other.png']);
		a.files.register('other.png', 'blob:other');
		const saved = JSON.stringify(page({ images: [img({ vaultPath: 'other.png' })] }), a.files.replacer());
		assert.ok(saved.includes(PNG));
	});
	it('only "src" fields of pictures with a file are left out when saving, never other text', () => {
		const a = imageApp();
		a.files.register('x.png', 'blob:x');
		const saved = JSON.stringify({ title: 'blob:x', vaultPath: 'x.png', text: 'blob:x', src: 'blob:x' }, a.files.replacer());
		assert.deepEqual(JSON.parse(saved), { title: 'blob:x', vaultPath: 'x.png', text: 'blob:x' });
	});
	it('a picture path that is gone is only looked up by its file name, and stays in the notebook', async () => {
		const a = imageApp();
		const doc = { pages: [page({ images: [img({ src: '', vaultPath: '../../etc/pic.png' })] })] } as unknown as NotebookDocument;
		assert.equal((await a.files.loadDocument(doc, 'A.bnp')).size, 0);
		assert.deepEqual(a.looked, ['../../etc/pic.png', 'link:pic.png']);
		assert.equal(doc.pages[0]!.images[0]!.vaultPath, '../../etc/pic.png');
	});

	const remote: [string, Partial<NotebookPage>][] = [
		['a picture', { images: [img({ src: 'https://evil.example/pixel.png' })] }],
		['the uncropped original of a picture', { images: [img({ originalSrc: 'http://evil.example/o.png' })] }],
		['the paper', { background: 'image', backgroundImage: img({ src: '//evil.example/paper.png' }) }],
		['a file of the computer', { images: [img({ src: 'file:///etc/passwd' })] }],
	];
	for (const [what, over] of remote) {
		it(`${what} pointing outside the vault is dropped on load, so opening a notebook contacts nobody`, { todo: 'BUG: image addresses are not checked on load; https:/file: sources are fetched when the notebook or an embed is shown (notebook-engine.ts deserialize)' }, () => {
			assert.doesNotMatch(JSON.stringify(load([page(over)])), /evil|passwd/);
		});
	}
});

// ----------------------------------------------------
// Export
// ----------------------------------------------------

describe('export: names and places', () => {
	const file = (basename = 'Mathe') => Object.assign(new TFile(), { path: `N/${basename}.bnp`, basename, parent: Object.assign(new TFolder(), { path: 'N' }) });
	const g = globalThis as { createEl?: unknown; window?: { require?: unknown; setTimeout?: unknown } };
	const saved = { createEl: g.createEl, window: g.window };
	before(() => {
		g.window ??= globalThis as never;
		g.createEl = () => ({ width: 0, height: 0, getContext: () => recordingContext().ctx, toBlob: (done: (b: Blob) => void) => done(new Blob(['x'])) });
	});
	after(() => { Object.assign(g, saved); });

	/** Desktop with a disk that only exists in memory. */
	function desktop(answer: { file?: string; folder?: string }, exists: string[] = [], stored: unknown = null) {
		const disk = { files: [] as string[], folders: [] as string[], asked: [] as { defaultPath: string; properties: string[] }[], kept: [] as unknown[] };
		(Platform as { isDesktopApp: boolean }).isDesktopApp = true;
		const dialog = {
			showSaveDialog: async (o: never) => { disk.asked.push(o); return { canceled: !answer.file, filePath: answer.file }; },
			showOpenDialog: async (o: never) => { disk.asked.push(o); return { canceled: !answer.folder, filePaths: answer.folder ? [answer.folder] : [] }; },
		};
		const modules: Record<string, unknown> = {
			electron: { remote: { dialog, shell: { showItemInFolder() {} }, app: { getPath: () => '/home/u/Downloads' } } },
			fs: { promises: { writeFile: async (p: string) => void disk.files.push(p), mkdir: async (p: string) => void disk.folders.push(p) }, existsSync: (p: string) => exists.includes(p) || disk.folders.includes(p) },
			path: nodePath.posix,
		};
		g.window!.require = (id: string) => modules[id];
		const app = { vault: {}, loadLocalStorage: () => stored, saveLocalStorage: (_k: string, v: unknown) => void disk.kept.push(v) } as unknown as App;
		return { disk, app, done() { (Platform as { isDesktopApp: boolean }).isDesktopApp = false; delete g.window!.require; } };
	}
	const png = (pages: NotebookPage[]): ExportOptions => ({ format: 'png', pages, wholeNotebook: true, withPattern: false, withTapes: false });

	it('PNG pages of a notebook go into one new folder, one file each', async () => {
		const d = desktop({ folder: '/home/u' });
		try {
			const target = (await chooseExportTarget(d.app, file(), 'Mathe', 'png', true))!;
			await exportPages(d.app, file(), png([page(), page({ id: 'p2', pageNumber: 2 })]), target);
			assert.deepEqual(d.disk, { ...d.disk, folders: ['/home/u/Mathe'], files: ['/home/u/Mathe/Mathe - Page 1.png', '/home/u/Mathe/Mathe - Page 2.png'] });
		} finally {
			d.done();
		}
	});
	it('a page number that is a path cannot write outside the chosen folder', { todo: 'BUG: pageNumber from the file goes into the export file name unchecked: "/../../x" escapes the folder (notebook-export.ts pageLabel, export-target.ts write)' }, async () => {
		const d = desktop({ folder: '/home/u' });
		try {
			const [evil] = load([{ ...page(), pageNumber: '/../../../.config/autostart/x' }]).pages;
			const target = (await chooseExportTarget(d.app, file(), 'Mathe', 'png', true))!;
			await exportPages(d.app, file(), png([evil!]), target);
			for (const path of d.disk.files) assert.ok(path.startsWith('/home/u/Mathe/'), path);
		} finally {
			d.done();
		}
	});
	it('on a phone a page number that is a path stays in the export folder too', { todo: 'BUG: same as above for exports into the vault; only Obsidian refuses ".." (export-target.ts vaultTarget)' }, async () => {
		const written: string[] = [];
		const app = { vault: { getAbstractFileByPath: () => null, createFolder: async () => {}, createBinary: async (p: string) => void written.push(p) } } as unknown as App;
		const target = (await chooseExportTarget(app, file(), 'Mathe', 'png', true))!;
		await exportPages(app, file(), png(load([{ ...page(), pageNumber: '/../../x' }]).pages), target);
		for (const path of written) assert.ok(nodePath.posix.normalize(path).startsWith('N/Mathe/'), path);
	});
	it('an export into a folder that exists makes a new one beside it', async () => {
		const d = desktop({ folder: '/home/u' }, ['/home/u/Mathe', '/home/u/Mathe 2']);
		try {
			await chooseExportTarget(d.app, file(), 'Mathe', 'png', true);
			assert.deepEqual(d.disk.folders, ['/home/u/Mathe 3']);
		} finally {
			d.done();
		}
	});
	it('the save dialog asks before replacing a file', async () => {
		const d = desktop({ file: '/home/u/a.pdf' });
		try {
			await chooseExportTarget(d.app, file(), 'Mathe', 'pdf', false);
			assert.ok(d.disk.asked[0]!.properties.includes('showOverwriteConfirmation'));
			assert.equal(d.disk.asked[0]!.defaultPath, '/home/u/Downloads/Mathe.pdf');
		} finally {
			d.done();
		}
	});
	it('a name chosen without the extension never silently replaces a file that has it', async () => {
		const d = desktop({ file: '/home/u/a' }, ['/home/u/a.pdf']);
		try {
			const target = (await chooseExportTarget(d.app, file(), 'Mathe', 'pdf', false))!;
			await target.write('ignored', new ArrayBuffer(1));
			assert.deepEqual(d.disk.files, ['/home/u/a 2.pdf']);
		} finally {
			d.done();
		}
	});
	it('one file goes exactly where the person chose, whatever name the notebook suggests', async () => {
		const d = desktop({ file: '/home/u/chosen.pdf' });
		try {
			const target = (await chooseExportTarget(d.app, file(), 'Mathe', 'pdf', false))!;
			await target.write('../../evil.pdf', new ArrayBuffer(1));
			assert.deepEqual(d.disk.files, ['/home/u/chosen.pdf']);
		} finally {
			d.done();
		}
	});
	it('cancelling the dialog writes nothing and forgets nothing', async () => {
		for (const several of [true, false]) {
			const d = desktop({});
			try {
				assert.equal(await chooseExportTarget(d.app, file(), 'Mathe', 'png', several), null);
				assert.deepEqual([d.disk.files, d.disk.folders, d.disk.kept], [[], [], []]);
			} finally {
				d.done();
			}
		}
	});
	it('a remembered folder that is gone or no text falls back to the downloads', async () => {
		for (const stored of ['/gone', 5, { a: 1 }, null]) {
			const d = desktop({}, [], stored);
			try {
				await chooseExportTarget(d.app, file(), 'M', 'pdf', false);
				assert.equal(d.disk.asked[0]!.defaultPath, '/home/u/Downloads/M.pdf');
			} finally {
				d.done();
			}
		}
	});
	it('in the vault an export never replaces a file', async () => {
		const v = fakeVault(['N/Mathe.pdf', 'N/Mathe 2.pdf']);
		const target = (await chooseExportTarget(v.app, file(), 'Mathe', 'pdf', false))!;
		await target.write('Mathe.pdf', new ArrayBuffer(1));
		assert.equal(target.location(), 'N/Mathe 3.pdf');
	});
	it('a selection of a thousand pages still gives a file name that fits', () => {
		const pages = Array.from({ length: 1000 }, (_, i) => page({ pageNumber: i * 2 + 1 }));
		assert.ok(exportName(file(), { ...png(pages), wholeNotebook: false }).length < 100);
	});
	it('page selections far outside the notebook are refused at once', () => {
		for (const text of ['1-999999999', '1-1e9', '99999999999999999999', '0', '-1', '1--3', '1-3-5', '1;;2', '0x10', 'NaN', '１']) assert.equal(within(50, () => parsePageRange(text, 5)), null, text);
	});
	it('a page selection of 50 000 entries is read quickly', () => {
		assert.deepEqual(within(500, () => parsePageRange(Array(50_000).fill('1-5').join(','), 5)), [1, 2, 3, 4, 5]);
	});
});

describe('export: what gets into a PDF', () => {
	const TITLES: [string, string][] = [
		['closing the string and adding an action', ') /OpenAction << /S /JavaScript /JS (app.alert(1)) >> ('],
		['ending the object', '> >> endobj 99 0 obj << /Type /Catalog >> endobj'],
		['a fake end of file', '%%EOF\ntrailer << /Root 99 0 R >>'],
		['backslashes and line breaks', '\\) \r\n\\\\('],
		['emoji, umlauts and Chinese', '😀 ü 漢字'],
	];
	for (const [what, title] of TITLES) {
		it(`a title with ${what} is only a title`, async () => {
			const pdf = new PdfDocument(title);
			pdf.addPage(100, 100);
			const bytes = await pdf.build();
			assert.doesNotMatch(readable(bytes), /JavaScript|OpenAction|99 0 obj|99 0 R/);
			const doc = await PDFDocument.load(bytes, { updateMetadata: false });
			assert.equal(doc.getPageCount(), 1);
			assert.equal(doc.getTitle(), title);
		});
	}
	const COLOURS = ['1 0 0 rg /X Do', ') Tj', '#12345G', 'rgb(1,2,3) Do', 'url(#x)', '#ff', '', 'red\n0 0 m', '#1234567890'];
	for (const color of COLOURS) {
		it(`the colour ${JSON.stringify(color)} gives three numbers and nothing else`, () => {
			assert.match(pdfColor(color), /^(0|1|0\.\d{1,3}) (0|1|0\.\d{1,3}) (0|1|0\.\d{1,3})$/);
		});
	}
	it('rgb() with huge numbers stays within white', () => {
		assert.equal(pdfColor(`rgb(${'9'.repeat(400)}, 999, 0)`), '1 1 0');
	});
	it('strokes with senseless numbers write only numbers PDF knows', async () => {
		const pdf = new PdfDocument('x');
		const p = pdf.addPage(100, 100);
		p.beginPath();
		p.moveTo(NaN, Infinity);
		p.lineTo(-Infinity, 1e-9);
		p.lineTo(123456789.123456, -0);
		p.lineWidth = NaN;
		p.setLineDash([NaN, 1e-7]);
		p.stroke();
		assert.doesNotMatch(p.content, /NaN|Infinity|e[-+]\d/);
		assert.match(p.content, /0 0 m\n0 0 l\n123456789\.123 0 l/);
	});
	it('coordinates like 1e300 do not make the PDF unreadable', { todo: 'BUG: toFixed gives "1e+300" for numbers from 1e21 on, which PDF does not know (pdf-writer.ts num)' }, () => {
		const p = new PdfDocument('x').addPage(100, 100);
		p.beginPath();
		p.moveTo(1e300, 1);
		p.lineTo(1, 1);
		p.stroke();
		assert.doesNotMatch(p.content, /e\+/);
	});
	it('opacity outside 0…1 is limited', () => {
		const p = new PdfDocument('x').addPage(100, 100);
		for (const a of [-5, 7, 1e308]) {
			p.globalAlpha = a;
			p.beginPath();
			p.moveTo(0, 0);
			p.lineTo(1, 1);
			p.stroke();
		}
		assert.deepEqual([...p.graphicsStates.keys()].sort(), ['/CA 0 /ca 0 /BM /Normal', '/CA 1 /ca 1 /BM /Normal']);
	});

	async function hostileOriginal(): Promise<Uint8Array> {
		const doc = await PDFDocument.create();
		const p = doc.addPage([200, 200]);
		p.drawText('CONTENT');
		const js = doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') });
		doc.catalog.set(PDFName.of('OpenAction'), js);
		doc.catalog.set(PDFName.of('AA'), doc.context.obj({ WC: js }));
		doc.addJavaScript('start', 'app.alert(2)');
		await doc.attach(new Uint8Array([77, 90]), 'evil.exe');
		doc.setTitle('Original title');
		return doc.save();
	}
	async function merged(): Promise<PDFDocument> {
		const ink = new PdfDocument('Mine');
		ink.addPage(267, 267);
		const pages = [page({ background: 'pdf', pdf: { path: 'a.pdf', page: 1 } })];
		const bytes = await mergeWithOriginals(await ink.build(), pages, hostileOriginal);
		return PDFDocument.load(bytes, { updateMetadata: false });
	}
	it('scripts that run when the original opens are not taken into the export', async () => {
		const doc = await merged();
		for (const key of ['OpenAction', 'AA', 'Names', 'AcroForm']) assert.equal(doc.catalog.has(PDFName.of(key)), false, key);
		const actions = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.has(PDFName.of('JS')));
		assert.equal(actions.length, 0);
	});
	it('files attached to the original are not taken into the export', async () => {
		const doc = await merged();
		const found = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && (o.has(PDFName.of('EF')) || o.get(PDFName.of('Type')) === PDFName.of('Filespec')));
		assert.equal(found.length, 0);
	});
	it('the export carries the title of the notebook, not of the original', async () => {
		assert.equal((await merged()).getTitle(), 'Mine');
	});
	it('a hostile title survives the merge as text as well', async () => {
		const title = ') >> /OpenAction (';
		const ink = new PdfDocument(title);
		ink.addPage(10, 10);
		const doc = await PDFDocument.load(await mergeWithOriginals(await ink.build(), [page()], async () => new Uint8Array()), { updateMetadata: false });
		assert.equal(doc.getTitle(), title);
		assert.equal(doc.catalog.has(PDFName.of('OpenAction')), false);
		assert.ok(PDFHexString && doc.getPageCount() === 1);
	});
	it('a page number outside the original stops the export instead of giving another page', async () => {
		const ink = new PdfDocument('x');
		ink.addPage(10, 10);
		const bytes = await ink.build();
		for (const n of [0, 2, -1, NaN]) await assert.rejects(mergeWithOriginals(bytes, [page({ background: 'pdf', pdf: { path: 'a', page: n } })], hostileOriginal), String(n));
	});
	it('something that is no PDF stops the export with an error, not with an empty file', async () => {
		const ink = new PdfDocument('x');
		ink.addPage(10, 10);
		const bytes = await ink.build();
		await assert.rejects(mergeWithOriginals(bytes, [page({ background: 'pdf', pdf: { path: 'a', page: 1 } })], async () => new TextEncoder().encode(SCRIPT)));
	});
});

// ----------------------------------------------------
// Links in notes
// ----------------------------------------------------

describe('embed links in notes', () => {
	const doc = load([page({ title: 'Intro' }), page({ id: 'p2', pageNumber: 2, title: '100%' }), page({ id: 'p3', pageNumber: 3, title: SCRIPT })]);

	const nothing = ['#../../secret', '#javascript:alert(1)', '#99999999999999999999', '#-', '#constructor', '#__proto__', '#clip-', '#clip-../x'];
	for (const ref of nothing) {
		it(`${ref} finds no page and no excerpt`, () => {
			assert.equal(findEmbeddedPage(doc, ref), null);
			assert.equal(findClip(doc, ref), null);
		});
	}
	it('a page whose title is markup is found by exactly that title', () => {
		assert.equal(findEmbeddedPage(doc, `#${SCRIPT}`)?.id, 'p3');
	});
	for (const ref of ['#100%', '#%E0%A4%A', '#%']) {
		it(`the damaged escape in ${ref} does not throw`, { todo: 'BUG: decodeURIComponent throws on "%" in a link: the embed stays empty without a message (page-embed.ts findEmbeddedPage)' }, () => {
			assert.doesNotThrow(() => findEmbeddedPage(doc, ref));
		});
	}
	it('a link of 100 000 characters is answered quickly', () => {
		for (const ref of ['a'.repeat(100_000), '1'.repeat(100_000), `${'1a'.repeat(50_000)}`]) assert.equal(within(1000, () => findEmbeddedPage(doc, `#${ref}`)), null);
	});

	async function embed(text: string | (() => Promise<string>), subpath = '#1') {
		const root = new FakeElement();
		const el = root.createDiv() as FakeElement & { clientWidth: number };
		el.clientWidth = 700;
		const g = globalThis as { IntersectionObserver?: unknown };
		const saved = g.IntersectionObserver;
		g.IntersectionObserver = class { observe() {} disconnect() {} };
		const file = Object.assign(new TFile(), { path: 'M.bnp', basename: 'M' });
		const app = { vault: { on: () => ({}), cachedRead: typeof text === 'string' ? async () => text : text } };
		const view = new NotebookPageEmbed({ app, containerEl: el } as unknown as EmbedContext, file, subpath, () => {});
		view.onload();
		const canvas = el.findAll('betternotebook-embed-canvas')[0] as FakeElement & { width: number; height: number; getContext: () => unknown };
		canvas.getContext = () => recordingContext().ctx;
		await view.loadFile();
		g.IntersectionObserver = saved;
		Object.assign(view, { visible: true, renderedWidth: 0 });
		return { el, canvas, caption: el.findAll('betternotebook-embed-caption')[0]!, render: () => (view as unknown as { render(): void }).render() };
	}
	const broken: [string, string][] = [['an empty file', ''], ['half a file', '{"pages":[{"id"'], ['a file that is only null', 'null'], ['HTML', '<html></html>'], ['a list', '[]'], ['no page at all', '{"pages":[]}']];
	for (const [what, text] of broken) {
		it(`a notebook that is ${what} shows a message in the note`, async () => {
			const e = await embed(text);
			assert.ok(e.el.hasClass('is-error'));
			assert.match(e.caption.textContent, /^M#1: ./);
			e.render();
			assert.ok(!(e.canvas.width > 0), 'nothing is drawn');
		});
	}
	it('a notebook that cannot be read from disk shows a message as well', async () => {
		assert.ok((await embed(async () => { throw new Error('EIO'); })).el.hasClass('is-error'));
	});
	it('markup in the link itself is shown as text in the message', async () => {
		const e = await embed(notebook([page()]), `#${SCRIPT.replace(/\d/, 'x')}`);
		assert.ok(e.caption.textContent.includes('<script>'));
		assert.equal(e.caption.children.length, 0);
	});
	it('an excerpt name that is markup goes into the tooltip as text', async () => {
		const e = await embed(notebook([page({ clips: [{ id: 'abc', name: SCRIPT, x: 1, y: 1, width: 50, height: 50 }] })]), '#clip-abc');
		assert.equal(e.el.getAttribute('title'), `M · ${SCRIPT}`);
		assert.equal(e.caption.textContent, '');
	});
	it('the canvas in a note never gets wider than 1600 pixels', async () => {
		const e = await embed(notebook([page({ size: { width: 50_000, height: 50_000 } })]));
		e.el.setAttribute('width', '99999999');
		(e.el as unknown as { clientWidth: number }).clientWidth = 1e9;
		e.render();
		assert.deepEqual([e.canvas.width, e.canvas.height], [1600, 1600]);
	});
	it('a page a thousand times higher than wide does not ask for a gigantic canvas', { todo: 'BUG: only the width of the embed canvas is limited; a crafted page size gives any height (page-embed.ts render)' }, async () => {
		const e = await embed(notebook([page({ size: { width: 100, height: 100_000_000 } })]));
		e.render();
		assert.ok(e.canvas.width * e.canvas.height <= 64e6, String(e.canvas.height));
	});
	it('the PDF page under an embed is never rendered larger than 12 megapixels', () => {
		for (const dims of [{ width: 794, height: 1123 }, { width: 5000, height: 5000 }]) {
			const s = pdfRenderScale(1e9, dims);
			assert.ok(s * s * dims.width * dims.height <= 12_000_000);
		}
	});
});

// ----------------------------------------------------
// Damaged notebooks
// ----------------------------------------------------

describe('damaged entries on a page', () => {
	it('excerpts: ids that could leave an attribute, a path or a link are dropped', () => {
		const ids = ['a"b', '../x', 'a b', '<b>', '', 'a#b', 'ä', 'a'.repeat(3) + '\n', 5, null];
		assert.deepEqual(sanitizeClips(ids.map((id) => ({ id, name: '', x: 0, y: 0, width: 9, height: 9 }))), []);
	});
	it('excerpts: a name of a megabyte is cut and one that is no text is empty', () => {
		const clips = sanitizeClips([{ id: 'a', name: 'x'.repeat(1e6), x: 0, y: 0, width: 9, height: 9 }, { id: 'b', name: { a: 1 }, x: 0, y: 0, width: 9, height: 9 }]);
		assert.deepEqual(clips.map((c) => c.name.length), [200, 0]);
	});
	it('excerpts of 1e308 are cut to the page', () => {
		const [clip] = sanitizeClips([{ id: 'a', name: '', x: -1e308, y: -1e308, width: 1.7e308, height: 1.7e308 }]);
		const cut = cutClip(clip!, { width: 794, height: 1123 });
		assert.deepEqual(cut && [cut.x, cut.y, cut.width, cut.height], [0, 0, 794, 1123]);
	});
	it('ten thousand excerpts with the same id leave one, quickly', () => {
		const one = { id: 'a', name: '', x: 0, y: 0, width: 9, height: 9 };
		assert.equal(within(200, () => sanitizeClips(Array(10_000).fill(one))).length, 1);
	});
	it('tape: a colour that is CSS or see-through becomes the standard yellow', () => {
		const tape = (color: unknown) => sanitizeTapes([{ id: 'a', width: 9, points: [{ x: 1, y: 1 }], color }])[0]!.color;
		for (const color of ['url(x)', 'transparent', '#fff', '#11223344', 'red', 5, undefined, '#12345g']) assert.equal(tape(color), '#FDE9A9', String(color));
		assert.equal(tape('#A1b2C3'), '#A1b2C3');
	});
	it('tape: a width of 1e308 cannot cover more than 2000', () => {
		assert.equal(sanitizeTapes([{ id: 'a', width: 1e308, points: [{ x: 1, y: 1 }] }])[0]!.width, 2000);
	});
	it('tape: points without pressure or with texts are repaired or refused', () => {
		assert.deepEqual(sanitizeTapes([{ id: 'a', width: 9, points: [{ x: 1, y: 2, pressure: 'x', time: null }] }])[0]!.points, [{ x: 1, y: 2, pressure: 0.5, time: 0 }]);
		for (const points of [[{ x: '1', y: 2 }], [null], [[]], {}, 'abc', [{ x: null, y: 1 }]]) assert.deepEqual(sanitizeTapes([{ id: 'a', width: 9, points }]), []);
	});
	it('tape: writing with a broken shape stays as plain writing, an empty entry goes, the strip stays', () => {
		const good = { id: 'g', points: [{ x: 1, y: 1 }], style: { width: 1, color: '#000' } };
		const [tape] = sanitizeTapes([{ id: 'a', width: 9, points: [{ x: 1, y: 1 }], strokes: [{ ...good, id: 'b', shape: {} }, { ...good, id: 'c', shape: { handles: [{ x: 'NaN', y: 0 }] } }, null, good] }]);
		assert.deepEqual(tape!.strokes.map((s) => [s.id, s.shape]), [['b', undefined], ['c', undefined], ['g', undefined]]);
	});
	it('text boxes: a list with holes, texts and numbers keeps the good ones', () => {
		assert.deepEqual(sanitizeTexts([null, 5, 'x', [], textBox([{ text: 'ok' }], { id: 'good' })]).map((x) => x.id), ['good']);
	});
	it('group names that are markup or odd keep the list usable', () => {
		const engine = new NotebookEngine(load([page({ group: SCRIPT }), page({ id: 'p2', group: '__proto__' })]));
		assert.deepEqual(engine.getGroups(), [SCRIPT, 'Standard', '__proto__'].sort());
	});

	const STRUCTURE = 'BUG: entries of a page are not checked on load; one damaged entry makes the whole notebook unreadable or crashes later (notebook-engine.ts deserialize)';
	const crash: [string, () => unknown, true?][] = [
		['an empty picture entry', () => load([page({ images: [null] as never })])],
		['pictures that are no list', () => load([page({ images: { length: 1 } as never })])],
		['an empty page entry', () => new NotebookEngine(load([null, page()])).getPage('p1')!.id],
		['a stroke without style', () => drawWholePage(recordingContext().ctx, load([page({ strokes: [{ id: 's', points: [{ x: 1, y: 1 }] }] as never })]).pages[0]!, 1, () => null, false), true],
		['strokes that are no list', () => new NotebookEngine(load([page({ strokes: { length: 1 } as never })])).snapshotPage('p1'), true],
	];
	for (const [what, run, fixed] of crash) {
		it(`${what} does not make the rest of the notebook unusable`, fixed ? {} : { todo: STRUCTURE }, () => {
			assert.doesNotThrow(run);
		});
	}
	for (const [what, size] of [['zero', { width: 0, height: 0 }], ['negative', { width: -5, height: -5 }], ['a text', { width: 'x', height: 'y' }], ['1e9', { width: 1e9, height: 1e9 }]] as const) {
		it(`a page size of ${what} is replaced by one that can be shown`, { todo: 'BUG: page.size is not checked on load; huge values freeze pattern drawing and ask for gigantic canvases (notebook-engine.ts deserialize)' }, () => {
			const p = load([page({ size: size as never })]).pages[0]!;
			const s = p.size ?? { width: 794, height: 1123 };
			assert.ok(s.width > 0 && s.height > 0 && s.width <= 20_000 && s.height <= 20_000, JSON.stringify(s));
		});
	}
});

describe('a damaged notebook is never overwritten', () => {
	const settings = { ...DEFAULT_SETTINGS, storeImagesAsFiles: false };
	/** A notebook view without its window, and a file that is saved the way Obsidian does it. */
	function opened(data: string) {
		const logged = console.error;
		const view = Object.assign(Object.create(DrawingView.prototype) as object, {
			pageCanvases: new Map(), openTapes: new Set(), engine: new NotebookEngine(), plugin: { settings, saveSettings: async () => {} },
			file: Object.assign(new TFile(), { path: 'A.bnp', basename: 'A' }), imageFiles: imageApp().files,
		}) as unknown as DrawingView;
		const disk = { text: data };
		console.error = () => {};
		try {
			view.setViewData(data, true);
		} finally {
			console.error = logged;
		}
		return {
			view, disk,
			/** Obsidian writes whenever the text differs from what it loaded; also when the file is closed. */
			save() { const next = view.getViewData(); if (next !== disk.text) disk.text = next; },
		};
	}
	const files: [string, string][] = [
		['cut off by an interrupted sync', notebook([page({ title: 'Precious' })]).slice(0, -40)],
		['with a sync conflict marker inside', `<<<<<<< HEAD\n${notebook([page()])}\n=======`],
		['with one empty picture entry', notebook([page({ title: 'Precious', images: [null] as never })])],
	];
	for (const [what, data] of files) {
		it(`a file ${what} is the same after opening and closing it`, { todo: 'BUG (data loss): setViewData puts an empty notebook in place of an unreadable file, and closing the tab saves it over the file (drawing-view.ts setViewData)' }, () => {
			const v = opened(data);
			v.save();
			assert.equal(v.disk.text, data);
		});
	}
	it('a good notebook keeps its pages when it is opened and closed', () => {
		const v = opened(notebook([page({ title: 'A' }), page({ id: 'p2', title: 'B' })]));
		v.save();
		assert.deepEqual(NotebookEngine.deserialize(v.disk.text).pages.map((p) => p.title), ['A', 'B']);
	});
	it('a half-synced version arriving while the notebook is open does not replace what is shown', () => {
		const v = opened(notebook([page({ title: 'Shown' })]));
		const logged = console.error;
		console.error = () => {};
		v.view.setViewData('{"pages":[{', false);
		console.error = logged;
		v.save();
		assert.equal(NotebookEngine.deserialize(v.disk.text).pages[0]!.title, 'Shown');
	});
	it('an emptied file arriving while the notebook is open does not wipe it', () => {
		const v = opened(notebook([page({ title: 'Shown' })]));
		v.view.setViewData('', false);
		assert.equal(NotebookEngine.deserialize(v.view.getViewData()).pages[0]!.title, 'Shown');
	});
	it('fields of a newer version survive opening and saving', () => {
		const v = opened(notebook([{ ...page(), future: { a: [1] } }], ',"newer":true'));
		v.save();
		assert.match(v.disk.text, /"future":\{"a":\[1\]\}/);
		assert.match(v.disk.text, /"newer":true/);
	});
});

// ----------------------------------------------------
// Too much of everything
// ----------------------------------------------------

describe('huge content does not freeze the app', () => {
	const zigzag = (n: number) => line(Array.from({ length: n }, (_, i) => [i % 700, (i * 7) % 900] as [number, number]));

	it('a notebook of 2000 pages loads and saves in a moment', () => {
		const raw = notebook(Array.from({ length: 2000 }, (_, i) => page({ id: `p${i}`, strokes: [line([[1, 1], [2, 2]])] })));
		assert.equal(within(2000, () => NotebookEngine.deserialize(new NotebookEngine(NotebookEngine.deserialize(raw)).serialize())).pages.length, 2000);
	});
	it('objects nested ten thousand deep load, or are refused, without hanging', () => {
		const deep = `${'['.repeat(10_000)}${']'.repeat(10_000)}`;
		within(1000, () => {
			try {
				assert.equal(NotebookEngine.deserialize(`{"pages":[{"id":"p","x":${deep}}]}`).pages.length, 1);
			} catch (err) {
				assert.ok(err instanceof RangeError);
			}
		});
	});
	it('a stroke of 200 000 points gets its outline without a stack overflow', () => {
		const out = within(2000, () => buildStrokeOutline(zigzag(200_000).points, 3, 1));
		assert.equal(out!.left.length, 200_000);
	});
	it('erasing in a stroke of 100 000 points is quick', () => {
		within(1500, () => eraseFromStroke(zigzag(100_000), 300, 300, 10));
	});
	it('shape recognition copes with 100 000 points on one spot', () => {
		assert.equal(within(1500, () => recognizeShape(line(Array(100_000).fill([5, 5])).points)), null);
	});
	it('shape recognition copes with 20 000 points in a spiral', () => {
		const pts = Array.from({ length: 20_000 }, (_, i) => [400 + (i / 60) * Math.cos(i / 40), 400 + (i / 60) * Math.sin(i / 40)] as [number, number]);
		within(2000, () => recognizeShape(line(pts).points));
	});
	it('pressure values outside 0…1 cannot make a stroke wider than a hard press', () => {
		for (const p of [5, 1e308, Infinity, NaN, -1]) assert.ok(pressureFactor(p, 2) <= pressureFactor(1, 2) && pressureFactor(p, 2) > 0, String(p));
	});

	it('erasing at a stroke that jumps three million pixels does not make a million points', () => {
		const pieces = eraseFromStroke(line([[0, 0], [3e6, 0]]), 100, 0, 10)!;
		const points = pieces.reduce((n, s) => n + s.points.length, 0);
		assert.ok(points < 20_000, `${points} points`);
	});
	it('writing across tape with a jump of millions of pixels looks only at the tape', { todo: 'BUG: splitByLayer samples every 2 px of a segment however long it is; crafted distances freeze the app (page-tapes.ts)' }, () => {
		const [tape] = sanitizeTapes([{ id: 'a', width: 40, points: [{ x: 100, y: 0 }, { x: 200, y: 0 }] }]);
		// Every look at a strip asks a WeakMap for its body: count that
		const get = WeakMap.prototype.get;
		let looked = 0;
		WeakMap.prototype.get = function (this: WeakMap<object, unknown>, key: object) { looked++; return get.call(this, key) as unknown; } as never;
		try {
			writeOnLayers([tape!], new Set(), line([[0, 0], [2e6, 0]]));
		} finally {
			WeakMap.prototype.get = get;
		}
		assert.ok(looked < 100_000, `${looked} looks`);
	});
	it('a dotted page of 24 000 × 24 000 does not draw millions of dots for its thumbnail', { todo: 'BUG: drawBackgroundPattern draws every dot of the page size from the file (stroke-renderer.ts, page.size unchecked)' }, () => {
		const rec = recordingContext(56, 79);
		drawWholePage(rec.ctx, load([page({ background: 'dotted', size: { width: 24_000, height: 24_000 } })]).pages[0]!, 0.001, () => null, true);
		assert.ok(rec.calls.length < 200_000, `${rec.calls.length} calls`);
	});
});

// ----------------------------------------------------
// The source itself
// ----------------------------------------------------

const ROOT = new URL('../', import.meta.url);
const readText = (path: string) => readFileSync(new URL(path, ROOT), 'utf8');
function walk(dir: string): string[] {
	return readdirSync(new URL(`${dir}/`, ROOT)).flatMap((name) => {
		const path = `${dir}/${name}`;
		return statSync(new URL(path, ROOT)).isDirectory() ? walk(path) : name.endsWith('.ts') ? [path] : [];
	});
}
/** The source without comments (a text such as 'https://…' is kept). */
const code = new Map(walk('src').map((path) => [path, readText(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{(,])\/\/.*$/gm, '$1')]));
/** `file: text` of every hit outside the allowed files. */
function hits(pattern: RegExp, allowed: string[] = []): string[] {
	const out: string[] = [];
	for (const [path, text] of code) {
		if (allowed.includes(path)) continue;
		for (const m of text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))) out.push(`${path}: ${m[0]}`);
	}
	return out;
}

describe('the source has no way to run foreign code or to phone home', () => {
	it('the scan sees the source', () => {
		assert.ok(code.size > 60);
		assert.ok(hits(/sanitizeHTMLToDom\(/).length > 0);
	});
	const never: [string, RegExp][] = [
		['eval', /\beval\s*\(/],
		['new Function', /\bFunction\s*\(/],
		['innerHTML or outerHTML', /\.(inner|outer)HTML\b/],
		['insertAdjacentHTML', /insertAdjacentHTML|createContextualFragment/],
		['document.write', /document\s*\.\s*write/],
		['frames, plugins or script elements', /srcdoc|(createEl|createElement|make)\(\s*['"](iframe|webview|object|embed|script|link|style)['"]/],
		['timers with text as code', /set(Timeout|Interval)\s*\(\s*['"`]/],
		['javascript: addresses', /javascript:/i],
		['event handlers as attributes', /setAttribute\(\s*['"]on/],
		['execCommand with HTML', /execCommand\(\s*['"]insertHTML/],
		['HTML from the clipboard', /text\/html/],
		['fetch', /\bfetch\s*\(/],
		['XMLHttpRequest', /XMLHttpRequest/],
		['WebSocket, EventSource or WebRTC', /WebSocket|EventSource|RTCPeerConnection/],
		['Obsidian\'s requestUrl', /\brequestUrl\b|\brequest\s*\(/],
		['sendBeacon', /sendBeacon/],
		['web or service workers', /new (Shared)?Worker|serviceWorker|importScripts/],
		['opening web pages', /window\.open|openExternal|location\.(href|assign|replace)/],
		['code loaded at run time', /\bimport\s*\(/],
		['child processes', /child_process|\bspawn\b|execSync|execFile/],
		['camera, microphone or location', /getUserMedia|geolocation|getDisplayMedia/],
		['cookies or browser databases', /document\.cookie|indexedDB|sessionStorage/],
		['the vault adapter behind Obsidian\'s checks', /vault\.adapter|\badapter\./],
		['permanent deletion', /vault\.(delete|trash)\b|\bunlink|\brmdir|\brmSync/],
		['listening for messages of other windows', /postMessage|addEventListener\(\s*['"]message['"]/],
		['telemetry', /analytics|telemetry|sentry|posthog|matomo|mixpanel|crashlytics/i],
		['logging besides errors', /console\.(log|debug|info|warn|table|trace|dir)/],
		['debugger statements', /\bdebugger\b/],
	];
	for (const [what, pattern] of never) {
		it(`never uses ${what}`, () => {
			assert.deepEqual(hits(pattern), []);
		});
	}
	it('names no address on the internet, except XML names', () => {
		assert.deepEqual(hits(/(?:https?|wss?|ftp):\/\/[^'"`\s)]+/).filter((h) => !h.includes('http://www.w3.org/')), []);
	});
	it('reaches Node only in the desktop export, for three modules', () => {
		assert.deepEqual(hits(/\brequire\b|\bprocess\.|['"]node:/, ['src/export/export-target.ts']), []);
		const asked = [...code.get('src/export/export-target.ts')!.matchAll(/req\('([^']+)'\)/g)].map((m) => m[1]);
		assert.deepEqual(asked, ['electron', 'fs', 'path']);
	});
	it('the desktop export uses the file system only to write what was chosen', () => {
		const used = new Set([...code.get('src/export/export-target.ts')!.matchAll(/api\.fs\.(?:promises\.)?(\w+)/g)].map((m) => m[1]));
		assert.deepEqual([...used].sort(), ['existsSync', 'mkdir', 'writeFile']);
	});
	it('HTML gets into the page in one place only, through Obsidian\'s sanitizer', () => {
		assert.deepEqual(hits(/sanitizeHTMLToDom\([^)]*\)|DOMParser|htmlToMarkdown|MarkdownRenderer/), ['src/text/text-editor.ts: sanitizeHTMLToDom(html)']);
		assert.match(code.get('src/text/text-editor.ts')!, /const html = blocksToHtml\(|html = blocksToHtml\(/);
	});
	it('browser storage is used only for the last export folder', () => {
		assert.deepEqual(hits(/localStorage\b|(?:load|save)LocalStorage/, ['src/export/export-target.ts']), []);
	});
	it('holds no keys, tokens or passwords', () => {
		assert.deepEqual(hits(/(?:gh[pousr]_|sk-|AKIA|xox[bap]-|AIza)[A-Za-z0-9_-]{10,}|-----BEGIN|(?:api_?key|secret|password|token)\s*[:=]\s*['"][^'"]{6,}/i), []);
	});
	it('error messages say who they come from and carry no notebook text', { todo: 'BUG (minor): "Failed to parse notebook data" has no plugin name, and a JSON error quotes a piece of the notebook in the console (drawing-view.ts setViewData)' }, () => {
		assert.deepEqual(hits(/console\.error\((?!\s*['"]BetterNoteBooks:)[^\n]*/), []);
	});
	it('files are changed in place only through vault.process, which cannot lose a parallel change', () => {
		assert.deepEqual(hits(/vault\.modify(Binary)?\b|vault\.append/), []);
	});
	it('things are deleted only through the trash', () => {
		assert.deepEqual([...new Set(hits(/fileManager\.\w*(?:trash|delete)\w*/i))], ['src/storage/notebook-store.ts: fileManager.trashFile']);
	});
	it('the style sheet loads nothing from outside', () => {
		assert.deepEqual([...readText('styles.css').matchAll(/@import|url\((?!\s*["']?data:)[^)]*\)|expression\(|(?<![\w-])behavior:/g)].map((m) => m[0]), []);
	});
});

describe('release files belong together', () => {
	const json = <T>(path: string) => JSON.parse(readText(path)) as T;
	const manifest = json<{ id: string; version: string; minAppVersion: string; isDesktopOnly: boolean; description: string }>('manifest.json');
	const pkg = json<{ version: string; dependencies: Record<string, string>; scripts: Record<string, string>; license: string }>('package.json');
	const build = readText('esbuild.config.mjs');
	const release = readText('.github/workflows/release.yml');

	it('manifest, package, lock file and version list name the same version', () => {
		const lock = json<{ version: string }>('package-lock.json');
		assert.deepEqual([pkg.version, lock.version, json<Record<string, string>>('versions.json')[manifest.version]], [manifest.version, manifest.version, manifest.minAppVersion]);
	});
	it('the changelog has an entry for the version', () => {
		assert.match(readText('CHANGELOG.md'), new RegExp(`^## ${manifest.version.replace(/\./g, '\\.')}$`, 'm'));
	});
	it('no older version claims to need a newer Obsidian than a later one', () => {
		const n = (v: string) => v.split('.').reduce((a, x) => a * 1000 + Number(x), 0);
		const list = Object.entries(json<Record<string, string>>('versions.json')).sort((a, b) => n(a[0]) - n(b[0]));
		for (let i = 1; i < list.length; i++) assert.ok(n(list[i]![1]) >= n(list[i - 1]![1]), list[i]![0]);
	});
	it('the plugin runs on phones, so Node is only touched after asking for the desktop app', () => {
		assert.equal(manifest.isDesktopOnly, false);
		const src = code.get('src/export/export-target.ts')!;
		assert.ok(src.indexOf('Platform.isDesktopApp') < src.indexOf('.require'));
		assert.deepEqual(hits(/from ['"](?:fs|path|electron|child_process|os|crypto)['"]/), []);
	});
	it('ships exactly one library', () => {
		assert.deepEqual(Object.keys(pkg.dependencies), ['pdf-lib']);
	});
	it('every package comes from the npm registry with a checksum', () => {
		const lock = json<{ packages: Record<string, { resolved?: string; integrity?: string; link?: boolean }> }>('package-lock.json');
		const odd = Object.entries(lock.packages).filter(([name, p]) => name && !p.link && (!p.resolved?.startsWith('https://registry.npmjs.org/') || !p.integrity));
		assert.deepEqual(odd.map(([name]) => name), []);
	});
	it('nothing runs on its own when somebody installs the packages', () => {
		for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(pkg.scripts[hook], undefined, hook);
	});
	it('the release build is type-checked, small and without a source map', () => {
		assert.match(pkg.scripts.build!, /tsc .*&& node esbuild\.config\.mjs production/);
		assert.match(build, /sourcemap: prod \? false/);
		assert.match(build, /minify: prod/);
	});
	it('releases are built from the locked packages by GitHub, with proof of origin', () => {
		assert.match(release, /npm ci\n\s+npm run build/);
		assert.match(release, /attest@v\d/);
		assert.doesNotMatch(release, /pull_request_target|secrets\.(?!GITHUB_TOKEN)/);
	});
	it('notebooks, settings and the built file cannot be committed by accident', () => {
		const ignored = readText('.gitignore').split('\n').map((l) => l.trim());
		for (const entry of ['data.json', '*.bnp', 'main.js', 'node_modules', '*.map']) assert.ok(ignored.includes(entry), entry);
	});
	it('the licence says MIT everywhere', () => {
		assert.equal(pkg.license, 'MIT');
		assert.match(readText('LICENSE'), /^MIT License/);
		assert.ok(existsSync(new URL('styles.css', ROOT)));
	});
});
