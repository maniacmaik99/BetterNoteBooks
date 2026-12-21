import { Align, PageText, TextBlock, TextRun } from '../types';
import { calloutOf } from './callouts';
import { cssFont, ptToPx, runSizePx } from './fonts';
import { blockText, isRtlBlock, listNumbers } from './text-model';
import {
	CALLOUT_ICON_GAP,
	FALLBACK_ASCENT,
	FALLBACK_DESCENT,
	headingFactor,
	LINE_HEIGHT,
	LIST_INDENT_EM,
	PARAGRAPH_GAP,
} from './text-metrics';

/** Font ascent and descent in page px, as CSS uses them to place a line's text. */
export interface FontMetrics {
	ascent: number;
	descent: number;
}

/**
 * Text width in a CSS font. `metrics`, when present, gives the font's
 * ascent and descent (canvas `fontBoundingBoxAscent`/`Descent`); without it
 * the layout assumes 0.8 and 0.2 of the size.
 */
export type Measure = ((text: string, font: string) => number) & {
	metrics?: (font: string) => FontMetrics | null;
};

/** All x and y values are relative to the content origin (contentX, contentY). */
export interface LaidRun {
	x: number;
	text: string;
	font: string;
	run: TextRun;
	width: number;
	/** The font's ascent and descent: a highlight covers them, as a CSS background does. */
	ascent: number;
	descent: number;
}

export interface LaidLine {
	y: number;
	baseline: number;
	height: number;
	runs: LaidRun[];
	rtl: boolean;
}

export interface LaidMarker {
	x: number;
	/** Top of the block the marker belongs to (a checkbox is placed from it, as in CSS). */
	top: number;
	baseline: number;
	kind: 'bullet' | 'number' | 'check';
	label?: string;
	checked?: boolean;
	font: string;
	size: number;
}

/** The header line of a callout box. Unlike lines, relative to the box's top-left. */
export interface CalloutHeader {
	/** Top of the header line. */
	top: number;
	/** Line height: 1.35 × size. */
	height: number;
	baseline: number;
	/** Title size and icon side, page px (the box's base size). */
	size: number;
	/** Mirrored: icon on the right, title to its left, accent bar on the right edge. */
	rtl: boolean;
	/** Left edge of the icon square. */
	iconX: number;
	/** Where the title starts: its left edge, or its right edge when rtl. */
	titleX: number;
	/** Room for the title; a longer one is cut short. */
	titleWidth: number;
	/** CSS font of the title (bold, base size, the box's font). */
	font: string;
}

export interface Layout {
	width: number;
	/** Outer box height: content + padding + border (+ the callout header). */
	height: number;
	contentX: number;
	contentY: number;
	lines: LaidLine[];
	markers: LaidMarker[];
	header?: CalloutHeader;
}

export { CALLOUT_ICON_GAP } from './text-metrics';
export { isRtlBlock } from './text-model';

interface Token {
	text: string;
	run: TextRun;
	font: string;
	width: number;
	space: boolean;
	/** A line may break before this piece although no space precedes it. */
	breakBefore?: boolean;
}

// Break opportunities inside words, as the browser's editor has them (UAX #14, simplified):
// after a hyphen between a letter/digit and a letter, after a slash before a letter
// ("km/h"), around an em dash, after a zero-width space or a soft hyphen, around CJK.
const CJK_CHAR = new RegExp(
	'[\\u1100-\\u11FF\\u2E80-\\u2FFF\\u3040-\\u30FF\\u3100-\\u31FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uA960-\\uA97F\\uAC00-\\uD7FF\\uF900-\\uFAFF\\uFF66-\\uFF9F]',
);
const NO_BREAK_BEFORE = /[、。，．：；！？）」』】〕〉》｝］ー々・]/;
const NO_BREAK_AFTER = /[（「『【〔〈《｛［]/;
const HYPHEN = /[-\u2010\u2013]/;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;
const EM_DASH = '\u2014';
const ZWSP = '\u200B';
const SHY = '\u00AD';
/** Shown at the end of a line that breaks at a soft hyphen. */
const SHY_HYPHEN = '-';

