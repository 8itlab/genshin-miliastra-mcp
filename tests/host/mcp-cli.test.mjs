import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root=fileURLToPath(new URL('../../',import.meta.url));
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'miliastra CLI '));
const workspace=path.join(directory,'工作区');
const mapPath=path.join(directory,'源存档.gil');
fs.copyFileSync(path.join(root,'tests/fixtures/editor-2026-10-13-camera.gil'),mapPath);
const original=fs.readFileSync(mapPath);
const env={...process.env,LOCALAPPDATA:directory,MILIASTRA_WORKSPACE:workspace,
  MILIASTRA_SAVE_ROOTS:'[]',MILIASTRA_ALLOW_LIVE_WRITE:'0',MILIASTRA_STEP_TOOLS:'0'};

after(async()=>{
  const lock=path.join(workspace,'v1','WRITER.lock');
  for(let i=0;i<80&&fs.existsSync(lock);i++)await delay(100);
  fs.rmSync(directory,{recursive:true,force:true,maxRetries:5});
});

function cli(...args){
  return runCli(args,env);
}

function runCli(args,childEnv){
  const run=spawnSync(process.execPath,[path.join(root,'scripts/dev/mcp_cli.mjs'),...args],{
    cwd:directory,env:childEnv,encoding:'utf8',timeout:90000,windowsHide:true
  });
  assert.ifError(run.error);
  return run;
}

function call(tool,args,...options){
  fs.writeFileSync(path.join(directory,'调用 参数.json'),'\uFEFF'+JSON.stringify(args));
  return cli('call',tool,'调用 参数.json',...options);
}

function plainCall(tool,args){
  fs.writeFileSync(path.join(directory,'original args.json'),JSON.stringify(args));
  return cli('call',tool,'original args.json');
}

test('compact discovery and one exact schema match the existing MCP catalog',()=>{
  const all=cli('tools');
  assert.equal(all.status,0,all.stderr);
  const expected=JSON.parse(all.stdout).find(tool=>tool.name==='write_graphs');
  const names=cli('tools','--names','write_graphs');
  assert.equal(names.status,0,names.stderr);
  assert.ok(Buffer.byteLength(names.stdout)<Buffer.byteLength(all.stdout));
  assert.deepEqual(JSON.parse(names.stdout),['write_graphs']);
  const schema=cli('schema','write_graphs');
  assert.equal(schema.status,0,schema.stderr);
  assert.deepEqual(JSON.parse(schema.stdout),expected);
  assert.match(expected.description,/copy of a save/);
  assert.equal(cli('schema','create_project').status,2);
});

test('business failure and invalid local usage have different exit codes',()=>{
  const failed=plainCall('scene_get_level_settings',{mapPath:path.join(directory,'absent.gil')});
  assert.equal(failed.status,1,failed.stderr);
  assert.equal(JSON.parse(failed.stdout).result.error.code,'INVALID_MAP_PATH');
  assert.equal(JSON.parse(failed.stdout).status,'failed');
  const badInput=cli('call','scene_get_level_settings','does not exist.json');
  assert.equal(badInput.status,2);
});

test('scene_batch reports whether any copy writes completed before the failed step',()=>{
  const options={mapPath,steps:[{tool:'scene_set_level_settings',args:{aggroMode:'custom'}},
    {tool:'scene_set_player_count',args:{max:99}}]};
  const partial=plainCall('scene_batch',options);
  assert.equal(partial.status,3,partial.stderr);
  const result=JSON.parse(partial.stdout);
  assert.equal(result.status,'partial');
  assert.equal(result.isError,false);
  assert.equal(result.result.done.length,1);
  assert.equal(result.result.failed.code,'INVALID_ARGUMENT');
  const readback=plainCall('scene_get_level_settings',{mapPath:result.result.mapPath});
  assert.equal(JSON.parse(readback.stdout).result.aggroMode,'custom');
  const failed=plainCall('scene_batch',{mapPath,steps:options.steps.slice(1)});
  assert.equal(failed.status,1,failed.stderr);
  assert.equal(JSON.parse(failed.stdout).status,'failed');
  assert.deepEqual(fs.readFileSync(mapPath),original);
});

