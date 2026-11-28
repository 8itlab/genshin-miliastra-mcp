import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import ts from 'typescript';
import {z} from 'zod';
import {fail,sha} from '../adapter.mjs';
import {addButton,addGraph,listInterface} from '../scene-save.mjs';
import {achievementGraphBindingsSchema,validateAchievementGraphBindingsSource,verifyAchievementGraphBindings} from './achievement-graph-bindings.mjs';
import {graphSlot,playerTemplateOf,readLevel} from './native-save-graph.mjs';
import {copyNativeSaveRegistration,copyNativeSaveRegistrationSchema} from './native-save-registration.mjs';
import {inspectSaveConfigBytes} from './save-config.mjs';
import {assertIsolatedSaveWorkspace,publishVerifiedSaveCopy} from './save-copy.mjs';
import {fields,one} from './wire.mjs';

const prefix='NATIVE_SAVE_CREATE';
const {target,donor,testCopyConfirmed,outputName}=copyNativeSaveRegistrationSchema.shape;
const graphId=z.number().int().min(1).max(0xffffffff);
const coordinates=z.tuple([z.number().min(-800).max(800),z.number().min(-450).max(450)]);
export const createNativeSaveSchema=z.object({
  target,donor,witness:target.extend({graphId}),
  member:z.string().min(1).max(200),
  playerGraph:z.object({name:z.string().regex(/^[A-Za-z0-9_]{1,60}$/),code:z.string().min(1).max(200000)}).strict(),
  button:z.object({name:z.string().min(1).max(30),key:z.number().int().min(1).max(60),position:coordinates.optional()}).strict().optional(),
  achievementBindings:achievementGraphBindingsSchema.optional(),
  testCopyConfirmed,outputName,
}).strict();

const tokens={id:'__MCP_GRAPH_ID__',name:'__MCP_GRAPH_NAME__'};
const empty=Buffer.alloc(0);
const stableStages={target:'target.gil',donor:'registration-donor.gil',witness:'graph-witness.gil'};
const groups=(body,id)=>fields(body).filter(part=>part.id===id&&part.wire===2).map(part=>part.data);
const rawFields=parts=>parts.map(part=>part.raw);
const hasNumber=(body,id,value)=>fields(body).some(part=>part.id===id&&part.wire===0&&part.value===value);
const readback=(condition,message,details)=>{if(!condition)fail(prefix+'_READBACK_MISMATCH',message,details);};

function graphSourcePlan(code){
  const source=ts.createSourceFile('main.ts',code,ts.ScriptTarget.Latest,true);
  const invalid=()=>fail(prefix+'_SOURCE_UNSUPPORTED',
    'Place the reserved ID and name identifiers in one g.server options object.');
  if(source.parseDiagnostics.length){
    const diagnostic=source.parseDiagnostics[0];
    fail(prefix+'_SOURCE_UNSUPPORTED',ts.flattenDiagnosticMessageText(diagnostic.messageText,'\n'),{offset:diagnostic.start});
  }
  const importsBuilder=source.statements.some(node=>{
    if(!ts.isImportDeclaration(node)||!ts.isStringLiteral(node.moduleSpecifier)||
        node.moduleSpecifier.text!=='genshin-ts/runtime/core'||node.importClause?.isTypeOnly)return false;
    const bindings=node.importClause?.namedBindings;
    return bindings&&ts.isNamedImports(bindings)&&
      bindings.elements.some(entry=>!entry.isTypeOnly&&!entry.propertyName&&entry.name.text==='g');
  });
  if(!importsBuilder)invalid();
  const calls=[];
  function visit(node){
    if(ts.isCallExpression(node)&&!node.questionDotToken&&ts.isPropertyAccessExpression(node.expression)&&!node.expression.questionDotToken&&
      ts.isIdentifier(node.expression.expression)&&node.expression.expression.text==='g'&&
      node.expression.name.text==='server')calls.push(node);
    ts.forEachChild(node,visit);
  }
  visit(source);
  const options=calls[0]?.arguments[0];
  if(calls.length!==1||!options||!ts.isObjectLiteralExpression(options)||
    options.properties.some(property=>!ts.isPropertyAssignment(property)||
      (!ts.isIdentifier(property.name)&&!ts.isStringLiteral(property.name))))invalid();
  const edits=Object.entries(tokens).map(([key,token])=>{
    const matching=options.properties.filter(property=>property.name.text===key);
    const marker=matching[0]?.initializer;
    if(matching.length!==1||!marker||!ts.isIdentifier(marker)||marker.getText(source)!==token)invalid();
    const start=marker.getStart(source);
    if(code.indexOf(token)!==start||code.lastIndexOf(token)!==start)invalid();
    return {key,start,end:marker.getEnd()};
  }).sort((a,b)=>b.start-a.start);
  return ({graphId,name})=>edits.reduce((result,{key,start,end})=>
    result.slice(0,start)+(key==='id'?String(graphId):JSON.stringify(name))+result.slice(end),code);
}

