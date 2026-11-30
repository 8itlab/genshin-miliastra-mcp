import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {fail,sha} from '../adapter.mjs';
import {container,field,fields,one,replace,wrap} from './wire.mjs';
import {measuredSaveCapacity} from './save-capacity.mjs';
import {publishVerifiedSaveCopy} from './save-copy.mjs';

const types=new Map([
  [2,'GUID'],[3,'整数'],[4,'布尔值'],[5,'浮点数'],[6,'字符串'],[7,'GUID列表'],[8,'整数列表'],
  [9,'布尔值列表'],[10,'浮点数列表'],[11,'字符串列表'],[12,'三维向量'],[15,'三维向量列表'],
  [17,'阵营'],[20,'配置ID'],[21,'元件ID'],[22,'配置ID列表'],[23,'元件ID列表'],[24,'阵营列表'],
]);
const defaultFields=new Map([[2,12],[3,13],[4,14],[5,15],[6,16],[8,18]]);
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const cn72EditorVersion='CNRELWin7.2.0';
const limitsGuides=[
  'https://act.mihoyo.com/ys/ugc/tutorial/detail/mh74ae9fsg8i',
  'https://act.mihoyo.com/ys/ugc/tutorial/detail/mhzcw29qjjma',
];
const firstSlotChip=Buffer.from('1_chip_1');
const observedOuterLengths=[1,2];
const name=z.string().min(1).refine(s=>s.trim()===s&&!s.includes('\0'),'Use a non-blank name without surrounding whitespace or NUL.');
const id=z.number().int().min(1).max(0xffffffff);
const int32=z.number().int().min(-0x80000000).max(0x7fffffff);
const uint32=z.number().int().min(0).max(0xffffffff);
const float32=z.number().finite().refine(value=>Number.isFinite(Math.fround(value)),'Value must fit float32.');
const defaults={GUID:uint32,整数:int32,布尔值:z.boolean(),浮点数:float32,字符串:z.string(),三维向量:z.tuple([float32,float32,float32]),
  阵营:uint32,配置ID:uint32,元件ID:uint32};
const member=z.object({name,memberId:id.optional(),type:z.enum([...types.values()]),default:z.unknown().optional(),innerLength:z.number().int().safe().positive().optional()})
  .strict().superRefine((field,ctx)=>{
    const list=field.type.endsWith('列表'),valueSchema=defaults[list?field.type.slice(0,-2):field.type];
    if(field.default!==undefined&&!(list?z.array(valueSchema):valueSchema).safeParse(field.default).success)
      ctx.addIssue({code:z.ZodIssueCode.custom,path:['default'],message:'Default does not match the field type.'});
    if(field.innerLength!==undefined&&(!list||(Array.isArray(field.default)&&field.default.length>field.innerLength)))
      ctx.addIssue({code:z.ZodIssueCode.custom,path:['innerLength'],message:'Inner length applies to lists and must fit their defaults.'});
  });
function unique(values,key){return new Set(values.map(v=>v[key])).size===values.length;}
function uniqueDeclaredIds(values,key){return unique(values.filter(value=>value[key]!==undefined),key);}
const structure=z.object({name,structId:id.optional(),internalId:id.optional(),fields:z.array(member).max(50)
  .refine(v=>unique(v,'name')&&uniqueDeclaredIds(v,'memberId'),'Duplicate member name or ID.').optional()}).strict();
const template=z.object({name,templateId:id.optional(),enabled:z.boolean().optional(),
  entries:z.array(z.object({structure:name,structId:id.optional(),outerLength:z.number().int().min(1).max(200)}).strict())
    .max(100).refine(v=>unique(v,'structure'),'Duplicate template structure.').optional()}).strict();
const expected=z.object({structures:z.array(structure).max(999).refine(v=>unique(v,'name')&&uniqueDeclaredIds(v,'structId')&&uniqueDeclaredIds(v,'internalId'),
  'Duplicate structure name or ID.').optional(),template:template.nullable().optional()}).strict().refine(v=>v.structures!==undefined||v.template!==undefined,
  'Give structures or a template expectation.');
export const inspectSaveConfigSchema=z.object({mapPath:z.string().min(1)}).strict();
export const validateSaveConfigSchema=inspectSaveConfigSchema.extend({expected});
export const applySaveConfigSchema=inspectSaveConfigSchema.extend({
  testCopyConfirmed:z.literal(true),
  mapping:z.object({sourceSha256:z.string().regex(/^[0-9a-f]{64}$/),levelIdentity:z.string().regex(/^[1-9]\d*$/)}).strict(),
  template:z.object({templateId:id,enabled:z.boolean().optional(),entry:z.object({structId:id,
    outerLength:z.union(observedOuterLengths.map(length=>z.literal(length))).optional()}).strict().optional()})
    .strict().refine(value=>value.enabled!==undefined||value.entry!==undefined,'Give enabled or an entry.'),
  outputName:z.string().regex(/^[A-Za-z0-9_-]{1,60}$/).optional(),
});

