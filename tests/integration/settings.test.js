// The settings window and `glanceagent config` show the same settings.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {sizeNote} from '../../extension/glanceagent@mehfooj.dev/lib/core/barsize.js';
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

test('the window and the command say the same about a size that is not used as it is', () => {
    const cases = [0, 5, 16, 36, 44].flatMap(asked => [0, 36].map(limit => [asked, limit]));
    const script = 'import json, sys; sys.path.insert(0, sys.argv[1]); import config; ' +
        'print(json.dumps([config.size_note(*c) for c in json.loads(sys.argv[2])]))';
    const said = JSON.parse(execFileSync('python3', ['-B', '-c', script, `${ROOT}scripts`, JSON.stringify(cases)], {encoding: 'utf8'}));
    assert.deepEqual(said, cases.map(c => sizeNote(...c)));
});
