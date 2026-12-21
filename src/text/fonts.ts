import { PageText, TextRun } from '../types';

export interface FontEntry {
	id: string;
	label: string;
	stack: string;
}

/**
 * `default` has an empty stack: the caller passes Obsidian's `--font-text`.
 * Its label is translated (format-bar.ts `fontLabel`); the others are font names.
 */
export const FONTS: FontEntry[] = [
	{ id: 'default', label: '', stack: '' },
	{ id: 'arial', label: 'Arial', stack: 'Arial, "Liberation Sans", Helvetica, sans-serif' },
	{ id: 'helvetica', label: 'Helvetica', stack: 'Helvetica, Arial, "Liberation Sans", sans-serif' },
	{ id: 'times', label: 'Times New Roman', stack: '"Times New Roman", "Liberation Serif", Times, serif' },
	{ id: 'georgia', label: 'Georgia', stack: 'Georgia, "Liberation Serif", serif' },
	{ id: 'verdana', label: 'Verdana', stack: 'Verdana, "DejaVu Sans", Geneva, sans-serif' },
	{ id: 'courier', label: 'Courier New', stack: '"Courier New", "Liberation Mono", Courier, monospace' },
];

export function fontStack(id: string | undefined, defaultStack: string): string {
	if (!id || id === 'default') return defaultStack;
	return FONTS.find((f) => f.id === id)?.stack || defaultStack;
}

export function ptToPx(pt: number): number {
	return (pt * 4) / 3;
}

/** Size of a run in page px, headings scaled by `headingFactor`. */
export function runSizePx(run: TextRun, box: PageText, headingFactor: number): number {
	return ptToPx(run.size ?? box.fontSize) * headingFactor;
}

export function cssFont(run: TextRun, box: PageText, headingFactor: number, defaultStack: string): string {
	const px = Number(runSizePx(run, box, headingFactor).toFixed(2));
	const bold = run.bold || headingFactor !== 1;
	return `${run.italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${px}px ${fontStack(run.font ?? box.fontFamily, defaultStack)}`;
}