function argumentsOf(schema,args){
  const result=schema.safeParse(args);
  if(!result.success)fail('INVALID_SAVE_CONFIG','Invalid native save configuration arguments.',{issues:result.error.issues});
  return result.data;
}
function readMap(mapPath){
  if(path.extname(mapPath).toLowerCase()!=='.gil')fail('INVALID_MAP_PATH','mapPath must point to a .gil–format level.',{mapPath});
  try{
    if(!fs.statSync(mapPath).isFile())fail('INVALID_MAP_PATH','mapPath must point to a regular file.',{mapPath});
    return fs.readFileSync(mapPath);
  }catch(error){
    if(error.code==='INVALID_MAP_PATH')throw error;
    fail(error.code==='ENOENT'?'SAVE_NOT_FOUND':'INVALID_MAP_PATH','Could not read the level file.',{mapPath});
  }
}

function wireFields(parts,id,wire){
  const found=parts.filter(field=>field.id===id);
  if(found.some(field=>field.wire!==wire))throw new Error(`Unexpected wire type in field ${id}.`);
  return found;
}
function optional(parts,id,wire){
  const found=wireFields(parts,id,wire);
  if(found.length>1)throw new Error(`Repeated singular field ${id}.`);
  return wire===0?found[0]?.value:found[0]?.data;
}
function sub(parts,id){
  const data=optional(parts,id,2);
  return data===undefined?[]:fields(data);
}
function number(value,max=0xffffffffn){
  if(value===undefined||value>max)throw new Error('Missing or out-of-range unsigned integer.');
  return Number(value);
}
function signed(value){
  if(value>0xffffffffn&&value<0xffffffff80000000n)throw new Error('Value is outside the int32 wire representation.');
  return Number(BigInt.asIntN(32,value));
}
function text(buffer){return utf8.decode(buffer);}

// The default list payload is packed. Its number of entries is observable independently of the platform's list limit.
function packedInt32(buffer){
  const decoded=[];
  let value=0n,shift=0n;
  for(const byte of buffer){
    if(shift===63n&&byte>1)throw new Error('Invalid packed integer.');
    value|=BigInt(byte&127)<<shift;
    if(byte&128){shift+=7n;continue;}
    decoded.push(signed(value));
    value=0n;
    shift=0n;
  }
  if(shift!==0n)throw new Error('Truncated packed integer.');
  return decoded;
}
function defaultOf(typeId,body){
  const defaultField=defaultFields.get(typeId);
  if(defaultField===undefined)return undefined;
  const data=optional(body,defaultField,2);
  if(data===undefined)return undefined;
  const value=fields(data);
  if(value.some(f=>f.id!==1))return undefined;
  if(typeId===6)return text(optional(value,1,2));
  if(typeId===8)return packedInt32(optional(value,1,2)??Buffer.alloc(0));
  if(typeId===5){
    const float=optional(value,1,5)?.readFloatLE(0)??0;
    return Number.isFinite(float)?float:undefined;
  }
  const n=optional(value,1,0)??0n;
  if(typeId===4)return n<=1n?Boolean(n):undefined;
  return typeId===3?signed(n):number(n);
}
function readMember(record){
  const typeId=number(optional(record,502,0)),name=text(optional(record,501,2)),memberId=number(optional(record,503,0));
  const declaration=sub(record,1),body=sub(record,3);
  if(!name||memberId===0||text(optional(record,5,2))!==name||optional(declaration,1,0)!==BigInt(typeId)||
      (body.length&&(optional(body,1,0)!==BigInt(typeId)||optional(sub(body,2),1,0)!==BigInt(typeId)))){
    throw new Error('Conflicting native struct member descriptors.');
  }
  const defaultValue=defaultOf(typeId,body);
  return {memberId,name,typeId,type:types.get(typeId)??null,defaultStatus:defaultValue===undefined?'unknown':'observed',
    ...(defaultValue===undefined?{}:{default:defaultValue}),
    ...(types.get(typeId)?.endsWith('列表')?{innerLength:null,encodedDefaultLength:Array.isArray(defaultValue)?defaultValue.length:null}:{})};
}
function readStructure(data){
  const record=fields(data),left=sub(record,1),right=sub(record,2);
  const kind=optional(left,2,0)??0n;
  if((optional(right,2,0)??0n)!==kind||![0n,1n,2n].includes(kind))throw new Error('Unknown or inconsistent structure kind.');
  const structId=number(optional(left,1,0));
  if(!structId||optional(right,1,0)!==BigInt(structId))throw new Error('Conflicting structure IDs.');
  if(kind!==2n)return {structId,native:false};
  const snapshot=parts=>({name:text(optional(parts,501,2)),internalId:number(optional(parts,503,0)),
    fields:wireFields(parts,3,2).map(f=>readMember(fields(f.data)))});
  const a=snapshot(left),b=snapshot(right);
  if(!a.name||!a.internalId||!isDeepStrictEqual(a,b)||optional(record,3,0)!==BigInt(a.internalId)||
      (optional(record,4,0)??0n)!==BigInt(a.fields.length)||!unique(a.fields,'name')||!unique(a.fields,'memberId')){
    throw new Error('Conflicting native struct mirror, member count or identity.');
  }
  return {native:true,structId,...a};
}

