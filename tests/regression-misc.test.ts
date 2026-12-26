import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_PALETTE_COLORS, DEFAULT_SETTINGS, BetterNotebookSettings, Stroke, PageImage } from '../src/types';
import { parsePageRange } from '../src/export/page-range';
import { freeName } from '../src/export/export-target';
import { cloneImage, cloneStroke } from '../src/utils/clone';

describe('regression: settings defaults and loading', () => {
	// main.ts cannot be imported in tests (it pulls in the whole UI), so this is
	// the same merge it does in loadSettings(); the source check keeps it honest.
	const load = (stored: unknown): BetterNotebookSettings => Object.assign({}, DEFAULT_SETTINGS, stored as Partial<BetterNotebookSettings>);

	it('merges stored data over DEFAULT_SETTINGS in main.ts the way this test does', () => {
		const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
		assert.match(source, /this\.settings = Object\.assign\(\s*\{\},\s*DEFAULT_SETTINGS,\s*\(await this\.loadData\(\)\) as Partial<BetterNotebookSettings>,?\s*\);/);
	});

	it('loading nothing or {} gives the defaults', () => {
		assert.deepEqual(load({}), DEFAULT_SETTINGS);
		assert.deepEqual(load(null), DEFAULT_SETTINGS);
		assert.deepEqual(load(undefined), DEFAULT_SETTINGS);
	});

	it('does not modify DEFAULT_SETTINGS', () => {
		const before = JSON.stringify(DEFAULT_SETTINGS);
		load({ defaultColor: '#ffffff', customColors: [] });
		assert.equal(JSON.stringify(DEFAULT_SETTINGS), before);
	});

	it('keeps stored values from an older version and fills in the rest', () => {
		const old = { defaultColor: '#abcdef', defaultWidth: 4, language: 'de', penWidthSlots: [2, 6], unknownOldKey: 7 };
		const s = load(old) as BetterNotebookSettings & { unknownOldKey?: number };
		assert.equal(s.defaultColor, '#abcdef');
		assert.equal(s.defaultWidth, 4);
		assert.equal(s.language, 'de');
		assert.deepEqual(s.penWidthSlots, [2, 6]);
		assert.equal(s.unknownOldKey, 7);
		assert.equal(s.smoothingFactor, DEFAULT_SETTINGS.smoothingFactor);
		assert.equal(s.renderQuality, 'balanced');
		assert.equal(s.storeImagesAsFiles, true);
	});

	it('pins the defaults users get today', () => {
		assert.deepEqual(DEFAULT_SETTINGS, {
			defaultColor: '#242424',
			defaultWidth: 2.5,
			smoothingFactor: 0.35,
			pressureSensitivity: 2.0,
			defaultPageFormat: 'a4',
			defaultOrientation: 'portrait',
			defaultBackground: 'ruled',
			autosaveIntervalSeconds: 3,
			customColors: DEFAULT_PALETTE_COLORS,
			shapeRecognitionEnabled: true,
			shapeHoldDurationMs: 450,
			eraserMode: 'precision',
			eraserRadius: 16,
			defaultDashStyle: 'solid',
			penDashStyle: 'solid',
			highlighterDashStyle: 'solid',
			shapeDashStyle: 'solid',
			defaultOpacity: 1.0,
			defaultShapeFill: false,
			defaultShapeFillOpacity: 0.25,
			stylusOnlyMode: false,
			zoomAdaptiveStrokeWidth: true,
			notebooksFolder: 'Notebooks',
			lastActiveNotebookPath: '',
			penWidthSlots: [1.8, 4.0],
			penActiveSlotIndex: 0,
			eraserRadiusSlots: [12, 28],
			tapeColors: ['#FDE9A9', '#F8C8DC', '#BFDDF5', '#C5EBD0', '#DCCEF5', '#FBD3B6'],
			tapeColor: '#FDE9A9',
			tapeWidthSlots: [36, 60],
			tapeActiveSlotIndex: 0,
			eraserActiveSlotIndex: 0,
			language: 'auto',
			renderQuality: 'balanced',
			penBarrelAction: 'radial',
			penEraserAction: 'eraser',
			radialLongPress: true,
			mouseRightAction: 'radial',
			toolbarHidden: false,
			showPageThumbnails: true,
			showClips: true,
			storeImagesAsFiles: true,
			textDefaults: { font: 'default', size: 12, preset: 'plain' },
		});
		assert.equal(DEFAULT_PALETTE_COLORS.length, 8);
	});
});

