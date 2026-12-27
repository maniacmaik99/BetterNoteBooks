import { sanitizeStrokes } from '../utils/stroke-sanitize';
import {
	NotebookDocument,
	NotebookPage,
	Stroke,
	PageImage,
	PageText,
	PageClip,
	PageTape,
	PageFormat,
	PageOrientation,
	PageBackground,
	PageDimensions,
	PdfPageRef,
} from '../types';
import { t } from '../i18n';
import { closestFormat, isUsableSize } from '../utils/geometry';
import { keepRefusedAddresses, refuseOutsideAddresses } from '../storage/image-address';
import { copyClips, sanitizeClips } from '../clips/page-clips';
import { copyTapes, sanitizeTapes } from '../tape/page-tapes';
import { sanitizeTexts } from '../text/text-sanitize';

export function getPageDisplayName(page: NotebookPage): string {
	if (!page.title) {
		return `${t('sidebar_page')} ${page.pageNumber}`;
	}
	const trimmed = page.title.trim();
	if (
		/^(seite|page|صفحة|پەڕە|صفحه|पृष्ठ|صفحہ|página|страница|页面)\s*\d+$/i.test(
			trimmed,
		)
	) {
		return `${t('sidebar_page')} ${page.pageNumber}`;
	}
	return page.title;
}

/**
 * Snapshot of a page's content. Arrays are shallow copies: history relies on
 * strokes/images never being mutated in place once they are part of a page
 * (callers clone an item before editing it — copy-on-write).
 */
export interface PageSnapshot {
	pageId: string;
	strokes: Stroke[];
	images: PageImage[];
	texts: PageText[];
	clips: PageClip[];
	tapes: PageTape[];
}

export type NotebookAction =
	| { type: 'page_edit'; pageId: string; before: PageSnapshot; after: PageSnapshot }
	| { type: 'add_page'; page: NotebookPage; index: number }
	| { type: 'add_pages'; pages: NotebookPage[]; index: number }
	| { type: 'delete_page'; page: NotebookPage; index: number };