// The ID must appear both on a role link and on the structure pin. A string or raw varint match anywhere in a graph is insufficient.
const nodeRoles=new Map([['拼装结构体',['assemble',104,103]],['拆分结构体',['split',105,102]],['修改结构体',['modify',106,102]]]);
function readNodeReference(record){
  const definition=sub(fields(record.data),1),label=optional(definition,200,2);
  const roleInfo=label?nodeRoles.get(label.toString('utf8')):undefined;
  if(!roleInfo)return null;
  const [role,link,direction]=roleInfo;
  const target=optional(sub(sub(definition,107),link),1,0);
  const pins=wireFields(definition,direction,2);
  if(!target)throw new Error('Missing structure link on a named structure node.');
  if(!pins.some(pin=>optional(sub(sub(fields(pin.data),4),104),2,0)===target))return null;
  const head=sub(sub(definition,4),1);
  const nodeId=optional(head,5,0),graphType=optional(head,2,0);
  if(!nodeId)throw new Error('Missing node ID on a named structure node.');
  return {role,structId:number(target),nodeId:number(nodeId),graphType:graphType===undefined?null:number(graphType)};
}
function readLibrary(data,tabKind,recordKind,uniqueRecords=false){
  const listed=new Set();
  for(const entry of wireFields(fields(data),1,2)){
    const parts=fields(entry.data);
    if(optional(parts,1,0)!==tabKind)continue;
    const tabs=[sub(parts,3),...wireFields(sub(parts,2),4,2).map(t=>fields(t.data))];
    for(const tab of tabs)for(const item of wireFields(tab,5,2)){
      const row=fields(item.data);
      if(optional(row,1,0)!==recordKind)continue;
      const recordId=number(optional(row,2,0));
      if(uniqueRecords&&listed.has(recordId))throw new Error('Duplicate template library registration.');
      listed.add(recordId);
    }
  }
  return listed;
}

function readRegistration(root,tabKind,recordKind,issueCode,issues,uniqueRecords=false){
  try{
    const library=optional(root,6,2);
    return library===undefined?null:readLibrary(library,tabKind,recordKind,uniqueRecords);
  }catch(error){
    issues.push({code:issueCode,reason:error.message});
    return null;
  }
}

function fieldLayout(parts){
  const counts=new Map();
  for(const {id,wire} of parts){
    const key=`${id}:${wire}`;
    const entry=counts.get(key)??{number:id,wireType:wire,count:0};
    entry.count++;
    counts.set(key,entry);
  }
  return [...counts.values()].sort((a,b)=>a.number-b.number||a.wireType-b.wireType);
}

function tryFields(data){
  if(data===undefined)return null;
  try{return fields(data);}catch{return null;}
}

function linkableIntegerStructure(structure){
  if(!structure||structure.libraryRegistered!==true||structure.nodeReferenceStatus!=='observed'||structure.fields.length!==1)return false;
  const [member]=structure.fields,server=structure.nodeReferencesByGraphType[20000];
  return member.typeId===3&&member.defaultStatus==='observed'&&member.default===0&&server!==undefined&&
    Object.values(server).every(ids=>ids.length===1);
}

function observedTemplateFlag(record,body){
  if(record.some(part=>![1,2].includes(part.id))||body.some(part=>![1,2,501].includes(part.id)))return null;
  const flag=optional(body,1,0);
  return flag===undefined?false:flag===1n?true:null;
}

