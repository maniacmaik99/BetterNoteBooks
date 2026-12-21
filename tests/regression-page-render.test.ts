import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { drawWholePage } from '../src/engine/page-thumbnail';
import { NotebookPage, PageImage, Stroke } from '../src/types';
import { Call, installPath2D, recordingContext } from './helpers/recording-context';

installPath2D();

// Characterization tests for drawWholePage (thumbnails, embeds and PNG export).

const INK = '#112233';
const MARKER = '#ffee00';

const ink = (id = 'ink'): Stroke => ({
	id,
	points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 30, pressure: 0.5, time: i })),
	style: { color: INK, width: 3, tool: 'pen', smoothing: 0 },
});
const marker = (id = 'marker'): Stroke => ({
	id,
	points: [0, 10, 20, 30].map((x, i) => ({ x: 20 + x, y: 60, pressure: 0.5, time: i })),
	style: { color: MARKER, width: 20, tool: 'highlighter', smoothing: 0 },
});
const img = (id: string, over: Partial<PageImage> = {}): PageImage => ({ id, src: `src-${id}`, x: 10, y: 20, width: 50, height: 40, ...over });

const page = (over: Partial<NotebookPage> = {}): NotebookPage => ({
	id: 'p',
	pageNumber: 1,
	title: '',
	format: 'a4',
	orientation: 'portrait',
	background: 'ruled',
	strokes: [],
	images: [],
	...over,
});

/** Fake loaded image element, tagged with the id of its PageImage. */
const element = (id: string) => ({ id, complete: true, naturalWidth: 100, naturalHeight: 80 }) as unknown as HTMLImageElement;
const getImage = (i: PageImage) => element(i.id);

/** Names the layer a call belongs to, or null for housekeeping. */
function label(c: Call): string | null {
	if (c.op === 'fillRect' && c.fillStyle === '#ffffff') return 'paper';
	if (c.op === 'stroke' && c.strokeStyle === '#e2e8f0') return 'pattern';
	if (c.op === 'drawImage') return `image:${(c.args[0] as { id?: string }).id ?? 'pdf'}`;
	if ((c.op === 'stroke' && c.strokeStyle === INK) || (c.op === 'fill' && c.fillStyle === INK)) return 'ink';
	if ((c.op === 'stroke' && c.strokeStyle === MARKER) || (c.op === 'fill' && c.fillStyle === MARKER)) return 'highlighter';
	return null;
}

function layers(calls: Call[]): string[] {
	const out: string[] = [];
	for (const c of calls) {
		const l = label(c);
		if (l && out[out.length - 1] !== l) out.push(l);
	}
	return out;
}

function render(p: NotebookPage, opts: { scale?: number; thin?: boolean; pdf?: CanvasImageSource | null } = {}) {
	const rec = recordingContext(794, 1123);
	drawWholePage(rec.ctx, p, opts.scale ?? 1, getImage, opts.thin ?? false, opts.pdf ?? null);
	return rec;
}

