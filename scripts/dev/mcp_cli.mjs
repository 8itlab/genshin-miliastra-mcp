// A command-line MCP client for one call at a time. See README.md for examples.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ErrorCode} from '@modelcontextprotocol/sdk/types.js';

const root=fileURLToPath(new URL('../../',import.meta.url));
const workspace=process.env.MILIASTRA_WORKSPACE||path.join(root,'workspace','cli');
const usage='usage: tools [--names [keyword]] | schema <tool> | resources | read <uri> | call <tool> [args.json] [imageDir]\n'+
  'Add --output <new.json> after the command to save its full JSON response.';
const exitCodes={ok:0,failed:1,usage:2,partial:3,unknown:4};
const batchProgress=new Map([['write_graphs','written'],['scene_batch','done']]);
const reconcile='Inspect the workspace and read back the save or run status before retrying.';
const writeJson=value=>process.stdout.write(JSON.stringify(value,null,1)+'\n');

function parse(argv){
  const [command,...params]=argv;
  const output=params.at(-2)==='--output'?params.splice(-2)[1]:undefined;
  const [name,filename,imageDir]=params;
  switch(command){
    case 'tools':
      if(!params.length)return {command,output};
      if(name==='--names'&&params.length<=2)return {command,output,names:true,filter:filename};
      break;
    case 'resources':
      if(!params.length)return {command,output};
      break;
    case 'read':
    case 'schema':
      if(name&&params.length===1)return {command,output,name};
      break;
    case 'call': {
      if(!name||params.length>3)break;
      let args={};
      if(filename){
        args=JSON.parse(fs.readFileSync(filename,'utf8').replace(/^\uFEFF/,''));
        if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('Tool arguments must be a JSON object.');
      }
      const images=imageDir||path.join(workspace,'cli-out');
      fs.mkdirSync(images,{recursive:true});
      return {command,output,name,args,images};
    }
  }
  throw new Error('Invalid command or arguments.');
}

function safeJson(text){
  try{return JSON.parse(text);}catch{return text;}
}

function callStatus(tool,response,result){
  if(response.isError)return result?.error?.code==='CORE_UNAVAILABLE'?'unknown':'failed';
  const progress=batchProgress.get(tool);
  if(progress&&result?.failed)return Array.isArray(result[progress])&&result[progress].length?'partial':'failed';
  return 'ok';
}

async function call(client,{name,args,images:imageDir}){
  let response,status;
  try{
    response=await client.callTool({name,arguments:args},undefined,{timeout:1200000});
  }catch(error){
    const rejected=[ErrorCode.InvalidRequest,ErrorCode.MethodNotFound,ErrorCode.InvalidParams].includes(error.code);
    status=rejected?'failed':'unknown';
    response={isError:true,structuredContent:{error:{code:rejected?'MCP_CALL_REJECTED':'MCP_CALL_UNCONFIRMED',
      message:error.message,...(error.code===undefined?{}:{details:{mcpCode:error.code}})}}};
  }
  const content=response.content??[];
  const texts=content.filter(item=>item.type==='text').map(item=>item.text);
  const result=response.structuredContent??(texts.length===1?safeJson(texts[0]):texts);
  status??=callStatus(name,response,result);
  const images=[];
  try{
    for(const item of content){
      if(item.type!=='image')continue;
      const file=path.join(imageDir,randomUUID()+'.jpg');
      fs.writeFileSync(file,Buffer.from(item.data,'base64'),{flag:'wx'});
      images.push(file);
    }
  }catch(error){
    console.error('Could not save all returned images. The tool result is available. '+error.message);
    if(status==='ok')process.exitCode=exitCodes.failed;
  }
  if(process.exitCode===undefined)process.exitCode=exitCodes[status];
  return {isError:!!response.isError,result,images,...(status==='ok'?{}:{status}),
    ...(status==='unknown'?{next:reconcile}:{})};
}

async function toolCatalog(client,options){
  const tools=[];
  let cursor;
  do{
    const page=await client.listTools(cursor?{cursor}:undefined);
    tools.push(...page.tools);
    cursor=page.nextCursor;
  }while(cursor);
  if(options.names)return tools.map(tool=>tool.name).filter(name=>!options.filter||name.includes(options.filter));
  const schemas=tools.map(({name,description,inputSchema})=>({name,description,inputSchema}));
  if(options.command==='tools')return schemas;
  const schema=schemas.find(tool=>tool.name===options.name);
  if(!schema){
    process.exitCode=exitCodes.usage;
    return {error:{code:'UNKNOWN_TOOL',message:`No exposed MCP tool named ${options.name}. Run tools --names.`}};
  }
  return schema;
}

async function execute(argv){
  if(argv.length===1&&['help','--help'].includes(argv[0])){console.log(usage);return;}
  let options,outputFile,outputFd;
  try{
    options=parse(argv);
    if(options.output!==undefined){
      outputFile=path.resolve(options.output);
      outputFd=fs.openSync(outputFile,'wx',0o600);
    }
  }catch(error){
    console.error(error.message+'\n'+usage);
    process.exitCode=exitCodes.usage;
    return;
  }
  const client=new Client({name:'mcp-cli',version:'1'});
  let value;
  try{
    await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/server.mjs')],
      cwd:root,env:{...process.env,MILIASTRA_WORKSPACE:workspace},stderr:'pipe'}));
    switch(options.command){
      case 'tools':
      case 'schema': value=await toolCatalog(client,options);break;
      case 'resources': value={instructions:client.getInstructions(),resources:(await client.listResources()).resources};break;
      case 'read': value=(await client.readResource({uri:options.name})).contents.map(item=>item.text??item);break;
      case 'call': value=await call(client,options);break;
    }
  }catch(error){
    process.exitCode=exitCodes.failed;
    value={error:{code:'MCP_CLIENT_FAILED',message:error.message}};
  }finally{
    await client.close();
  }
  if(outputFd===undefined){writeJson(value);return;}
  const json=JSON.stringify(value,null,1)+'\n';
  try{
    fs.writeFileSync(outputFd,json);
    writeJson({outputFile,bytes:Buffer.byteLength(json),...(value.status?{status:value.status}:{})});
  }catch(error){
    console.error('Could not write the JSON file. The full result follows on stdout. '+error.message);
    if(!process.exitCode)process.exitCode=exitCodes.failed;
    writeJson(value);
  }finally{
    fs.closeSync(outputFd);
  }
}

await execute(process.argv.slice(2));