function readFirstSlot(slot,structures){
  const outerLength=number(optional(slot,3,0));
  if(slot.length!==4||optional(slot,1,0)!==1n||!optional(slot,4,2)?.equals(firstSlotChip)||outerLength<1)return null;
  const ref=fields(optional(slot,2,2));
  if(ref.length===0)return outerLength===1?{outerLength,entries:[]}:null;
  if(ref.length!==2||optional(ref,1,0)!==1n)return null;
  const structId=number(optional(ref,2,0)),structure=structures.get(structId);
  if(!linkableIntegerStructure(structure))return null;
  return {outerLength,entries:[{structure:structure.name,structId,outerLength}]};
}

// Template configuration and writes still require the captured single slot and one of the sampled lengths.
function readTemplateDetails(record,body,structures){
  try{
    const enabled=observedTemplateFlag(record,body);
    if(enabled===null)return null;
    const slot=readFirstSlot(fields(optional(body,2,2)),structures);
    return slot&&observedOuterLengths.includes(slot.outerLength)?{enabled,entries:slot.entries}:null;
  }catch{return null;}
}

// An exact first-chip identity supports a length audit, even if the remaining chips are unreadable.
function inspectLimitSlots(record,structures){
  try{
    const body=sub(record,2);
    if(observedTemplateFlag(record,body)===null)return null;
    const slots=wireFields(body,2,2).map(part=>fields(part.data));
    const first=slots.filter(slot=>optional(slot,1,0)===1n||optional(slot,4,2)?.equals(firstSlotChip));
    if(first.length!==1)return null;
    const observed=readFirstSlot(first[0],structures);
    return observed?{complete:slots.length===1,entries:observed.entries}:null;
  }catch{return null;}
}

function readTemplateIdentity(parts,registered,editorVersion,structures){
  const templateId=number(optional(parts,1,0));
  const body=sub(parts,2),name=text(optional(body,501,2));
  if(!templateId||!name)throw new Error('Missing template ID or name.');
  const libraryRegistered=registered?.has(templateId)??null;
  const details=editorVersion===cn72EditorVersion&&libraryRegistered&&registered.size===1?readTemplateDetails(parts,body,structures):null;
  return {templateId,name,libraryRegistered,...(details??{enabled:null,entries:null})};
}

// Fingerprint wire records for comparing consecutive editor exports without exposing their contents.
function inspectSaveLibrary(root,editorVersion,structures,limitStructures,issues){
  const templates=[];
  const limitSlots=new Map();
  const registered=readRegistration(root,31n,4400n,'UNSUPPORTED_SAVE_TEMPLATE_LIBRARY',issues,true);
  let unreadableRecords=false;
  const saveSections=root.filter(f=>f.id===31);
  const sections=saveSections.map((section,sectionIndex)=>{
    const parts=section.wire===2?tryFields(section.data):null;
    const templateRecords=parts&&parts.filter(f=>f.id===1&&f.wire===2).map((record,index)=>{
      const nested=tryFields(record.data);
      try{
        if(nested===null)throw new Error('Expected a template record message.');
        const observedLayout=saveSections.length===1&&parts.length===1;
        const template=readTemplateIdentity(nested,registered,observedLayout?editorVersion:null,structures);
        templates.push(template);
        if(editorVersion===cn72EditorVersion&&template.libraryRegistered===true){
          limitSlots.set(template.templateId,inspectLimitSlots(nested,limitStructures));
        }
      }catch(error){
        unreadableRecords=true;
        issues.push({code:'UNSUPPORTED_SAVE_TEMPLATE_RECORD',sectionIndex,index,reason:error.message});
      }
      return {wireSha256:sha(record.raw),fields:nested&&fieldLayout(nested)};
    });
    return {wireType:section.wire,wireSha256:sha(section.raw),fields:parts&&fieldLayout(parts),templateRecords};
  });
  const unsupported=sections.length>1||sections.some(section=>section.fields===null);
  if(unsupported)issues.push({code:'UNSUPPORTED_SAVE_LIBRARY_LAYOUT',path:'f31'});
  const templateRecordCount=unsupported?null:(sections[0]?.templateRecords.length??0);
  const unknownTemplateLayout=sections.some(section=>section.fields?.some(f=>f.wireType!==2||![1,3].includes(f.number)));
  const duplicateIds=!unique(templates,'templateId');
  if(duplicateIds)issues.push({code:'AMBIGUOUS_SAVE_TEMPLATE_IDS'});
  const orphanRegistration=templateRecordCount===0&&!unknownTemplateLayout&&registered?.size>0;
  if(orphanRegistration)issues.push({code:'ORPHAN_SAVE_TEMPLATE_REGISTRATION',templateIds:[...registered]});
  const unresolved=unsupported||unreadableRecords||unknownTemplateLayout||duplicateIds||orphanRegistration;
  const templateStatus=unresolved?'unknown':templates.length?'observed':'absent';
  const enabledTemplateId=templateStatus==='observed'&&templates[0]?.enabled===true?templates[0].templateId:null;
  return {templates,templateStatus,templateRecordCount,enabledTemplateId,limitSlots,registered,
    saveLibrary:{status:unsupported?'unknown':sections.length?'observed':'absent',sections}};
}

