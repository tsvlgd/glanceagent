// Which desktop icons are parked and which float. Pure: no gi:// imports, so Node
// tests can use it. The place where the user dropped an icon is saved. In a corner
// of the screen it is parked there; anywhere else it floats on from there.

const NEAR = 80;

// box and area: {x, y, width, height}. The name of the corner the box lies in, or null.
export function cornerOf(box, area, near = NEAR) {
    const left = box.x - area.x, right = area.x + area.width - box.x - box.width;
    const top = box.y - area.y, bottom = area.y + area.height - box.y - box.height;
    if (Math.min(left, right) > near || Math.min(top, bottom) > near)
        return null;
    return `${top <= bottom ? 'top' : 'bottom'} ${left <= right ? 'left' : 'right'}`;
}

// The saved place of a provider's icon, or null.
export function placeOf(positions, provider) {
    const p = positions?.[provider];
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 ? p : null;
}

// inCorner(place): whether that place is in a corner of its screen.
export function isParked(positions, provider, inCorner = () => true) {
    const place = placeOf(positions, provider);
    return place !== null && inCorner(place);
}

// Positions without one provider: its icon floats again.
export function release(positions, provider) {
    const next = {...positions};
    delete next[provider];
    return next;
}
