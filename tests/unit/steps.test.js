import test from 'node:test';
import assert from 'node:assert/strict';
import {REST, STEP_MS, poseAt, roundOf} from '../../extension/glanceagent@mehfooj.dev/lib/core/steps.js';

const round = motion => Array.from({length: roundOf(motion)}, (_, n) => poseAt(motion, n));

test('a working icon tilts to both sides, enough to be seen', () => {
    const angles = round('work').map(p => p.angle);
    assert.equal(Math.max(...angles), 12);
    assert.equal(Math.min(...angles), -12);
    assert.ok(round('work').every(p => p.scale === 1));
});

test('an icon that asks gets smaller and comes back, never larger than its place', () => {
    const scales = round('ask').map(p => p.scale);
    assert.ok(Math.min(...scales) <= 0.85 && Math.max(...scales) === 1);
    assert.ok(round('ask').every(p => p.angle === 0));
});

test('both start at rest and go round without a jump', () => {
    for (const motion of ['work', 'ask']) {
        assert.deepEqual(poseAt(motion, 0), REST);
        for (let n = 0; n < 3 * roundOf(motion); n++) {
            const a = poseAt(motion, n), b = poseAt(motion, n + 1);
            assert.ok(Math.abs(a.angle - b.angle) <= 6 && Math.abs(a.scale - b.scale) <= 0.101, `${motion} ${n}`);
        }
    }
});

test('it stays at less than six steps a second', () => {
    assert.ok(1000 / STEP_MS < 6);
});