function editorVersionOf(root){
  try{return text(optional(sub(root,29),1,2))||null;}catch{return null;}
}

function unambiguousRows(rows,key){
  const counts=new Map();
  for(const row of rows)counts.set(row[key],(counts.get(row[key])??0)+1);
  return rows.filter(row=>counts.get(row[key])===1);
}

function measureLimit(limit,observed,lower=0){
  const knownLowerBound=observed??(lower>0?lower:null);
  const status=knownLowerBound!==null&&knownLowerBound>limit?'exceeds-limit':observed===null?'unknown':'within-limit';
  return {status,limit,observed,knownLowerBound};
}

function summarizeLimits(checks,complete=true){
  if(checks.some(check=>check.status==='exceeds-limit'))return 'exceeds-limit';
  return complete&&checks.every(check=>check.status==='within-limit')?'within-limit':'unknown';
}

function configurationLimitsOf(editorVersion,structureRows,structureComplete,templateEvidence){
  const cn72=editorVersion===cn72EditorVersion;
  const structureCount=measureLimit(999,cn72&&structureComplete?structureRows.length:null,cn72?structureRows.length:0);
  const members=cn72?structureRows.filter(row=>row.native).map(row=>({structId:row.structId,...measureLimit(50,row.fields.length)})):[];
  const membersPerStructure={limit:50,status:summarizeLimits(members,cn72&&structureComplete&&members.length===structureRows.length),observations:members};

  const templates=cn72?unambiguousRows(templateEvidence.templates,'templateId').filter(row=>row.libraryRegistered===true):[];
  const allTemplates=cn72&&templateEvidence.saveLibrary.status==='observed'&&templateEvidence.templateStatus!=='unknown'&&
    templates.length===templateEvidence.templateRecordCount&&templates.length===templateEvidence.registered?.size;
  const templateCount=measureLimit(10,allTemplates?templates.length:null,templates.length);
  const slots=templates.map(({templateId})=>({templateId,details:templateEvidence.limitSlots.get(templateId)}));
  const entries=slots.map(({templateId,details})=>({templateId,...measureLimit(100,details?.complete?details.entries.length:null,details?.entries.length)}));
  const lengths=slots.flatMap(({templateId,details})=>(details?.entries??[]).map(row=>({templateId,structId:row.structId,...measureLimit(200,row.outerLength)})));
  const structuresPerTemplate={limit:100,status:summarizeLimits(entries,allTemplates),observations:entries};
  const outerLength={limit:200,status:summarizeLimits(lengths,allTemplates&&slots.every(row=>row.details?.complete)),observations:lengths};
  return {status:summarizeLimits([structureCount,templateCount,membersPerStructure,structuresPerTemplate,outerLength]),
    scope:'offline-configuration-counts',editorVersion,officialGuides:[...limitsGuides],structureCount,templateCount,membersPerStructure,structuresPerTemplate,outerLength};
}

