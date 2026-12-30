// The sign that shows what an agent needs: a capsule around its top bar icon, a
// disc in the corner of its desktop tile. Which one is decided in
// lib/core/attention.js, how it looks in lib/core/markart.js, and the sizes in the
// bar in lib/core/barsize.js.
//
// Signs are still. They appear and leave with one short animation, or at once
// when motion is off. Plain images only: no shaders and no offscreen effects.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {between, capsulePlaces, plainPlaces, signX, sizesFor} from '../core/barsize.js';
import {SIGNS, glyphSvg, ringedSignSvg} from '../core/markart.js';

const SHOW_MS = 160;
// Of the size of the desktop icon. The disc is 14 of the 20 parts of its image.
const TILE_SIGN = 0.66;
const TILE_OUT = 0.08;

const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
export const image = text => Gio.BytesIcon.new(new GLib.Bytes(new TextEncoder().encode(text)));

// A sign in the top right corner of a tile (a BinLayout).
export class TileMark {
    constructor(tile) {
        this.mark = null;
        this._icon = new St.Icon({style_class: 'aimon-mark', visible: false, opacity: 0,
            x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START});
        tile.add_child(this._icon);
    }

    // px: the size of the desktop icon.
    setSize(px) {
        this._icon.icon_size = Math.round(px * TILE_SIGN);
        this._icon.translation_x = Math.round(px * TILE_OUT) * scale();
        this._icon.translation_y = -this._icon.translation_x;
    }

    get actor() {
        return this._icon;
    }

    set(mark, {animate}) {
        if (mark === this.mark)
            return;
        this.mark = mark;
        if (mark) {
            this._icon.gicon = image(ringedSignSvg(mark));
            this._icon.visible = true;
        }
        this._icon.ease({
            opacity: mark ? 255 : 0, duration: animate ? SHOW_MS : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                this._icon.visible = this.mark !== null;
            },
        });
    }

    // Before the actors go: a running animation must not end on a dead one.
    destroy() {
        this._icon.remove_all_transitions();
    }
}

