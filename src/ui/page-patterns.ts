import { PAGE_PATTERNS, PagePattern } from '../types';
import { t } from '../i18n';

export function patternLabel(pattern: PagePattern): string {
	return t(`background_${pattern}`);
}

/** Options for a dropdown with all built-in paper patterns. */
export function patternOptions(): Record<string, string> {
	return Object.fromEntries(PAGE_PATTERNS.map((p) => [p, patternLabel(p)]));
}
