import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n';
import { NotebookEngine } from '../src/engine/notebook-engine';
import {
	CALLOUTS,
	calloutOf,
	calloutStyle,
	calloutTitle,
	cleanCalloutTitle,
	sameCalloutTitle,
	withCallout,
	withCalloutTitle,
} from '../src/text/callouts';
import { createBox } from '../src/text/text-controller';
import { blocksToHtml, isCanonical, posFromDom, readBlocks } from '../src/text/text-dom';
import { layoutText, Measure } from '../src/text/text-layout';
import { drawTextBox } from '../src/text/text-render';
import { defaultStyle } from '../src/text/presets';
import { BoxSession, TextHistory, TextStore } from '../src/text/text-session';
import { CalloutType, PageText, TextBlock, TextBoxStyle } from '../src/types';
import { installPath2D, recordingContext } from './helpers/recording-context';
import { parseHtml } from './helpers/mini-dom';

installPath2D();
setLanguage('en');

const D = 'DefaultFont, sans-serif';
const measure: Measure = (text, font) => text.length * Number(/([\d.]+)px/.exec(font)![1]) * 0.5;
/** 12 pt in page px. */
const SIZE = 16;

function box(style: Partial<TextBoxStyle> = {}, text = 'Hello world', over: Partial<PageText> = {}): PageText {
	return {
		id: 't',
		x: 10,
		y: 20,
		width: 300,
		blocks: [{ type: 'p', runs: [{ text }] }],
		fontFamily: 'default',
		fontSize: 12,
		color: '#111111',
		style: { ...defaultStyle(), padding: 10, ...style },
		...over,
	};
}

function draw(b: PageText) {
	const rec = recordingContext();
	drawTextBox(rec.ctx, b, layoutText(b, measure, D));
	return rec;
}

const NOTE = CALLOUTS.find((c) => c.type === 'note')!;
const KEY = CALLOUTS.find((c) => c.type === 'keypoint')!;

describe('callouts: layout', () => {
	it('a callout box is taller by the header line plus the paragraph gap, and contentY moves by the same', () => {
		const plain = layoutText(box(), measure, D);
		const callout = layoutText(box({ callout: 'note' }), measure, D);
		const extra = 1.35 * SIZE + 0.4 * SIZE;
		assert.ok(Math.abs(callout.height - plain.height - extra) < 1e-9);
		assert.ok(Math.abs(callout.contentY - plain.contentY - extra) < 1e-9);
		assert.equal(callout.contentX, plain.contentX);
		assert.deepEqual(callout.lines, plain.lines);
		assert.equal(plain.header, undefined);
		const h = callout.header!;
		assert.equal(h.size, SIZE);
		assert.equal(h.top, 10);
		assert.ok(Math.abs(h.height - 1.35 * SIZE) < 1e-9);
		assert.equal(h.rtl, false);
		assert.equal(h.iconX, 10);
		assert.ok(h.titleX > h.iconX + SIZE);
	});

	it('mirrors the header for a right-to-left first block', () => {
		const l = layoutText(box({ callout: 'note' }, 'مرحبا بالعالم'), measure, D);
		const h = l.header!;
		assert.equal(h.rtl, true);
		assert.equal(h.iconX, 300 - 10 - SIZE);
		assert.ok(h.titleX < h.iconX);
	});

	it('uses the box base size, not the size of the first run', () => {
		const b = { ...box({ callout: 'tip' }), blocks: [{ type: 'h', level: 1, runs: [{ text: 'Big', size: 40 }] } as TextBlock] };
		assert.equal(layoutText(b, measure, D).header!.size, SIZE);
	});
});

describe('callouts: rendering', () => {
	it('fills the accent bar, strokes the icon and fills the bold title, all in the callout colour', () => {
		setLanguage('en');
		const { calls } = draw(box({ callout: 'note' }));
		const bar = calls.find((c) => c.op === 'fillRect' && c.fillStyle === NOTE.color);
		assert.ok(bar, 'accent bar');
		assert.equal(bar.args[2], 4);
		assert.ok(calls.some((c) => c.op === 'stroke' && c.strokeStyle === NOTE.color), 'icon');
		const title = calls.find((c) => c.op === 'fillText' && c.args[0] === 'Note');
		assert.ok(title, 'title');
		assert.equal(title.fillStyle, NOTE.color);
		assert.match(String(title.font), /bold 16px/);
	});

	it('uses the translated default title for an empty title and the custom title when set', () => {
		setLanguage('de');
		try {
			assert.ok(draw(box({ callout: 'keypoint', calloutTitle: '' })).calls.some((c) => c.op === 'fillText' && c.args[0] === 'Merksatz'));
		} finally {
			setLanguage('en');
		}
		const own = draw(box({ callout: 'keypoint', calloutTitle: 'Satz des Pythagoras' })).calls;
		assert.ok(own.some((c) => c.op === 'fillText' && c.args[0] === 'Satz des Pythagoras' && c.fillStyle === KEY.color));
		assert.ok(!own.some((c) => c.op === 'fillText' && c.args[0] === 'Merksatz'));
	});

	it('puts the accent bar on the right edge for a right-to-left box', () => {
		const b = box({ callout: 'note' }, 'مرحبا');
		const bar = draw(b).calls.find((c) => c.op === 'fillRect' && c.fillStyle === NOTE.color)!;
		assert.equal(bar.args[0], 300 - 4);
	});

	it('a box without a callout draws exactly as before (no header, no bar)', () => {
		const a = draw(box()).calls;
		const b = draw(box({ callout: undefined })).calls;
		assert.deepEqual(a, b);
		assert.ok(!a.some((c) => c.op === 'stroke'));
		assert.deepEqual(
			a.filter((c) => c.op === 'fillText').map((c) => c.args[0]),
			['Hello world'],
		);
	});
});

