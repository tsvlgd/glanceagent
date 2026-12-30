// Sizes and places of what a top bar icon draws, from the height of the bar. Pure.
// Whole pixels, before the display scale: a bar is 32 high in stock GNOME, more
// with larger text or another theme. Nothing here ever makes the bar higher.
//
// The logo takes nine tenths of the height: 36 of 40. The sign lies on its top
// right corner and reaches out to the right, the state dot in its lower right
// corner, which every logo leaves free. The number of sessions stands behind both.

const SMALLEST = 10;

export function sizesFor(barHeight) {
    const bar = Math.floor(barHeight);
    const logo = Math.max(SMALLEST, 2 * Math.round(bar * 0.45));
    const sign = signFor(logo);
    const out = outFor(logo);
    const dot = Math.max(4, Math.round(bar / 7));
    return {
        bar, logo, top: Math.max(0, Math.floor((bar - logo) / 2)),
        sign, signX: logo + out - sign, signY: 1,
        dot, dotX: logo + 2 - dot, dotY: bar - 2 - dot,
        number: Math.round(logo * 0.38), numberX: logo + out + 2,
    };
}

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