test('write_graphs preserves diagnostics and a usable partial copy',()=>{
  const added=plainCall('scene_add_graph',{mapPath,name:'CliProof'});
  assert.equal(added.status,0,added.stderr);
  const {mapPath:withGraph,graphId}=JSON.parse(added.stdout).result;
  const absent=graphId+1;
  const graph=(id,name)=>({graphId:id,code:
    `import {g} from 'genshin-ts/runtime/core'\ng.server({id:${id},name:'${name}'}).on('whenEntityIsCreated',(_evt,f)=>{f.printString('CLI proof')})`});
  const partial=plainCall('write_graphs',{mapPath:withGraph,graphs:[graph(graphId,'CliProof'),graph(absent,'Absent')]});
  assert.equal(partial.status,3,partial.stderr);
  const {status,result}=JSON.parse(partial.stdout);
  assert.equal(status,'partial');
  assert.equal(result.written[0].graphId,graphId);
  assert.equal(result.failed.graphId,absent);
  assert.equal(result.failed.code,'MISSING_GRAPH');
  const readback=plainCall('inspect_map',{mapPath:result.mapPath});
  assert.ok(JSON.parse(readback.stdout).result.graphs.find(g=>g.id===graphId).nodeCount>0);
  assert.deepEqual(fs.readFileSync(mapPath),original);
});

test('relative Unicode paths with spaces and BOM work, with a separate JSON output file',()=>{
  const output='结果 空格.json';
  const run=call('scene_get_level_settings',{mapPath},'--output',output);
  assert.equal(run.status,0,run.stderr);
  const receipt=JSON.parse(run.stdout);
  assert.equal(receipt.outputFile,path.join(directory,output));
  const bytes=fs.readFileSync(receipt.outputFile,'utf8');
  assert.equal(receipt.bytes,Buffer.byteLength(bytes));
  assert.equal(JSON.parse(bytes).isError,false);
  assert.equal(call('scene_set_level_settings',{mapPath,aggroMode:'custom'},'--output',output).status,2);
  assert.equal(fs.readFileSync(receipt.outputFile,'utf8'),bytes);
  assert.deepEqual(fs.readFileSync(mapPath),original);
});

