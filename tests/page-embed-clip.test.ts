import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TFile } from 'obsidian';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { EmbedContext, NotebookPageEmbed, pdfRenderScale } from '../src/ui/page-embed';
import { PageClip } from '../src/types';
import { FakeElement } from './helpers/fake-dom';
import { installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

const CLIP: PageClip = { id: 'abc', name: 'Trick', x: 100, y: 200, width: 300, height: 150 };
const PATTERN = '#e2e8f0';

function notebook(clips: PageClip[] = [CLIP]) {
	const e = new NotebookEngine();
	const page = e.getPages()[0]!;
	page.strokes = [{ id: 's', points: [110, 150, 190].map((x, i) => ({ x, y: 250, pressure: 0.5, time: i })), style: { color: '#112233', width: 3, tool: 'pen', smoothing: 0 } }];
	page.clips = clips;
	return e;
}

/** An embed in a fake note. The observers never report it as visible unless told to. */
async function embed(subpath: string, opts: { print?: boolean; width?: string; doc?: NotebookEngine } = {}) {
	const doc = opts.doc ?? notebook();
	const root = new FakeElement();
	if (opts.print) root.addClass('print');
	const el = root.createDiv() as FakeElement & { clientWidth: number };
	el.clientWidth = 700;
	if (opts.width) el.setAttribute('width', opts.width);
	const rec = recordingContext();
	const g = globalThis as { IntersectionObserver?: unknown };
	const saved = g.IntersectionObserver;
	g.IntersectionObserver = class { observe() {} disconnect() {} };
	const file = Object.assign(new TFile(), { path: 'Mathe.bnp', basename: 'Mathe' });
	const app = { vault: { on: () => ({}), cachedRead: async () => doc.serialize() } };
	const view = new NotebookPageEmbed({ app, containerEl: el } as unknown as EmbedContext, file, subpath, () => {});
	view.onload();
	const canvas = el.findAll('betternotebook-embed-canvas')[0] as FakeElement & { width: number; height: number; getContext: () => unknown };
	canvas.getContext = () => rec.ctx;
	await view.loadFile();
	g.IntersectionObserver = saved;
	return { view, el, canvas, rec, caption: el.findAll('betternotebook-embed-caption')[0]!, show: () => { Object.assign(view, { visible: true }); (view as unknown as { render(): void }).render(); } };
}

describe('drawing an excerpt', () => {
	it('moves the drawing by the clip and leaves the ruling out', () => {
		const rec = recordingContext(600, 300);
		drawWholePage(rec.ctx, notebook().getPages()[0]!, 2, () => null, false, null, { x: 100, y: 200, hidePattern: true });
		const moved = rec.calls.filter((c) => c.op === 'setTransform').map((c) => c.args);
		assert.ok(moved.some((a) => a.join() === '2,0,0,2,-200,-400'), JSON.stringify(moved));
		assert.equal(rec.calls.some((c) => c.op === 'stroke' && c.strokeStyle === PATTERN), false);
	});

	it('keeps a PDF page under the ink', () => {
		const page = notebook().getPages()[0]!;
		page.background = 'pdf';
		const rec = recordingContext(600, 300);
		drawWholePage(rec.ctx, page, 1, () => null, false, {} as CanvasImageSource, { x: 100, y: 200, hidePattern: true });
		assert.equal(rec.calls.filter((c) => c.op === 'drawImage').length, 1);
	});

	it('still draws the ruling of a whole page', () => {
		const rec = recordingContext(794, 1123);
		drawWholePage(rec.ctx, notebook().getPages()[0]!, 1, () => null, false);
		assert.equal(rec.calls.some((c) => c.op === 'stroke' && c.strokeStyle === PATTERN), true);
	});
});

describe('an excerpt in a note', () => {
	it('has the size of the clip and no caption', async () => {
		const r = await embed('#clip-abc');
		r.show();
		assert.equal(r.canvas.style.width, '300px');
		assert.equal(r.canvas.style.height, '150px');
		assert.equal(r.canvas.width / r.canvas.height, 2);
		assert.equal(r.caption.textContent, '');
		assert.equal(r.el.hasClass('is-clip'), true);
		assert.equal(r.el.attrs.get('title'), 'Mathe · Trick');
	});

	it('takes a width like an image does, but never more than the note has', async () => {
		const wide = await embed('#clip-abc', { width: '500' });
		wide.show();
		assert.equal(wide.canvas.style.width, '500px');
		const tooWide = await embed('#clip-abc', { width: '5000' });
		tooWide.show();
		assert.equal(tooWide.canvas.style.width, '700px');
	});

	it('says when it is gone, and comes back after undo', async () => {
		const doc = notebook([]);
		const r = await embed('#clip-abc', { doc });
		assert.equal(r.el.hasClass('is-error'), true);
		assert.match(r.caption.textContent, /excerpt not found/);
		doc.getPages()[0]!.clips = [CLIP];
		await r.view.loadFile();
		assert.equal(r.el.hasClass('is-error'), false);
		assert.equal(r.caption.textContent, '');
	});

	it('is cut, not moved, when the page became smaller', async () => {
		const doc = notebook([{ ...CLIP, y: 750, height: 100 }]);
		doc.getPages()[0]!.orientation = 'landscape';
		const r = await embed('#clip-abc', { doc });
		r.show();
		assert.equal(r.canvas.style.height, '44px');
		assert.ok(r.rec.calls.some((c) => c.op === 'setTransform' && (c.args[5] as number) / (c.args[0] as number) === -750));
		doc.getPages()[0]!.clips = [{ ...CLIP, y: 900 }];
		assert.equal((await embed('#clip-abc', { doc })).el.hasClass('is-error'), true);
	});

	it('never asks for a huge PDF render when a small excerpt is enlarged', () => {
		const a4 = { width: 794, height: 1123 };
		const s = pdfRenderScale(11.75, a4);
		assert.ok(s * s * a4.width * a4.height <= 12_000_000, String(s));
		assert.ok(s > 3);
		assert.equal(pdfRenderScale(1.05, a4), 1.125);
	});

	it('a page far higher than wide keeps its shape on a canvas browsers can show', async () => {
		const doc = notebook([]);
		doc.getPages()[0]!.size = { width: 100, height: 50_000 };
		const r = await embed('#1', { doc });
		r.show();
		assert.ok(r.canvas.height <= 16_384 && r.canvas.width * r.canvas.height <= 12_000_000);
		assert.ok(Math.abs(r.canvas.height / r.canvas.width - 500) < 20);
	});

	it('a whole page keeps its caption', async () => {
		const r = await embed('#1');
		assert.equal(r.caption.textContent, 'Mathe · Page 1');
		assert.equal(r.el.hasClass('is-clip'), false);
	});
});

describe('exporting the note to PDF', () => {
	it('draws at once in the print view, however far down it is', async () => {
		for (const ref of ['#1', '#clip-abc']) {
			assert.ok((await embed(ref, { print: true })).rec.calls.some((c) => c.op === 'fillRect'), `${ref} is blank in the PDF`);
			assert.equal((await embed(ref)).rec.calls.length, 0, 'on screen it waits until it is visible');
		}
	});
});
