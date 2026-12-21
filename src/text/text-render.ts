import { PageText } from '../types';
import { calloutOf, calloutTitle } from './callouts';
import { Layout, Measure } from './text-layout';
import { boxLayout } from './layout-cache';
import { CALLOUT_BAR_WIDTH, CHECKBOX_RADIUS, CHECKBOX_SIDE, CHECKBOX_TOP, LINE_HEIGHT } from './text-metrics';

interface Bounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

/**
 * Text width and font metrics from the canvas. The font is set on every
 * call: drawing and save/restore change it in between. Layouts are cached,
 * so this runs rarely.
 */
export function canvasMeasure(ctx: CanvasRenderingContext2D): Measure {
	const measure: Measure = (text, font) => {
		ctx.font = font;
		return ctx.measureText(text).width;
	};
	measure.metrics = (font) => {
		ctx.font = font;
		const m = ctx.measureText('');
		const ascent = m.fontBoundingBoxAscent;
		const descent = m.fontBoundingBoxDescent;
		return typeof ascent === 'number' && typeof descent === 'number' ? { ascent, descent } : null;
	};
	return measure;
}

/** Obsidian's text font (`--font-text`), or `sans-serif` outside Obsidian. */
export function defaultFontStack(): string {
	if (typeof activeDocument === 'undefined' || !activeDocument.body) return 'sans-serif';
	const value = activeDocument.defaultView?.getComputedStyle(activeDocument.body).getPropertyValue('--font-text').trim();
	return value || 'sans-serif';
}

/** Page-space bounding box of a box, rotation included. */
export function textBoxBounds(box: PageText, layout: Layout): Bounds {
	const rot = box.rotation ?? 0;
	const w = layout.width;
	const h = layout.height;
	if (!rot) return { minX: box.x, minY: box.y, maxX: box.x + w, maxY: box.y + h };
	const cos = Math.abs(Math.cos(rot));
	const sin = Math.abs(Math.sin(rot));
	const hw = (w * cos + h * sin) / 2;
	const hh = (w * sin + h * cos) / 2;
	const cx = box.x + w / 2;
	const cy = box.y + h / 2;
	return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
	const radius = Math.max(0, Math.min(r, w / 2, h / 2));
	ctx.beginPath();
	ctx.moveTo(x + radius, y);
	ctx.arcTo(x + w, y, x + w, y + h, radius);
	ctx.arcTo(x + w, y + h, x, y + h, radius);
	ctx.arcTo(x, y + h, x, y, radius);
	ctx.arcTo(x, y, x + w, y, radius);
	ctx.closePath();
}

function fontPx(font: string): number {
	return Number(/([\d.]+)px/.exec(font)?.[1] ?? 16);
}

function line(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, color: string, width: number): void {
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	ctx.beginPath();
	ctx.moveTo(x1, y);
	ctx.lineTo(x2, y);
	ctx.stroke();
}

/** The title, cut short with "…" when it is wider than `max` (the font is set). */
function fitTitle(ctx: CanvasRenderingContext2D, title: string, max: number): string {
	if (ctx.measureText(title).width <= max) return title;
	const chars = Array.from(title);
	let lo = 0;
	let hi = chars.length;
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (ctx.measureText(`${chars.slice(0, mid).join('')}…`).width <= max) lo = mid;
		else hi = mid - 1;
	}
	return `${chars.slice(0, lo).join('')}…`;
}

/** A callout's accent bar (inside the border, clipped to the corners), icon and title. */
function drawCallout(ctx: CanvasRenderingContext2D, box: PageText, layout: Layout): void {
	const c = calloutOf(box.style);
	const h = layout.header;
	if (!c || !h) return;
	const { width, height } = layout;
	const bw = Math.max(0, box.style.borderWidth);
	ctx.save();
	roundedRect(ctx, bw, bw, width - 2 * bw, height - 2 * bw, Math.max(0, box.style.radius - bw));
	ctx.clip();
	ctx.fillStyle = c.color;
	ctx.fillRect(h.rtl ? width - bw - CALLOUT_BAR_WIDTH : bw, bw, CALLOUT_BAR_WIDTH, height - 2 * bw);
	ctx.restore();

	// Lucide icon: 24×24 viewBox, stroke width 2, round caps and joins
	ctx.save();
	ctx.translate(h.iconX, h.top + (h.height - h.size) / 2);
	ctx.scale(h.size / 24, h.size / 24);
	ctx.strokeStyle = c.color;
	ctx.lineWidth = 2;
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.stroke(new Path2D(c.icon));
	ctx.restore();

	ctx.font = h.font;
	ctx.fillStyle = c.color;
	ctx.direction = h.rtl ? 'rtl' : 'ltr';
	ctx.textAlign = h.rtl ? 'right' : 'left';
	ctx.fillText(fitTitle(ctx, calloutTitle(box.style), h.titleWidth), h.titleX, h.baseline);
	ctx.textAlign = 'left';
	ctx.direction = 'ltr';
}

/**
 * The vertical span of a page area in the box's own (unrotated) coordinates,
 * from the box's top; lines outside it need not be drawn.
 */
export function localSpan(box: PageText, layout: Layout, area: Bounds): { top: number; bottom: number } {
	const rot = box.rotation ?? 0;
	if (!rot) return { top: area.minY - box.y, bottom: area.maxY - box.y };
	const cx = box.x + layout.width / 2;
	const cy = box.y + layout.height / 2;
	const c = Math.cos(-rot);
	const s = Math.sin(-rot);
	let top = Infinity;
	let bottom = -Infinity;
	for (const [x, y] of [
		[area.minX, area.minY],
		[area.maxX, area.minY],
		[area.minX, area.maxY],
		[area.maxX, area.maxY],
	] as const) {
		const ly = (x - cx) * s + (y - cy) * c + layout.height / 2;
		top = Math.min(top, ly);
		bottom = Math.max(bottom, ly);
	}
	return { top, bottom };
}

