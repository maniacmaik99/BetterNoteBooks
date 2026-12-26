/**
 * Export and PDF, used the way a person uses them: what is in the exported file and where it
 * goes, which pages, with and without paper lines and tape, PDFs that are imported, written on
 * and exported again, renamed PDFs, and files that are locked, broken, missing or hostile.
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { App, Notice, Platform, Setting, TFile } from 'obsidian';
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFPage, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { chooseExportTarget, ExportTarget, freeName, savesToComputer } from '../src/export/export-target';
import { drawPdfPage, ExportOptions, exportName, exportPages, textRasterScale } from '../src/export/notebook-export';
import { parsePageRange } from '../src/export/page-range';
import { mergeWithOriginals, unreadablePdfs } from '../src/export/pdf-merge';
import { pdfColor, PdfDocument, PdfImage, PdfPage as OutPage, splitRgba } from '../src/export/pdf-writer';
import { importPdf, ImportOptions, importTarget, ImportView, PdfRangeError, runImport } from '../src/pdf/pdf-import';
import { rewritePdfPaths } from '../src/pdf/pdf-references';
import { disposePdfSource, PdfLockedError, PdfMissingError, PdfSource, pdfSourceFor } from '../src/pdf/pdf-source';
import { NotebookStore } from '../src/storage/notebook-store';
import { defaultStyle } from '../src/text/presets';
import { ExportModal } from '../src/ui/export-modal';
import { setLanguage } from '../src/i18n';
import { pdfPageSize } from '../src/utils/geometry';
import type BetterNotebookPlugin from '../src/main';
import { NotebookPage, PAGE_PATTERNS, PageBackground, PageImage, PageText, Stroke, StrokeStyle } from '../src/types';
import { FakeElement } from './helpers/fake-dom';
import { fakeVault } from './helpers/fake-vault';
import { Call, installPath2D, recordingContext } from './helpers/recording-context';
import { file } from './helpers/vault-tree';

installPath2D();
setLanguage('en');
const g = globalThis as unknown as Record<string, unknown>;

// ----------------------------------------------------
// Things on a page
// ----------------------------------------------------

const INK = '#112233';
const INK_PDF = '0.067 0.133 0.2';
const style = (over: Partial<StrokeStyle> = {}): StrokeStyle => ({ color: INK, width: 3, tool: 'pen', smoothing: 0, ...over });
const stroke = (points: [number, number][], over: Partial<StrokeStyle> = {}, more: Partial<Stroke> = {}): Stroke => ({
	id: 's', points: points.map(([x, y], i) => ({ x, y, pressure: 0.5, time: i })), style: style(over), ...more,
});
const line = (over: Partial<StrokeStyle> = {}) => stroke([[10, 10], [50, 10], [90, 40]], over);
const page = (over: Partial<NotebookPage> = {}): NotebookPage => ({
	id: 'p', pageNumber: 1, title: '', format: 'a4', orientation: 'portrait', background: 'blank', strokes: [], images: [], ...over,
});
const image = (over: Partial<PageImage> = {}): PageImage => ({ id: 'i', src: 'data:image/png;base64,AA', x: 10, y: 20, width: 100, height: 50, ...over });
const textBox = (over: Partial<PageText> = {}): PageText => ({
	id: 't', x: 40, y: 50, width: 200, blocks: [{ type: 'p', runs: [{ text: 'Hello' }] }], fontFamily: 'default', fontSize: 12, color: '#112233', style: defaultStyle(), ...over,
});
const slide = (n: number, over: Partial<NotebookPage> = {}): NotebookPage => page({ background: 'pdf', pdf: { path: 'a.pdf', page: n }, ...over });

// ----------------------------------------------------
// Reading PDFs back
// ----------------------------------------------------

const decode = (s: unknown): string => {
	if (!(s instanceof PDFRawStream)) return '';
	try { return Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'); } catch { return ''; }
};
/** The drawing commands of one page, without what is inside embedded pages. */
function commands(p: PDFPage): string {
	const c = p.node.Contents();
	if (!c) return '';
	return c instanceof PDFArray ? c.asArray().map((r) => decode(p.doc.context.lookup(r))).join('\n') : decode(c);
}
/** Every stream of a file as text. */
const everything = (d: PDFDocument) => d.context.enumerateIndirectObjects().map(([, o]) => decode(o)).join('\n');
const hex = (s: string) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const pictures = (d: PDFDocument) => d.context.enumerateIndirectObjects().map(([, o]) => o)
	.filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') && o.dict.get(PDFName.of('ColorSpace')) === PDFName.of('DeviceRGB'));
const has = (d: PDFRawStream, key: string) => d.dict.has(PDFName.of(key));

/** Builds a file with the writer and opens it with another PDF library. */
async function built(draw: (p: OutPage) => void, width = 200, height = 100): Promise<{ doc: PDFDocument; text: string }> {
	const pdf = new PdfDocument('x');
	draw(pdf.addPage(width, height));
	const doc = await PDFDocument.load(await pdf.build());
	return { doc, text: commands(doc.getPage(0)) };
}
const drawn = async (p: NotebookPage, pattern = false, tapes = false) => (await built((out) => drawPdfPage(out, p, [], pattern, [], tapes), 794, 1123)).text;
/** Coordinates of the m, l and c commands. */
const coords = (text: string) => [...text.matchAll(/^((?:-?[\d.]+ )+)([mlc])$/gm)].map((m) => ({ op: m[2]!, v: m[1]!.trim().split(' ').map(Number) }));

type M = number[];
const mul = (m: M, n: M): M => [
	m[0]! * n[0]! + m[1]! * n[2]!, m[0]! * n[1]! + m[1]! * n[3]!, m[2]! * n[0]! + m[3]! * n[2]!, m[2]! * n[1]! + m[3]! * n[3]!,
	m[4]! * n[0]! + m[5]! * n[2]! + n[4]!, m[4]! * n[1]! + m[5]! * n[3]! + n[5]!,
];
const at = (m: M, x: number, y: number) => [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!];
/** The matrix in force when the last picture or embedded page is drawn. */
function lastMatrix(text: string): M {
	let ctm: M = [1, 0, 0, 1, 0, 0];
	let found = ctm;
	const stack: M[] = [];
	for (const m of text.matchAll(/(?:^|\s)(?:(q|Q)(?=\s|$)|((?:-?[\d.]+(?:e-?\d+)?\s+){6})cm|(\/\S+)\s+Do)/g)) {
		if (m[1] === 'q') stack.push(ctm);
		else if (m[1] === 'Q') ctm = stack.pop() ?? ctm;
		else if (m[2]) ctm = mul(m[2].trim().split(/\s+/).map(Number), ctm);
		else found = ctm;
	}
	return found;
}
const close = (a: number[], b: number[], tol = 0.05) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= tol), `${a.map((v) => v.toFixed(2)).join(', ')} is not ${b.join(', ')}`);

// ----------------------------------------------------
// The file itself
// ----------------------------------------------------

describe('the exported PDF file', () => {
	it('another PDF program finds all pages in order with their sizes', async () => {
		const pdf = new PdfDocument('x');
		([[794, 1123], [1123, 794], [100, 50]] as const).forEach(([w, h]) => pdf.addPage(w, h));
		const doc = await PDFDocument.load(await pdf.build());
		assert.deepEqual(doc.getPages().map((p) => p.getSize()), [{ width: 595.5, height: 842.25 }, { width: 842.25, height: 595.5 }, { width: 75, height: 37.5 }]);
	});
	it('a file of 300 pages opens and keeps the order', async () => {
		const pdf = new PdfDocument('x');
		for (let i = 1; i <= 300; i++) pdf.addPage(i * 4, 100);
		const doc = await PDFDocument.load(await pdf.build());
		assert.deepEqual(doc.getPages().map((p) => p.getWidth()), Array.from({ length: 300 }, (_, i) => (i + 1) * 3));
	});
	for (const title of ['Größe 漢字 🙂', '', ') /JS (app.alert(1)) >> endobj', 'line\nbreak\\(']) {
		it(`the title ${JSON.stringify(title)} arrives unchanged and cannot add anything to the file`, async () => {
			const pdf = new PdfDocument(title);
			pdf.addPage(10, 10);
			const bytes = await pdf.build();
			assert.equal((await PDFDocument.load(bytes)).getTitle(), title);
			assert.ok(!Buffer.from(bytes).toString('latin1').includes('/JS'));
		});
	}
	it('an empty page is a valid page without drawing', async () => {
		const { doc, text } = await built(() => undefined);
		assert.equal(doc.getPageCount(), 1);
		assert.doesNotMatch(text, /\b[SfB]\b|Do/);
	});
	it('without compression support the file still opens and has the same drawing', async () => {
		const packed = await drawn(page({ strokes: [line()] }));
		const saved = g.CompressionStream;
		g.CompressionStream = undefined;
		try {
			const pdf = new PdfDocument('x');
			drawPdfPage(pdf.addPage(794, 1123), page({ strokes: [line()] }), [], false);
			const bytes = Buffer.from(await pdf.build()).toString('latin1');
			assert.ok(bytes.includes(packed));
		} finally { g.CompressionStream = saved; }
	});
	it('the top left of the page is the top left in the PDF', async () => {
		const { text } = await built((p) => p.drawImage({ width: 1, height: 1, jpeg: new Uint8Array([1]) }, 0, 0, 200, 100), 200, 100);
		const m = lastMatrix(text);
		close(at(m, 0, 1), [0, 75]);
		close(at(m, 1, 0), [150, 0]);
	});
});