function pinnedInput(input,role,resolvePath,previousPath){
  let file,bytes;
  try{
    if(path.extname(input.mapPath).toLowerCase()!=='.gil')
      fail('INVALID_MAP_PATH','The original input path must name a .gil level file.',{role});
    file=resolvePath(input.mapPath);
    if(path.extname(file).toLowerCase()!=='.gil'||!fs.statSync(file).isFile())
      fail('INVALID_MAP_PATH','Expected a regular .gil level file.',{role});
    bytes=fs.readFileSync(file);
  }catch(error){
    if(previousPath)fail(prefix+'_INPUT_CHANGED','A source GIL became unreadable before publication.',{role});
    if(error.details)throw error;
    fail('INVALID_MAP_PATH','Could not read the source .gil level file.',{role,reason:error.code});
  }
  const sourceSha256=sha(bytes);
  if(sourceSha256!==input.sourceSha256||(previousPath&&file!==previousPath))
    fail(prefix+'_INPUT_CHANGED','A source GIL differs from its declared revision.',{role,sourceSha256});
  let level;
  try{level=readLevel(bytes);}
  catch(error){fail(prefix+'_INPUT_UNSUPPORTED','Expected the observed CN 7.2 GIL level schema.',{role,reason:error.message});}
  if(level.levelIdentity!==input.levelIdentity)
    fail(prefix+'_LEVEL_MISMATCH','The source GIL does not match its declared embedded level identity.',{role,levelIdentity:level.levelIdentity});
  return {file,bytes,...level};
}

function rootChanges(before,after){
  const left=fields(before),right=fields(after);
  const layout=parts=>parts.map(part=>[part.id,part.wire]);
  readback(isDeepStrictEqual(layout(left),layout(right)),'The candidate changed the level root layout.');
  return [...new Set(right.flatMap((part,index)=>part.raw.equals(left[index].raw)?[]:[part.id]))].sort((a,b)=>a-b);
}

function checkButton(payload,button){
  const records=groups(one(payload,9),502).filter(record=>hasNumber(record,501,BigInt(button.controlId)));
  const components=records.flatMap(record=>groups(record,505).filter(component=>hasNumber(component,502,22n)));
  readback(records.length===1&&components.length===1&&
    one(one(one(components[0],503),16),501,0)===BigInt(button.key),'The candidate button key does not match its input.');
}

function checkCandidate(bytes,original,stageBytes,registration,mounted,built,button){
  const final=readLevel(bytes),stage=readLevel(stageBytes);
  const result=graphSlot(final.payload,mounted.graphId),unbuilt=graphSlot(stage.payload,mounted.graphId);
  readback(final.levelIdentity===original.levelIdentity&&built.graph.name===mounted.name&&sha(bytes)===built.outputSha256&&
    sha(result.bytes)===built.graphSha256&&result.withGraph(empty).equals(unbuilt.withGraph(empty))&&
    playerTemplateOf(final.payload,mounted.graphId)===built.playerTemplateId,
  'The compiled graph or its staged level context did not read back exactly.');
  const required=[4,6,10,31,...(button?[9]:[])];
  const changedRootFields=rootChanges(original.payload,final.payload);
  readback(required.every(id=>changedRootFields.includes(id))&&changedRootFields.every(id=>id===5||required.includes(id)),
    'The candidate changed unexpected level fields.',{changedRootFields});
  const originalGraphs=fields(one(original.payload,10)).filter(part=>part.id===1);
  const finalGraphs=fields(one(final.payload,10)).filter(part=>part.id===1);
  readback(finalGraphs.length===originalGraphs.length+1&&
    isDeepStrictEqual(rawFields(originalGraphs),rawFields(finalGraphs.slice(0,-1))),
  'The candidate altered an existing graph.');
  const config=inspectSaveConfigBytes('candidate.gil',bytes);
  readback(!config.issues.length&&isDeepStrictEqual(config.templates,registration.templates)&&
    isDeepStrictEqual(config.structures,registration.structures),'The final native registration differs from the staged registration.');
  if(button)checkButton(final.payload,button);
  return {changedRootFields,template:config.templates[0],capacity:config.capacity};
}

