// Sizes in the top bar: everything inside the bar, nothing on top of the logo.
import {test} from 'node:test';
import assert from 'node:assert/strict';

import {balance, between, capsulePlaces, plainPlaces, signX, sizesFor} from '../../extension/glanceagent@mehfooj.dev/lib/core/barsize.js';

const HEIGHTS = Array.from({length: 45}, (_, i) => 20 + i);

test('the logo follows the height of the bar', () => {
    const logo = h => sizesFor(h).logo;
    assert.deepEqual([24, 28, 32, 36, 40].map(logo), [14, 18, 22, 26, 28]);
    assert.equal(logo(64), 28, 'not larger in a very high bar');
    assert.equal(logo(35.2), 24, 'larger text gives a height with a fraction');
});

test('a bar of 40 has room for the full motion', () => {
    const {step, hop} = sizesFor(40);
    assert.deepEqual([step, hop], [3, 3]);
});

test('all stays inside the bar, also at the top of a step or a hop', () => {
    for (const h of HEIGHTS) {
        const s = sizesFor(h);
        assert.ok(s.step >= 2 && s.top - s.step >= 1, `${h}: step`);
        assert.ok(s.hop >= 2 && s.capsuleTop - s.hop >= 1, `${h}: hop`);
        assert.ok(s.dotTop > s.top + s.logo, `${h}: the dot is under the logo`);
        assert.ok(s.dotTop + s.dot <= h - 1, `${h}: dot`);
        assert.ok(s.capsuleTop + s.capsule <= h - 1, `${h}: capsule`);
    }
});

test('logo, sign and number keep apart, inside the capsule', () => {
    for (const h of HEIGHTS) {
        for (const number of [0, 8, 17]) {
            const s = sizesFor(h), p = capsulePlaces(s, number);
            const plateEnd = p.logoX - 2 + s.plate, signEnd = signX(s) + s.sign;
            assert.ok(p.logoX > 0 && signX(s) - plateEnd >= 3, `${h}: logo and sign`);
            assert.ok(p.width - signEnd >= 4, `${h}: sign and end`);
            if (number)
                assert.ok(p.numberX > signEnd && p.width - p.numberX - number >= 4, `${h}: number`);
            const plain = plainPlaces(s, number);
            assert.ok(plain.numberX > s.logo && plain.width <= p.width, `${h}: plain`);
        }
    }
});

test('the animation starts and ends at the two forms', () => {
    const s = sizesFor(40), a = plainPlaces(s, 8), b = capsulePlaces(s, 8);
    assert.deepEqual(between(a, b, 0), a);
    assert.deepEqual(between(a, b, 1), b);
});

test('the clock keeps its place: as much room on its other side', () => {
    const extra = new Map([['a', 35], ['b', 10]]);
    assert.deepEqual(balance(['a', 'clock'], 'clock', extra), {before: 0, after: 35});
    assert.deepEqual(balance(['clock', 'a'], 'clock', extra), {before: 35, after: 0});
    assert.deepEqual(balance(['a', 'b', 'x', 'clock'], 'clock', extra), {before: 0, after: 45});
    assert.deepEqual(balance(['a', 'clock', 'b'], 'clock', extra), {before: 0, after: 25});
    assert.deepEqual(balance(['a'], undefined, extra), {before: 0, after: 0}, 'the clock is somewhere else');
});
