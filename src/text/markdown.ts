import { TextBlock, TextRun } from '../types';
import { Mark, Pos, blockText, listNumbers, mapRuns, normalize, sliceRuns } from './text-model';

function indentOf(spaces: string): 0 | 1 | 2 {
	return Math.min(2, Math.floor(spaces.length / 2)) as 0 | 1 | 2;
}

/** `\*` and `\\` stand for a literal `*` and `\` (written by toMarkdown). */
function isEscape(s: string, i: number): boolean {
	return s[i] === '\\' && (s[i + 1] === '*' || s[i + 1] === '\\');
}

/** Index of `marker` from `from`, skipping escaped characters; -1 if none. */
function findClose(s: string, from: number, marker: string): number {
	for (let i = from; i < s.length; i++) {
		if (isEscape(s, i)) i++;
		else if (s.startsWith(marker, i)) return i;
	}
	return -1;
}

/** Closing index of a single `*` marker, or -1. */
function findItalicClose(s: string, from: number): number {
	let inBold = false;
	for (let i = from; i < s.length; i++) {
		if (isEscape(s, i)) {
			i++;
			continue;
		}
		if (s[i] !== '*') continue;
		// "*a***b**": the first star ends the italic text, the other two begin bold text
		const endsHere = !inBold && s[i + 2] === '*' && !/\s/.test(s[i - 1] ?? ' ');
		if (s[i + 1] === '*' && !endsHere) {
			inBold = !inBold;
			i++;
			continue;
		}
		return /\s/.test(s[i - 1] ?? ' ') ? -1 : i;
	}
	return -1;
}

function parseInline(s: string, base: Mark = {}): TextRun[] {
	const runs: TextRun[] = [];
	let literal = '';
	const flush = () => {
		if (literal) runs.push({ text: literal, ...base });
		literal = '';
	};
	let i = 0;
	while (i < s.length) {
		if (isEscape(s, i)) {
			literal += s[i + 1];
			i += 2;
			continue;
		}
		if (s[i] === '*') {
			const marker = s.startsWith('***', i) ? '***' : s.startsWith('**', i) ? '**' : '*';
			const next = s[i + marker.length] ?? ' ';
			let close = -1;
			if (!/[\s*]/.test(next)) {
				close = marker === '*' ? findItalicClose(s, i + 1) : findClose(s, i + marker.length, marker);
				if (close >= 0 && /\s/.test(s[close - 1] ?? ' ')) close = -1;
			}
			if (close > i + marker.length - 1 && close >= 0) {
				flush();
				const mark: Mark = { ...base };
				if (marker !== '*') mark.bold = true;
				if (marker !== '**') mark.italic = true;
				runs.push(...parseInline(s.slice(i + marker.length, close), mark));
				i = close + marker.length;
				continue;
			}
			literal += marker;
			i += marker.length;
			continue;
		}
		literal += s[i];
		i++;
	}
	flush();
	return runs.length > 0 ? runs : [{ text: '' }];
}

function parseLine(line: string): TextBlock {
	const l = line.replace(/\t/g, '  ').replace(/\r$/, '');
	let m = /^(#{1,3}) (.*)$/.exec(l);
	if (m) return { type: 'h', level: m[1]!.length as 1 | 2 | 3, runs: parseInline(m[2]!) };
	m = /^( *)[-*+] \[( |x|X)\] (.*)$/.exec(l);
	if (m) {
		return {
			type: 'li',
			list: 'check',
			indent: indentOf(m[1]!),
			checked: m[2] !== ' ',
			runs: parseInline(m[3]!),
		};
	}
	m = /^( *)[-*+] (.*)$/.exec(l);
	if (m) return { type: 'li', list: 'bullet', indent: indentOf(m[1]!), runs: parseInline(m[2]!) };
	m = /^( *)\d+[.)] (.*)$/.exec(l);
	if (m) return { type: 'li', list: 'number', indent: indentOf(m[1]!), runs: parseInline(m[2]!) };
	return { type: 'p', runs: parseInline(l) };
}

export function fromMarkdown(md: string): TextBlock[] {
	return normalize(md.split('\n').map(parseLine));
}

function runToMarkdown(r: TextRun): string {
	// A literal `*` or `\` must not read back as a marker
	const text = r.text.replace(/[\\*]/g, '\\$&');
	const marker = (r.bold ? '**' : '') + (r.italic ? '*' : '');
	if (!marker) return text;
	const inner = text.trim();
	if (inner === '') return text;
	const lead = text.length - text.trimStart().length;
	const close = marker.split('').reverse().join('');
	return `${text.slice(0, lead)}${marker}${inner}${close}${text.slice(lead + inner.length)}`;
}

