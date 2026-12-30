// Top bar indicators: one icon per provider, by default right after the workspace indicator.
// Same hover label, click preview and motion as the desktop icons; each icon drags on its own
// along the bar and its slot is saved.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {markFor, motionFor} from '../core/attention.js';
import {isDarkBar} from '../core/bar.js';
import {balance} from '../core/barsize.js';
import {fitInside, monitorAt} from '../core/screens.js';
import {isImpossible} from '../core/selfcheck.js';
import {State} from '../core/model.js';
import {providerInfo} from '../providers.js';
import {hoverPhrase, shownState} from './indicators.js';
import {MarkedIcon} from './mark.js';
import {Motion, SAYINGS, popIn, popOut} from './motion.js';

const DRAG_THRESHOLD = 6;
const ROLE_PREFIX = 'ai-activity-monitor-';

const themeContext = () => St.ThemeContext.get_for_stage(global.stage);

class PanelIcon {
    // size: of the logo in the settings; 0 fits the bar.
    constructor(provider, extensionDir, size, handlers) {
        this.provider = provider;
        this._size = size;
        const info = providerInfo(provider);
        this.button = new PanelMenu.Button(0.5, `GlanceAgent ${info.name}`, true);
        // dontCreateMenu still leaves a hidden dummy menu registered with the panel's menu
        // manager; sliding over the clock then switches to the clock's menu and its modal
        // grab swallows the drop. Remove the menu entirely.
        this.button.menu?.destroy?.();
        this.button.menu = null;
        this.button.add_style_class_name('aimon-panel-button');
        this.button.can_focus = false;
        this.dot = new St.Widget({style_class: 'aimon-dot aimon-panel-dot'});
        // Sessions of this agent, beside the icon as on the desktop icon; only from two on.
        this.count = new St.Label({style_class: 'aimon-panel-count', text: '', visible: false});
        const logo = name => (name ? extensionDir.get_child('icons').get_child(name) : null);
        this.marked = new MarkedIcon(logo(info.icon), logo(info.iconOnDark), {
            dot: this.dot, count: this.count, onWidth: () => handlers.width(),
        });
        this.icon = this.marked.icon;
        this.button.add_child(this.marked.actor);
        // Shows nothing. Themes can give the labels in the bar another colour than
        // the buttons, and it is the text that was chosen to be read there.
        this._sample = new St.Label({text: ''});
        this.marked.actor.add_child(this._sample);
        // Both change with the theme, and the bar also with what is behind it.
        this._barIds = [
            Main.panel.connect('style-changed', () => this._syncBar()),
            Main.panel.connect('notify::height', () => this._soon()),
        ];
        this._sample.connect('style-changed', () => this._syncBar());
        this._scaleId = themeContext().connect('notify::scale-factor', () => this._soon());
        // A label or a bubble under the icon follows it when its width changes.
        this.button.connect('notify::allocation', () => {
            if (this.bubble.visible || this.tooltip.visible)
                this._soon();
        });
        this._laterId = 0;

        this.tooltip = new St.BoxLayout({style_class: 'aimon-tooltip', visible: false, reactive: false});
        this._tipDot = new St.Widget({style_class: 'aimon-dot aimon-dot-small', y_align: Clutter.ActorAlign.CENTER});
        this._tipLabel = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER});
        this.tooltip.add_child(this._tipDot);
        this.tooltip.add_child(this._tipLabel);
        Main.layoutManager.addTopChrome(this.tooltip);

        this.button.connect('button-press-event', (_a, e) => handlers.press(this, e));
        this.button.connect('notify::hover', () => this._syncTooltip());

        // Announce bubble under the icon ("done!", "need you!").
        this.bubble = new St.Label({style_class: 'aimon-bubble', visible: false, reactive: false});
        Main.layoutManager.addTopChrome(this.bubble);
        this._bubbleTimer = 0;
        this._tipShown = false;

        this._motion = new Motion(this.icon, this.marked.logoActor);
        this._syncSize();
        this._state = null;
        this._attentionSince = 0;
        this._suppressTip = false;
    }

    get role() {
        return `${ROLE_PREFIX}${this.provider}`;
    }

    // The actor that sits in the panel box (PanelMenu.Button wraps itself).
    get container() {
        return this.button.container;
    }

    get anchor() {
        return this.button;
    }

    get motion() {
        return this._motion.mode;
    }

    get beats() {
        return this._motion.beats;
    }

    get moving() {
        return this._motion.active;
    }

    // How the motion holds it now (test harness only).
    get pose() {
        return this._motion.pose;
    }

    // What the icon paints, relative to its slot; null while it has no layout.
    get paintBox() {
        const v = this.container.get_paint_volume();
        if (!v)
            return null;
        const {x, y} = v.get_origin();
        return {x, y, width: v.get_width(), height: v.get_height()};
    }

    update(agg, {animate}) {
        this.marked.set(markFor(agg), {animate: animate && this._state !== null});
        const changed = this._state !== agg.state && this._state !== null;
        // A question nobody answered asks again (lib/core/attention.js).
        const again = this._state === agg.state && agg.state === State.WAITING && agg.attentionSince > this._attentionSince;
        this._attentionSince = agg.attentionSince;
        if ((changed || again) && SAYINGS[agg.state] && !agg.acknowledged)
            this.say(SAYINGS[agg.state]);
        if (this._state !== agg.state) {
            if (this._state)
                this.dot.remove_style_class_name(`aimon-${this._state}`);
            this.dot.add_style_class_name(`aimon-${agg.state}`);
            this._state = agg.state;
        }
        this._tipDot.style_class = `aimon-dot aimon-dot-small aimon-${shownState(agg)}`;
        this.marked.setCount(agg.count);
        this._tipLabel.text = hoverPhrase(agg);
        this.button.accessible_name = this._tipLabel.text;
        this._syncTooltip();
        this._motion.set(animate ? motionFor(agg) : 'none', agg.attentionSince);
    }

    _syncBar() {
        // Without a stage there is no theme yet; the style changes on arrival.
        if (this._sample.get_stage() && Main.panel.get_stage()) {
            this.marked.setDarkBar(isDarkBar(Main.panel.get_theme_node().get_background_color(),
                this._sample.get_theme_node().get_foreground_color()));
        }
    }

    setSize(size) {
        if (size === this._size)
            return;
        this._size = size;
        this._soon();
    }

    // Before the next frame, once: sizes must not change while the shell is
    // giving everything its place.
    _soon() {
        this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._syncSize();
            for (const label of [this.bubble, this.tooltip].filter(l => l.visible))
                this._below(label);
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncSize() {
        const {height} = Main.panel;
        const {scale_factor: scale} = themeContext();
        if (!height || (height === this._barHeight && scale === this._barScale && this._size === this._shownSize))
            return;
        this._shownSize = this._size;
        this._barHeight = height;
        this._barScale = scale;
        this.marked.setBar(height, this._size);
    }

    // Held by the pointer: no hover label, and an endless beat waits.
    setDragged(on) {
        this._suppressTip = on;
        this._motion.hold(on);
        this._syncTooltip();
    }

    _below(actor) {
        const [x, y] = this.button.get_transformed_position();
        const [w, h] = this.button.get_transformed_size();
        const [, tw] = actor.get_preferred_width(-1);
        const [, th] = actor.get_preferred_height(-1);
        const monitor = monitorAt(Main.layoutManager.monitors, x + w / 2, y + h / 2);
        if (monitor)
            actor.set_position(...fitInside(monitor, x + w / 2 - tw / 2, y + h + 6, tw, th, 4));
    }

    _syncTooltip() {
        const show = this.button.hover && !this._suppressTip && !this.bubble.visible && Boolean(this._tipLabel.text);
        if (show && !this._tipShown) {
            this._tipShown = true;
            popIn(this.tooltip);
            this._below(this.tooltip);
        } else if (!show && this._tipShown) {
            this._tipShown = false;
            popOut(this.tooltip);
        }
    }

    // Short speech bubble under the icon when a result or question arrives.
    say(text, ms = 3500) {
        if (this._tipShown) {
            this._tipShown = false;
            this.tooltip.visible = false;
        }
        this.bubble.text = text;
        popIn(this.bubble, 6);
        this._below(this.bubble);
        if (this._bubbleTimer)
            GLib.source_remove(this._bubbleTimer);
        this._bubbleTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._bubbleTimer = 0;
            popOut(this.bubble);
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        this._motion.destroy();
        this.marked.destroy();
        for (const id of this._barIds)
            Main.panel.disconnect(id);
        themeContext().disconnect(this._scaleId);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        if (this._bubbleTimer)
            GLib.source_remove(this._bubbleTimer);
        this._bubbleTimer = 0;
        Main.layoutManager.removeChrome(this.bubble);
        this.bubble.destroy();
        Main.layoutManager.removeChrome(this.tooltip);
        this.tooltip.destroy();
        this.button.destroy(); // also removes it from Main.panel.statusArea
    }
}

