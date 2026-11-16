import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,mkdir,writeFile,readFile,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createLocalVoice} from '../lib/ai-local-voice.mjs';

function wave(durationMs=1500){
  const dataBytes=durationMs*32,bytes=Buffer.alloc(44+dataBytes);
  bytes.write('RIFF',0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(16000,24);bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(dataBytes,40);return bytes;
}
async function until(check){
  const deadline=Date.now()+3000;
  while(!check()){if(Date.now()>deadline)throw Error('fixture did not advance');await new Promise(resolve=>setImmediate(resolve));}
}
async function fixture(t,options={}){
  const root=await mkdtemp(path.join(tmpdir(),'ong-ba-local-'));
  assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));assert.match(path.basename(root),/^ong-ba-local-/);
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dataDir=path.join(root,'runtime'),cacheDir=path.join(root,'models'),python=path.join(root,'venv','python.exe');
  await Promise.all([mkdir(dataDir,{recursive:true}),mkdir(cacheDir,{recursive:true}),mkdir(path.dirname(python),{recursive:true}),mkdir(path.join(root,'scripts'),{recursive:true})]);
  await Promise.all([writeFile(python,''),writeFile(path.join(root,'scripts','local-voice-worker.py'),'# mock')]);
  const config={enabled:true,python,cacheDir};
  const saveConfig=value=>writeFile(path.join(dataDir,'local-voice.json'),JSON.stringify(value));
  if(!options.noConfig)await saveConfig(config);
  const children=[],requests=[],statuses=[];
  function spawnImpl(command,args,settings){
    const child=new EventEmitter();Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),killed:0,command,args,settings});
    child.outputDir=args[args.indexOf('--output-dir')+1];
    child.kill=()=>{child.killed++;child.emit('close',-1);return true;};
    child.message=data=>child.stdout.write(JSON.stringify(data)+'\n');
    child.ready=(overrides={})=>child.message({type:'ready',provider:'local',voice:'Ông Ba ngoại tuyến',...overrides});
    child.complete=async(request,overrides={},bytes=wave())=>{
      await writeFile(path.join(child.outputDir,`${request.id}.wav`),bytes);
      child.message({id:request.id,ok:true,filename:`${request.id}.wav`,durationMs:1500,completed:true,provider:'local',voice:'Ông Ba ngoại tuyến',...overrides});
    };
    let buffer='';
    child.stdin.on('data',chunk=>{
      buffer+=chunk.toString('utf8');let end;
      while((end=buffer.indexOf('\n'))>=0){
        const request=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);requests.push({child,request});
        if(options.onRequest)void options.onRequest(child,request);
        else if(!options.hang)void child.complete(request);
      }
    });
    children.push(child);
    setImmediate(()=>{if(!options.noReady){if(options.readyOutput)options.readyOutput(child);else child.ready();}});
    return child;
  }
  // Successful protocol tests still perform real NTFS reads/writes. Their time
  // budget must tolerate parallel suites and antivirus scans on Windows.
  const manager=createLocalVoice({root,dataDir,spawnImpl,timeoutMs:2000,startupTimeoutMs:2000,onStatus:()=>statuses.push(true),...options.managerOptions});
  t.after(()=>manager.dispose());
  return{root,dataDir,config,saveConfig,children,requests,statuses,manager,options};
}

async function cudaConfig(f){
  const modelDir=path.join(f.root,'.runtime','cuda','models'),referenceFile=path.join(f.root,'.runtime','cuda','reference.npz');
  await mkdir(modelDir,{recursive:true});await writeFile(referenceFile,'mock reference');
  return {...f.config,backend:'cuda',modelDir,referenceFile};
}