function recheckPublicationInputs(request,inputs,resolvePath,output){
  const outputStat=output&&fs.statSync(output,{bigint:true,throwIfNoEntry:false});
  for(const role of Object.keys(stableStages)){
    const current=pinnedInput(request[role],role,resolvePath,inputs[role].file);
    if(outputStat){
      const inputStat=fs.statSync(current.file,{bigint:true});
      if(inputStat.dev===outputStat.dev&&inputStat.ino===outputStat.ino)
        fail(prefix+'_OUTPUT_CONFLICT','The candidate output path aliases an input file.',{role});
    }
  }
}

function rebaseAchievementBindings(mapping,original,stageBytes,stagedSourceSha256){
  const stage=readLevel(stageBytes);
  const achievement=payload=>rawFields(fields(payload).filter(part=>part.id===25));
  // The caller pins the original. Registration and mounting may change the
  // revision, so carry bindings forward only across an unchanged achievement domain.
  readback(stage.levelIdentity===original.levelIdentity&&
    isDeepStrictEqual(achievement(stage.payload),achievement(original.payload)),
  'The staged target changed the level identity or raw achievement domain.');
  return {...mapping,sourceSha256:stagedSourceSha256};
}

function verifyComposedAchievementBindings(mapping,built,bytes,graphId,stagedSourceSha256){
  const {achievementBindingVerification:evidence,compiledCodeSha256,outputSha256}=built;
  const expected={...mapping,sourceSha256:outputSha256};
  readback(isDeepStrictEqual(built.achievementBindings,expected)&&
    evidence?.status==='static-readback-verified'&&evidence.sourceSha256===stagedSourceSha256&&
    evidence.outputSha256===outputSha256&&evidence.officialImport==='unknown'&&evidence.runtime==='unknown'&&
    Array.isArray(evidence.graphs)&&evidence.graphs.length===1&&evidence.graphs[0].graphId===graphId&&
    /^[a-f0-9]{64}$/.test(compiledCodeSha256??''),
  'The compiled achievement binding receipt differs from the staged request.');
  const declared=new Map(mapping.serials.map(({key,serial})=>[key,serial]));
  const {bindings}=evidence.graphs[0];
  readback(Array.isArray(bindings)&&bindings.every(({key,serial})=>declared.get(key)===serial)&&
    new Set(bindings.map(({key})=>key)).size===declared.size,'The compiled graph bindings differ from the original mapping.');
  const graphBytes=graphSlot(readLevel(bytes).payload,graphId).bytes;
  const verified=verifyAchievementGraphBindings({graphBytes,graphId,bindings});
  readback(isDeepStrictEqual(verified,evidence.graphs[0]),'The candidate achievement pins differ from the compiled receipt.');
  return {achievementBindings:expected,compiledCodeSha256,
    achievementBindingVerification:{...evidence,sourceSha256:mapping.sourceSha256,stagedSourceSha256,graphs:[verified]}};
}

