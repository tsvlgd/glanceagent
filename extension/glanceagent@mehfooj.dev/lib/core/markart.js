// The signs (markFor in attention.js) as SVG text. The top bar and the desktop
// tiles use the same glyphs and colours. Each need has its own shape, so it reads
// without colour too: a padlock, a question mark, an exclamation mark, and a
// check for a result. Pure.
//
// A glyph always lies on the solid colour of its sign, never on the bar or the
// wallpaper, so it reads the same everywhere: at least 4.5 to 1.

const AMBER = '#F5B73B', RED = '#D33D34', GREEN = '#1E8550', INK = '#2A1D00', WHITE = '#FFFFFF';

const fill = d => ({d, width: 0, filled: true});
const line = (d, width) => ({d, width, filled: false});
const dot = (x, y, r) => fill(`M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`);

// colour: the capsule or the disc. on: the glyph and the number on it. The
// glyphs are drawn on a grid of 16 by 16.
export const SIGNS = {
    approval: {
        colour: AMBER, on: INK,
        glyph: [fill('M4.5 7H11.5A2 2 0 0 1 13.5 9V12.5A2 2 0 0 1 11.5 14.5H4.5A2 2 0 0 1 2.5 12.5V9A2 2 0 0 1 4.5 7Z'),
            line('M5 7.5V5a3 3 0 0 1 6 0V7.5', 1.9)],
    },
    question: {
        colour: AMBER, on: INK,
        glyph: [line('M4.7 5.4A3.3 3.3 0 1 1 9.8 8.1C8.6 8.9 8 9.4 8 10.3', 2.2), dot(8, 13.7, 1.4)],
    },
    error: {
        colour: RED, on: WHITE,
        glyph: [line('M8 2.6V9', 2.7), dot(8, 13.2, 1.55)],
    },
    done: {
        colour: GREEN, on: WHITE,
        glyph: [line('M2.8 8.7L6.4 12.3L13.2 4.5', 2.4)],
    },
};

const draw = (parts, colour) => parts.map(({d, width, filled}) =>
    `<path d="${d}" fill="${filled ? colour : 'none'}" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`).join('');

// Large, so that it is always scaled down and stays sharp.
const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="${viewBox}">${body}</svg>`;

// The glyph alone, for the capsule in the top bar.
export function glyphSvg(mark) {
    const {on, glyph} = SIGNS[mark];
    return svg('0 0 16 16', draw(glyph, on));
}

// On a disc, 12 by 12.
const disc = ({colour, on, glyph}) =>
    `${draw([dot(6, 6, 6)], colour)}<g transform="translate(1.9 1.9) scale(0.5125)">${draw(glyph, on)}</g>`;

// The disc with a white ring, 20 by 20, for the corner of a desktop tile. It
// touches the top and right edges, so the image lies on the tile it belongs to.
export function ringedSignSvg(mark) {
    return svg('-7 -1 20 20', draw([dot(6, 6, 7)], WHITE) + disc(SIGNS[mark]));
}

// The logo alone, for a wallpaper that can have any colour: a thin white outline
// keeps a dark logo apart from a dark one, a faint shade both from a light one.
export function outlinedLogo(logo) {
    const inner = logo.slice(logo.indexOf('<svg')).replace('<svg', '<svg x="0" y="0" width="24" height="24" overflow="visible"');
    const line = (colour, opacity, width) => `<g stroke="${colour}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linejoin="round">${inner}</g>`;
    return svg('-1.5 -1.5 27 27', `${line('#000000', 0.07, 3)}${line('#000000', 0.1, 2.2)}${line(WHITE, 1, 1.5)}${inner}`);
}

// The logo on a light rounded plate, for a notification: its colour differs
// between themes and is not known here. The faint edge shows on a white one.
export function logoOnPlate(logo) {
    const inner = logo.slice(logo.indexOf('<svg'));
    return svg('0 0 48 48', '<rect x="0.5" y="0.5" width="47" height="47" rx="11" fill="#FFFFFF" stroke="#000000" stroke-opacity="0.15"/>' +
        `<svg x="8" y="8" width="32" height="32" viewBox="0 0 24 24">${inner}</svg>`);
}

// Only the website uses these two: the disc without a ring, and the green check.
export const signSvg = mark => svg('0 0 12 12', disc(SIGNS[mark]));
export const checkSvg = () => svg('0 0 16 16', draw(SIGNS.done.glyph, GREEN));
