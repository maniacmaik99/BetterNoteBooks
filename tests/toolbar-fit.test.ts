import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toolbarNeedsTwoRows } from '../src/ui/toolbar-fit';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

/**
 * The toolbar used to switch to two rows at a fixed pane width (1440px). Its content width depends on
 * the tool, the colours and the platform (larger fonts on iPad), so just above that width the pen case
 * spilled into the page controls and icons overlapped.
 */
describe('toolbar rows', () => {
	it('stays in one row when the three zones fit side by side', () => {
		// 400 + 560 + 470 + 2 gaps of 12 = 1454
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1454, 12), false);
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1600, 12), false);
	});

	it('switches to two rows as soon as they do not fit, whatever the pane width', () => {
		assert.equal(toolbarNeedsTwoRows([394, 603, 468], 1460, 12), true);
		assert.equal(toolbarNeedsTwoRows([400, 560, 470], 1453, 12), true);
	});

	it('ignores sub-pixel rounding', () => {
		assert.equal(toolbarNeedsTwoRows([400.3, 560, 470], 1454, 12), false);
	});

	it('the two-row layout follows the measured fit, not a fixed pane width', () => {
		assert.ok(css.includes('.betternotebook-toolbar.is-stacked {'), 'is-stacked layout missing');
		assert.ok(!css.includes('@container bn-root (max-width: 1440px)'), 'fixed 1440px switch still there');
	});
});

describe('toolbar keeps its places', () => {
	it('the stroke widths stay in place, invisible, for tools without a width', () => {
		const at = css.indexOf('.betternotebook-toolbar-group.is-placeholder {');
		assert.ok(at >= 0, 'placeholder rule missing');
		const rule = css.slice(at, css.indexOf('}', at));
		assert.match(rule, /visibility: hidden;/);
		assert.doesNotMatch(rule, /display: none/);
	});
});

// ---- ToolbarFit against a stand-in DOM: the zone reports its content width only while measured ----

class FakeZone {
	classes = new Set<string>();
	items: object[] = [{}, {}];
	constructor(public content: number, public padding = 0, public squeezed = 100) {}
	get children() { return this.items; }
	get classList() {
		const c = this.classes;
		return { add: (n: string) => c.add(n), remove: (n: string) => c.delete(n), contains: (n: string) => c.has(n) };
	}
	instanceOf() { return true; }
	getBoundingClientRect() {
		// At max-content the zone is as wide as its content plus its own padding; otherwise the grid squeezes it
		return { width: this.classes.has('is-measuring') ? this.content + 2 * this.padding : this.squeezed };
	}
}

class FakeToolbar {
	classes = new Set<string>();
	isConnected = true;
	constructor(public zones: FakeZone[], public clientWidth: number) {}
	get children() { return this.zones; }
	toggleClass(n: string, on: boolean) { if (on) this.classes.add(n); else this.classes.delete(n); }
}

const observed: object[] = [];
let disconnects = 0;
function withFakeDom(run: () => void) {
	const g = globalThis as Record<string, unknown>;
	const saved = { getComputedStyle: g.getComputedStyle, ResizeObserver: g.ResizeObserver, HTMLElement: g.HTMLElement };
	g.HTMLElement = class {};
	g.getComputedStyle = (e: unknown) =>
		e instanceof FakeToolbar
			? { paddingLeft: '10px', paddingRight: '10px', columnGap: '12px' }
			: { paddingLeft: `${(e as FakeZone).padding}px`, paddingRight: `${(e as FakeZone).padding}px` };
	g.ResizeObserver = class {
		observe(t: object) { observed.push(t); }
		disconnect() { disconnects++; observed.length = 0; }
	};
	try { run(); } finally { Object.assign(g, saved); }
}

