import type { NotebookDocument } from '../types';

/**
 * Points the PDF pages of a notebook at a renamed PDF. `oldPath` may be the
 * PDF itself or a folder above it. Returns whether anything changed.
 */
export function rewritePdfPaths(doc: NotebookDocument, oldPath: string, newPath: string): boolean {
	let changed = false;
	for (const page of doc.pages ?? []) {
		const path = page.pdf?.path;
		if (!path) continue;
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
