import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../src/adapter.mjs';
import {ROOT, Service} from '../../src/core.mjs';
import {invokeTool, toolRegistry} from '../../src/tool-registry.mjs';
import {makeIssuedAchievementFixture} from '../fixtures/issued-achievement-transfer.mjs';
import {nativeSaveRegistrationWitness, nativeSaveRegistrationWitnessIdentity} from '../fixtures/native-save-registration.mjs';

const fixture = path.join(ROOT, 'tests', 'fixtures', 'editor-2026-11-18-terrain-sample.gil');

test('witness transfer tools authorize every input path and require an isolated copy', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-witness-host-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const file = path.join(workspace, 'target.gil');
  const source = fs.readFileSync(fixture);
  const hash = sha(source);
  fs.writeFileSync(file, source);
  const levelIdentity = '1073742706';
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tools = toolRegistry(service);
  const registration = tools.find(tool => tool.name === 'scene_copy_native_save_registration');
  const issued = tools.find(tool => tool.name === 'scene_copy_issued_achievements');
  const target = {mapPath: file, sourceSha256: hash, levelIdentity};
  const donor = {...target, templateId: 1073741825, structId: 1077936129};
  const registrationArgs = {target, donor, testCopyConfirmed: true};
  const issuedArgs = {...target, witnessBefore: {mapPath: file, sha256: hash}, witnessAfter: {mapPath: file, sha256: hash},
    serials: [3], testCopyConfirmed: true};
  assert.equal(registration?.readOnly, false);
  assert.equal(issued?.readOnly, false);
  assert.deepEqual(registration.schema.parse(registrationArgs), registrationArgs);
  assert.deepEqual(issued.schema.parse(issuedArgs), issuedArgs);
  assert.equal(registration.schema.safeParse({...registrationArgs, testCopyConfirmed: false}).success, false);
  assert.equal(issued.schema.safeParse({...issuedArgs, testCopyConfirmed: false}).success, false);
  for (const role of ['target', 'donor']) {
    const rejected = await invokeTool(registration, {...registrationArgs, [role]: {...registrationArgs[role], mapPath: fixture}});
    assert.equal(rejected.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS', role);
  }
  for (const field of ['mapPath', 'witnessBefore', 'witnessAfter']) {
    const outside = field === 'mapPath' ? fixture : {...issuedArgs[field], mapPath: fixture};
    const rejected = await invokeTool(issued, {...issuedArgs, [field]: outside});
    assert.equal(rejected.structuredContent.error.code, 'PATH_OUTSIDE_ROOTS', field);
  }
  assert.throws(() => service.copyNativeSaveRegistration({...registrationArgs, testCopyConfirmed: false}), {code: 'INVALID_ARGUMENT'});
  assert.throws(() => service.copyIssuedAchievements({...issuedArgs, testCopyConfirmed: false}), {code: 'INVALID_ARGUMENT'});
  assert.deepEqual(fs.readdirSync(workspace), ['target.gil']);

  const officialDirectory = path.join(workspace, 'BeyondLocal');
  const liveService = new Service({workspace: officialDirectory, saveRoots: [workspace], allowLive: true});
  assert.throws(() => liveService.copyNativeSaveRegistration(registrationArgs), {code: 'INVALID_WORKSPACE'});
  assert.throws(() => liveService.copyIssuedAchievements(issuedArgs), {code: 'INVALID_WORKSPACE'});
  assert.deepEqual(fs.readdirSync(officialDirectory), []);
});

test('both witness tools dispatch through Service and return only an offline copy receipt', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'miliastra-witness-dispatch-'));
  t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
  const service = new Service({workspace, saveRoots: [], allowLive: false});
  const tools = toolRegistry(service);
  const call = async (name, args) => {
    const reply = await invokeTool(tools.find(tool => tool.name === name), args);
    assert.equal(reply.isError, undefined, JSON.stringify(reply.structuredContent));
    const result = reply.structuredContent;
    assert.equal(path.dirname(result.mapPath), path.join(service.workspace, 'scenes', 'saves'));
    assert.equal(sha(fs.readFileSync(result.mapPath)), result.outputSha256);
    return result;
  };

  const target = path.join(service.workspace, 'target.gil');
  const donor = path.join(service.workspace, 'donor.gil');
  fs.copyFileSync(fixture, target);
  fs.writeFileSync(donor, nativeSaveRegistrationWitness());
  const registration = await call('scene_copy_native_save_registration', {
    target: {mapPath: target, sourceSha256: sha(fs.readFileSync(target)), levelIdentity: '1073742706'},
    donor: {mapPath: donor, sourceSha256: sha(fs.readFileSync(donor)), ...nativeSaveRegistrationWitnessIdentity},
    testCopyConfirmed: true,
  });
  assert.deepEqual(registration.changedRootFields, [6, 10, 31]);
  assert.equal(registration.officialImport, 'unknown');
  assert.equal(registration.persistence, 'unknown');

  const {args} = makeIssuedAchievementFixture(service.workspace);
  const achievements = await call('scene_copy_issued_achievements', args);
  assert.deepEqual(achievements.copied.map(row => row.serial), args.serials);
  assert.equal(achievements.verification.officialImport, 'unknown');
  assert.equal(achievements.verification.platformSerialAllocation, 'unknown');
});
