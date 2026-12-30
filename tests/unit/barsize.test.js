// Sizes in the top bar: everything inside the bar, the sign whole on its corner.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {balance, sizeNote, sizesFor, squareFor} from '../../extension/glanceagent@mehfooj.dev/lib/core/barsize.js';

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

test('the user can choose the size, up to what fits the bar', () => {
    assert.deepEqual([0, 5, 16, 24, 36, 44, 64].map(size => sizesFor(40, size).logo), [36, 16, 16, 24, 36, 36, 36]);
    assert.deepEqual(sizesFor(40, 36), sizesFor(40), 'the size that fits looks the same when chosen');
});

test('what is said about the size is what happens', () => {
    for (const h of HEIGHTS) {
        const limit = sizesFor(h).logo;
        for (let size = 0; size <= 64; size++) {
            const used = Number(sizeNote(size, limit).match(/, (\d+) used/)?.[1] ?? (size || limit));
            assert.equal(sizesFor(h, size).logo, used, `${size} in ${h}`);
        }
    }
});

test('at every size all is whole inside the bar, and sign and dot stay at the corners of the logo', () => {
    for (const h of HEIGHTS) {
        for (let size = 16; size <= 64; size++) {
            const s = sizesFor(h, size), at = `${size} in ${h}`, r = s.logo / 2;
            assert.equal(s.bar, h, at);
            assert.ok(s.top >= 1 && s.top + s.logo <= h - 1, `${at}: logo`);
            assert.ok(s.signY >= 1 && Math.abs(s.signY - s.top) <= 2 && s.signX + s.sign > s.logo, `${at}: sign`);
            assert.ok(s.dotY + s.dot <= h - 1 && Math.abs(s.dotY + s.dot - s.top - s.logo) <= 2, `${at}: dot`);
            const away = Math.hypot(s.dotX + s.dot / 2 - r, s.dotY + s.dot / 2 - s.top - r) - s.dot / 2;
            assert.ok(away >= r - 1, `${at}: the dot is clear of the logo, ${away} of ${r}`);
        }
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