export async function createNativeSave(args,{workspace,resolvePath,buildGraph}){
  const parsed=createNativeSaveSchema.safeParse(args);
  if(!parsed.success)fail('INVALID_ARGUMENT','Invalid native save creation arguments.',{issues:parsed.error.issues});
  const request=parsed.data;
  let stage='input';
  try{
    const inputs=Object.fromEntries(Object.keys(stableStages).map(role=>[role,pinnedInput(request[role],role,resolvePath)]));
    stage='achievement-bindings';
    const mapping=request.achievementBindings&&validateAchievementGraphBindingsSource({
      mapPath:inputs.target.file,mapBytes:inputs.target.bytes,mapping:request.achievementBindings,
    });
    stage='graph-source';
    const withGraphIdentity=graphSourcePlan(request.playerGraph.code);
    workspace=assertIsolatedSaveWorkspace(workspace);
    const scratch=fs.mkdtempSync(path.join(workspace,'.native-save-create-'));
    let bytes,summary,built,mounted,button,achievementReceipt;
    try{
      const staged=Object.fromEntries(Object.entries(stableStages).map(([role,filename])=>{
        const mapPath=path.join(scratch,filename);
        fs.writeFileSync(mapPath,inputs[role].bytes,{flag:'wx'});
        return [role,{...request[role],mapPath}];
      }));
      stage='registration';
      const registration=copyNativeSaveRegistration({target:staged.target,donor:staged.donor,
        testCopyConfirmed:true,outputName:'registered'},scratch);
      let mapPath=registration.mapPath;
      if(request.button){
        stage='button';
        const added=addButton({mapPath,...request.button,outputName:'button'},scratch);
        const {mapPath:buttonMap,controlId,controlGroupIndex,name,key,position,size}=added;
        mapPath=buttonMap;
        button={controlId,controlGroupIndex,name,key,position,size};
      }
      stage='player-mount';
      mounted=addGraph({mapPath,name:request.playerGraph.name,attachToPrefab:'player',outputName:'mounted'},scratch);
      const stageBytes=fs.readFileSync(mounted.mapPath);
      const stagedSourceSha256=sha(stageBytes);
      stage='achievement-bindings';
      const stagedAchievementBindings=mapping&&rebaseAchievementBindings(mapping,inputs.target,stageBytes,stagedSourceSha256);
      stage='graph-build';
      const {levelIdentity}=request.target,{templateId,structId}=request.donor;
      built=await buildGraph(scratch,{mapPath:mounted.mapPath,sourceSha256:stagedSourceSha256,levelIdentity,
        witnessMapPath:staged.witness.mapPath,witnessSha256:staged.witness.sourceSha256,witnessGraphId:request.witness.graphId,
        ...(request.witness.levelIdentity===levelIdentity?{}:{witnessLevelIdentity:request.witness.levelIdentity}),
        graphId:mounted.graphId,binding:{templateId,structId,member:request.member},
        ...(stagedAchievementBindings?{achievementBindings:stagedAchievementBindings}:{}),
        code:withGraphIdentity(mounted),protocol:'native-save-v1',testCopyConfirmed:true,outputName:'lowered'});
      stage='readback';
      bytes=fs.readFileSync(built.mapPath);
      summary=checkCandidate(bytes,inputs.target,stageBytes,registration,mounted,built,button);
      if(mapping)achievementReceipt=verifyComposedAchievementBindings(mapping,built,bytes,mounted.graphId,stagedSourceSha256);
      if(button){
        const controls=listInterface({mapPath:built.mapPath}).layouts.flatMap(layout=>layout.controls);
        readback(controls.filter(control=>control.id===button.controlId&&control.kind==='button'&&control.name===button.name).length===1,
          'The candidate button did not read back in its layout.');
      }
    }finally{
      if(fs.realpathSync(scratch)!==scratch)fail('INVALID_WORKSPACE','The native save creation workspace changed.');
      fs.rmSync(scratch,{recursive:true,force:true});
    }
    stage='publish';
    const {outputSha256,levelIdentity,graphId,graphSha256,witnessGraphId,graph,playerTemplateId,templateId,structId,member,codeSha256}=built;
    const graphName=mounted.name;
    const sourceSha256=request.target.sourceSha256,donorSha256=request.donor.sourceSha256,witnessSha256=request.witness.sourceSha256;
    recheckPublicationInputs(request,inputs,resolvePath);
    return publishVerifiedSaveCopy({workspace,outputName:request.outputName,bytes,outputSha256,basename:'native-save-create',errorPrefix:prefix,
      verify(mapPath,staged){
        recheckPublicationInputs(request,inputs,resolvePath,mapPath);
        readback(sha(staged)===outputSha256,'The staged candidate differs from the verified GIL.');
        return {mapPath,sourceSha256,donorSha256,witnessSha256,outputSha256,levelIdentity,graphId,graphName,graphSha256,witnessGraphId,
          witnessLevelIdentity:request.witness.levelIdentity,graph,playerTemplateId,templateId,structId,member,codeSha256,...summary,
          ...achievementReceipt,
          ...(button?{button}:{}),verification:{status:'static-readback-verified',officialImport:'unknown',runtime:'unknown',persistence:'unknown'}};
      }});
  }catch(error){
    if(error.details){
      error.details={...error.details,compositionStage:stage};
      throw error;
    }
    fail(prefix+'_FAILED','Could not complete the native save candidate.',{compositionStage:stage,reason:error.code??error.message});
  }
}
