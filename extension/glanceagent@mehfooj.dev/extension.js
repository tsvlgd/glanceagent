// GlanceAgent: extension entry point. Wires the spool watcher,
// session store, liveness sweep, indicators, preview card and notifier.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SessionStore} from './lib/core/store.js';
import {Kind, State} from './lib/core/model.js';
import {NotifyKind} from './lib/core/policy.js';
import {SpoolWatcher, defaultSpoolDir} from './lib/spool.js';
import {processIdentity, listProcesses} from './lib/procs.js';
import {PROVIDERS, providerInfo} from './lib/providers.js';
import {Notifier} from './lib/notifier.js';
import {EdgeIndicators} from './lib/ui/indicators.js';
import {isStepping} from './lib/ui/motion.js';
import {PreviewCard} from './lib/ui/preview.js';
import {focusTerminal, openTerminal, focusInfo} from './lib/windows.js';
import {watchesSession} from './lib/core/presence.js';
import {attachment} from './lib/core/attachment.js';
import {remedy} from './lib/core/selfcheck.js';
import {nextReminder, nextSignEnd, REMIND_SECONDS, SIGN_ARRIVED_SECONDS, SIGN_WATCHED_SECONDS} from './lib/core/attention.js';
import {DesktopState} from './lib/desktopstate.js';
import {release} from './lib/core/roaming.js';
import {UnreadableQuestions} from './lib/core/unreadable.js';
import {PanelIndicators} from './lib/ui/panel.js';

const LIVENESS_SECONDS = 4;
const BAR_CHECK_SECONDS = 4;
const DECAY_SECONDS = 15;
const ENDED_LINGER_MS = 2500;
const NO_PID_STALE_SECONDS = 12 * 3600;
const DETACH_GRACE_SECONDS = 20;
// Times our icons broke the top bar since login. Not part of enable(): locking
// the screen must not grant another try.
let barFailures = 0;
// The banner cuts a long text off, so what to do comes first.
const ICONS_OUT = ['GlanceAgent took its icons out of the top bar',
    'Log out and in to bring them back. They were not drawn correctly and could have hidden the whole bar. Notifications from your agents still work.'];

const ATTENTION_STATES = new Set([State.WAITING, State.COMPLETED, State.ERROR]);

// Has the user been shown that reports cannot be read? GNOME loads this file once
// per login, so this survives the lock screen, which disables the extension.
let toldMismatch = false;
// Agents with such a report that asks a question, and what the last one said of
// the versions. Shown again after the lock screen while the question is open.
const askedUnread = new Map();

// A state the user should look at, newly reached (or a different question).
function enteredAttention(prev, s) {
    return ATTENTION_STATES.has(s.state) &&
        (prev?.state !== s.state || prev?.waitingKind !== s.waitingKind || (prev.acknowledged && !s.acknowledged));
}

