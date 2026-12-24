// Placement with several monitors. Pure. Monitors are rectangles in one shared
// plane: {x, y, width, height}. They can differ in size, so parts of the plane
// belong to no monitor and nothing must be placed there.

function distance(m, x, y) {
    const dx = Math.max(m.x - x, 0, x - (m.x + m.width - 1));
    const dy = Math.max(m.y - y, 0, y - (m.y + m.height - 1));
    return Math.hypot(dx, dy);
}

// The monitor that shows the point, or the nearest one.
export function monitorAt(monitors, x, y) {
    let best = null, least = Infinity;
    for (const m of monitors) {
        const d = distance(m, x, y);
        if (d < least)
            [best, least] = [m, d];
    }
    return best;
}

// Move a w by h box so that it lies fully inside one monitor.
export function fitInside(m, x, y, w, h, margin = 0) {
    const fit = (v, lo, room) => Math.round(Math.max(lo + margin, Math.min(v, lo + room - margin)));
    return [fit(x, m.x, m.width - w), fit(y, m.y, m.height - h)];
}
