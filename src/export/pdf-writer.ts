import type { DrawContext } from '../engine/stroke-renderer';

/**
 * Small PDF writer for notebook pages. Strokes stay vectors, so exports are
 * sharp at any zoom and small. PdfPage implements the canvas calls the stroke
 * renderer uses; page coordinates are CSS pixels (96 dpi, y pointing down).
 */

const PT_PER_PX = 0.75;

export interface PdfImage {
	width: number;
	height: number;
	/** Empty when `rgb` is set. */
	jpeg: Uint8Array;
	/** Lossless pixels, three bytes per pixel, stored Flate-compressed instead of the JPEG. */
	rgb?: Uint8Array;
	/** One opacity byte per pixel; left out for opaque images. */
	alpha?: Uint8Array;
	/** `rgb` and `alpha` are zlib-compressed already (see packLossless): written as they are. */
	flate?: boolean;
}

/** Canvas RGBA pixels as three colour bytes and one opacity byte per pixel (not premultiplied). */
export function splitRgba(data: ArrayLike<number>, width: number, height: number): { rgb: Uint8Array; alpha: Uint8Array } {
	const n = width * height;
	const rgb = new Uint8Array(n * 3);
	const alpha = new Uint8Array(n);
	for (let i = 0; i < n; i++) {
		rgb[i * 3] = data[i * 4]!;
		rgb[i * 3 + 1] = data[i * 4 + 1]!;
		rgb[i * 3 + 2] = data[i * 4 + 2]!;
		alpha[i] = data[i * 4 + 3]!;
	}
	return { rgb, alpha };
}

/**
 * A lossless picture, compressed at once so a long export never holds the
 * raw pixels of every page. Without CompressionStream the bytes stay raw
 * (the PDF is just larger) and build() writes them uncompressed.
 */
export async function packLossless(width: number, height: number, rgb: Uint8Array, alpha?: Uint8Array): Promise<PdfImage> {
	const packedRgb = await deflate(rgb);
	const packedAlpha = alpha ? await deflate(alpha) : null;
	if (packedRgb && (!alpha || packedAlpha)) {
		return { width, height, jpeg: new Uint8Array(0), rgb: packedRgb, alpha: packedAlpha ?? undefined, flate: true };
	}
	return { width, height, jpeg: new Uint8Array(0), rgb, alpha };
}

interface DrawState {
	lineCap: CanvasLineCap;
	lineJoin: CanvasLineJoin;
	lineWidth: number;
	lineDashOffset: number;
	strokeStyle: string | CanvasGradient | CanvasPattern;
	fillStyle: string | CanvasGradient | CanvasPattern;
	globalAlpha: number;
	globalCompositeOperation: GlobalCompositeOperation;
	dash: number[];
}

/** Compact number without exponent notation (PDF does not know `1e-7`). */
function num(v: number): string {
	if (!Number.isFinite(v)) return '0';
	// toFixed itself writes an exponent from 1e21 on
	const s = Math.max(-1e12, Math.min(1e12, v)).toFixed(3).replace(/\.?0+$/, '');
	return s === '-0' || s === '' ? '0' : s;
}

/** `#rgb`, `#rrggbb` or `rgb(…)` as PDF colour components; black if unknown. */
export function pdfColor(color: unknown): string {
	let rgb = [0, 0, 0];
	if (typeof color === 'string') {
		const hex = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
		const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color.trim());
		if (hex && hex.length >= 6) rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
		else if (hex) rgb = [0, 1, 2].map((i) => parseInt(hex.charAt(i).repeat(2), 16));
		else if (fn) rgb = [1, 2, 3].map((i) => Math.min(255, Number(fn[i])));
	}
	return rgb.map((c) => num(c / 255)).join(' ');
}

export class PdfPage implements DrawContext {
	lineCap: CanvasLineCap = 'butt';
	lineJoin: CanvasLineJoin = 'miter';
	lineWidth = 1;
	lineDashOffset = 0;
	strokeStyle: string | CanvasGradient | CanvasPattern = '#000000';
	fillStyle: string | CanvasGradient | CanvasPattern = '#000000';
	globalAlpha = 1;
	globalCompositeOperation: GlobalCompositeOperation = 'source-over';

	private dash: number[] = [];
	private stack: DrawState[] = [];
	private ops: string[] = [];
	private path: string[] = [];
	private current: { x: number; y: number } | null = null;
	/** Graphics states (opacity + blending) used on this page: key -> resource name */
	readonly graphicsStates = new Map<string, string>();
	readonly images = new Set<PdfImage>();

	constructor(
		readonly width: number,
		readonly height: number,
		private readonly imageName: (image: PdfImage) => string,
	) {
		this.ops.push(`${PT_PER_PX} 0 0 -${PT_PER_PX} 0 ${num(height * PT_PER_PX)} cm`);
	}

	get content(): string {
		return this.ops.join('\n');
	}

