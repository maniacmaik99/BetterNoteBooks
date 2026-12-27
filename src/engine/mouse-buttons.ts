import type { PenButtonAction } from '../types';

/** What lies under the mouse when the right button goes down. */
export type RightClickTarget = 'tape' | 'image' | 'shape' | 'selection' | null;

export type RightClickOutcome =
	| { kind: 'context-menu' }
	| { kind: 'radial' }
	| { kind: 'tool'; tool: Exclude<PenButtonAction, 'none' | 'radial'> };

const ACTIONS: readonly unknown[] = ['none', 'radial', 'eraser', 'highlighter', 'lasso'] satisfies PenButtonAction[];

/** The value comes from the settings file: any other text would be taken for a tool. */
export function isPenButtonAction(action: unknown): action is PenButtonAction {
	return ACTIONS.includes(action);
}

/**
 * The right mouse button works like the pen's side button: the radial menu, a tool used while it is
 * held, or nothing (the context menu as before). Images, shapes, study tape and a lasso selection keep their own
 * context menu: it is the only mouse way to lock, edit or copy them.
 */
export function mouseRightClick(action: PenButtonAction | undefined, target: RightClickTarget): RightClickOutcome {
	if (target !== null) return { kind: 'context-menu' };
	const a = isPenButtonAction(action) ? action : 'radial';
	if (a === 'none') return { kind: 'context-menu' };
	if (a === 'radial') return { kind: 'radial' };
	return { kind: 'tool', tool: a };
}