test('missing, disabled or malformed private configuration never spawns a model worker',async t=>{
  const f=await fixture(t,{noConfig:true});
  assert.equal(await f.manager.warmup(),false);assert.equal(f.children.length,0);assert.equal(f.manager.status().configured,false);
  await f.saveConfig({...f.config,enabled:false});assert.equal(await f.manager.warmup(),false);
  await f.saveConfig({...f.config,python:'relative-python.exe'});assert.equal(await f.manager.warmup(),false);
  assert.equal((await f.manager.synthesize('Xin chào.')).audioUrl,null);assert.equal(f.children.length,0);
});
test('one persistent hidden worker accepts JSONL text after warmup and validates its complete WAV',async t=>{
  const f=await fixture(t);
  const [first,second]=await Promise.all([f.manager.warmup(),f.manager.warmup()]);
  assert.equal(first,true);assert.equal(second,true);assert.equal(f.children.length,1);
  const child=f.children[0];assert.equal(child.command,f.config.python);assert.equal(child.settings.shell,false);assert.equal(child.settings.windowsHide,true);
  assert.equal(child.settings.env.HF_HUB_OFFLINE,'1');assert.equal(child.settings.env.TRANSFORMERS_OFFLINE,'1');assert.equal(child.args.at(-1),'2');
  const result=await f.manager.synthesize('Ông mời con uống trà.');
  assert.match(result.filename,/^[a-f0-9-]{36}\.wav$/);assert.equal(result.audioUrl,`/api/ai/audio/${result.filename}`);
  assert.equal(result.durationMs,1500);assert.equal(result.completed,true);assert.equal(result.provider,'local');
  assert.equal(f.requests[0].request.text,'Ông mời con uống trà.');
  assert.equal(f.manager.status().ready,true);assert.equal(f.manager.status().busy,false);
  assert.equal(f.manager.status().backend,'cpu');assert.equal(f.manager.status().computeDevice,'cpu');assert.equal(f.manager.status().warming,false);
  assert.equal(result.computeDevice,'cpu');assert.equal(child.args.includes('--backend'),false);
  assert.equal((await f.manager.synthesize('Câu tiếp theo.')).completed,true);assert.equal(f.children.length,1);
  assert.ok(f.statuses.length>=4);
  await f.manager.reset();assert.equal((await readFile(path.join(child.outputDir,result.filename))).length,wave().length,'root owns completed cache files');
});
test('fragmented UTF-8 JSONL and bounded stray SDK logs do not corrupt the readiness protocol',async t=>{
  const f=await fixture(t,{readyOutput:child=>{
    child.stdout.write('x'.repeat(5000));child.stdout.write('\nSDK warming\n{invalid}\n');
    const bytes=Buffer.from(JSON.stringify({type:'ready',provider:'local',voice:'Ông Ba ngoại tuyến'})+'\n'),split=bytes.indexOf(Buffer.from('Ô'))+1;
    child.stdout.write(bytes.subarray(0,split));child.stdout.write(bytes.subarray(split));
    child.stderr.write('private diagnostic must not be exposed');
  }});
  assert.equal(await f.manager.warmup(),true);assert.equal(f.manager.status().voice,'Ông Ba ngoại tuyến');
  assert.doesNotMatch(JSON.stringify(f.manager.status()),/diagnostic|SDK warming/);
  assert.equal((await f.manager.synthesize('Chào con.')).completed,true);
});
test('concurrent inference has no backlog while an active request is waiting',async t=>{
  const f=await fixture(t,{hang:true}),first=f.manager.synthesize('Câu đầu.');
  await until(()=>f.requests.length===1);
  const second=await f.manager.synthesize('Câu thứ hai.');assert.equal(second.audioUrl,null);assert.match(second.error,/câu trước/);
  assert.equal(f.requests.length,1);await f.children[0].complete(f.requests[0].request);assert.equal((await first).completed,true);
});
test('an inference timeout kills only the owned worker and the next request starts a fresh worker',async t=>{
  const f=await fixture(t,{hang:true,managerOptions:{timeoutMs:1000}});
  assert.equal((await f.manager.synthesize('Câu chờ quá lâu.')).audioUrl,null);assert.ok(f.children[0].killed>=1);assert.equal(f.manager.status().ready,false);
  assert.equal(f.manager.status().lastErrorCode,'INFERENCE_TIMEOUT');assert.ok(f.manager.status().lastInferenceMs>=900);
  f.options.hang=false;const recovered=await f.manager.synthesize('Câu mới.');assert.equal(recovered.completed,true,JSON.stringify(f.manager.status()));assert.equal(f.children.length,2);
});
test('a startup timeout is bounded and does not restart until explicitly requested',async t=>{
  const f=await fixture(t,{noReady:true,managerOptions:{startupTimeoutMs:1000}});
  assert.equal(await f.manager.warmup(),false);assert.equal(f.children.length,1);assert.ok(f.children[0].killed>=1);
  assert.equal(f.manager.status().lastErrorCode,'STARTUP_TIMEOUT');assert.ok(f.manager.status().lastStartupMs>=900);
  await new Promise(resolve=>setTimeout(resolve,35));assert.equal(f.children.length,1);
  f.options.noReady=false;assert.equal(await f.manager.warmup(),true);assert.equal(f.children.length,2);
});
test('a worker crash settles active inference safely without leaking stderr and can restart',async t=>{
  const f=await fixture(t,{hang:true}),pending=f.manager.synthesize('Đang nói.');await until(()=>f.requests.length===1);
  f.children[0].stderr.write('private raw traceback');f.children[0].emit('close',1);
  assert.equal((await pending).audioUrl,null);assert.doesNotMatch(f.manager.status().lastError,/traceback|private/);
  assert.equal(f.manager.status().lastErrorCode,'WORKER_EXIT');
  f.options.hang=false;const recovered=await f.manager.synthesize('Nói lại.');assert.equal(recovered.completed,true,JSON.stringify(f.manager.status()));assert.equal(f.children.length,2);
});
test('late IDs are ignored and only the matching request can complete',async t=>{
  const f=await fixture(t,{hang:true}),pending=f.manager.synthesize('Đúng người đúng câu.');await until(()=>f.requests.length===1);
  const {request,child}=f.requests[0];child.message({id:'11111111-1111-1111-1111-111111111111',ok:true,filename:'unrelated.wav',completed:true,provider:'local'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(f.manager.status().busy,true);
  await child.complete(request);assert.equal((await pending).completed,true);
});
test('path traversal, mismatched filenames and malformed WAV bytes are rejected and removed',async t=>{
  const f=await fixture(t,{hang:true});
  assert.equal((await f.manager.synthesize('Xin chào.','../state.json')).audioUrl,null);assert.equal(f.children.length,0);
  const cases=[{reply:{filename:'../state.json'}},{reply:{filename:'11111111-1111-1111-1111-111111111111.wav'}},{reply:{completed:false}},{reply:{durationMs:999999}},{bytes:Buffer.alloc(3000)},{bytes:wave().subarray(0,3000)},{reply:{durationMs:2500}}];
  for(const item of cases){
    const before=f.requests.length,pending=f.manager.synthesize('Xin chào.');await until(()=>f.requests.length>before);
    const {child,request}=f.requests.at(-1);await child.complete(request,item.reply||{},item.bytes||wave());
    assert.equal((await pending).audioUrl,null);await assert.rejects(readFile(path.join(child.outputDir,`${request.id}.wav`)));
  }
});
test('reset cancels warmup and active inference; stale messages never resurrect audio',async t=>{
  const f=await fixture(t,{noReady:true,hang:true}),warmup=f.manager.warmup();await until(()=>f.children.length===1);
  await f.manager.reset();assert.equal(await warmup,false);f.children[0].ready();assert.equal(f.manager.status().ready,false);
  f.options.noReady=false;
  const pending=f.manager.synthesize('Câu trước khi xóa.');await until(()=>f.requests.length===1);
  const old=f.requests[0];await f.manager.reset();assert.equal((await pending).audioUrl,null);
  old.child.message({id:old.request.id,ok:true,filename:`${old.request.id}.wav`,durationMs:1500,completed:true,provider:'local'});
  assert.equal(f.manager.status().ready,false);assert.equal(f.manager.status().busy,false);
  f.options.hang=false;assert.equal((await f.manager.synthesize('Câu sau khi xóa.')).completed,true);
});
test('dispose stops its worker and permanently prevents later startup',async t=>{
  const f=await fixture(t);assert.equal(await f.manager.warmup(),true);f.manager.dispose();
  assert.ok(f.children[0].killed>=1);assert.equal(await f.manager.warmup(),false);assert.equal((await f.manager.synthesize('Không phát.')).audioUrl,null);assert.equal(f.children.length,1);
});

test('CUDA configuration passes only validated model and reference paths while status stays public',async t=>{
  const f=await fixture(t,{readyOutput:child=>child.ready({computeDevice:'cuda'})});
  const config=await cudaConfig(f);await f.saveConfig(config);
  assert.equal(await f.manager.warmup(),true);
  const child=f.children[0],arg=name=>child.args[child.args.indexOf(name)+1];
  assert.equal(arg('--backend'),'cuda');assert.equal(arg('--model-dir'),config.modelDir);assert.equal(arg('--reference-file'),config.referenceFile);
  assert.equal(arg('--cache-dir'),f.config.cacheDir);assert.equal(arg('--threads'),'2');
  assert.equal(f.manager.status().backend,'cuda');assert.equal(f.manager.status().computeDevice,'cuda');assert.equal(f.manager.status().warming,false);
  assert.equal(JSON.stringify(f.manager.status()).includes(f.root),false);
});

test('unsupported backends and CUDA paths outside the project runtime never spawn a worker',async t=>{
  const f=await fixture(t),config=await cudaConfig(f);
  for(const fields of [{backend:'gpu'},{backend:null},{modelDir:'relative-models'},{referenceFile:'relative.npz'},{modelDir:f.config.cacheDir},{referenceFile:f.config.python},{modelDir:config.referenceFile},{referenceFile:config.modelDir},{modelDir:path.join(f.root,'.runtime','missing')},{referenceFile:path.join(f.root,'.runtime','missing.npz')}]){
    await f.saveConfig({...config,...fields});assert.equal(await f.manager.warmup(),false);assert.equal(f.manager.status().configured,false);assert.equal(f.manager.status().warming,false);
  }
  assert.equal(f.children.length,0);
});

test('a runtime junction cannot redirect CUDA model loading outside the runtime',async t=>{
  const f=await fixture(t),config=await cudaConfig(f),link=path.join(f.root,'.runtime','outside-models');
  try{await symlink(f.config.cacheDir,link,process.platform==='win32'?'junction':'dir');}
  catch(error){if(['EPERM','EACCES','ENOSYS'].includes(error.code)){t.skip('junction creation unavailable');return;}throw error;}
  await f.saveConfig({...config,modelDir:link});assert.equal(await f.manager.warmup(),false);assert.equal(f.children.length,0);
});

test('startup uses CPU twenty seconds or CUDA sixty seconds while inference remains fourteen',async t=>{
  const cpuTimers=[],gpuTimers=[];
  const fakeTimer=records=>(callback,delay)=>{const timer={callback,delay};records.push(timer);return timer;};
  const clearTimer=timer=>{if(timer)timer.cleared=true;};
  const cpu=await fixture(t,{noReady:true,managerOptions:{startupTimeoutMs:undefined,setTimeoutImpl:fakeTimer(cpuTimers),clearTimeoutImpl:clearTimer}});
  const cpuStartup=cpu.manager.warmup();await until(()=>cpuTimers.length===1);
  assert.equal(cpuTimers[0].delay,20000);assert.equal(cpu.manager.status().warming,true);
  cpuTimers[0].callback();assert.equal(await cpuStartup,false);assert.equal(cpu.manager.status().warming,false);
  const gpu=await fixture(t,{hang:true,noReady:true,managerOptions:{startupTimeoutMs:undefined,cudaStartupTimeoutMs:undefined,timeoutMs:undefined,setTimeoutImpl:fakeTimer(gpuTimers),clearTimeoutImpl:clearTimer}});
  await gpu.saveConfig(await cudaConfig(gpu));const gpuStartup=gpu.manager.warmup();await until(()=>gpuTimers.length===1);
  assert.equal(gpuTimers[0].delay,60000);assert.equal(gpu.manager.status().warming,true);
  gpu.children[0].ready({computeDevice:'cuda'});assert.equal(await gpuStartup,true);assert.equal(gpuTimers[0].cleared,true);assert.equal(gpu.manager.status().warming,false);
  const pending=gpu.manager.synthesize('Ông mời trà.');await until(()=>gpuTimers.length===2);
  assert.equal(gpuTimers[1].delay,14000);gpuTimers[1].callback();assert.equal((await pending).audioUrl,null);assert.equal(gpu.manager.status().lastErrorCode,'INFERENCE_TIMEOUT');
});

test('CUDA preference reports CPU fallback honestly at readiness and after a render',async t=>{
  const initial=await fixture(t,{readyOutput:child=>child.ready({computeDevice:'cpu'})});
  await initial.saveConfig(await cudaConfig(initial));assert.equal(await initial.manager.warmup(),true);
  assert.equal(initial.manager.status().backend,'cuda');assert.equal(initial.manager.status().computeDevice,'cpu');
  const f=await fixture(t,{hang:true,readyOutput:child=>child.ready({computeDevice:'cuda'})});
  await f.saveConfig(await cudaConfig(f));assert.equal(await f.manager.warmup(),true);
  const pending=f.manager.synthesize('Ông mời trà.');await until(()=>f.requests.length===1);
  await f.children[0].complete(f.requests[0].request,{computeDevice:'cpu'});
  assert.equal((await pending).computeDevice,'cpu');assert.equal(f.manager.status().computeDevice,'cpu');assert.equal(f.manager.status().backend,'cuda');assert.equal(f.children.length,1);
});

test('only whitelisted compute devices can mark readiness or deliver an audio result',async t=>{
  const f=await fixture(t,{noReady:true,hang:true}),warmup=f.manager.warmup();await until(()=>f.children.length===1);
  const child=f.children[0];
  for(const computeDevice of ['gpu',null,7,f.root]){child.ready({computeDevice});assert.equal(f.manager.status().ready,false);}
  child.ready({computeDevice:'cuda'});assert.equal(await warmup,true);
  for(const computeDevice of ['gpu',null,7,f.root]){
    const count=f.requests.length,pending=f.manager.synthesize('Xin chào.');await until(()=>f.requests.length>count);
    const request=f.requests.at(-1).request;await child.complete(request,{computeDevice});
    assert.equal((await pending).audioUrl,null);await assert.rejects(readFile(path.join(child.outputDir,`${request.id}.wav`)));
    assert.equal(f.manager.status().computeDevice,'cuda');assert.equal(JSON.stringify(f.manager.status()).includes(f.root),false);
  }
});

test('reset clears CUDA warmup and rejects late device messages',async t=>{
  const f=await fixture(t,{noReady:true});await f.saveConfig(await cudaConfig(f));
  const pending=f.manager.warmup();await until(()=>f.children.length===1);
  assert.equal(f.manager.status().warming,true);await f.manager.reset();assert.equal(await pending,false);
  f.children[0].ready({computeDevice:'cuda'});
  assert.equal(f.manager.status().warming,false);assert.equal(f.manager.status().ready,false);assert.equal(f.manager.status().computeDevice,'cpu');assert.equal(f.manager.status().backend,'cuda');
});