	save(): void {
		const { lineCap, lineJoin, lineWidth, lineDashOffset, strokeStyle, fillStyle, globalAlpha, globalCompositeOperation, dash } = this;
		this.stack.push({ lineCap, lineJoin, lineWidth, lineDashOffset, strokeStyle, fillStyle, globalAlpha, globalCompositeOperation, dash });
	}

	restore(): void {
		const state = this.stack.pop();
		if (state) Object.assign(this, state);
	}

	setLineDash(segments: Iterable<number>): void {
		this.dash = Array.from(segments);
	}

	beginPath(): void {
		this.path = [];
		this.current = null;
	}

	moveTo(x: number, y: number): void {
		this.path.push(`${num(x)} ${num(y)} m`);
		this.current = { x, y };
	}

	lineTo(x: number, y: number): void {
		if (!this.current) return this.moveTo(x, y);
		this.path.push(`${num(x)} ${num(y)} l`);
		this.current = { x, y };
	}

	quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
		const from = this.current ?? { x: cx, y: cy };
		if (!this.current) this.moveTo(cx, cy);
		// The same curve as a cubic Bézier
		this.curveTo(
			from.x + (2 / 3) * (cx - from.x),
			from.y + (2 / 3) * (cy - from.y),
			x + (2 / 3) * (cx - x),
			y + (2 / 3) * (cy - y),
			x,
			y,
		);
	}

	arc(x: number, y: number, r: number, start: number, end: number, anticlockwise = false): void {
		this.ellipse(x, y, r, r, 0, start, end, anticlockwise);
	}

	ellipse(x: number, y: number, rx: number, ry: number, rotation: number, start: number, end: number, anticlockwise = false): void {
		const full = Math.PI * 2;
		let sweep = end - start;
		if (anticlockwise) sweep = sweep <= -full ? -full : sweep > 0 ? (sweep % full) - full : sweep;
		else sweep = sweep >= full ? full : sweep < 0 ? (sweep % full) + full : sweep;

		const cos = Math.cos(rotation);
		const sin = Math.sin(rotation);
		const map = (ux: number, uy: number) => ({ x: x + ux * rx * cos - uy * ry * sin, y: y + ux * rx * sin + uy * ry * cos });

		const first = map(Math.cos(start), Math.sin(start));
		this.lineTo(first.x, first.y);
		const parts = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
		const step = sweep / parts;
		const k = (4 / 3) * Math.tan(step / 4);
		for (let i = 0; i < parts; i++) {
			const a = start + i * step;
			const b = a + step;
			const c1 = map(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a));
			const c2 = map(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b));
			const p = map(Math.cos(b), Math.sin(b));
			this.curveTo(c1.x, c1.y, c2.x, c2.y, p.x, p.y);
		}
	}

	closePath(): void {
		if (this.path.length > 0) this.path.push('h');
	}

	fill(): void {
		this.paint([`${pdfColor(this.fillStyle)} rg`], 'f');
	}

	stroke(): void {
		const cap = { butt: 0, round: 1, square: 2 }[this.lineCap];
		const join = { miter: 0, round: 1, bevel: 2 }[this.lineJoin];
		this.paint(
			[
				`${pdfColor(this.strokeStyle)} RG`,
				`${num(this.lineWidth)} w ${cap} J ${join} j`,
				`[${this.dash.map(num).join(' ')}] ${num(this.lineDashOffset)} d`,
			],
			'S',
		);
	}

	/** `rotation` turns the image about the centre of its box (clockwise on the page). */
	drawImage(image: PdfImage, x: number, y: number, width: number, height: number, rotation = 0): void {
		this.images.add(image);
		// Images are drawn into a unit square with y pointing up
		const cos = Math.cos(rotation);
		const sin = Math.sin(rotation);
		const cx = x + width / 2;
		const cy = y + height / 2;
		const matrix = rotation
			? [width * cos, width * sin, height * sin, -height * cos, cx - (width / 2) * cos - (height / 2) * sin, cy - (width / 2) * sin + (height / 2) * cos]
			: [width, 0, 0, -height, x, y + height];
		this.ops.push(
			'q',
			this.graphicsState(),
			`${matrix.map(num).join(' ')} cm`,
			`/${this.imageName(image)} Do`,
			'Q',
		);
	}

	private curveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
		this.path.push(`${num(x1)} ${num(y1)} ${num(x2)} ${num(y2)} ${num(x)} ${num(y)} c`);
		this.current = { x, y };
	}

	private paint(setup: string[], operator: string): void {
		if (this.path.length === 0) return;
		this.ops.push('q', this.graphicsState(), ...setup, ...this.path, operator, 'Q');
	}

	private graphicsState(): string {
		const blend = this.globalCompositeOperation === 'multiply' ? 'Multiply' : 'Normal';
		const alpha = num(Math.max(0, Math.min(1, this.globalAlpha)));
		const key = `/CA ${alpha} /ca ${alpha} /BM /${blend}`;
		let name = this.graphicsStates.get(key);
		if (!name) {
			name = `G${this.graphicsStates.size}`;
			this.graphicsStates.set(key, name);
		}
		return `/${name} gs`;
	}
}