describe('regression: parsePageRange', () => {
	it('parses single pages, ranges and lists into sorted unique numbers', () => {
		assert.deepEqual(parsePageRange('3', 5), [3]);
		assert.deepEqual(parsePageRange('1-3', 5), [1, 2, 3]);
		assert.deepEqual(parsePageRange('1-3, 5', 6), [1, 2, 3, 5]);
		assert.deepEqual(parsePageRange('5,2,2', 6), [2, 5]);
		assert.deepEqual(parsePageRange('1-3,2-4', 6), [1, 2, 3, 4]);
		assert.deepEqual(parsePageRange('4-4', 6), [4]);
	});

	it('ignores spaces and accepts en dash and other list separators', () => {
		assert.deepEqual(parsePageRange('  1 - 3 ,  5  ', 6), [1, 2, 3, 5]);
		assert.deepEqual(parsePageRange('1–3', 6), [1, 2, 3]);
		assert.deepEqual(parsePageRange('1;3', 6), [1, 3]);
		assert.deepEqual(parsePageRange('1،3', 6), [1, 3]);
	});

	it('accepts the last page and the whole notebook', () => {
		assert.deepEqual(parsePageRange('6', 6), [6]);
		assert.deepEqual(parsePageRange('1-6', 6), [1, 2, 3, 4, 5, 6]);
	});

	it('reads Arabic, Persian, Hindi and Bengali digits', () => {
		assert.deepEqual(parsePageRange('١-٣، ٥', 6), [1, 2, 3, 5]);
		assert.deepEqual(parsePageRange('۲, ३, ৪', 6), [2, 3, 4]);
	});

	it('rejects empty, malformed, reversed and out of range input', () => {
		for (const bad of ['', '   ', '0', '7', '3-1', '2-9', '0-2', 'a', '1,,2', '1,', ',1', '1-', '-3', '1-2-3', '1.5', '-1', '1 2', '1-3x']) {
			assert.equal(parsePageRange(bad, 6), null, JSON.stringify(bad));
		}
	});

	it('rejects everything for a notebook with no pages', () => {
		assert.equal(parsePageRange('1', 0), null);
	});
});

describe('regression: freeName', () => {
	it('returns base plus extension when it is free', () => {
		assert.equal(freeName('a', '.pdf', () => false), 'a.pdf');
		assert.equal(freeName('dir/a', '', () => false), 'dir/a');
	});

	it('counts up from 2 until a name is free', () => {
		const taken = new Set(['a.pdf', 'a 2.pdf', 'a 3.pdf']);
		assert.equal(freeName('a', '.pdf', (p) => taken.has(p)), 'a 4.pdf');
		assert.equal(freeName('a', '.pdf', (p) => p === 'a.pdf'), 'a 2.pdf');
	});

	it('fills the first gap, not the end', () => {
		const taken = new Set(['a.pdf', 'a 3.pdf']);
		assert.equal(freeName('a', '.pdf', (p) => taken.has(p)), 'a 2.pdf');
	});

	it('works for folders without an extension', () => {
		const taken = new Set(['Out', 'Out 2']);
		assert.equal(freeName('Out', '', (p) => taken.has(p)), 'Out 3');
	});

	it('asks about each candidate with the full path', () => {
		const asked: string[] = [];
		freeName('x', '.png', (p) => (asked.push(p), asked.length < 3));
		assert.deepEqual(asked, ['x.png', 'x 2.png', 'x 3.png']);
	});
});

