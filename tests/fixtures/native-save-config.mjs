import {field} from '../../src/scene/wire.mjs';

// Synthetic readback fixture. The node IDs and contents have no platform authority.
const bytes=(...parts)=>Buffer.concat(parts);
const msg=(id,...parts)=>field(id,2,bytes(...parts));
const num=(id,value)=>field(id,0,value);
const str=(id,value)=>field(id,2,Buffer.from(value));
const member=(id,name,type,value)=>msg(3,msg(1,num(1,type),msg(2)),
  msg(3,num(1,type),msg(2,num(1,type),msg(2)),value),
  str(5,name),str(501,name),num(502,type),num(503,id));

export function nativeSaveConfigFixture({opaqueTemplate=false,readableTemplate=false,templateRegistered=true,inconsistent=false,unknownKind=false,duplicate=false,invalidMemberCount=false,
  registration=true,nodes=true,wrongPin=false,unsupportedNode=false,editorVersion,templateEnabled=true,otherGraphContexts=false,
  integerStructure=false,boundTemplate=false,outerLength=1}={}) {
  const structId=1077936131;
  const cn72=editorVersion==='CNRELWin7.2.0';
  const members=()=>integerStructure?[member(1,'value',3,msg(13))]:[
    member(1,'schema',3,msg(13,num(1,7))), member(2,'flag',4,msg(14,num(1,1))),
    member(3,'label',6,msg(16,str(1,'EXP-é-千'))), member(4,'samples',8,msg(18,field(1,2,Buffer.from([0,22])))),
  ];
  const structure=msg(6,msg(1,num(1,structId),num(2,unknownKind?5:2),...members(),str(501,'TestRow'),num(503,13)),
    msg(2,num(1,structId),num(2,unknownKind?5:2),...members(),str(501,inconsistent?'OtherRow':'TestRow'),num(503,13)),
    num(3,13),num(4,invalidMemberCount?3:members().length));
  const head=(id,graphType)=>msg(1,...(cn72?[num(2,graphType)]:[]),num(5,id));
  const node=(name,id,roleField,pinDirection,pinTarget=structId,graphType=20000)=>msg(2,msg(1,
    msg(4,head(id,graphType)),msg(pinDirection,msg(4,msg(104,num(2,pinTarget)))),msg(107,msg(roleField,num(1,structId))),str(200,name)));
  const templateId=1073741825;
  const payload=bytes(num(1,1073742001),str(2,'Synthetic save sample'),
    msg(6,msg(1,num(1,cn72?33:29),msg(3,...(registration?[msg(5,num(1,cn72?4600:4100),num(2,structId))]:[]))),
      ...(readableTemplate?[msg(1,num(1,31),msg(3,...(templateRegistered?[msg(5,num(1,4400),num(2,templateId))]:[])))]:[])),
    msg(10,...(nodes?[node('拼装结构体',1610613000,104,103),node('拆分结构体',1610613001,105,102),
      node('修改结构体',1610613002,106,102,wrongPin?1077936000:structId)]:[
      ...(unsupportedNode?[msg(2,msg(1,str(200,'拼装结构体'),num(107,0)))]:[]),
    ]),...(otherGraphContexts?[node('拼装结构体',1610613003,104,103,structId,20001),node('拆分结构体',1610613004,105,102,structId,20001)]:[]),
      structure,...(duplicate?[structure]:[])),
    ...(editorVersion?[msg(29,str(1,editorVersion))]:[]),
    msg(31,...(opaqueTemplate?[msg(1,str(90,'opaque test data')),msg(3,str(90,'discardable preview data'))]:[]),
      ...(readableTemplate?[msg(1,num(1,templateId),msg(2,...(templateEnabled?[num(1,1)]:[]),msg(2,num(1,1),
        msg(2,...(boundTemplate?[num(1,1),num(2,structId)]:[])),num(3,outerLength),str(4,'1_chip_1')),
        str(501,'TestTemplate')))]:[])),
    str(1000,'unknown fixture bytes'));
  const header=Buffer.alloc(20);
  header.writeUInt32BE(payload.length+20,0);
  header.writeUInt32BE(1,4);
  header.writeUInt32BE(0x326,8);
  header.writeUInt32BE(2,12);
  header.writeUInt32BE(payload.length,16);
  return bytes(header,payload,Buffer.from('00000679','hex'));
}
