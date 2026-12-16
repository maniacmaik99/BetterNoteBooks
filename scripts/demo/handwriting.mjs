// Turns text into pen strokes, using a single-line handwriting font
// (EMS Readability by Windell Oskay, SIL Open Font License, shipped in the
// `hersheytext` package). Only the resulting images are published.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const FONT_FILE = join(dirname(require.resolve('hersheytext/package.json')), 'svg_fonts/EMSReadability.svg');

function parseFont() {
	const svg = readFileSync(FONT_FILE, 'utf8');
	const glyphs = new Map();
	const defaultAdv = Number(/<font [^>]*horiz-adv-x="([\d.]+)"/.exec(svg)?.[1] ?? 378);
	for (const m of svg.matchAll(/<glyph ([^>]*)\/>/g)) {
		const attrs = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
		if (attrs.unicode === undefined) continue;
		const ch = attrs.unicode.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace('&amp;', '&').replace('&quot;', '"').replace('&lt;', '<').replace('&gt;', '>').replace('&apos;', "'");
		glyphs.set(ch, { adv: Number(attrs['horiz-adv-x'] ?? defaultAdv), paths: parsePath(attrs.d ?? '') });
	}
	return glyphs;
}

/** M/L/C path → polylines (font units, y up). */
function parsePath(d) {
	const tokens = d.match(/[MLC]|-?[\d.]+(?:e-?\d+)?/g) ?? [];
	const out = [];
	let cur = null;
	let cmd = 'M';
	let i = 0;
	const num = () => Number(tokens[i++]);
	while (i < tokens.length) {
		if (/[MLC]/.test(tokens[i])) cmd = tokens[i++];
		if (cmd === 'M') {
			cur = [{ x: num(), y: num() }];
			out.push(cur);
			cmd = 'L';
		} else if (cmd === 'L') {
			cur.push({ x: num(), y: num() });
		} else if (cmd === 'C') {
			const p0 = cur[cur.length - 1];
			const [x1, y1, x2, y2, x, y] = [num(), num(), num(), num(), num(), num()];
			for (let k = 1; k <= 8; k++) {
				const t = k / 8;
				const u = 1 - t;
				cur.push({
					x: u * u * u * p0.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
					y: u * u * u * p0.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
				});
			}
		}
	}
	return out.filter((p) => p.length > 1);
}

let font = null;

/** Small seeded random numbers, so every recording looks the same. */
function rng(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

/**
 * Lays out text as strokes in page px. Returns strokes of {x, y, pressure};
 * `y` is the baseline, `size` the em size in px.
 */
export function textToStrokes(text, { x, y, size = 28, slant = 0.12, seed = 1, step = 2.2 } = {}) {
	font ??= parseFont();
	const rand = rng(seed);
	const scale = size / 1000;
	const strokes = [];
	let pen = x;
	let drift = 0;
	for (const ch of text) {
		const g = font.get(ch) ?? font.get('?');
		if (!g) continue;
		// A hand is not a printer: slight changes in size and baseline per letter
		const k = scale * (0.96 + rand() * 0.08);
		drift += (rand() - 0.5) * 0.6;
		drift *= 0.85;
		for (const poly of g.paths) {
			const pts = poly.map((p) => {
				const px = pen + p.x * k;
				const py = y + drift - p.y * k;
				return { x: px + (y - py) * slant, y: py };
			});
			strokes.push(withPressure(densify(pts, step)));
		}
		pen += g.adv * k;
	}
	return strokes;
}

function densify(pts, step) {
	const out = [pts[0]];
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1];
		const b = pts[i];
		const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
		for (let j = 1; j <= n; j++) out.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n });
	}
	return out;
}

/** Pen pressure: lighter at the ends of a stroke, a little wave in between. */
function withPressure(pts) {
	const n = pts.length;
	return pts.map((p, i) => {
		const t = n > 1 ? i / (n - 1) : 0.5;
		const taper = Math.min(1, t * 6, (1 - t) * 6);
		return { ...p, pressure: 0.25 + 0.4 * taper + 0.08 * Math.sin(i / 7) };
	});
}

/** Width of a text in px at a size, for centring and layout. */
export function textWidth(text, size = 28) {
	font ??= parseFont();
	let w = 0;
	for (const ch of text) w += (font.get(ch) ?? font.get('?'))?.adv ?? 0;
	return (w * size) / 1000;
}
