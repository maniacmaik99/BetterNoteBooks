import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LongPress } from '../src/engine/long-press';

/** Timers the test runs by hand. */
function clock() {
	let next = 1;
	const due = new Map<number, { at: number; fn: () => void }>();
	let now = 0;
	return {
		timers: {
			set: (fn: () => void, ms: number) => {
				due.set(next, { at: now + ms, fn });
				return next++;
			},
			clear: (id: number) => void due.delete(id),
		},
		advance(ms: number) {
			now += ms;
			for (const [id, t] of [...due]) {
				if (t.at <= now) {
					due.delete(id);
					t.fn();
				}
			}
		},
	};
}

function setup() {
	const c = clock();
	const fired: [number, number][] = [];
	const press = new LongPress((x, y) => fired.push([x, y]), c.timers);
	return { c, fired, press };
}

test('fires after 500 ms when the pointer stays put', () => {
	const { c, fired, press } = setup();
	press.down(1, 100, 200);
	c.advance(499);
	assert.equal(fired.length, 0);
	c.advance(1);
	assert.deepEqual(fired, [[100, 200]]);
	c.advance(1000);
	assert.equal(fired.length, 1, 'fires once');
});

test('small wobble is fine, moving more than 10 px cancels', () => {
	const { c, fired, press } = setup();
	press.down(1, 0, 0);
	press.move(1, 6, 6);
	c.advance(500);
	assert.equal(fired.length, 1);
	press.up(1);
	press.down(2, 0, 0);
	press.move(2, 11, 0);
	c.advance(500);
	assert.equal(fired.length, 1);
});

test('lifting the pointer before 500 ms cancels', () => {
	const { c, fired, press } = setup();
	press.down(1, 0, 0);
	c.advance(300);
	press.up(1);
	c.advance(500);
	assert.equal(fired.length, 0);
});

test('a second pointer cancels (pinch, two fingers)', () => {
	const { c, fired, press } = setup();
	press.down(1, 0, 0);
	press.down(2, 50, 50);
	c.advance(500);
	assert.equal(fired.length, 0);
});

test('moves and lifts of other pointers are ignored', () => {
	const { c, fired, press } = setup();
	press.down(1, 0, 0);
	press.move(7, 100, 100);
	press.up(7);
	c.advance(500);
	assert.equal(fired.length, 1);
});

test('isPending tells whether a press is running', () => {
	const { c, press } = setup();
	assert.equal(press.isPending(), false);
	press.down(1, 0, 0);
	assert.equal(press.isPending(), true);
	c.advance(500);
	assert.equal(press.isPending(), false);
});
