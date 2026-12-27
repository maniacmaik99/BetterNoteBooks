import { PageText, TextBlock, TextBoxStyle, TextRun } from '../types';
import { calloutOf, cleanCalloutTitle } from './callouts';
import { defaultStyle } from './presets';
import { safeBlock, safeRun } from './text-dom';

/**
 * Checks the text boxes of a loaded page. A crafted or damaged file must not
 * break rendering or blow up the export: invalid boxes are dropped, missing
 * parts get defaults, sizes are kept within limits.
 */

const MIN_SIZE = 1;
const MAX_SIZE = 400;
const MIN_WIDTH = 40;
const MAX_WIDTH = 20000;
const MAX_PADDING = 200;
/** Border width and corner radius are kept within the same range as the padding. */
const MAX_FRAME = 200;
const DEFAULT_COLOR = '#1f2937';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finite(v: unknown): v is number {
	return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v: unknown, min: number, max: number, fallback: number): number {
	return finite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' ? v : undefined;
}

function sanitizeRun(r: unknown): TextRun | null {
	if (!isObj(r)) return null;
	const run: TextRun = { text: str(r.text) ?? '' };
	for (const flag of ['bold', 'italic', 'underline', 'strike'] as const) if (r[flag] === true) run[flag] = true;
	for (const key of ['color', 'highlight', 'font'] as const) {
		const v = str(r[key]);
		if (v) run[key] = v;
	}
	if (finite(r.size) && r.size > 0) run.size = clamp(r.size, MIN_SIZE, MAX_SIZE, 12);
	return safeRun(run);
}

function sanitizeBlock(b: unknown): TextBlock | null {
	if (!isObj(b)) return null;
	const runs = (Array.isArray(b.runs) ? b.runs : []).map(sanitizeRun).filter((r): r is TextRun => r !== null);
	return safeBlock({ ...b, runs } as unknown as TextBlock);
}

function sanitizeStyle(s: unknown): TextBoxStyle {
	const base = defaultStyle();
	if (!isObj(s)) return base;
	const style: TextBoxStyle = {
		radius: clamp(s.radius, 0, MAX_FRAME, base.radius),
		borderWidth: clamp(s.borderWidth, 0, MAX_FRAME, base.borderWidth),
		backgroundOpacity: clamp(s.backgroundOpacity, 0, 1, base.backgroundOpacity),
		padding: clamp(s.padding, 0, MAX_PADDING, base.padding),
	};
	const borderColor = str(s.borderColor);
	if (borderColor) style.borderColor = borderColor;
	const background = str(s.background);
	if (background) style.background = background;
	const preset = str(s.preset);
	if (preset) style.preset = preset;
	const callout = calloutOf(s as unknown as TextBoxStyle);
	if (callout) {
		style.callout = callout.type;
		const title = cleanCalloutTitle(s.calloutTitle);
		if (title.trim()) style.calloutTitle = title;
	}
	return style;
}

/** The box with every field checked, or null when it has no valid id, position or width. */
export function sanitizeText(raw: unknown): PageText | null {
	if (!isObj(raw)) return null;
	const id = str(raw.id);
	if (!id || !finite(raw.x) || !finite(raw.y) || !finite(raw.width)) return null;
	const blocks = (Array.isArray(raw.blocks) ? raw.blocks : []).map(sanitizeBlock).filter((b): b is TextBlock => b !== null);
	const box: PageText = {
		id,
		x: raw.x,
		y: raw.y,
		width: clamp(raw.width, MIN_WIDTH, MAX_WIDTH, MIN_WIDTH),
		blocks: blocks.length ? blocks : [{ type: 'p', runs: [{ text: '' }] }],
		fontFamily: str(raw.fontFamily) ?? 'default',
		fontSize: clamp(raw.fontSize, MIN_SIZE, MAX_SIZE, 12),
		color: str(raw.color) ?? DEFAULT_COLOR,
		style: sanitizeStyle(raw.style),
	};
	if (finite(raw.rotation) && raw.rotation !== 0) box.rotation = raw.rotation;
	if (raw.layer === 'front') box.layer = 'front';
	if (raw.isLocked === true) box.isLocked = true;
	return box;
}

/** The valid boxes of a page's `texts` (anything but an array holds none). */
export function sanitizeTexts(raw: unknown): PageText[] {
	if (!Array.isArray(raw)) return [];
	const ids = new Set<string>();
	return raw.map(sanitizeText).filter((t): t is PageText => {
		if (!t) return false;
		// Boxes are looked up by id: editing one of two twins would change both
		for (let n = 2; ids.has(t.id); n++) t.id = `${t.id.replace(/~\d+$/, '')}~${n}`;
		ids.add(t.id);
		return true;
	});
}
