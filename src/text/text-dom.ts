import { Align, PageText, TextBlock, TextRun } from '../types';
import { calloutOf, calloutTitle } from './callouts';
import { cssFont, ptToPx, runSizePx } from './fonts';
import { CALLOUT_ICON_GAP, isRtlBlock } from './text-layout';
import { blockText, listNumbers, normalize, Pos, Range, sliceRuns } from './text-model';

/**
 * Model ↔ DOM of the text editor. Pure: it works on a minimal node interface,
 * so it runs without a browser. Real DOM nodes satisfy `MiniNode`.
 */
export interface MiniNode {
	nodeType: 1 | 3;
	nodeName: string;
	textContent: string | null;
	childNodes: ArrayLike<MiniNode>;
	getAttribute?(n: string): string | null;
}

/** Must match text-layout.ts. */
const LINE_HEIGHT = 1.35;
const PARAGRAPH_GAP = 0.4;
const LIST_INDENT_EM = 1.5;
const HEADING_FACTORS = [1.6, 1.35, 1.15];

const ALIGNS: readonly Align[] = ['left', 'center', 'right', 'justify'];
const LISTS = ['bullet', 'number', 'check'] as const;

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** A colour that can go into inline CSS as is; anything else is left out of the style. */
function safeColor(c: string | undefined): string | undefined {
	if (!c) return undefined;
	if (/^#[0-9a-f]{3,8}$/i.test(c) || /^[a-z]+$/i.test(c) || /^(rgb|hsl)a?\([\d\s.,%/]+\)$/i.test(c)) return c;
	return undefined;
}

function validSize(n: unknown): n is number {
	return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/** The run without values that could not be rendered (a crafted notebook must not inject CSS). */
function safeRun(run: TextRun): TextRun {
	if (run.size === undefined || validSize(run.size)) return run;
	const { size: _size, ...rest } = run;
	return rest;
}

/** The block with its type, list, indent, level and align checked. */
function safeBlock(b: TextBlock): TextBlock {
	const align = b.align && ALIGNS.includes(b.align) ? { align: b.align } : {};
	const runs = (b.runs.length ? b.runs : [{ text: '' }]).map(safeRun);
	if (b.type === 'h') return { type: 'h', level: b.level === 2 || b.level === 3 ? b.level : 1, ...align, runs };
	if (b.type === 'li') {
		const list = LISTS.find((l) => l === b.list) ?? 'bullet';
		const indent = b.indent === 1 || b.indent === 2 ? b.indent : 0;
		return { type: 'li', list, indent, ...(b.checked ? { checked: true } : {}), ...align, runs };
	}
	return { type: 'p', ...align, runs };
}

function px(n: number): string {
	return `${Number(n.toFixed(2))}px`;
}

function headingFactor(b: TextBlock): number {
	return b.type === 'h' ? (HEADING_FACTORS[b.level - 1] ?? 1) : 1;
}

function attrs(map: Record<string, string | undefined>): string {
	return Object.entries(map)
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => ` ${k}="${escapeHtml(v!)}"`)
		.join('');
}

function runHtml(run: TextRun, box: PageText, factor: number, defaultStack: string): string {
	const size = runSizePx(run, box, factor);
	const css = [`font: ${cssFont(run, box, factor, defaultStack)}`, `line-height: ${px(LINE_HEIGHT * size)}`];
	const color = safeColor(run.color);
	if (color) css.push(`color: ${color}`);
	const hl = safeColor(run.highlight);
	if (hl) css.push(`background-color: ${hl}`);
	const deco = [run.underline ? 'underline' : '', run.strike ? 'line-through' : ''].filter(Boolean).join(' ');
	if (deco) css.push(`text-decoration: ${deco}`);
	const a = attrs({
		'data-b': run.bold ? '1' : undefined,
		'data-i': run.italic ? '1' : undefined,
		'data-u': run.underline ? '1' : undefined,
		'data-s': run.strike ? '1' : undefined,
		'data-color': run.color,
		'data-hl': run.highlight,
		'data-font': run.font,
		'data-size': run.size !== undefined ? String(run.size) : undefined,
		style: css.join('; '),
	});
	const text = run.text.split('\n').map(escapeHtml).join('<br>');
	return `<span${a}>${text}</span>`;
}

/** Marks the non-editable callout header in the editor; it is never read back as text. */
export const CALLOUT_HEADER_ATTR = 'data-bn-callout';

/**
 * A callout's header line, as text-layout.ts lays it out: icon square and
 * bold title at the base size, line height 1.35 × size, then the paragraph
 * gap. The editor puts the icon into the empty icon span.
 */
function calloutHeaderHtml(box: PageText, blocks: TextBlock[], defaultStack: string): string {
	const c = calloutOf(box.style);
	if (!c) return '';
	const size = ptToPx(box.fontSize);
	const first = blocks[0];
	const rtl = !!first && isRtlBlock(blockText(first));
	const a = attrs({
		[CALLOUT_HEADER_ATTR]: c.type,
		class: 'betternotebook-callout-header',
		contenteditable: 'false',
		dir: rtl ? 'rtl' : 'ltr',
		style: [
			`height: ${px(LINE_HEIGHT * size)}`,
			`margin-bottom: ${px(PARAGRAPH_GAP * size)}`,
			`--bn-callout-size: ${px(size)}`,
			`--bn-callout-gap: ${px(CALLOUT_ICON_GAP * size)}`,
			`color: ${c.color}`,
		].join('; '),
	});
	const font = cssFont({ text: '', bold: true }, box, 1, defaultStack);
	const title = attrs({ class: 'betternotebook-callout-title', style: `font: ${font}; line-height: ${px(LINE_HEIGHT * size)}` });
	return `<div${a}><span class="betternotebook-callout-icon"></span><span${title}>${escapeHtml(calloutTitle(box.style))}</span></div>`;
}

/**
 * One `div` per block, one `span` per run, with inline CSS that reproduces
 * the layout metrics (sizes, line height, paragraph gap, list indent). A
 * callout box starts with its non-editable header.
 */
export function blocksToHtml(input: TextBlock[], frame: PageText, defaultStack: string): string {
	const box = validSize(frame.fontSize) ? frame : { ...frame, fontSize: 12 };
	const blocks = input.map(safeBlock);
	const numbers = listNumbers(blocks);
	return calloutHeaderHtml(box, blocks, defaultStack) + blocks
		.map((b, bi) => {
			const factor = headingFactor(b);
			const runs = b.runs;
			const em = Math.max(...runs.map((r) => runSizePx(r, box, factor)));
			const firstFont = cssFont(runs[0]!, box, factor, defaultStack);
			const css = [`font: ${firstFont}`, 'line-height: 0', `--bn-text-em: ${px(em)}`];
			if (b.type === 'li') {
				css.push(`--bn-text-indent: ${px((b.indent + 1) * LIST_INDENT_EM * em)}`);
				css.push(`--bn-text-marker-font: ${firstFont}`);
			}
			if (bi < blocks.length - 1) css.push(`margin-bottom: ${px(PARAGRAPH_GAP * em)}`);
			if (b.align) css.push(`text-align: ${b.align}`);
			const a = attrs({
				class: 'betternotebook-text-block',
				dir: 'auto',
				'data-type': b.type,
				'data-level': b.type === 'h' ? String(b.level) : undefined,
				'data-list': b.type === 'li' ? b.list : undefined,
				'data-indent': b.type === 'li' ? String(b.indent) : undefined,
				'data-checked': b.type === 'li' && b.checked ? '1' : undefined,
				'data-num': numbers[bi] != null ? `${numbers[bi]}.` : undefined,
				'data-align': b.align,
				style: css.join('; '),
			});
			// A trailing <br> keeps an empty block, or an empty last line, visible.
			const text = blockText(b);
			const tail = text === '' || text.endsWith('\n') ? '<br>' : '';
			const inner = runs.map((r) => runHtml(r, box, factor, defaultStack)).join('');
			return `<div${a}>${tail ? inner.replace(/<\/span>$/, `${tail}</span>`) : inner}</div>`;
		})
		.join('');
}

function attr(n: MiniNode, name: string): string | null {
	return n.getAttribute?.(name) ?? null;
}

function tag(n: MiniNode): string {
	return n.nodeName.toUpperCase();
}

function children(n: MiniNode): MiniNode[] {
	return Array.from(n.childNodes);
}

function isHeader(n: MiniNode): boolean {
	return n.nodeType === 1 && attr(n, CALLOUT_HEADER_ATTR) !== null;
}

function isBlockEl(n: MiniNode): boolean {
	return n.nodeType === 1 && (attr(n, 'data-type') !== null || tag(n) === 'DIV' || tag(n) === 'P');
}

function isRunSpan(n: MiniNode): boolean {
	return n.nodeType === 1 && tag(n) === 'SPAN' && attr(n, 'style') !== null;
}

const MARK_ATTRS = ['data-b', 'data-i', 'data-u', 'data-s', 'data-color', 'data-hl', 'data-font', 'data-size'];

function hasMarkAttrs(n: MiniNode): boolean {
	return MARK_ATTRS.some((a) => attr(n, a) !== null);
}

function marksOf(span: MiniNode): Omit<TextRun, 'text'> {
	const m: Omit<TextRun, 'text'> = {};
	if (attr(span, 'data-b') === '1') m.bold = true;
	if (attr(span, 'data-i') === '1') m.italic = true;
	if (attr(span, 'data-u') === '1') m.underline = true;
	if (attr(span, 'data-s') === '1') m.strike = true;
	const color = attr(span, 'data-color');
	if (color) m.color = color;
	const hl = attr(span, 'data-hl');
	if (hl) m.highlight = hl;
	const font = attr(span, 'data-font');
	if (font) m.font = font;
	const size = Number(attr(span, 'data-size') ?? NaN);
	if (Number.isFinite(size) && size > 0) m.size = size;
	return m;
}

/** Text leaves of a block in document order: text nodes and `<br>`s. */
interface Leaf {
	node: MiniNode;
	parent: MiniNode;
	index: number;
	/** Characters: a text node's length, or 1 for a `<br>`. */
	length: number;
	text: string;
	marks: Omit<TextRun, 'text'>;
}

function leavesOf(block: MiniNode): Leaf[] {
	const out: Leaf[] = [];
	const walk = (n: MiniNode, marks: Omit<TextRun, 'text'>) => {
		children(n).forEach((c, index) => {
			if (c.nodeType === 3) {
				const text = c.textContent ?? '';
				out.push({ node: c, parent: n, index, length: text.length, text, marks });
			} else if (tag(c) === 'BR') {
				out.push({ node: c, parent: n, index, length: 1, text: '\n', marks });
			} else {
				walk(c, tag(c) === 'SPAN' && hasMarkAttrs(c) ? marksOf(c) : marks);
			}
		});
	};
	walk(block, {});
	// The last <br> of a block is the browser's placeholder, not content.
	const last = out[out.length - 1];
	if (last && tag(last.node) === 'BR') out.pop();
	return out;
}

/** Direct children of the root grouped into block elements (stray nodes form paragraphs). */
function blockGroups(root: MiniNode): MiniNode[] {
	const out: MiniNode[] = [];
	let stray: MiniNode[] | null = null;
	for (const c of children(root)) {
		if (isHeader(c)) {
			stray = null;
			continue;
		}
		if (isBlockEl(c)) {
			stray = null;
			out.push(c);
		} else {
			if (!stray) {
				stray = [];
				out.push({ nodeType: 1, nodeName: 'DIV', textContent: null, childNodes: stray });
			}
			stray.push(c);
		}
	}
	return out;
}

function blockMeta(el: MiniNode, runs: TextRun[]): TextBlock {
	const alignAttr = attr(el, 'data-align') as Align | null;
	const align = alignAttr && ALIGNS.includes(alignAttr) ? { align: alignAttr } : {};
	const type = attr(el, 'data-type');
	if (type === 'h') {
		const level = Number(attr(el, 'data-level'));
		return { type: 'h', level: level === 2 || level === 3 ? level : 1, ...align, runs };
	}
	if (type === 'li') {
		const listAttr = attr(el, 'data-list');
		const list = LISTS.find((l) => l === listAttr) ?? 'bullet';
		const n = Number(attr(el, 'data-indent'));
		const indent = n === 1 || n === 2 ? n : 0;
		const checked = attr(el, 'data-checked') === '1' ? { checked: true } : {};
		return { type: 'li', list, indent, ...checked, ...align, runs };
	}
	return { type: 'p', ...align, runs };
}

/**
 * The model in the DOM, normalised. Unknown elements are flattened to text,
 * `<br>` is a soft line break (`\n`).
 */
export function readBlocks(root: MiniNode): TextBlock[] {
	const blocks = blockGroups(root).map((el) => {
		const runs: TextRun[] = leavesOf(el).map((l) => ({ text: l.text, ...l.marks }));
		return blockMeta(el, runs);
	});
	return normalize(blocks);
}

/**
 * True when the DOM is exactly what `blocksToHtml` makes for its own
 * `readBlocks`: block divs holding one run span per normalised run, the spans
 * holding only text and `<br>`s.
 */
export function isCanonical(root: MiniNode): boolean {
	const all = children(root);
	const blocks = all[0] && isHeader(all[0]) ? all.slice(1) : all;
	if (blocks.length === 0) return false;
	return blocks.every((b) => {
		if (b.nodeType !== 1 || attr(b, 'data-type') === null) return false;
		const spans = children(b);
		if (spans.length === 0) return false;
		let prev: string | null = null;
		return spans.every((s) => {
			if (!isRunSpan(s) || !children(s).every((c) => c.nodeType === 3 || tag(c) === 'BR')) return false;
			if (spans.length > 1 && children(s).length === 0) return false;
			const key = JSON.stringify(marksOf(s));
			const ok = key !== prev;
			prev = key;
			return ok;
		});
	});
}

function containsNode(n: MiniNode, target: MiniNode): boolean {
	if (n === target) return true;
	return children(n).some((c) => containsNode(c, target));
}

/** Characters of `block` before the DOM point (node, offset). */
function offsetIn(block: MiniNode, node: MiniNode, offset: number): number {
	const leaves = leavesOf(block);
	const total = leaves.reduce((s, l) => s + l.length, 0);
	const lengths = new Map(leaves.map((l) => [l.node, l.length]));
	let at = 0;
	let done = false;
	const visit = (n: MiniNode) => {
		if (n === node && n.nodeType === 3) {
			at += Math.min(offset, lengths.get(n) ?? 0);
			done = true;
			return;
		}
		const len = lengths.get(n);
		if (len !== undefined) {
			at += len;
			return;
		}
		const kids = children(n);
		for (let i = 0; i < kids.length; i++) {
			if (n === node && i === offset) {
				done = true;
				return;
			}
			visit(kids[i]!);
			if (done) return;
		}
		if (n === node) done = true;
	};
	visit(block);
	return Math.min(at, total);
}

/** Model position of the DOM point (node, offset). */
export function posFromDom(root: MiniNode, node: MiniNode, offset: number): Pos {
	const groups = blockGroups(root);
	if (groups.length === 0) return { block: 0, offset: 0 };
	if (node === root) {
		if (offset >= children(root).length) {
			const last = groups.length - 1;
			return { block: last, offset: leavesOf(groups[last]!).reduce((s, l) => s + l.length, 0) };
		}
		// Stray nodes share a group: find the group holding child `offset`.
		const child = children(root)[offset]!;
		const block = groups.findIndex((g) => g === child || children(g).includes(child));
		return { block: Math.max(0, block), offset: 0 };
	}
	const block = groups.findIndex((g) => containsNode(g, node));
	if (block < 0) return { block: 0, offset: 0 };
	const el = groups[block]!;
	return { block, offset: offsetIn(el, node, offset) };
}

/** DOM point of a model position (inverse of `posFromDom`). */
export function domFromPos<N extends MiniNode>(root: N, pos: Pos): { node: N; offset: number } {
	const groups = blockGroups(root);
	const el = groups[Math.min(Math.max(0, pos.block), groups.length - 1)];
	if (!el) return { node: root, offset: 0 };
	const leaves = leavesOf(el);
	let at = 0;
	for (const l of leaves) {
		if (l.node.nodeType === 3) {
			if (pos.offset <= at + l.length) return { node: l.node as N, offset: Math.max(0, pos.offset - at) };
		} else if (pos.offset <= at) {
			return { node: l.parent as N, offset: l.index };
		}
		at += l.length;
	}
	// The end: after the last leaf (before the placeholder <br>, if any).
	const last = leaves[leaves.length - 1];
	if (last) {
		if (last.node.nodeType === 3) return { node: last.node as N, offset: last.length };
		return { node: last.parent as N, offset: last.index + 1 };
	}
	// An empty block: inside its first span, before the placeholder.
	const first = children(el)[0];
	return { node: (first && first.nodeType === 1 ? first : el) as N, offset: 0 };
}

function ordered(r: Range): Range {
	const { start, end } = r;
	const swap = start.block > end.block || (start.block === end.block && start.offset > end.offset);
	return swap ? { start: end, end: start } : r;
}

/** Blocks covering the range; partial first and last blocks keep their type. */
export function sliceBlocks(blocks: TextBlock[], range: Range): TextBlock[] {
	const { start, end } = ordered(range);
	const out: TextBlock[] = [];
	for (let i = start.block; i <= end.block && i < blocks.length; i++) {
		const b = blocks[i]!;
		const from = i === start.block ? start.offset : 0;
		const to = i === end.block ? end.offset : Infinity;
		out.push({ ...b, runs: sliceRuns(b.runs, from, to) });
	}
	return normalize(out);
}

/** Removes the range; the first block's type stays. */
export function deleteRange(blocks: TextBlock[], range: Range): { blocks: TextBlock[]; pos: Pos } {
	const { start, end } = ordered(range);
	const a = blocks[start.block];
	const z = blocks[end.block];
	if (!a || !z) return { blocks, pos: start };
	const merged: TextBlock = {
		...a,
		runs: [...sliceRuns(a.runs, 0, start.offset), ...sliceRuns(z.runs, end.offset, Infinity)],
	};
	const out = [...blocks.slice(0, start.block), merged, ...blocks.slice(end.block + 1)];
	return { blocks: normalize(out), pos: start };
}

/**
 * Replaces the range by `inserted` (pasted blocks). The first pasted block
 * joins the block at the caret; the last one takes the text after the caret.
 */
export function spliceBlocks(
	blocks: TextBlock[],
	range: Range,
	inserted: TextBlock[],
): { blocks: TextBlock[]; pos: Pos } {
	const del = deleteRange(blocks, range);
	const pos = del.pos;
	const cur = del.blocks[pos.block];
	if (!cur || inserted.length === 0) return del;
	const head = sliceRuns(cur.runs, 0, pos.offset);
	const tail = sliceRuns(cur.runs, pos.offset, Infinity);
	const runsLen = (runs: TextRun[]) => runs.reduce((n, r) => n + r.text.length, 0);
	let mid: TextBlock[];
	let caret: Pos;
	if (inserted.length === 1) {
		const runs = inserted[0]!.runs;
		mid = [{ ...cur, runs: [...head, ...runs, ...tail] }];
		caret = { block: pos.block, offset: pos.offset + runsLen(runs) };
	} else {
		const first = inserted[0]!;
		const last = inserted[inserted.length - 1]!;
		mid = [
			{ ...cur, runs: [...head, ...first.runs] },
			...inserted.slice(1, -1),
			{ ...last, runs: [...last.runs, ...tail] },
		];
		caret = { block: pos.block + inserted.length - 1, offset: runsLen(last.runs) };
	}
	const out = [...del.blocks.slice(0, pos.block), ...mid, ...del.blocks.slice(pos.block + 1)];
	return { blocks: normalize(out), pos: caret };
}

/**
 * What a render depends on besides the text: block types, list numbers and
 * run marks. Equal signatures need no re-render.
 */
export function structureKey(blocks: TextBlock[]): string {
	return JSON.stringify(
		blocks.map((b) => ({
			...b,
			runs: b.runs.map(({ text, ...marks }) => ({ ...marks, empty: text === '' })),
			tail: blockText(b) === '' || blockText(b).endsWith('\n'),
		})),
	);
}
