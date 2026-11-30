import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {applySaveConfig,inspectSaveConfig,inspectSaveConfigBytes,validateSaveConfig} from '../src/scene/save-config.mjs';
import {container,field,fields,one,replace,wrap} from '../src/scene/wire.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const version='CNRELWin7.2.0';
const hashPattern=/^[a-f0-9]{64}$/;
const native=options=>nativeSaveConfigFixture({editorVersion:version,readableTemplate:true,integerStructure:true,boundTemplate:true,...options});
const mutate=(bytes,edit)=>wrap(bytes,edit(container(bytes)));
const msg=(id,...rows)=>field(id,2,Buffer.concat(rows));
const number=(id,value)=>field(id,0,value);
const string=(id,value)=>field(id,2,Buffer.from(value));
const raw=bytes=>fields(bytes).map(row=>row.raw);
const inspect=bytes=>inspectSaveConfigBytes('fixture.gil',bytes);

test('uses the confirmed empty public layout and keeps historical editor limits unknown',()=>{
  const current=inspect(fs.readFileSync(new URL('./fixtures/editor-2026-11-18-terrain-sample.gil',import.meta.url)));
  assert.equal(current.configurationLimits.status,'within-limit');
  assert.equal(current.configurationLimits.structureCount.observed,0);
  assert.equal(current.configurationLimits.templateCount.observed,0);
  assert.deepEqual(current.capacity,{status:'unknown',documentedLimit:10000,observedUsage:null,unit:null});
  const legacy=inspect(fs.readFileSync(new URL('../knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil',import.meta.url)));
  assert.equal(legacy.configurationLimits.status,'unknown');
  assert.equal(legacy.configurationLimits.structureCount.observed,null);
  assert.equal(legacy.configurationLimits.structureCount.knownLowerBound,null);
  assert.equal(legacy.configurationLimits.templateCount.observed,null);
});

test('observes single registered slots and reports a known oversize field without changing write coverage',t=>{
  const configuration=inspect(native({outerLength:2}));
  const limits=configuration.configurationLimits;
  assert.equal(limits.status,'within-limit');
  assert.deepEqual(limits.outerLength.observations.map(row=>row.observed),[2]);
  assert.deepEqual(limits.structuresPerTemplate.observations.map(row=>row.observed),[1]);
  assert.deepEqual(limits.membersPerStructure.observations.map(row=>row.observed),[1]);
  assert.equal(inspect(native({outerLength:200})).configurationLimits.outerLength.status,'within-limit');
  const oversized=native({outerLength:201});
  const read=inspect(oversized);
  assert.equal(read.configurationLimits.status,'exceeds-limit');
  assert.equal(read.configurationLimits.outerLength.status,'exceeds-limit');
  assert.deepEqual(read.configurationLimits.outerLength.observations.map(row=>row.observed),[201]);
  assert.equal(read.templates[0].entries,null);
  assert.equal(inspect(native({outerLength:201,boundTemplate:false})).configurationLimits.outerLength.status,'unknown');

  const workspace=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'miliastra-config-limits-')));
  t.after(()=>{assert.equal(path.dirname(workspace),fs.realpathSync(os.tmpdir()));fs.rmSync(workspace,{recursive:true,force:true});});
  const mapPath=path.join(workspace,'oversized.gil');
  fs.writeFileSync(mapPath,oversized);
  const validated=validateSaveConfig({mapPath,expected:{template:{name:'TestTemplate'}}});
  assert.equal(validated.status,'verified');
  assert.deepEqual(validated.configurationLimits,inspectSaveConfig({mapPath}).configurationLimits);
  assert.match(read.evidence.fileSha256,hashPattern);
  assert.throws(()=>applySaveConfig({mapPath,testCopyConfirmed:true,mapping:{sourceSha256:read.evidence.fileSha256,levelIdentity:read.mapId},
    template:{templateId:1073741825,enabled:false}},workspace),{code:'SAVE_CONFIG_LAYOUT_UNSUPPORTED'});
});

test('counts ordinary and native identities together and preserves proven overage next to unreadable records',()=>{
  const build=(ordinary,extras=[])=>mutate(native(),root=>{
    const library=one(root,10);
    const structures=Array.from({length:ordinary},(_,i)=>msg(6,msg(1,number(1,1100000000+i)),msg(2,number(1,1100000000+i))));
    return replace(root,10,2,Buffer.concat([...raw(library),...structures,...extras]));
  });
  const at=inspect(build(998)).configurationLimits;
  assert.equal(at.structureCount.observed,999);
  assert.equal(at.structureCount.status,'within-limit');
  assert.equal(at.membersPerStructure.status,'unknown');
  const over=inspect(build(999,[msg(6,string(99,'unknown record'))])).configurationLimits;
  assert.equal(over.structureCount.observed,null);
  assert.equal(over.structureCount.knownLowerBound,1000);
  assert.equal(over.structureCount.status,'exceeds-limit');
  assert.equal(over.status,'exceeds-limit');
});

