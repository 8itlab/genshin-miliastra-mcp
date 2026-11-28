import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {inspectSaveConfig,validateSaveConfig} from '../src/scene/save-config.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const trainingMap=fileURLToPath(new URL('../knowledge/samples/gil/mhg6ak9g62oy_字典与结构体.gil',import.meta.url));
const expectedRow={name:'TestRow',structId:1077936131,fields:[
  {name:'schema',type:'整数',default:7},{name:'flag',type:'布尔值',default:true},
  {name:'label',type:'字符串',default:'EXP-é-千'},{name:'samples',type:'整数列表',default:[0,22]},
]};
function fixture(t,options) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'miliastra-native-save-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const mapPath=path.join(dir,'input.gil');
  const bytes=nativeSaveConfigFixture(options);
  fs.writeFileSync(mapPath,bytes);
  return {mapPath,bytes};
}

test('an official teaching GIL with a basic structure has no native structures or templates',()=>{
  const result=inspectSaveConfig({mapPath:trainingMap});
  assert.equal(result.evidence.fileSha256,'370f5c3c0d57f363f9172c420981c85976e1ad2b1c7abe596b65a5b0ff3b84e5');
  assert.deepEqual(result.structures,[]);
  assert.equal(result.structureStatus,'observed');
  assert.equal(result.templateStatus,'absent');
  const check=validateSaveConfig({mapPath:trainingMap,expected:{structures:[],template:null}});
  assert.equal(check.status,'verified');
  assert.equal(check.capacity.status,'unknown');
});

test('native structure readback exposes the wire ID, exact node references and decoded defaults',t=>{
  const {mapPath,bytes}=fixture(t);
  const result=inspectSaveConfig({mapPath});
  assert.equal(result.mapId,'1073742001');
  assert.equal(result.evidence.fileSha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(result.structures[0].structId,1077936131);
  assert.equal(result.structures[0].internalId,13);
  assert.deepEqual(result.structures[0].fields.map(({name,type,default:value})=>({name,type,default:value})),expectedRow.fields);
  assert.equal(result.structures[0].fields[3].encodedDefaultLength,2);
  assert.deepEqual(result.structures[0].nodeReferences,{assemble:[1610613000],split:[1610613001],modify:[1610613002]});
  assert.equal(result.structures[0].libraryRegistered,true);
  assert.equal(validateSaveConfig({mapPath,expected:{structures:[expectedRow]}}).status,'verified');
  assert.equal(validateSaveConfig({mapPath,expected:{structures:[{...expectedRow,structId:1}]}}).status,'mismatch');
  const reordered={...expectedRow,fields:[...expectedRow.fields].reverse()};
  assert.equal(validateSaveConfig({mapPath,expected:{structures:[reordered]}}).status,'mismatch');
  assert.deepEqual(fs.readFileSync(mapPath),bytes);
});

test('opaque templates, inner lengths, and platform evidence never match by assumption',t=>{
  const {mapPath}=fixture(t,{opaqueTemplate:true});
  const result=inspectSaveConfig({mapPath});
  assert.equal(result.templateStatus,'unknown');
  assert.equal(result.evidence.templateRecordCount,1);
  assert.deepEqual(result.templates,[]);
  assert.equal(result.evidence.persistence,'unknown');
  const template={name:'Experiment',enabled:true,entries:[{structure:'TestRow',outerLength:1}]};
  assert.equal(validateSaveConfig({mapPath,expected:{template}}).status,'unknown');
  assert.equal(validateSaveConfig({mapPath,expected:{template:null}}).status,'mismatch');
  const row={...expectedRow,fields:expectedRow.fields.map(f=>f.name==='samples'?{...f,innerLength:2}:f)};
  assert.equal(validateSaveConfig({mapPath,expected:{structures:[row]}}).status,'unknown');
});

test('conflicting mirror records, duplicate IDs and unknown kinds never validate',t=>{
  for(const options of [{inconsistent:true},{duplicate:true},{unknownKind:true},{invalidMemberCount:true}]){
    const {mapPath}=fixture(t,options);
    assert.equal(inspectSaveConfig({mapPath}).structureStatus,'unknown');
    assert.equal(validateSaveConfig({mapPath,expected:{structures:[expectedRow]}}).status,'unknown');
  }
});

test('missing library registrations and missing, wrong or unparseable node references leave a structure unverified',t=>{
  const checks=[
    [{registration:false},'libraryRegistered','mismatch'],
    [{nodes:false},'nodeReferences.assemble','mismatch'],
    [{wrongPin:true},'nodeReferences.modify','mismatch'],
    [{nodes:false,unsupportedNode:true},'nodeReferences.assemble','unknown'],
  ];
  for(const [options,property,status] of checks){
    const {mapPath}=fixture(t,options);
    const result=validateSaveConfig({mapPath,expected:{structures:[expectedRow]}});
    assert.equal(result.status,status);
    assert.equal(result.checks.find(c=>c.path===`structures.TestRow.${property}`).status,status);
  }
});

test('declaration limits, conflicting field names and invalid GILs fail explicitly',t=>{
  const {mapPath,bytes}=fixture(t);
  const template={name:'Experiment',enabled:true,entries:[{structure:'TestRow',outerLength:201}]};
  const expectations=[
    {},{template}, {template:{...template,entries:[{structure:'TestRow',outerLength:1},{structure:'TestRow',outerLength:2}]}},
    {structures:[{...expectedRow,fields:[{name:'a',type:'实体',default:0}]}]},
    {structures:[{...expectedRow,fields:[{name:'a',type:'整数',default:true}]}]},
    {structures:[{...expectedRow,fields:[{name:'a',type:'整数列表',default:[1,2],innerLength:1}]}]},
    {structures:[{...expectedRow,fields:[{name:'a',type:'整数',default:1},{name:'a',type:'整数',default:2}]}]},
    {structures:[{...expectedRow,fields:Array.from({length:51},(_,i)=>({name:`f${i}`,type:'整数',default:0}))}]},
  ];
  for(const expected of expectations){
    assert.throws(()=>validateSaveConfig({mapPath,expected}),{code:'INVALID_SAVE_CONFIG'});
  }
  assert.deepEqual(fs.readFileSync(mapPath),bytes);
  const wrongKind=Buffer.from(bytes);wrongKind.writeUInt32BE(3,12);
  fs.writeFileSync(mapPath,wrongKind);
  assert.throws(()=>inspectSaveConfig({mapPath}),{code:'INVALID_GIL'});
});
