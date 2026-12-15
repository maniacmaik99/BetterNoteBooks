import { Notice, TFile, normalizePath } from 'obsidian';
import type BetterNotebookPlugin from '../main';
import { parsePageRange } from '../export/page-range';
import { t } from '../i18n';
import { NotebookStore } from '../storage/notebook-store';
import type { PageDimensions } from '../types';
import { PdfInfo, PdfLockedError, pdfSourceFor } from './pdf-source';

/** A PDF to import: one in the vault, or one picked on the computer. */
export type PdfInput = { vaultFile: TFile } | { name: string; data: ArrayBuffer };

/** What the open notebook view offers to the import. */
export interface ImportView {
	file: TFile | null;
	/** Inserts PDF pages after the current page and shows them. */
	insertPdfPages(path: string, pages: { page: number; size: PageDimensions }[]): void;
}

export interface ImportOptions {
	source: PdfInput;
	mode: 'new' | 'insert';
	/** Page selection such as `1-3, 5`; empty = all pages. */
	range: string;
	view?: ImportView | null;
}

/**
 * Folder for the imported PDF and its notebook: the open notebook's folder;
 * without one, the PDF's folder if it is inside the notebooks folder, else
 * the notebooks folder.
 */
export function importTarget(open: { folderPath?: string } | null, pdfPath: string, rootPath: string): string {
	if (open?.folderPath) return open.folderPath;
	const parent = pdfPath.includes('/') ? pdfPath.slice(0, pdfPath.lastIndexOf('/')) : '';
	if (parent === rootPath || parent.startsWith(`${rootPath}/`)) return parent;
	return rootPath;
}

/** Thrown for a page selection that does not fit the PDF. */
export class PdfRangeError extends Error {}

/**
 * Imports a PDF. Reads the PDF first, so a locked or broken file fails before
 * anything is created or moved. Returns the notebook that shows the pages.
 */
export async function importPdf(plugin: BetterNotebookPlugin, options: ImportOptions): Promise<TFile> {
	const source = pdfSourceFor(plugin.app);
	const info: PdfInfo =
		'vaultFile' in options.source
			? await source.info(options.source.vaultFile.path)
			: await source.inspect(new Uint8Array(options.source.data));

	const numbers = options.range.trim()
		? parsePageRange(options.range, info.pageCount)
		: Array.from({ length: info.pageCount }, (_, i) => i + 1);
	if (!numbers) throw new PdfRangeError(t('export_range_invalid'));
	const pages = numbers.map((page) => ({ page, size: info.sizes[page - 1]! }));

	const store = new NotebookStore(plugin.app, plugin);
	const root = (await store.getRootFolder()).path;
	const view = options.mode === 'insert' ? options.view : null;
	if (options.mode === 'insert' && !view?.file) throw new Error('No open notebook');
	const pdfPath = 'vaultFile' in options.source ? options.source.vaultFile.path : '';
	const target = importTarget(view?.file ? { folderPath: view.file.parent?.path } : null, pdfPath, root);

	const placed = await store.placePdf(options.source, normalizePath(target));
	if (view?.file) {
		view.insertPdfPages(placed.path, pages);
		return view.file;
	}
	return store.createPdfNotebook(placed.basename, target, placed.path, pages);
}

/** Runs an import and reports the result or the error as a notice. */
export async function runImport(plugin: BetterNotebookPlugin, options: ImportOptions): Promise<TFile | null> {
	try {
		const file = await importPdf(plugin, options);
		new Notice(`${t('pdf_imported')} ${file.basename}`);
		return file;
	} catch (err) {
		if (err instanceof PdfLockedError) new Notice(t('pdf_locked'), 8000);
		else if (err instanceof PdfRangeError) new Notice(err.message);
		else {
			console.error('BetterNoteBooks: PDF import failed', err);
			new Notice(`${t('pdf_import_failed')} ${err instanceof Error ? err.message : String(err)}`, 8000);
		}
		return null;
	}
}
