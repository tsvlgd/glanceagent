// The drawings of the marks: they stand out on a light and on a dark bar, and
// the gap around a sign is cut out of the real logo.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';

import {checkSvg, logoWithGap, ringedSignSvg, signSvg} from '../../extension/glanceagent@mehfooj.dev/lib/core/markart.js';
import {PROVIDERS, notificationLogo} from '../../extension/glanceagent@mehfooj.dev/lib/providers.js';

const EXT = new URL('../../extension/glanceagent@mehfooj.dev/', import.meta.url);
const BARS = {light: [244, 245, 248], dark: [19, 19, 19]};
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const luminance = c => c.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}
const colours = svg => [...new Set(svg.match(/#[0-9A-F]{6}/g))].map(rgb);

test('signs stand out on both bars, and what is inside stands out on the sign', () => {
    for (const mark of ['approval', 'question', 'error']) {
        const [sign, glyph] = colours(signSvg(mark));
        for (const [name, bar] of Object.entries(BARS))
            assert.ok(contrast(sign, bar) >= 3, `${mark} on the ${name} bar`);
        assert.ok(contrast(glyph, sign) >= 3, `inside ${mark}`);
    }
    const [ring, pill] = colours(ringedSignSvg('done'));
    assert.ok(contrast(ring, pill) >= 3);
});

test('the done pill stands out on both bars, and its check and number on it', () => {
    const css = readFileSync(new URL('stylesheet.css', EXT), 'utf8');
    const value = (cls, name) => rgb(css.match(new RegExp(`\\.${cls} \\{[^}]*?[ ;]${name}: [^;]*(#[0-9A-F]{6})`))[1]);
    const pill = value('aimon-done-pill', 'background-color');
    for (const [name, bar] of Object.entries(BARS))
        assert.ok(contrast(value('aimon-done-pill', 'border'), bar) >= 3, `outline on the ${name} bar`);
    assert.ok(contrast(colours(checkSvg())[0], pill) >= 3, 'check');
    assert.ok(contrast(value('aimon-panel-count-done', 'color'), pill) >= 4.5, 'number');
});

test('the gap is cut out of every logo, which stays whole otherwise', () => {
    for (const file of readdirSync(new URL('icons/', EXT))) {
        const logo = readFileSync(new URL(`icons/${file}`, EXT), 'utf8');
        const path = logo.match(/ d="[^"]+"/)[0];
        for (const mark of ['approval', 'question', 'error']) {
            const svg = logoWithGap(logo, mark, {size: 22, x: 12, y: -2});
            assert.ok(svg.includes(path) && svg.includes('mask="url(#gap)"'), `${file} ${mark}`);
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
        const plate = rgb(svg.match(/<rect[^>]* fill="(#[0-9A-F]{6})"/)[1]);
        for (const colour of colours(logo))
            assert.ok(contrast(colour, plate) >= 3, icon);
    }
    assert.equal(notificationLogo('some-other-tool', assert.fail), null);
});
