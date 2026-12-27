import {
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFPage,
	PDFRef,
	degrees,
} from 'pdf-lib';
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
export function annotationPlacement(
	crop: Box,
	rotate: number,
): { x: number; y: number; rotate: number } {
	const r = (((Math.round(rotate / 90) % 4) + 4) % 4) * 90;
	switch (r) {
		case 90:
			return { x: crop.x + crop.width, y: crop.y, rotate: 90 };
		case 180:
			return {
				x: crop.x + crop.width,
				y: crop.y + crop.height,
				rotate: 180,
			};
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
		const annot =
			entry instanceof PDFRef ? page.doc.context.lookup(entry) : entry;
		if (!(annot instanceof PDFDict)) return true;
		if (annot.get(PDFName.of('Subtype')) !== PDFName.of('Link'))
			return true;
		if (annot.has(PDFName.of('Dest'))) return false;
		const action = annot.lookup(PDFName.of('A'));
		return !(
			action instanceof PDFDict &&
			action.get(PDFName.of('S')) === PDFName.of('GoTo')
		);
	});
	if (kept.length === annots.size()) return;
	if (kept.length === 0) page.node.delete(PDFName.of('Annots'));
	else page.node.set(PDFName.of('Annots'), page.doc.context.obj(kept));
}

/** The part of a page that PDF viewers show: the CropBox as far as it lies on the MediaBox. */
function visibleBox(page: PDFPage): Box {
	const media = upright(page.getMediaBox());
	const crop = upright(page.getCropBox());
	const x = Math.max(media.x, crop.x);
	const y = Math.max(media.y, crop.y);
	const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
	const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
	return width > 0 && height > 0 ? { x, y, width, height } : media;
}

/** A box may name any two opposite corners. */
function upright({ x, y, width, height }: Box): Box {
	return { x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height) };
}

/** Loads an original once per export; pdf-lib cannot decrypt, so encrypted ones are not loaded for copying. */
function originalsReader(readPdf: (path: string) => Promise<Uint8Array>) {
	const docs = new Map<string, Promise<PDFDocument | null>>();
	return (path: string) => {
		let doc = docs.get(path);
		if (!doc) {
			doc = readPdf(path)
				.then((bytes) =>
					PDFDocument.load(bytes, { ignoreEncryption: true }),
				)
				.then((d) => (d.isEncrypted ? null : d));
			docs.set(path, doc);
		}
		return doc;
	};
}

/**
 * PDFs used by `pages` that cannot be copied into the export: encrypted ones
 * (e.g. with an owner password that only restricts printing or copying).
 * The export draws those pages as pictures instead.
 */
export async function unreadablePdfs(
	pages: NotebookPage[],
	readPdf: (path: string) => Promise<Uint8Array>,
): Promise<Set<string>> {
	const original = originalsReader(readPdf);
	const out = new Set<string>();
	for (const path of new Set(
		pages.flatMap((p) =>
			p.background === 'pdf' && p.pdf ? [p.pdf.path] : [],
		),
	)) {
		if (!(await original(path))) out.add(path);
	}
	return out;
}

/**
 * Builds the export: every page with a PDF background becomes a copy of its
 * original page with the annotation page on top; other pages, and pages whose
 * original is encrypted, are taken from the annotation document as they are.
 * `annotations` has one page per entry of `pages`, in the same order. Each
 * original is read once, and pages of one original are copied together so
 * their shared fonts and images are in the file once.
 * With `allowMissing`, a page its original does not have (a shorter PDF took
 * its place) is taken from the annotation document too.
 */
export async function mergeWithOriginals(
	annotations: Uint8Array,
	pages: NotebookPage[],
	readPdf: (path: string) => Promise<Uint8Array>,
	allowMissing = false,
): Promise<Uint8Array> {
	const ink = await PDFDocument.load(annotations);
	const out = await PDFDocument.create();
	out.setTitle(ink.getTitle() ?? '');
	const original = originalsReader(readPdf);

	// Copy the original pages: one copyPages call per original and round; a
	// page used twice is copied again in the next round (a call returns the
	// same page object for the same index)
	const copies = new Map<number, PDFPage>();
	const byPath = new Map<string, { index: number; page: number }[]>();
	pages.forEach((p, index) => {
		if (p.background !== 'pdf' || !p.pdf) return;
		const list = byPath.get(p.pdf.path) ?? [];
		list.push({ index, page: p.pdf.page });
		byPath.set(p.pdf.path, list);
	});
	for (const [path, all] of byPath) {
		const source = await original(path);
		if (!source) continue;
		const count = source.getPageCount();
		const uses = allowMissing ? all.filter(({ page: n }) => Number.isInteger(n) && n >= 1 && n <= count) : all;
		for (const n of new Set(uses.map((u) => u.page)))
			dropInternalLinks(source.getPage(n - 1));
		let left = uses;
		while (left.length) {
			const round: typeof uses = [];
			const later: typeof uses = [];
			const seen = new Set<number>();
			for (const use of left) {
				(seen.has(use.page) ? later : round).push(use);
				seen.add(use.page);
			}
			const copied = await out.copyPages(
				source,
				round.map((u) => u.page - 1),
			);
			round.forEach((use, i) => copies.set(use.index, copied[i]!));
			left = later;
		}
	}

	for (let i = 0; i < pages.length; i++) {
		const copy = copies.get(i);
		if (!copy) {
			const [plain] = await out.copyPages(ink, [i]);
			out.addPage(plain);
			continue;
		}
		const page = out.addPage(copy);
		const inkPage = ink.getPage(i);
		// An annotation page without content has nothing to draw
		if (!inkPage.node.Contents()) continue;

		const crop = visibleBox(page);
		const rotation = page.getRotation().angle;
		const quarter = Math.abs(Math.round(rotation / 90)) % 2 === 1;
		const place = annotationPlacement(crop, rotation);
		const embedded = await out.embedPage(inkPage);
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
