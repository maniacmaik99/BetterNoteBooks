import { Align, PageText, TextBlock, TextRun } from '../types';
import { calloutOf } from './callouts';
import { cssFont, ptToPx, runSizePx } from './fonts';
import { blockText, listNumbers } from './text-model';

export type Measure = (text: string, font: string) => number;

/** All x and y values are relative to the content origin (contentX, contentY). */
export interface LaidRun {
	x: number;
	text: string;
	font: string;
	run: TextRun;
	width: number;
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

const LINE_HEIGHT = 1.35;
const PARAGRAPH_GAP = 0.4;
const LIST_INDENT_EM = 1.5;
const HEADING_FACTORS = [1.6, 1.35, 1.15];
/** Space between a callout's icon and its title, in title sizes. */
export const CALLOUT_ICON_GAP = 0.4;

const RTL_CHAR = new RegExp('[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFF]');
const LTR_CHAR = /\p{L}/u;

export function isRtlBlock(text: string): boolean {
	for (const ch of text) {
		if (RTL_CHAR.test(ch)) return true;
		if (LTR_CHAR.test(ch)) return false;
	}
	return false;
}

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
// after a hyphen between a letter/digit and a letter, and around CJK characters.
const CJK_CHAR = new RegExp(
	'[\\u1100-\\u11FF\\u2E80-\\u2FFF\\u3040-\\u30FF\\u3100-\\u31FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uA960-\\uA97F\\uAC00-\\uD7FF\\uF900-\\uFAFF\\uFF66-\\uFF9F]',
);
const NO_BREAK_BEFORE = /[、。，．：；！？）」』】〕〉》｝］ー々・]/;
const NO_BREAK_AFTER = /[（「『【〔〈《｛［]/;
const HYPHEN = /[-\u2010\u2013]/;
const WORD_CHAR = /[\p{L}\p{N}]/u;

function canBreakBetween(before2: string, a: string, b: string): boolean {
	if (HYPHEN.test(a) && WORD_CHAR.test(before2) && /\p{L}/u.test(b)) return true;
	if ((CJK_CHAR.test(a) || CJK_CHAR.test(b)) && !NO_BREAK_BEFORE.test(b) && !NO_BREAK_AFTER.test(a)) return true;
	return false;
}

function headingFactor(b: TextBlock): number {
	return b.type === 'h' ? (HEADING_FACTORS[b.level - 1] ?? 1) : 1;
}

function finishLine(
	toks: Token[],
	avail: number,
	align: Align,
	rtl: boolean,
	lastOfBlock: boolean,
	offset: number,
): { runs: LaidRun[]; } {
	while (toks.length && toks[toks.length - 1]!.space) toks.pop();
	const width = toks.reduce((s, t) => s + t.width, 0);
	const spaces = toks.filter((t) => t.space).length;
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
		const w = t.width + (t.space ? extra : 0);
		const last = runs[runs.length - 1];
		if (!justify && last && last.run === t.run) {
			last.text += t.text;
			last.width += w;
		} else {
			runs.push({ x, text: t.text, font: t.font, run: t.run, width: w });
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

		// Tokenise. `prev`/`prev2` are the characters before, across runs (' ' after a space or break).
		const toks: (Token | 'break')[] = [];
		let prev = ' ';
		let prev2 = ' ';
		for (const run of runs) {
			const font = cssFont(run, box, factor, defaultStack);
			for (const part of run.text.split(/(\n| +)/)) {
				if (part === '') continue;
				if (part === '\n' || part[0] === ' ') {
					if (part === '\n') toks.push('break');
					else toks.push({ text: part, run, font, width: measure(part, font), space: true });
					prev = ' ';
					prev2 = ' ';
					continue;
				}
				let piece = '';
				let breakBefore = false;
				for (const ch of part) {
					if (prev !== ' ' && canBreakBetween(prev2, prev, ch)) {
						if (piece) toks.push({ text: piece, run, font, width: measure(piece, font), space: false, breakBefore });
						piece = '';
						breakBefore = true;
					}
					piece += ch;
					prev2 = prev;
					prev = ch;
				}
				if (piece) toks.push({ text: piece, run, font, width: measure(piece, font), space: false, breakBefore });
			}
		}

		// Adjacent non-space pieces (also across format runs) form one unbreakable word,
		// unless a break opportunity lies between them.
		const items: (Token | Token[] | 'break')[] = [];
		for (const t of toks) {
			const last = items[items.length - 1];
			if (t !== 'break' && !t.space && !t.breakBefore && Array.isArray(last)) last.push(t);
			else if (t !== 'break' && !t.space) items.push([t]);
			else items.push(t);
		}

		const blockLines: { toks: Token[]; last: boolean }[] = [];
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
			if (it === 'break') {
				blockLines.push({ toks: cur, last: true });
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
					const w = measure(piece + ch, t.font);
					if (piece && curW + w > avail) {
						cur.push({ ...t, text: piece, width: measure(piece, t.font) });
						wrap();
						piece = ch;
					} else piece += ch;
				}
				if (piece) {
					const w = measure(piece, t.font);
					cur.push({ ...t, text: piece, width: w });
					curW += w;
				}
			}
		}
		blockLines.push({ toks: cur, last: true });
		// the final line of a block is its last line (for justify)
		blockLines[blockLines.length - 1]!.last = true;

		blockLines.forEach((bl, li) => {
			const lineSizes = bl.toks.map((t) => runSizePx(t.run, box, factor));
			const size = lineSizes.length ? Math.max(...lineSizes) : blockSize;
			const height = LINE_HEIGHT * size;
			const baseline = y + (height - size) / 2 + size * 0.8;
			const { runs: laid } = finishLine(bl.toks, avail, align, rtl, bl.last, offset);
			lines.push({ y, baseline, height, runs: laid, rtl });
			if (li === 0 && block.type === 'li') {
				const first = runs[0] ?? { text: '' };
				const font = cssFont(first, box, factor, defaultStack);
				const kind = block.list;
				const m: LaidMarker = {
					x: rtl ? contentWidth - indentX + em * 0.1 : indentX - LIST_INDENT_EM * em,
					baseline,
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
		const header = calloutHeader(box, inset, contentWidth, rtl, defaultStack);
		const extra = header.height + PARAGRAPH_GAP * header.size;
		layout.header = header;
		layout.height += extra;
		layout.contentY += extra;
	}
	return layout;
}

/** Header line of a callout: icon and title at the box's base size, mirrored for right-to-left text. */
function calloutHeader(box: PageText, inset: number, contentWidth: number, rtl: boolean, defaultStack: string): CalloutHeader {
	const pt = Number.isFinite(box.fontSize) && box.fontSize > 0 ? box.fontSize : 12;
	const size = ptToPx(pt);
	const height = LINE_HEIGHT * size;
	const lead = size * (1 + CALLOUT_ICON_GAP);
	return {
		top: inset,
		height,
		baseline: inset + (height - size) / 2 + size * 0.8,
		size,
		rtl,
		iconX: rtl ? box.width - inset - size : inset,
		titleX: rtl ? box.width - inset - lead : inset + lead,
		titleWidth: Math.max(0, contentWidth - lead),
		font: cssFont({ text: '', bold: true, size: pt }, box, 1, defaultStack),
	};
}

const cache = new WeakMap<PageText, Layout>();

/** Boxes are immutable, so a layout is valid for the lifetime of the object. */
export function layoutCached(box: PageText, measure: Measure, defaultStack: string): Layout {
	let l = cache.get(box);
	if (!l) {
		l = layoutText(box, measure, defaultStack);
		cache.set(box, l);
	}
	return l;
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
