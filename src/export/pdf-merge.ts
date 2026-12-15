import { PDFArray, PDFDict, PDFDocument, PDFName, PDFPage, PDFRef, degrees } from 'pdf-lib';
import type { NotebookPage } from '../types';

interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * Where the upright annotation page goes on the unrotated original page:
 * origin and counter-clockwise rotation for pdf-lib's `drawPage`. The page's
 * `/Rotate` turns the result upright again in every PDF viewer.
 */
export function annotationPlacement(crop: Box, rotate: number): { x: number; y: number; rotate: number } {
	const r = (((Math.round(rotate / 90) % 4) + 4) % 4) * 90;
	switch (r) {
		case 90:
			return { x: crop.x + crop.width, y: crop.y, rotate: 90 };
		case 180:
			return { x: crop.x + crop.width, y: crop.y + crop.height, rotate: 180 };
		case 270:
			return { x: crop.x, y: crop.y + crop.height, rotate: 270 };
		default:
			return { x: crop.x, y: crop.y, rotate: 0 };
	}
}

/**
 * Removes links that jump inside the original document (`/Dest` or a GoTo
 * action): their targets are not in the export, and copying them would pull
 * other pages of the original into the file. Other annotations stay.
 */
function dropInternalLinks(page: PDFPage): void {
	const annots = page.node.lookup(PDFName.of('Annots'));
	if (!(annots instanceof PDFArray)) return;
	const kept = annots.asArray().filter((entry) => {
		const annot = entry instanceof PDFRef ? page.doc.context.lookup(entry) : entry;
		if (!(annot instanceof PDFDict)) return true;
		if (annot.get(PDFName.of('Subtype')) !== PDFName.of('Link')) return true;
		if (annot.has(PDFName.of('Dest'))) return false;
		const action = annot.lookup(PDFName.of('A'));
		return !(action instanceof PDFDict && action.get(PDFName.of('S')) === PDFName.of('GoTo'));
	});
	if (kept.length === annots.size()) return;
	if (kept.length === 0) page.node.delete(PDFName.of('Annots'));
	else page.node.set(PDFName.of('Annots'), page.doc.context.obj(kept));
}

/**
 * Builds the export: every page with a PDF background becomes a copy of its
 * original page with the annotation page on top; other pages are taken from
 * the annotation document as they are. `annotations` has one page per entry
 * of `pages`, in the same order. Each original is read once.
 */
export async function mergeWithOriginals(
	annotations: Uint8Array,
	pages: NotebookPage[],
	readPdf: (path: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
	const ink = await PDFDocument.load(annotations);
	const out = await PDFDocument.create();
	out.setTitle(ink.getTitle() ?? '');
	const originals = new Map<string, Promise<PDFDocument>>();
	const originalOf = (path: string) => {
		let doc = originals.get(path);
		if (!doc) {
			doc = readPdf(path).then((bytes) => PDFDocument.load(bytes, { ignoreEncryption: true }));
			originals.set(path, doc);
		}
		return doc;
	};

	for (let i = 0; i < pages.length; i++) {
		const ref = pages[i]!.background === 'pdf' ? pages[i]!.pdf : undefined;
		if (!ref) {
			const [copy] = await out.copyPages(ink, [i]);
			out.addPage(copy);
			continue;
		}
		const source = await originalOf(ref.path);
		const sourcePage = source.getPage(ref.page - 1);
		dropInternalLinks(sourcePage);
		const [copy] = await out.copyPages(source, [ref.page - 1]);
		const page = out.addPage(copy);

		const crop = page.getCropBox();
		const rotation = page.getRotation().angle;
		const quarter = Math.abs(Math.round(rotation / 90)) % 2 === 1;
		const place = annotationPlacement(crop, rotation);
		const embedded = await out.embedPage(ink.getPage(i));
		page.drawPage(embedded, {
			x: place.x,
			y: place.y,
			rotate: degrees(place.rotate),
			// The annotation page is the displayed page: width and height swap on quarter turns
			width: quarter ? crop.height : crop.width,
			height: quarter ? crop.width : crop.height,
		});
	}
	return out.save();
}
