import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { App, TFile } from 'obsidian';
import { drawWholePage, PageThumbnails } from '../src/engine/page-thumbnail';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { ExportOptions, exportPages } from '../src/export/notebook-export';
import { EmbedContext, NotebookPageEmbed } from '../src/ui/page-embed';
import type { NotebookPage, Point, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';
import { Call, installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

const TAPE = '#c5ebd0';
const WRITING = '#aa1122';
const INK = '#112233';
const NAMES: Record<string, string> = { [TAPE]: 'tape', [WRITING]: 'writing', [INK]: 'ink', '#0000ff': 'writing highlighter' };

const p = (x: number, y: number): Point => ({ x, y, pressure: 0.5, time: 0 });
const stroke = (id: string, color: string, over: Partial<Stroke['style']> = {}): Stroke => ({
	id, points: [p(110, 250), p(150, 250), p(190, 250)], style: { color, width: 3, tool: 'pen', smoothing: 0, ...over },
});
function taped(): NotebookPage {
	const page = new NotebookEngine().getPages()[0]!;
	page.strokes = [stroke('ink', INK, { dashStyle: 'dashed', opacity: 0.4 })];
	page.images = [{ id: 'front', src: 'x', x: 100, y: 230, width: 50, height: 40, layer: 'front' }];
	page.tapes = [{
		id: 'tape', width: 40, color: TAPE,
		// A bend whose corner a thinned-out line would cut off
		points: [p(100, 250), p(200, 250), p(200, 350), p(300, 350)],
		strokes: [stroke('w', WRITING), stroke('h', '#0000ff', { tool: 'highlighter' })],
	}];
	page.clips = [{ id: 'abc', name: 'Trick', x: 90, y: 200, width: 300, height: 200 }];
	return page;
}

const image = { complete: true, naturalWidth: 50, naturalHeight: 40, onload: null };
function order(calls: Call[]): string[] {
	const out: string[] = [];
	for (const c of calls) {
		const name = c.op === 'drawImage' ? 'image' : c.op === 'stroke' ? NAMES[c.strokeStyle as string] : c.op === 'fill' ? NAMES[c.fillStyle as string] : undefined;
		if (name && out[out.length - 1] !== name) out.push(name);
	}
	return out;
}
const WITHOUT = ['ink', 'image'];
const WITH = ['ink', 'image', 'tape', 'writing highlighter', 'writing'];

describe('drawing a page with tape', () => {
	const draw = (thin: boolean, withTapes?: boolean) => {
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, taped(), 0.1, () => image as unknown as HTMLImageElement, thin, null, undefined, withTapes);
		return rec.calls;
	};
	for (const thin of [true, false]) {
		it(`leaves tape out unless asked${thin ? ' (preview)' : ''}`, () => {
			assert.deepEqual(order(draw(thin)), WITHOUT);
			assert.deepEqual(order(draw(thin, true)), WITH);
		});
		it(`covers completely: real width, opaque, no dashes${thin ? ' (preview)' : ''}`, () => {
			const calls = draw(thin, true);
			const at = calls.findIndex((c) => c.op === 'stroke' && c.strokeStyle === TAPE);
			const { lineWidth, globalAlpha, globalCompositeOperation } = calls[at]!;
			assert.deepEqual([lineWidth, globalAlpha, globalCompositeOperation], [40, 1, 'source-over']);
			assert.deepEqual(calls.slice(0, at).filter((c) => c.op === 'setLineDash').pop()!.args, [[]]);
			// The strip's own path, not the thinned-out line of small previews (that would cut the corner)
			assert.equal(calls[at]!.args.length, 1);
		});
	}
	it('leaves clean state behind', () => {
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, taped(), 1, () => null, false, null, undefined, true);
		assert.deepEqual([rec.values.globalAlpha, rec.values.globalCompositeOperation], [1, 'source-over']);
	});
});