describe('lines and curves in the PDF', () => {
	it('a full circle stays within a tenth of a pixel of round', async () => {
		const { text } = await built((p) => { p.beginPath(); p.arc(100, 50, 40, 0, Math.PI * 2); p.stroke(); });
		let from = [140, 50];
		let count = 0;
		for (const { op, v } of coords(text)) {
			if (op === 'c') for (const t of [0.25, 0.5, 0.75, 1]) {
				const u = 1 - t;
				const [x, y] = [0, 1].map((k) => u ** 3 * from[k]! + 3 * u * u * t * v[k]! + 3 * u * t * t * v[2 + k]! + t ** 3 * v[4 + k]!);
				assert.ok(Math.abs(Math.hypot(x! - 100, y! - 50) - 40) < 0.1);
				count++;
			}
			from = v.slice(-2);
		}
		assert.ok(count >= 16);
		close(from, [140, 50]);
	});
	it('a half circle goes over the right side, clockwise or anticlockwise', async () => {
		const lowest = async (anticlockwise: boolean) => {
			const { text } = await built((p) => { p.beginPath(); p.arc(100, 50, 40, 0, Math.PI, anticlockwise); p.stroke(); });
			return coords(text).map(({ v }) => v[v.length - 1]!).reduce((a, b) => (Math.abs(b - 50) > Math.abs(a - 50) ? b : a));
		};
		close([await lowest(false)], [90]);
		close([await lowest(true)], [10]);
	});
	it('an ellipse can be turned', async () => {
		const { text } = await built((p) => { p.beginPath(); p.ellipse(100, 50, 40, 10, Math.PI / 2, 0, Math.PI * 2); p.stroke(); });
		close(coords(text)[0]!.v, [100, 90]);
	});
	it('a bent line passes through the same middle point as on screen', async () => {
		const { text } = await built((p) => { p.beginPath(); p.moveTo(0, 0); p.quadraticCurveTo(50, 80, 100, 0); p.stroke(); });
		const { v } = coords(text)[1]!;
		close([(3 * v[0]! + 3 * v[2]! + v[4]!) / 8, (3 * v[1]! + 3 * v[3]! + v[5]!) / 8], [50, 40]);
	});
	it('a line begun without a start point starts at its first point', async () => {
		const { text } = await built((p) => { p.beginPath(); p.lineTo(5, 6); p.lineTo(7, 8); p.stroke(); });
		assert.deepEqual(coords(text), [{ op: 'm', v: [5, 6] }, { op: 'l', v: [7, 8] }]);
	});
	it('a new path does not repeat the old one', async () => {
		const { text } = await built((p) => { for (const x of [11, 22]) { p.beginPath(); p.moveTo(x, 0); p.lineTo(x, 9); p.stroke(); } });
		assert.equal(coords(text).filter((c) => c.v[0] === 11).length, 2);
	});
	it('stroking nothing writes nothing', async () => {
		const { text } = await built((p) => { p.beginPath(); p.closePath(); p.stroke(); p.fill(); });
		assert.doesNotMatch(text, /[Sfh]$/m);
	});
	it('settings changed between save and restore are undone', async () => {
		const { text } = await built((p) => {
			p.save();
			Object.assign(p, { strokeStyle: '#ff0000', lineWidth: 9, globalAlpha: 0.2 });
			p.setLineDash([4]);
			p.restore();
			p.restore();
			p.beginPath(); p.moveTo(0, 0); p.lineTo(1, 1); p.stroke();
		});
		assert.match(text, /0 0 0 RG\n1 w 0 J 0 j\n\[\] 0 d/);
	});
	it('equal opacity is stored once, different opacity separately', async () => {
		const pdf = new PdfDocument('x');
		const p = pdf.addPage(10, 10);
		for (const a of [0.5, 0.5, 0.7]) { p.globalAlpha = a; p.beginPath(); p.moveTo(0, 0); p.lineTo(1, 1); p.stroke(); }
		assert.equal(p.graphicsStates.size, 2);
	});
	it('opacity outside 0 to 1 is limited', () => {
		const p = new PdfDocument('x').addPage(10, 10);
		for (const a of [7, -3]) { p.globalAlpha = a; p.beginPath(); p.moveTo(0, 0); p.stroke(); }
		assert.deepEqual([...p.graphicsStates.keys()].map((k) => /\/CA (\S+)/.exec(k)![1]), ['1', '0']);
	});
	for (const [name, v] of [['NaN', NaN], ['Infinity', Infinity], ['-Infinity', -Infinity], ['a tiny number', 1e-12]] as const) {
		it(`${name} as a coordinate leaves a file that still opens`, async () => {
			const { text } = await built((p) => { p.beginPath(); p.moveTo(v, 1); p.lineTo(5, v); p.stroke(); });
			assert.deepEqual(coords(text), [{ op: 'm', v: [0, 1] }, { op: 'l', v: [5, 0] }]);
		});
	}
	it('an astronomically large coordinate is written as a number a PDF program understands', { todo: 'BUG: num() writes numbers from 1e21 with an exponent (1e300 becomes 1e+3); PDF knows no exponents, so the page may not draw' }, async () => {
		const p = new PdfDocument('x').addPage(10, 10);
		p.beginPath(); p.moveTo(1e300, 0); p.lineTo(1, 1); p.stroke();
		assert.doesNotMatch(p.content, /\de\+?\d/);
	});
	const colours: [string, unknown, string][] = [
		['capital hex', '#FF8000', '1 0.502 0'], ['hex with opacity', '#00ff0080', '0 1 0'], ['short hex with opacity', '#0f08', '0 1 0'], ['rgba', 'rgba(255, 0, 0, 0.5)', '1 0 0'],
		['rgb with spaces only', 'rgb(0 255 0)', '0 1 0'], ['rgb above 255', 'rgb(999,0,0)', '1 0 0'], ['surrounding spaces', '  #0000ff ', '0 0 1'],
		['no colour at all', undefined, '0 0 0'], ['PDF commands', '1 0 0 rg /Evil Do', '0 0 0'],
	];
	for (const [name, colour, want] of colours) it(`understands a colour given as ${name}`, () => assert.equal(pdfColor(colour), want));
});

describe('ink in the PDF', () => {
	it('a pen line has its colour, its width and round ends', async () => {
		const text = await drawn(page({ strokes: [line({ width: 4.5 })] }));
		assert.match(text, new RegExp(`${INK_PDF} RG\\n4\\.5 w 1 J 1 j`));
	});
	it('a pressure line is drawn as a filled outline, wider where the pen was pressed', async () => {
		const s = stroke([[0, 100], [50, 100], [100, 100], [150, 100], [200, 100]], { width: 10, pressureSensitivity: 1 });
		s.points.forEach((p, i) => { p.pressure = 0.1 + i * 0.2; });
		const text = await drawn(page({ strokes: [s] }));
		assert.match(text, new RegExp(`${INK_PDF} rg`));
		const span = (x0: number, x1: number) => { const ys = coords(text).filter((c) => c.v.at(-2)! >= x0 && c.v.at(-2)! <= x1).map((c) => c.v.at(-1)!); return Math.max(...ys) - Math.min(...ys); };
		assert.ok(span(150, 260) > span(-10, 40) * 1.5);
	});
	it('a single dot is a filled circle at its place', async () => {
		const text = await drawn(page({ strokes: [stroke([[60, 70]], { width: 12 })] }));
		close(coords(text)[0]!.v, [66, 70]);
		assert.match(text, /^f$/m);
	});
	it('dashed and dotted lines stay dashed and dotted', async () => {
		assert.match(await drawn(page({ strokes: [line({ dashStyle: 'dashed' })] })), /\[9\.6 6\.6\] 0 d/);
		assert.match(await drawn(page({ strokes: [line({ dashStyle: 'dotted' })] })), /\[0\.01 6\.6\] 0 d/);
	});
	it('a line drawn after a dashed one is solid again', async () => {
		const text = await drawn(page({ strokes: [line({ dashStyle: 'dashed' }), line()] }));
		assert.deepEqual([...text.matchAll(/^\[(.*)\] 0 d$/gm)].map((m) => m[1]), ['9.6 6.6', '']);
	});
	it('a half transparent pen line is half transparent', async () => {
		const { doc } = await built((p) => drawPdfPage(p, page({ strokes: [line({ opacity: 0.5 })] }), [], false));
		const states = doc.getPage(0).node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict);
		assert.match(states.toString(), /\/CA 0\.5/);
	});
	it('the highlighter lies under the pen even when it was drawn later', async () => {
		const text = await drawn(page({ strokes: [line(), line({ tool: 'highlighter', color: '#ffff00' })] }));
		assert.ok(text.indexOf('1 1 0 RG') < text.indexOf(`${INK_PDF} RG`));
	});
	it('a filled shape has a light filling under its border', async () => {
		const corners = [[10, 10], [60, 10], [60, 40], [10, 40]].map(([x, y], i) => ({ id: `c${i}`, x: x!, y: y!, role: 'corner' as const }));
		const text = await drawn(page({ strokes: [stroke([], {}, { shape: { type: 'rectangle', isClosed: true, handles: corners, hasFill: true, fillColor: '#ff0000' } })] }));
		assert.ok(text.indexOf('1 0 0 rg') >= 0 && text.indexOf('1 0 0 rg') < text.indexOf(`${INK_PDF} RG`));
		assert.equal(text.match(/^h$/gm)?.length, 2);
	});
	it('a stroke without points is skipped', async () => assert.deepEqual(coords(await drawn(page({ strokes: [stroke([])] }))), []));
	it('writing on a tape appears above the tape only when tape is wanted', async () => {
		const p = page({ tapes: [{ id: 'x', points: line().points, width: 40, color: '#ff0000', strokes: [line()] }] });
		assert.deepEqual(coords(await drawn(p)), []);
		const text = await drawn(p, false, true);
		assert.ok(text.indexOf('1 0 0 RG') >= 0 && text.indexOf('1 0 0 RG') < text.indexOf(INK_PDF));
	});
	it('a stroke of 50000 points is exported without a freeze', async () => {
		const start = Date.now();
		const text = await drawn(page({ strokes: [stroke(Array.from({ length: 50000 }, (_, i) => [i % 700, (i * 7) % 1000]))] }));
		assert.ok(coords(text).length >= 49000);
		assert.ok(Date.now() - start < 8000);
	});
});

describe('paper lines in the PDF', () => {
	for (const pattern of PAGE_PATTERNS) {
		it(`${pattern} paper: lines only when asked for, all of them on the page`, async () => {
			const p = page({ background: pattern });
			assert.deepEqual(coords(await drawn(p, false)), []);
			const marks = coords(await drawn(p, true));
			if (pattern === 'blank') assert.equal(marks.length, 0);
			else assert.ok(marks.length > 10);
			for (const { v } of marks) for (let i = 0; i < v.length; i += 2) assert.ok(v[i]! >= 0 && v[i]! <= 795 && v[i + 1]! >= 0 && v[i + 1]! <= 1124, String(v));
		});
	}
	it('a PDF page gets no lines, even when lines are wanted', async () => assert.deepEqual(coords(await drawn(slide(1), true)), []));
	it('lines follow the landscape format', async () => {
		const { text } = await built((out) => drawPdfPage(out, page({ background: 'ruled' }), [], true), 1123, 794);
		assert.equal(Math.max(...coords(text).map((c) => c.v[0]!)), 1103);
		assert.ok(Math.max(...coords(text).map((c) => c.v[1]!)) < 794);
	});
});

describe('pictures in the PDF', () => {
	const pic: PdfImage = { width: 2, height: 2, jpeg: new Uint8Array([1]) };
	it('a picture turned by a quarter covers the turned box', async () => {
		const { text } = await built((p) => p.drawImage(pic, 50, 25, 100, 50, Math.PI / 2), 200, 100);
		const m = lastMatrix(text);
		// The picture's top left corner is now at the top right of a box 50 wide and 100 high
		close(at(m, 0, 1), [125 * 0.75, 75]);
		close(at(m, 1, 0), [75 * 0.75, 0]);
	});
	it('a full turn puts the picture back where it was', async () => {
		const place = async (r: number) => lastMatrix((await built((p) => p.drawImage(pic, 50, 25, 100, 50, r))).text);
		close(await place(Math.PI * 2), await place(0));
	});
	it('a picture inserted ten times is stored once and drawn ten times', async () => {
		const { doc, text } = await built((p) => { for (let i = 0; i < 10; i++) p.drawImage(pic, i, 0, 5, 5); });
		assert.equal(pictures(doc).length, 1);
		assert.equal(text.match(/ Do$/gm)?.length, 10);
	});
	it('each page lists only its own pictures', async () => {
		const pdf = new PdfDocument('x');
		pdf.addPage(10, 10).drawImage(pic, 0, 0, 1, 1);
		pdf.addPage(10, 10);
		const doc = await PDFDocument.load(await pdf.build());
		assert.deepEqual(doc.getPages().map((p) => p.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length), [1, 0]);
	});
	it('no pixels give no colours', () => assert.deepEqual(splitRgba([], 0, 0), { rgb: new Uint8Array(0), alpha: new Uint8Array(0) }));
	for (const [name, w, h] of [['negative', -5, 10], ['infinite', Infinity, 10], ['without height', 10, 0]] as const) {
		it(`a text box with a size that is ${name} is left out`, () => assert.equal(textRasterScale(w, h), null));
	}
	it('a poster-size text box is drawn coarser instead of failing', () => {
		const s = textRasterScale(20000, 20000)!;
		assert.ok(s > 0 && s < 1 && (20000 * s) ** 2 <= 64e6 * 1.001);
	});
});

