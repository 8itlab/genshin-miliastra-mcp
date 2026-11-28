import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {inspectSaveConfig,validateSaveConfig} from '../src/scene/save-config.mjs';
import {container,field,fields,replace,wrap} from '../src/scene/wire.mjs';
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
  const domains=fields(container(fs.readFileSync(trainingMap))).filter(f=>f.id===31);
  assert.deepEqual(result.evidence.saveLibrary,{status:domains.length?'observed':'absent',sections:domains.map(domain=>({
    wireType:2,wireSha256:createHash('sha256').update(domain.raw).digest('hex'),fields:[],templateRecords:[],
  }))});
  const check=validateSaveConfig({mapPath:trainingMap,expected:{structures:[],template:null}});
  assert.equal(check.status,'verified');
  assert.equal(check.capacity.status,'unknown');
});

test('opaque template records expose wire shapes and fingerprints for export comparisons',t=>{
  const {mapPath,bytes}=fixture(t,{opaqueTemplate:true});
  const root=container(bytes),section=fields(root).find(f=>f.id===31);
  const [record]=fields(section.data);
  const digest=raw=>createHash('sha256').update(raw).digest('hex');
  const before=inspectSaveConfig({mapPath});
  assert.deepEqual(before.evidence.saveLibrary,{status:'observed',sections:[{
    wireType:2,wireSha256:digest(section.raw),
    fields:[{number:1,wireType:2,count:1},{number:3,wireType:2,count:1}],
    templateRecords:[{wireSha256:digest(record.raw),fields:[{number:90,wireType:2,count:1}]}],
  }]});
  const change=replace(section.data,1,2,field(90,2,Buffer.from('a single delta in another export')));
  const changed=wrap(bytes,replace(root,31,2,change));
  fs.writeFileSync(mapPath,changed);
  const after=inspectSaveConfig({mapPath});
  const beforeSection=before.evidence.saveLibrary.sections[0],afterSection=after.evidence.saveLibrary.sections[0];
  assert.deepEqual(afterSection.fields,beforeSection.fields);
  assert.deepEqual(afterSection.templateRecords[0].fields,beforeSection.templateRecords[0].fields);
  assert.notEqual(afterSection.templateRecords[0].wireSha256,beforeSection.templateRecords[0].wireSha256);
  assert.equal(after.templateStatus,'unknown');
  assert.deepEqual(after.templates,[]);
  assert.equal(after.enabledTemplateId,null);
  assert.ok(!JSON.stringify(after).includes('a single delta'));
  assert.deepEqual(fs.readFileSync(mapPath),changed);
});

test('an unreadable save-library section leaves independent structure evidence usable',t=>{
  const {mapPath,bytes}=fixture(t);
  const altered=wrap(bytes,replace(container(bytes),31,2,Buffer.from([0])));
  fs.writeFileSync(mapPath,altered);
  const result=validateSaveConfig({mapPath,expected:{structures:[expectedRow],template:null}});
  assert.equal(result.structureStatus,'observed');
  assert.equal(result.templateStatus,'unknown');
  assert.equal(result.evidence.templateRecordCount,null);
  assert.equal(result.evidence.saveLibrary.status,'unknown');
  assert.equal(result.evidence.saveLibrary.sections[0].fields,null);
  assert.equal(result.evidence.saveLibrary.sections[0].templateRecords,null);
  assert.equal(result.checks.find(c=>c.path==='structures.TestRow.fields.schema.default').status,'verified');
  assert.equal(result.checks.find(c=>c.path==='template').status,'unknown');
  assert.ok(result.issues.some(issue=>issue.code==='UNSUPPORTED_SAVE_LIBRARY_LAYOUT'));
  assert.deepEqual(fs.readFileSync(mapPath),altered);
});

