import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {container,field,fields,one,replace,wrap} from '../../src/scene/wire.mjs';
import {nativeSaveConfigFixture} from './native-save-config.mjs';

export const nativeSaveRegistrationTarget = fileURLToPath(new URL('./editor-2026-11-18-terrain-sample.gil',import.meta.url));
export const nativeSaveRegistrationWitnessIdentity = {levelIdentity:'1073743001',templateId:1073741825,structId:1077936131};

const num=(id,value)=>field(id,0,value);
const msg=(id,...fields)=>field(id,2,Buffer.concat(fields));
const str=(id,value)=>field(id,2,Buffer.from(value,'utf8'));

// Synthetic witness assembled from the public terrain fixture and synthetic native configuration.
export function nativeSaveRegistrationWitness({enabled=true,outerLength=1}={}) {
  const {levelIdentity,templateId,structId}=nativeSaveRegistrationWitnessIdentity;
  const target=fs.readFileSync(nativeSaveRegistrationTarget);
  const root=container(target);
  const scaffold=container(nativeSaveConfigFixture({editorVersion:'CNRELWin7.2.0',readableTemplate:true,
    boundTemplate:true,integerStructure:true,templateEnabled:enabled,outerLength}));
  const originalStructure=one(one(scaffold,10),6);
  const structure=msg(6,...[1,2].map(id=>msg(id,...fields(one(originalStructure,id)).flatMap(part=>
    part.id===503?[num(502,1),part.raw]:[part.raw]))),num(3,13),num(4,1),num(5,1));
  const roleNames={104:'拼装结构体',105:'拆分结构体',106:'修改结构体'};
  let nodeId=1610613000,pinId=1;
  const head=(id,graphType,variant,node)=>msg(id,num(1,10001),num(2,graphType),num(3,variant),num(5,node));
  const pin=(id,structure=false)=>msg(id,msg(4,...(structure?[msg(104,num(2,structId))]:[])),num(8,pinId++));
  const roleDefinition=(graphType,role)=>{
    const id=nodeId++;
    const heads=msg(4,head(1,graphType,22001,id),head(2,graphType,graphType===20000?22001:22000,
      graphType===20000?id:role===104?1060:1061),msg(4));
    const pins=role===106?[pin(100),pin(101),pin(102,true),pin(102),pin(102),pin(102)]
      :[pin(102,role===105),pin(103,role===104)];
    return msg(2,msg(1,heads,...pins,msg(107,num(1,999+role-100),msg(role,num(1,structId))),
      str(200,roleNames[role]),num(203,role===106?1:5),num(204,role===106?3:4)));
  };
  const roles=[20000,20001,20002,20007].flatMap(type=>
    (type===20000?[104,105,106]:[104,105]).map(role=>roleDefinition(type,role)));
  const targetGraphFields=fields(one(root,10));
  const graphs=Buffer.concat([...targetGraphFields.filter(f=>f.id===1).map(f=>f.raw),...roles,
    ...targetGraphFields.filter(f=>f.id===3).map(f=>f.raw),structure,
    ...targetGraphFields.filter(f=>f.id===7).map(f=>f.raw)]);
  const registrations=new Map([[31n,[4400,templateId]],[33n,[4600,structId]]]);
  const library=Buffer.concat(fields(one(root,6)).map(part=>{
    const kind=part.id===1?fields(part.data).find(p=>p.id===1&&p.wire===0)?.value:undefined;
    const item=registrations.get(kind);
    return item===undefined?part.raw:msg(1,replace(part.data,3,2,
      Buffer.concat([one(part.data,3),msg(5,num(1,item[0]),num(2,item[1]))])));
  }));
  let witness=replace(root,1,0,BigInt(levelIdentity));
  witness=replace(witness,6,2,library);
  witness=replace(witness,10,2,graphs);
  return wrap(target,replace(witness,31,2,one(scaffold,31)));
}