// ----------------------------------------------------
// Which pages, which names
// ----------------------------------------------------

describe('choosing pages', () => {
	const good: [string, number[]][] = [
		['3', [3]], [' 2 - 4 ', [2, 3, 4]], ['4-4', [4]], ['1-3,2-5', [1, 2, 3, 4, 5]], ['5;1', [1, 5]], ['1\u20133', [1, 2, 3]], ['007', [7]], ['\t1\n', [1]],
	];
	for (const [typed, want] of good) it(`${JSON.stringify(typed)} means pages ${want.join(', ')}`, () => assert.deepEqual(parsePageRange(typed, 10), want));
	for (const typed of ['-3', '1-', '1,', '1.5', '1e3', '1 2', '1-2-3', '1--2', 'all', '99999999999999999999', '0-3', '<b>1</b>', '1,NaN']) {
		it(`${JSON.stringify(typed)} is refused instead of guessed`, () => assert.equal(parsePageRange(typed, 10), null));
	}
	it('a long line of rubbish is refused at once', () => {
		const start = Date.now();
		for (const evil of [`1${' '.repeat(200000)}x`, '1-'.repeat(100000), `${'9'.repeat(200000)}`]) assert.equal(parsePageRange(evil, 10), null);
		assert.ok(Date.now() - start < 1000);
	});
	it('the same range typed ten thousand times gives each page once', () => assert.deepEqual(parsePageRange(Array(10000).fill('1-3').join(','), 3), [1, 2, 3]));
});

const mathe = () => Object.assign(file('Uni/Mathe.bnp'), { parent: { path: 'Uni' } }) as unknown as TFile;
const numbered = (...n: number[]) => n.map((pageNumber) => page({ pageNumber, id: `p${pageNumber}` }));
const options = (over: Partial<ExportOptions> = {}): ExportOptions => ({ format: 'pdf', pages: [page()], wholeNotebook: true, withPattern: false, withTapes: false, ...over });

describe('names of exported files', () => {
	const name = (pages: NotebookPage[], wholeNotebook = false) => exportName(mathe(), options({ pages, wholeNotebook }));
	it('the whole notebook has the name of the notebook', () => assert.equal(name(numbered(1, 2), true), 'Mathe'));
	it('one page has its number', () => assert.equal(name(numbered(4)), 'Mathe - Page 4'));
	it('neighbouring pages are named as a range', () => assert.equal(name(numbered(2, 3, 4)), 'Mathe - Page 2-4'));
	it('scattered pages are listed', () => assert.equal(name(numbered(1, 3, 7)), 'Mathe - Page 1, 3, 7'));
	it('a hundred scattered pages do not make an endless name', () => {
		assert.ok(name(numbered(...Array.from({ length: 100 }, (_, i) => i * 2 + 1))).length < 60);
	});
	it('the name follows the language', () => {
		setLanguage('de');
		try { assert.equal(name(numbered(2)), 'Mathe - Seite 2'); } finally { setLanguage('en'); }
	});
	it('counting up skips every taken name', () => assert.equal(freeName('a', '', (p) => ['a', 'a 2', 'a 3'].includes(p)), 'a 4'));
});

// ----------------------------------------------------
// Exporting with a fake browser
// ----------------------------------------------------

interface Canvas { width: number; height: number; rec: ReturnType<typeof recordingContext>; at: number[] }
/** How a picture address loads: its size, whether it is see-through, or null when it is broken. */
type Picture = { w: number; h: number; alpha?: number } | null;

