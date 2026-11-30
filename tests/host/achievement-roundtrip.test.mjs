import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {ROOT, Service} from '../../src/core.mjs';
import {container, field, fields, one, replace, wrap} from '../../src/scene/wire.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';

const toolName = 'scene_compare_achievement_roundtrip';
const fixture = path.join(ROOT, 'tests', 'fixtures', 'editor-2026-11-18-terrain-sample.gil');
const base = fs.readFileSync(fixture);
const payload = container(base);
const peripheral = one(payload, 25);
const domain = one(peripheral, 3);
const ordinary = one(domain, 4);

function withDomain(bytes) {
  return wrap(base, replace(payload, 25, 2, replace(peripheral, 3, 2, bytes)));
}

function setup(t) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-achievement-roundtrip-'));
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tool = toolRegistry(service).find(definition => definition.name === toolName);
  const files = new Map();
  function input(name, bytes, levelIdentity = '1073742706') {
    const mapPath = path.join(workspace, `${name}.gil`);
    fs.writeFileSync(mapPath, bytes);
    files.set(mapPath, bytes);
    return {mapPath, sourceSha256: sha(bytes), levelIdentity};
  }
  t.after(() => {
    try {
      assert.deepEqual(fs.readdirSync(workspace).sort(), [...files.keys()].map(file => path.basename(file)).sort());
      for (const [file, bytes] of files) assert.deepEqual(fs.readFileSync(file), bytes);
    } finally {
      fs.rmSync(workspace, {recursive: true, force: true});
    }
  });
  return {service, tool, input};
}

async function compare(tool, candidate, readback) {
  const result = await invokeTool(tool, {candidate, readback});
  assert.equal(result.isError, undefined, JSON.stringify(result.structuredContent));
  return result.structuredContent;
}

test('compares byte-identical domains after a level ID changes without claiming official verification', async t => {
  const {service, tool, input} = setup(t);
  assert.equal(tool?.readOnly, true);
  assert.ok(toolRegistry().some(definition => definition.name === toolName));
  assert.ok(service.capabilities().supported.includes(toolName));
  const candidate = input('candidate', base);
  const readback = input('readback', wrap(base, replace(payload, 1, 0, 1073742710)), '1073742710');
  const result = await compare(tool, candidate, readback);
  assert.equal(result.status, 'byte-identical');
  assert.equal(result.levelIdentityChanged, true);
  for (const [side, expected] of Object.entries({candidate, readback})) {
    assert.equal(result[side].levelIdentity, expected.levelIdentity);
    assert.equal(result[side].sourceSha256, expected.sourceSha256);
    assert.equal(result[side].domainSha256, sha(fields(peripheral).find(part => part.id === 3).raw));
  }
  assert.deepEqual(result.ordinary, {added: [], removed: [], changed: []});
  assert.deepEqual(result.verification, {
    scope: 'offline-gil', protobufPath: 'f25.f3', officialImport: 'unknown', achievementActivation: 'unknown',
  });
});

test('compares raw ordinary records and observes ordering and opaque domain changes', async t => {
  const {tool, input} = setup(t);
  const withSerial = serial => field(4, 2, replace(ordinary, 1, 0, serial));
  const candidate = input('candidate', withDomain(Buffer.concat([domain, withSerial(3)])));
  const changedOrdinary = Buffer.concat([ordinary, field(4, 2, Buffer.from('EXP desc')), field(77, 0, 1)]);
  const readback = input('readback', withDomain(Buffer.concat([replace(domain, 4, 2, changedOrdinary), withSerial(4)])));
  const changed = await compare(tool, candidate, readback);
  assert.equal(changed.status, 'changed');
  assert.equal(changed.levelIdentityChanged, false);
  assert.deepEqual(changed.ordinary, {added: [4], removed: [3], changed: [2]});

  const unknown = input('with-unknown', withDomain(Buffer.concat([domain, withSerial(3), field(77, 0, 1)])));
  const reordered = input('reordered', withDomain(Buffer.concat([withSerial(3), domain])));
  for (const file of [unknown, reordered]) {
    const result = await compare(tool, candidate, file);
    assert.equal(result.status, 'changed');
    assert.deepEqual(result.ordinary, {added: [], removed: [], changed: []});
  }
  const unknownRecord = Buffer.concat([ordinary, field(77, 0, 1)]);
  const sameDefinition = input('opaque-record', withDomain(Buffer.concat([replace(domain, 4, 2, unknownRecord), withSerial(3)])));
  assert.deepEqual((await compare(tool, candidate, sameDefinition)).ordinary, {added: [], removed: [], changed: [2]});
});

test('reports which domain is absent and distinguishes an explicitly empty domain', async t => {
  const {tool, input} = setup(t);
  const candidate = input('candidate', base);
  const noDomain = Buffer.concat(fields(peripheral).filter(part => part.id !== 3).map(part => part.raw));
  const absent = input('absent', wrap(base, replace(payload, 25, 2, noDomain)));
  const empty = input('empty', withDomain(Buffer.alloc(0)));
  const missing = await compare(tool, candidate, absent);
  assert.equal(missing.status, 'domain-absent');
  assert.equal(missing.readback.domainSha256, null);
  assert.deepEqual(missing.ordinary, {added: [], removed: [2], changed: []});
  assert.deepEqual((await compare(tool, absent, candidate)).ordinary, {added: [2], removed: [], changed: []});
  assert.equal((await compare(tool, absent, absent)).status, 'domain-absent');
  const observedEmpty = await compare(tool, empty, empty);
  assert.equal(observedEmpty.status, 'byte-identical');
  assert.equal(observedEmpty.readback.domainSha256, sha(field(3, 2, Buffer.alloc(0))));
});

test('rejects unexpected fields, paths outside configured roots, and stale input identities', async t => {
  const {tool, input} = setup(t);
  const candidate = input('candidate', base);
  const readback = input('readback', base);
  const args = {candidate, readback};
  assert.equal(tool.schema.safeParse({...args, outputName: 'unexpected'}).success, false);
  assert.equal(tool.schema.safeParse({...args, readback: {...readback, outputName: 'unexpected'}}).success, false);
  for (const side of ['candidate', 'readback']) {
    for (const [overrides, code] of [
      [{mapPath: fixture}, 'PATH_OUTSIDE_ROOTS'],
      [{sourceSha256: '0'.repeat(64)}, 'ACHIEVEMENT_ROUNDTRIP_HASH_MISMATCH'],
      [{levelIdentity: '1073742710'}, 'ACHIEVEMENT_ROUNDTRIP_IDENTITY_MISMATCH'],
    ]) {
      const result = await invokeTool(tool, {...args, [side]: {...args[side], ...overrides}});
      assert.equal(result.structuredContent.error.code, code, side);
    }
  }
});