function panelBoxes() {
    return {left: Main.panel._leftBox, center: Main.panel._centerBox, right: Main.panel._rightBox};
}

export class PanelIndicators {
    // onClicked(provider, anchorActor); onPlaced(placements); onDragStart().
    constructor(extensionDir, {onClicked, onPlaced, onDragStart}) {
        this._dir = extensionDir;
        this._cb = {onClicked, onPlaced, onDragStart};
        this._icons = new Map();
        this._placement = {};
        this._size = 0;
        this._press = null;
        this._handlers = {
            press: (i, e) => this._onPress(i, e),
            motion: (i, e) => this._onMotion(i, e),
            release: (i, e) => this._onRelease(i, e),
            width: () => this._syncBalance(),
        };
        // Empty room beside the clock, in the bar only while it is needed.
        this._room = new Clutter.Actor({name: 'glanceagent-room'});
    }

    // size: of the logo in the settings; 0 fits the bar.
    setSize(size) {
        this._size = size;
        for (const icon of this._icons.values())
            icon.setSize(size);
    }

    // placement: {provider: {box: 'left'|'center'|'right', index}}
    setPlacement(placement) {
        this._placement = placement && typeof placement === 'object' ? placement : {};
        for (const icon of this._icons.values())
            this._place(icon);
        this._syncBalance();
    }