describe('exporting', () => {
	let canvases: Canvas[] = [];
	let sources: Record<string, Picture> = {};
	let loaded: string[] = [];
	let urls: { made: number; revoked: number } = { made: 0, revoked: 0 };
	let blobFails = false;
	const saved: Record<string, unknown> = {};
	const errors: unknown[][] = [];

	class FakeImage {
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		naturalWidth = 0;
		naturalHeight = 0;
		complete = false;
		alpha = 255;
		private address = '';
		get src() { return this.address; }
		set src(v: string) {
			this.address = v;
			loaded.push(v);
			const p = v in sources ? sources[v]! : { w: 40, h: 30 };
			queueMicrotask(() => {
				if (!p) return this.onerror?.();
				Object.assign(this, { naturalWidth: p.w, naturalHeight: p.h, alpha: p.alpha ?? 255, complete: true });
				this.onload?.();
			});
		}
	}
	before(() => {
		Object.assign(saved, { createEl: g.createEl, window: g.window, Image: g.Image, HTMLImageElement: g.HTMLImageElement, activeDocument: g.activeDocument, createFragment: g.createFragment, make: URL.createObjectURL, revoke: URL.revokeObjectURL, error: console.error });
	});
	after(() => {
		const { make, revoke, error, ...rest } = saved;
		Object.assign(g, rest);
		URL.createObjectURL = make as typeof URL.createObjectURL;
		URL.revokeObjectURL = revoke as typeof URL.revokeObjectURL;
		console.error = error as typeof console.error;
	});
	beforeEach(() => {
		canvases = [];
		sources = {};
		loaded = [];
		urls = { made: 0, revoked: 0 };
		blobFails = false;
		errors.length = 0;
		console.error = (...a: unknown[]) => void errors.push(a);
		g.window = { setTimeout: (f: () => void) => setTimeout(f, 0) };
		g.activeDocument = undefined;
		g.HTMLImageElement = FakeImage;
		g.Image = FakeImage;
		URL.createObjectURL = () => `blob:${urls.made++}`;
		URL.revokeObjectURL = () => void urls.revoked++;
		g.createEl = (tag: string) => {
			if (tag !== 'canvas') return new FakeElement(tag);
			const rec = recordingContext();
			const c = {
				width: 0, height: 0, rec, at: [] as number[], getContext: () => rec.ctx,
				toBlob: (done: (b: Blob | null) => void) => { c.at = [c.width, c.height]; done(blobFails ? null : new Blob(['pic'])); },
			};
			rec.values.canvas = c;
			rec.values.getImageData = (_x: number, _y: number, w: number, h: number) => {
				c.at = [w, h];
				const el = rec.calls.filter((k) => k.op === 'drawImage').at(-1)?.args[0] as FakeImage | undefined;
				return { data: new Uint8ClampedArray(w * h * 4).fill(el?.alpha ?? 255) };
			};
			canvases.push(c);
			return c;
		};
	});

	/** A vault whose files have bytes; keeps what is written. */
	function vaultWith(files: Record<string, Uint8Array> = {}, folders: string[] = []) {
		const v = fakeVault([...folders, ...Object.keys(files)]);
		const bytes = new Map(Object.entries(files));
		const vault = (v.app as unknown as { vault: Record<string, unknown> }).vault;
		const create = vault.createBinary as (p: string, d: ArrayBuffer) => Promise<TFile>;
		const reads: string[] = [];
		vault.readBinary = async (f: TFile) => { reads.push(f.path); return bytes.get(f.path)!.slice().buffer; };
		vault.createBinary = async (p: string, d: ArrayBuffer) => { bytes.set(p, new Uint8Array(d)); return create(p, d); };
		return { ...v, vault, bytes, reads };
	}
	async function run(over: Partial<ExportOptions>, app: App = vaultWith().app) {
		const out: { name: string; data: Uint8Array }[] = [];
		const target: ExportTarget = { write: async (name, d) => void out.push({ name, data: new Uint8Array(d) }), location: () => '' };
		await exportPages(app, mathe(), options(over), target);
		return out;
	}
	const asPdf = async (over: Partial<ExportOptions>, app?: App) => PDFDocument.load((await run(over, app))[0]!.data);
	/** Lets Obsidian's PDF.js stand-in show the PDFs of an app. */
	function fakeRender(app: App, seen: unknown[] = []) {
		(pdfSourceFor(app) as unknown as { render: unknown }).render = async (ref: unknown, scale: number, o: unknown) => {
			seen.push([ref, scale, o]);
			return { width: 1588, height: 2246, alpha: 255, isPdf: true };
		};
		return seen;
	}
	const ops = (c: Canvas, op: string): Call[] => c.rec.calls.filter((k) => k.op === op);

	describe('as images', () => {
		it('each page is one file, named by its page number', async () => {
			assert.deepEqual((await run({ format: 'png', pages: numbered(2, 5), wholeNotebook: false })).map((f) => f.name), ['Mathe - Page 2.png', 'Mathe - Page 5.png']);
		});
		it('the picture has twice the pixels of the page, in its own format', async () => {
			await run({ format: 'png', pages: [page(), page({ orientation: 'landscape', format: 'a5' }), page({ size: { width: 333, height: 111 } })] });
			assert.deepEqual(canvases.map((c) => c.at), [[1588, 2246], [1588, 1118], [666, 222]]);
		});
		it('progress counts every page', async () => {
			const seen: string[] = [];
			await run({ format: 'png', pages: numbered(1, 2, 3), onProgress: (a, b) => seen.push(`${a}/${b}`) });
			assert.deepEqual(seen, ['1/3', '2/3', '3/3']);
		});
		it('paper lines only with the option', async () => {
			const lines = async (withPattern: boolean) => { canvases = []; await run({ format: 'png', pages: [page({ background: 'ruled' })], withPattern }); return ops(canvases[0]!, 'lineTo').length; };
			assert.equal(await lines(false), 0);
			assert.ok(await lines(true) > 20);
		});
		it('switching the lines off does not change the notebook', async () => {
			const p = page({ background: 'grid' });
			await run({ format: 'png', pages: [p], withPattern: false });
			assert.equal(p.background, 'grid');
		});
		it('an own image used as paper is included also without lines', async () => {
			await run({ format: 'png', pages: [page({ background: 'image', backgroundImage: image({ id: 'paper' }) })], withPattern: false });
			assert.equal(ops(canvases[0]!, 'drawImage').length, 1);
		});
		it('a PDF page has the slide under the ink, sharp at the picture size, also without lines', async () => {
			const { app } = vaultWith({ 'a.pdf': new Uint8Array(1) });
			const seen = fakeRender(app);
			await run({ format: 'png', pages: [slide(3, { strokes: [line()] })] }, app);
			assert.deepEqual(seen, [[{ path: 'a.pdf', page: 3 }, 2, { cache: false }]]);
			const order = canvases[0]!.rec.calls.filter((c) => c.op === 'drawImage' || c.op === 'stroke').map((c) => c.op);
			assert.deepEqual(order, ['drawImage', 'stroke']);
		});
		it('text boxes and pictures are on it', async () => {
			await run({ format: 'png', pages: [page({ images: [image()], texts: [textBox()] })] });
			assert.deepEqual(ops(canvases[0]!, 'drawImage')[0]!.args.slice(1), [10, 20, 100, 50]);
			assert.equal(ops(canvases[0]!, 'fillText').map((c) => c.args[0]).join(''), 'Hello');
		});
		it('when the browser cannot make the picture the export says so', async () => {
			blobFails = true;
			await assert.rejects(run({ format: 'png' }), /image\/png/);
		});
		it('canvas memory is freed after every page, also after an error', async () => {
			await run({ format: 'png', pages: numbered(1, 2) });
			blobFails = true;
			await run({ format: 'png' }).catch(() => undefined);
			assert.equal(canvases.length, 3);
			for (const c of canvases) assert.deepEqual([c.width, c.height], [0, 0]);
		});
		it('a target that cannot be written ends the export with that error', async () => {
			const target: ExportTarget = { write: async () => { throw new Error('disk full'); }, location: () => '' };
			await assert.rejects(exportPages(vaultWith().app, mathe(), options({ format: 'png', pages: numbered(1, 2) }), target), /disk full/);
			assert.equal(canvases.length, 1, 'no further pages are rendered');
		});
	});

	describe('as PDF', () => {
		it('all pages are in one file named like the notebook', async () => {
			const out = await run({ pages: numbered(1, 2, 3) });
			assert.deepEqual(out.map((f) => f.name), ['Mathe.pdf']);
			const doc = await PDFDocument.load(out[0]!.data);
			assert.deepEqual([doc.getPageCount(), doc.getTitle()], [3, 'Mathe']);
		});
		it('pages of different formats keep their formats', async () => {
			const doc = await asPdf({ pages: [page({ format: 'a5' }), page({ format: 'letter', orientation: 'landscape' })] });
			assert.deepEqual(doc.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[419.25, 595.5], [792, 612]]);
		});
		it('progress reaches the last page', async () => {
			const seen: number[] = [];
			await run({ pages: numbered(1, 2), onProgress: (n) => seen.push(n) });
			assert.deepEqual(seen, [1, 2]);
		});
		it('a text box is a sharp lossless picture at its place', async () => {
			const doc = await asPdf({ pages: [page({ texts: [textBox()] })] });
			const [pic] = pictures(doc);
			assert.equal(pic!.dict.get(PDFName.of('Width'))!.toString(), '600');
			assert.ok(!pic!.dict.toString().includes('DCTDecode'));
			close(at(lastMatrix(commands(doc.getPage(0))), 0, 1), [30, 842.25 - 37.5]);
		});
		it('a turned text box is turned once, not twice', async () => {
			const doc = await asPdf({ pages: [page({ texts: [textBox({ rotation: Math.PI / 2 })] })] });
			assert.equal(canvases.some((c) => ops(c, 'rotate').length > 0), false);
			close([lastMatrix(commands(doc.getPage(0)))[0]!], [0]);
		});
		it('a broken text box is left out, the others and the ink stay', async () => {
			const bad = textBox({ id: 'bad' });
			Object.defineProperty(bad, 'rotation', { get() { throw new Error('damaged'); }, enumerable: true });
			const doc = await asPdf({ pages: [page({ strokes: [line()], texts: [bad, textBox()] })] });
			assert.equal(pictures(doc).length, 1);
			assert.match(commands(doc.getPage(0)), new RegExp(`${INK_PDF} RG`));
			assert.ok(errors.length > 0);
		});
		it('an opaque photo has no mask, a see-through one has', async () => {
			sources = { solid: { w: 4, h: 4 }, glass: { w: 4, h: 4, alpha: 100 } };
			const mask = async (src: string) => has(pictures(await asPdf({ pages: [page({ images: [image({ src })] })] }))[0]!, 'SMask');
			assert.deepEqual([await mask('solid'), await mask('glass')], [false, true]);
		});
		it('a huge photo is reduced to print size with its proportions', async () => {
			sources = { big: { w: 6000, h: 3000 } };
			const [pic] = pictures(await asPdf({ pages: [page({ images: [image({ src: 'big' })] })] }));
			assert.deepEqual(['Width', 'Height'].map((k) => pic!.dict.get(PDFName.of(k))!.toString()), ['2400', '1200']);
		});
		it('a small photo is not blown up', async () => {
			sources = { small: { w: 20, h: 10 } };
			const [pic] = pictures(await asPdf({ pages: [page({ images: [image({ src: 'small', width: 700, height: 350 })] })] }));
			assert.equal(pic!.dict.get(PDFName.of('Width'))!.toString(), '20');
		});
		it('the photo is taken from the vault file in full size, not from the small copy in memory', async () => {
			const { app, reads } = vaultWith({ 'att/a.png': new Uint8Array([1]) });
			sources = { 'blob:0': { w: 2000, h: 1000 }, small: { w: 10, h: 5 } };
			const [pic] = pictures(await asPdf({ pages: [page({ images: [image({ src: 'small', vaultPath: 'att/a.png' })] })] }, app));
			assert.equal(pic!.dict.get(PDFName.of('Width'))!.toString(), '2000');
			assert.deepEqual(reads, ['att/a.png']);
		});
		it('when the photo file is gone the copy in memory is used', async () => {
			assert.equal(pictures(await asPdf({ pages: [page({ images: [image({ vaultPath: 'gone.png' })] })] })).length, 1);
		});
		it('when the photo file is broken the copy in memory is used', async () => {
			const { app } = vaultWith({ 'att/a.png': new Uint8Array([1]) });
			sources = { 'blob:0': null };
			assert.equal(pictures(await asPdf({ pages: [page({ images: [image({ vaultPath: 'att/a.png' })] })] }, app)).length, 1);
		});
		it('a photo that cannot be shown at all is left out and the ink is exported', async () => {
			sources = { broken: null };
			const doc = await asPdf({ pages: [page({ strokes: [line()], images: [image({ src: 'broken' })] })] });
			assert.equal(pictures(doc).length, 0);
			assert.match(commands(doc.getPage(0)), new RegExp(INK_PDF));
		});
		it('a photo file that cannot be read does not stop the export when a copy is in memory', { todo: 'BUG: ExportImages.load does not catch a failing readBinary (file not synced); the whole export fails' }, async () => {
			const { app, vault } = vaultWith({ 'att/a.png': new Uint8Array([1]) });
			vault.readBinary = async () => { throw new Error('not downloaded'); };
			assert.equal(pictures(await asPdf({ pages: [page({ images: [image({ vaultPath: 'att/a.png' })] })] }, app)).length, 1);
		});
		it('a photo on thirty pages is loaded and stored once', async () => {
			const { app, reads } = vaultWith({ 'att/a.png': new Uint8Array([1]) });
			const doc = await asPdf({ pages: Array.from({ length: 30 }, () => page({ images: [image({ vaultPath: 'att/a.png' })] })) }, app);
			assert.deepEqual([reads.length, pictures(doc).length], [1, 1]);
		});
		it('a vector picture is drawn sharp for the size it is shown at', async () => {
			sources = { 'data:image/svg+xml,x': { w: 10, h: 10 } };
			const [pic] = pictures(await asPdf({ pages: [page({ images: [image({ src: 'data:image/svg+xml,x', width: 200, height: 200 })] })] }));
			assert.equal(pic!.dict.get(PDFName.of('Width'))!.toString(), '600');
		});
		it('a vector picture used small first and large later is sharp in the large place too', { todo: 'BUG: ExportImages.forPdf caches an SVG at the size of its first use; a later larger use is blurred' }, async () => {
			sources = { 'data:image/svg+xml,x': { w: 10, h: 10 } };
			const svg = (id: string, width: number) => image({ id, src: 'data:image/svg+xml,x', width, height: width });
			const widths = pictures(await asPdf({ pages: [page({ images: [svg('a', 20), svg('b', 600)] })] })).map((p) => Number(p.dict.get(PDFName.of('Width'))!.toString()));
			assert.ok(Math.max(...widths) >= 1200, String(widths));
		});
		it('paper from an image is fitted into the page and centred', async () => {
			sources = { wide: { w: 400, h: 200 } };
			const doc = await asPdf({ pages: [page({ background: 'image', backgroundImage: image({ src: 'wide', width: 0, height: 0 }) })] });
			const m = lastMatrix(commands(doc.getPage(0)));
			close(at(m, 0, 0), [0, 842.25 / 2 - 595.5 / 4]);
			close(at(m, 1, 1), [595.5, 842.25 / 2 + 595.5 / 4]);
		});
		it('picture addresses are released afterwards, also when writing fails', async () => {
			const { app } = vaultWith({ 'att/a.png': new Uint8Array([1]) });
			const target: ExportTarget = { write: async () => { throw new Error('no'); }, location: () => '' };
			await assert.rejects(exportPages(app, mathe(), options({ pages: [page({ images: [image({ vaultPath: 'att/a.png' })] })] }), target));
			assert.deepEqual(urls, { made: 1, revoked: 1 });
		});
		it('the notebook itself is not changed by an export', async () => {
			const pages = [page({ background: 'ruled', strokes: [line()], images: [image()], texts: [textBox()] })];
			const before = JSON.stringify(pages);
			await run({ pages });
			assert.equal(JSON.stringify(pages), before);
		});
	});

	// ----------------------------------------------------
	// PDF pages
	// ----------------------------------------------------

	async function original(texts: string[], change: (p: PDFPage, i: number) => void = () => undefined): Promise<Uint8Array> {
		const doc = await PDFDocument.create();
		texts.forEach((x, i) => { const p = doc.addPage([400, 600]); p.drawText(x, { x: 50, y: 400, size: 12 }); change(p, i); });
		return doc.save();
	}
	async function locked(): Promise<Uint8Array> {
		const doc = await PDFDocument.create();
		doc.addPage([400, 600]).drawText('SECRET', { x: 50, y: 400, size: 12 });
		doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', V: 2, R: 3, O: 'x', U: 'y', P: -4 })) as PDFRef;
		return doc.save();
	}
	const shown = { size: { width: 533, height: 800 } };

	describe('notes on a PDF', () => {
		it('the exported page has the selectable original text and the ink on top', async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['ORIGINAL']) });
			const doc = await asPdf({ pages: [slide(1, { ...shown, strokes: [line()] })] }, app);
			assert.ok(commands(doc.getPage(0)).toUpperCase().includes(hex('ORIGINAL')));
			assert.ok(everything(doc).includes(`${INK_PDF} RG`));
			assert.equal(pictures(doc).length, 0, 'the page is no picture');
		});
		it('chosen pages come in the order of the notebook, mixed with own pages', async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['ONE', 'TWO', 'THREE']) });
			const doc = await asPdf({ pages: [slide(3, shown), page({ format: 'a5' }), slide(1, shown)] }, app);
			assert.deepEqual(doc.getPages().map((p) => p.getHeight()), [600, 595.5, 600]);
			const texts = doc.getPages().map((p) => commands(p).toUpperCase());
			assert.deepEqual([texts[0]!.includes(hex('THREE')), texts[2]!.includes(hex('ONE')), everything(doc).toUpperCase().includes(hex('TWO'))], [true, true, false]);
		});
		it('pages from two PDFs end up in one file', async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['FROMA']), 'b.pdf': await original(['FROMB']) });
			const doc = await asPdf({ pages: [slide(1, shown), slide(1, { ...shown, pdf: { path: 'b.pdf', page: 1 } })] }, app);
			assert.ok(commands(doc.getPage(0)).toUpperCase().includes(hex('FROMA')));
			assert.ok(commands(doc.getPage(1)).toUpperCase().includes(hex('FROMB')));
		});
		it('the vault PDF is only read, never written', async () => {
			const { app, bytes, writes } = vaultWith({ 'a.pdf': await original(['X']) });
			const before = Buffer.from(bytes.get('a.pdf')!).toString('hex');
			await run({ pages: [slide(1, { ...shown, strokes: [line()] })] }, app);
			assert.equal(Buffer.from(bytes.get('a.pdf')!).toString('hex'), before);
			assert.deepEqual([writes, bytes.size], [[], 1]);
		});
		it('a slide switched to lined paper is exported without the PDF', async () => {
			const { app, reads } = vaultWith({ 'a.pdf': await original(['HIDDEN']) });
			const doc = await asPdf({ pages: [slide(1, { ...shown, background: 'ruled' })], withPattern: true }, app);
			assert.deepEqual(reads, []);
			assert.ok(!everything(doc).toUpperCase().includes(hex('HIDDEN')));
			assert.ok(coords(commands(doc.getPage(0))).length > 10);
		});
		it('a locked original is exported as a picture with the ink on top', async () => {
			const { app } = vaultWith({ 'a.pdf': await locked() });
			const seen = fakeRender(app);
			const doc = await asPdf({ pages: [slide(1, { ...shown, strokes: [line()] })] }, app);
			assert.equal(seen.length, 1);
			assert.equal(pictures(doc).length, 1);
			assert.ok(/ Do[\s\S]*0\.067 0\.133 0\.2 RG/.test(commands(doc.getPage(0))));
		});
		it('a locked and an open PDF in one notebook: only the locked one becomes a picture', async () => {
			const { app } = vaultWith({ 'a.pdf': await locked(), 'b.pdf': await original(['OPEN']) });
			fakeRender(app);
			const doc = await asPdf({ pages: [slide(1, shown), slide(1, { ...shown, pdf: { path: 'b.pdf', page: 1 } })] }, app);
			assert.equal(pictures(doc).length, 1);
			assert.ok(commands(doc.getPage(1)).toUpperCase().includes(hex('OPEN')));
		});
		it('a missing PDF ends the export with its name and writes no half file', async () => {
			await assert.rejects(run({ pages: [slide(1)] }), (e: Error) => e instanceof PdfMissingError && /a\.pdf/.test(e.message));
		});
		for (const [name, bytes] of [['empty', ''], ['a web page', '<html>'], ['cut off', '%PDF-1.7\n1 0 obj\n<< /Type /Cata']] as const) {
			it(`a PDF that is ${name} ends the export with an error, nothing is written`, async () => {
				const { app } = vaultWith({ 'a.pdf': Buffer.from(bytes) });
				let writes = 0;
				await assert.rejects(exportPages(app, mathe(), options({ pages: [slide(1)] }), { write: async () => void writes++, location: () => '' }));
				assert.equal(writes, 0);
			});
		}
		it('a PDF replaced by a shorter one: the ink of the missing page is still exported', { todo: 'BUG: mergeWithOriginals calls getPage outside the original, so the whole export fails with an unclear message' }, async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['ONLY']) });
			const doc = await asPdf({ pages: [slide(1, shown), slide(5, { ...shown, strokes: [line()] })] }, app);
			assert.equal(doc.getPageCount(), 2);
		});
		it('the first render error of a locked PDF is reported, not swallowed', async () => {
			const { app } = vaultWith({ 'a.pdf': await locked() });
			(pdfSourceFor(app) as unknown as { render: unknown }).render = async () => { throw new PdfLockedError('a.pdf'); };
			await assert.rejects(run({ pages: [slide(1)] }, app), PdfLockedError);
		});
	});

	describe('ink lands where it was drawn', () => {
		/** Viewer position (from the top left, y down) of a point of the unrotated page. */
		const view = (box: number[], turn: number, [x, y]: number[]): number[] => {
			const [l, b, w, h] = box as [number, number, number, number];
			const r = ((turn % 360) + 360) % 360;
			if (r === 90) return [y! - b, x! - l];
			if (r === 180) return [l + w - x!, y! - b];
			if (r === 270) return [b + h - y!, l + w - x!];
			return [x! - l, b + h - y!];
		};
		async function inkOf(change: (p: PDFPage) => void, view4: [number, number, number, number], turn: number) {
			const size = pdfPageSize(view4, turn);
			const { app } = vaultWith({ 'a.pdf': await original(['X'], change) });
			const doc = await asPdf({ pages: [slide(1, { size, strokes: [line()] })] }, app);
			return { size, m: lastMatrix(commands(doc.getPage(0))), doc };
		}
		const cases: [string, number, [number, number, number, number]][] = [
			['an upright page', 0, [0, 0, 400, 600]], ['a page turned right', 90, [0, 0, 400, 600]], ['a page upside down', 180, [0, 0, 400, 600]], ['a page turned left', 270, [0, 0, 400, 600]],
			['a cropped page', 0, [40, 80, 340, 480]], ['a cropped page turned right', 90, [40, 80, 340, 480]], ['a cropped page upside down', 180, [40, 80, 340, 480]], ['a cropped page turned left', -90, [40, 80, 340, 480]],
			['a page turned more than once around', 450, [0, 0, 400, 600]],
		];
		for (const [name, turn, box] of cases) {
			it(name, async () => {
				const rect = [box[0], box[1], box[2] - box[0], box[3] - box[1]];
				const { size, m } = await inkOf((p) => { p.setCropBox(rect[0]!, rect[1]!, rect[2]!, rect[3]!); p.setRotation(degrees(turn)); }, box, turn);
				const [w, h] = [size.width * 0.75, size.height * 0.75];
				// Two corners of the notes, given in PDF units with y up
				close(view(rect, turn, at(m, 0, h)), [0, 0], 0.6);
				close(view(rect, turn, at(m, w, 0)), [w, h], 0.6);
				close(view(rect, turn, at(m, w, h)), [w, 0], 0.6);
			});
		}
		it('an original that leaves its coordinate system changed does not move the ink', async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['X'], (p) => {
				const extra = p.doc.context.register(p.doc.context.stream('0.1 0 0 0.1 300 300 cm'));
				p.node.set(PDFName.of('Contents'), p.doc.context.obj([p.node.Contents() instanceof PDFArray ? (p.node.Contents() as PDFArray).get(0) : p.node.get(PDFName.of('Contents'))!, extra]));
			}) });
			const doc = await asPdf({ pages: [slide(1, { ...shown, strokes: [line()] })] }, app);
			close(at(lastMatrix(commands(doc.getPage(0))), 0, 0), [0, 0]);
		});
		it('a page size inherited from the page tree is used', async () => {
			const { app } = vaultWith({ 'a.pdf': await original(['X'], (p) => {
				const parent = p.node.Parent()!;
				parent.set(PDFName.of('MediaBox'), p.node.get(PDFName.of('MediaBox'))!);
				p.node.delete(PDFName.of('MediaBox'));
			}) });
			const doc = await asPdf({ pages: [slide(1, { ...shown, strokes: [line()] })] }, app);
			assert.deepEqual(doc.getPage(0).getSize(), { width: 400, height: 600 });
		});
		it('a crop box larger than the paper counts only as far as the paper goes, like in every viewer', { todo: 'BUG: pdf-merge uses the raw CropBox; PDF.js cuts it to the MediaBox, so the ink is enlarged and shifted in the export' }, async () => {
			const { m } = await inkOf((p) => p.setCropBox(-100, -100, 600, 800), [0, 0, 400, 600], 0);
			close(at(m, 0, 0), [0, 0], 0.6);
			close(at(m, 400, 600), [400, 600], 0.6);
		});
		it('a page box with swapped corners does not turn the ink upside down', { todo: 'BUG: pdf-merge takes the box as written; for [0 600 400 0] height is negative and the notes are mirrored' }, async () => {
			const { m } = await inkOf((p) => p.node.set(PDFName.of('MediaBox'), p.doc.context.obj([0, 600, 400, 0])), [0, 0, 400, 600], 0);
			close(at(m, 0, 0), [0, 0], 0.6);
			close(at(m, 400, 600), [400, 600], 0.6);
		});
	});

	describe('what is taken over from an original', () => {
		const inkPages = async (n: number) => { const pdf = new PdfDocument('Title'); for (let i = 0; i < n; i++) pdf.addPage(533, 800); return pdf.build(); };
		const merge = async (bytes: Uint8Array, pages: NotebookPage[]) => PDFDocument.load(await mergeWithOriginals(await inkPages(pages.length), pages, async () => bytes));
		it('the title of the notebook, not that of the original', async () => assert.equal((await merge(await original(['X']), [slide(1)])).getTitle(), 'Title'));
		it('scripts that run when the original opens are left behind', async () => {
			const doc = await PDFDocument.create();
			doc.addPage([400, 600]);
			doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert(1)') }));
			doc.addJavaScript('evil', 'app.alert(2)');
			const out = await merge(await doc.save(), [slide(1)]);
			assert.equal(out.catalog.has(PDFName.of('OpenAction')), false);
			assert.equal(out.catalog.has(PDFName.of('Names')), false);
		});
		it('highlights made in another PDF program stay', async () => {
			const bytes = await original(['X'], (p) => p.node.set(PDFName.of('Annots'), p.doc.context.obj([p.doc.context.register(p.doc.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [0, 0, 9, 9] }))])));
			assert.equal((await merge(bytes, [slide(1)])).getPage(0).node.Annots()?.size(), 1);
		});
		it('a page whose only links jump inside the original has no links left', async () => {
			const bytes = await original(['X', 'Y'], (p, i) => { if (i === 0) p.node.set(PDFName.of('Annots'), p.doc.context.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], Dest: 'chapter' }])); });
			assert.equal((await merge(bytes, [slide(1)])).getPage(0).node.Annots()?.size() ?? 0, 0);
		});
		it('an original page without any content works', async () => {
			const doc = await PDFDocument.create();
			doc.addPage([400, 600]);
			assert.equal((await merge(await doc.save(), [slide(1)])).getPageCount(), 1);
		});
		it('damaged link entries do not stop the export', async () => {
			const bytes = await original(['X'], (p) => p.node.set(PDFName.of('Annots'), p.doc.context.obj([null, 5, { Subtype: 'Link' }, { Subtype: 'Link', A: 7 }])));
			assert.equal((await merge(bytes, [slide(1)])).getPageCount(), 1);
		});
		it('one original on many pages is read once', async () => {
			let reads = 0;
			const bytes = await original(['A', 'B', 'C']);
			const pages = [1, 2, 3, 2, 2].map((n) => slide(n));
			const out = await PDFDocument.load(await mergeWithOriginals(await inkPages(5), pages, async () => { reads++; return bytes; }));
			assert.deepEqual([reads, out.getPageCount()], [1, 5]);
			assert.ok(commands(out.getPage(4)).toUpperCase().includes(hex('B')));
		});
		it('only the PDFs that are shown are checked for a lock', async () => {
			const asked: string[] = [];
			const bytes = await original(['X']);
			await unreadablePdfs([slide(1), slide(2), slide(1, { background: 'ruled', pdf: { path: 'unused.pdf', page: 1 } }), page()], async (p) => { asked.push(p); return bytes; });
			assert.deepEqual(asked, ['a.pdf']);
		});
	});

	// ----------------------------------------------------
	// Where it is saved
	// ----------------------------------------------------

	interface Desk { existing: Set<string>; written: Map<string, number>; asked: Record<string, unknown>[]; answer: { canceled: boolean; filePath?: string; filePaths: string[] }; shown: string[]; folders: string[] }
	function desktop(answer: Partial<Desk['answer']> = {}): Desk {
		const d: Desk = { existing: new Set(), written: new Map(), asked: [], answer: { canceled: false, filePaths: [], ...answer }, shown: [], folders: [] };
		const ask = async (o: Record<string, unknown>) => { d.asked.push(o); return d.answer; };
		const modules: Record<string, unknown> = {
			electron: { remote: { dialog: { showSaveDialog: ask, showOpenDialog: ask }, shell: { showItemInFolder: (p: string) => void d.shown.push(p) }, app: { getPath: () => '/home/me/Downloads' } } },
			fs: { existsSync: (p: string) => d.existing.has(p), promises: { writeFile: async (p: string, x: Uint8Array) => void d.written.set(p, x.length), mkdir: async (p: string) => void d.folders.push(p) } },
			path: { join: (...p: string[]) => p.join('/'), dirname: (p: string) => p.slice(0, p.lastIndexOf('/')) },
		};
		Platform.isDesktopApp = true;
		(g.window as Record<string, unknown>).require = (id: string) => modules[id];
		return d;
	}
	function memory(app: App, start?: unknown) {
		const store: Record<string, unknown> = { last: start };
		Object.assign(app, { loadLocalStorage: () => store.last ?? null, saveLocalStorage: (_k: string, v: unknown) => { store.last = v; } });
		return store;
	}
	afterEach(() => { Platform.isDesktopApp = false; });
	const data = new Uint8Array([1, 2, 3]).buffer;

	describe('saving on the computer', () => {
		it('the dialog suggests the name in the downloads folder and asks before overwriting', async () => {
			const d = desktop({ filePath: '/x/Mathe.pdf' });
			const { app } = vaultWith();
			memory(app);
			await chooseExportTarget(app, mathe(), 'Mathe', 'pdf', false);
			assert.equal(d.asked[0]!.defaultPath, '/home/me/Downloads/Mathe.pdf');
			assert.ok((d.asked[0]!.properties as string[]).includes('showOverwriteConfirmation'));
		});
		it('the file goes exactly where the user chose', async () => {
			const d = desktop({ filePath: '/x/My notes.pdf' });
			const { app } = vaultWith();
			const store = memory(app);
			const target = (await chooseExportTarget(app, mathe(), 'Mathe', 'pdf', false))!;
			await target.write('Mathe.pdf', data);
			target.reveal!();
			assert.deepEqual([[...d.written], target.location(), d.shown, store.last], [[['/x/My notes.pdf', 3]], '/x/My notes.pdf', ['/x/My notes.pdf'], '/x']);
		});
		it('the last used folder is suggested next time, but not when it is gone', async () => {
			const d = desktop({ filePath: '/x/a.pdf' });
			d.existing.add('/usb');
			const { app } = vaultWith();
			memory(app, '/usb');
			await chooseExportTarget(app, mathe(), 'M', 'pdf', false);
			d.existing.clear();
			await chooseExportTarget(app, mathe(), 'M', 'pdf', false);
			assert.deepEqual(d.asked.map((a) => a.defaultPath), ['/usb/M.pdf', '/home/me/Downloads/M.pdf']);
		});
		it('a chosen name without ending gets one', async () => {
			desktop({ filePath: '/x/notes' });
			const { app } = vaultWith();
			memory(app);
			assert.equal((await chooseExportTarget(app, mathe(), 'M', 'png', false))!.location(), '/x/notes.png');
		});
		it('adding the ending never hits an existing file', async () => {
			desktop({ filePath: '/x/notes' }).existing.add('/x/notes.pdf');
			const { app } = vaultWith();
			memory(app);
			assert.equal((await chooseExportTarget(app, mathe(), 'M', 'pdf', false))!.location(), '/x/notes 2.pdf');
		});
		it('an ending in capitals is accepted', async () => {
			desktop({ filePath: '/x/NOTES.PDF' });
			const { app } = vaultWith();
			memory(app);
			assert.equal((await chooseExportTarget(app, mathe(), 'M', 'pdf', false))!.location(), '/x/NOTES.PDF');
		});
		for (const several of [false, true]) {
			it(`cancelling the dialog for ${several ? 'a folder' : 'a file'} saves nothing and remembers nothing`, async () => {
				const d = desktop({ canceled: true, filePath: '/x/a.pdf', filePaths: ['/x'] });
				const { app } = vaultWith();
				const store = memory(app, '/old');
				assert.equal(await chooseExportTarget(app, mathe(), 'M', 'png', several), null);
				assert.deepEqual([d.folders, store.last], [[], '/old']);
			});
		}
		it('several images go into a new folder of their own', async () => {
			const d = desktop({ filePaths: ['/x'] });
			d.existing.add('/x/Mathe');
			const { app } = vaultWith();
			memory(app);
			const target = (await chooseExportTarget(app, mathe(), 'Mathe', 'png', true))!;
			await target.write('Mathe - Page 1.png', data);
			assert.deepEqual([d.folders, [...d.written.keys()], target.location()], [['/x/Mathe 2'], ['/x/Mathe 2/Mathe - Page 1.png'], '/x/Mathe 2']);
		});
		it('without access to the system dialog the export goes into the vault', () => {
			assert.equal(savesToComputer(), false);
			Platform.isDesktopApp = true;
			assert.equal(savesToComputer(), false, 'no require');
			(g.window as Record<string, unknown>).require = () => { throw new Error('blocked'); };
			assert.equal(savesToComputer(), false);
			(g.window as Record<string, unknown>).require = () => ({});
			assert.equal(savesToComputer(), false, 'no remote');
		});
	});

	describe('saving on a tablet or phone', () => {
		it('the file goes next to the notebook', async () => {
			const { app, bytes } = vaultWith({}, ['Uni/']);
			const target = (await chooseExportTarget(app, mathe(), 'Mathe', 'pdf', false))!;
			await target.write('Mathe.pdf', data);
			assert.deepEqual([[...bytes.keys()], target.location(), target.reveal], [['Uni/Mathe.pdf'], 'Uni/Mathe.pdf', undefined]);
		});
		it('an earlier export and an imported PDF of that name are not overwritten', async () => {
			const { app, bytes } = vaultWith({ 'Uni/Mathe.pdf': new Uint8Array(9) });
			const target = (await chooseExportTarget(app, mathe(), 'Mathe', 'pdf', false))!;
			await target.write('Mathe.pdf', data);
			assert.equal(target.location(), 'Uni/Mathe 2.pdf');
			assert.equal(bytes.get('Uni/Mathe.pdf')!.length, 9);
		});
		it('several images go into a folder next to the notebook', async () => {
			const { app, bytes } = vaultWith({}, ['Uni/Mathe/']);
			const target = (await chooseExportTarget(app, mathe(), 'Mathe', 'png', true))!;
			await target.write('Mathe - Page 1.png', data);
			await target.write('Mathe - Page 2.png', data);
			assert.deepEqual([...bytes.keys()], ['Uni/Mathe 2/Mathe - Page 1.png', 'Uni/Mathe 2/Mathe - Page 2.png']);
			assert.equal(target.location(), 'Uni/Mathe 2');
		});
		it('a notebook in the top folder exports into the top folder', async () => {
			const { app, bytes } = vaultWith();
			const notebook = Object.assign(file('Mathe.bnp'), { parent: { path: '/' } }) as unknown as TFile;
			await (await chooseExportTarget(app, notebook, 'Mathe', 'pdf', false))!.write('Mathe.pdf', data);
			assert.deepEqual([...bytes.keys()], ['Mathe.pdf']);
		});
		it('dots in the notebook name do not break the ending', async () => {
			const { app, bytes } = vaultWith({ 'Uni/v1.2.pdf': new Uint8Array(1) });
			await (await chooseExportTarget(app, mathe(), 'v1.2', 'pdf', false))!.write('v1.2.pdf', data);
			assert.ok(bytes.has('Uni/v1.2 2.pdf'));
		});
	});

	// ----------------------------------------------------
	// The export dialog
	// ----------------------------------------------------

	describe('the export dialog', () => {
		type Row = { name: string; controls: { value: unknown; change: (v: unknown) => void }[] };
		function dialog(pages: NotebookPage[], current: NotebookPage | undefined, choice: 'all' | 'current' | 'custom', app = vaultWith({}, ['Uni/']).app) {
			const el = new FakeElement();
			g.createFragment = (f: (e: FakeElement) => void) => { const x = new FakeElement(); f(x); return Object.assign(x, { toString: () => x.children.map((c) => c.textContent).join(' ') }); };
			const all = Setting as unknown as { all: Row[] };
			const from = all.all.length;
			const modal = new ExportModal(app, mathe(), pages, current, choice);
			let closed = 0;
			Object.assign(modal, { contentEl: el, close: () => void closed++ });
			modal.onOpen();
			const rows = all.all.slice(from);
			(Notice as unknown as { shown: string[] }).shown = [];
			const notices = () => (Notice as unknown as { shown: string[] }).shown;
			return {
				rows, notices, closed: () => closed,
				set: (row: number, v: unknown) => rows[row]!.controls[0]!.change(v),
				async press() {
					el.findAll('mod-cta')[0]!.listeners.get('click')!.forEach((f) => f({}));
					for (let i = 0; i < 100 && closed && !notices().some((n) => /Exported|failed/.test(n)); i++) await new Promise((r) => setTimeout(r, 2));
				},
			};
		}
		const FORMAT = 0, PAGES = 1, RANGE = 2, PATTERN = 3, TAPE = 4;

		it('starts as PDF of all pages with lines and without tape', () => {
			const d = dialog(numbered(1, 2), undefined, 'all');
			assert.deepEqual([FORMAT, PAGES, PATTERN, TAPE].map((r) => d.rows[r]!.controls[0]!.value), ['pdf', 'all', true, false]);
		});
		it('export writes the file and says where it is', async () => {
			const v = vaultWith({}, ['Uni/']);
			const d = dialog(numbered(1, 2), undefined, 'all', v.app);
			await d.press();
			assert.equal(d.closed(), 1);
			assert.equal((await PDFDocument.load(v.bytes.get('Uni/Mathe.pdf')!)).getPageCount(), 2);
			assert.ok(d.notices().includes('Exported: Uni/Mathe.pdf'), d.notices().join('|'));
		});
		it('the current page alone is exported under its number', async () => {
			const v = vaultWith({}, ['Uni/']);
			const pages = numbered(1, 2, 3);
			await dialog(pages, pages[1], 'current', v.app).press();
			assert.deepEqual([...v.bytes.keys()], ['Uni/Mathe - Page 2.pdf']);
		});
		it('selected pages as images make one file per page in a folder', async () => {
			const v = vaultWith({}, ['Uni/']);
			const d = dialog(numbered(1, 2, 3, 4), undefined, 'all', v.app);
			d.set(FORMAT, 'png');
			d.set(PAGES, 'custom');
			d.set(RANGE, '4, 1-2');
			await d.press();
			assert.deepEqual([...v.bytes.keys()], [1, 2, 4].map((n) => `Uni/Mathe - Page 1, 2, 4/Mathe - Page ${n}.png`));
		});
		for (const typed of ['', '9', 'x']) {
			it(`the selection ${JSON.stringify(typed)} shows a hint and keeps the dialog open`, async () => {
				const d = dialog(numbered(1, 2), undefined, 'custom');
				d.set(RANGE, typed);
				await d.press();
				assert.equal(d.closed(), 0);
				assert.deepEqual(d.notices(), ['Please enter existing pages, e.g. 1-3, 5.']);
			});
		}
		it('switching lines off and tape on reaches the file', async () => {
			const v = vaultWith({}, ['Uni/']);
			const p = page({ background: 'ruled', tapes: [{ id: 'x', points: line().points, width: 40, color: '#ff0000', strokes: [] }] });
			const d = dialog([p], p, 'all', v.app);
			d.set(PATTERN, false);
			d.set(TAPE, true);
			await d.press();
			const text = commands((await PDFDocument.load(v.bytes.get('Uni/Mathe.pdf')!)).getPage(0));
			assert.match(text, /1 0 0 RG/);
			assert.doesNotMatch(text, /0\.886 0\.91 0\.941 RG/);
		});
		it('a failed export tells the reason and leaves no file', async () => {
			const v = vaultWith({}, ['Uni/']);
			const d = dialog([slide(1, { pdf: { path: 'gone.pdf', page: 1 } })], undefined, 'all', v.app);
			await d.press();
			assert.ok(d.notices().some((n) => /Export failed: .*gone\.pdf/.test(n)), d.notices().join('|'));
			assert.equal(v.bytes.size, 0);
		});
		it('cancelling the save dialog is silent and exports nothing', async () => {
			const desk = desktop({ canceled: true });
			const v = vaultWith({}, ['Uni/']);
			memory(v.app);
			const d = dialog(numbered(1), undefined, 'all', v.app);
			await d.press();
			assert.deepEqual([d.notices(), desk.written.size, v.bytes.size], [[], 0, 0]);
		});
	});
});