export function inspectSaveConfigBytes(mapPath,bytes){
  const payload=container(bytes);
  if(bytes.readUInt32BE(12)!==2)throw new Error('Container is not a GIL level.');
  const root=fields(payload),graphLibraryBytes=optional(root,10,2);
  const graphLibrary=graphLibraryBytes===undefined?[]:fields(graphLibraryBytes);
  const editorVersion=editorVersionOf(root),cn72=editorVersion===cn72EditorVersion;

  const issues=[],records=[];
  if(graphLibraryBytes===undefined)issues.push({code:'UNSUPPORTED_STRUCTURE_LIBRARY_LAYOUT',path:'f10'});
  wireFields(graphLibrary,6,2).forEach((record,index)=>{
    try{records.push(readStructure(record.data));}catch(error){
      issues.push({code:'UNSUPPORTED_STRUCTURE_RECORD',index,reason:error.message});
    }
  });
  const native=records.filter(r=>r.native);
  if(!unique(records,'structId')||!unique(native,'name'))issues.push({code:'AMBIGUOUS_STRUCTURE_ID_OR_NAME'});
  const structureStatus=issues.length?'unknown':'observed';
  const refs=[],nodeIssues=[];
  wireFields(graphLibrary,2,2).forEach((record,index)=>{
    try{
      const ref=readNodeReference(record);
      if(ref)refs.push(ref);
    }catch(error){nodeIssues.push({code:'UNSUPPORTED_NODE_DEFINITION',index,reason:error.message});}
  });
  if(!unique(refs,'nodeId'))nodeIssues.push({code:'AMBIGUOUS_STRUCTURE_NODE_IDS'});
  if(cn72&&refs.some(ref=>ref.graphType===null))nodeIssues.push({code:'UNKNOWN_STRUCTURE_NODE_GRAPH_TYPE'});
  issues.push(...nodeIssues);
  const nodeReferenceStatus=nodeIssues.length?'unknown':'observed';
  let registered=null;
  if(cn72){
    registered=readRegistration(root,33n,4600n,'UNSUPPORTED_STRUCTURE_LIBRARY',issues,true);
  }else if(editorVersion==='CNRELWin7.1.0'||!root.some(part=>part.id===29)){
    registered=readRegistration(root,29n,4100n,'UNSUPPORTED_STRUCTURE_LIBRARY',issues);
  }
  const structures=native.map(({native:_,...row})=>{
    const nodeReferences={assemble:[],split:[],modify:[]};
    const nodeReferencesByGraphType={};
    for(const {structId,role,nodeId,graphType} of refs){
      if(structId!==row.structId)continue;
      nodeReferences[role].push(nodeId);
      if(graphType!==null){
        const context=nodeReferencesByGraphType[graphType]??={assemble:[],split:[],modify:[]};
        context[role].push(nodeId);
      }
    }
    return {...row,libraryRegistered:registered?registered.has(row.structId):null,nodeReferences,nodeReferencesByGraphType,nodeReferenceStatus};
  });
  const structuresById=new Map(structureStatus==='observed'?structures.map(row=>[row.structId,row]):[]);
  const structureRows=unambiguousRows(records,'structId');
  const nativeStructureIds=new Set(structureRows.filter(row=>row.native).map(row=>row.structId));
  const structureComplete=graphLibraryBytes!==undefined&&structureStatus==='observed'&&registered!==null&&
    nativeStructureIds.size===registered.size&&[...nativeStructureIds].every(structId=>registered.has(structId));
  const limitStructures=new Map(structures.filter(row=>nativeStructureIds.has(row.structId)).map(row=>[row.structId,row]));
  const templateEvidence=inspectSaveLibrary(root,editorVersion,structuresById,limitStructures,issues);
  const {templates,templateStatus,templateRecordCount,enabledTemplateId,saveLibrary}=templateEvidence;
  const configurationLimits=configurationLimitsOf(editorVersion,structureRows,structureComplete,templateEvidence);
  const levelId=optional(root,1,0),mapId=levelId?.toString()??null,mapName=optional(root,2,2);
  const gilSchema=bytes.readUInt32BE(4),fileSha256=sha(bytes);
  const recognized=levelId>0n&&levelId<=0xffffffffn&&issues.length===0&&structureComplete&&templateStatus==='observed'&&
    templates.length===1&&templates[0].libraryRegistered===true&&Array.isArray(templates[0].entries);
  const capacity=measuredSaveCapacity(root,{recognized,editorVersion,gilSchema,fileSha256});
  return {mapPath,mapId,mapName:mapName?text(mapName):null,editorVersion,structures,structureStatus,templates,
    templateStatus,enabledTemplateId,
    configurationLimits,capacity,issues,evidence:{kind:'offline-gil',decoderVersion:4,gilSchema,
      fileSha256,templateRecordCount,saveLibrary,officialImport:'unknown',persistence:'unknown'}};
}

export function inspectSaveConfig(args){
  const {mapPath}=argumentsOf(inspectSaveConfigSchema,args);
  try{return inspectSaveConfigBytes(mapPath,readMap(mapPath));}catch(error){
    if(error.code)throw error;
    fail('INVALID_GIL','Cannot read native save configuration in this level.',{mapPath,reason:error.message});
  }
}

function requireStructureLibrary(config){
  if(config.issues.some(issue=>issue.code==='UNSUPPORTED_STRUCTURE_LIBRARY_LAYOUT')){
    fail('INVALID_GIL','Cannot read native save configuration in this level.',{mapPath:config.mapPath,reason:'Missing graph library field f10.'});
  }
}

