import { Align, TextBlock, TextRun } from '../types';

export type Pos = { block: number; offset: number };
export type Range = { start: Pos; end: Pos };
export type Mark = Partial<Omit<TextRun, 'text'>>;
export type BlockType =
	| { type: 'p' }
	| { type: 'h'; level: 1 | 2 | 3 }
	| { type: 'li'; list: 'bullet' | 'number' | 'check' };

const FLAG_KEYS = ['bold', 'italic', 'underline', 'strike'] as const;
const MARK_KEYS = [
	'bold',
	'italic',
	'underline',
	'strike',
	'color',
	'highlight',
	'font',
	'size',
] as const;
type MarkKey = (typeof MARK_KEYS)[number];

function getProp(run: Mark, key: MarkKey): unknown {
	return run[key];
}

function setProp(run: Mark, key: MarkKey, value: unknown): void {
	if (value === undefined || value === false) delete run[key];
	else (run as Record<string, unknown>)[key] = value;
}

function sameMarks(a: Mark, b: Mark): boolean {
	return MARK_KEYS.every((k) => getProp(a, k) === getProp(b, k));
}

/** A run with only the defined mark properties of `mark`. */
function makeRun(text: string, mark: Mark): TextRun {
	const run: TextRun = { text };
	for (const k of MARK_KEYS) setProp(run, k, getProp(mark, k));
	return run;
}

export function blockText(b: TextBlock): string {
	return b.runs.map((r) => r.text).join('');
}

/** Runs covering the characters [from, to) of `runs`; marks are kept. */
export function sliceRuns(runs: TextRun[], from: number, to: number): TextRun[] {
	const out: TextRun[] = [];
	let at = 0;
	for (const r of runs) {
		const s = Math.max(from, at);
		const e = Math.min(to, at + r.text.length);
		if (e > s) out.push({ ...r, text: r.text.slice(s - at, e - at) });
		at += r.text.length;
	}
	return out;
}

function runsLength(runs: TextRun[]): number {
	return runs.reduce((n, r) => n + r.text.length, 0);
}

/** Replaces the runs in [from, to) by `fn(slice)`. */
export function mapRuns(
	runs: TextRun[],
	from: number,
	to: number,
	fn: (mid: TextRun[]) => TextRun[],
): TextRun[] {
	return [
		...sliceRuns(runs, 0, from),
		...fn(sliceRuns(runs, from, to)),
		...sliceRuns(runs, to, Infinity),
	];
}

function withRuns(b: TextBlock, runs: TextRun[]): TextBlock {
	return { ...b, runs };
}

function orderRange(r: Range): Range {
	const { start, end } = r;
	const swap = start.block > end.block || (start.block === end.block && start.offset > end.offset);
	return swap ? { start: end, end: start } : r;
}

/** Calls `fn` for each block of the range with the covered [from, to). */
function eachBlockInRange(
	blocks: TextBlock[],
	range: Range,
	fn: (b: TextBlock, from: number, to: number) => TextBlock,
): TextBlock[] {
	const { start, end } = orderRange(range);
	return blocks.map((b, i) => {
		if (i < start.block || i > end.block) return b;
		const len = runsLength(b.runs);
		const from = i === start.block ? Math.min(start.offset, len) : 0;
		const to = i === end.block ? Math.min(end.offset, len) : len;
		return fn(b, from, to);
	});
}

export function normalize(blocks: TextBlock[]): TextBlock[] {
	if (blocks.length === 0) return [{ type: 'p', runs: [{ text: '' }] }];
	return blocks.map((b) => {
		const runs: TextRun[] = [];
		for (const r of b.runs) {
			if (r.text === '') continue;
			const last = runs[runs.length - 1];
			if (last && sameMarks(last, r)) last.text += r.text;
			else runs.push(makeRun(r.text, r));
		}
		if (runs.length === 0) runs.push({ text: '' });
		return withRuns(b, runs);
	});
}

export function applyMark(blocks: TextBlock[], range: Range, mark: Mark): TextBlock[] {
	const { start, end } = orderRange(range);
	if (start.block === end.block && start.offset === end.offset) return blocks;
	// A flag is toggled: removed when every character of the range already has it.
	const toggled = new Map<MarkKey, unknown>();
	for (const key of Object.keys(mark) as MarkKey[]) {
		const wanted = getProp(mark, key);
		if (!(FLAG_KEYS as readonly string[]).includes(key) || !wanted) {
			toggled.set(key, wanted);
			continue;
		}
		let all = true;
		eachBlockInRange(blocks, range, (b, from, to) => {
			for (const r of sliceRuns(b.runs, from, to)) if (!getProp(r, key)) all = false;
			return b;
		});
		toggled.set(key, all ? undefined : true);
	}
	const out = eachBlockInRange(blocks, range, (b, from, to) =>
		withRuns(
			b,
			mapRuns(b.runs, from, to, (mid) =>
				mid.map((r) => {
					const next = { ...r };
					toggled.forEach((v, k) => setProp(next, k, v));
					return next;
				}),
			),
		),
	);
	return normalize(out);
}