    iconFor(provider) {
        return this._icons.get(provider) ?? null;
    }

    get icons() {
        return [...this._icons.values()];
    }

    // An icon drawn at an impossible place blanks the whole bar.
    get broken() {
        return this.icons.some(icon => isImpossible(icon.paintBox));
    }

    // Default slot: right after the workspace indicator, in provider order.
    _defaultIndex(provider) {
        const left = panelBoxes().left;
        const activities = Main.panel.statusArea.activities?.container;
        const base = activities?.get_parent() === left ? left.get_children().indexOf(activities) + 1 : 0;
        return base + providerInfo(provider).order;
    }

    _place(icon) {
        const saved = this._placement[icon.provider];
        const boxes = panelBoxes();
        const box = boxes[saved?.box] ?? boxes.left;
        const c = icon.container;
        if (!box)
            return;
        if (c.get_parent() !== box) {
            c.get_parent()?.remove_child(c);
            box.add_child(c);
        }
        this._takeRoomOut(); // it must not count as a place
        const n = box.get_n_children();
        const index = saved ? saved.index : this._defaultIndex(icon.provider);
        box.set_child_at_index(c, Math.max(0, Math.min(index, n - 1)));
    }

    render(groups, {animate}) {
        for (const [provider, icon] of this._icons) {
            if (!groups.has(provider)) {
                // A session can end while its icon is held: the stage capture and the
                // pending drop must not outlive the actor they refer to.
                if (this._press?.icon === icon) {
                    this._endPress(this._press);
                    this._press = null;
                }
                icon.destroy();
                this._icons.delete(provider);
            }
        }
        for (const [provider, agg] of groups) {
            let icon = this._icons.get(provider);
            if (!icon) {
                icon = new PanelIcon(provider, this._dir, this._size, this._handlers);
                Main.panel.addToStatusArea(icon.role, icon.button, 1, 'left');
                this._icons.set(provider, icon);
                this._place(icon);
            }
            icon.update(agg, {animate});
        }
        this._syncBalance();
    }

    _takeRoomOut() {
        this._room.get_parent()?.remove_child(this._room);
    }

    // A number of sessions beside the clock would push it aside. As much room on
    // its other side keeps it where it is.
    _syncBalance() {
        const {center} = panelBoxes();
        if (!center)
            return;
        const extra = new Map(this.icons.map(i => [i.container, i.marked.extra]));
        const others = center.get_children().filter(c => c !== this._room);
        const {before, after} = balance(others, Main.panel.statusArea.dateMenu?.container, extra);
        if (!before && !after) {
            this._takeRoomOut();
            return;
        }
        this._room.width = before + after;
        const index = before ? 0 : others.length;
        if (this._room.get_parent() !== center || center.get_children().indexOf(this._room) !== index) {
            this._takeRoomOut();
            center.insert_child_at_index(this._room, index);
        }
    }

