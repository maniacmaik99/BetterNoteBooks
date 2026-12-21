import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { composedRange, shortcutAction } from '../src/text/text-editor';
import { TextBlock } from '../src/types';

const p = (text: string): TextBlock => ({ type: 'p', runs: [{ text }] });
const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
	key: k,
	ctrlKey: false,
	metaKey: false,
	shiftKey: false,
	altKey: false,
	...mods,
});

describe('text editor: key shortcuts (passed in from the view keymap scope)', () => {
	it('maps Mod+B/I/U to the formats with Ctrl or Cmd', () => {
		assert.equal(shortcutAction(key('b', { ctrlKey: true })), 'bold');
		assert.equal(shortcutAction(key('I', { metaKey: true })), 'italic');
		assert.equal(shortcutAction(key('u', { ctrlKey: true })), 'underline');
	});

	it('maps Mod+Z to undo, Mod+Shift+Z and Mod+Y to redo', () => {
		assert.equal(shortcutAction(key('z', { ctrlKey: true })), 'undo');
		assert.equal(shortcutAction(key('Z', { ctrlKey: true, shiftKey: true })), 'redo');
		assert.equal(shortcutAction(key('y', { metaKey: true })), 'redo');
	});

	it('leaves other keys alone', () => {
		assert.equal(shortcutAction(key('b')), null);
		assert.equal(shortcutAction(key('b', { ctrlKey: true, altKey: true })), null);
		assert.equal(shortcutAction(key('b', { ctrlKey: true, shiftKey: true })), null);
		assert.equal(shortcutAction(key('x', { ctrlKey: true })), null);
	});
});

describe('text editor: the text a composition inserted', () => {
	it('is between the start caret and the unchanged text after it', () => {
		const before = [p('abc'), p('xy')];
		const after = [p('abc'), p('x仮名y')];
		assert.deepEqual(composedRange(before, after, { block: 1, offset: 1 }), {
			start: { block: 1, offset: 1 },
			end: { block: 1, offset: 3 },
		});
	});

	it('only the final text, not the intermediate composition (the reported "か仮名")', () => {
		// The model before the composition has no "か": the range covers just "仮名"
		const r = composedRange([p('Text ')], [p('Text 仮名')], { block: 0, offset: 5 })!;
		assert.deepEqual(r.end, { block: 0, offset: 7 });
	});

	it('is null when nothing was added, the blocks changed or text around the caret was rewritten', () => {
		assert.equal(composedRange([p('ab')], [p('ab')], { block: 0, offset: 2 }), null);
		assert.equal(composedRange([p('ab')], [p('ab'), p('c')], { block: 0, offset: 2 }), null);
		assert.equal(composedRange([p('Hal')], [p('Hallo!')], { block: 0, offset: 1 }), null);
	});
});
