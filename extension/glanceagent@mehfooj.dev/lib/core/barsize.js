// Sizes and places of what a top bar icon draws, from the height of the bar. Pure.
// Whole pixels, before the display scale: a bar is 32 high in stock GNOME, more
// with larger text or another theme. Nothing here ever makes the bar higher.
//
// The logo takes nine tenths of the height: 36 of 40. The sign lies on its top
// right corner and reaches out to the right, the state dot in its lower right
// corner, which every logo leaves free. The number of sessions stands behind both.
//
// The user can choose the size of the logo. It is always the same in the top bar
// and on the desktop: a number that does not fit the bar is limited in both.

const SMALLEST = 10;
const SMALLEST_CHOICE = 16;

// size: the logo the user chose; 0 fits the bar.
export function sizesFor(barHeight, size = 0) {
    const bar = Math.floor(barHeight);
    const fit = Math.max(SMALLEST, 2 * Math.round(bar * 0.45));
    const logo = Math.min(fit, chosen(size) || fit);
    const topOf = height => Math.max(0, Math.floor((bar - height) / 2));
    const top = topOf(logo);
    const inward = top - topOf(fit); // sign and dot stay at the corners of a smaller logo
    const sign = signFor(logo);
    const out = outFor(logo);
    const dot = Math.max(4, Math.round(bar / 7 * logo / fit));
    return {
        bar, logo, top,
        sign, signX: logo + out - sign, signY: 1 + inward,
        dot, dotX: logo + 2 - dot, dotY: bar - 2 - dot - inward,
        number: Math.round(logo * 0.38), numberX: logo + out + 2,
    };
}

const chosen = size => (size > 0 ? Math.max(SMALLEST_CHOICE, size) : 0);

// What to tell a person about the size asked for, or '' when it is used as it is.
// limit: the largest that fits the bar, 0 when not known. scripts/config.py says the same.
export function sizeNote(asked, limit) {
    if (limit && asked > limit)
        return `${asked} asked, ${limit} used: that is the largest that fits your top bar.`;
    if (asked > 0 && asked < SMALLEST_CHOICE)
        return `${asked} asked, ${SMALLEST_CHOICE} used: that is the smallest.`;
    return '';
}

export const sizeRange = limit => (limit ? `0 to ${limit} on this computer` : '');

// The sign on a logo of this size, and how far it reaches out of its corner.
export const signFor = logo => 2 * Math.round(logo * 0.305);
export const outFor = logo => Math.round(logo / 6);

// The glass square around a logo on the desktop.
export const squareFor = logo => 2 * Math.round(logo * 0.75);

// The clock is in the middle of the bar. What our icons take on one side of it
// is left empty on the other, so that it stays where it is.
// children: what is in the centre, in order; clock: which one is the clock;
// extra: Map of child to the pixels to make up for.
export function balance(children, clock, extra) {
    const at = children.indexOf(clock);
    let sum = 0;
    if (at >= 0)
        children.forEach((child, i) => (sum += (i < at ? 1 : -1) * (extra.get(child) ?? 0)));
    return {before: Math.max(0, -sum), after: Math.max(0, sum)};
}
