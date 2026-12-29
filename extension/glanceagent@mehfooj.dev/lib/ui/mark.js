// The mark that shows what an agent needs, on its top bar icon and its desktop
// tile. Which one is decided in lib/core/attention.js, how it looks in
// lib/core/markart.js.
//
// Marks are still. They appear and leave with one short animation, or at once
// when motion is off. Plain images only: no shaders and no offscreen effects.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {checkSvg, logoWithGap, ringedSignSvg, signSvg} from '../core/markart.js';
import {boxLayout} from './compat.js';

const SHOW_MS = 160;
const LOGO = 22;
const SIGN = 12;
// Top right corner of the logo, reaching out of it by this much.
const OUT = 2;
const TILE_SIGN = 24;
const TILE_OUT = 6;
// Space that makes room for the pill: before the logo, the check, at the end.
const PILL = {before: 4, check: 18, after: 5};
const CHECK = 13;
// The logo sits higher than the middle, over the dot; in the pill it is centred.
const PILL_DROP = 2;

const scaled = px => px * St.ThemeContext.get_for_stage(global.stage).scale_factor;
const image = text => Gio.BytesIcon.new(new GLib.Bytes(new TextEncoder().encode(text)));

function ease(actor, props, animate, onStopped = () => {}) {
    actor.ease({...props, duration: animate ? SHOW_MS : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped});
}

// Fades one actor in and out, and hides it while it is out.
class Fading {
    constructor(actor) {
        this.actor = actor;
        this.shown = false;
        actor.visible = false;
        actor.opacity = 0;
    }

    set(shown, animate) {
        if (shown === this.shown)
            return;
        this.shown = shown;
        if (shown)
            this.actor.visible = true;
        ease(this.actor, {opacity: shown ? 255 : 0}, animate, () => {
            this.actor.visible = this.shown;
        });
    }

    destroy() {
        this.actor.remove_all_transitions();
    }
}

// A sign in the top right corner of the actor it is added to (a BinLayout).
class Sign extends Fading {
    constructor(size, out, draw) {
        super(new St.Icon({icon_size: size, style_class: 'aimon-mark', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START}));
        this._out = out;
        this._draw = draw;
        this._mark = null;
    }

    show(mark, animate) {
        if (mark && mark !== this._mark)
            this.actor.gicon = image(this._draw(mark));
        this._mark = mark ?? this._mark;
        this.actor.translation_x = scaled(this._out);
        this.actor.translation_y = -scaled(this._out);
        this.set(Boolean(mark), animate);
    }
}

export class TileMark {
    constructor(tile) {
        this._sign = new Sign(TILE_SIGN, TILE_OUT, ringedSignSvg);
        tile.add_child(this._sign.actor);
        this.mark = null;
    }

    set(mark, {animate}) {
        this.mark = mark;
        this._sign.show(mark, animate);
    }

    destroy() {
        this._sign.destroy();
    }
}

