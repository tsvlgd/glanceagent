// The drawings of the signs: they read on every bar, and without colour.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SIGNS, checkSvg, logoWithGap, ringedSignSvg, signSvg} from '../../extension/glanceagent@mehfooj.dev/lib/core/markart.js';
import {PROVIDERS, notificationLogo} from '../../extension/glanceagent@mehfooj.dev/lib/providers.js';

const EXT = new URL('../../extension/glanceagent@mehfooj.dev/', import.meta.url);
const MARKS = ['approval', 'question', 'error', 'done'];
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = c => c.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
function contrast(a, b) {
    const [hi, lo] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
const colours = svg => [...new Set(svg.match(/#[0-9A-F]{6}/g))];
const shapes = svg => svg.match(/ d="[^"]+"/g);

test('every sign reads on its own colour, and that on a light and on a dark bar', () => {
    assert.deepEqual(Object.keys(SIGNS), MARKS);
    for (const mark of MARKS) {
        const {colour, on} = SIGNS[mark];
        assert.ok(contrast(on, colour) >= 4.5, mark);
        for (const bar of ['#F4F5F8', '#131313'])
            assert.ok(contrast(colour, bar) >= 3, `${mark} on ${bar}`);
    }
});

test('every sign has its own outline', () => {
    assert.equal(new Set(MARKS.map(m => SIGNS[m].shape.map(p => p.d).join())).size, MARKS.length);
});

test('bar and desktop show the same sign, there with a white ring', () => {
    for (const mark of MARKS) {
        const plain = shapes(signSvg(mark)), ringed = shapes(ringedSignSvg(mark));
        assert.deepEqual(ringed.slice(-plain.length), plain);
        assert.ok(colours(ringedSignSvg(mark)).includes('#FFFFFF'));
    }
});

test('the logo in the bar leaves a gap around the sign, and stays whole elsewhere', () => {
    for (const {icon, iconOnDark} of Object.values(PROVIDERS)) {
        for (const name of [icon, iconOnDark].filter(Boolean)) {
            const logo = readFileSync(new URL(`icons/${name}`, EXT), 'utf8');
            const svg = logoWithGap(logo, 'approval', {size: 36, x: 20, y: -1, sign: 22});
            for (const d of shapes(logo))
                assert.ok(svg.includes(d), name);
            assert.ok(svg.includes(SIGNS.approval.shape[0].d), `${name}: the gap has the outline of the sign`);
            assert.equal(svg.match(/<svg/g).length, svg.match(/<\/svg>/g).length);
        }
    }
});

test('in a notification every logo stands out on its plate, whatever the theme', () => {
    for (const [id, {icon}] of Object.entries(PROVIDERS)) {
        const read = name => readFileSync(new URL(`icons/${name}`, EXT), 'utf8');
        const logo = read(icon), svg = notificationLogo(id, read);
        assert.ok(svg.includes(logo.match(/ d="[^"]+"/)[0]), icon);
        assert.equal(svg.match(/<svg/g).length, svg.match(/<\/svg>/g).length);
        const plate = svg.match(/<rect[^>]* fill="(#[0-9A-F]{6})"/)[1];
        for (const colour of colours(logo))
            assert.ok(contrast(colour, plate) >= 3, icon);
    }
    assert.equal(notificationLogo('some-other-tool', assert.fail), null);
});

test('the website gets signs that stand on their own', () => {
    for (const mark of MARKS)
        assert.deepEqual(colours(signSvg(mark)), [SIGNS[mark].colour, SIGNS[mark].on]);
    assert.deepEqual(colours(checkSvg()), [SIGNS.done.colour]);
});
