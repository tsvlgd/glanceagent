// Which bar counts as dark, and that every logo can be seen on its bar.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {isDarkBar} from '../../extension/glanceagent@mehfooj.dev/lib/core/bar.js';
import {PROVIDERS} from '../../extension/glanceagent@mehfooj.dev/lib/providers.js';

const colour = (hex, alpha = 255) => ({red: parseInt(hex.slice(0, 2), 16), green: parseInt(hex.slice(2, 4), 16), blue: parseInt(hex.slice(4, 6), 16), alpha});
const LIGHT_TEXT = colour('F2F2F2'), DARK_TEXT = colour('1D1D1F');

test('a solid bar is judged by its own colour', () => {
    for (const hex of ['000000', '131313', '303030', '1E3A5F'])
        assert.equal(isDarkBar(colour(hex), LIGHT_TEXT), true, hex);
    for (const hex of ['F4F5F8', 'FFFFFF', 'C0C4CC'])
        assert.equal(isDarkBar(colour(hex), DARK_TEXT), false, hex);
    assert.equal(isDarkBar(colour('FAFAFA'), LIGHT_TEXT), false); // whatever the text says
});

test('a see through bar is judged by its text', () => {
    for (const alpha of [0, 60, 127]) {
        assert.equal(isDarkBar(colour('000000', alpha), LIGHT_TEXT), true);
        assert.equal(isDarkBar(colour('000000', alpha), DARK_TEXT), false);
    }
});

test('every logo can be loaded', () => {
    for (const {icon, iconOnDark} of Object.values(PROVIDERS)) {
        for (const file of [icon, iconOnDark].filter(Boolean)) {
            const text = readFileSync(new URL(`../../extension/glanceagent@mehfooj.dev/icons/${file}`, import.meta.url), 'utf8');
            // GNOME reads the first 128 bytes to recognise an image, and shows
            // another icon without a word when it does not.
            const start = text.indexOf('<svg');
            assert.ok(start >= 0 && start < 100, `${file}: keep long comments inside <svg>`);
        }
    }
});
