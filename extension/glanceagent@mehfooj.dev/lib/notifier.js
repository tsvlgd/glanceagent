// Desktop notifications through the shell's own message tray (GNOME 46 API).
// One live notification per session: a new one replaces the previous, so a
// session can never stack duplicates in the notification list.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {NotifyKind} from './core/policy.js';
import {formatDuration} from './core/model.js';
import {notificationLogo, providerInfo} from './providers.js';

const MISMATCH = 'mismatch';
// Never a session key: those start with the agent's id, which has no space.
const mismatchKey = provider => `mismatch ${provider}`;

const waitingTitle = (name, input) => (input ? `${name} is waiting for input` : `${name} needs your approval`);

// A closed banner shows the text on one line, so a line break would run the two
// together. The project comes first: a long request may be cut off, it may not.
const withProject = (project, text) => (project ? `${project} · ${text}` : text);

export class Notifier {
    constructor(extensionDir, {onFocus, getThrough}) {
        this._dir = extensionDir;
        this._onFocus = onFocus;
        this._getThrough = getThrough;
        this._source = null;
        this._noticeSource = this._noticeAside = null;
        this._bySession = new Map();
        this._kinds = new Map();
        this._icons = new Map();
    }

    _ensureSource() {
        if (this._source)
            return this._source;
        this._source = new MessageTray.Source({
            title: 'GlanceAgent',
            icon: new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'}),
        });
        this._source.connect('destroy', () => {
            this._source = null;
            this._bySession.clear();
            this._kinds.clear();
        });
        Main.messageTray.add(this._source);
        return this._source;
    }

