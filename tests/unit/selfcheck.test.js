import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isImpossible, remedy} from '../../extension/glanceagent@mehfooj.dev/lib/core/selfcheck.js';

test('only a place no desktop has counts as impossible', () => {
    assert.equal(isImpossible(null), false, 'not laid out yet');
    assert.equal(isImpossible({x: 0, y: -5, width: 40, height: 45}), false);
    assert.equal(isImpossible({x: -7680, y: 0, width: 7720, height: 40}), false, 'dragged across two large monitors');
    assert.equal(isImpossible({x: 0, y: -766484292829184, width: 40, height: 766484292829184}), true);
    assert.equal(isImpossible({x: 0, y: 0, width: Infinity, height: 40}), true);
    assert.equal(isImpossible({x: NaN, y: 0, width: 40, height: 40}), true);
});

test('icons come back once, then stay out', () => {
    assert.equal(remedy(0), 'rebuild');
    assert.equal(remedy(1), 'rebuild');
    assert.equal(remedy(2), 'remove');
    assert.equal(remedy(3), 'remove');
});
