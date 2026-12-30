// Sizes in the top bar: everything inside the bar, the sign whole on its corner.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {balance, sizesFor, squareFor} from '../../extension/glanceagent@mehfooj.dev/lib/core/barsize.js';

const HEIGHTS = Array.from({length: 45}, (_, i) => 20 + i);

test('the logo and its sign follow the height of the bar', () => {
    const sizes = h => [sizesFor(h).logo, sizesFor(h).sign];
    assert.deepEqual([24, 32, 40, 48].map(sizes), [[22, 14], [28, 18], [36, 22], [44, 26]]);
    assert.equal(sizesFor(35.2).logo, 32, 'larger text gives a height with a fraction');
});

test('everything is whole inside the bar', () => {
    for (const h of HEIGHTS) {
        const s = sizesFor(h);
        assert.ok(s.top >= 1 && s.top + s.logo <= h - 1, `${h}: logo`);
        assert.ok(s.signY >= 1 && s.signY + s.sign <= h - 1, `${h}: sign`);
        assert.ok(s.dotY + s.dot <= h - 1, `${h}: dot`);
    }
});

test('the sign is on the top right corner and leaves the middle of the logo free', () => {
    for (const h of HEIGHTS) {
        const s = sizesFor(h);
        assert.ok(s.signX > s.logo / 2 && s.signX + s.sign > s.logo, `${h}: to the right`);
        assert.ok(s.signY + s.sign < s.top + s.logo * 0.7, `${h}: at the top`);
        assert.ok(s.numberX > s.signX + s.sign, `${h}: number`);
    }
});

test('the dot is clear of the logo, also while that turns', () => {
    for (const h of HEIGHTS) {
        const s = sizesFor(h), r = s.logo / 2;
        const away = Math.hypot(s.dotX + s.dot / 2 - r, s.dotY + s.dot / 2 - s.top - r) - s.dot / 2;
        assert.ok(away >= r - 0.5, `${h}: ${away} of ${r}`);
    }
});

test('a desktop icon has glass on all sides of its logo', () => {
    assert.equal(squareFor(36), 54);
});

test('the clock keeps its place: as much room on its other side', () => {
    const extra = new Map([['a', 35], ['b', 10]]);
    assert.deepEqual(balance(['a', 'clock'], 'clock', extra), {before: 0, after: 35});
    assert.deepEqual(balance(['clock', 'a'], 'clock', extra), {before: 35, after: 0});
    assert.deepEqual(balance(['a', 'b', 'x', 'clock'], 'clock', extra), {before: 0, after: 45});
    assert.deepEqual(balance(['a', 'clock', 'b'], 'clock', extra), {before: 0, after: 25});
    assert.deepEqual(balance(['a'], undefined, extra), {before: 0, after: 0}, 'the clock is somewhere else');
});
