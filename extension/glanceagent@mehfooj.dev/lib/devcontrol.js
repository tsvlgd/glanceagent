// Development only control channel for the headless test shell (see scripts/devctl.sh).
// Enabled only when AIMON_DEV_CONTROL names a file; each result is logged as JSON to <file>.log.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import System from 'system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const decoder = new TextDecoder();

export class DevControl {
    constructor(path, api) {
        this._path = path;
        this._api = api;
        this._offset = 0;
        this._frames = 0;
        this._framesId = 0;
        this._clockId = 0;
        this._clockAt = [];
        GLib.file_set_contents(path, '');
        GLib.file_set_contents(`${path}.log`, '');
        this._monitor = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', (_m, _f, _o, type) => {
            if (type === Gio.FileMonitorEvent.CHANGES_DONE_HINT || type === Gio.FileMonitorEvent.CHANGED)
                this._drain();
        });
    }

    _focusTitle() {
        const w = global.display.focus_window;
        return w ? `${w.get_wm_class() ?? ''}|${w.get_title() ?? ''}` : null;
    }

    _log(entry) {
        const f = Gio.File.new_for_path(`${this._path}.log`);
        const out = f.append_to(Gio.FileCreateFlags.NONE, null);
        out.write_all(new TextEncoder().encode(`${JSON.stringify(entry)}\n`), null);
        out.close(null);
    }

    _drain() {
        let bytes;
        try {
            [, bytes] = GLib.file_get_contents(this._path);
        } catch {
            return;
        }
        const text = decoder.decode(bytes.subarray(this._offset));
        const end = text.lastIndexOf('\n');
        if (end < 0)
            return;
        this._offset += new TextEncoder().encode(text.slice(0, end + 1)).length;
        for (const line of text.slice(0, end).split('\n').filter(Boolean))
            this._run(line.trim());
    }

    _run(line) {
        const [cmd, ...args] = line.split(' ');
        const before = this._focusTitle();
        let result = null;
        try {
            switch (cmd) {
            case 'click':
                result = this._api.clickTile(args[0]);
                break;
            case 'pill':
                result = this._api.clickPill(Number(args[0]));
                break;
            case 'action':
                result = this._api.clickAction(args.join(' '));
                break;
            case 'timing':
                result = this._api.setTiming(Number(args[0]), Number(args[1]));
                break;
            case 'tray':
                Main.panel.statusArea.dateMenu.menu.toggle();
                result = {trayOpen: Main.panel.statusArea.dateMenu.menu.isOpen};
                break;
            case 'spawn':
                Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
                result = {spawned: args};
                break;
            case 'shot': {
                // Captures the nested stage only (never the host screen).
                const [path, x, y, w, h] = args;
                const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
                const shooter = new Shell.Screenshot();
                const done = (o, res) => {
                    try {
                        if (x === undefined)
                            o.screenshot_finish(res);
                        else
                            o.screenshot_area_finish(res);
                        this._log({cmd: `shot-done ${path}`, result: {ok: true}});
                    } catch (e) {
                        this._log({cmd: `shot-done ${path}`, result: {error: e.message}});
                    }
                    stream.close(null);
                };
                if (x === undefined)
                    shooter.screenshot(false, stream, done);
                else
                    shooter.screenshot_area(Number(x), Number(y), Number(w), Number(h), stream, done);
                result = {shot: path};
                break;
            }
            case 'tray-clear':
                // Start a scenario with an empty tray (a source keeps at most
                // three notifications, so leftovers would skew counts).
                for (const src of Main.messageTray.getSources())
                    src.destroy();
                result = {cleared: true};
                break;
            case 'focus': {
                // focus <text>: activate the first normal window whose title
                // contains text, the way a user clicking it would.
                const want = args.join(' ');
                const w = global.get_window_actors().map(a => a.meta_window)
                    .find(m => m && (m.get_title() ?? '').includes(want));
                if (!w) {
                    result = {error: `no window titled like ${want}`};
                    break;
                }
                Main.activateWindow(w);
                result = {focused: w.get_title()};
                break;
            }
            case 'fullscreen': {
                // Toggle fullscreen on the focused window (simulates a video player).
                const w = global.display.focus_window;
                if (!w) {
                    result = {error: 'no focused window'};
                    break;
                }
                if (w.is_fullscreen())
                    w.unmake_fullscreen();
                else
                    w.make_fullscreen();
                result = {fullscreen: 'toggled'};
                break;
            }
            case 'pointer': {
                // Real pointer input through a virtual device, the same path as a
                // mouse: pointer move x y | pointer down | pointer up |
                // pointer click x y | pointer double x y
                // GNOME 51 removed Clutter.get_default_backend(); the stage's context has it.
                const backend = global.stage.context?.get_backend?.() ?? Clutter.get_default_backend();
                this._ptr ??= backend.get_default_seat()
                    .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
                const t = () => GLib.get_monotonic_time();
                const [action, x, y] = args;
                if (x !== undefined)
                    this._ptr.notify_absolute_motion(t(), Number(x), Number(y));
                if (action === 'down' || action === 'click')
                    this._ptr.notify_button(t(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                if (action === 'up' || action === 'click')
                    this._ptr.notify_button(t(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                for (let i = 0; action === 'double' && i < 2; i++) {
                    this._ptr.notify_button(t(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                    this._ptr.notify_button(t(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                }
                result = {pointer: action, x, y};
                break;
            }
            case 'dnd':
                // dnd on | off: Do Not Disturb of this private session.
                new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'}).set_boolean('show-banners', args[0] !== 'on');
                result = {dnd: args[0]};
                break;
            case 'bar':
                // bar <css colour> [height]: another theme's top bar; without them, the real theme again.
                Main.panel.style = args[0] ? `background-color: ${args[0]};${args[1] ? ` height: ${args[1]}px;` : ''}` : null;
                result = {bar: args[0] ?? null};
                break;
            case 'labels':
                // labels <css colour>: a theme with this text in the bar, whatever its buttons say; without one, the real theme again.
                this._setLabels(args[0]);
                result = {labels: args[0] ?? null};
                break;
            case 'scale':
                // scale <1 or 2>: everything drawn at that size, as on a sharper display.
                St.ThemeContext.get_for_stage(global.stage).scale_factor = Number(args[0]);
                result = {scale: args[0]};
                break;
            case 'set':
                // set <key> <gvariant text>, for example: set show-on 'always'
                result = this._api.setSetting(args[0], args.slice(1).join(' '));
                break;
            case 'animations-on':
                // Nested shells on software rendering inhibit animations.
                St.Settings.get().uninhibit_animations();
                result = {enabled: St.Settings.get().enable_animations};
                break;
            case 'reduced-motion':
                // reduced-motion on | off: the switch in GNOME's accessibility settings.
                new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).set_boolean('enable-animations', args[0] !== 'on');
                result = {reduced: args[0]};
                break;
            case 'frames':
                // Frames drawn since the first call.
                this._framesId ||= global.stage.connect('after-paint', () => this._frames++);
                result = {frames: this._frames};
                break;
            case 'clock':
                // Where the clock was drawn since the last call: its middle, lowest and highest.
                this._clockId ||= global.stage.connect('after-paint', () => this._seeClock());
                this._seeClock();
                result = {from: Math.min(...this._clockAt), to: Math.max(...this._clockAt), seen: this._clockAt.length};
                this._clockAt = [];
                break;
            case 'stall':
                // stall <ms>: the shell hangs, as it does on a busy computer.
                GLib.usleep(Number(args[0]) * 1000);
                result = {stalled: args[0]};
                break;
            case 'risky-motion':
                result = this._api.riskyMotion(args[0]);
                break;
            case 'actors': {
                // Everything on the stage, after the garbage is collected.
                System.gc();
                const count = a => a.get_children().reduce((n, c) => n + count(c), 1);
                result = {actors: count(global.stage)};
                break;
            }
            case 'state':
                result = this._api.dump();
                break;
            default:
                result = {error: `unknown command ${cmd}`};
            }
        } catch (e) {
            result = {error: e.message};
        }
        this._log({cmd: line, focusBefore: before, focusAfter: this._focusTitle(), result});
    }

    _setLabels(colour) {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        if (this._labels)
            theme.unload_stylesheet(this._labels);
        this._labels = colour ? Gio.File.new_for_path(`${this._path}.${colour.slice(1)}.css`) : null;
        if (!colour)
            return;
        GLib.file_set_contents(this._labels.get_path(), `#panel .panel-button StLabel { color: ${colour} !important; }`);
        theme.load_stylesheet(this._labels);
    }

    _seeClock() {
        const clock = Main.panel.statusArea.dateMenu.container;
        this._clockAt.push(clock.get_transformed_position()[0] + clock.get_transformed_size()[0] / 2);
    }

    destroy() {
        this._setLabels(null);
        if (this._clockId)
            global.stage.disconnect(this._clockId);
        this._clockId = 0;
        if (this._framesId)
            global.stage.disconnect(this._framesId);
        this._framesId = 0;
        this._monitor?.cancel();
        this._monitor = null;
    }
}
