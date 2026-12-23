import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { findEmbeddedPage } from '../src/ui/page-embed';
import { clipSubpath, copyClips, createClip, cutClip, findClip, fitClip, isClipRef, itemsInClip, MIN_CLIP, resizeClip, sanitizeClips } from '../src/clips/page-clips';
import { PageClip, PageText, Stroke } from '../src/types';
import type { Layout } from '../src/text/text-layout';

const clip = (id: string, over: Partial<PageClip> = {}): PageClip => ({ id, name: id, x: 100, y: 100, width: 200, height: 100, ...over });
const stroke = (id: string, x0: number, x1: number, y = 150, over: Partial<Stroke> = {}): Stroke => ({
	id,
	points: [{ x: x0, y, pressure: 0.5, time: 0 }, { x: x1, y, pressure: 0.5, time: 1 }],
	style: { color: '#000', width: 2, tool: 'pen', smoothing: 0 },
	...over,
});
const dims = { width: 794, height: 1123 };

function engineWithPages(n: number): NotebookEngine {
	const e = new NotebookEngine();
	while (e.getPages().length < n) e.createPage();
	return e;
}

describe('clip links', () => {
	it('finds a clip by its id, never a page with the same number', () => {
		const e = engineWithPages(12);
		e.getPages()[2]!.clips = [clip('12')];
		assert.equal(clipSubpath('12'), '#clip-12');
		assert.equal(isClipRef('#clip-12'), true);
		assert.equal(isClipRef('#12'), false);
		assert.equal(findClip(e.getDocument(), '#clip-12')?.page, e.getPages()[2]);
		assert.equal(findEmbeddedPage(e.getDocument(), '#clip-12'), e.getPages()[2]);
	});

	it('a page title that looks like a clip link still works', () => {
		const e = engineWithPages(12);
		e.getPages()[4]!.title = 'Clip-Board';
		assert.equal(findEmbeddedPage(e.getDocument(), '#Clip-Board'), e.getPages()[4]);
	});

	it('returns null for a removed clip instead of guessing a page', () => {
		const e = engineWithPages(12);
		assert.equal(findClip(e.getDocument(), '#clip-12'), null);
		assert.equal(findEmbeddedPage(e.getDocument(), '#clip-12'), null);
	});

	it('still finds it after pages were reordered and the clip renamed', () => {
		const e = engineWithPages(3);
		const page = e.getPages()[2]!;
		page.clips = [clip('ab')];
		e.getDocument().pages.reverse();
		page.clips = [{ ...page.clips[0]!, name: 'Neu' }];
		assert.equal(findClip(e.getDocument(), '#clip-ab')?.page.id, page.id);
	});
});

describe('clips in the notebook', () => {
	it('undoes and redoes a clip change', () => {
		const e = new NotebookEngine();
		const page = e.getPages()[0]!;
		const snap = e.snapshotPage(page.id)!;
		page.clips = [clip('a')];
		assert.equal(e.commitPageEdit(snap), true);
		e.undo();
		assert.deepEqual(page.clips ?? [], []);
		e.redo();
		assert.deepEqual(page.clips?.map((c) => c.id), ['a']);
	});

	it('gives a duplicated page its own clips', () => {
		const e = new NotebookEngine();
		const page = e.getPages()[0]!;
		page.clips = [clip('a')];
		const copy = e.duplicatePage(page.id)!;
		assert.equal(copy.clips?.length, 1);
		assert.notEqual(copy.clips![0]!.id, 'a');
		assert.equal(findClip(e.getDocument(), '#clip-a')?.page.id, page.id);
	});

	it('survives saving and drops broken entries when loading', () => {
		const e = new NotebookEngine();
		e.getPages()[0]!.clips = [clip('ok'), null, { id: 'x' }, clip('bad', { width: -5 }), clip('nan', { x: NaN }), clip('ok')] as PageClip[];
		const doc = NotebookEngine.deserialize(e.serialize());
		assert.deepEqual(doc.pages[0]!.clips, [clip('ok')]);
		assert.deepEqual(sanitizeClips('nonsense'), []);
	});

	it('creates ids that are unique in the notebook', () => {
		const e = new NotebookEngine();
		const ids = new Set<string>();
		for (let i = 0; i < 200; i++) {
			const c = createClip('n', { x: 0, y: 0, width: 50, height: 50 });
			assert.match(c.id, /^[a-z0-9]+$/);
			ids.add(c.id);
		}
		assert.equal(ids.size, 200);
		assert.equal(e.getPages().length, 1);
		assert.notEqual(copyClips([clip('a')])[0]!.id, 'a');
	});
});

describe('clip geometry', () => {
	it('keeps a clip on the page and above the minimum size', () => {
		assert.deepEqual(fitClip(clip('a', { x: -20, y: 1100, width: 5, height: 100 }), dims), clip('a', { x: 0, y: 1023, width: MIN_CLIP, height: 100 }));
	});

	it('cuts a clip to a page that became smaller: never another part of the page', () => {
		const landscape = { width: 1123, height: 794 };
		assert.deepEqual(cutClip(clip('a', { y: 750, height: 100 }), landscape), clip('a', { y: 750, height: 44 }));
		assert.equal(cutClip(clip('a', { y: 900, height: 100 }), landscape), null);
		assert.deepEqual(cutClip(clip('a', { x: 736, width: 416 }), dims), clip('a', { x: 736, width: 58 }));
		assert.deepEqual(cutClip(clip('a'), dims), clip('a'));
	});

	it('resizes from a corner while the opposite corner stays', () => {
		assert.deepEqual(resizeClip(clip('a'), 'br', 400, 300, dims), clip('a', { width: 300, height: 200 }));
		assert.deepEqual(resizeClip(clip('a'), 'tl', 50, 60, dims), clip('a', { x: 50, y: 60, width: 250, height: 140 }));
		// Dragged past the opposite corner or off the page
		assert.deepEqual(resizeClip(clip('a'), 'tl', 900, 900, dims), clip('a', { x: 300 - MIN_CLIP, y: 200 - MIN_CLIP, width: MIN_CLIP, height: MIN_CLIP }));
		assert.deepEqual(resizeClip(clip('a'), 'br', 9000, 9000, dims), clip('a', { width: 694, height: 1023 }));
	});

	it('takes everything whose centre is inside, except locked items', () => {
		const e = new NotebookEngine();
		const page = e.getPages()[0]!;
		page.strokes = [stroke('in', 120, 200), stroke('mostly', 250, 330), stroke('out', 280, 400), stroke('locked', 120, 200, 150, { isLocked: true })];
		page.images = [
			{ id: 'i1', src: '', x: 110, y: 110, width: 20, height: 20 },
			{ id: 'i2', src: '', x: 500, y: 110, width: 20, height: 20 },
		];
		page.texts = [{ id: 't1', x: 110, y: 110, width: 80 }, { id: 't2', x: 110, y: 600, width: 80 }] as PageText[];
		const got = itemsInClip(page, clip('a'), () => ({ width: 80, height: 20 }) as Layout);
		assert.deepEqual(got.strokes.map((s) => s.id), ['in', 'mostly']);
		assert.deepEqual(got.images.map((i) => i.id), ['i1']);
		assert.deepEqual(got.texts.map((x) => x.id), ['t1']);
	});
});
