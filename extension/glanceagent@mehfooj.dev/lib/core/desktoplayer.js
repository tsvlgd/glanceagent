// Which windows are the desktop itself, not an app on top of it. Pure.
//
// Programs that draw desktop icons or a live wallpaper use one window per
// monitor. On X11 its type says so. On Wayland a client cannot set that type, so
// the extension that starts it puts it behind everything, and we go by its name
// or by what no app window does: cover a whole monitor, top bar included, on
// every workspace, without being maximised or fullscreen.

const NAMES = [
    /^Desktop Icons/, // Desktop Icons NG, also as shipped by Ubuntu, and its GTK 4 version
    /^@!-?\d+,-?\d+;\w*B/, // older versions: position, then B for "keep at the bottom"
    /HanabiRenderer/, // Hanabi live wallpaper
];

// w: {title, wmClass, desktopType, marked, everyWorkspace, maximized, fullscreen, rect, monitor}
export function isDesktopWindow(w) {
    if (w.desktopType || w.marked || NAMES.some(n => n.test(w.title ?? '') || n.test(w.wmClass ?? '')))
        return true;
    const {rect: r, monitor: m} = w;
    return Boolean(w.everyWorkspace && !w.maximized && !w.fullscreen && m &&
        r.x === m.x && r.y === m.y && r.width === m.width && r.height === m.height);
}
