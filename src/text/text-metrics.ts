import { TextBlock } from '../types';

/**
 * The metrics shared by the canvas layout (text-layout.ts), the editor's
 * DOM (text-dom.ts, text-editor.ts) and styles.css. styles.css repeats a few
 * of them as literals; a test checks that they match.
 */

/** Line height in sizes of the largest run on the line. */
export const LINE_HEIGHT = 1.35;
/** Space after a block in sizes of its largest run. */
export const PARAGRAPH_GAP = 0.4;
/** Width of one list indent level (and of the marker column), in ems. */
export const LIST_INDENT_EM = 1.5;
/** Size factors of headings H1, H2, H3. */
export const HEADING_FACTORS: readonly number[] = [1.6, 1.35, 1.15];
/** Space between a callout's icon and its title, in title sizes. */
export const CALLOUT_ICON_GAP = 0.4;
/** A callout header takes its line and the paragraph gap, in title sizes. */
export const CALLOUT_HEADER_SPACE = LINE_HEIGHT + PARAGRAPH_GAP;
/** Width of a callout's accent bar, page px. */
export const CALLOUT_BAR_WIDTH = 4;
/** Checkbox marker: its top below the block top and its side, in ems. */
export const CHECKBOX_TOP = 0.31;
export const CHECKBOX_SIDE = 0.7;
/** Corner radius of the checkbox, in sides. */
export const CHECKBOX_RADIUS = 0.15;
/** Font ascent and descent in sizes when the measure has no font metrics (tests, old engines). */
export const FALLBACK_ASCENT = 0.8;
export const FALLBACK_DESCENT = 0.2;

export function headingFactor(b: TextBlock): number {
	return b.type === 'h' ? (HEADING_FACTORS[b.level - 1] ?? 1) : 1;
}
