import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../src/adapter.mjs';
import {inspectSaveConfig} from '../src/scene/save-config.mjs';
import {container,fields,one,replace,wrap,varint,field} from '../src/scene/wire.mjs';
import {nativeSaveRegistrationTarget,nativeSaveRegistrationWitness,nativeSaveRegistrationWitnessIdentity} from './fixtures/native-save-registration.mjs';

function experiment(t,{donorBytes=nativeSaveRegistrationWitness(),targetBytes=fs.readFileSync(nativeSaveRegistrationTarget)}={}) {
  const workspace=fs.mkdtempSync(path.join(os.tmpdir(),'miliastra-native-registration-'));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const targetPath=path.join(workspace,'target.gil'),donorPath=path.join(workspace,'donor.gil');
  fs.writeFileSync(targetPath,targetBytes);
  fs.writeFileSync(donorPath,donorBytes);
  return {workspace,targetBytes,donorBytes,args:{testCopyConfirmed:true,
    target:{mapPath:targetPath,sourceSha256:sha(targetBytes),levelIdentity:'1073742706'},
    donor:{mapPath:donorPath,sourceSha256:sha(donorBytes),...nativeSaveRegistrationWitnessIdentity}}};
}

test('an enabled witness transfers only native registrations and preserves the target graph and unknown fields',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const {args,workspace,targetBytes,donorBytes}=experiment(t,{donorBytes:nativeSaveRegistrationWitness({outerLength:2})});
  const result=copyNativeSaveRegistration(args,workspace);
  const source=container(targetBytes),donor=container(donorBytes),after=container(fs.readFileSync(result.mapPath));
  assert.deepEqual(result.changedRootFields,[6,10,31]);
  assert.deepEqual(fields(after).filter(p=>![6,10,31].includes(p.id)),fields(source).filter(p=>![6,10,31].includes(p.id)));
  assert.deepEqual(fields(one(after,10)).filter(p=>![2,6].includes(p.id)),fields(one(source,10)));
  assert.deepEqual(fields(one(after,10)).filter(p=>[2,6].includes(p.id)),fields(one(donor,10)).filter(p=>[2,6].includes(p.id)));
  assert.deepEqual(one(after,31),one(donor,31));
  const readback=inspectSaveConfig({mapPath:result.mapPath});
  assert.equal(readback.mapId,args.target.levelIdentity);
  assert.equal(readback.templates[0].entries[0].outerLength,2);
  assert.equal(readback.structures[0].fields[0].default,0);
  assert.equal(result.officialImport,'unknown');
  assert.equal(result.persistence,'unknown');
  assert.deepEqual(result,copyNativeSaveRegistration(args,workspace));
  assert.deepEqual(fs.readFileSync(args.target.mapPath),targetBytes);
  assert.deepEqual(fs.readFileSync(args.donor.mapPath),donorBytes);
});

test('the operation rejects stale or mismatched input receipts and unsafe output names',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const {args,workspace}=experiment(t);
  for(const key of ['target','donor']) {
    assert.throws(()=>copyNativeSaveRegistration({...args,[key]:{...args[key],sourceSha256:'0'.repeat(64)}},workspace),
      {code:'NATIVE_SAVE_REGISTRATION_SOURCE_CHANGED'});
    assert.throws(()=>copyNativeSaveRegistration({...args,[key]:{...args[key],levelIdentity:'123'}},workspace),
      {code:'NATIVE_SAVE_REGISTRATION_LEVEL_MISMATCH'});
  }
  assert.throws(()=>copyNativeSaveRegistration({...args,outputName:'../escape'},workspace),{code:'INVALID_NATIVE_SAVE_REGISTRATION'});
  assert.throws(()=>copyNativeSaveRegistration({...args,testCopyConfirmed:false},workspace),{code:'INVALID_NATIVE_SAVE_REGISTRATION'});
  assert.ok(!fs.existsSync(path.join(workspace,'scenes')));
});

test('a disabled donor, a binding mismatch and an occupied target leave no candidate',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const disabled=experiment(t,{donorBytes:nativeSaveRegistrationWitness({enabled:false})});
  assert.throws(()=>copyNativeSaveRegistration(disabled.args,disabled.workspace),{code:'NATIVE_SAVE_REGISTRATION_DONOR_UNSUPPORTED'});
  const {args,workspace,targetBytes,donorBytes}=experiment(t);
  assert.throws(()=>copyNativeSaveRegistration({...args,donor:{...args.donor,structId:args.donor.structId+1}},workspace),
    {code:'NATIVE_SAVE_REGISTRATION_DONOR_UNSUPPORTED'});
  const target=container(targetBytes),donor=container(donorBytes);
  const occupied=experiment(t,{targetBytes:wrap(targetBytes,replace(target,31,2,one(donor,31)))});
  assert.throws(()=>copyNativeSaveRegistration(occupied.args,occupied.workspace),{code:'NATIVE_SAVE_REGISTRATION_TARGET_OCCUPIED'});
  assert.ok(!fs.existsSync(path.join(workspace,'scenes')));
});

test('pre-existing donor role IDs in the target are rejected without taking unrelated data',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const targetBytes=fs.readFileSync(nativeSaveRegistrationTarget);
  const root=container(targetBytes),occupied=wrap(targetBytes,Buffer.concat([root,field(1000,2,varint(1610613000))]));
  const {args,workspace}=experiment(t,{targetBytes:occupied});
  assert.throws(()=>copyNativeSaveRegistration(args,workspace),{code:'NATIVE_SAVE_REGISTRATION_TARGET_OCCUPIED'});
  assert.ok(!fs.existsSync(path.join(workspace,'scenes')));
});

test('an output name already linked to either input cannot be used as a candidate',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const {args,workspace,targetBytes,donorBytes}=experiment(t);
  const directory=path.join(workspace,'scenes','saves');
  fs.mkdirSync(directory,{recursive:true});
  for(const side of ['target','donor']) {
    const outputName=`alias-${side}`;
    fs.linkSync(args[side].mapPath,path.join(directory,`${outputName}.gil`));
    assert.throws(()=>copyNativeSaveRegistration({...args,outputName},workspace),
      {code:'NATIVE_SAVE_REGISTRATION_OUTPUT_CONFLICT',message:'The output path aliases a target or donor input.'});
  }
  assert.deepEqual(fs.readFileSync(args.target.mapPath),targetBytes);
  assert.deepEqual(fs.readFileSync(args.donor.mapPath),donorBytes);
});

test('a donor revision change during staged verification prevents publication',async t=>{
  const {copyNativeSaveRegistration}=await import('../src/scene/native-save-registration.mjs');
  const {args,workspace}=experiment(t);
  const readFile=fs.readFileSync;
  let donorReads=0;
  t.mock.method(fs,'readFileSync',(file,...options)=>{
    if(file===args.donor.mapPath&&++donorReads===2)fs.writeFileSync(file,nativeSaveRegistrationWitness({outerLength:2}));
    return readFile(file,...options);
  });
  assert.throws(()=>copyNativeSaveRegistration(args,workspace),{code:'NATIVE_SAVE_REGISTRATION_SOURCE_CHANGED'});
  assert.deepEqual(fs.readdirSync(path.join(workspace,'scenes','saves')),[]);
});