    _onPress(icon, event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        const [x] = event.get_coords();
        // A press whose release never arrived must not leave its handler on the
        // stage, or its icon held still.
        this._press?.icon.setDragged(false);
        this._endPress(this._press);
        // Track the drag at the stage: the clock button takes over a plain
        // grab when the pointer crosses it, so motion and release would stop.
        const capture = global.stage.connect('captured-event', (_s, ev) => {
            const t = ev.type();
            if (t === Clutter.EventType.MOTION)
                return this._onMotion(icon, ev);
            if (t === Clutter.EventType.BUTTON_RELEASE)
                return this._onRelease(icon, ev);
            // Keep the other top bar buttons from reacting to the icon
            // sliding over them while it is dragged.
            if (t === Clutter.EventType.ENTER || t === Clutter.EventType.LEAVE)
                return this._press?.dragging ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_PROPAGATE;
        });
        this._press = {icon, x, dragging: false, capture};
        return Clutter.EVENT_STOP;
    }

    _endPress(p) {
        if (p?.capture) {
            global.stage.disconnect(p.capture);
            p.capture = 0;
        }
    }

    _onMotion(icon, event) {
        const p = this._press;
        if (!p || p.icon !== icon)
            return Clutter.EVENT_PROPAGATE;
        const [x] = event.get_coords();
        const dx = x - p.x;
        if (!p.dragging && Math.abs(dx) < DRAG_THRESHOLD)
            return Clutter.EVENT_STOP;
        if (!p.dragging) {
            p.dragging = true;
            icon.setDragged(true);
            this._cb.onDragStart?.();
        }
        icon.container.translation_x = dx;
        return Clutter.EVENT_STOP;
    }

    // Which section and position a drop at stage x lands in.
    _dropTarget(x, dragged) {
        const boxes = panelBoxes();
        const extent = b => {
            const [bx] = b.get_transformed_position();
            const [bw] = b.get_transformed_size();
            return [bx, bx + bw];
        };
        const [cl, cr] = extent(boxes.center);
        // The centre section holds the clock: drops near it join it, drops
        // further out join the left or right section.
        // Drops within NEAR_CLOCK px of the clock sit right beside it.
        const NEAR_CLOCK = 160;
        const name = x < cl - NEAR_CLOCK ? 'left' : x > cr + NEAR_CLOCK ? 'right' : 'center';
        const box = boxes[name];
        const children = box.get_children().filter(c => c !== this._room);
        let index = 0;
        for (const child of children) {
            if (child === dragged || !child.visible)
                continue;
            const [chx] = child.get_transformed_position();
            const [chw] = child.get_transformed_size();
            if (x > chx + chw / 2)
                index = children.indexOf(child) + 1;
        }
        // Never before the workspace indicator.
        if (name === 'left') {
            const activities = Main.panel.statusArea.activities?.container;
            if (activities?.get_parent() === box)
                index = Math.max(index, box.get_children().indexOf(activities) + 1);
        }
        return {box, name, index};
    }

    _onRelease(icon, event) {
        const p = this._press;
        if (!p || p.icon !== icon)
            return Clutter.EVENT_PROPAGATE;
        this._press = null;
        this._endPress(p);
        icon.setDragged(false);
        if (!p.dragging) {
            this._cb.onClicked(icon.provider, icon.anchor);
            return Clutter.EVENT_STOP;
        }
        const [x] = event.get_coords();
        const c = icon.container;
        const target = this._dropTarget(x, c);
        c.translation_x = 0;
        this._takeRoomOut();
        const from = c.get_parent();
        let index = target.index;
        if (from === target.box && from.get_children().indexOf(c) < index)
            index -= 1; // removing it first shifts later children left
        from?.remove_child(c);
        target.box.insert_child_at_index(c, Math.min(index, target.box.get_n_children()));
        this._placement = {...this._placement, [icon.provider]: {box: target.name, index: target.box.get_children().indexOf(c)}};
        this._syncBalance();
        this._cb.onPlaced?.(this._placement);
        return Clutter.EVENT_STOP;
    }

    destroy() {
        this._endPress(this._press);
        this._press = null;
        for (const icon of this._icons.values())
            icon.destroy();
        this._icons.clear();
        this._room.destroy();
    }
}