function canBreakBetween(before2: string, a: string, b: string): boolean {
	if (HYPHEN.test(a) && WORD_CHAR.test(before2) && LETTER.test(b)) return true;
	if (a === '/' && WORD_CHAR.test(before2) && LETTER.test(b)) return true;
	if ((a === EM_DASH) !== (b === EM_DASH)) return true;
	if (a === ZWSP || a === SHY) return true;
	if ((CJK_CHAR.test(a) || CJK_CHAR.test(b)) && !NO_BREAK_BEFORE.test(b) && !NO_BREAK_AFTER.test(a)) return true;
	return false;
}

/** A soft hyphen is invisible unless a line breaks at it. */
function visible(text: string): string {
	return text.includes(SHY) ? text.split(SHY).join('') : text;
}

/** The font's ascent and descent at `size` px; the fallback when the measure has no metrics. */
function metricsOf(measure: Measure, font: string, size: number, cache: Map<string, FontMetrics>): FontMetrics {
	let m = cache.get(font);
	if (m) return m;
	const got = measure.metrics?.(font);
	m =
		got && Number.isFinite(got.ascent) && Number.isFinite(got.descent) && got.ascent + got.descent > 0
			? got
			: { ascent: FALLBACK_ASCENT * size, descent: FALLBACK_DESCENT * size };
	cache.set(font, m);
	return m;
}

/**
 * Line box as CSS builds it: every run's inline box is LINE_HEIGHT × its size
 * with the font's ascent and descent centred in it, all on one baseline.
 * With one font the line is LINE_HEIGHT × the largest size; fonts with other
 * ascent/descent ratios can make it taller, in the editor and here alike.
 */
function lineBox(parts: { size: number; metrics: FontMetrics }[]): { above: number; below: number } {
	let above = 0;
	let below = 0;
	for (const { size, metrics } of parts) {
		const l = LINE_HEIGHT * size;
		above = Math.max(above, (l + metrics.ascent - metrics.descent) / 2);
		below = Math.max(below, (l - metrics.ascent + metrics.descent) / 2);
	}
	return { above, below };
}

function finishLine(
	toks: Token[],
	avail: number,
	align: Align,
	rtl: boolean,
	lastOfBlock: boolean,
	offset: number,
	metrics: (t: Token) => FontMetrics,
): { runs: LaidRun[]; } {
	while (toks.length && toks[toks.length - 1]!.space) toks.pop();
	const width = toks.reduce((s, t) => s + t.width, 0);
	// Each space gets its own share, as with CSS white-space: pre-wrap
	const spaces = toks.reduce((n, t) => n + (t.space ? t.text.length : 0), 0);
	const justify = align === 'justify' && !lastOfBlock && spaces > 0 && width < avail;
	const extra = justify ? (avail - width) / spaces : 0;
	const total = justify ? avail : width;
	let start = 0;
	if (!justify) {
		if (align === 'center') start = (avail - total) / 2;
		else if (align === 'right' || (rtl && align !== 'left')) start = avail - total;
		else start = 0;
	}
	const runs: LaidRun[] = [];
	let x = 0;
	for (const t of toks) {
		const w = t.width + (t.space ? extra * t.text.length : 0);
		const last = runs[runs.length - 1];
		if (!justify && last && last.run === t.run) {
			last.text += visible(t.text);
			last.width += w;
		} else {
			const m = metrics(t);
			runs.push({ x, text: visible(t.text), font: t.font, run: t.run, width: w, ascent: m.ascent, descent: m.descent });
		}
		x += w;
	}
	for (const r of runs) {
		r.x = offset + start + (rtl ? total - (r.x + r.width) : r.x);
	}
	return { runs };
}

