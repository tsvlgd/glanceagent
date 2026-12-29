// Is something we drew at an impossible place or size? Pure.

// Far beyond any desktop, far below the values that blank the top bar.
const LIMIT = 100000;

// box: {x, y, width, height} of what an actor paints, null while unknown.
export function isImpossible(box) {
    return box !== null && ![box.x, box.y, box.width, box.height].every(v => Math.abs(v) <= LIMIT);
}

// What to do about the nth failure since login: put the icons back once, then
// leave them out, so that the bar stays usable whatever is wrong.
export function remedy(failures) {
    return failures <= 1 ? 'rebuild' : 'remove';
}
