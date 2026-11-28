import assert from 'node:assert/strict';
import test from 'node:test';
import {container,field,fields,one,replace,wrap} from '../src/scene/wire.mjs';
import {inspectSaveConfigBytes} from '../src/scene/save-config.mjs';
import {saveCapacityProfileSha256} from '../src/scene/save-capacity.mjs';
import {nativeSaveConfigFixture} from './fixtures/native-save-config.mjs';

const unknown={status:'unknown',documentedLimit:10000,observedUsage:null,unit:null};
const testSave=opts=>nativeSaveConfigFixture({editorVersion:'CNRELWin7.2.0',readableTemplate:true,
  integerStructure:true,boundTemplate:true,...opts});
const digest=payload=>saveCapacityProfileSha256(fields(payload));
const append=(body,part)=>Buffer.concat([body,part]);

test('capacity projection retains all save bytes and native registrations while ignoring ordinary graphs',()=>{
  const root=container(testSave()), profile=digest(root);
  assert.match(profile,/^[0-9a-f]{64}$/);
  const graphs=one(root,10), library=one(root,6), save=one(root,31), unknownField=field(901,0,1);
  const template=one(save,1), record=one(template,2), slot=one(record,2);
  const alteredSlot=replace(save,1,2,replace(template,2,2,replace(record,2,2,replace(slot,3,0,3))));
  const tab=fields(library).find(part=>part.id===1&&one(part.data,1,0)===31n);
  const changedTab=field(1,2,append(tab.data,unknownField));
  for(const altered of [
    replace(root,31,2,alteredSlot),
    replace(root,31,2,append(save,unknownField)),
    replace(root,10,2,append(graphs,unknownField)),
    replace(root,10,2,Buffer.concat(fields(graphs).filter(part=>part.id!==2).map(part=>part.raw))),
    replace(root,6,2,Buffer.concat(fields(library).map(part=>part.raw.equals(tab.raw)?changedTab:part.raw))),
  ])assert.notEqual(digest(altered),profile);
  assert.equal(digest(replace(root,10,2,append(graphs,field(1,2,Buffer.alloc(0))))),profile);
  assert.equal(digest(replace(root,10,2,append(graphs,field(1,0,1)))),null);
  assert.equal(digest(append(root,unknownField)),profile);
  assert.equal(digest(replace(root,6,2,append(library,unknownField))),null);
  assert.notEqual(digest(replace(root,6,2,append(library,field(1,2,field(1,0,900))))),profile);
  assert.equal(digest(replace(root,6,2,append(library,tab.raw))),null);
  assert.equal(digest(replace(root,6,2,Buffer.concat(fields(library).filter(part=>!part.raw.equals(tab.raw)).map(part=>part.raw)))),null);
  for(const required of [6,10,31]){
    assert.equal(digest(Buffer.concat(fields(root).filter(part=>part.id!==required).map(part=>part.raw))),null);
    assert.equal(digest(append(root,field(required,2,Buffer.alloc(0)))),null);
  }
});

test('unmeasured lookalikes report no usage, regardless of declared outer length',()=>{
  for(const opts of [{},{templateEnabled:false},{outerLength:2},{outerLength:3},
    {boundTemplate:false},{readableTemplate:false},{integerStructure:false},{editorVersion:'CNRELWin7.1.0'}]){
    const bytes=testSave(opts);
    assert.deepEqual(inspectSaveConfigBytes('synthetic.gil',bytes).capacity,unknown);
  }
  const seed=testSave(), otherSchema=wrap(seed,container(seed));
  otherSchema.writeUInt32BE(2,4);
  assert.deepEqual(inspectSaveConfigBytes('synthetic.gil',otherSchema).capacity,unknown);
});
