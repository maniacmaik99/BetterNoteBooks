import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	canEdit,
	createBox,
	defaultBoxWidth,
	defaultTextColor,
	dragWidth,
	resizeWidth,
	shouldCreate,
	textDefaultsOf,
} from '../src/text/text-controller';
import { PRESETS } from '../src/text/presets';
import { DEFAULT_SETTINGS, PageText } from '../src/types';

const defaults = { font: 'georgia', size: 14, preset: 'note', color: '#112233' };

function box(extra: Partial<PageText> = {}): PageText {
	return { ...createBox({ x: 10, y: 20 }, defaults, 200), ...extra };
}

describe('text controller: default box width', () => {
	it('runs from the tap to the right margin', () => {
		assert.equal(defaultBoxWidth(794, 100), 654);
	});
	it('is at least 120 px', () => {
		assert.equal(defaultBoxWidth(794, 700), 120);
	});
});

describe('text controller: createBox', () => {
	it('uses the defaults: font, size, preset style and colour', () => {
		const b = createBox({ x: 30, y: 40 }, defaults, 300);
		assert.equal(b.x, 30);
		assert.equal(b.y, 40);
		assert.equal(b.width, 300);
		assert.equal(b.fontFamily, 'georgia');
		assert.equal(b.fontSize, 14);
		assert.equal(b.color, '#112233');
		assert.deepEqual(b.style, PRESETS.find((p) => p.id === 'note')!.style);
		assert.deepEqual(b.blocks, [{ type: 'p', runs: [{ text: '' }] }]);
		assert.equal(b.layer, undefined);
		assert.equal(b.isLocked, undefined);
		assert.ok(b.id.length > 0);
	});

	it('copies the preset style (editing the box never changes the preset)', () => {
		const b = createBox({ x: 0, y: 0 }, defaults, 100);
		b.style.padding = 99;
		assert.notEqual(PRESETS.find((p) => p.id === 'note')!.style.padding, 99);
	});

	it('falls back to the plain style for an unknown preset', () => {
		const b = createBox({ x: 0, y: 0 }, { ...defaults, preset: 'nope' }, 100);
		assert.equal(b.style.preset, 'plain');
	});

	it('gives every box its own id', () => {
		assert.notEqual(createBox({ x: 0, y: 0 }, defaults, 100).id, createBox({ x: 0, y: 0 }, defaults, 100).id);
	});
});

describe('text controller: default colour', () => {
	it('is the pen colour for the plain preset and the preset colour otherwise', () => {
		assert.equal(defaultTextColor('plain', '#ff0000'), '#ff0000');
		assert.equal(defaultTextColor('warning', '#ff0000'), PRESETS.find((p) => p.id === 'warning')!.color);
		assert.equal(defaultTextColor('unknown', '#ff0000'), '#ff0000');
	});
});

describe('text controller: shouldCreate (stylus-only mode)', () => {
	it('a finger never creates a box in stylus-only mode', () => {
		assert.equal(shouldCreate({ pointerType: 'touch' }, true), false);
	});
	it('the pen creates boxes in stylus-only mode', () => {
		assert.equal(shouldCreate({ pointerType: 'pen' }, true), true);
	});
	it('a finger creates boxes otherwise', () => {
		assert.equal(shouldCreate({ pointerType: 'touch' }, false), true);
		assert.equal(shouldCreate({ pointerType: 'mouse' }, true), true);
	});
});

describe('text controller: canEdit', () => {
	it('is false for a locked box', () => {
		assert.equal(canEdit(box({ isLocked: true })), false);
		assert.equal(canEdit(box()), true);
	});
});

describe('text controller: resizeWidth', () => {
	const sized = box({
		fontSize: 18,
		blocks: [{ type: 'p', runs: [{ text: 'a', size: 30 }, { text: 'b' }] }],
	});

	it('returns a new box with the new width', () => {
		const r = resizeWidth(sized, 333);
		assert.notEqual(r, sized);
		assert.equal(r.width, 333);
		assert.equal(sized.width, 200);
	});

	it('clamps the width to at least 40', () => {
		assert.equal(resizeWidth(sized, 10).width, 40);
		assert.equal(resizeWidth(sized, -50).width, 40);
	});

	it('never changes fontSize or run sizes', () => {
		const r = resizeWidth(sized, 80);
		assert.equal(r.fontSize, 18);
		assert.deepEqual(r.blocks, sized.blocks);
	});
});