export function marksAt(
	blocks: TextBlock[],
	range: Range,
): { [K in keyof Mark]-?: Mark[K] | 'mixed' } {
	const { start, end } = orderRange(range);
	let runs: TextRun[] = [];
	if (start.block === end.block && start.offset === end.offset) {
		const b = blocks[start.block];
		if (b) {
			// The character before the caret; at 0 the first character.
			const o = Math.max(start.offset - 1, 0);
			runs = sliceRuns(b.runs, o, o + 1);
			if (runs.length === 0) runs = b.runs.slice(0, 1);
		}
	} else {
		eachBlockInRange(blocks, range, (b, from, to) => {
			runs.push(...sliceRuns(b.runs, from, to));
			return b;
		});
	}
	const result: Record<string, unknown> = {};
	for (const key of MARK_KEYS) {
		const first = runs.length > 0 ? getProp(runs[0]!, key) : undefined;
		result[key] = runs.every((r) => getProp(r, key) === first) ? first : 'mixed';
	}
	return result as { [K in keyof Mark]-?: Mark[K] | 'mixed' };
}

/**
 * Sets marks on a range exactly (no toggling): a key with `null` or
 * `undefined` is cleared, any other value is set. For text that came in
 * without the pending marks, e.g. through IME composition.
 */
export function setMarks(blocks: TextBlock[], range: Range, marks: Partial<Record<keyof Mark, unknown>>): TextBlock[] {
	const { start, end } = orderRange(range);
	if (start.block === end.block && start.offset === end.offset) return blocks;
	const out = eachBlockInRange(blocks, range, (b, from, to) =>
		withRuns(
			b,
			mapRuns(b.runs, from, to, (mid) =>
				mid.map((r) => {
					const next = { ...r };
					for (const [k, v] of Object.entries(marks)) setProp(next, k as MarkKey, v ?? undefined);
					return next;
				}),
			),
		),
	);
	return normalize(out);
}

export function setBlockType(blocks: TextBlock[], range: Range, type: BlockType): TextBlock[] {
	return eachBlockInRange(blocks, range, (b) => {
		const base = { runs: b.runs, ...(b.align ? { align: b.align } : {}) };
		if (type.type === 'p') return { type: 'p', ...base };
		if (type.type === 'h') return { type: 'h', level: type.level, ...base };
		const prev = b.type === 'li' ? b : undefined;
		return { type: 'li', list: type.list, indent: prev?.indent ?? 0, ...base };
	});
}

export function setAlign(blocks: TextBlock[], range: Range, align: Align | undefined): TextBlock[] {
	return eachBlockInRange(blocks, range, (b) => {
		const next = { ...b };
		if (align) next.align = align;
		else delete next.align;
		return next;
	});
}

function shiftIndent(blocks: TextBlock[], range: Range, delta: number): TextBlock[] {
	return eachBlockInRange(blocks, range, (b) => {
		if (b.type !== 'li') return b;
		const indentLevel = Math.min(2, Math.max(0, b.indent + delta)) as 0 | 1 | 2;
		return { ...b, indent: indentLevel };
	});
}

export function indent(blocks: TextBlock[], range: Range): TextBlock[] {
	return shiftIndent(blocks, range, 1);
}

export function outdent(blocks: TextBlock[], range: Range): TextBlock[] {
	return shiftIndent(blocks, range, -1);
}

export function insertText(
	blocks: TextBlock[],
	pos: Pos,
	text: string,
	marks: Mark,
): { blocks: TextBlock[]; pos: Pos } {
	if (text === '') return { blocks, pos };
	const out = blocks.map((b, i) =>
		i === pos.block
			? withRuns(b, [
					...sliceRuns(b.runs, 0, pos.offset),
					makeRun(text, marks),
					...sliceRuns(b.runs, pos.offset, Infinity),
				])
			: b,
	);
	return {
		blocks: normalize(out),
		pos: { block: pos.block, offset: pos.offset + text.length },
	};
}

/** Enter. */
export function splitBlock(blocks: TextBlock[], pos: Pos): { blocks: TextBlock[]; pos: Pos } {
	const b = blocks[pos.block];
	if (!b) return { blocks, pos };
	const len = runsLength(b.runs);
	const align = b.align ? { align: b.align } : {};
	if (b.type === 'li' && len === 0) {
		const p: TextBlock = { type: 'p', ...align, runs: [{ text: '' }] };
		return { blocks: blocks.map((x, i) => (i === pos.block ? p : x)), pos };
	}
	const left = withRuns(b, sliceRuns(b.runs, 0, pos.offset));
	const rightRuns = sliceRuns(b.runs, pos.offset, Infinity);
	let right: TextBlock;
	if (b.type === 'li') right = { type: 'li', list: b.list, indent: b.indent, ...align, runs: rightRuns };
	else if (b.type === 'h' && pos.offset >= len) right = { type: 'p', ...align, runs: rightRuns };
	else right = withRuns(b, rightRuns);
	const out = [...blocks.slice(0, pos.block), left, right, ...blocks.slice(pos.block + 1)];
	return { blocks: normalize(out), pos: { block: pos.block + 1, offset: 0 } };
}