describe('where tape shows', () => {
	it('covers in the sidebar preview', () => {
		const rec = recordingContext(56, 79);
		const canvas = { style: {}, ownerDocument: {}, getContext: () => rec.ctx };
		const thumbs = Object.assign(Object.create(PageThumbnails.prototype) as object, {
			getPage: () => taped(), canvases: new Map([['p', canvas]]), dirty: new Set(['p']), image: () => image, pdfThumb: () => null,
		});
		(thumbs as unknown as { render(id: string): void }).render('p');
		assert.deepEqual(order(rec.calls), WITH);
	});

	for (const subpath of ['#1', '#clip-abc']) {
		it(`never shows in an Obsidian note (${subpath})`, async () => {
			const engine = new NotebookEngine();
			Object.assign(engine.getPages()[0]!, taped(), { images: [] });
			for (const print of [false, true]) {
				const root = new FakeElement();
				if (print) root.addClass('print');
				const el = root.createDiv() as FakeElement & { clientWidth: number };
				el.clientWidth = 700;
				const rec = recordingContext();
				const g = globalThis as { IntersectionObserver?: unknown };
				const saved = g.IntersectionObserver;
				g.IntersectionObserver = class { observe() {} disconnect() {} };
				const file = Object.assign(new TFile(), { path: 'Mathe.bnp', basename: 'Mathe' });
				const app = { vault: { on: () => ({}), cachedRead: async () => engine.serialize() } };
				const view = new NotebookPageEmbed({ app, containerEl: el } as unknown as EmbedContext, file, subpath, () => {});
				view.onload();
				const canvas = el.findAll('betternotebook-embed-canvas')[0] as FakeElement & { getContext: () => unknown };
				canvas.getContext = () => rec.ctx;
				await view.loadFile();
				g.IntersectionObserver = saved;
				Object.assign(view, { visible: true, renderedWidth: 0 });
				(view as unknown as { render(): void }).render();
				assert.ok(order(rec.calls).includes('ink'), 'the page itself is drawn');
				assert.equal(order(rec.calls).some((x) => x === 'tape' || x.startsWith('writing')), false);
			}
		});
	}
});

describe('exporting a notebook with tape', () => {
	const g = globalThis as { createEl?: unknown; HTMLImageElement?: unknown; window?: { setTimeout?: unknown } };
	const saved = { createEl: g.createEl, window: g.window };
	let rec = recordingContext();
	before(() => {
		g.window ??= globalThis as never;
		g.createEl = () => {
			rec = recordingContext();
			return { width: 0, height: 0, getContext: () => rec.ctx, toBlob: (done: (b: Blob) => void) => done(new Blob(['x'])) };
		};
	});
	after(() => { Object.assign(g, saved); });

	async function run(format: 'pdf' | 'png', withTapes: boolean): Promise<Uint8Array> {
		let data = new Uint8Array();
		const page = { ...taped(), images: [] };
		const file = Object.assign(new TFile(), { path: 'Mathe.bnp', basename: 'Mathe' });
		const options: ExportOptions = { format, pages: [page], wholeNotebook: true, withPattern: false, withTapes };
		await exportPages({ vault: {} } as unknown as App, file, options, { write: async (_n, d) => { data = new Uint8Array(d); }, location: () => '' });
		return data;
	}

	it('PNG shows the content, and the tape only with the switch', async () => {
		await run('png', false);
		assert.deepEqual(order(rec.calls), ['ink']);
		await run('png', true);
		assert.deepEqual(order(rec.calls), WITH.filter((x) => x !== 'image'));
	});

	it('PDF shows the content, and the tape only with the switch', async () => {
		const colours = (pdf: Uint8Array) => {
			const raw = Buffer.from(pdf);
			let text = '';
			for (const m of raw.toString('latin1').matchAll(/\/FlateDecode \/Length (\d+) >>\nstream\n/g)) {
				const from = m.index + m[0].length;
				text += inflateSync(raw.subarray(from, from + Number(m[1]))).toString('latin1');
			}
			const at = (rgb: string) => text.indexOf(`${rgb} RG`);
			return { ink: at('0.067 0.133 0.2'), tape: at('0.773 0.922 0.816'), writing: at('0.667 0.067 0.133'), text };
		};
		const off = colours(await run('pdf', false));
		assert.ok(off.ink >= 0);
		assert.deepEqual([off.tape, off.writing], [-1, -1]);
		const on = colours(await run('pdf', true));
		assert.ok(on.ink < on.tape && on.tape < on.writing, JSON.stringify([on.ink, on.tape, on.writing]));
		assert.match(on.text, /\b40 w/);
	});
});
