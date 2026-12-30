// The settings window. Which settings it has is in lib/core/settingslist.js; what
// they are called, what they do and what they can be comes from the schema. Every
// row follows its setting, also when `glanceagent config` changes it meanwhile.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {sizeNote, sizeRange} from './lib/core/barsize.js';
import {PAGES} from './lib/core/settingslist.js';

const BIND = Gio.SettingsBindFlags.DEFAULT;

function choiceRow(settings, key, texts, choices, window) {
    const row = new Adw.ComboRow({
        ...texts, model: Gtk.StringList.new(choices.map(c => c[0].toUpperCase() + c.slice(1))),
    });
    const sync = () => {
        row.selected = Math.max(0, choices.indexOf(settings.get_string(key)));
    };
    sync();
    row.connect('notify::selected', () => {
        const value = choices[row.selected];
        if (value && settings.get_string(key) !== value)
            settings.set_string(key, value);
    });
    const id = settings.connect(`changed::${key}`, sync);
    window.connect('close-request', () => {
        settings.disconnect(id);
        return false;
    });
    return row;
}

// Under the size: what fits the top bar of this computer, and what is used when
// the number does not. The row takes larger numbers, so that opening the window
// never changes a size that was chosen for a higher bar.
function explainSize(settings, row, about, window) {
    const sync = () => {
        const limit = settings.get_int('size-limit');
        const range = sizeRange(limit);
        row.subtitle = [about, range && `${range}.`, sizeNote(settings.get_int('logo-size'), limit)].filter(Boolean).join('\n');
    };
    sync();
    const ids = ['logo-size', 'size-limit'].map(key => settings.connect(`changed::${key}`, sync));
    window.connect('close-request', () => {
        ids.forEach(id => settings.disconnect(id));
        return false;
    });
}

function rowFor(settings, name, group, window) {
    const key = settings.settings_schema.get_key(name);
    const texts = {title: key.get_summary(), subtitle: key.get_description()};
    const [kind, limits] = key.get_range().deepUnpack();
    if (kind === 'enum')
        return choiceRow(settings, name, texts, limits.deepUnpack(), window);
    let row, property;
    switch (key.get_value_type().dup_string()) {
    case 'b':
        row = new Adw.SwitchRow(texts);
        property = 'active';
        break;
    case 'i': {
        const [lower, upper] = limits.deepUnpack();
        row = new Adw.SpinRow({...texts, adjustment: new Gtk.Adjustment({lower, upper, step_increment: 1, page_increment: 10})});
        property = 'value';
        if (name === 'logo-size')
            explainSize(settings, row, texts.subtitle, window);
        break;
    }
    default:
        // This kind of row has no second line, so the explanation is above it.
        row = new Adw.EntryRow({title: texts.title});
        group.description = texts.subtitle;
        property = 'text';
    }
    settings.bind(name, row, property, BIND);
    return row;
}

function buttonRow(title, subtitle, label, clicked) {
    const row = new Adw.ActionRow({title, subtitle});
    const button = new Gtk.Button({label, valign: Gtk.Align.CENTER});
    button.connect('clicked', clicked);
    row.add_suffix(button);
    return row;
}

export default class AiActivityMonitorPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        for (const {title, icon, groups} of PAGES) {
            const page = new Adw.PreferencesPage({title, icon_name: icon});
            for (const {title: name, keys, places} of groups) {
                const group = new Adw.PreferencesGroup({title: name});
                for (const key of keys)
                    group.add(rowFor(settings, key, group, window));
                if (places) {
                    // Dropping an icon saves its place; these forget it.
                    group.add(buttonRow('Keep an icon in place',
                        'Drop an icon in a corner of the screen to keep it there. Double click it, or press Release all, and it floats again',
                        'Release all', () => settings.set_string('tile-positions', '{}')));
                    group.add(buttonRow('Moved icons', 'Reset puts all icons back where they started, also in the top bar', 'Reset', () => {
                        settings.set_string('tile-positions', '{}');
                        settings.set_string('panel-placement', '{}');
                    }));
                }
                page.add(group);
            }
            window.add(page);
        }
    }
}
