import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fitInside, monitorAt} from '../../extension/glanceagent@mehfooj.dev/lib/core/screens.js';

const big = {x: 0, y: 0, width: 1600, height: 900};
const small = {x: 1600, y: 0, width: 1280, height: 720};
const above = {x: 0, y: -1080, width: 1920, height: 1080};

test('a point belongs to the monitor that shows it, or to the nearest one', () => {
    assert.equal(monitorAt([big, small], 1599, 10), big);
    assert.equal(monitorAt([big, small], 1600, 10), small);
    assert.equal(monitorAt([big, small], 2000, 850), small, 'below the smaller monitor nothing is visible');
    assert.equal(monitorAt([big], 2000, 100), big, 'the monitor was unplugged');
    assert.equal(monitorAt([big, above], 50, -20), above);
    assert.equal(monitorAt([], 0, 0), null);
});

test('a box ends up fully inside one monitor', () => {
    assert.deepEqual(fitInside(big, 1500, 40, 380, 300, 4), [1216, 40], 'never across two monitors');
    assert.deepEqual(fitInside(small, 1500, 700, 380, 300, 4), [1604, 416]);
    assert.deepEqual(fitInside(above, 10, -2000, 44, 44), [10, -1080]);
    assert.deepEqual(fitInside(big, 0, 0, 2000, 50, 4), [4, 4], 'too wide: its start stays visible');
});
