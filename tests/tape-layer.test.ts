import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseRules } from './helpers/css-rules';
import { TapeLayer } from '../src/engine/tape-layer';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { createTape } from '../src/tape/page-tapes';
import type { PageTape, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';

const strip = (y = 100): PageTape => createTape([{ x: 100, y, pressure: 0.5, time: 0 }, { x: 300, y, pressure: 0.5, time: 1 }], 40, '#FDE9A9');
const ink = (): Stroke => ({ id: 'ink', points: [{ x: 150, y: 100, pressure: 0.5, time: 0 }], style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 } });

function rig(tapes: PageTape[] = [strip(100), strip(300)]) {
	const engine = new NotebookEngine();
	const page = engine.getPages()[0]!;
	page.tapes = tapes;
	const root = new FakeElement();
	const open = new Set<string>();
	const drawn: { id: string; open: boolean; w: number; h: number }[] = [];
	const covered: string[] = [];
	let scale = 2;
	const layer = new TapeLayer(root as unknown as HTMLElement, page, {
		dims: () => ({ width: 794, height: 1123 }),
		scale: () => scale,
		open,
		colors: () => ['#111111', '#222222'],
		visibleArea: () => ({ minX: 0, minY: 0, maxX: 794, maxY: 1123 }),
		edit: (change) => {
			const snap = engine.snapshotPage(page.id)!;
			page.tapes = change(page.tapes ?? []);
			engine.commitPageEdit(snap);
			layer.render();
		},
		onCovered: () => covered.push('x'),
	}, (canvas, tape, box, _s, isOpen) => drawn.push({ id: tape.id, open: isOpen, w: canvas.width, h: canvas.height }));
	layer.render();
	const all = (cls: string) => root.findAll(cls);
	const click = (el: FakeElement) => (el.listeners.get('click') ?? []).forEach((f) => f({ stopPropagation() {}, preventDefault() {} }));
	const action = (a: string) => all('betternotebook-lasso-action-btn').find((b) => b.dataset.action === a)!;
	return { engine, page, root, open, drawn, covered, layer, all, click, action, setScale: (s: number) => (scale = s) };
}
const STRIP = 'betternotebook-tape-strip';
const ALL = 'betternotebook-tape-all';
const BAR = 'betternotebook-tape-bar';