/**
 * Draws one box: background, border, runs and list markers, turned about its
 * centre. With `span` (box coordinates, see localSpan) only the lines and
 * markers inside it are drawn.
 */
export function drawTextBox(
	ctx: CanvasRenderingContext2D,
	box: PageText,
	layout: Layout,
	span?: { top: number; bottom: number },
): void {
	ctx.save();
	try {
		paintBox(ctx, box, layout, span);
	} finally {
		ctx.restore();
	}
}

function paintBox(ctx: CanvasRenderingContext2D, box: PageText, layout: Layout, span?: { top: number; bottom: number }): void {
	const { width, height } = layout;
	const style = box.style;
	if (box.rotation) {
		ctx.translate(box.x + width / 2, box.y + height / 2);
		ctx.rotate(box.rotation);
		ctx.translate(-width / 2, -height / 2);
	} else {
		ctx.translate(box.x, box.y);
	}
	ctx.globalCompositeOperation = 'source-over';
	ctx.setLineDash([]);
	ctx.lineCap = 'butt';

	if (style.background && style.backgroundOpacity > 0) {
		ctx.globalAlpha = style.backgroundOpacity;
		ctx.fillStyle = style.background;
		roundedRect(ctx, 0, 0, width, height, style.radius);
		ctx.fill();
	}
	ctx.globalAlpha = 1;
	if (style.borderColor && style.borderWidth > 0) {
		const bw = style.borderWidth;
		ctx.strokeStyle = style.borderColor;
		ctx.lineWidth = bw;
		roundedRect(ctx, bw / 2, bw / 2, width - bw, height - bw, Math.max(0, style.radius - bw / 2));
		ctx.stroke();
	}

	drawCallout(ctx, box, layout);

	const ox = layout.contentX;
	const oy = layout.contentY;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'alphabetic';
	const outside = (top: number, bottom: number) => !!span && (bottom < span.top || top > span.bottom);
	for (const ln of layout.lines) {
		if (outside(oy + ln.y, oy + ln.y + ln.height)) continue;
		ctx.direction = ln.rtl ? 'rtl' : 'ltr';
		const baseline = oy + ln.baseline;
		for (const r of ln.runs) {
			const x = ox + r.x;
			if (r.run.highlight) {
				// The font's ascent to descent, as a CSS background on the span
				ctx.fillStyle = r.run.highlight;
				ctx.fillRect(x, baseline - r.ascent, r.width, r.ascent + r.descent);
			}
			const color = r.run.color ?? box.color;
			ctx.font = r.font;
			ctx.fillStyle = color;
			ctx.fillText(r.text, x, baseline);
			if (r.run.underline || r.run.strike) {
				const size = fontPx(r.font);
				const thickness = Math.max(0.5, size / 16);
				if (r.run.underline) line(ctx, x, x + r.width, baseline + size * 0.12, color, thickness);
				if (r.run.strike) line(ctx, x, x + r.width, baseline - size * 0.3, color, thickness);
			}
		}
	}

	ctx.direction = 'ltr';
	for (const m of layout.markers) {
		const x = ox + m.x;
		const baseline = oy + m.baseline;
		if (outside(oy + m.top, oy + m.top + LINE_HEIGHT * m.size)) continue;
		ctx.fillStyle = box.color;
		ctx.strokeStyle = box.color;
		if (m.kind === 'check') {
			const side = m.size * CHECKBOX_SIDE;
			const top = oy + m.top + m.size * CHECKBOX_TOP;
			ctx.lineWidth = Math.max(1, m.size / 14);
			roundedRect(ctx, x, top, side, side, side * CHECKBOX_RADIUS);
			ctx.stroke();
			if (m.checked) {
				ctx.lineCap = 'round';
				ctx.lineJoin = 'round';
				ctx.beginPath();
				ctx.moveTo(x + side * 0.22, top + side * 0.52);
				ctx.lineTo(x + side * 0.42, top + side * 0.74);
				ctx.lineTo(x + side * 0.8, top + side * 0.28);
				ctx.stroke();
				ctx.lineCap = 'butt';
			}
		} else {
			ctx.font = m.font;
			ctx.fillText(m.kind === 'number' ? (m.label ?? '1.') : '•', x, baseline);
		}
	}
}

/**
 * Draws the boxes of one layer in array order. `skipId` is the box being
 * edited (the editor shows it instead); `area` leaves out boxes outside it.
 */
export function drawTextLayer(
	ctx: CanvasRenderingContext2D,
	texts: PageText[],
	layer: 'behind' | 'front',
	measure: Measure,
	defaultStack: string,
	skipId?: string,
	area?: Bounds,
): void {
	const front = layer === 'front';
	for (const box of texts) {
		if ((box.layer === 'front') !== front || box.id === skipId) continue;
		// One broken box (a crafted or damaged file) must not stop the page from drawing
		try {
			const layout = boxLayout(box, measure, defaultStack);
			if (area) {
				const b = textBoxBounds(box, layout);
				if (b.maxX < area.minX || b.minX > area.maxX || b.maxY < area.minY || b.minY > area.maxY) continue;
			}
			drawTextBox(ctx, box, layout, area && localSpan(box, layout, area));
		} catch (err) {
			console.error('BetterNoteBooks: a text box could not be drawn', err);
		}
	}
}
