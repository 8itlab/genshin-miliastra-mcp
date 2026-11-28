import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {inspectAchievements} from '../src/scene/achievements.mjs';
import {container, field, one, replace, wrap} from '../src/scene/wire.mjs';

const sample = name => fileURLToPath(new URL(`../knowledge/samples/gil/${name}.gil`, import.meta.url));
const editorSample = fileURLToPath(new URL('./fixtures/editor-2026-10-13-camera.gil', import.meta.url));
const signalSample = sample('mh3id60oxiqw_信号');
const signalSha = '6334e0fdcefd9dc321f9e046e5a5689b44dc1e8f10b70cb0fd918168886a443b';

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-achievements-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return directory;
}

function modifyAchievementDomain(t, transform) {
  const base = fs.readFileSync(editorSample);
  const payload = container(base);
  const peripheral = one(payload, 25);
  const updated = replace(peripheral, 3, 2, transform(one(peripheral, 3)));
  const file = path.join(temporaryDirectory(t), 'modified.gil');
  fs.writeFileSync(file, wrap(base, replace(payload, 25, 2, updated)));
  return file;
}

test('reads the sample-backed ordinary achievement from the official signal GIL', () => {
  const result = inspectAchievements({mapPath: signalSample});
  assert.equal(result.sourceSha256, signalSha);
  assert.equal(result.levelIdentity, null);
  assert.equal(result.editorVersion, 'CNRELWin6.1.0');
  assert.deepEqual(result.configuration, {
    enabled: true,
    allowRoomSettlement: null,
    ordinary: [{serial: 2, name: '默认成就', rarity: 'gold', rarityCode: 1, threshold: 10, description: null}],
    ultimate: {name: '默认极致成就', serial: null, icon: null},
  });
  assert.equal(result.verification.scope, 'offline-gil');
  assert.equal(result.verification.status, 'sample-backed-fields');
  assert.deepEqual(result.verification.unknownFieldPaths, []);
});

test('reports an absent domain without inferring disabled settings from an official GIL', () => {
  const result = inspectAchievements({mapPath: sample('mh055pi9lit0_特效')});
  assert.equal(result.sourceSha256, '4be7e7b35e5e518c009a8696c315188a15ebccd6c2aeb946b83386fdff6086d4');
  assert.equal(result.configuration, null);
  assert.equal(result.verification.status, 'domain-absent');
});

test('reads the embedded level identifier and version from a 7.1 editor save', () => {
  const result = inspectAchievements({mapPath: editorSample});
  assert.equal(result.levelIdentity, '1073742446');
  assert.equal(result.editorVersion, 'CNRELWin7.1.0');
  assert.equal(result.configuration.ordinary[0].serial, 2);
});

test('rejects duplicate native serials instead of returning ambiguous bindings', t => {
  const file = modifyAchievementDomain(t, domain => Buffer.concat([domain, field(4, 2, one(domain, 4))]));
  assert.throws(() => inspectAchievements({mapPath: file}), {code: 'ACHIEVEMENT_LAYOUT_UNSUPPORTED'});
});

test('keeps unknown fields and rarity values unresolved', t => {
  const file = modifyAchievementDomain(t, domain => Buffer.concat([
    replace(domain, 4, 2, replace(one(domain, 4), 3, 0, 3)),
    field(99, 0, 7),
  ]));
  const result = inspectAchievements({mapPath: file});
  assert.equal(result.configuration.ordinary[0].rarity, null);
  assert.equal(result.configuration.ordinary[0].rarityCode, 3);
  assert.equal(result.configuration.allowRoomSettlement, null);
  assert.deepEqual(result.verification.unknownFieldPaths, ['f25.f3.f99']);
});

test('rejects a GIA or unknown container kind even under a .gil filename', t => {
  const workspace = temporaryDirectory(t);
  for (const kind of [3, 99]) {
    const bytes = fs.readFileSync(editorSample);
    bytes.writeUInt32BE(kind, 12);
    const file = path.join(workspace, `wrong-kind-${kind}.gil`);
    fs.writeFileSync(file, bytes);
    assert.throws(() => inspectAchievements({mapPath: file}), {code: 'INVALID_GIL'});
  }
});