export default class AiActivityMonitorExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._carryOverSize();
        this._store = new SessionStore({policy: this._policy(), holdSeconds: this._settings.get_int('completed-hold-seconds')});
        this._unreadable = new UnreadableQuestions();
        this._files = new Map(); // session key -> spool path
        this._lastTs = new Map(); // spool path -> newest event timestamp seen
        this._identities = new Map(); // session key -> process identity
        this._pruneTimers = new Map();
        this._clientPids = new Map(); // session key -> attached client pid
        this._maybeClients = new Map(); // session key -> client that could be showing it
        this._detachedSince = new Map();
        this._renderId = this._attentionId = 0;
        this._remindSeconds = REMIND_SECONDS;
        this._detachSeconds = DETACH_GRACE_SECONDS;

        this._notifier = new Notifier(this.dir, {
            onFocus: key => this._focus(key),
            getThrough: () => this._settings.get_boolean('approvals-get-through'),
        });
        this._indicators = new EdgeIndicators(this.dir, {
            onTileClicked: (p, tile) => this._togglePreview(p, tile.wrapper),
            onDragStart: () => this._preview?.close(),
            onMoved: (provider, x, y) => {
                // Each tile remembers where it was dropped.
                const positions = this._positions();
                positions[provider] = {x, y};
                this._settings.set_string('tile-positions', JSON.stringify(positions));
            },
            onReleased: provider => {
                // Double click on a parked tile: forget its position, it roams again.
                this._settings.set_string('tile-positions', JSON.stringify(release(this._positions(), provider)));
            },
            onLayoutChanged: () => this._applyCover(),
            // For the settings window and `glanceagent config`, which cannot see the bar.
            onLimit: limit => {
                if (this._settings.get_int('size-limit') !== limit)
                    this._settings.set_int('size-limit', limit);
            },
        });
        this._preview = new PreviewCard(this.dir, {
            focus: key => this._focus(key),
            open: key => this._open(key),
            dismiss: () => this._dismiss(),
            changed: () => this._applyCover(),
        }, () => this._indicators.lowestActor);
        this._desktop = new DesktopState(() => this._applyCover());
        this._panel = new PanelIndicators(this.dir, {
            onClicked: (p, anchor) => this._togglePreview(p, anchor),
            onDragStart: () => this._preview?.close(),
            onPlaced: placement => this._settings.set_string('panel-placement', JSON.stringify(placement)),
        });
        this._applyLayout();
        this._settingsId = this._settings.connect('changed', () => {
            this._store.policy = {...this._store.policy, ...this._policy()};
            this._store.holdSeconds = this._settings.get_int('completed-hold-seconds');
            this._applyLayout();
            this._scheduleRender();
        });

        // Reduced motion and software rendering toggle this at runtime.
        this._animId = St.Settings.get().connect('notify::enable-animations', () => this._scheduleRender());

        this._spool = new SpoolWatcher(defaultSpoolDir(), (path, lines, opts) => this._onLines(path, lines, opts));
        this._spool.start();
        this._checkLiveness(true);
        this._repostPending();
        // Unlocking the screen starts the extension again and its notifications are gone.
        if (remedy(barFailures) === 'remove')
            this._notifier.notice(...ICONS_OUT, {quiet: true});
        this._scheduleRender();

        this._livenessId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, LIVENESS_SECONDS, () => {
            this._checkLiveness(false);
            return GLib.SOURCE_CONTINUE;
        });
        // Not at low priority like the sweep above: a broken animation keeps the
        // shell so busy that a low priority timer never runs.
        this._barId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, BAR_CHECK_SECONDS, () => {
            this._checkBar();
            return GLib.SOURCE_CONTINUE;
        });
        // Test harness only: honoured solely for a path inside the harness's own
        // runtime folder, so a stray variable cannot enable it elsewhere.
        const devPath = GLib.getenv('AIMON_DEV_CONTROL');
        const devRoot = `${GLib.get_user_runtime_dir()}/aimon-dev/`;
        this._dev = null;
        if (devPath && devPath.startsWith(devRoot) && !devPath.includes('..'))
            this._loadDevControl(devPath);

        // Switching to the session's window or tab counts as seeing it.
        this._focusWin = null;
        this._focusTitleId = 0;
        this._focusId = global.display.connect('notify::focus-window', () => this._trackFocus());
        this._trackFocus();

        this._decayId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, DECAY_SECONDS, () => {
            const replaced = this._endReplaced();
            if (this._store.decayAll().length || replaced || this._preview.isOpen)
                this._scheduleRender();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Release files leave lib/devcontrol.js out, so it is imported on demand.
    async _loadDevControl(path) {
        const store = this._store;
        const {DevControl} = await import('./lib/devcontrol.js');
        // Disabled (and maybe enabled again) while the file loaded: not ours anymore.
        if (this._store && this._store === store)
            this._dev = new DevControl(path, this._devApi());
    }

    disable() {
        for (const id of [this._livenessId, this._barId, this._decayId, this._renderId, this._attentionId, ...this._pruneTimers.values()]) {
            if (id)
                GLib.source_remove(id);
        }
        this._pruneTimers.clear();
        this._livenessId = this._barId = this._decayId = this._renderId = this._attentionId = 0;
        this._settings.disconnect(this._settingsId);
        St.Settings.get().disconnect(this._animId);
        global.display.disconnect(this._focusId);
        this._untrackTitle();
        this._focusId = 0;
        this._dev?.destroy();
        this._dev = null;
        this._desktop.destroy();
        this._desktop = null;
        this._panel.destroy();
        this._panel = null;
        this._spool.stop();
        this._preview.destroy();
        this._indicators.destroy();
        this._notifier.destroy();
        this._spool = this._preview = this._indicators = this._notifier = null;
        this._store = this._settings = this._unreadable = null;
        this._files.clear();
        this._lastTs.clear();
        this._identities.clear();
        this._clientPids.clear();
        this._maybeClients.clear();
        this._detachedSince.clear();
    }

    // Test harness API (only used when AIMON_DEV_CONTROL is set).
    _devApi() {
        const rect = a => {
            const [x, y] = a.get_transformed_position();
            const [w, h] = a.get_transformed_size();
            return {x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), visible: a.visible};
        };
        const previewState = () => ({open: this._preview.isOpen, provider: this._preview.provider,
            selected: this._preview.selectedKey, rect: rect(this._preview.actor)});
        return {
            clickTile: provider => {
                const tile = this._indicators.tileFor(provider);
                if (!tile)
                    return {error: `no tile for ${provider}`};
                this._togglePreview(provider, tile.wrapper);
                return previewState();
            },
            clickPill: i => {
                this._preview.pills[i]?.emit('clicked', 1);
                return previewState();
            },
            clickAction: label => {
                const b = this._preview.actionButtons.get(label);
                if (!b)
                    return {error: `no action ${label}`};
                b.emit('clicked', 1);
                return previewState();
            },
            setSetting: (key, text) => {
                this._settings.set_value(key, GLib.Variant.parse(null, text, null, null));
                return {[key]: this._settings.get_value(key).print(true)};
            },
            // The kind of animation that a stall breaks (lib/ui/motion.js), on an icon.
            riskyMotion: provider => {
                const icon = this._panel.iconFor(provider);
                if (!icon)
                    return {error: `no icon for ${provider}`};
                icon.icon.ease({translation_y: -3, duration: 380, repeatCount: -1, autoReverse: true});
                return {moving: icon.moving};
            },
            // Shorter waits, so that a check does not take minutes.
            setTiming: (remind, detach) => {
                this._remindSeconds = remind;
                this._detachSeconds = detach;
                this._scheduleRender();
                return {remind, detach};
            },
            dump: () => ({
                panelBoxes: Object.fromEntries(['_leftBox', '_centerBox', '_rightBox'].map(b => [b, rect(Main.panel[b])])),
                barRect: rect(Main.panel),
                clockRect: Main.panel.statusArea.dateMenu ? rect(Main.panel.statusArea.dateMenu.container) : null,
                previewRect: rect(this._preview.actor),
                barFailures,
                stepping: isStepping(),
                attentionTimer: this._attentionId !== 0,
                monitors: Main.layoutManager.monitors.map(m => ({x: m.x, y: m.y, w: m.width, h: m.height})),
                input: {modalCount: Main.modalCount, overview: Main.overview.visible, grabActor: String(global.stage.get_grab_actor?.() ?? null),
                    dateMenuOpen: Main.panel.statusArea.dateMenu?.menu?.isOpen ?? null},
                panel: this._panel.icons.map(i => ({provider: i.provider, motion: i.motion, beats: i.beats, moving: i.moving, pose: i.pose, rect: rect(i.button),
                    mark: i.marked.mark, shown: i.marked.shown, parts: Object.fromEntries(Object.entries(i.marked.parts).filter(([, a]) => a.visible && a.opacity).map(([n, a]) => [n, rect(a)])), logo: i.marked.logo, name: i.button.accessible_name,
                    count: i.count.visible ? i.count.text : null,
                    bubble: i.bubble.visible ? i.bubble.text : null, bubbleRect: rect(i.bubble), tooltip: i.tooltip.visible})),
                tiles: this._indicators.tiles.map(t => ({provider: t.provider, parts: {area: rect(t.button), logo: rect(t.icon), sign: rect(t.marked.actor), dot: rect(t.dot)}, shown: t.shown, bouncing: t.bouncing, motion: t.motion, beats: t.beats, moving: t.moving, pose: t.pose, mark: t.marked.mark, name: t.button.accessible_name,
                    covered: this._desktop.isCovered(t.rect), rect: rect(t.wrapper), tooltip: t.tooltip.visible,
                    bubble: t.bubble.visible ? t.bubble.text : null})),
                buttons: Object.fromEntries([...this._preview.actionButtons].map(([k, b]) => [k, rect(b)])),
                groups: [...this._store.byProvider({hideIdle: this._settings.get_boolean('hide-idle')}).values()]
                    .filter(g => this._indicators.tileFor(g.provider)).map(g => ({
                    provider: g.provider, state: g.state, count: g.count, acknowledged: g.acknowledged,
                    sessions: g.sessions.map(x => ({id: x.id, state: x.state, acknowledged: x.acknowledged})),
                    detail: g.primary.detail,
                    tile: rect(this._indicators.tileFor(g.provider).button),
                })),
                preview: previewState(),
                // Everything remembered about sessions: 0 once all have ended.
                remembered: [this._store.sessions, this._store.lastNotified, this._files, this._lastTs, this._identities, this._pruneTimers,
                    this._clientPids, this._maybeClients, this._detachedSince].reduce((n, map) => n + map.size, 0),
                animationsEnabled: St.Settings.get().enable_animations,
                // 2: fully shown (messageTray.js State.SHOWN).
                banner: Main.messageTray._notificationState === 2 ? Main.messageTray._notification?.title ?? null : null,
                notifications: Main.messageTray.getSources().map(src => ({title: src.title, count: src.notifications.length,
                    items: src.notifications.map(n => n.title), bodies: src.notifications.map(n => n.body),
                    // The logo as drawn here, on its plate, and not the plain file.
                    drawn: src.notifications.map(n => n.gicon instanceof Gio.BytesIcon)})),
            }),
        };
    }

    _policy() {
        const s = this._settings;
        return {
            notifyCompleted: s.get_boolean('notify-completed'),
            notifyApproval: s.get_boolean('notify-approval'),
            notifyError: s.get_boolean('notify-error'),
            notifyTerminated: s.get_boolean('notify-terminated'),
            minTurnSeconds: s.get_int('min-turn-seconds'),
        };
    }

    // The size once was icon-size, for the desktop only. Runs before anything
    // listens; a size chosen under the new name wins.
    _carryOverSize() {
        const s = this._settings;
        const old = s.get_user_value('icon-size');
        if (!old)
            return;
        if (!s.get_user_value('logo-size'))
            s.set_int('logo-size', old.get_int32());
        s.reset('icon-size');
    }

    _applyLayout() {
        const s = this._settings;
        this._indicators.configure({
            edge: s.get_string('edge'),
            offsetX: s.get_int('offset-x'),
            offsetY: s.get_int('offset-y'),
            size: s.get_int('logo-size'),
            spacing: s.get_int('spacing'),
            animate: s.get_boolean('animate-working'),
            positions: this._positions(),
        });
        this._panel.setSize(s.get_int('logo-size'));
        let placement = {};
        try {
            placement = JSON.parse(s.get_string('panel-placement'));
        } catch {}
        this._panel.setPlacement(placement);
    }

    _onLines(path, lines, {replaying, reset}) {
        const now = Date.now() / 1000;
        // After a compaction the whole file is replayed silently, except lines
        // newer than anything seen before, which still notify.
        const seenUpTo = this._lastTs.get(path) ?? 0;
        let orphan = false;
        for (const line of lines) {
            let ts = 0;
            try {
                ts = Number(JSON.parse(line).ts) || 0;
            } catch {}
            const silent = replaying && !(reset && ts > seenUpTo);
            if (ts > (this._lastTs.get(path) ?? 0))
                this._lastTs.set(path, ts);
            if (reset) {
                // Compacted file: rebuild this session from its retained lines.
                try {
                    const first = JSON.parse(line);
                    const key = `${first.provider}:${first.session}`;
                    if (this._files.get(key) === path)
                        this._store.remove(key);
                } catch {}
                reset = false;
            }
            const result = this._store.ingestLine(line, {replaying: silent, now});
            if (!result) {
                const {mismatch} = this._store;
                if (mismatch && Object.hasOwn(PROVIDERS, mismatch.provider))
                    this._onMismatch(mismatch, silent);
                // An end event for a session never seen (left over from an
                // earlier run): nothing to show, so remove the file.
                if (/"kind":"session_end"/.test(line) && ![...this._files.values()].includes(path))
                    orphan = true;
                continue;
            }
            orphan = false;
            const {session, prev, notify} = result;
            this._files.set(session.key, path);
            if (prev?.state === State.WAITING && session.state !== State.WAITING)
                this._notifier.withdraw(session.key, [NotifyKind.APPROVAL, NotifyKind.INPUT]);
            else if (!notify && session.state === State.WAITING && prev?.detail !== session.detail)
                this._notifier.refresh(session);
            if (!silent && enteredAttention(prev, session) && this._watching(session)) {
                // The user is looking at this session's tab: no bounce, no
                // bubble, no notification. It counts as seen. Only the sign shows:
                // an editor in front does not prove that the session is.
                this._store.acknowledge(session.key, {now, signSeconds: SIGN_WATCHED_SECONDS});
                if (notify)
                    this._store.lastNotified.delete(session.key);
            } else if (notify) {
                this._notifier.notify(session, notify);
            }
            if (session.state === State.ENDED)
                this._schedulePrune(session.key, silent ? 0 : ENDED_LINGER_MS);
        }
        if (orphan) {
            this._lastTs.delete(path);
            this._spool.deleteFile(path);
        }
        this._endReplaced();
        this._scheduleRender();
    }

    // A report in another schema version. That is said once per login, but a
    // question gets through every time, like one that can be read.
    _onMismatch(mismatch, silent) {
        const asks = this._unreadable.see(mismatch);
        // Old lines say nothing about what is installed now.
        if (silent)
            return;
        const {provider, newer} = mismatch;
        if (!this._unreadable.waiting(provider)) {
            askedUnread.delete(provider);
            this._notifier.withdrawMismatch(provider);
        }
        if (asks && this._store.policy.notifyApproval) {
            askedUnread.set(provider, newer);
            this._tellMismatch(provider, newer);
        } else if (!toldMismatch) {
            this._tellMismatch(provider, newer);
        }
    }

    _tellMismatch(provider, newer) {
        const waiting = this._store.policy.notifyApproval ? this._unreadable.waiting(provider) : null;
        const kind = {[Kind.PERMISSION]: NotifyKind.APPROVAL, [Kind.INPUT_NEEDED]: NotifyKind.INPUT}[waiting] ?? null;
        this._notifier.tellMismatch({provider, newer, kind}, () => {
            toldMismatch = false;
        });
        // After the call: replacing one that nobody saw clears it.
        toldMismatch = true;
    }

    // True when a session ended because its process went on to another one.
    _endReplaced() {
        const ended = this._store.endReplaced(p => Boolean(providerInfo(p).clientComm));
        ended.forEach(s => this._schedulePrune(s.key, 0));
        return ended.length > 0;
    }

    // Replay is silent, but an approval that is still pending is actionable:
    // after an unlock or a shell restart, post it again.
    _repostPending() {
        for (const [provider, newer] of askedUnread) {
            if (this._store.policy.notifyApproval && this._unreadable.waiting(provider))
                this._tellMismatch(provider, newer);
            else
                askedUnread.delete(provider);
        }
        for (const s of this._store.liveSessions()) {
            if (s.state === State.WAITING && !s.hidden && !this._watching(s)) {
                this._notifier.notify(s, {kind: s.waitingKind === 'input' ? NotifyKind.INPUT : NotifyKind.APPROVAL, urgent: false});
                this._store.lastNotified.set(s.key, {kind: s.waitingKind === 'input' ? NotifyKind.INPUT : NotifyKind.APPROVAL, at: Date.now() / 1000});
            }
        }
    }

    // The process that runs in the session's tab: the attached client for
    // shared server agents, else the agent itself.
    _tabPid(s) {
        return this._clientPids.get(s.key) ?? s.pid;
    }

    _watching(s) {
        return watchesSession(s, this._store.liveSessions(),
            {tabPid: o => this._tabPid(o), focusInfo, tabText: providerInfo(s.provider).tabText});
    }

    // Follow the focused window and its title: in a terminal, switching tabs
    // changes only the title.
    _untrackTitle() {
        try {
            if (this._focusTitleId)
                this._focusWin.disconnect(this._focusTitleId);
        } catch {} // the window may already be gone
        this._focusWin = null;
        this._focusTitleId = 0;
    }

    _trackFocus() {
        this._untrackTitle();
        this._focusWin = global.display.focus_window;
        this._focusTitleId = this._focusWin
            ? this._focusWin.connect('notify::title', () => this._onFocusChanged()) : 0;
        this._onFocusChanged();
    }

    // The user arrived at a session that was asking for attention: it is
    // seen, so stop the motion and take back its notification. The sign of a
    // result stays a moment longer, so that the user sees what it was.
    _onFocusChanged() {
        if (!this._store)
            return;
        let changed = false;
        for (const s of this._store.liveSessions()) {
            // Cheap filter first: busy agents retitle their tab many times a second.
            if (s.acknowledged || s.hidden || !ATTENTION_STATES.has(s.state) || !this._watching(s))
                continue;
            this._store.acknowledge(s.key, {signSeconds: SIGN_ARRIVED_SECONDS});
            this._notifier.withdraw(s.key, [NotifyKind.APPROVAL, NotifyKind.INPUT, NotifyKind.COMPLETED, NotifyKind.ERROR]);
            changed = true;
        }
        if (changed)
            this._scheduleRender();
    }

    _checkLiveness(replaying) {
        const now = Date.now() / 1000;
        let changed = false;
        const clientsByPattern = new Map();
        for (const s of this._store.liveSessions()) {
            const {clientComm} = providerInfo(s.provider);
            if (clientComm && this._checkAttached(s, clientComm, clientsByPattern, now))
                changed = true;
            if (!s.pid) {
                if (now - s.updatedAt > NO_PID_STALE_SECONDS) {
                    this._schedulePrune(s.key, 0);
                    changed = true;
                }
                continue;
            }
            const id = processIdentity(s.pid);
            // Identity is remembered per PID: a resumed session or a restarted
            // server legitimately brings a new PID.
            const known = this._identities.get(s.key);
            if (id && (!known || known.pid !== s.pid))
                this._identities.set(s.key, {pid: s.pid, id});
            if (!id || (known && known.pid === s.pid && id !== known.id)) {
                const r = this._store.markProcessGone(s.key, {now, replaying: replaying || Boolean(s.hidden)});
                if (r?.notify)
                    this._notifier.notify(r.session, r.notify);
                this._notifier.withdraw(s.key, [NotifyKind.APPROVAL, NotifyKind.INPUT]);
                this._schedulePrune(s.key, replaying ? 0 : ENDED_LINGER_MS);
                changed = true;
            }
        }
        if (changed)
            this._scheduleRender();
    }

    // Icons at an impossible place blank the whole top bar: take them out, put
    // them back once, and leave them out if it happens again.
    _checkBar() {
        if (!this._panel.broken)
            return;
        barFailures++;
        const again = remedy(barFailures) === 'rebuild';
        console.warn(`GlanceAgent: an icon was drawn at an impossible place; the top bar icons were ${again ? 'reset' : 'removed until the next login'}.`);
        this._preview.close(); // it may hang from one of these icons
        this._panel.render(new Map(), {animate: false});
        this._render();
        if (barFailures === 2) {
            this._notifier.notice(...ICONS_OUT);
        }
    }

    // Shared server providers: is a client process still in the session dir?
    // Returns true when the session was ended, hidden or shown again.
    _checkAttached(s, pattern, cache, now) {
        if (!cache.has(pattern))
            cache.set(pattern, listProcesses(pattern));
        const peers = this._store.liveSessions().filter(o => o.provider === s.provider);
        const {client, maybe, detached} = attachment(s, peers, cache.get(pattern));
        for (const [map, pid] of [[this._clientPids, client], [this._maybeClients, maybe]]) {
            if (pid)
                map.set(s.key, pid);
            else
                map.delete(s.key);
        }
        if (!detached) {
            this._detachedSince.delete(s.key);
            return this._store.setHidden(s.key, false);
        }
        if (s.hidden)
            return false;
        const since = this._detachedSince.get(s.key) ?? now;
        this._detachedSince.set(s.key, since);
        if (now - since < this._detachSeconds)
            return false;
        this._detachedSince.delete(s.key);
        if (s.state === State.WAITING) {
            // Nobody can answer it now. Keep it aside: opened again in a
            // window, the agent does not repeat its question.
            this._notifier.withdraw(s.key, [NotifyKind.APPROVAL, NotifyKind.INPUT]);
            return this._store.setHidden(s.key, true);
        }
        this._store.end(s.key, 'detached', {now});
        this._schedulePrune(s.key, 0);
        return true;
    }

    _schedulePrune(key, delayMs) {
        if (this._pruneTimers.has(key))
            return;
        this._pruneTimers.set(key, GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, delayMs), () => {
            this._pruneTimers.delete(key);
            const s = this._store?.get(key);
            // A session that restarted in the meantime is kept.
            if (s && s.state !== State.ENDED && s.pid)
                return GLib.SOURCE_REMOVE;
            this._store?.remove(key);
            this._identities.delete(key);
            this._clientPids.delete(key);
            this._maybeClients.delete(key);
            this._detachedSince.delete(key);
            const path = this._files.get(key);
            this._files.delete(key);
            if (path) {
                this._lastTs.delete(path);
                this._spool?.deleteFile(path);
            }
            this._scheduleRender();
            return GLib.SOURCE_REMOVE;
        }));
    }

    _scheduleRender() {
        if (this._renderId)
            return;
        this._renderId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._renderId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        if (!this._store)
            return;
        const groups = this._store.byProvider({hideIdle: this._settings.get_boolean('hide-idle')});
        // Two independent surfaces showing the same sessions.
        this._indicators.render(this._settings.get_boolean('desktop-tiles') ? groups : new Map());
        this._applyCover();
        const animate = this._settings.get_boolean('animate-working') && St.Settings.get().enable_animations;
        const inBar = this._settings.get_boolean('panel-indicators') && remedy(barFailures) === 'rebuild';
        this._panel.render(inBar ? groups : new Map(), {animate});
        if (this._preview.isOpen) {
            const agg = groups.get(this._preview.provider);
            if (agg)
                this._preview.render(agg, {showPrompt: this._settings.get_boolean('show-prompt-text')});
            else
                this._preview.close();
        }
        this._armAttention();
    }

    // One timer, for the next reminder or the next sign that ends. None while
    // neither is due.
    _armAttention() {
        if (this._attentionId)
            GLib.source_remove(this._attentionId);
        this._attentionId = 0;
        const now = Date.now() / 1000;
        const live = this._store.liveSessions();
        const waits = [nextReminder(live, now, this._remindSeconds), nextSignEnd(live, now)].filter(w => w !== null);
        if (waits.length === 0)
            return;
        this._attentionId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(Math.min(...waits) * 1000) + 50, () => {
            this._attentionId = 0;
            const at = Date.now() / 1000;
            this._store.remind(at, this._remindSeconds);
            this._store.endSigns(at);
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _positions() {
        try {
            const v = JSON.parse(this._settings.get_string('tile-positions'));
            return v && typeof v === 'object' ? v : {};
        } catch {
            return {};
        }
    }

    // Desktop layer: a tile shows where the wallpaper is visible and hides
    // where an application window covers it ('always' shows it on top).
    _applyCover() {
        if (!this._indicators || !this._preview)
            return;
        // Play mode: the desktop is empty, nothing is open, motion is allowed.
        const play = this._settings.get_boolean('desktop-play') && this._settings.get_boolean('desktop-tiles') &&
            St.Settings.get().enable_animations && !this._preview.isOpen && this._desktop.isEmpty();
        this._indicators.setPlay(play);
        const onDesktop = this._settings.get_string('show-on') !== 'always';
        for (const tile of this._indicators.tiles) {
            const shown = !onDesktop || !this._desktop.isCovered(tile.rect);
            tile.setShown(shown);
            // Close only a card that belongs to this covered desktop tile. A
            // card opened from the top bar must survive the same agent's tile
            // being hidden under an app window.
            if (!shown && this._preview.isOpen && this._preview.anchor === tile.wrapper)
                this._preview.close();
        }
    }

    _togglePreview(provider, anchor) {
        if (this._preview.isOpen && this._preview.provider === provider) {
            this._preview.close();
            return;
        }
        const agg = this._store.byProvider({hideIdle: this._settings.get_boolean('hide-idle')}).get(provider);
        if (!agg)
            return;
        this._preview.open(provider, anchor, agg, {showPrompt: this._settings.get_boolean('show-prompt-text')});
    }

    _dismiss() {
        // Dismiss marks it as seen: the icon stays, the bounce stops, and
        // the sign goes at once.
        const key = this._preview.selectedKey;
        if (key && this._store.dismiss(key))
            this._notifier.withdraw(key, [NotifyKind.COMPLETED, NotifyKind.ERROR]);
        this._preview.close();
        this._scheduleRender();
    }

    _focus(key) {
        const s = this._store?.get(key);
        if (!s)
            return;
        this._preview.close();
        const pid = this._clientPids.get(key) ?? this._maybeClients.get(key) ?? s.pid;
        // No terminal for this session any more: open one in its project.
        if (!focusTerminal({...s, pid}, this._store.liveSessions()))
            openTerminal(s, this._settings.get_string('terminal-command'));
    }

    _open(key) {
        const s = this._store?.get(key);
        if (!s)
            return;
        this._preview.close();
        openTerminal(s, this._settings.get_string('terminal-command'));
    }
}