test('keeps missing containers, malformed definitions, and duplicate slot identities unknown',()=>{
  const missing=inspect(mutate(native(),root=>Buffer.concat(fields(root).filter(row=>![10,31].includes(row.id)).map(row=>row.raw))));
  for(const count of [missing.configurationLimits.structureCount,missing.configurationLimits.templateCount]){
    assert.deepEqual({status:count.status,observed:count.observed,knownLowerBound:count.knownLowerBound},
      {status:'unknown',observed:null,knownLowerBound:null});
  }
  const malformed=inspect(native({unknownKind:true})).configurationLimits;
  assert.equal(malformed.structureCount.status,'unknown');
  assert.equal(malformed.structureCount.observed,null);
  const duplicateSlot=inspect(mutate(native({outerLength:201}),root=>{
    const library=one(root,31),record=one(library,1),body=one(record,2);
    const repeated=Buffer.concat([body,field(2,2,one(body,2))]);
    return replace(root,31,2,replace(library,1,2,replace(record,2,2,repeated)));
  })).configurationLimits;
  assert.equal(duplicateSlot.outerLength.status,'unknown');
  assert.deepEqual(duplicateSlot.outerLength.observations,[]);
  assert.equal(duplicateSlot.structuresPerTemplate.observations[0].observed,null);
});

test('keeps missing-f10 validation and write rejection while allowing a partial read',t=>{
  const base=fs.readFileSync(new URL('./fixtures/editor-2026-11-18-terrain-sample.gil',import.meta.url));
  const missing=mutate(base,root=>Buffer.concat(fields(root).filter(row=>row.id!==10).map(row=>row.raw)));
  const workspace=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'miliastra-config-limits-')));
  t.after(()=>{assert.equal(path.dirname(workspace),fs.realpathSync(os.tmpdir()));fs.rmSync(workspace,{recursive:true,force:true});});
  const mapPath=path.join(workspace,'missing-f10.gil');
  fs.writeFileSync(mapPath,missing);
  const read=inspectSaveConfig({mapPath});
  assert.equal(read.configurationLimits.structureCount.status,'unknown');
  assert.equal(read.configurationLimits.templateCount.observed,0);
  assert.throws(()=>validateSaveConfig({mapPath,expected:{template:null}}),{code:'INVALID_GIL'});
  assert.throws(()=>applySaveConfig({mapPath,testCopyConfirmed:true,mapping:{sourceSha256:read.evidence.fileSha256,levelIdentity:read.mapId},
    template:{templateId:1073741825,enabled:false}},workspace),{code:'INVALID_GIL'});
  assert.deepEqual(fs.readdirSync(workspace),['missing-f10.gil']);
});

test('counts decoded registered template identities across the template-count boundary',()=>{
  const templates=n=>mutate(native(),root=>{
    const template=one(one(root,31),1);
    const rows=Array.from({length:n},(_,i)=>field(1,2,replace(template,1,0,1073741825+i)));
    const registrations=rows.map((_,i)=>msg(5,number(1,4400),number(2,1073741825+i)));
    const library=fields(one(root,6)).map(row=>one(row.data,1,0)===31n
      ? field(1,2,replace(row.data,3,2,Buffer.concat(registrations))) : row.raw);
    return replace(replace(root,31,2,Buffer.concat(rows)),6,2,Buffer.concat(library));
  });
  assert.equal(inspect(templates(10)).configurationLimits.templateCount.status,'within-limit');
  const over=inspect(templates(11)).configurationLimits;
  assert.equal(over.templateCount.observed,11);
  assert.equal(over.templateCount.status,'exceeds-limit');
});

test('counts mirrored native members and leaves unfamiliar multi-slot layout counts unresolved',()=>{
  const members=count=>mutate(native(),root=>{
    const library=one(root,10),structure=one(library,6);
    const expanded=id=>{
      const mirror=one(structure,id),sample=one(mirror,3);
      const generated=Array.from({length:count},(_,index)=>{
        const name=Buffer.from(`member_${index}`);
        return field(3,2,replace(replace(replace(sample,5,2,name),501,2,name),503,0,index+1));
      });
      return Buffer.concat([...fields(mirror).filter(row=>row.id!==3).map(row=>row.raw),...generated]);
    };
    const candidate=replace(replace(replace(structure,1,2,expanded(1)),2,2,expanded(2)),4,0,count);
    return replace(root,10,2,replace(library,6,2,candidate));
  });
  assert.equal(inspect(members(50)).configurationLimits.membersPerStructure.status,'within-limit');
  const over=inspect(members(51)).configurationLimits;
  assert.equal(over.membersPerStructure.status,'exceeds-limit');
  assert.deepEqual(over.membersPerStructure.observations.map(row=>row.observed),[51]);
  const multislot=length=>mutate(native({outerLength:length}),root=>{
    const templates=one(root,31),template=one(templates,1),body=one(template,2);
    const extra=msg(2,number(1,2),msg(2),number(3,201),string(4,'2_chip_2'));
    return replace(root,31,2,replace(templates,1,2,replace(template,2,2,Buffer.concat([body,extra]))));
  });
  const unknown=inspect(multislot(2)).configurationLimits;
  assert.equal(unknown.structuresPerTemplate.status,'unknown');
  assert.equal(unknown.structuresPerTemplate.observations[0].observed,null);
  assert.equal(unknown.outerLength.status,'unknown');
  const partial=inspect(multislot(201)).configurationLimits;
  assert.equal(partial.outerLength.status,'exceeds-limit');
  assert.equal(partial.structuresPerTemplate.status,'unknown');
});
