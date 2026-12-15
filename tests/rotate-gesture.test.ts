import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RotateGesture } from '../src/engine/rotate-gesture';

function recorder(beginOk = true) {
	const log: string[] = [];
	const turns: number[] = [];
	const gesture = new RotateGesture({
		center: () => ({ x: 0, y: 0 }),
		begin: () => {
			log.push('begin');
			return beginOk;
		},
		turn: (delta) => {
			turns.push(delta);
			return delta;
		},
		end: () => log.push('end'),
	});
	return { gesture, log, turns };
}

describe('RotateGesture', () => {
	it('a tap without moving neither edits nor turns', () => {
		const { gesture, log, turns } = recorder();
		gesture.down({ x: 10, y: -28 });
		gesture.move({ x: 11, y: -28 });
		gesture.up();
		assert.deepEqual(log, []);
		assert.deepEqual(turns, []);
	});

	it('grabbing the button off-centre does not jump: the turn is relative to the grab', () => {
		const { gesture, log, turns } = recorder();
		// grabbed 10 px right of the button centre (0,-28)
		gesture.down({ x: 10, y: -28 });
		gesture.move({ x: 10, y: -27.9 });
		gesture.move({ x: 28, y: 0 });
		gesture.up();
		assert.deepEqual(log, ['begin', 'end']);
		// first real move is tiny relative to the grab
		const expected = Math.atan2(0, 28) - Math.atan2(-28, 10);
		assert.ok(Math.abs(turns[turns.length - 1]! - expected) < 1e-9);
	});

	it('begins once, on the first real move, and ends once', () => {
		const { gesture, log } = recorder();
		gesture.down({ x: 0, y: -28 });
		gesture.move({ x: 20, y: -20 });
		gesture.move({ x: 28, y: 0 });
		gesture.up();
		assert.deepEqual(log, ['begin', 'end']);
	});

	it('nothing to turn: no end without a begin', () => {
		const { gesture, log, turns } = recorder(false);
		gesture.down({ x: 0, y: -28 });
		gesture.move({ x: 28, y: 0 });
		gesture.up();
		assert.deepEqual(log, ['begin']);
		assert.deepEqual(turns, []);
	});
});
