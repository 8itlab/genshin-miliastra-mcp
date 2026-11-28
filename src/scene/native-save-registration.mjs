import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {fail,sha} from '../adapter.mjs';
import {inspectSaveConfigBytes} from './save-config.mjs';
import {publishVerifiedSaveCopy} from './save-copy.mjs';
import {container,field,fields,one,replace,varint,wrap} from './wire.mjs';

const prefix='NATIVE_SAVE_REGISTRATION';
const editorVersion='CNRELWin7.2.0';
const source=z.object({mapPath:z.string().min(1),sourceSha256:z.string().regex(/^[0-9a-f]{64}$/),
  levelIdentity:z.string().regex(/^[1-9]\d*$/)}).strict();
const id=z.number().int().min(1).max(0xffffffff);
export const copyNativeSaveRegistrationSchema=z.object({
  target:source,donor:source.extend({templateId:id,structId:id}),testCopyConfirmed:z.literal(true),
  outputName:z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
}).strict();

const roleContext=new Map([[20000,[104,105,106]],[20001,[104,105]],[20002,[104,105]],[20007,[104,105]]]);
const roleName={104:'assemble',105:'split',106:'modify'};
const changedRootFields=[6,10,31];
const transplantedGraphFields=[2,6];
const byId=(parts,id)=>parts.filter(part=>part.id===id);
const raw=parts=>parts.map(part=>part.raw);
const layout=parts=>parts.map(({id,wire})=>`${id}:${wire}`).join(' ');
const joinRecords=parts=>Buffer.concat(raw(parts));

function requireKnown(condition,message) {
  if(!condition)fail(`${prefix}_LAYOUT_UNSUPPORTED`,message);
}

function readPinnedBytes(file,expectedSha256,side) {
  if(path.extname(file).toLowerCase()!=='.gil')fail('INVALID_MAP_PATH','Expected a .gil level file.',{side,mapPath:file});
  let bytes;
  try {
    if(!fs.statSync(file).isFile())fail('INVALID_MAP_PATH','Expected a regular GIL file.',{side,mapPath:file});
    bytes=fs.readFileSync(file);
  } catch(error) {
    if(error.details)throw error;
    fail(error.code==='ENOENT'?'SAVE_NOT_FOUND':'INVALID_MAP_PATH','Could not read the GIL file.',{side,mapPath:file});
  }
  const sourceSha256=sha(bytes);
  if(sourceSha256!==expectedSha256)fail(`${prefix}_SOURCE_CHANGED`,'The GIL revision does not match its receipt.',{side,sourceSha256});
  return bytes;
}

function readPinnedLevel(receipt,side) {
  const file=path.resolve(receipt.mapPath),bytes=readPinnedBytes(file,receipt.sourceSha256,side);
  let config;
  try {config=inspectSaveConfigBytes(file,bytes);}
  catch(error) {fail('INVALID_GIL','Cannot read the native configuration.',{side,reason:error.message});}
  if(config.mapId!==receipt.levelIdentity)fail(`${prefix}_LEVEL_MISMATCH`,'The embedded level does not match its receipt.',{side,levelIdentity:config.mapId});
  requireKnown(config.editorVersion===editorVersion,`The ${side} must use the observed ${editorVersion} layout.`);
  return {bytes,root:container(bytes),config};
}

function checkDonorBinding(config,{templateId,structId}) {
  const [template]=config.templates,[structure]=config.structures;
  const member=structure?.fields[0];
  if(config.issues.length||config.templateStatus!=='observed'||config.structureStatus!=='observed'||
      config.templates.length!==1||config.structures.length!==1||config.enabledTemplateId!==templateId||
      template.templateId!==templateId||template.libraryRegistered!==true||template.enabled!==true||
      template.entries?.length!==1||template.entries[0].structId!==structId||
      structure.structId!==structId||structure.libraryRegistered!==true||structure.nodeReferenceStatus!=='observed'||
      structure.fields.length!==1||member.typeId!==3||member.defaultStatus!=='observed'||member.default!==0) {
    fail(`${prefix}_DONOR_UNSUPPORTED`,'The donor must have the declared enabled template with one registered slot and a zero-default integer structure.',{templateId,structId});
  }
  return {template,structure};
}