// ----------------------------------------------------
// Importing PDFs
// ----------------------------------------------------

type FakePage = { view: [number, number, number, number]; rotate: number };
/** A stand-in for Obsidian's PDF.js: every PDF has these pages, or fails with this error. */
function pdfJs(app: App, pages: FakePage[] | Error) {
	const log = { opened: 0, destroyed: 0, rendered: [] as number[], data: [] as Uint8Array[] };
	const lib = {
		getDocument: ({ data }: { data: Uint8Array }) => {
			log.opened++;
			log.data.push(data);
			if (pages instanceof Error) return { promise: Promise.reject(pages) };
			return { promise: Promise.resolve({
				numPages: pages.length, destroy: async () => void log.destroyed++,
				getPage: async (n: number) => ({ ...pages[n - 1]!, getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 200 * scale }), render: () => { log.rendered.push(n); return { promise: Promise.resolve() }; } }),
			}) };
		},
	};
	(pdfSourceFor(app) as unknown as { lib: unknown }).lib = Promise.resolve(lib);
	return log;
}
const sheets = (n: number): FakePage[] => Array.from({ length: n }, () => ({ view: [0, 0, 600, 750], rotate: 0 }));
const lockedError = () => Object.assign(new Error('No password given'), { name: 'PasswordException' });

