import type { NotebookDocument, NotebookPage } from '../types';

/**
 * Points the PDF pages of a notebook at a renamed PDF. `oldPath` may be the
 * PDF itself or a folder above it. Returns whether anything changed.
 */
export function rewritePdfPaths(doc: NotebookDocument, oldPath: string, newPath: string): boolean {
	let changed = false;
	if (!Array.isArray(doc?.pages)) return false;
	// The file is read as it is: entries may be damaged
	for (const page of doc.pages as (NotebookPage | null)[]) {
		const path: unknown = page?.pdf?.path;
		if (!page || !path || typeof path !== 'string') continue;
		if (path === oldPath) {
			page.pdf!.path = newPath;
			changed = true;
		} else if (path.startsWith(`${oldPath}/`)) {
			page.pdf!.path = newPath + path.slice(oldPath.length);
			changed = true;
		}
	}
	return changed;
}