function checkDefinitionRoles(definitions,structure) {
  const contexts=new Set(),nodeIds=new Set(),pinSerials=new Set();
  for(const {data} of definitions) {
    const definition=one(data,1),parts=fields(definition),heads=one(definition,4),links=one(definition,107);
    const authority=one(heads,1),alternate=one(heads,2);
    const graphType=Number(one(authority,2,0)),nodeId=one(authority,5,0);
    const [opcode,link]=fields(links),role=link?.id;
    const key=`${graphType}/${role}`;
    requireKnown(layout(fields(data))==='1:2'&&layout(fields(heads))==='1:2 2:2 4:2'&&one(heads,4).length===0&&
      layout(fields(authority))==='1:0 2:0 3:0 5:0'&&layout(fields(alternate))==='1:0 2:0 3:0 5:0'&&
      one(authority,1,0)===10001n&&one(authority,3,0)===22001n&&nodeId>0n&&nodeId<=0xffffffffn&&
      roleContext.get(graphType)?.includes(role)&&layout(fields(links))===`1:0 ${role}:2`&&
      opcode.value===BigInt(899+role)&&layout(fields(link.data))==='1:0'&&one(link.data,1,0)===BigInt(structure.structId)&&
      !contexts.has(key)&&!nodeIds.has(nodeId)&&
      isDeepStrictEqual(structure.nodeReferencesByGraphType[graphType]?.[roleName[role]],[Number(nodeId)]),
    'Unrecognized, duplicate or unlinked native role definition.');
    requireKnown(graphType===20000?alternate.equals(authority):
      one(alternate,1,0)===10001n&&one(alternate,2,0)===BigInt(graphType)&&one(alternate,3,0)===22000n&&
      one(alternate,5,0)===(role===104?1060n:1061n),'Unrecognized alternate node role.');
    const expectedLayout=role===106?'4:2 100:2 101:2 102:2 102:2 102:2 102:2 107:2 200:2 203:0 204:0'
      :'4:2 102:2 103:2 107:2 200:2 203:0 204:0';
    requireKnown(layout(parts)===expectedLayout&&one(definition,203,0)===(role===106?1n:5n)&&
      one(definition,204,0)===(role===106?3n:4n),'Unrecognized native role pins or attributes.');
    contexts.add(key);
    nodeIds.add(nodeId);
    for(const pin of parts.filter(p=>p.id>=100&&p.id<=106)) {
      const serial=one(pin.data,8,0);
      requireKnown(serial>0n&&serial<=0xffffffffn&&!pinSerials.has(serial),'Conflicting native role pin serial.');
      pinSerials.add(serial);
    }
  }
  requireKnown(contexts.size===9&&pinSerials.size===22,'Expected the nine observed native roles and their pins.');
  return [...nodeIds];
}

function findNativeTab(library,kind) {
  const tabs=library.filter(p=>p.id===1&&p.wire===2&&fields(p.data).some(f=>f.id===1&&f.wire===0&&f.value===kind));
  requireKnown(tabs.length===1,`Expected one native library tab of kind ${kind}.`);
  const [tab]=tabs,payload=fields(one(tab.data,3));
  requireKnown(layout(fields(tab.data))==='1:0 2:2 3:2'&&!byId(fields(one(tab.data,2)),4).length,
    `Unrecognized native library tab layout for kind ${kind}.`);
  return {tab,payload,leaves:byId(payload,5)};
}