export class PdfDocument {
	private pages: PdfPage[] = [];
	private imageNames = new Map<PdfImage, string>();

	constructor(private readonly title: string) {}

	addPage(width: number, height: number): PdfPage {
		const page = new PdfPage(width, height, (image) => {
			let name = this.imageNames.get(image);
			if (!name) {
				name = `I${this.imageNames.size}`;
				this.imageNames.set(image, name);
			}
			return name;
		});
		this.pages.push(page);
		return page;
	}

	async build(): Promise<Uint8Array> {
		const out = new PdfFile();
		const catalog = out.reserve();
		const tree = out.reserve();
		const info = out.reserve();

		const imageIds = new Map<PdfImage, number>();
		for (const image of this.imageNames.keys()) {
			const size = `/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /BitsPerComponent 8`;
			let mask = '';
			// Pixels packed when they were made go in as they are
			const lossless = (id: number, dict: string, data: Uint8Array) =>
				image.flate ? out.stream(id, `${dict} /Filter /FlateDecode`, data) : out.deflated(id, dict, data);
			if (image.alpha) {
				const id = out.reserve();
				await lossless(id, `${size} /ColorSpace /DeviceGray`, image.alpha);
				mask = ` /SMask ${id} 0 R`;
			}
			const id = out.reserve();
			if (image.rgb) await lossless(id, `${size} /ColorSpace /DeviceRGB${mask}`, image.rgb);
			else out.stream(id, `${size} /ColorSpace /DeviceRGB /Filter /DCTDecode${mask}`, image.jpeg);
			imageIds.set(image, id);
		}

		const kids: string[] = [];
		for (const page of this.pages) {
			const content = out.reserve();
			await out.deflated(content, '', ascii(page.content));
			const states = [...page.graphicsStates].map(([dict, name]) => `/${name} << ${dict} >>`).join(' ');
			const images = [...page.images].map((i) => `/${this.imageNames.get(i)} ${imageIds.get(i)} 0 R`).join(' ');
			const id = out.reserve();
			out.object(
				id,
				`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(page.width * PT_PER_PX)} ${num(page.height * PT_PER_PX)}] ` +
					`/Resources << /ExtGState << ${states} >> /XObject << ${images} >> >> /Contents ${content} 0 R ` +
					// Blend in RGB, as on screen
					`/Group << /S /Transparency /CS /DeviceRGB >> >>`,
			);
			kids.push(`${id} 0 R`);
		}

		out.object(tree, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`);
		out.object(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
		out.object(info, `<< /Title ${utf16Hex(this.title)} /Producer (BetterNoteBooks) >>`);
		return out.finish(catalog, info);
	}
}

/** Collects numbered objects and writes the cross-reference table. */
class PdfFile {
	private chunks: Uint8Array[] = [];
	private length = 0;
	private offsets: number[] = [];

	constructor() {
		this.push(ascii('%PDF-1.4\n'));
		// Marks the file as binary for transfer programs
		this.push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
	}

	reserve(): number {
		this.offsets.push(0);
		return this.offsets.length;
	}

	object(id: number, body: string): void {
		this.offsets[id - 1] = this.length;
		this.push(ascii(`${id} 0 obj\n${body}\nendobj\n`));
	}

	stream(id: number, dict: string, data: Uint8Array): void {
		this.offsets[id - 1] = this.length;
		this.push(ascii(`${id} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`));
		this.push(data);
		this.push(ascii('\nendstream\nendobj\n'));
	}

	async deflated(id: number, dict: string, data: Uint8Array): Promise<void> {
		const packed = await deflate(data);
		if (packed) this.stream(id, `${dict} /Filter /FlateDecode`, packed);
		else this.stream(id, dict, data);
	}

	finish(catalog: number, info: number): Uint8Array {
		const start = this.length;
		const size = this.offsets.length + 1;
		const rows = this.offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
		this.push(
			ascii(
				`xref\n0 ${size}\n0000000000 65535 f \n${rows}` +
					`trailer\n<< /Size ${size} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${start}\n%%EOF\n`,
			),
		);
		const result = new Uint8Array(this.length);
		let at = 0;
		for (const chunk of this.chunks) {
			result.set(chunk, at);
			at += chunk.length;
		}
		return result;
	}

	private push(chunk: Uint8Array): void {
		this.chunks.push(chunk);
		this.length += chunk.length;
	}
}

function ascii(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function utf16Hex(text: string): string {
	let hex = 'FEFF';
	for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
	return `<${hex}>`;
}

/** zlib compression with the built-in encoder; null on systems without it (the PDF is just larger). */
async function deflate(data: Uint8Array): Promise<Uint8Array | null> {
	if (typeof CompressionStream === 'undefined') return null;
	const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}
