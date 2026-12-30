// The drawings of the signs: they read on their capsule or disc, and without colour.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {SIGNS, checkSvg, glyphSvg, outlinedLogo, ringedSignSvg, signSvg} from '../../extension/glanceagent@mehfooj.dev/lib/core/markart.js';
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

test('glyph and number read on the colour of the sign', () => {
    assert.deepEqual(Object.keys(SIGNS), MARKS);
    for (const mark of MARKS)
        assert.ok(contrast(SIGNS[mark].on, SIGNS[mark].colour) >= 4.5, mark);
});

test('every sign has its own shape', () => {
    assert.equal(new Set(MARKS.map(m => shapes(glyphSvg(m)).join())).size, MARKS.length);
});

test('bar and tile show the same glyph in the same colours', () => {
    for (const mark of MARKS) {
        const {colour, on} = SIGNS[mark];
        assert.deepEqual(colours(glyphSvg(mark)), [on]);
        for (const c of [colour, on])
            assert.ok(colours(ringedSignSvg(mark)).includes(c), `${mark} ${c}`);
        assert.deepEqual(shapes(ringedSignSvg(mark)).slice(2), shapes(glyphSvg(mark)));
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

test('on the desktop every logo has a light outline all around, and stays whole', () => {
    for (const {icon} of Object.values(PROVIDERS)) {
        const logo = readFileSync(new URL(`icons/${icon}`, EXT), 'utf8'), svg = outlinedLogo(logo);
        const path = logo.match(/ d="[^"]+"/)[0];
        assert.ok(svg.lastIndexOf(path) > svg.lastIndexOf('stroke='), `${icon}: the logo is on top`);
        assert.ok(svg.includes('<g stroke="#FFFFFF" stroke-opacity="1"'), icon);
        assert.ok(!svg.includes('<rect'), `${icon}: no square`);
        for (const colour of colours(logo))
            assert.ok(contrast(colour, '#FFFFFF') >= 3, `${icon} on its outline`);
        assert.equal(svg.match(/<svg/g).length, svg.match(/<\/svg>/g).length);
    }
});

test('the website gets signs that stand on their own', () => {
    for (const mark of MARKS)
        assert.deepEqual(colours(signSvg(mark)), [SIGNS[mark].colour, SIGNS[mark].on]);
    assert.deepEqual(colours(checkSvg()), [SIGNS.done.colour]);
});
