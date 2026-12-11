import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PEN_GRACE_MS, isPalmContact, notePenActivity, penRecentlyActive, resetPenActivity } from '../src/engine/palm-rejection';

it('treats touches shortly after the pen as a resting hand', () => {
	resetPenActivity();
	assert.equal(penRecentlyActive(1000), false);
	notePenActivity(1000);
	assert.equal(penRecentlyActive(1000 + PEN_GRACE_MS - 1), true);
	assert.equal(penRecentlyActive(1000 + PEN_GRACE_MS + 1), false);
});

it('tells a palm from a fingertip by its contact size', () => {
	assert.equal(isPalmContact({ width: 12, height: 14 }), false);
	assert.equal(isPalmContact({ width: 1, height: 1 }), false);
	assert.equal(isPalmContact({ width: 50, height: 50 }), false); // driver default
	assert.equal(isPalmContact({ width: 90, height: 120 }), true);
});