export function layoutText(box: PageText, measure: Measure, defaultStack: string): Layout {
	const inset = box.style.padding + box.style.borderWidth;
	const contentWidth = Math.max(1, box.width - 2 * inset);
	const numbers = listNumbers(box.blocks);
	const lines: LaidLine[] = [];
	const markers: LaidMarker[] = [];
	const fontMetrics = new Map<string, FontMetrics>();
	const width = (text: string, font: string) => measure(visible(text), font);
	let y = 0;

	box.blocks.forEach((block, bi) => {
		const factor = headingFactor(block);
		const runs = block.runs;
		const sizes = runs.map((r) => runSizePx(r, box, factor));
		const blockSize = sizes.length ? Math.max(...sizes) : runSizePx({ text: '' }, box, factor);
		const rtl = isRtlBlock(blockText(block));
		const align: Align = block.align ?? (rtl ? 'right' : 'left');
		const em = blockSize;
		const indentX = block.type === 'li' ? (block.indent + 1) * LIST_INDENT_EM * em : 0;
		const avail = Math.max(1, contentWidth - indentX);
		const offset = rtl ? 0 : indentX;
		const runMetrics = (run: TextRun, font = cssFont(run, box, factor, defaultStack)) =>
			metricsOf(measure, font, runSizePx(run, box, factor), fontMetrics);

		// Tokenise. `prev`/`prev2` are the characters before, across runs (' ' after a space or break).
		const toks: (Token | { brk: TextRun })[] = [];
		let prev = ' ';
		let prev2 = ' ';
		for (const run of runs) {
			const font = cssFont(run, box, factor, defaultStack);
			for (const part of run.text.split(/(\n| +)/)) {
				if (part === '') continue;
				if (part === '\n' || part[0] === ' ') {
					if (part === '\n') toks.push({ brk: run });
					else toks.push({ text: part, run, font, width: width(part, font), space: true });
					prev = ' ';
					prev2 = ' ';
					continue;
				}
				let piece = '';
				let breakBefore = false;
				for (const ch of part) {
					if (prev !== ' ' && canBreakBetween(prev2, prev, ch)) {
						if (piece) toks.push({ text: piece, run, font, width: width(piece, font), space: false, breakBefore });
						piece = '';
						breakBefore = true;
					}
					piece += ch;
					prev2 = prev;
					prev = ch;
				}
				if (piece) toks.push({ text: piece, run, font, width: width(piece, font), space: false, breakBefore });
			}
		}

		// Adjacent non-space pieces (also across format runs) form one unbreakable word,
		// unless a break opportunity lies between them.
		const items: (Token | Token[] | { brk: TextRun })[] = [];
		for (const t of toks) {
			const last = items[items.length - 1];
			if ('brk' in t) items.push(t);
			else if (!t.space && !t.breakBefore && Array.isArray(last)) last.push(t);
			else if (!t.space) items.push([t]);
			else items.push(t);
		}

		/** `end`: the run whose line break (`<br>` in the editor) ends the line. */
		const blockLines: { toks: Token[]; last: boolean; end?: TextRun }[] = [];
		let cur: Token[] = [];
		let curW = 0;
		const hasWord = () => cur.some((t) => !t.space);
		const wrap = () => {
			while (cur.length && cur[cur.length - 1]!.space) cur.pop();
			blockLines.push({ toks: cur, last: false });
			cur = [];
			curW = 0;
		};
		for (const it of items) {
			if ('brk' in it) {
				blockLines.push({ toks: cur, last: true, end: it.brk });
				cur = [];
				curW = 0;
				continue;
			}
			if (!Array.isArray(it)) {
				// Spaces after a soft wrap are dropped.
				if (cur.length === 0 && blockLines.length && !blockLines[blockLines.length - 1]!.last) continue;
				cur.push(it);
				curW += it.width;
				continue;
			}
			const wordW = it.reduce((s, t) => s + t.width, 0);
			if (curW + wordW <= avail) {
				cur.push(...it);
				curW += wordW;
				continue;
			}
			if (hasWord()) wrap();
			if (wordW <= avail) {
				cur.push(...it);
				curW = wordW;
				continue;
			}
			// Break a too-long word by character.
			for (const t of it) {
				let piece = '';
				for (const ch of t.text) {
					const w = width(piece + ch, t.font);
					if (piece && curW + w > avail) {
						cur.push({ ...t, text: piece, width: width(piece, t.font) });
						wrap();
						piece = ch;
					} else piece += ch;
				}
				if (piece) {
					const w = width(piece, t.font);
					cur.push({ ...t, text: piece, width: w });
					curW += w;
				}
			}
		}
		// The final line of a block is its last line (for justify); the editor's
		// placeholder <br> sits in the last run.
		blockLines.push({ toks: cur, last: true, end: runs[runs.length - 1] });

		const blockTop = y;
		blockLines.forEach((bl, li) => {
			// A soft wrap at a soft hyphen shows a hyphen
			const tail = bl.toks[bl.toks.length - 1];
			if (!bl.last && tail && !tail.space && tail.text.endsWith(SHY)) {
				bl.toks[bl.toks.length - 1] = { ...tail, text: tail.text + SHY_HYPHEN, width: tail.width + measure(SHY_HYPHEN, tail.font) };
			}
			const lineRuns = bl.toks.map((t) => t.run);
			if (bl.end && (bl.toks.length === 0 || !lineRuns.includes(bl.end))) lineRuns.push(bl.end);
			if (lineRuns.length === 0) lineRuns.push(runs[0] ?? { text: '' });
			const { above, below } = lineBox(
				[...new Set(lineRuns)].map((r) => ({ size: runSizePx(r, box, factor), metrics: runMetrics(r) })),
			);
			const height = above + below;
			const baseline = y + above;
			const { runs: laid } = finishLine(bl.toks, avail, align, rtl, bl.last, offset, (t) => runMetrics(t.run, t.font));
			lines.push({ y, baseline, height, runs: laid, rtl });
			if (li === 0 && block.type === 'li') {
				// The editor's marker: its own line box (LINE_HEIGHT × the block's size) at the block's top
				const first = runs[0] ?? { text: '' };
				const font = cssFont(first, box, factor, defaultStack);
				const fm = runMetrics(first, font);
				const kind = block.list;
				const m: LaidMarker = {
					x: rtl ? contentWidth - indentX + em * 0.1 : indentX - LIST_INDENT_EM * em,
					top: blockTop,
					baseline: blockTop + (LINE_HEIGHT * em + fm.ascent - fm.descent) / 2,
					kind,
					font,
					size: blockSize,
				};
				if (kind === 'number') m.label = `${numbers[bi] ?? 1}.`;
				if (kind === 'check') m.checked = !!block.checked;
				markers.push(m);
			}
			y += height;
		});
		if (bi < box.blocks.length - 1) y += PARAGRAPH_GAP * blockSize;
	});

	const layout: Layout = { width: box.width, height: y + 2 * inset, contentX: inset, contentY: inset, lines, markers };
	if (calloutOf(box.style)) {
		const first = box.blocks[0];
		const rtl = !!first && isRtlBlock(blockText(first));
		const header = calloutHeader(box, inset, contentWidth, rtl, defaultStack, measure, fontMetrics);
		const extra = header.height + PARAGRAPH_GAP * header.size;
		layout.header = header;
		layout.height += extra;
		layout.contentY += extra;
	}
	return layout;
}