    _icon(provider) {
        if (!this._icons.has(provider)) {
            let svg = null;
            try {
                svg = notificationLogo(provider, name => new TextDecoder().decode(
                    this._dir.get_child('icons').get_child(name).load_contents(null)[1]));
            } catch (e) {
                console.warn(`GlanceAgent: cannot read the logo of ${provider}: ${e.message}`);
            }
            this._icons.set(provider, svg
                ? Gio.BytesIcon.new(new GLib.Bytes(new TextEncoder().encode(svg)))
                : new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'}));
        }
        return this._icons.get(provider);
    }

    _waitingText(session) {
        const name = providerInfo(session.provider).name;
        const dir = session.projectDir || session.cwd;
        return {
            title: waitingTitle(name, session.waitingKind === 'input'),
            body: withProject(dir ? GLib.path_get_basename(dir) : '', session.detail),
        };
    }

    // GNOME holds banners back over a fullscreen window and under Do Not Disturb.
    // Only a critical one is always shown, and it stays until it is answered.
    _urgency({kind, urgent}) {
        const {NORMAL, HIGH, CRITICAL} = MessageTray.Urgency;
        if ((kind === NotifyKind.APPROVAL || kind === NotifyKind.INPUT) && this._getThrough())
            return CRITICAL;
        return urgent ? HIGH : NORMAL;
    }

    // The session still waits, but for another request than the one shown:
    // correct the text in place, without asking for attention again.
    refresh(session) {
        const n = this._bySession.get(session.key);
        if (!n || ![NotifyKind.APPROVAL, NotifyKind.INPUT].includes(this._kinds.get(session.key)))
            return;
        Object.assign(n, this._waitingText(session));
        this._kinds.set(session.key, session.waitingKind === 'input' ? NotifyKind.INPUT : NotifyKind.APPROVAL);
    }

    notify(session, decision) {
        const name = providerInfo(session.provider).name;
        const dir = session.projectDir || session.cwd;
        const project = dir ? GLib.path_get_basename(dir) : '';
        const where = project ? ` in ${project}` : '';
        let title, body;
        switch (decision.kind) {
        case NotifyKind.APPROVAL:
        case NotifyKind.INPUT:
            ({title, body} = this._waitingText(session));
            break;
        case NotifyKind.COMPLETED:
            title = `${name} finished${where}`;
            body = session.lastTurnSeconds ? `Task completed in ${formatDuration(session.lastTurnSeconds)}` : 'Task completed';
            break;
        case NotifyKind.ERROR:
            title = `${name} stopped with an error`;
            body = withProject(project, session.lastError || 'Agent error');
            break;
        case NotifyKind.TERMINATED:
            title = `${name} session ended unexpectedly`;
            body = project ? `${project}: the agent process exited without closing its session` : 'The agent process exited without closing its session';
            break;
        default:
            return;
        }

        const n = this._post(session.key, decision.kind, {title, body, gicon: this._icon(session.provider), urgency: this._urgency(decision)});
        if (decision.kind !== NotifyKind.TERMINATED)
            n.addAction('Focus terminal', () => this._onFocus(session.key));
        this._source.addNotification(n);
    }

    // Make the one notification of this key. The caller adds it to the source.
    _post(key, kind, props) {
        if (kind === NotifyKind.APPROVAL || kind === NotifyKind.INPUT)
            this._noticeAside?.();
        // Replace first, then acquire the source: removing a source's last
        // notification destroys the source itself (GNOME 46), so taking the
        // source before the replace would add the new one to a dead source.
        this._bySession.get(key)?.destroy();
        const n = new MessageTray.Notification({source: this._ensureSource(), ...props});
        n.connect('destroy', () => {
            if (this._bySession.get(key) === n) {
                this._bySession.delete(key);
                this._kinds.delete(key);
            }
        });
        this._bySession.set(key, n);
        this._kinds.set(key, kind);
        return n;
    }

    // An agent reports in a format this version cannot read, so its sessions are
    // missing. One notification per agent, replaced in place.
    // kind: APPROVAL or INPUT when it waits for the user, with the urgency of any
    // other question; null for an ordinary notification.
    // onUnseen: it went away, for example with the lock screen, and nobody saw it.
    tellMismatch({provider, newer, kind}, onUnseen) {
        const {name} = providerInfo(provider);
        const doctor = '~/.local/bin/glanceagent doctor';
        const fix = newer
            ? `The top bar part of GlanceAgent is older. Log out and back in. If that does not help, run: ${doctor}`
            : `The ${name} part of GlanceAgent is older. To see how to update it, run: ${doctor}`;
        const n = this._post(mismatchKey(provider), kind ?? MISMATCH, {
            title: kind ? waitingTitle(name, kind === NotifyKind.INPUT) : `${name} sessions cannot be shown`,
            body: kind ? `Answer in its own window. The question cannot be shown here. ${fix}` : fix,
            gicon: this._icon(provider),
            urgency: kind ? this._urgency({kind, urgent: true}) : MessageTray.Urgency.NORMAL,
        });
        // GNOME acknowledges a notification once its banner or the list showed it.
        n.connect('destroy', () => {
            if (!n.acknowledged)
                onUnseen();
        });
        this._source.addNotification(n);
    }

    // The question behind it was answered. The ordinary notification stays.
    withdrawMismatch(provider) {
        this.withdraw(mismatchKey(provider), [NotifyKind.APPROVAL, NotifyKind.INPUT]);
    }

    // About GlanceAgent itself. From a source of its own: a source keeps only
    // three notifications, and this one must not push out an approval.
    notice(title, body, {quiet = false} = {}) {
        this._noticeSource?.destroy();
        const icon = new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'});
        const source = new MessageTray.Source({title: 'GlanceAgent', icon});
        source.connect('destroy', () => {
            if (this._noticeSource === source)
                this._noticeSource = this._noticeAside = null;
        });
        this._noticeSource = source;
        // GNOME leaves a banner up until the user is back, and the next one waits
        // behind it. An approval must not, so the notice then moves to the list.
        this._noticeAside = quiet ? null : () => this.notice(title, body, {quiet: true});
        Main.messageTray.add(source);
        const n = new MessageTray.Notification({source, title, body, gicon: icon});
        n.acknowledged = quiet; // no banner
        source.addNotification(n);
    }

    // Approval notifications are stale once the agent moves on.
    withdraw(sessionKey, kinds = null) {
        const n = this._bySession.get(sessionKey);
        if (!n)
            return;
        if (kinds && !kinds.includes(this._kinds.get(sessionKey)))
            return;
        n.destroy();
    }

    destroy() {
        this._noticeSource?.destroy();
        this._source?.destroy();
        this._source = null;
        this._bySession.clear();
    }
}