function sameItems<T>(a: T[], b: T[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

const isObject = <T>(value: T): value is T & object => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Makes the addresses of an image from a file safe to use. */
function repairImage(img: PageImage): void {
	// Images stored as files get their src at runtime
	if (typeof img.src !== 'string') img.src = '';
	for (const key of ['originalSrc', 'vaultPath', 'originalVaultPath'] as const) {
		if (img[key] !== undefined && typeof img[key] !== 'string') delete img[key];
	}
	refuseOutsideAddresses(img);
}

export class NotebookEngine {
	private document: NotebookDocument;
	private undoStack: NotebookAction[] = [];
	private redoStack: NotebookAction[] = [];
	private maxHistorySteps = 35;

	constructor(
		initialDoc?: NotebookDocument,
		defaultFormat: PageFormat = 'a4',
		defaultOrientation: PageOrientation = 'portrait',
		defaultBackground: PageBackground = 'ruled',
	) {
		if (initialDoc) {
			if (!initialDoc.groups || !Array.isArray(initialDoc.groups) || initialDoc.groups.length === 0) {
				initialDoc.groups = ['Standard'];
			}
			if (!initialDoc.pages || !Array.isArray(initialDoc.pages)) {
				initialDoc.pages = [];
			}
			for (let i = 0; i < initialDoc.pages.length; i++) {
				const p = initialDoc.pages[i];
				if (!p) continue;
				if (!p.id) p.id = `page_${Date.now()}_${i}`;
				if (!p.format) p.format = defaultFormat;
				if (!p.orientation) p.orientation = defaultOrientation;
				if (!p.background) p.background = defaultBackground;
				if (!p.strokes) p.strokes = [];
				if (!p.images) p.images = [];
				if (!p.pageNumber) p.pageNumber = i + 1;
			}
			this.document = initialDoc;
		} else {
			this.document = this.createEmptyDocument(
				t('notebook_new_name'),
				defaultFormat,
				defaultOrientation,
				defaultBackground,
			);
		}
	}

	public getDocument(): NotebookDocument {
		return this.document;
	}

	public getPages(): NotebookPage[] {
		return this.document.pages;
	}

	public getPage(pageId: string): NotebookPage | undefined {
		return this.document.pages.find((p) => p.id === pageId);
	}

	public getGroups(): string[] {
		const groups = new Set<string>(this.document.groups || ['Standard']);
		for (const p of this.document.pages) {
			if (p.group) groups.add(p.group);
		}
		return Array.from(groups).sort();
	}

	public addGroup(name: string): void {
		const trimmed = name.trim();
		if (!this.document.groups) {
			this.document.groups = ['Standard'];
		}
		if (trimmed && !this.document.groups.includes(trimmed)) {
			this.document.groups.push(trimmed);
			this.touch();
		}
	}

	public createPage(
		format: PageFormat = 'a4',
		orientation: PageOrientation = 'portrait',
		background: PageBackground = 'ruled',
		group?: string,
		backgroundImage?: PageImage,
		extra?: { pdf?: PdfPageRef; size?: PageDimensions },
	): NotebookPage {
		const pageNumber = this.document.pages.length + 1;
		if (!this.document.groups || !Array.isArray(this.document.groups) || this.document.groups.length === 0) {
			this.document.groups = ['Standard'];
		}

		const newPage: NotebookPage = {
			id: `page_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
			pageNumber,
			title: '',
			group: group || (this.document.groups[0] ?? 'Standard'),
			format: format || 'a4',
			orientation: orientation || 'portrait',
			background: background || 'ruled',
			...(backgroundImage ? { backgroundImage } : {}),
			...(extra?.pdf ? { pdf: { ...extra.pdf } } : {}),
			...(extra?.size ? { size: { ...extra.size } } : {}),
			strokes: [],
			images: [],
		};

		this.document.pages.push(newPage);
		this.pushAction({
			type: 'add_page',
			page: newPage,
			index: this.document.pages.length - 1,
		});

		this.touch();
		return newPage;
	}

	public deletePage(pageId: string): boolean {
		if (this.document.pages.length <= 1) {
			return false; // Keep at least one page
		}

		const index = this.document.pages.findIndex((p) => p.id === pageId);
		if (index === -1) return false;

		const deletedPage = this.document.pages.splice(index, 1)[0];
		if (!deletedPage) return false;

		this.reindexPages();
		this.pushAction({
			type: 'delete_page',
			page: deletedPage,
			index,
		});

		this.touch();
		return true;
	}

	public duplicatePage(pageId: string): NotebookPage | null {
		const page = this.getPage(pageId);
		if (!page) return null;

		const pageNumber = this.document.pages.length + 1;
		const duplicated: NotebookPage = {
			...page,
			strokes: page.strokes.map((s) => ({
				...s,
				points: [...s.points],
				style: { ...s.style },
				bbox: s.bbox ? { ...s.bbox } : undefined,
			})),
			images: page.images.map((img) => ({ ...img })),
			texts: (page.texts ?? []).map((t) => ({
				...structuredClone(t),
				id: `text_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
			})),
			...(page.clips ? { clips: copyClips(page.clips) } : {}),
			...(page.tapes ? { tapes: copyTapes(page.tapes) } : {}),
			...(page.pdf ? { pdf: { ...page.pdf } } : {}),
			...(page.size ? { size: { ...page.size } } : {}),
			id: `page_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
			pageNumber,
			// An untitled page stays untitled: it is shown by its number
			title: page.title ? `${page.title} (${t('page_copy_suffix')})` : page.title,
		};

		// The copy goes right after its original, where the user expects it
		const index = this.document.pages.findIndex((p) => p.id === pageId) + 1;
		this.document.pages.splice(index, 0, duplicated);
		this.reindexPages();
		this.pushAction({ type: 'add_page', page: duplicated, index });

		this.touch();
		return duplicated;
	}

	/**
	 * Inserts one page per PDF page after `afterPageId` (or at the end), as a
	 * single undo step.
	 */
	public insertPdfPages(
		afterPageId: string | null,
		path: string,
		pages: { page: number; size: PageDimensions }[],
	): NotebookPage[] {
		const after = afterPageId ? this.document.pages.findIndex((p) => p.id === afterPageId) : -1;
		const index = after >= 0 ? after + 1 : this.document.pages.length;
		const group = (afterPageId ? this.getPage(afterPageId)?.group : undefined) ?? this.document.groups?.[0] ?? 'Standard';
		const created = pages.map(({ page, size }, i): NotebookPage => {
			const { format, orientation } = closestFormat(size);
			return {
				id: `page_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 6)}`,
				pageNumber: 0,
				title: '',
				group,
				format,
				orientation,
				background: 'pdf',
				pdf: { path, page },
				...(isUsableSize(size) ? { size: { width: size.width, height: size.height } } : {}),
				strokes: [],
				images: [],
			};
		});
		this.document.pages.splice(index, 0, ...created);
		this.reindexPages();
		this.pushAction({ type: 'add_pages', pages: created, index });
		this.touch();
		return created;
	}

	public setPageGroup(pageId: string, group: string): void {
		const page = this.getPage(pageId);
		if (page) {
			page.group = group.trim();
			this.addGroup(group);
			this.touch();
		}
	}

	/**
	 * Captures the current content of a page. Pass the result to
	 * commitPageEdit() after changing the page to record one undo step.
	 */
	public snapshotPage(pageId: string): PageSnapshot | null {
		const page = this.getPage(pageId);
		if (!page) return null;
		return {
			pageId,
			strokes: page.strokes.slice(),
			images: page.images.slice(),
			texts: (page.texts ?? []).slice(),
			clips: (page.clips ?? []).slice(),
			tapes: (page.tapes ?? []).slice(),
		};
	}

	/** Records the change since `before` as one undo step. Returns false if nothing changed. */
	public commitPageEdit(before: PageSnapshot): boolean {
		const after = this.snapshotPage(before.pageId);
		if (!after) return false;
		if (
			sameItems(before.strokes, after.strokes) &&
			sameItems(before.images, after.images) &&
			sameItems(before.texts, after.texts) &&
			sameItems(before.clips, after.clips) &&
			sameItems(before.tapes, after.tapes)
		) {
			return false;
		}
		this.pushAction({ type: 'page_edit', pageId: before.pageId, before, after });
		this.touch();
		return true;
	}

	/** Convenience for a stroke that was already appended to the page. */
	public recordStrokeAdded(pageId: string, stroke: Stroke): void {
		const snap = this.snapshotPage(pageId);
		if (!snap) return;
		snap.strokes = snap.strokes.filter((s) => s !== stroke);
		this.commitPageEdit(snap);
	}

	/** Convenience for an image that was already appended to the page. */
	public recordImageAdded(pageId: string, image: PageImage): void {
		const snap = this.snapshotPage(pageId);
		if (!snap) return;
		snap.images = snap.images.filter((i) => i !== image);
		this.commitPageEdit(snap);
	}

	private applySnapshot(snap: PageSnapshot): void {
		const page = this.getPage(snap.pageId);
		if (!page) return;
		page.strokes = snap.strokes.slice();
		page.images = snap.images.slice();
		page.texts = snap.texts.slice();
		if (page.clips || snap.clips.length > 0) page.clips = snap.clips.slice();
		if (page.tapes || snap.tapes.length > 0) page.tapes = snap.tapes.slice();
	}

	// ----------------------------------------------------
	// Lightweight Undo / Redo for Low-End Systems
	// ----------------------------------------------------

	private pushAction(action: NotebookAction): void {
		this.undoStack.push(action);
		if (this.undoStack.length > this.maxHistorySteps) {
			this.undoStack.shift();
		}
		this.redoStack = [];
	}

	public canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	public canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	public undo(): NotebookAction | null {
		const action = this.undoStack.pop();
		if (!action) return null;

		switch (action.type) {
			case 'page_edit': {
				this.applySnapshot(action.before);
				break;
			}
			case 'add_page': {
				this.document.pages = this.document.pages.filter(
					(p) => p.id !== action.page.id,
				);
				this.reindexPages();
				break;
			}
			case 'add_pages': {
				const ids = new Set(action.pages.map((p) => p.id));
				this.document.pages = this.document.pages.filter((p) => !ids.has(p.id));
				this.reindexPages();
				break;
			}
			case 'delete_page': {
				this.document.pages.splice(action.index, 0, action.page);
				this.reindexPages();
				break;
			}
		}

		this.redoStack.push(action);
		this.touch();
		return action;
	}

	public redo(): NotebookAction | null {
		const action = this.redoStack.pop();
		if (!action) return null;

		switch (action.type) {
			case 'page_edit': {
				this.applySnapshot(action.after);
				break;
			}
			case 'add_page': {
				this.document.pages.splice(action.index, 0, action.page);
				this.reindexPages();
				break;
			}
			case 'add_pages': {
				this.document.pages.splice(action.index, 0, ...action.pages);
				this.reindexPages();
				break;
			}
			case 'delete_page': {
				this.document.pages = this.document.pages.filter(
					(p) => p.id !== action.page.id,
				);
				this.reindexPages();
				break;
			}
		}

		this.undoStack.push(action);
		this.touch();
		return action;
	}

	private reindexPages(): void {
		this.document.pages.forEach((p, idx) => {
			p.pageNumber = idx + 1;
		});
	}

	private touch(): void {
		this.document.updatedAt = Date.now();
	}

	public createEmptyDocument(
		title: string,
		defaultFormat: PageFormat = 'a4',
		defaultOrientation: PageOrientation = 'portrait',
		defaultBackground: PageBackground = 'ruled',
	): NotebookDocument {
		const now = Date.now();
		const firstPage: NotebookPage = {
			id: `page_${now}_init`,
			pageNumber: 1,
			title: '',
			group: 'Standard',
			format: defaultFormat,
			orientation: defaultOrientation,
			background: defaultBackground,
			strokes: [],
			images: [],
		};

		return {
			id: `notebook_${now}`,
			title,
			createdAt: now,
			updatedAt: now,
			version: 1,
			pages: [firstPage],
			groups: ['Standard'],
		};
	}

	public serialize(pretty = false, replacer?: (this: unknown, key: string, value: unknown) => unknown): string {
		return JSON.stringify(this.document, keepRefusedAddresses(this.document, replacer), pretty ? 2 : undefined);
	}

	public static deserialize(rawJson: string): NotebookDocument {
		const parsed = JSON.parse(rawJson) as NotebookDocument;
		if (!parsed.pages || !Array.isArray(parsed.pages)) {
			throw new Error('Invalid notebook file: no pages');
		}
		if (!parsed.groups || !Array.isArray(parsed.groups) || parsed.groups.length === 0) {
			parsed.groups = ['Standard'];
		}
		parsed.groups = parsed.groups.filter((g) => typeof g === 'string');
		parsed.pages = parsed.pages.filter(isObject);
		const ids = new Set<string>();
		parsed.pages.forEach((p, i) => {
			// Two pages with one id would be edited and deleted together
			if (typeof p.id !== 'string' || !p.id || ids.has(p.id)) {
				p.id = `page_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 6)}`;
			}
			ids.add(p.id);
			for (const key of ['title', 'group'] as const) {
				const text: unknown = p[key];
				if (text !== undefined && typeof text !== 'string') p[key] = typeof text === 'number' ? String(text) : '';
			}
			if (!p.format) p.format = 'a4';
			if (!p.orientation) p.orientation = 'portrait';
			if (!p.background) p.background = 'ruled';
			p.strokes = sanitizeStrokes(p.strokes);
			p.images = Array.isArray(p.images) ? p.images.filter(isObject) : [];
			p.images.forEach(repairImage);
			if (isObject(p.backgroundImage)) repairImage(p.backgroundImage);
			else delete p.backgroundImage;
			if (p.pdf !== undefined && typeof p.pdf?.path !== 'string') delete p.pdf;
			if (p.size !== undefined && !isUsableSize(p.size)) delete p.size;
			// A crafted or damaged box must not break rendering or the export
			if (p.texts !== undefined) p.texts = sanitizeTexts(p.texts);
			if (p.clips !== undefined) p.clips = sanitizeClips(p.clips);
			if (p.tapes !== undefined) p.tapes = sanitizeTapes(p.tapes);
			p.pageNumber = i + 1;
		});
		return parsed;
	}
}