describe('tape layer', () => {
	it('gives every strip a small canvas of its own at the page resolution', () => {
		const r = rig();
		assert.equal(r.all(STRIP).length, 2);
		const c = r.all(STRIP)[0]!;
		assert.deepEqual([c.style.left, c.style.top, c.style.width, c.style.height], ['80px', '80px', '240px', '40px']);
		assert.deepEqual([r.drawn[0]!.w, r.drawn[0]!.h], [480, 80]);
	});
	it('cuts a strip that hangs over the edge and leaves out one that is off the page', () => {
		const wide = createTape([{ x: -500, y: 50, pressure: 0.5, time: 0 }, { x: 5000, y: 50, pressure: 0.5, time: 0 }], 40, '#FDE9A9');
		const r = rig([wide, strip(5000)]);
		assert.equal(r.all(STRIP).length, 1);
		assert.equal(r.drawn[0]!.w, 794 * 2);
	});
	it('draws only what changed', () => {
		const r = rig();
		r.layer.render();
		assert.equal(r.drawn.length, 2);
		r.layer.toggle(r.page.tapes![0]!.id);
		assert.deepEqual(r.drawn.slice(2).map((d) => [d.id, d.open]), [[r.page.tapes![0]!.id, true]]);
		r.setScale(3);
		r.layer.render();
		assert.equal(r.drawn.length, 5);
	});
	it('lets go of its pixels while the page is hidden and comes back open or covered as before', () => {
		const r = rig();
		r.layer.toggle(r.page.tapes![0]!.id);
		r.setScale(0);
		r.layer.render();
		assert.equal(r.all(STRIP).length, 0);
		r.setScale(2);
		r.layer.render();
		assert.deepEqual(r.all(STRIP).map((c) => c.hasClass('is-open')), [true, false]);
	});
	it('puts an uncovered strip on the layer that tints the page, a covered one back on top', () => {
		const r = rig();
		const id = r.page.tapes![0]!.id;
		const layerOf = () => r.all('betternotebook-tape-overlay').find((l) => l.children.some((c) => c.getAttribute('data-tape-id') === id))!;
		assert.equal(layerOf().hasClass('is-open'), false);
		r.layer.toggle(id);
		assert.equal(layerOf().hasClass('is-open'), true);
		r.layer.toggle(id);
		assert.equal(layerOf().hasClass('is-open'), false);
		assert.equal(r.all(STRIP).length, 2);
	});
	it('an uncovered strip stays easy to see and the writing on the page dark', () => {
		const rule = parseRules(readFileSync(new URL('../styles.css', import.meta.url), 'utf8')).find((x) => x.selector === '.betternotebook-tape-overlay.is-open')!;
		assert.equal(rule.decls.get('mix-blend-mode'), 'multiply');
		const opacity = Number(rule.decls.get('opacity'));
		assert.ok(opacity >= 0.45 && opacity <= 0.8, `opacity ${opacity}`);
	});
	it('uncovers and covers without an undo step and says when something gets covered', () => {
		const r = rig();
		const id = r.page.tapes![0]!.id;
		r.layer.toggle(id);
		assert.deepEqual([r.open.has(id), r.covered.length], [true, 0]);
		r.layer.toggle(id);
		assert.deepEqual([r.open.has(id), r.covered.length], [false, 1]);
		assert.equal(r.engine.canUndo(), false);
	});
	it('shows the button for all strips only on pages with tape', () => {
		const r = rig([]);
		assert.equal(r.all(ALL).length, 0);
		r.page.tapes = [strip(100), strip(300)];
		r.layer.render();
		const btn = () => r.all(ALL)[0]!;
		assert.equal(btn().textContent, 'Uncover all');
		r.layer.toggle(r.page.tapes[0]!.id);
		assert.equal(btn().textContent, 'Uncover all', 'one is still covered');
		r.click(btn());
		assert.equal(r.open.size, 2);
		assert.equal(btn().textContent, 'Cover all');
		r.click(btn());
		assert.equal(r.open.size, 0);
		assert.equal(btn().textContent, 'Uncover all');
	});
	it('the bar recolours, clears the writing and deletes, one undo step each', () => {
		const t = { ...strip(), strokes: [ink()] };
		const r = rig([t]);
		r.layer.openBar(t.id);
		r.click(r.action('color'));
		const swatches = r.all('betternotebook-lasso-color-swatch');
		assert.equal(swatches.length, 2);
		r.click(swatches[1]!);
		assert.equal(r.page.tapes![0]!.color, '#222222');
		assert.equal(r.all('betternotebook-lasso-color-popup').length, 0);
		assert.equal(r.action('clear').hasClass('is-disabled'), false);
		r.click(r.action('clear'));
		assert.equal(r.page.tapes![0]!.strokes.length, 0);
		assert.equal(r.action('clear').hasClass('is-disabled'), true, 'nothing left to clear');
		r.click(r.action('clear'));
		r.click(r.action('delete'));
		assert.equal(r.page.tapes!.length, 0);
		assert.equal(r.all(BAR).length, 0);
		let steps = 0;
		while (r.engine.undo()) steps++;
		assert.equal(steps, 3);
		assert.equal(t.color, '#FDE9A9');
	});
	it('undo while the bar is open leaves no bar and no strip behind', () => {
		const r = rig([]);
		const snap = r.engine.snapshotPage(r.page.id)!;
		const t = strip();
		r.page.tapes = [t];
		r.engine.commitPageEdit(snap);
		r.layer.render();
		r.layer.toggle(t.id);
		r.layer.openBar(t.id);
		assert.equal(r.all(BAR).length, 1);
		r.engine.undo();
		r.layer.render();
		assert.deepEqual([r.all(BAR).length, r.all(STRIP).length, r.all(ALL).length], [0, 0, 0]);
		r.engine.redo();
		r.layer.render();
		assert.equal(r.all(STRIP).length, 1);
	});
	it('opens no bar for a strip that is gone', () => {
		const r = rig();
		r.layer.openBar('nope');
		assert.equal(r.all(BAR).length, 0);
	});
});
