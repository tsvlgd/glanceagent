// Is the top bar dark? Decided by what the theme really paints, not by the
// system's dark setting: a theme can have a dark bar in light mode. Pure.

// Above this a dark logo stands out more than a light one.
const MIDDLE = 0.2;

function luminance({red, green, blue}) {
    const [r, g, b] = [red, green, blue].map(v => v / 255)
        .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Colours with red, green, blue and alpha from 0 to 255. Through a see through
// bar the wallpaper shows; then the theme's text colour tells, which was chosen
// to be read there.
export function isDarkBar(background, text) {
    return background.alpha >= 128 ? luminance(background) < MIDDLE : luminance(text) >= MIDDLE;
}
