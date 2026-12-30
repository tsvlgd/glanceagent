// The sign that shows what an agent needs, on the corner of its top bar icon and
// of its desktop icon. Which one is decided in lib/core/attention.js, how it looks
// in lib/core/markart.js, and the sizes in lib/core/barsize.js.
//
// Signs are still. They appear and leave with one short animation, or at once
// when motion is off. Plain images only: no shaders and no offscreen effects.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {outFor, signFor, sizesFor} from '../core/barsize.js';
import {logoWithGap, ringedSignSvg, signSvg} from '../core/markart.js';

const SHOW_MS = 160;
// Parts of its 20 that the image of a ringed sign has around the 12 of the sign.
const RINGED = 20 / 12;

const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const image = text => Gio.BytesIcon.new(new GLib.Bytes(new TextEncoder().encode(text)));

class Sign {
    constructor(draw, props = {}) {
        this.mark = null;
        this._draw = draw;
        this.actor = new St.Icon({style_class: 'aimon-mark', visible: false, opacity: 0, ...props});
    }

    set(mark, {animate}) {
        if (mark === this.mark)
            return;
        this.mark = mark;
        if (mark) {
            this.actor.gicon = image(this._draw(mark));
            this.actor.visible = true;
        }
        this.actor.ease({
            opacity: mark ? 255 : 0, duration: animate && this.actor.mapped ? SHOW_MS : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                this.actor.visible = this.mark !== null;
            },
        });
    }

    // Before the actors go: a running animation must not end on a dead one.
    destroy() {
        this.actor.remove_all_transitions();
    }
}

// A sign in the top right corner of a desktop icon (a BinLayout).
export class TileMark extends Sign {
    constructor(tile) {
        super(ringedSignSvg, {x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        tile.add_child(this.actor);
    }

    // logo: the size of the logo on it.
    setSize(logo) {
        this.actor.icon_size = Math.round(signFor(logo) * RINGED);
        this.actor.translation_x = outFor(logo) * scale();
        this.actor.translation_y = -this.actor.translation_x;
    }
}

// The content of one top bar button: the logo with its state dot or a sign, and
// the number of sessions.
export class MarkedIcon {
    // logo: a Gio.File, or null for an agent without one. logoOnDark: its version
    // for a dark bar, or null when the usual one is fine there. onWidth(): the
    // width has changed.
    constructor(logo, logoOnDark, {dot, count, onWidth}) {
        this._file = logo;
        this._fileOnDark = logoOnDark;
        this._dark = false;
        this._dot = dot;
        this._count = count;
        this._onWidth = onWidth;
        this._sizes = null;
        this._width = 0;
        this._texts = new Map(); // logo file -> its SVG text

        const fallback = new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'});
        this.logoActor = new St.Icon({gicon: fallback, fallback_gicon: fallback, style_class: 'aimon-panel-icon'});
        this._sign = new Sign(signSvg);
        // Logo and sign move together, dot and number stay.
        this.icon = new St.Widget();
        this.icon.add_child(this.logoActor);
        this.icon.add_child(this._sign.actor);
        // Everything has a fixed place, so that no theme can shift or squeeze it.
        this.actor = new St.Widget({x_expand: false});
        for (const child of [this.icon, dot, count])
            this.actor.add_child(child);
        this._showLogo();
    }

    get mark() {
        return this._sign.mark;
    }

    // For the test harness: what is really on screen.
    get shown() {
        return {sign: this._sign.actor.visible, dot: this._dot.opacity > 0};
    }

    get parts() {
        return {logo: this.logoActor, sign: this._sign.actor, dot: this._dot, count: this._count};
    }

    // The logo file in use (test harness only).
    get logo() {
        return this._current()?.get_basename() ?? null;
    }

    // Screen pixels beyond a single logo.
    get extra() {
        return this._sizes ? this._width - this._sizes.logo * scale() : 0;
    }

    setDarkBar(dark) {
        if (dark === this._dark)
            return;
        this._dark = dark;
        this._showLogo();
    }

    // height: of the bar, in screen pixels. size: of the logo in the settings.
    setBar(height, size) {
        const s = sizesFor(height / scale(), size);
        this._sizes = s;
        this.logoActor.icon_size = s.logo;
        this._sign.actor.icon_size = s.sign;
        this._count.style = `font-size: ${s.number}px;`;
        this._showLogo();
        this._place();
    }

    setCount(count) {
        const text = count > 1 ? String(count) : '';
        if (text === this._count.text)
            return;
        this._count.text = text;
        this._count.visible = Boolean(text);
        this._place();
    }

    set(mark, options) {
        if (mark === this.mark)
            return;
        this._sign.set(mark, options);
        this._showLogo();
        // The dot is there only while there is no sign.
        this._dot.opacity = mark ? 0 : 255;
    }

    _place() {
        const s = this._sizes, k = scale();
        if (!s)
            return;
        const px = v => Math.round(v * k);
        this.icon.set_size(px(s.logo), px(s.bar));
        this.logoActor.set_position(0, px(s.top));
        this._sign.actor.set_position(px(s.signX), px(s.signY));
        this._dot.set_size(px(s.dot), px(s.dot));
        this._dot.set_position(px(s.dotX), px(s.dotY));
        // A sign reaches out into the space beside the icon, so that nothing in
        // the bar moves when it comes or goes.
        let width = px(s.logo);
        if (this._count.text) {
            const [, high] = this._count.get_preferred_height(-1);
            this._count.set_position(px(s.numberX), Math.round((px(s.bar) - high) / 2));
            width = px(s.numberX) + Math.ceil(this._count.get_preferred_width(-1)[1]);
        }
        if (width !== this._width) {
            this._width = width;
            this.actor.width = width;
            this._onWidth();
        }
    }

    _current() {
        return this._dark && this._fileOnDark ? this._fileOnDark : this._file;
    }

    _showLogo() {
        const file = this._current();
        if (!file)
            return; // the themed icon follows the text colour
        const text = this.mark && this._sizes ? this._textOf(file) : null;
        const s = this._sizes;
        this.logoActor.gicon = text
            ? image(logoWithGap(text, this.mark, {size: s.logo, x: s.signX, y: s.signY - s.top, sign: s.sign}))
            : Gio.FileIcon.new(file);
    }

    _textOf(file) {
        const name = file.get_basename();
        if (!this._texts.has(name)) {
            try {
                this._texts.set(name, new TextDecoder().decode(file.load_contents(null)[1]));
            } catch (e) {
                console.warn(`GlanceAgent: cannot read ${file.get_path()}: ${e.message}`);
                this._texts.set(name, null);
            }
        }
        return this._texts.get(name);
    }

    destroy() {
        this._sign.destroy();
    }
}
