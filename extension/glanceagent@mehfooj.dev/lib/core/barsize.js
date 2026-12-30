// Sizes and places of what a top bar icon draws, from the height of the bar. Pure.
// Whole pixels, before the display scale: a bar is 32 high in stock GNOME, more
// with larger text or another theme. Nothing here ever makes the bar higher.
//
//   plain    the logo over its state dot
//   capsule  the logo on a white plate, then the sign, in a solid capsule
//
// Both can have the number of sessions at the end. The work motion and the hop
// go up by step and hop, 3 pixels where there is room and 2 otherwise, and still
// leave a pixel free at the top. A logo of 30 in a bar of 40 would leave only 2,
// which is hard to see.

const LARGEST = 28, SMALLEST = 10;
const HIGHEST = 3;
const TOP = 3, DOT_GAP = 1, DOT = 4, BOTTOM = 2;
const AROUND = TOP + DOT_GAP + DOT + BOTTOM;
// White around the logo, and colour around its plate.
const RING = 2;

const even = v => 2 * Math.floor(v / 2);

export function sizesFor(barHeight) {
    const bar = Math.floor(barHeight);
    const logo = Math.max(SMALLEST, Math.min(LARGEST, even(bar - AROUND)));
    const top = TOP + Math.max(0, Math.floor((bar - logo - AROUND) / 2));
    const capsule = logo + 2 * RING;
    const capsuleTop = Math.max(0, Math.floor((bar - capsule) / 2));
    return {
        bar, logo, top, capsule, capsuleTop,
        step: Math.min(HIGHEST, top - 1), hop: Math.min(HIGHEST, capsuleTop - 1),
        dot: DOT, dotTop: top + logo + DOT_GAP,
        plate: logo, plateLogo: logo - 2 * RING,
        sign: 2 * Math.round(capsule * 0.275), signGap: Math.round(capsule * 0.18), end: Math.round(capsule * 0.26),
        number: Math.round(logo * 0.44), numberGap: Math.round(logo * 0.12),
    };
}

// number: the width of the session count, 0 without one. open: 0 plain, 1 capsule.
export function plainPlaces(s, number = 0) {
    return {
        open: 0,
        width: s.logo + (number ? s.numberGap + number : 0),
        logo: s.logo, logoX: 0, logoY: s.top,
        numberX: s.logo + s.numberGap,
    };
}

export function capsulePlaces(s, number = 0) {
    const signEnd = signX(s) + s.sign;
    return {
        open: 1,
        width: signEnd + (number ? s.numberGap + number : 0) + s.end,
        logo: s.plateLogo, logoX: 2 * RING, logoY: s.capsuleTop + 2 * RING,
        numberX: signEnd + s.numberGap,
    };
}

export const signX = s => RING + s.plate + s.signGap;

// Somewhere on the way from one to the other; t from 0 to 1.
export function between(from, to, t) {
    return Object.fromEntries(Object.keys(to).map(k => [k, from[k] + (to[k] - from[k]) * t]));
}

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