function library(paths: string[], pages: FakePage[] | Error = sheets(3)) {
	const v = fakeVault(paths);
	const vault = (v.app as unknown as { vault: Record<string, unknown> }).vault;
	const reads: string[] = [];
	vault.readBinary = async (f: TFile) => { reads.push(f.path); return new ArrayBuffer(8); };
	const plugin = { app: v.app, settings: { notebooksFolder: 'Notebooks' } } as unknown as BetterNotebookPlugin;
	const log = pdfJs(v.app, pages);
	const all = () => { const out: string[] = []; const walk = (p: string) => { const n = v.get(p) as unknown as { children?: { path: string }[] }; n.children?.forEach((c) => { out.push(c.path); walk(c.path); }); }; walk('/'); return out.sort(); };
	return { ...v, vault, plugin, log, reads, all, file: (p: string) => v.get(p) as TFile, pagesOf: (p: string) => NotebookEngine.deserialize(v.read(p)!).pages };
}

describe('importing a PDF', () => {
	const fromComputer = (name = 'Skript.pdf'): ImportOptions => ({ source: { name, data: new ArrayBuffer(8) }, mode: 'new', range: '' });
	const errors: unknown[] = [];
	const saved = console.error;
	before(() => { console.error = (...a: unknown[]) => void errors.push(a); });
	after(() => { console.error = saved; });

	it('a PDF from the computer becomes a notebook with one page per PDF page', async () => {
		const l = library(['Notebooks/']);
		const made = await importPdf(l.plugin, fromComputer());
		assert.equal(made.path, 'Notebooks/Skript.bnp');
		assert.deepEqual(l.pagesOf(made.path).map((p) => [p.pageNumber, p.background, p.pdf]), [1, 2, 3].map((n) => [n, 'pdf', { path: 'Notebooks/Skript.pdf', page: n }]));
	});
	it('only the chosen pages are imported, in PDF order', async () => {
		const l = library(['Notebooks/'], sheets(9));
		const made = await importPdf(l.plugin, { ...fromComputer(), range: '7, 2-3' });
		assert.deepEqual(l.pagesOf(made.path).map((p) => p.pdf!.page), [2, 3, 7]);
	});
	it('landscape slides and turned pages keep their shape', async () => {
		const l = library(['Notebooks/'], [{ view: [0, 0, 720, 405], rotate: 0 }, { view: [0, 0, 600, 750], rotate: 90 }, { view: [50, 50, 350, 450], rotate: 180 }]);
		const made = await importPdf(l.plugin, fromComputer());
		assert.deepEqual(l.pagesOf(made.path).map((p) => [p.size!.width, p.size!.height, p.orientation]), [[960, 540, 'landscape'], [1000, 800, 'landscape'], [400, 533, 'portrait']]);
	});
	it('importing the same PDF twice gives a second notebook and a second copy', async () => {
		const l = library(['Notebooks/']);
		await importPdf(l.plugin, fromComputer());
		const second = await importPdf(l.plugin, fromComputer());
		assert.equal(second.path, 'Notebooks/Skript 2.bnp');
		assert.equal(l.pagesOf(second.path)[0]!.pdf!.path, 'Notebooks/Skript 2.pdf');
	});
	it('a vault PDF outside is moved in, one already inside stays in its folder with its notebook', async () => {
		const l = library(['Notebooks/Mathe/In.pdf', 'Downloads/Out.pdf']);
		const inside = await importPdf(l.plugin, { source: { vaultFile: l.file('Notebooks/Mathe/In.pdf') }, mode: 'new', range: '' });
		const outside = await importPdf(l.plugin, { source: { vaultFile: l.file('Downloads/Out.pdf') }, mode: 'new', range: '' });
		assert.deepEqual([inside.path, outside.path], ['Notebooks/Mathe/In.bnp', 'Notebooks/Out.bnp']);
		assert.ok(l.get('Notebooks/Mathe/In.pdf') && l.get('Notebooks/Out.pdf') && !l.get('Downloads/Out.pdf'));
	});
	it('inserting puts the pages into the open notebook and creates no new one', async () => {
		const l = library(['Notebooks/Mathe/A.bnp']);
		const got: unknown[] = [];
		const view: ImportView = { file: l.file('Notebooks/Mathe/A.bnp'), insertPdfPages: (path, pages) => void got.push(path, pages.map((p) => p.page)) };
		const result = await importPdf(l.plugin, { ...fromComputer(), mode: 'insert', range: '2-3', view });
		assert.equal(result, view.file);
		assert.deepEqual(got, ['Notebooks/Mathe/Skript.pdf', [2, 3]]);
		assert.deepEqual(l.all().filter((p) => p.endsWith('.bnp')), ['Notebooks/Mathe/A.bnp']);
	});
	it('a new notebook is made even while another one is open', async () => {
		const l = library(['Notebooks/Mathe/A.bnp']);
		const view: ImportView = { file: l.file('Notebooks/Mathe/A.bnp'), insertPdfPages: () => assert.fail('inserted') };
		assert.equal((await importPdf(l.plugin, { ...fromComputer(), view })).basename, 'Skript');
	});
	it('importing renders no page: only sizes are read', async () => {
		const l = library(['Notebooks/'], sheets(200));
		await importPdf(l.plugin, fromComputer());
		assert.deepEqual(l.log.rendered, []);
	});
	it('a PDF from the computer is closed again after reading its sizes', async () => {
		const l = library(['Notebooks/']);
		await importPdf(l.plugin, fromComputer());
		assert.deepEqual([l.log.opened, l.log.destroyed], [1, 1]);
	});
	it('the bytes that are stored are not those given to the PDF reader (it may empty them)', async () => {
		const l = library(['Notebooks/']);
		const source = { name: 'a.pdf', data: new Uint8Array([1, 2, 3]).buffer };
		await importPdf(l.plugin, { source, mode: 'new', range: '' });
		assert.notEqual(l.log.data[0]!.buffer, source.data);
		assert.deepEqual([...l.log.data[0]!], [1, 2, 3]);
	});

	const untouched = ['Downloads', 'Downloads/Out.pdf', 'Notebooks'];
	const fails: [string, FakePage[] | Error, string, RegExp][] = [
		['a password-protected PDF', lockedError(), '', /password-protected/],
		['a broken PDF', new Error('Invalid PDF structure.'), '', /could not be imported: Invalid PDF structure/],
		['a page selection beyond the end', sheets(3), '2-9', /existing pages/],
		['a page selection that is no selection', sheets(3), 'one', /existing pages/],
	];
	for (const [name, pages, range, message] of fails) {
		it(`${name} is refused with a message; nothing is moved or created`, async () => {
			const l = library(['Notebooks/', 'Downloads/Out.pdf'], pages);
			(Notice as unknown as { shown: string[] }).shown = [];
			assert.equal(await runImport(l.plugin, { source: { vaultFile: l.file('Downloads/Out.pdf') }, mode: 'new', range }), null);
			assert.match((Notice as unknown as { shown: string[] }).shown.join('|'), message);
			assert.deepEqual(l.all(), untouched);
		});
	}
	it('a locked PDF from the computer is recognised as locked too', async () => {
		await assert.rejects(importPdf(library(['Notebooks/'], lockedError()).plugin, fromComputer()), PdfLockedError);
	});
	it('a wrong selection for a PDF from the computer copies nothing into the vault', async () => {
		const l = library(['Notebooks/']);
		await assert.rejects(importPdf(l.plugin, { ...fromComputer(), range: '4' }), PdfRangeError);
		assert.deepEqual(l.all(), ['Notebooks']);
	});
	it('inserting without an open notebook copies nothing', async () => {
		const l = library(['Notebooks/']);
		await assert.rejects(importPdf(l.plugin, { ...fromComputer(), mode: 'insert', view: { file: null, insertPdfPages: () => undefined } }));
		assert.deepEqual(l.all(), ['Notebooks']);
	});
	it('a successful import names the notebook', async () => {
		(Notice as unknown as { shown: string[] }).shown = [];
		await runImport(library(['Notebooks/']).plugin, fromComputer());
		assert.deepEqual((Notice as unknown as { shown: string[] }).shown, ['PDF imported into: Skript']);
	});
	const names: [string, string][] = [
		['../../../evil.pdf', 'PDF'], ['..\\..\\evil.pdf', 'PDF'], ['.hidden.pdf', 'PDF'], ['.pdf', 'PDF'], ['a/b:c.PDF', 'a_b_c'], ['Skript.pdf.pdf', 'Skript.pdf'], ['<img onerror=x>.pdf', '_img onerror=x_'],
	];
	for (const [name, stored] of names) {
		it(`a computer file called ${JSON.stringify(name)} stays inside the notebooks folder`, async () => {
			const l = library(['Notebooks/']);
			await importPdf(l.plugin, fromComputer(name));
			assert.deepEqual(l.all(), ['Notebooks', `Notebooks/${stored}.bnp`, `Notebooks/${stored}.pdf`]);
		});
	}
	it('a PDF whose folder only begins like the notebooks folder counts as outside', () => {
		assert.equal(importTarget(null, 'Notebooks-old/a.pdf', 'Notebooks'), 'Notebooks');
		assert.equal(importTarget(null, 'a.pdf', 'Notebooks'), 'Notebooks');
	});
});