describe('callouts: validation', () => {
	it('treats an unknown type as a normal box', () => {
		const bad = box({ callout: 'bogus' as CalloutType });
		assert.equal(calloutOf(bad.style), undefined);
		assert.equal(calloutTitle(bad.style), '');
		const l = layoutText(bad, measure, D);
		assert.equal(l.header, undefined);
		assert.equal(l.height, layoutText(box(), measure, D).height);
		assert.deepEqual(draw(bad).calls, draw(box()).calls);
		assert.ok(!blocksToHtml(bad.blocks, bad, D).includes('data-bn-callout'));
	});

	it('keeps a title as plain text, at most 200 characters', () => {
		assert.equal(calloutTitle({ ...defaultStyle(), callout: 'tip', calloutTitle: 'x'.repeat(500) }).length, 200);
		assert.equal(calloutTitle({ ...defaultStyle(), callout: 'tip', calloutTitle: 'a\nb' }), 'a b');
		assert.equal(calloutTitle({ ...defaultStyle(), callout: 'tip', calloutTitle: 42 as unknown as string }), 'Tip');
	});

	it('escapes a title with markup in the editor header', () => {
		const b = box({ callout: 'warning', calloutTitle: '<script>alert(1)</script>' });
		const html = blocksToHtml(b.blocks, b, D);
		assert.ok(!html.includes('<script>'));
		assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
	});
});

describe('callouts: editor header', () => {
	it('writes a non-editable header first that is never read back as text', () => {
		setLanguage('en');
		const b = box({ callout: 'question' });
		const html = blocksToHtml(b.blocks, b, D);
		assert.ok(html.startsWith('<div'));
		const root = parseHtml(html);
		const header = root.childNodes[0]!;
		assert.equal(header.getAttribute!('data-bn-callout'), 'question');
		assert.equal(header.getAttribute!('contenteditable'), 'false');
		assert.equal(header.textContent, 'Question');
		assert.deepEqual(readBlocks(root), b.blocks);
		assert.equal(isCanonical(root), true);
		// A caret before the header is the start of the first block
		assert.deepEqual(posFromDom(root, root, 0), { block: 0, offset: 0 });
		assert.deepEqual(posFromDom(root, header, 0), { block: 0, offset: 0 });
	});

	it('maps caret offsets in the root past the header', () => {
		const b = { ...box({ callout: 'note' }), blocks: [{ type: 'p', runs: [{ text: 'ab' }] }, { type: 'p', runs: [{ text: 'cd' }] }] as TextBlock[] };
		const root = parseHtml(blocksToHtml(b.blocks, b, D));
		assert.deepEqual(posFromDom(root, root, 2), { block: 1, offset: 0 });
		assert.deepEqual(posFromDom(root, root, 3), { block: 1, offset: 2 });
		assert.deepEqual(readBlocks(root), b.blocks);
	});

	it('matches the layout: header line height, gap and size', () => {
		const b = box({ callout: 'note' });
		const html = blocksToHtml(b.blocks, b, D);
		const head = html.slice(0, html.indexOf('</div>'));
		assert.match(head, /height: 21\.6px/);
		assert.match(head, /margin-bottom: 6\.4px/);
		assert.match(head, /--bn-callout-size: 16px/);
		assert.match(head, /dir="ltr"/);
		const rtl = box({ callout: 'note' }, 'שלום');
		assert.match(blocksToHtml(rtl.blocks, rtl, D), /^<div[^>]*dir="rtl"/);
	});

	it('writes no header for a normal box', () => {
		const b = box();
		assert.ok(!blocksToHtml(b.blocks, b, D).includes('data-bn-callout'));
	});
});