function compareStructures(config,expected,checks){
  if(config.structureStatus!=='observed'){
    checks.push({path:'structures',status:'unknown'});
    return;
  }
  const match=(path,actual,wanted)=>checks.push({path,status:isDeepStrictEqual(actual,wanted)?'verified':'mismatch',actual,expected:wanted});
  match('structures',config.structures.map(r=>r.name).sort(),expected.map(r=>r.name).sort());
  const byName=new Map(config.structures.map(r=>[r.name,r]));
  for(const row of expected){
    const actual=byName.get(row.name);
    if(!actual)continue;
    const path=`structures.${row.name}`;
    if(row.structId!==undefined)match(`${path}.structId`,actual.structId,row.structId);
    if(row.internalId!==undefined)match(`${path}.internalId`,actual.internalId,row.internalId);
    const registrationPath=`${path}.libraryRegistered`;
    if(actual.libraryRegistered===null)checks.push({path:registrationPath,status:'unknown'});
    else match(registrationPath,actual.libraryRegistered,true);
    const serverRefs=actual.nodeReferencesByGraphType[20000];
    for(const [role,ids] of Object.entries(actual.nodeReferences)){
      const refPath=`${path}.nodeReferences.${role}`;
      if(actual.nodeReferenceStatus==='unknown')checks.push({path:refPath,status:'unknown'});
      else match(refPath,config.editorVersion===cn72EditorVersion?(serverRefs?.[role].length??0):ids.length,1);
    }
    if(!row.fields)continue;
    match(`${path}.fields`,actual.fields.map(f=>f.name),row.fields.map(f=>f.name));
    const members=new Map(actual.fields.map(f=>[f.name,f]));
    for(const member of row.fields){
      const field=members.get(member.name),fieldPath=`${path}.fields.${member.name}`;
      if(!field)continue;
      if(member.memberId!==undefined)match(`${fieldPath}.memberId`,field.memberId,member.memberId);
      if(field.type===null)checks.push({path:`${fieldPath}.type`,status:'unknown'});
      else match(`${fieldPath}.type`,field.type,member.type);
      if(member.innerLength!==undefined)checks.push({path:`${fieldPath}.innerLength`,status:'unknown'});
      if(member.default!==undefined){
        if(field.defaultStatus==='observed')match(`${fieldPath}.default`,field.default,member.type==='浮点数'?Math.fround(member.default):member.default);
        else checks.push({path:`${fieldPath}.default`,status:'unknown'});
      }
    }
  }
}

function compareTemplate(config,expected,checks){
  if(expected===null){
    const status=config.templateStatus==='absent'?'verified':config.evidence.templateRecordCount>0?'mismatch':'unknown';
    checks.push({path:'template',status});
    return;
  }
  if(config.templateStatus!=='observed'){
    checks.push({path:'template',status:config.templateStatus==='absent'?'mismatch':'unknown'});
    return;
  }
  const matches=config.templates.filter(row=>expected.templateId===undefined?row.name===expected.name:row.templateId===expected.templateId);
  if(matches.length!==1){
    checks.push({path:'template',status:matches.length?'unknown':'mismatch'});
    return;
  }
  const actual=matches[0];
  checks.push({path:'template.name',status:actual.name===expected.name?'verified':'mismatch',actual:actual.name,expected:expected.name});
  if(expected.templateId!==undefined)checks.push({path:'template.templateId',status:'verified',actual:actual.templateId,expected:expected.templateId});
  checks.push({path:'template.libraryRegistered',status:actual.libraryRegistered===null?'unknown':actual.libraryRegistered?'verified':'mismatch',
    actual:actual.libraryRegistered,expected:true});
  if(expected.enabled!==undefined)checks.push({path:'template.enabled',
    status:actual.enabled===null?'unknown':actual.enabled===expected.enabled?'verified':'mismatch',actual:actual.enabled,expected:expected.enabled});
  if(expected.entries!==undefined){
    const wanted=expected.entries.map(({structure,structId,outerLength})=>({structure,outerLength,...(structId===undefined?{}:{structId})}));
    const checked=actual.entries?.map(({structure,structId,outerLength},index)=>({structure,outerLength,
      ...(wanted[index]?.structId!==undefined?{structId}:{})}));
    checks.push({path:'template.entries',status:checked===undefined?'unknown':isDeepStrictEqual(checked,wanted)?'verified':'mismatch',
      actual:actual.entries,expected:expected.entries});
  }
}