describe('text controller: dragWidth (press and drag to set the width)', () => {
	it('is null for a tap', () => {
		assert.equal(dragWidth(100, 104), null);
	});
	it('is the dragged distance, at least 40', () => {
		assert.equal(dragWidth(100, 350), 250);
		assert.equal(dragWidth(100, 125), 40);
	});
	it('ignores a drag to the left', () => {
		assert.equal(dragWidth(100, 20), null);
	});
});

describe('text controller: settings', () => {
	it('DEFAULT_SETTINGS has the text defaults', () => {
		assert.deepEqual(DEFAULT_SETTINGS.textDefaults, { font: 'default', size: 12, preset: 'plain' });
	});
	it('old settings without textDefaults load with the defaults', () => {
		const old = { ...DEFAULT_SETTINGS } as Partial<typeof DEFAULT_SETTINGS>;
		delete old.textDefaults;
		assert.deepEqual(textDefaultsOf(old), { font: 'default', size: 12, preset: 'plain' });
	});
	it('fills in missing or invalid fields', () => {
		assert.deepEqual(textDefaultsOf({ textDefaults: { font: 'arial' } as never }), { font: 'arial', size: 12, preset: 'plain' });
		assert.deepEqual(textDefaultsOf({ textDefaults: { font: 'x', size: -3, preset: 'nope' } }), {
			font: 'default',
			size: 12,
			preset: 'plain',
		});
	});
});

describe('layout cache (font stack changes, fonts loaded)', () => {
	it('reuses a layout, recomputes it for another stack and after clearLayoutCache', async () => {
		const { boxLayout, clearLayoutCache } = await import('../src/text/layout-cache');
		let calls = 0;
		const measure = (text: string) => {
			calls++;
			return text.length * 5;
		};
		const b = box({ blocks: [{ type: 'p', runs: [{ text: 'hello world' }] }] });
		const a1 = boxLayout(b, measure, 'A');
		const n = calls;
		assert.equal(boxLayout(b, measure, 'A'), a1);
		assert.equal(calls, n);
		assert.notEqual(boxLayout(b, measure, 'B'), a1);
		const b1 = boxLayout(b, measure, 'B');
		clearLayoutCache();
		assert.notEqual(boxLayout(b, measure, 'B'), b1);
	});

	it('gives a box that cannot be laid out an empty layout instead of throwing', async () => {
		const { boxLayout } = await import('../src/text/layout-cache');
		const broken = { ...box(), blocks: [{ type: 'p', runs: null }] } as unknown as PageText;
		const error = console.error;
		console.error = () => {};
		try {
			const l = boxLayout(broken, (t: string) => t.length, 'A');
			assert.equal(l.lines.length, 0);
			assert.equal(l.width, broken.width);
		} finally {
			console.error = error;
		}
	});
});

describe('format bar: panel placement inside the view', () => {
	it('opens above the bar when it fits there', async () => {
		const { panelPlacement } = await import('../src/text/format-bar');
		assert.deepEqual(panelPlacement({ barTop: 600, barBottom: 640, viewTop: 0, viewBottom: 900, height: 540, gap: 6, margin: 8 }), {
			below: false,
			maxHeight: null,
		});
	});
	it('opens below when there is no room above (the reported case: bar at 336, panel 540 tall)', async () => {
		const { panelPlacement } = await import('../src/text/format-bar');
		assert.deepEqual(panelPlacement({ barTop: 336, barBottom: 376, viewTop: 0, viewBottom: 1000, height: 540, gap: 6, margin: 8 }), {
			below: true,
			maxHeight: null,
		});
	});
	it('scrolls on the side with more room when it fits nowhere', async () => {
		const { panelPlacement } = await import('../src/text/format-bar');
		const p = panelPlacement({ barTop: 336, barBottom: 376, viewTop: 0, viewBottom: 700, height: 540, gap: 6, margin: 8 });
		assert.equal(p.below, false);
		assert.equal(p.maxHeight, 336 - 6 - 8);
		const q = panelPlacement({ barTop: 200, barBottom: 240, viewTop: 0, viewBottom: 600, height: 540, gap: 6, margin: 8 });
		assert.equal(q.below, true);
		assert.equal(q.maxHeight, 600 - 8 - 246);
	});
});