describe('regression: cloneStroke and cloneImage', () => {
	const freehand = (): Stroke => ({
		id: 's',
		points: [{ x: 1, y: 2, pressure: 0.5, time: 3 }, { x: 4, y: 5, pressure: 0.6, time: 7 }],
		style: { color: '#111111', width: 2, tool: 'pen', smoothing: 0.3, lassoFilter: { all: true, handwriting: true, highlighter: true, shapes: true, images: true } },
		bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
		isLocked: true,
	});
	const shaped = (): Stroke => ({
		id: 'sh',
		points: [],
		style: { color: '#222222', width: 3, tool: 'shape', smoothing: 0 },
		shape: {
			type: 'line',
			handles: [{ id: 'a', x: 1, y: 1, role: 'start' }, { id: 'b', x: 9, y: 9, role: 'end' }],
			isClosed: false,
			center: { x: 5, y: 5 },
			arcOffset: { x: 2, y: 2 },
			radiusX: 4,
			rotation: 0.5,
			isLocked: false,
		},
	});

	it('copies a freehand stroke equal to the original but sharing nothing', () => {
		const a = freehand();
		const b = cloneStroke(a);
		assert.deepEqual(b, a);
		assert.notEqual(b, a);
		assert.notEqual(b.points, a.points);
		assert.notEqual(b.points[0], a.points[0]);
		assert.notEqual(b.style, a.style);
		assert.notEqual(b.style.lassoFilter, a.style.lassoFilter);
		assert.notEqual(b.bbox, a.bbox);
		b.points[0]!.x = 99;
		b.style.color = '#ffffff';
		b.style.lassoFilter!.all = false;
		b.bbox!.minX = -5;
		assert.equal(a.points[0]!.x, 1);
		assert.equal(a.style.color, '#111111');
		assert.equal(a.style.lassoFilter!.all, true);
		assert.equal(a.bbox!.minX, 0);
	});

	it('copies a shape stroke without sharing handles, centre or arc offset', () => {
		const a = shaped();
		const b = cloneStroke(a);
		assert.deepEqual(b.shape, a.shape);
		assert.notEqual(b.shape, a.shape);
		assert.notEqual(b.shape!.handles, a.shape!.handles);
		assert.notEqual(b.shape!.handles[0], a.shape!.handles[0]);
		assert.notEqual(b.shape!.center, a.shape!.center);
		assert.notEqual(b.shape!.arcOffset, a.shape!.arcOffset);
		b.shape!.handles[0]!.x = 50;
		b.shape!.center!.x = 50;
		b.shape!.arcOffset!.y = 50;
		b.shape!.radiusX = 50;
		assert.equal(a.shape!.handles[0]!.x, 1);
		assert.equal(a.shape!.center!.x, 5);
		assert.equal(a.shape!.arcOffset!.y, 2);
		assert.equal(a.shape!.radiusX, 4);
	});

	it('leaves optional parts absent when the original has none', () => {
		const a: Stroke = { id: 'p', points: [], style: { color: '#000', width: 1, tool: 'pen', smoothing: 0 } };
		const b = cloneStroke(a);
		assert.equal(b.shape, undefined);
		assert.equal(b.bbox, undefined);
		assert.equal(b.style.lassoFilter, undefined);
	});

	it('copies an image equal to the original, not the same object', () => {
		const a: PageImage = { id: 'i', src: 'data:x', x: 1, y: 2, width: 3, height: 4, rotation: 0.2, layer: 'front', isLocked: true, vaultPath: 'a.png' };
		const b = cloneImage(a);
		assert.deepEqual(b, a);
		assert.notEqual(b, a);
		b.x = 100;
		b.rotation = 1;
		assert.equal(a.x, 1);
		assert.equal(a.rotation, 0.2);
	});
});

describe('settings that change an open notebook apply at once', () => {
	it('the stylus-only and zoom-adaptive toggles push the change into open notebooks', async () => {
		const { readFileSync } = await import('node:fs');
		const src = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8');
		for (const key of ['stylusOnlyMode', 'zoomAdaptiveStrokeWidth']) {
			const at = src.indexOf(`this.plugin.settings.${key} = val;`);
			assert.ok(at > 0, `${key} toggle not found`);
			assert.match(src.slice(at, at + 200), /applyLiveSettings\(\)/, `${key} must call applyLiveSettings`);
		}
		const view = readFileSync(new URL('../src/ui/drawing-view.ts', import.meta.url), 'utf8');
		const body = view.slice(view.indexOf('public applyLiveSettings'), view.indexOf('public toggleStylusOnlyMode'));
		assert.match(body, /setStylusOnlyMode/);
		assert.match(body, /setZoomAdaptive/);
	});
});

describe('regression: pen diagnostics close button stays put', () => {
	it('the event list has a fixed height for the lines it keeps (it grew and pushed the close button away mid-click)', () => {
		const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
		const rule = /\.betternotebook-pen-diagnostics-list\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
		const source = readFileSync(new URL('../src/ui/pen-diagnostics.ts', import.meta.url), 'utf8');
		const kept = Number(/this\.lines\.slice\(0, (\d+)\)/.exec(source)?.[1]);
		assert.match(rule, /overflow:\s*hidden/);
		const height = /height:\s*calc\((\d+)\s*\*\s*([\d.]+)em\)/.exec(rule);
		assert.ok(height, 'the list needs a fixed height');
		assert.equal(Number(height[1]), kept, 'the height fits exactly the lines the list keeps');
		assert.match(rule, new RegExp(`line-height:\\s*${height[2]!.replace('.', '\\.')}`));
	});
});