/** Backspace. */
export function deleteBackward(blocks: TextBlock[], pos: Pos): { blocks: TextBlock[]; pos: Pos } {
	const b = blocks[pos.block];
	if (!b) return { blocks, pos };
	if (pos.offset > 0) {
		const text = blockText(b);
		const code = text.charCodeAt(pos.offset - 1);
		const pair = code >= 0xdc00 && code <= 0xdfff && pos.offset >= 2;
		const from = pos.offset - (pair ? 2 : 1);
		const out = blocks.map((x, i) =>
			i === pos.block ? withRuns(x, mapRuns(x.runs, from, pos.offset, () => [])) : x,
		);
		return { blocks: normalize(out), pos: { block: pos.block, offset: from } };
	}
	if (b.type !== 'p') {
		const p: TextBlock = { type: 'p', ...(b.align ? { align: b.align } : {}), runs: b.runs };
		return { blocks: blocks.map((x, i) => (i === pos.block ? p : x)), pos };
	}
	const prev = blocks[pos.block - 1];
	if (!prev) return { blocks, pos };
	const merged = withRuns(prev, [...prev.runs, ...b.runs]);
	const out = [...blocks.slice(0, pos.block - 1), merged, ...blocks.slice(pos.block + 1)];
	return {
		blocks: normalize(out),
		pos: { block: pos.block - 1, offset: runsLength(prev.runs) },
	};
}

const RTL_CHAR = new RegExp('[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFF]');
const LTR_CHAR = /\p{L}/u;

/** Right-to-left text: its first strong letter is Hebrew, Arabic and so on (like `dir="auto"`). */
export function isRtlBlock(text: string): boolean {
	for (const ch of text) {
		if (RTL_CHAR.test(ch)) return true;
		if (LTR_CHAR.test(ch)) return false;
	}
	return false;
}

/** The alignment a block shows: its own, or the start of its text direction. */
export function effectiveAlign(align: Align | undefined, rtl: boolean): Align {
	return align ?? (rtl ? 'right' : 'left');
}

/** Delete (forward). At the end of a block the next block's text joins it; this block keeps its type. */
export function deleteForward(blocks: TextBlock[], pos: Pos): { blocks: TextBlock[]; pos: Pos } {
	const b = blocks[pos.block];
	if (!b) return { blocks, pos };
	const text = blockText(b);
	if (pos.offset < text.length) {
		const code = text.charCodeAt(pos.offset);
		const pair = code >= 0xd800 && code <= 0xdbff && pos.offset + 1 < text.length;
		const to = pos.offset + (pair ? 2 : 1);
		const out = blocks.map((x, i) => (i === pos.block ? withRuns(x, mapRuns(x.runs, pos.offset, to, () => [])) : x));
		return { blocks: normalize(out), pos };
	}
	const next = blocks[pos.block + 1];
	if (!next) return { blocks, pos };
	const merged = withRuns(b, [...b.runs, ...next.runs]);
	const out = [...blocks.slice(0, pos.block), merged, ...blocks.slice(pos.block + 2)];
	return { blocks: normalize(out), pos };
}

export function isEmpty(blocks: TextBlock[]): boolean {
	return blocks.every((b) => blockText(b) === '');
}

/**
 * Number of each `number` item, or null. Numbering counts consecutive items at
 * the same indent; deeper items do not interrupt it, anything shallower or of
 * another kind does.
 */
export function listNumbers(blocks: TextBlock[]): (number | null)[] {
	const counters = [0, 0, 0];
	return blocks.map((b) => {
		if (b.type !== 'li') {
			counters.fill(0);
			return null;
		}
		for (let i = b.indent + 1; i < 3; i++) counters[i] = 0;
		if (b.list !== 'number') {
			counters[b.indent] = 0;
			return null;
		}
		counters[b.indent] = (counters[b.indent] ?? 0) + 1;
		return counters[b.indent]!;
	});
}

/** Paragraph type as the formatting bar names it. */
export type BlockKind = 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'number' | 'check';

export interface BlockInfo {
	/** 'mixed' when the range spans blocks of different kinds. */
	kind: BlockKind | 'mixed';
	/** undefined = start of the text direction; 'mixed' as above. */
	align: Align | undefined | 'mixed';
	/** The first block is right-to-left (its default alignment is right). */
	rtl?: boolean;
}

export function blockKind(b: TextBlock): BlockKind {
	if (b.type === 'h') return `h${b.level}`;
	if (b.type === 'li') return b.list;
	return 'p';
}

/** Paragraph type and alignment of the blocks a range touches. */
export function blockInfo(blocks: TextBlock[], range: Range): BlockInfo {
	const { start, end } = orderRange(range);
	const touched = blocks.slice(start.block, end.block + 1);
	const first = touched[0];
	if (!first) return { kind: 'p', align: undefined };
	const kind = blockKind(first);
	return {
		kind: touched.every((b) => blockKind(b) === kind) ? kind : 'mixed',
		align: touched.every((b) => b.align === first.align) ? first.align : 'mixed',
		rtl: isRtlBlock(blockText(first)),
	};
}