function copyLibraryRows(targetLibrary,donorLibrary,targets) {
  const original=fields(targetLibrary),witness=fields(donorLibrary),replacements=new Map(),copied=[];
  for(const [kind,code,id] of targets) {
    const target=findNativeTab(original,kind),donor=findNativeTab(witness,kind);
    if(target.leaves.length)fail(`${prefix}_TARGET_OCCUPIED`,'A target native library tab already contains registrations.',{tabKind:Number(kind)});
    requireKnown(donor.leaves.length===1,'Expected one donor row in each native library tab.');
    const [row]=donor.leaves;
    requireKnown(row.wire===2&&layout(fields(row.data))==='1:0 2:0'&&one(row.data,1,0)===code&&one(row.data,2,0)===BigInt(id),
      'Unrecognized native library row or ID.');
    if(targetLibrary.includes(row.raw))fail(`${prefix}_TARGET_OCCUPIED`,'The target already contains a donor native library row.');
    const scaffold=joinRecords(donor.payload.filter(part=>part.id!==5));
    requireKnown(replace(donor.tab.data,3,2,scaffold).equals(target.tab.data),'Target and donor native library scaffolds differ.');
    replacements.set(target.tab,field(1,2,replace(target.tab.data,3,2,Buffer.concat([...raw(target.payload),row.raw]))));
    copied.push(row);
  }
  return {library:Buffer.concat(original.map(part=>replacements.get(part)??part.raw)),copied};
}

function planCopy(target,donor,binding) {
  const targetGraph=fields(one(target.root,10)),donorGraph=fields(one(donor.root,10));
  if(target.config.structures.length||target.config.templates.length||one(target.root,31).length||
      targetGraph.some(p=>[2,5,6].includes(p.id))) {
    fail(`${prefix}_TARGET_OCCUPIED`,'The target must have empty native templates, structures, custom definitions and signal registries.');
  }
  requireKnown(!target.config.issues.length&&target.config.structureStatus==='observed'&&target.config.templateStatus==='absent',
    'The target native registries could not be verified empty.');
  const {template,structure}=checkDonorBinding(donor.config,binding);
  const saveRows=fields(one(donor.root,31)),structures=byId(donorGraph,6),definitions=byId(donorGraph,2);
  requireKnown(layout(saveRows)==='1:2'&&structures.length===1&&structures[0].wire===2&&definitions.length===9&&
    definitions.every(p=>p.wire===2),'Unexpected records in the native donor libraries.');
  const [structureRecord]=structures;
  requireKnown(layout(fields(structureRecord.data))==='1:2 2:2 3:0 4:0 5:0'&&
    one(structureRecord.data,1).equals(one(structureRecord.data,2))&&one(structureRecord.data,5,0)===1n,
  'Unrecognized native structure mirrors.');
  const roleIds=checkDefinitionRoles(definitions,structure);
  const identifiers=new Set([BigInt(structure.structId),...roleIds]);
  const encodedIdentifiers=[...identifiers].map(varint);
  const containsIdentifier=part=>part.wire===0?identifiers.has(part.value):
    part.wire===2&&encodedIdentifiers.some(id=>part.data.includes(id));
  if(fields(target.root).some(containsIdentifier))fail(`${prefix}_TARGET_OCCUPIED`,'The target already refers to a donor structure or native role ID.');
  requireKnown(!byId(donorGraph,1).some(containsIdentifier),'Donor graph payload uses the native roles as executables.');
  const {library,copied}=copyLibraryRows(one(target.root,6),one(donor.root,6),
    [[31n,4400n,template.templateId],[33n,4600n,structure.structId]]);
  const donorLevel=varint(donor.config.mapId);
  requireKnown([...saveRows,...structures,...definitions,...copied].every(part=>!part.data.includes(donorLevel)),
    'A donor registration contains the donor level identity.');
  requireKnown(targetGraph.every((p,i)=>i===0||p.id>=targetGraph[i-1].id),'Unrecognized target graph library field order.');
  const graphLibrary=Buffer.concat([
    ...raw(targetGraph.filter(p=>p.id<2)),...raw(definitions),...raw(targetGraph.filter(p=>p.id>2&&p.id<6)),
    structureRecord.raw,...raw(targetGraph.filter(p=>p.id>6)),
  ]);
  const templateLibrary=joinRecords(saveRows);
  const updates=[[6,library],[10,graphLibrary],[31,templateLibrary]];
  const candidate=wrap(target.bytes,updates.reduce((root,[id,data])=>replace(root,id,2,data),target.root));
  return {candidate,updates,template,structure};
}