test('achievement CLI updates a CN 7.2 copy and reads back the bound native serial',()=>{
  fs.mkdirSync(workspace,{recursive:true});
  const source=path.join(workspace,'成就源存档.gil');
  fs.copyFileSync(path.join(root,'tests/fixtures/editor-2026-11-18-terrain-sample.gil'),source);
  const sourceSha256='c33a11a52a8cdc3878cf4ad89edfdfb6b1f2fd4a0ac502fda83308df9f3359b7';
  const mapping={sourceSha256,levelIdentity:'1073742706',configVersion:'cli-1',serials:[{key:'test.achievement',serial:2}]};
  const definitions=[{key:'test.achievement',name:'成就回读',threshold:8,description:'EXP desc'}];
  const args={mapPath:source,testCopyConfirmed:true,mapping,definitions};
  const written=call('scene_apply_achievements',args);
  assert.equal(written.status,0,written.stdout||written.stderr);
  const {result}=JSON.parse(written.stdout);
  assert.deepEqual(result.changes,[{key:'test.achievement',serial:2,fields:['name','threshold','description']}]);

  const readback=call('scene_inspect_achievements',{mapPath:result.mapPath});
  assert.equal(readback.status,0,readback.stdout||readback.stderr);
  const observed=JSON.parse(readback.stdout).result;
  assert.equal(observed.levelIdentity,'1073742706');
  assert.deepEqual(observed.configuration.ordinary[0],{
    serial:2,name:'成就回读',rarity:'gold',rarityCode:1,threshold:8,description:'EXP desc'
  });

  const roundtripArgs={
    candidate:{mapPath:source,sourceSha256,levelIdentity:mapping.levelIdentity},
    readback:{mapPath:result.mapPath,sourceSha256:observed.sourceSha256,levelIdentity:observed.levelIdentity},
  };
  const compared=call('scene_compare_achievement_roundtrip',roundtripArgs);
  assert.equal(compared.status,0,compared.stdout||compared.stderr);
  const comparison=JSON.parse(compared.stdout).result;
  assert.equal(comparison.status,'changed');
  assert.deepEqual(comparison.ordinary,{added:[],removed:[],changed:[2]});
  const invalid=call('scene_compare_achievement_roundtrip',{...roundtripArgs,outputName:'unexpected'});
  assert.equal(invalid.status,1,invalid.stdout||invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).isError,true);

  const repeated=call('scene_apply_achievements',{...args,mapPath:result.mapPath,mapping:result.mapping});
  assert.equal(repeated.status,0,repeated.stdout||repeated.stderr);
  assert.deepEqual(JSON.parse(repeated.stdout).result.changes,[]);
  const stale=call('scene_apply_achievements',{...args,mapPath:result.mapPath});
  assert.equal(stale.status,1,stale.stdout||stale.stderr);
  assert.equal(JSON.parse(stale.stdout).result.error.code,'ACHIEVEMENT_SOURCE_CHANGED');
  const untouched=call('scene_inspect_achievements',{mapPath:source});
  assert.equal(untouched.status,0,untouched.stdout||untouched.stderr);
  assert.equal(JSON.parse(untouched.stdout).result.sourceSha256,sourceSha256);
});

test('a lost Core reply after a copy write requires readback and sends no duplicate write',()=>{
  const preload=path.join(directory,'lose-reply.mjs');
  const argsPath=path.join(directory,'change.json');
  const dispatched=path.join(directory,'dispatched.txt');
  const outputName='lost-reply';
  fs.writeFileSync(argsPath,JSON.stringify({mapPath,aggroMode:'custom',outputName}));
  // Let the real Core finish and drop only that reply in the MCP proxy.
  fs.writeFileSync(preload,`import fs from 'node:fs';
    if(process.argv[1]===${JSON.stringify(path.join(root,'src/server.mjs'))}){
      const fetchCore=globalThis.fetch;
      globalThis.fetch=async (url,options)=>{
        const request=JSON.parse(options.body);
        if(request.op!=='tool'||request.arguments?.outputName!==${JSON.stringify(outputName)})return fetchCore(url,options);
        const response=await fetchCore(url,options);
        await response.arrayBuffer();
        fs.appendFileSync(${JSON.stringify(dispatched)},'sent\\n');
        throw new TypeError('simulated loss of Core reply');
      };
    }`);
  const nodeOptions=[env.NODE_OPTIONS,`--import=${pathToFileURL(preload).href}`].filter(Boolean).join(' ');
  const run=runCli(['call','scene_set_level_settings',argsPath],{...env,NODE_OPTIONS:nodeOptions});
  assert.equal(run.status,4,run.stderr);
  const output=JSON.parse(run.stdout);
  assert.equal(output.status,'unknown');
  assert.equal(output.result.error.code,'CORE_UNAVAILABLE');
  assert.match(output.next,/read back.*before retrying/);
  assert.equal(fs.readFileSync(dispatched,'utf8'),'sent\n');
  const copy=path.join(workspace,'scenes','saves',outputName+'.gil');
  const readback=plainCall('scene_get_level_settings',{mapPath:copy});
  assert.equal(JSON.parse(readback.stdout).result.aggroMode,'custom');
  assert.deepEqual(fs.readFileSync(mapPath),original);
});