describe('regression: drawWholePage layer order', () => {
	it('draws paper, pattern, images behind, highlighter, ink, images in front', () => {
		const p = page({
			// deliberately shuffled so that order comes from the layer rules, not the array order
			strokes: [ink(), marker()],
			images: [img('front', { layer: 'front' }), img('behind')],
		});
		assert.deepEqual(layers(render(p).calls), [
			'paper',
			'pattern',
			'image:behind',
			'highlighter',
			'ink',
			'image:front',
		]);
	});

	it('also holds in thin (thumbnail) mode', () => {
		const p = page({ strokes: [ink(), marker()], images: [img('front', { layer: 'front' }), img('behind')] });
		assert.deepEqual(layers(render(p, { thin: true }).calls), ['paper', 'pattern', 'image:behind', 'highlighter', 'ink', 'image:front']);
	});

	it('draws a page background image after the paper and before images behind', () => {
		const bg = img('bg');
		const p = page({ background: 'image', backgroundImage: bg, images: [img('behind')], strokes: [ink()] });
		assert.deepEqual(layers(render(p).calls), ['paper', 'image:bg', 'image:behind', 'ink']);
	});

	it('draws the rendered PDF page right after the paper for pdf backgrounds', () => {
		const pdf = { id: 'pdfcanvas' } as unknown as CanvasImageSource;
		const p = page({ background: 'pdf', pdf: { path: 'a.pdf', page: 1 }, images: [img('behind')], strokes: [ink()] });
		assert.deepEqual(layers(render(p, { pdf }).calls), ['paper', 'image:pdfcanvas', 'image:behind', 'ink']);
	});

	it('leaves out the PDF page while it is not rendered yet', () => {
		const p = page({ background: 'pdf', pdf: { path: 'a.pdf', page: 1 }, strokes: [ink()] });
		assert.deepEqual(layers(render(p, { pdf: null }).calls), ['paper', 'ink']);
	});

	it('draws a blank page as paper only', () => {
		assert.deepEqual(layers(render(page({ background: 'blank' })).calls), ['paper']);
	});

	it('keeps several images of one layer in their array order', () => {
		const p = page({ background: 'blank', images: [img('a'), img('b', { layer: 'front' }), img('c'), img('d', { layer: 'front' })] });
		assert.deepEqual(layers(render(p).calls), ['paper', 'image:a', 'image:c', 'image:b', 'image:d']);
	});

	it('skips images that have not loaded', () => {
		const rec = recordingContext(794, 1123);
		const p = page({ background: 'blank', images: [img('loaded'), img('pending')] });
		drawWholePage(rec.ctx, p, 1, (i) => (i.id === 'pending' ? ({ complete: false, naturalWidth: 0 } as HTMLImageElement) : element(i.id)), false);
		assert.deepEqual(layers(rec.calls), ['paper', 'image:loaded']);
	});

	it('draws images with normal alpha and blending even after a highlighter', () => {
		const p = page({ background: 'blank', strokes: [marker()], images: [img('front', { layer: 'front' })] });
		const call = render(p).calls.find((c) => c.op === 'drawImage')!;
		assert.equal(call.globalAlpha, 1);
		assert.equal(call.globalCompositeOperation, 'source-over');
	});

	it('resets the transform and compositing at the end', () => {
		const { calls, values } = render(page({ strokes: [marker()] }), { scale: 2 });
		assert.equal(values.globalAlpha, 1);
		assert.equal(values.globalCompositeOperation, 'source-over');
		assert.deepEqual(calls.filter((c) => c.op === 'setTransform').pop()!.args, [1, 0, 0, 1, 0, 0]);
	});

	it('keeps all highlighters under all pen strokes', () => {
		const p = page({ background: 'blank', strokes: [ink('i1'), marker('m1'), ink('i2'), marker('m2')] });
		const seq = render(p).calls.map(label).filter((l) => l === 'ink' || l === 'highlighter');
		const firstInk = seq.indexOf('ink');
		assert.ok(seq.slice(0, firstInk).every((l) => l === 'highlighter'));
		assert.ok(seq.slice(firstInk).every((l) => l === 'ink'));
	});
});

describe('regression: drawWholePage images and scale', () => {
	it('draws an unrotated image at its box without transforms', () => {
		const { calls } = render(page({ background: 'blank', images: [img('a', { x: 11, y: 22, width: 33, height: 44 })] }));
		const draw = calls.find((c) => c.op === 'drawImage')!;
		assert.deepEqual(draw.args.slice(1), [11, 22, 33, 44]);
		assert.equal(calls.some((c) => c.op === 'rotate'), false);
	});

	it('draws a rotated image about its centre', () => {
		const rotation = Math.PI / 6;
		const { calls } = render(page({ background: 'blank', images: [img('a', { x: 100, y: 200, width: 60, height: 40, rotation })] }));
		const ops = calls.map((c) => c.op);
		const at = ops.indexOf('translate');
		assert.ok(at >= 0, 'translates');
		assert.deepEqual(calls[at]!.args, [130, 220]);
		assert.deepEqual(calls[ops.indexOf('rotate')]!.args, [rotation]);
		const draw = calls.find((c) => c.op === 'drawImage')!;
		assert.deepEqual(draw.args.slice(1), [-30, -20, 60, 40]);
		// save/restore around it
		assert.ok(ops.indexOf('save') < at && ops.indexOf('restore') > ops.indexOf('drawImage'));
	});

	it('applies the scale as the page transform and fills the whole canvas white first', () => {
		const { calls } = render(page({ background: 'blank' }), { scale: 0.5 });
		const transforms = calls.filter((c) => c.op === 'setTransform').map((c) => c.args);
		assert.deepEqual(transforms[0], [1, 0, 0, 1, 0, 0]);
		assert.deepEqual(transforms[1], [0.5, 0, 0, 0.5, 0, 0]);
		const paper = calls.find((c) => c.op === 'fillRect')!;
		assert.deepEqual(paper.args, [0, 0, 794, 1123]);
		assert.equal(paper.fillStyle, '#ffffff');
	});

	it('thin mode widens hairlines to one device pixel', () => {
		const hair: Stroke = { ...ink(), style: { ...ink().style, width: 0.2 } };
		const widths = (thin: boolean) =>
			render(page({ background: 'blank', strokes: [hair] }), { scale: 0.25, thin }).calls.filter((c) => c.op === 'stroke' && c.strokeStyle === INK).map((c) => c.lineWidth);
		assert.deepEqual(widths(true), [4]);
	});

	it('uses the page size of a PDF page for the drawing area', () => {
		const p = page({ background: 'pdf', pdf: { path: 'a.pdf', page: 1 }, size: { width: 300, height: 400 } });
		const pdf = { id: 'pdfcanvas' } as unknown as CanvasImageSource;
		const draw = render(p, { pdf }).calls.find((c) => c.op === 'drawImage')!;
		assert.deepEqual(draw.args.slice(1), [0, 0, 300, 400]);
	});
});
