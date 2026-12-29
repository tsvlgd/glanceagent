// Desktop notifications through the shell's own message tray (GNOME 46 API).
// One live notification per session: a new one replaces the previous, so a
// session can never stack duplicates in the notification list.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {NotifyKind} from './core/policy.js';
import {formatDuration} from './core/model.js';
import {providerInfo} from './providers.js';

export class Notifier {
    constructor(extensionDir, {onFocus, getThrough}) {
        this._dir = extensionDir;
        this._onFocus = onFocus;
        this._getThrough = getThrough;
        this._source = null;
        this._bySession = new Map();
        this._kinds = new Map();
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
        const info = providerInfo(provider);
        if (!info.icon)
            return new Gio.ThemedIcon({name: 'utilities-terminal-symbolic'});
        return Gio.FileIcon.new(this._dir.get_child('icons').get_child(info.icon));
    }

    _waitingText(session) {
        const name = providerInfo(session.provider).name;
        const dir = session.projectDir || session.cwd;
        return {
            title: session.waitingKind === 'input' ? `${name} is waiting for input` : `${name} needs your approval`,
            body: `${session.detail}${dir ? `\n${GLib.path_get_basename(dir)}` : ''}`,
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
            body = `${session.lastError || 'Agent error'}${where ? `\n${project}` : ''}`;
            break;
        case NotifyKind.TERMINATED:
            title = `${name} session ended unexpectedly`;
            body = project ? `${project}: the agent process exited without closing its session` : 'The agent process exited without closing its session';
            break;
        default:
            return;
        }

        // Replace first, then acquire the source: removing a source's last
        // notification destroys the source itself (GNOME 46), so taking the
        // source before the replace would add the new one to a dead source.
        this._bySession.get(session.key)?.destroy();
        const source = this._ensureSource();
        const n = new MessageTray.Notification({
            source,
            title,
            body,
            gicon: this._icon(session.provider),
            urgency: this._urgency(decision),
        });
        if (decision.kind !== NotifyKind.TERMINATED)
            n.addAction('Focus terminal', () => this._onFocus(session.key));
        n.connect('destroy', () => {
            if (this._bySession.get(session.key) === n) {
                this._bySession.delete(session.key);
                this._kinds.delete(session.key);
            }
        });
        this._bySession.set(session.key, n);
        this._kinds.set(session.key, decision.kind);
        source.addNotification(n);
    }

    // An agent reports in a format this version cannot read, so its sessions are
    // missing. An ordinary notification: Do Not Disturb and fullscreen hold it back.
    // onUnseen: it went away, for example with the lock screen, and nobody saw it.
    tellMismatch({provider, newer}, onUnseen) {
        const {name} = providerInfo(provider);
        const doctor = '~/.local/bin/glanceagent doctor';
        const source = this._ensureSource();
        const n = new MessageTray.Notification({
            source,
            title: `${name} sessions cannot be shown`,
            body: newer
                ? `The top bar part of GlanceAgent is older. Log out and back in. If that does not help, run: ${doctor}`
                : `The ${name} part of GlanceAgent is older. To see how to update it, run: ${doctor}`,
            gicon: this._icon(provider),
            urgency: MessageTray.Urgency.NORMAL,
        });
        // GNOME acknowledges a notification once its banner or the list showed it.
        n.connect('destroy', () => {
            if (!n.acknowledged)
                onUnseen();
        });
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
        this._source?.destroy();
        this._source = null;
        this._bySession.clear();
    }
}