export function validateSaveConfig(args){
  const {mapPath,expected}=argumentsOf(validateSaveConfigSchema,args);
  const config=inspectSaveConfig({mapPath}),checks=[];
  requireStructureLibrary(config);
  if(expected.structures!==undefined)compareStructures(config,expected.structures,checks);
  if(expected.template!==undefined)compareTemplate(config,expected.template,checks);
  const status=checks.some(c=>c.status==='mismatch')?'mismatch':checks.some(c=>c.status==='unknown')?'unknown':'verified';
  return {...config,status,checks};
}

function planTemplateEdit(config,{templateId,enabled,entry}){
  const observed=config.templates[0];
  if(config.templateStatus!=='observed'||observed?.templateId!==templateId||observed.enabled===null){
    fail('SAVE_CONFIG_LAYOUT_UNSUPPORTED','Expected one uniquely registered CN 7.2 template with a recognized slot.',{templateId});
  }
  const enable=enabled??observed.enabled;
  if(entry===undefined)return {...observed,enabled:enable};
  const current=observed.entries[0];
  if(current&&current.structId!==entry.structId){
    fail('SAVE_CONFIG_BINDING_CHANGE_UNSUPPORTED','The existing slot must retain its native structure ID.',{templateId,structId:current.structId});
  }
  const structure=config.structures.find(row=>row.structId===entry.structId);
  if(config.structureStatus!=='observed'||!linkableIntegerStructure(structure)){
    fail('SAVE_CONFIG_STRUCTURE_UNSUPPORTED','The slot requires an existing registered structure with one integer member that defaults to zero.',{structId:entry.structId});
  }
  return {...observed,enabled:enable,entries:[{structure:structure.name,structId:entry.structId,outerLength:entry.outerLength??current?.outerLength??1}]};
}

function updateTemplate(bytes,observed,desired){
  if(isDeepStrictEqual(observed,desired))return bytes;
  const payload=container(bytes),saveLibrary=one(payload,31),record=one(saveLibrary,1),body=one(record,2);
  let updatedBody=body;
  if(!isDeepStrictEqual(observed.entries,desired.entries)){
    const entry=desired.entries[0];
    let slot=one(body,2);
    if(observed.entries.length===0)slot=replace(slot,2,2,Buffer.concat([field(1,0,1),field(2,0,entry.structId)]));
    if(one(slot,3,0)!==BigInt(entry.outerLength))slot=replace(slot,3,0,entry.outerLength);
    updatedBody=replace(body,2,2,slot);
  }
  if(observed.enabled!==desired.enabled){
    const unflagged=fields(updatedBody).filter(part=>part.id!==1).map(part=>part.raw);
    updatedBody=Buffer.concat(desired.enabled?[field(1,0,1),...unflagged]:unflagged);
  }
  const updatedRecord=replace(record,2,2,updatedBody);
  return wrap(bytes,replace(payload,31,2,replace(saveLibrary,1,2,updatedRecord)));
}

export function applySaveConfig(args,workspace){
  const {mapPath,mapping,template,outputName}=argumentsOf(applySaveConfigSchema,args);
  const file=path.resolve(mapPath),bytes=readMap(file);
  const sourceSha256=sha(bytes);
  if(sourceSha256!==mapping.sourceSha256)fail('SAVE_CONFIG_SOURCE_CHANGED','The mapping belongs to a different GIL revision.',{sourceSha256});
  let before;
  try{before=inspectSaveConfigBytes(file,bytes);}catch(error){fail('INVALID_GIL','Cannot read native save configuration in this level.',{mapPath:file,reason:error.message});}
  requireStructureLibrary(before);
  if(before.mapId!==mapping.levelIdentity)fail('SAVE_CONFIG_LEVEL_MISMATCH','The mapping level identity does not match the GIL.',{levelIdentity:before.mapId});
  const desired=planTemplateEdit(before,template);
  const candidate=updateTemplate(bytes,before.templates[0],desired),outputSha256=sha(candidate);
  const result=publishVerifiedSaveCopy({workspace,outputName,bytes:candidate,outputSha256,basename:'save-config',errorPrefix:'SAVE_CONFIG',
    verify(output,staged){
      const readback=inspectSaveConfigBytes(output,staged);
      if(readback.evidence.fileSha256!==outputSha256||readback.mapId!==before.mapId||!isDeepStrictEqual(readback.templates,[desired])){
        fail('SAVE_CONFIG_READBACK_MISMATCH','The staged GIL does not match the expected template configuration.');
      }
      return readback;
    },
  });
  return {...result,source:file,sourceSha256,outputSha256,mapping:{...mapping,sourceSha256:outputSha256},changed:!candidate.equals(bytes),
    verification:{status:'static-readback-verified',officialImport:'unknown',persistence:'unknown'}};
}
