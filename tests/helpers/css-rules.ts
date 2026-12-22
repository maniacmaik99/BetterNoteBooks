/** Just enough CSS parsing for tests that reason about the plugin's own stylesheet. */

export interface CssRule {
	selector: string;
	decls: Map<string, string>;
}

/** Innermost `selector { declarations }` blocks, at any @media / @container depth. */
export function parseRules(css: string): CssRule[] {
	const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const out: CssRule[] = [];
	const re = /([^{}]+)\{([^{}]*)\}/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(clean))) {
		const selector = m[1]!.trim();
		if (selector.startsWith('@')) continue;
		const decls = new Map<string, string>();
		for (const d of m[2]!.split(';')) {
			const i = d.indexOf(':');
			if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim());
		}
		out.push({ selector, decls });
	}
	return out;
}

/** Splits a selector list at top-level commas. */
export function splitSelectors(list: string): string[] {
	const parts: string[] = [];
	let depth = 0, cur = '';
	for (const ch of list) {
		if (ch === '(') depth++;
		if (ch === ')') depth--;
		if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
	}
	if (cur.trim()) parts.push(cur.trim());
	return parts;
}

export type Specificity = [number, number, number];

const add = (a: Specificity, b: Specificity): Specificity => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const compare = (a: Specificity, b: Specificity): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Selectors Level 4 specificity of one complex selector (:is/:not/:has take their heaviest argument, :where counts 0). */
export function specificity(sel: string): Specificity {
	let s: Specificity = [0, 0, 0];
	let i = 0;
	while (i < sel.length) {
		const ch = sel[i]!;
		if (ch === '#') { s = add(s, [1, 0, 0]); i = skipIdent(sel, i + 1); continue; }
		if (ch === '.') { s = add(s, [0, 1, 0]); i = skipIdent(sel, i + 1); continue; }
		if (ch === '[') { s = add(s, [0, 1, 0]); i = sel.indexOf(']', i) + 1; continue; }
		if (ch === ':') {
			if (sel[i + 1] === ':') { s = add(s, [0, 0, 1]); i = skipIdent(sel, i + 2); continue; }
			const end = skipIdent(sel, i + 1);
			const name = sel.slice(i + 1, end);
			if (sel[end] === '(') {
				const close = matchParen(sel, end);
				const inner = sel.slice(end + 1, close);
				if (name === 'where') { /* 0 */ }
				else if (name === 'is' || name === 'not' || name === 'has' || name === 'matches') {
					const heaviest = splitSelectors(inner).map(specificity).sort(compare).pop() ?? [0, 0, 0];
					s = add(s, heaviest);
				} else s = add(s, [0, 1, 0]);
				i = close + 1;
			} else { s = add(s, [0, 1, 0]); i = end; }
			continue;
		}
		if (/[a-zA-Z]/.test(ch)) { s = add(s, [0, 0, 1]); i = skipIdent(sel, i); continue; }
		i++; // combinators, *, whitespace
	}
	return s;
}

function skipIdent(s: string, i: number): number {
	while (i < s.length && /[\w-]/.test(s[i]!)) i++;
	return i;
}

function matchParen(s: string, open: number): number {
	let depth = 0;
	for (let i = open; i < s.length; i++) {
		if (s[i] === '(') depth++;
		if (s[i] === ')' && --depth === 0) return i;
	}
	return s.length;
}
