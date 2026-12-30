import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cornerOf, isParked, placeOf, release} from '../../extension/glanceagent@mehfooj.dev/lib/core/roaming.js';

const AREA = {x: 0, y: 40, width: 1600, height: 860};
const at = (x, y) => cornerOf({x, y, width: 54, height: 54}, AREA);

test('a corner is near two edges at once', () => {
    assert.equal(at(12, 52), 'top left');
    assert.equal(at(1534, 60), 'top right');
    assert.equal(at(70, 780), 'bottom left');
    assert.equal(at(1540, 840), 'bottom right');
});

test('one edge alone, or the middle, is no corner', () => {
    for (const [x, y] of [[800, 450], [1540, 185], [10, 400], [800, 45], [800, 840], [90, 45]])
        assert.equal(at(x, y), null, `${x}, ${y}`);
});

test('the corners of a second monitor count too', () => {
    const second = {x: 1600, y: 0, width: 1280, height: 720};
    assert.equal(cornerOf({x: 1610, y: 10, width: 54, height: 54}, second), 'top left');
    assert.equal(cornerOf({x: 2200, y: 10, width: 54, height: 54}, second), null);
});

test('only a place in a corner parks an icon, and only that one', () => {
    const pos = {opencode: {x: 1534, y: 60}, 'claude-code': {x: 1534, y: 185}};
    const inCorner = ({x, y}) => at(x, y) !== null;
    assert.equal(isParked(pos, 'opencode', inCorner), true);
    assert.equal(isParked(pos, 'claude-code', inCorner), false, 'saved, but free');
    assert.deepEqual(placeOf(pos, 'claude-code'), {x: 1534, y: 185});
    assert.equal(isParked({}, 'opencode', inCorner), false);
    assert.equal(isParked(undefined, 'opencode', inCorner), false);
});

test('malformed saved entries are no place', () => {
    for (const bad of [null, {}, {x: 'a', y: 1}, {x: -1, y: 4}, {x: NaN, y: 1}, 7])
        assert.equal(placeOf({opencode: bad}, 'opencode'), null);
});

test('release removes only the named icon and does not mutate', () => {
    const pos = {'claude-code': {x: 1, y: 2}, opencode: {x: 3, y: 4}};
    assert.deepEqual(release(pos, 'opencode'), {'claude-code': {x: 1, y: 2}});
    assert.ok(pos.opencode);
});