function rejectOutputAlias(mapPath,inputs) {
  const options={bigint:true,throwIfNoEntry:false};
  const output=fs.statSync(mapPath,options);
  if(!output)return;
  for(const input of inputs) {
    const stat=fs.statSync(input,options);
    if(stat&&output.dev===stat.dev&&output.ino===stat.ino) {
      fail(`${prefix}_OUTPUT_CONFLICT`,'The output path aliases a target or donor input.',{mapPath});
    }
  }
}

export function copyNativeSaveRegistration(args,workspace) {
  const parsed=copyNativeSaveRegistrationSchema.safeParse(args);
  if(!parsed.success)fail('INVALID_NATIVE_SAVE_REGISTRATION','Invalid native save registration arguments.',{issues:parsed.error.issues});
  const {target,donor,outputName}=parsed.data;
  if(target.levelIdentity===donor.levelIdentity)fail(`${prefix}_LEVEL_MISMATCH`,'Use distinct target and donor level identities.');
  const destination=readPinnedLevel(target,'target'),witness=readPinnedLevel(donor,'donor');
  let plan;
  try {plan=planCopy(destination,witness,donor);}
  catch(error) {
    if(error.details)throw error;
    fail(`${prefix}_LAYOUT_UNSUPPORTED`,'Cannot copy the observed native registration layout.',{reason:error.message});
  }
  const {candidate,updates,template,structure}=plan,outputSha256=sha(candidate);
  const result=publishVerifiedSaveCopy({workspace,outputName,bytes:candidate,outputSha256,
    basename:'native-save-registration',errorPrefix:prefix,
    verify(mapPath,staged) {
      rejectOutputAlias(mapPath,[destination.config.mapPath,witness.config.mapPath]);
      const root=container(staged),inputParts=fields(destination.root),outputParts=fields(root);
      const changed=outputParts.filter((part,i)=>!inputParts[i]?.raw.equals(part.raw)).map(part=>part.id);
      const readback=inspectSaveConfigBytes(mapPath,staged);
      if(readback.evidence.fileSha256!==outputSha256||readback.mapId!==destination.config.mapId||
          readback.editorVersion!==editorVersion||readback.issues.length||!isDeepStrictEqual(changed,changedRootFields)||
          layout(outputParts)!==layout(inputParts)||updates.some(([id,data])=>!one(root,id).equals(data))||
          !isDeepStrictEqual(raw(fields(one(root,10)).filter(p=>!transplantedGraphFields.includes(p.id))),raw(fields(one(destination.root,10))))||
          !isDeepStrictEqual(readback.templates,[template])||!isDeepStrictEqual(readback.structures,[structure])) {
        fail(`${prefix}_READBACK_MISMATCH`,'The staged registration copy did not match its inputs.');
      }
      readPinnedBytes(destination.config.mapPath,target.sourceSha256,'target');
      readPinnedBytes(witness.config.mapPath,donor.sourceSha256,'donor');
      return readback;
    },
  });
  return {...result,outputSha256,levelIdentity:result.mapId,template:result.templates[0],changedRootFields:[...changedRootFields],
    target:{...target},donor:{...donor},officialImport:'unknown',persistence:'unknown',
    verification:{status:'static-readback-verified',officialImport:'unknown',persistence:'unknown'}};
}