// ----------------------------------------------------
// Renamed PDFs
// ----------------------------------------------------

describe('PDFs that are renamed or moved', () => {
	const using = (...paths: string[]) => {
		const e = new NotebookEngine();
		for (const p of paths) e.insertPdfPages(null, p, [{ page: 1, size: { width: 9, height: 9 } }]);
		return e.getDocument();
	};
	const used = (d: { pages: NotebookPage[] }) => d.pages.flatMap((p) => (p.pdf ? [p.pdf.path] : []));
	it('a similar file name is not touched', () => {
		const d = using('N/a.pdf', 'N/a.pdf.pdf', 'N/aa.pdf', 'n/a.pdf');
		assert.equal(rewritePdfPaths(d, 'N/a.pdf', 'N/b.pdf'), true);
		assert.deepEqual(used(d), ['N/b.pdf', 'N/a.pdf.pdf', 'N/aa.pdf', 'n/a.pdf']);
	});
	it('a renamed folder far above is followed, a folder with a similar name is not', () => {
		const d = using('Uni/S1/x/a.pdf', 'Uni/S10/a.pdf');
		rewritePdfPaths(d, 'Uni/S1', 'Archive/One');
		assert.deepEqual(used(d), ['Archive/One/x/a.pdf', 'Uni/S10/a.pdf']);
	});
	it('a page that shows lines at the moment follows too, so switching back works', () => {
		const d = using('a.pdf');
		d.pages[1]!.background = 'ruled' as PageBackground;
		rewritePdfPaths(d, 'a.pdf', 'b.pdf');
		assert.deepEqual(used(d), ['b.pdf']);
	});
	it('dollar signs and other special characters in the new name are kept', () => {
		const d = using('dir/a.pdf');
		rewritePdfPaths(d, 'dir', 'B $& $1 (x)');
		assert.deepEqual(used(d), ['B $& $1 (x)/a.pdf']);
	});
	function store(notebooks: Record<string, string>) {
		const v = fakeVault(['Notebooks/']);
		for (const [p, d] of Object.entries(notebooks)) v.write(p, d);
		return { ...v, store: new NotebookStore(v.app, { settings: { notebooksFolder: 'Notebooks' } } as unknown as BetterNotebookPlugin) };
	}
	it('notebooks in all subfolders follow; the rest of their content is unchanged', async () => {
		const doc = using('a.pdf');
		const s = store({ 'Notebooks/x/y/N.bnp': JSON.stringify(doc), 'Notebooks/M.bnp': JSON.stringify(doc) });
		assert.equal(await s.store.rewritePdfReferences('a.pdf', 'b.pdf'), 2);
		const after = JSON.parse(s.read('Notebooks/x/y/N.bnp')!) as typeof doc;
		assert.deepEqual(used(after), ['b.pdf']);
		rewritePdfPaths(after, 'b.pdf', 'a.pdf');
		assert.deepEqual(after, JSON.parse(JSON.stringify(doc)));
	});
	it('a notebook that only mentions the name in its text is not rewritten', async () => {
		const doc = using();
		doc.pages[0]!.title = 'see a.pdf';
		const s = store({ 'Notebooks/N.bnp': JSON.stringify(doc) });
		assert.equal(await s.store.rewritePdfReferences('a.pdf', 'b.pdf'), 0);
		assert.deepEqual(s.writes, []);
	});
	it('a damaged notebook is left exactly as it is and does not stop the others', async () => {
		const s = store({ 'Notebooks/Bad.bnp': '{"pages":[{"pdf":{"path":"a.pdf"', 'Notebooks/Good.bnp': JSON.stringify(using('a.pdf')) });
		assert.equal(await s.store.rewritePdfReferences('a.pdf', 'b.pdf'), 1);
		assert.equal(s.read('Notebooks/Bad.bnp'), '{"pages":[{"pdf":{"path":"a.pdf"');
	});
	it('a PDF with quotation marks in its name is followed', { todo: 'BUG: rewritePdfReferences looks for the raw path in the JSON text, where quotes are escaped; the notebook loses its PDF' }, async () => {
		const s = store({ 'Notebooks/N.bnp': JSON.stringify(using('Skript "neu".pdf')) });
		assert.equal(await s.store.rewritePdfReferences('Skript "neu".pdf', 'b.pdf'), 1);
	});
	it('a missing page entry in a notebook does not stop the others from following', { todo: 'BUG: rewritePdfPaths reads page.pdf of a null page; the error ends the update for all later notebooks' }, async () => {
		const doc = using('a.pdf') as unknown as { pages: unknown[] };
		doc.pages.unshift(null);
		const s = store({ 'Notebooks/Bad.bnp': JSON.stringify(doc), 'Notebooks/Good.bnp': JSON.stringify(using('a.pdf')) });
		await s.store.rewritePdfReferences('a.pdf', 'b.pdf').catch(() => undefined);
		assert.deepEqual(used(JSON.parse(s.read('Notebooks/Good.bnp')!) as { pages: NotebookPage[] }), ['b.pdf']);
	});
});