describe('callouts: style', () => {
	it('calloutStyle sets the background, opacity 0.1, no border, radius 4 and padding 10', () => {
		const s = calloutStyle('warning');
		assert.equal(s.callout, 'warning');
		assert.equal(s.background, '#ec7500');
		assert.equal(s.backgroundOpacity, 0.1);
		assert.equal(s.borderWidth, 0);
		assert.equal(s.radius, 4);
		assert.equal(s.padding, 10);
		const applied = withCallout({ ...defaultStyle(), borderColor: '#000000', borderWidth: 2 }, 'warning');
		assert.equal('borderColor' in applied, false);
		assert.equal(applied.preset, undefined);
	});

	it('None removes the callout and its title but keeps the design fields', () => {
		const on = withCalloutTitle(withCallout(defaultStyle(), 'tip'), 'Mine');
		const off = withCallout({ ...on, padding: 16 }, null);
		assert.equal(off.callout, undefined);
		assert.equal(off.calloutTitle, undefined);
		assert.equal(off.background, '#00bfbc');
		assert.equal(off.backgroundOpacity, 0.1);
		assert.equal(off.radius, 4);
		assert.equal(off.padding, 16);
	});

	it('an empty title means the default title', () => {
		const s = withCalloutTitle({ ...defaultStyle(), callout: 'tip', calloutTitle: 'Old' }, '   ');
		assert.equal('calloutTitle' in s, false);
	});
});

describe('callouts: undo', () => {
	function setup() {
		const engine = new NotebookEngine();
		const page = engine.getPages()[0]!;
		const existing = {
			...createBox({ x: 10, y: 10 }, { font: 'default', size: 12, preset: 'plain', color: '#000000' }, 200),
			blocks: [{ type: 'p', runs: [{ text: 'keep' }] }] as TextBlock[],
		};
		page.texts = [existing];
		const history: TextHistory = {
			snapshotPage: () => engine.snapshotPage(page.id),
			commitPageEdit: (s) => engine.commitPageEdit(s),
		};
		const store: TextStore = { texts: () => page.texts ?? [], setTexts: (t) => (page.texts = t) };
		return { engine, page, s: BoxSession.open(history, store, existing.id)!, blocks: existing.blocks, original: existing };
	}

	it('choosing a type is one undo step', () => {
		const { engine, page, s, blocks, original } = setup();
		s.action(blocks, (b) => ({ ...b, style: withCallout(b.style, 'important') }));
		assert.equal(page.texts![0]!.style.callout, 'important');
		engine.undo();
		assert.deepEqual(page.texts![0]!.style, original.style);
		assert.equal(engine.canUndo(), false);
	});

	it('a committed title is one undo step', () => {
		const { engine, page, s, blocks } = setup();
		s.action(blocks, (b) => ({ ...b, style: withCallout(b.style, 'tip') }));
		s.action(blocks, (b) => ({ ...b, style: withCalloutTitle(b.style, 'My tip') }));
		assert.equal(page.texts![0]!.style.calloutTitle, 'My tip');
		engine.undo();
		assert.equal(page.texts![0]!.style.calloutTitle, undefined);
		assert.equal(page.texts![0]!.style.callout, 'tip');
		engine.undo();
		assert.equal(page.texts![0]!.style.callout, undefined);
		assert.equal(engine.canUndo(), false);
	});
});

describe('callouts: title fixes', () => {
	it('cleanCalloutTitle cuts by code points, never inside an emoji', () => {
		const t = cleanCalloutTitle('a' + '😀'.repeat(250));
		assert.equal(Array.from(t).length, 200);
		assert.ok(t.endsWith('😀'));
	});

	it('a blank-only title is the same as no title (no empty undo step)', () => {
		assert.equal(sameCalloutTitle('   ', ''), true);
		assert.equal(sameCalloutTitle('\t', undefined), true);
		assert.equal(sameCalloutTitle('Mine', 'Mine'), true);
		assert.equal(sameCalloutTitle('Mine', ''), false);
	});

	it('the default title follows a language switch through a cached layout', async () => {
		const { boxLayout } = await import('../src/text/layout-cache');
		const b = box({ callout: 'note' });
		const layout = boxLayout(b, measure, D);
		const title = () => {
			const rec = recordingContext();
			drawTextBox(rec.ctx, b, boxLayout(b, measure, D));
			return rec.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]);
		};
		setLanguage('en');
		assert.ok(title().includes('Note'));
		setLanguage('de');
		try {
			assert.equal(boxLayout(b, measure, D), layout);
			assert.ok(title().includes('Hinweis'));
		} finally {
			setLanguage('en');
		}
	});
});

describe('fonts: the default entry follows the plugin language', () => {
	it('is "Standard" in German; real font names stay', async () => {
		const { fontLabel } = await import('../src/text/format-bar');
		setLanguage('de');
		try {
			assert.equal(fontLabel('default'), 'Standard');
			assert.equal(fontLabel('georgia'), 'Georgia');
		} finally {
			setLanguage('en');
		}
		assert.equal(fontLabel('default'), 'Default');
	});
});