describe('ToolbarFit', () => {
	it('stacks the toolbar when the zones do not fit, and unstacks when they do', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			const zones = [new FakeZone(400), new FakeZone(600), new FakeZone(470)];
			const bar = new FakeToolbar(zones, 1400); // 1380 available < 1494 needed
			const fit = new ToolbarFit(bar as unknown as HTMLElement);
			fit.update();
			assert.ok(bar.classes.has('is-stacked'));
			bar.clientWidth = 1600; // 1580 available
			fit.update();
			assert.ok(!bar.classes.has('is-stacked'));
		});
	});

	it('measures content without the zone padding, so the two layouts never flip back and forth', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			// Just fits in one row: 400 + 560 + 470 + 24 = 1454
			const zones = [new FakeZone(400), new FakeZone(560), new FakeZone(470)];
			const bar = new FakeToolbar(zones, 1474);
			const fit = new ToolbarFit(bar as unknown as HTMLElement);
			fit.update();
			assert.ok(!bar.classes.has('is-stacked'));
			// The two-row layout pads the pen case: still one row's worth of content, so no flip
			zones[1].padding = 10;
			fit.update();
			assert.ok(!bar.classes.has('is-stacked'));
		});
	});

	it('counts the toolbar padding as taken: content that only fits under it still stacks', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			// Needs 1454; the toolbar is 1460 wide but 10px padding on each side leaves 1440
			const bar = new FakeToolbar([new FakeZone(400), new FakeZone(560), new FakeZone(470)], 1460);
			new ToolbarFit(bar as unknown as HTMLElement).update();
			assert.ok(bar.classes.has('is-stacked'));
		});
	});

	it('leaves no measuring class behind', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			const zones = [new FakeZone(100), new FakeZone(100), new FakeZone(100)];
			new ToolbarFit(new FakeToolbar(zones, 1000) as unknown as HTMLElement).update();
			for (const z of zones) assert.ok(!z.classes.has('is-measuring'));
		});
	});

	it('watches the toolbar and every item of its zones, and lets go on destroy', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			const zones = [new FakeZone(100), new FakeZone(100), new FakeZone(100)];
			const bar = new FakeToolbar(zones, 1000);
			const fit = new ToolbarFit(bar as unknown as HTMLElement);
			fit.observe();
			assert.ok(observed.includes(bar));
			for (const z of zones) for (const item of z.items) assert.ok(observed.includes(item));
			const before = disconnects;
			fit.destroy();
			assert.equal(disconnects, before + 1);
		});
	});

	it('does nothing for a toolbar that is not on screen', async () => {
		const { ToolbarFit } = await import('../src/ui/toolbar-fit');
		withFakeDom(() => {
			const bar = new FakeToolbar([new FakeZone(5000), new FakeZone(1), new FakeZone(1)], 100);
			bar.isConnected = false;
			new ToolbarFit(bar as unknown as HTMLElement).update();
			assert.ok(!bar.classes.has('is-stacked'));
		});
	});
});

describe('toolbar guards', () => {
	const view = readFileSync(new URL('../src/ui/drawing-view.ts', import.meta.url), 'utf8');

	it('text and lasso keep the stroke widths as a placeholder instead of removing them', () => {
		assert.match(view, /sizeSlotsGroupEl\.toggleClass\('is-placeholder', isLasso\)/);
		assert.doesNotMatch(view, /sizeSlotsGroupEl\.addClass\('is-hidden'\)/);
	});

	it('the view keeps the toolbar fit up to date and releases it on close', () => {
		assert.match(view, /this\.toolbarFit\.observe\(\)/);
		assert.match(view, /this\.toolbarFit\?\.destroy\(\)/);
	});

	it('only the measured class stacks the toolbar: no pane-width rule moves the pen case', () => {
		assert.doesNotMatch(css, /@container bn-root \(max-width: \d+px\) \{\s*\.betternotebook-toolbar \{/);
		const m = css.slice(css.indexOf('.betternotebook-toolbar-zone.is-measuring {'));
		assert.match(m, /^[^}]*width: max-content;/);
	});
});