// The content of one top bar button: the logo over its state dot, or in a capsule
// with a sign, and the number of sessions.
export class MarkedIcon {
    // logo: a Gio.File, or null for an agent without one. logoOnDark: its version
    // for a dark bar, or null when the usual one is fine there. onWidth(): the
    // width has changed, also at every step of the animation.
    constructor(logo, logoOnDark, {dot, count, onWidth}) {
        this.mark = null;
        this._file = logo;
        this._fileOnDark = logoOnDark;
        this._dark = false;
        this._dot = dot;
        this._count = count;
        this._onWidth = onWidth;
        this._sizes = null;
        this._width = 0;
        this._now = null; // the places in use, and those the animation left from
        this._from = null;

        const fallback = new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'});
        this._capsule = new St.Widget({style_class: 'aimon-capsule', visible: false});
        this._plate = new St.Widget({style_class: 'aimon-plate', visible: false});
        this._logo = new St.Icon({gicon: fallback, fallback_gicon: fallback, style_class: 'aimon-panel-icon'});
        this._sign = new St.Icon({style_class: 'aimon-mark', visible: false});
        // Everything but the dot moves with the icon.
        this.icon = new St.Widget();
        for (const child of [this._capsule, this._plate, this._logo, this._sign, count])
            this.icon.add_child(child);
        // Everything has a fixed place, so that no theme can shift or squeeze it.
        this.actor = new St.Widget({x_expand: false});
        this.actor.add_child(this.icon);
        this.actor.add_child(dot);
        this._showLogo();

        // Runs once per change and never repeats (see motion.js). One clock for
        // all parts, in whole pixels, so that nothing beside the icon trembles.
        this._timeline = new Clutter.Timeline({actor: this.actor, duration: SHOW_MS, progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._timelineIds = [
            this._timeline.connect('new-frame', () => this._place(between(this._from, this._goal(), this._timeline.get_progress()))),
            this._timeline.connect('completed', () => this._place(this._goal())),
        ];
        // Out of sight it would wait: be ready for when the bar is back.
        this._mappedId = this.actor.connect('notify::mapped', () => {
            if (!this.actor.mapped && this._timeline.is_playing())
                this._finish();
        });
    }

    // For the test harness: what is really on screen.
    get shown() {
        return {capsule: this._capsule.visible, dot: this._dot.opacity > 0};
    }

    get parts() {
        return {capsule: this._capsule, plate: this._plate, logo: this._logo, sign: this._sign, dot: this._dot, count: this._count};
    }

    // The logo file in use (test harness only).
    get logo() {
        return this._current()?.get_basename() ?? null;
    }

    // Screen pixels beyond a single plain logo.
    get extra() {
        return this._now ? this._width - this._sizes.logo * scale() : 0;
    }

    setDarkBar(dark) {
        if (dark === this._dark)
            return;
        this._dark = dark;
        this._showLogo();
    }

    // height: of the bar, in screen pixels.
    setBar(height) {
        const s = sizesFor(height / scale());
        this._sizes = s;
        this._capsule.style = this._capsuleStyle();
        this._sign.icon_size = s.sign;
        this._showCount();
        this._finish();
        return s;
    }

    setCount(count) {
        const text = count > 1 ? String(count) : '';
        if (text === this._count.text)
            return;
        this._count.text = text;
        this._count.visible = Boolean(text);
        this._finish();
    }

    set(mark, {animate}) {
        if (mark === this.mark)
            return;
        const was = this.mark;
        this.mark = mark;
        this._showLogo();
        this._showCount();
        if (mark) {
            this._sign.gicon = image(glyphSvg(mark));
            this._capsule.style = this._capsuleStyle();
        }
        if (Boolean(mark) === Boolean(was))
            return; // another sign in the same capsule
        this._timeline.stop();
        if (!animate || !this._now || !this.actor.mapped) {
            this._finish();
            return;
        }
        this._from = this._now;
        this._timeline.rewind();
        this._timeline.start();
    }

    _capsuleStyle() {
        return this.mark ? `background-color: ${SIGNS[this.mark].colour};` : this._capsule.style;
    }

    _showCount() {
        if (this._sizes)
            this._count.style = `font-size: ${this._sizes.number}px;${this.mark ? ` color: ${SIGNS[this.mark].on};` : ''}`;
    }

    _goal() {
        const number = this._count.text ? Math.ceil(this._count.get_preferred_width(-1)[1] / scale()) : 0;
        return (this.mark ? capsulePlaces : plainPlaces)(this._sizes, number);
    }

    _finish() {
        this._timeline.stop();
        if (this._sizes)
            this._place(this._goal());
    }

    _place(p) {
        const s = this._sizes, k = scale();
        const px = v => Math.round(v * k);
        const box = (actor, x, y, w, h) => {
            actor.set_position(px(x), px(y));
            actor.set_size(px(w), px(h));
        };
        this._now = p;
        const open = p.open > 0;
        for (const actor of [this._capsule, this._plate, this._sign])
            actor.visible = open;
        const middle = p.logoY + p.logo / 2;
        if (open) {
            const shade = Math.round(255 * Math.min(1, 2 * p.open));
            box(this._capsule, 0, s.capsuleTop, p.width, s.capsule);
            this._capsule.opacity = shade;
            box(this._plate, p.logoX + (p.logo - s.plate) / 2, middle - s.plate / 2, s.plate, s.plate);
            this._plate.opacity = shade;
            this._sign.set_position(px(signX(s)), px(s.capsuleTop + (s.capsule - s.sign) / 2));
            // Not before the capsule has reached it.
            this._sign.opacity = Math.round(255 * Math.max(0, 4 * p.open - 3));
        }
        // Drawn at the size it ends with, so that it is sharp there.
        const size = this.mark ? s.plateLogo : s.logo;
        this._logo.icon_size = size;
        this._logo.set_scale(p.logo / size, p.logo / size);
        this._logo.set_position(px(p.logoX), px(p.logoY));
        // The dot is there only while there is no sign.
        this._dot.set_position(px((s.logo - s.dot) / 2), px(s.dotTop));
        this._dot.opacity = this.mark ? 0 : 255;
        if (this._count.text) {
            const [, high] = this._count.get_preferred_height(-1);
            this._count.set_position(px(p.numberX), Math.round(px(middle) - high / 2));
        }
        const width = px(p.width);
        if (width !== this._width) {
            this._width = width;
            this.actor.width = width;
            this._onWidth();
        }
    }

    // The plate is white on every bar, so the usual logo belongs on it.
    _current() {
        return this._dark && !this.mark && this._fileOnDark ? this._fileOnDark : this._file;
    }

    _showLogo() {
        const file = this._current();
        if (file)
            this._logo.gicon = Gio.FileIcon.new(file);
    }

    // Before the actors go: a running animation must not end on a dead one.
    destroy() {
        this._timeline.stop();
        for (const id of this._timelineIds)
            this._timeline.disconnect(id);
        this.actor.disconnect(this._mappedId);
    }
}
