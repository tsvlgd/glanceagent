// The settings window and `glanceagent config` show the same settings.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {INTERNAL, PAGES} from '../../extension/glanceagent@mehfooj.dev/lib/core/settingslist.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCHEMAS = `${ROOT}extension/glanceagent@mehfooj.dev/schemas`;
const xml = readFileSync(`${SCHEMAS}/org.gnome.shell.extensions.glanceagent.gschema.xml`, 'utf8');
const keys = [...xml.matchAll(/<key name="([^"]+)"/g)].map(m => m[1]);
const inWindow = PAGES.flatMap(p => p.groups).flatMap(g => g.keys);

test('every setting is in the window once, or marked as internal', () => {
    assert.ok(keys.length > 20);
    assert.deepEqual([...inWindow, ...INTERNAL].sort(), [...keys].sort());
});

test('the command lists the settings of the window', () => {
    const script = 'import json, sys; sys.path.insert(0, sys.argv[1]); import config; ' +
        'print(json.dumps([s.key for s in config.listed(config.load(sys.argv[2]))]))';
    const listed = JSON.parse(execFileSync('python3', ['-B', '-c', script, `${ROOT}scripts`, SCHEMAS], {encoding: 'utf8'}));
    assert.deepEqual(listed.sort(), [...inWindow].sort());
});

test('every setting has a name and an explanation', () => {
    for (const [, name, body] of xml.matchAll(/<key name="([^"]+)"([\s\S]*?)<\/key>/g)) {
        assert.match(body, /<summary>[^<]+<\/summary>/, name);
        assert.match(body, /<description>[^<]+\.<\/description>/, name);
    }
});