// ----------------------------------------------------
// Showing PDF pages
// ----------------------------------------------------

describe('showing PDF pages', () => {
	const saved = g.createEl;
	before(() => { g.createEl = () => { const rec = recordingContext(); return { width: 0, height: 0, rec, getContext: () => rec.ctx }; }; });
	after(() => { g.createEl = saved; });
	const ref = (n = 1, path = 'a.pdf') => ({ path, page: n });
	const source = (pages: FakePage[] | Error = sheets(40)) => { const l = library(['a.pdf', 'b.pdf'], pages); return { ...l, source: pdfSourceFor(l.app) }; };

	it('a page is rendered at the asked sharpness on white paper', async () => {
		const s = source();
		const c = (await s.source.render(ref(), 1.5)) as unknown as Canvas;
		assert.deepEqual([c.width, c.height], [200, 400]);
		const [paper] = c.rec.calls;
		assert.deepEqual([paper!.op, paper!.fillStyle, paper!.args], ['fillRect', '#ffffff', [0, 0, 200, 400]]);
	});
	it('showing a page again does not render again; another sharpness does', async () => {
		const s = source();
		const first = await s.source.render(ref(), 1);
		assert.equal(await s.source.render(ref(), 1), first);
		await s.source.render(ref(), 2);
		assert.deepEqual(s.log.rendered, [1, 1]);
	});
	it('two views asking at the same time share one render', async () => {
		const s = source();
		const [a, b] = await Promise.all([s.source.render(ref(), 1), s.source.render(ref(), 1)]);
		assert.equal(a, b);
		assert.equal(s.log.rendered.length, 1);
	});
	it('scrolling through 40 pages keeps only the last dozen in memory', async () => {
		const s = source();
		for (let n = 1; n <= 40; n++) await s.source.render(ref(n), 1);
		await s.source.render(ref(40), 1);
		await s.source.render(ref(29), 1);
		assert.equal(s.log.rendered.length, 40);
		await s.source.render(ref(28), 1);
		assert.equal(s.log.rendered.length, 41);
	});
	it('a page looked at again stays longer than one that was not', async () => {
		const s = source();
		for (let n = 1; n <= 12; n++) await s.source.render(ref(n), 1);
		await s.source.render(ref(1), 1);
		await s.source.render(ref(13), 1);
		s.log.rendered.length = 0;
		await s.source.render(ref(1), 1);
		await s.source.render(ref(2), 1);
		assert.deepEqual(s.log.rendered, [2]);
	});
	it('very large renders are limited by their pixels, not only by their number', async () => {
		const s = source();
		for (let n = 1; n <= 3; n++) await s.source.render(ref(n), 25);
		s.log.rendered.length = 0;
		await s.source.render(ref(3), 25);
		await s.source.render(ref(1), 25);
		assert.deepEqual(s.log.rendered, [1]);
	});
	it('previews do not push large pages out of memory', async () => {
		const s = source();
		const big = await s.source.render(ref(1), 1);
		for (let n = 1; n <= 40; n++) await s.source.render(ref(n), 0.1, { cache: false });
		assert.equal(await s.source.render(ref(1), 1), big);
	});
	for (const n of [0, -1, 41]) {
		it(`page ${n} of a 40-page PDF is an error, not a wrong page`, async () => {
			await assert.rejects(source().source.render(ref(n), 1), /not in a\.pdf/);
		});
	}
	it('a missing PDF is reported by name, and works once the file is there', async () => {
		const s = source();
		await assert.rejects(s.source.info('new.pdf'), (e: Error) => e instanceof PdfMissingError && e.message === 'new.pdf');
		await (s.vault.createBinary as (p: string, d: ArrayBuffer) => Promise<unknown>)('new.pdf', new ArrayBuffer(1));
		assert.equal((await s.source.info('new.pdf')).pageCount, 40);
	});
	it('a path that is a folder or leaves the vault is a missing PDF', async () => {
		const s = library(['dir/a.pdf']);
		for (const p of ['dir', '../secret.pdf', '/etc/passwd', '']) await assert.rejects(pdfSourceFor(s.app).bytes(p), PdfMissingError, p);
		assert.deepEqual(s.reads, []);
	});
	it('a locked PDF is told apart from a broken one', async () => {
		await assert.rejects(source(lockedError()).source.info('a.pdf'), PdfLockedError);
		await assert.rejects(source(new Error('Invalid')).source.info('a.pdf'), (e) => !(e instanceof PdfLockedError));
	});
	it('a replaced PDF is read again and shown new', async () => {
		const s = source();
		const old = await s.source.render(ref(), 1);
		s.source.forget('a.pdf');
		assert.notEqual(await s.source.render(ref(), 1), old);
		assert.deepEqual(s.reads, ['a.pdf', 'a.pdf']);
	});
	it('replacing one PDF keeps the pages of another', async () => {
		const s = source();
		const other = await s.source.render(ref(1, 'b.pdf'), 1);
		s.source.forget('a.pdf');
		assert.equal(await s.source.render(ref(1, 'b.pdf'), 1), other);
	});
	it('a PDF replaced while its page is being rendered is shown new afterwards', { todo: 'BUG: PdfSource.forget does not drop pending renders; the old picture is put into the cache after the change' }, async () => {
		const s = source();
		const running = s.source.render(ref(), 1);
		s.source.forget('a.pdf');
		const old = await running;
		assert.notEqual(await s.source.render(ref(), 1), old);
	});
	it('unloading the plugin closes every PDF', async () => {
		const s = source();
		await s.source.info('a.pdf');
		await s.source.info('b.pdf');
		disposePdfSource(s.app);
		await new Promise((r) => setTimeout(r, 0));
		assert.equal(s.log.destroyed, 2);
		assert.notEqual(pdfSourceFor(s.app), s.source);
		assert.ok(pdfSourceFor(s.app) instanceof PdfSource);
	});
});
