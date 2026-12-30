// The drawings of the marks (markFor in attention.js) as SVG text, on a grid of
// 12 by 12. Each need has its own outline, so it reads without colour too: a
// padlock, a speech bubble, a triangle, and a check for a result. Pure.
//
// Every colour keeps at least 3 to 1 on a light and on a dark bar.

const AMBER = '#B97A00', RED = '#C93A32', GREEN = '#1F8A4C', INK = '#1F2329', WHITE = '#FFFFFF';

const fill = (d, width = 0) => ({d, width, filled: true});
const line = (d, width) => ({d, width, filled: false});
const dot = (x, y, r) => fill(`M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`);

const CHECK = 'M1.7 6.5L4.6 9.4L10.3 2.9';

const SIGNS = {
    approval: {
        colour: AMBER, on: INK,
        shape: [fill('M3 5.2H9A1.7 1.7 0 0 1 10.7 6.9V9.8A1.7 1.7 0 0 1 9 11.5H3A1.7 1.7 0 0 1 1.3 9.8V6.9A1.7 1.7 0 0 1 3 5.2Z'),
            line('M3.5 5.8V4a2.5 2.5 0 0 1 5 0V5.8', 1.9)],
        glyph: [dot(6, 7.8, 1.1), line('M6 8V9.7', 1.1)],
    },
    question: {
        colour: AMBER, on: INK,
        shape: [fill('M3.7 0.6H8.3A3.2 3.2 0 0 1 11.5 3.8V6.2A3.2 3.2 0 0 1 8.3 9.4H3.7A3.2 3.2 0 0 1 0.5 6.2V3.8A3.2 3.2 0 0 1 3.7 0.6Z'),
            fill('M2.5 8.6L2.1 11.5L6 9Z', 0.6)],
        glyph: [line('M4.35 3.9A1.7 1.7 0 1 1 6.95 5.3C6.35 5.65 6 5.9 6 6.4', 1.3), dot(6, 7.95, 0.8)],
    },
    error: {
        colour: RED, on: WHITE,
        shape: [fill('M6 1.7L10.8 10.3H1.2Z', 1.6)],
        glyph: [line('M6 4.5V7.2', 1.5), dot(6, 9.25, 0.85)],
    },
    // On a desktop tile only; in the bar a result is a pill around the icon.
    done: {
        colour: GREEN, on: WHITE,
        shape: [fill('M-0.5 0.5H6.5A5.5 5.5 0 0 1 6.5 11.5H-0.5A5.5 5.5 0 0 1 -0.5 0.5Z')],
        glyph: [line('M0.2 6.2L2.2 8.2L6 3.9', 1.6)],
    },
};

const draw = (parts, colour, grow = 0) => parts.map(({d, width, filled}) =>
    `<path d="${d}" fill="${filled ? colour : 'none'}" stroke="${colour}" stroke-width="${width + grow}" stroke-linecap="round" stroke-linejoin="round"/>`).join('');

// Large, so that it is always scaled down and stays sharp.
const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="${viewBox}">${body}</svg>`;

// The sign alone, 12 by 12. In the bar it needs no ring: see logoWithGap().
export function signSvg(mark) {
    const {colour, on, shape, glyph} = SIGNS[mark];
    return svg('0 0 12 12', draw(shape, colour) + draw(glyph, on));
}

// The sign with a white ring, 20 by 20, for a place whose colour is unknown
// (a tile's corner over the wallpaper). It touches the top and right edges.
export function ringedSignSvg(mark) {
    const {colour, on, shape, glyph} = SIGNS[mark];
    return svg('-7 -1 20 20', draw(shape, WHITE, 2) + draw(shape, colour) + draw(glyph, on));
}

export function checkSvg() {
    return svg('0 0 12 12', draw([line(CHECK, 2.1)], GREEN));
}

// The logo with a gap of one pixel around the sign. The bar itself shows
// through, so this works on any bar without knowing its colour.
// size: the logo in pixels; x, y: where the sign's grid starts on it.
export function logoWithGap(logo, mark, {size, x, y}) {
    const unit = 24 / size;
    const inner = logo.slice(logo.indexOf('<svg'));
    return svg('0 0 24 24', `<defs><mask id="gap" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/>` +
        `<g transform="scale(${unit}) translate(${x} ${y})">${draw(SIGNS[mark].shape, '#000', 2)}</g></mask></defs><g mask="url(#gap)">${inner}</g>`);
}

// The logo on a light rounded plate, for a notification: its colour differs
// between themes and is not known here. The faint edge shows on a white one.
export function logoOnPlate(logo) {
    const inner = logo.slice(logo.indexOf('<svg'));
    return svg('0 0 48 48', '<rect x="0.5" y="0.5" width="47" height="47" rx="11" fill="#FFFFFF" stroke="#000000" stroke-opacity="0.15"/>' +
        `<svg x="8" y="8" width="32" height="32" viewBox="0 0 24 24">${inner}</svg>`);
}