test('validation checks dynamic structure and member IDs when supplied',t=>{
  const {mapPath,bytes}=fixture(t);
  const row={...expectedRow,internalId:13,fields:expectedRow.fields.map((member,i)=>({...member,memberId:i+1}))};
  const checked=expected=>validateSaveConfig({mapPath,expected:{structures:[expected]}});
  assert.equal(checked(row).status,'verified');
  assert.equal(checked({...row,internalId:14}).checks.find(c=>c.path==='structures.TestRow.internalId').status,'mismatch');
  const changed={...row,fields:row.fields.map((member,i)=>i?member:{...member,memberId:8})};
  assert.equal(checked(changed).checks.find(c=>c.path==='structures.TestRow.fields.schema.memberId').status,'mismatch');
  const duplicate={...row,fields:row.fields.map((member,i)=>i?member:{...member,memberId:2})};
  assert.throws(()=>checked(duplicate),{code:'INVALID_SAVE_CONFIG'});
  assert.throws(()=>checked({...row,internalId:0}),{code:'INVALID_SAVE_CONFIG'});
  assert.deepEqual(fs.readFileSync(mapPath),bytes);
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

test('template identity and 4400 registration are readable while the switch and slots stay unknown',t=>{
  const {mapPath,bytes}=fixture(t,{readableTemplate:true});
  const result=inspectSaveConfig({mapPath});
  const template={templateId:1073741825,name:'TestTemplate'};
  assert.equal(result.templateStatus,'observed');
  assert.deepEqual(result.templates,[{...template,libraryRegistered:true,enabled:null,entries:null}]);
  assert.equal(result.enabledTemplateId,null);
  assert.equal(result.capacity.observedUsage,null);
  assert.equal(validateSaveConfig({mapPath,expected:{template}}).status,'verified');
  assert.equal(validateSaveConfig({mapPath,expected:{template:{...template,name:'Other'}}}).status,'mismatch');
  assert.equal(validateSaveConfig({mapPath,expected:{template:{...template,enabled:true,entries:[]}}}).status,'unknown');
  assert.deepEqual(fs.readFileSync(mapPath),bytes);
});

test('an opaque record keeps independently readable template identities visible',t=>{
  const {mapPath}=fixture(t,{readableTemplate:true,opaqueTemplate:true});
  const result=inspectSaveConfig({mapPath});
  assert.equal(result.templateStatus,'unknown');
  assert.equal(result.evidence.templateRecordCount,2);
  assert.equal(result.templates[0].name,'TestTemplate');
  assert.ok(result.issues.some(issue=>issue.code==='UNSUPPORTED_SAVE_TEMPLATE_RECORD'));
  assert.equal(validateSaveConfig({mapPath,expected:{template:{name:'TestTemplate'}}}).status,'unknown');
});

test('a readable template with no 4400 library registration fails validation',t=>{
  const {mapPath}=fixture(t,{readableTemplate:true,templateRegistered:false});
  const result=validateSaveConfig({mapPath,expected:{template:{name:'TestTemplate'}}});
  assert.equal(result.templateStatus,'observed');
  assert.equal(result.templates[0].libraryRegistered,false);
  assert.equal(result.checks.find(c=>c.path==='template.libraryRegistered').status,'mismatch');
});

test('a 4400 registration prevents validating template absence when the template section is empty',t=>{
  const {mapPath,bytes}=fixture(t,{readableTemplate:true});
  const altered=wrap(bytes,replace(container(bytes),31,2,Buffer.alloc(0)));
  fs.writeFileSync(mapPath,altered);
  const result=validateSaveConfig({mapPath,expected:{template:null}});
  assert.equal(result.templateStatus,'unknown');
  assert.equal(result.evidence.templateRecordCount,0);
  assert.equal(result.checks.find(c=>c.path==='template').status,'unknown');
  assert.ok(result.issues.some(issue=>issue.code==='ORPHAN_SAVE_TEMPLATE_REGISTRATION'));
  assert.deepEqual(fs.readFileSync(mapPath),altered);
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
