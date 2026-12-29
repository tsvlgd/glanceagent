import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isDesktopWindow} from '../../extension/glanceagent@mehfooj.dev/lib/core/desktoplayer.js';

const monitor = {x: 0, y: 0, width: 1920, height: 1080};
const app = {title: 'notes.txt', wmClass: 'org.gnome.TextEditor', desktopType: false, marked: false, everyWorkspace: false,
    maximized: false, fullscreen: false, rect: {x: 100, y: 60, width: 900, height: 700}, monitor};

test('desktop icons and live wallpapers are the desktop', () => {
    assert.ok(isDesktopWindow({...app, desktopType: true}), 'Nemo, Caja and other X11 desktops');
    assert.ok(isDesktopWindow({...app, marked: true}));
    assert.ok(isDesktopWindow({...app, title: 'Desktop Icons 1'}));
    assert.ok(isDesktopWindow({...app, title: '@!0,0;BDHF'}));
    assert.ok(isDesktopWindow({...app, wmClass: 'io.github.jeffshee.HanabiRenderer'}));
});

test('an unknown program that behaves like the desktop is the desktop', () => {
    const unknown = {...app, title: 'wallpaper', everyWorkspace: true, rect: {...monitor}};
    assert.ok(isDesktopWindow(unknown));
    assert.ok(!isDesktopWindow({...unknown, everyWorkspace: false}));
});

test('an app window is never taken for the desktop', () => {
    assert.ok(!isDesktopWindow(app));
    assert.ok(!isDesktopWindow({...app, title: null, wmClass: null, monitor: undefined}));
    assert.ok(!isDesktopWindow({...app, title: 'About Desktop Icons'}));
    const whole = {...app, rect: {...monitor}, everyWorkspace: true};
    assert.ok(!isDesktopWindow({...whole, fullscreen: true}), 'a video on every workspace');
    // GNOME shows the windows of a second monitor on every workspace, and there is no top bar.
    assert.ok(!isDesktopWindow({...whole, maximized: true}), 'maximised on a second monitor');
    assert.ok(!isDesktopWindow({...whole, rect: {...monitor, y: 32, height: 1048}}), 'below the top bar');
});