/** Header line of a callout: icon and title at the box's base size, mirrored for right-to-left text. */
function calloutHeader(
	box: PageText,
	inset: number,
	contentWidth: number,
	rtl: boolean,
	defaultStack: string,
	measure: Measure,
	cache: Map<string, FontMetrics>,
): CalloutHeader {
	const pt = Number.isFinite(box.fontSize) && box.fontSize > 0 ? box.fontSize : 12;
	const size = ptToPx(pt);
	const height = LINE_HEIGHT * size;
	const lead = size * (1 + CALLOUT_ICON_GAP);
	const font = cssFont({ text: '', bold: true, size: pt }, box, 1, defaultStack);
	const m = metricsOf(measure, font, size, cache);
	return {
		top: inset,
		height,
		baseline: inset + (height + m.ascent - m.descent) / 2,
		size,
		rtl,
		iconX: rtl ? box.width - inset - size : inset,
		titleX: rtl ? box.width - inset - lead : inset + lead,
		titleWidth: Math.max(0, contentWidth - lead),
		font,
	};
}

function hits(box: PageText, layout: Layout, x: number, y: number): boolean {
	const cx = box.x + layout.width / 2;
	const cy = box.y + layout.height / 2;
	let dx = x - cx;
	let dy = y - cy;
	const rot = box.rotation ?? 0;
	if (rot) {
		const c = Math.cos(-rot);
		const s = Math.sin(-rot);
		[dx, dy] = [dx * c - dy * s, dx * s + dy * c];
	}
	return Math.abs(dx) <= layout.width / 2 && Math.abs(dy) <= layout.height / 2;
}

/** Top-most box at the point: front layer first, later boxes before earlier ones. */
export function hitTestBox(
	texts: PageText[],
	x: number,
	y: number,
	layoutOf: (t: PageText) => Layout,
): PageText | null {
	for (const front of [true, false]) {
		for (let i = texts.length - 1; i >= 0; i--) {
			const t = texts[i]!;
			if ((t.layer === 'front') !== front) continue;
			if (hits(t, layoutOf(t), x, y)) return t;
		}
	}
	return null;
}
