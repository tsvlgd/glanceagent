import test from 'node:test';
import assert from 'node:assert/strict';
import {CYCLE, STEP_MS, workOffset} from '../../extension/glanceagent@mehfooj.dev/lib/core/steps.js';

const cycle = amplitude => Array.from({length: CYCLE}, (_, n) => workOffset(n, amplitude));

test('a working icon goes up and down in whole pixels', () => {
    assert.deepEqual(cycle(3), [0, -1, -2, -3, -2, -1]); // top bar icon
    assert.deepEqual(cycle(2), [0, -1, -1, -2, -1, -1]); // in a low bar
    assert.deepEqual(cycle(4), [0, -1, -3, -4, -3, -1]); // desktop tile
});

test('the movement goes round without a jump', () => {
    for (const amplitude of [2, 3, 4]) {
        for (let n = 0; n < 5 * CYCLE; n++) {
            const move = Math.abs(workOffset(n + 1, amplitude) - workOffset(n, amplitude));
            assert.ok(move <= 2, `amplitude ${amplitude}, step ${n}: ${move}`);
        }
    }
});

test('it stays at a few steps a second', () => {
    assert.ok(1000 / STEP_MS <= 7);
});