// The content of one top bar button: the logo over its state dot, the number
// of sessions, a sign for a need and a pill around it all for a result.
export class MarkedIcon {
    // logo: a Gio.File, or null for an agent without one. logoOnDark: its version
    // for a dark bar, or null when the usual one is fine there.
    constructor(logo, logoOnDark, {dot, count}) {
        this.mark = null;
        this._file = logo;
        this._fileOnDark = logoOnDark;
        this._dark = false;
        this._dot = dot;
        this._count = count;
        this._plain = logo ? Gio.FileIcon.new(logo) : new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'});
        this._gaps = new Map();
        this._logo = new St.Icon({gicon: this._plain, fallback_gicon: this._plain, style_class: 'aimon-panel-icon', icon_size: LOGO});
        this._sign = new Sign(SIGN, OUT, signSvg);
        // Logo and sign hop together.
        this.icon = new St.Widget({layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
        this.icon.add_child(this._logo);
        this.icon.add_child(this._sign.actor);

        this._column = boxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, style_class: 'aimon-panel-box'});
        this._column.add_child(this.icon);
        this._column.add_child(dot);
        this._check = new Fading(new St.Icon({gicon: image(checkSvg()), icon_size: CHECK, style_class: 'aimon-mark'}));
        // Room for the pill. These have nothing to draw themselves, so a width
        // of zero on the way in and out is harmless.
        this._room = Object.entries(PILL).map(([name, width]) => ({
            width, actor: new Clutter.Actor({visible: false, width: 0, y_align: Clutter.ActorAlign.CENTER, name}),
        }));
        const [before, check, after] = this._room.map(r => r.actor);
        check.add_child(this._check.actor);
        const row = boxLayout({vertical: false, style_class: 'aimon-panel-row'});
        for (const child of [before, this._column, check, count, after])
            row.add_child(child);

        this._pill = new Fading(new St.Widget({style_class: 'aimon-done-pill', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        // The pill is as wide as this actor, which must not grow because of it.
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: false, y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this._pill.actor);
        this.actor.add_child(row);
    }

    // For the test harness: what is really on screen.
    get shown() {
        return {sign: this._sign.actor.visible, pill: this._pill.actor.visible, dot: this._dot.opacity > 0};
    }

    // The logo file in use (test harness only).
    get logo() {
        return this._current()?.get_basename() ?? null;
    }

    setDarkBar(dark) {
        if (dark === this._dark)
            return;
        this._dark = dark;
        this._showLogo();
    }

    set(mark, {animate}) {
        if (mark === this.mark)
            return;
        const done = mark === 'done';
        const wasDone = this.mark === 'done';
        this.mark = mark;
        const sign = done ? null : mark;
        this._showLogo();
        this._sign.show(sign, animate);
        // The dot keeps its place, so nothing moves when a sign comes or goes.
        this._dot.opacity = mark ? 0 : 255;
        if (done !== wasDone)
            this._setPill(done, animate);
    }

    _setPill(on, animate) {
        this._pill.set(on, animate);
        if (on)
            this._count.add_style_class_name('aimon-panel-count-done');
        else
            this._count.remove_style_class_name('aimon-panel-count-done');
        this._check.actor.set_position(scaled(4), 0);
        this._check.set(on, animate);
        ease(this._column, {translation_y: on ? scaled(PILL_DROP) : 0}, animate);
        for (const {actor, width} of this._room) {
            const end = on ? scaled(width) : 0;
            if (on)
                actor.visible = true;
            ease(actor, {width: end}, animate, () => {
                if ((this.mark === 'done') !== on)
                    return; // turned round on the way
                actor.width = end;
                actor.visible = on;
            });
        }
    }

    // The done pill is light on every bar, so the usual logo belongs on it.
    _current() {
        return this._dark && this.mark !== 'done' && this._fileOnDark ? this._fileOnDark : this._file;
    }

    _showLogo() {
        const file = this._current();
        if (!file)
            return; // the themed icon follows the text colour
        const sign = this.mark === 'done' ? null : this.mark;
        this._logo.gicon = sign ? this._withGap(file, sign) : Gio.FileIcon.new(file);
    }

    _withGap(file, sign) {
        const key = `${file.get_basename()} ${sign}`;
        if (!this._gaps.has(key)) {
            let icon = Gio.FileIcon.new(file);
            try {
                const [, bytes] = file.load_contents(null);
                icon = image(logoWithGap(new TextDecoder().decode(bytes), sign, {size: LOGO, x: LOGO - SIGN + OUT, y: -OUT}));
            } catch (e) {
                console.warn(`GlanceAgent: cannot read ${file.get_path()}: ${e.message}`);
            }
            this._gaps.set(key, icon);
        }
        return this._gaps.get(key);
    }

    // Before the actors go: a running animation must not end on a dead one.
    destroy() {
        for (const fading of [this._sign, this._pill, this._check])
            fading.destroy();
        for (const actor of [this._column, ...this._room.map(r => r.actor)])
            actor.remove_all_transitions();
    }
}
