// One code path for GNOME Shell 46 to 51. Each helper picks what the running
// shell offers, detected once, instead of branching on version numbers.

import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

// St.BoxLayout gained `orientation` in GNOME 48 and lost `vertical` in 51.
const HAS_ORIENTATION = Boolean(GObject.Object.find_property.call(St.BoxLayout, 'orientation'));

// new St.BoxLayout with the same `vertical` flag on every version.
export function boxLayout({vertical = false, ...params} = {}) {
    if (!HAS_ORIENTATION)
        return new St.BoxLayout({...params, vertical});
    const orientation = vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL;
    return new St.BoxLayout({...params, orientation});
}