export function toMarkdown(blocks: TextBlock[]): string {
	const numbers = listNumbers(blocks);
	return blocks
		.map((b, i) => {
			const text = b.runs.map(runToMarkdown).join('');
			if (b.type === 'h') return `${'#'.repeat(b.level)} ${text}`;
			if (b.type === 'p') return text;
			const pad = '  '.repeat(b.indent);
			if (b.list === 'bullet') return `${pad}- ${text}`;
			if (b.list === 'check') return `${pad}- [${b.checked ? 'x' : ' '}] ${text}`;
			return `${pad}${numbers[i] ?? 1}. ${text}`;
		})
		.join('\n');
}

function replaceBlock(blocks: TextBlock[], at: number, b: TextBlock): TextBlock[] {
	return blocks.map((x, i) => (i === at ? b : x));
}

/** Line-start shortcut: removes the marker and changes the block type. */
function lineStartShortcut(
	blocks: TextBlock[],
	pos: Pos,
	b: TextBlock,
	before: string,
): { blocks: TextBlock[]; pos: Pos } | null {
	let changed: TextBlock | null = null;
	const align = b.align ? { align: b.align } : {};
	const runs = normalize([{ ...b, runs: sliceRuns(b.runs, pos.offset, Infinity) }])[0]!.runs;
	if (b.type === 'p') {
		const h = /^(#{1,3}) $/.exec(before);
		if (h) changed = { type: 'h', level: h[1]!.length as 1 | 2 | 3, ...align, runs };
		else if (before === '- ' || before === '* ') {
			changed = { type: 'li', list: 'bullet', indent: 0, ...align, runs };
		} else if (before === '- [ ] ' || before === '* [ ] ') {
			changed = { type: 'li', list: 'check', indent: 0, checked: false, ...align, runs };
		} else if (/^\d+\. $/.test(before)) {
			changed = { type: 'li', list: 'number', indent: 0, ...align, runs };
		}
	} else if (b.type === 'li' && b.list === 'bullet' && /^\[( |x)\] $/.test(before)) {
		// "- " already made a bullet; "[ ] " typed after it makes it a checkbox.
		changed = { ...b, list: 'check', checked: before[1] === 'x', runs };
	}
	if (!changed) return null;
	return { blocks: replaceBlock(blocks, pos.block, changed), pos: { block: pos.block, offset: 0 } };
}

const BOLD_END = /\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/;
// The opening `*` follows a non-word character or the line start: "2*3*4" stays as typed
const ITALIC_END = /(^|[^\p{L}\p{N}_*])\*([^*\s](?:[^*]*[^*\s])?)\*$/u;

export interface ShortcutResult {
	blocks: TextBlock[];
	pos: Pos;
	/**
	 * Inline shortcuts only: the marks for text typed next, as they were
	 * before the shortcut (a key with `undefined` = off). Without it the
	 * caret would continue the newly marked text ("**fett** und" stays bold).
	 */
	marks?: Mark;
}

/**
 * Called after typing. Detects the Markdown shortcuts at the caret and
 * returns the changed blocks and caret, or null if nothing applies.
 */
export function applyShortcuts(blocks: TextBlock[], pos: Pos): ShortcutResult | null {
	const b = blocks[pos.block];
	if (!b) return null;
	const before = blockText(b).slice(0, pos.offset);
	const lineStart = lineStartShortcut(blocks, pos, b, before);
	if (lineStart) return lineStart;

	let markLen: number;
	let inner: string;
	let start: number;
	let mark: Mark;
	const bold = BOLD_END.exec(before);
	if (bold) {
		markLen = 2;
		inner = bold[1]!;
		start = bold.index;
		mark = { bold: true };
	} else {
		const italic = ITALIC_END.exec(before);
		if (!italic) return null;
		markLen = 1;
		inner = italic[2]!;
		start = italic.index + italic[1]!.length;
		mark = { italic: true };
	}
	const runs = mapRuns(b.runs, start, pos.offset, (mid) =>
		sliceRuns(mid, markLen, markLen + inner.length).map((r) => ({ ...r, ...mark })),
	);
	const out = replaceBlock(blocks, pos.block, { ...b, runs });
	// The closing marker was typed with the marks in effect before the shortcut
	const closing = sliceRuns(b.runs, pos.offset - 1, pos.offset)[0];
	const marks: Mark = {};
	for (const key of Object.keys(mark) as (keyof Mark)[]) {
		(marks as Record<string, unknown>)[key] = closing?.[key];
	}
	return {
		blocks: normalize(out),
		pos: { block: pos.block, offset: start + inner.length },
		marks,
	};
}
