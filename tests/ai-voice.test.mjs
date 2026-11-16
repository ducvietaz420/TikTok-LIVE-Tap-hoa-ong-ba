import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createAiVoice} from '../lib/ai-voice.mjs';

async function fixture(t,options={}){
  const dataDir=await mkdtemp(path.join(tmpdir(),'ong-ba-voice-'));let calls=0,received='',lastOptions;const commands=[];
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const spawnImpl=(python,args,opts)=>{
    calls++;lastOptions=opts;commands.push(python);
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{child.emit('close',-1);return true;};
    child.stdin.on('data',data=>{received+=data.toString('utf8');});
    child.stdin.on('end',async()=>{if(options.hang)return;await writeFile(args.at(-1),Buffer.alloc(options.small?5:4096,0x11));child.stdout.write(JSON.stringify({durationMs:4200,completed:!options.incomplete,attempts:options.attempts||1,boundary:options.boundary||'WordBoundary',voice:python==='powershell.exe'?'Microsoft An':undefined}));child.emit('close',options.fail||(options.failNative&&python==='powershell.exe')?1:0);});
    return child;
  };
  const voice=createAiVoice({root:process.cwd(),dataDir,spawnImpl,timeoutMs:250,platform:'linux',...options});
  t.after(()=>voice.dispose());
  return{voice,dataDir,commands,get calls(){return calls;},get received(){return received;},get lastOptions(){return lastOptions;}};
}
test('free voice uses stdin without a shell, caches identical text and serves only generated IDs',async t=>{
  const f=await fixture(t),result=await f.voice.synthesize('Ông mời con uống trà.');
  assert.equal(result.durationMs,4200);assert.match(result.audioUrl,/^\/api\/ai\/audio\/[a-f0-9-]{36}\.mp3$/);
  assert.equal(f.received,'Ông mời con uống trà.');assert.equal(f.lastOptions.shell,false);assert.equal(f.lastOptions.windowsHide,true);
  assert.equal((await f.voice.getAudio(result.audioUrl.split('/').at(-1))).length,4096);
  assert.equal(await f.voice.getAudio('../state.json'),null);assert.equal(await f.voice.getAudio('11111111-1111-1111-1111-111111111111.mp3'),null);
  assert.deepEqual(await f.voice.synthesize('Ông mời con uống trà.'),result);assert.equal(f.calls,1);assert.equal(f.voice.status().ready,true);
});
test('timeout or malformed audio returns a safe fallback and deletes the partial file',async t=>{
  for(const settings of [{hang:true},{small:true},{fail:true}]){
    const f=await fixture(t,settings),result=await f.voice.synthesize('Xin chào.');
    assert.equal(result.audioUrl,null);assert.equal(f.voice.status().ready,false);
    assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.mp3')),[]);
  }
});
test('concurrent synthesis is bounded and a disposed player cannot spawn again',async t=>{
  const f=await fixture(t,{hang:true}),first=f.voice.synthesize('Câu đầu tiên.');
  assert.equal((await f.voice.synthesize('Câu tiếp theo.')).audioUrl,null);
  await first;assert.equal(f.calls,1);f.voice.dispose();
  assert.equal((await f.voice.synthesize('Câu sau khi đóng.')).audioUrl,null);assert.equal(f.calls,1);
});
test('audio cache evicts files and URLs beyond the configured limit',async t=>{
  const f=await fixture(t,{maxFiles:2}),first=await f.voice.synthesize('Một.');
  await f.voice.synthesize('Hai.');await f.voice.synthesize('Ba.');
  assert.equal(((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.mp3'))).length,2);
  assert.equal(await f.voice.getAudio(first.audioUrl.split('/').at(-1)),null);
});
test('reset kills pending synthesis, clears cached audio and permits a fresh request',async t=>{
  const settings={hang:true},f=await fixture(t,settings),old=f.voice.synthesize('Câu cũ.');
  while(!f.calls)await new Promise(resolve=>setImmediate(resolve));
  await f.voice.reset();assert.equal((await old).audioUrl,null);assert.equal(f.voice.status().busy,false);
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.mp3')),[]);
  settings.hang=false;
  const fresh=await f.voice.synthesize('Câu mới.');assert.ok(fresh.audioUrl);
  await f.voice.clear();assert.equal(await f.voice.getAudio(fresh.audioUrl.split('/').at(-1)),null);
});
test('expired speech files cannot be fetched or reused and are removed from disk',async t=>{
  let time=1000;const f=await fixture(t,{now:()=>time,ttlMs:100}),first=await f.voice.synthesize('Chén trà.');
  time=1101;
  assert.equal(await f.voice.getAudio(first.audioUrl.split('/').at(-1)),null);
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.mp3')),[]);
  const next=await f.voice.synthesize('Chén trà.');assert.notEqual(next.audioUrl,first.audioUrl);assert.equal(f.calls,2);
});
test('AI keeps the original Nam Minh voice even on Windows',async t=>{
  const f=await fixture(t,{platform:'win32'}),result=await f.voice.synthesize('Ông Ba bán chịu không?');
  assert.match(result.audioUrl,/\.mp3$/);assert.equal(result.provider,'edge');assert.equal(result.voice,'vi-VN-NamMinhNeural');
  assert.equal(result.rate,'-10%');assert.equal(result.pitch,'-12Hz');
  assert.deepEqual(f.commands,['python']);assert.equal(f.voice.status().provider,'edge');
});

test('Nam Minh errors never silently switch to a different Windows speaker',async t=>{
  const f=await fixture(t,{platform:'win32',fail:true}),result=await f.voice.synthesize('Mời con uống trà.');
  assert.equal(result.audioUrl,null);assert.deepEqual(f.commands,['python']);assert.equal(f.voice.status().voice,'vi-VN-NamMinhNeural');
});

test('verified Nam Minh cache survives restart without retaining the text',async t=>{
  const f=await fixture(t),first=await f.voice.synthesize('Câu giữ trong giọng, không ghi vào chỉ mục.');
  f.voice.dispose();
  const restored=createAiVoice({root:process.cwd(),dataDir:f.dataDir,spawnImpl:()=>{throw Error('cache must not call provider');}});
  t.after(()=>restored.dispose());
  assert.deepEqual(await restored.synthesize('Câu giữ trong giọng, không ghi vào chỉ mục.'),first);
  assert.equal(restored.status().stats.cacheHits,1);
  const index=await readFile(path.join(f.dataDir,'ai-audio','index.json'),'utf8');
  assert.equal(index.includes('Câu giữ'),false);
  await restored.reset();
  assert.equal(await restored.getAudio(first.audioUrl.split('/').at(-1)),null);
});

test('corrupt cache files and incomplete provider streams are never played',async t=>{
  const f=await fixture(t),first=await f.voice.synthesize('Câu đầu.');
  await writeFile(path.join(f.dataDir,'ai-audio',first.audioUrl.split('/').at(-1)),Buffer.from('broken'));
  assert.equal(await f.voice.getAudio(first.audioUrl.split('/').at(-1)),null);
  const next=await f.voice.synthesize('Câu đầu.');assert.ok(next.audioUrl);assert.equal(f.calls,2);
  const invalid=await fixture(t,{incomplete:true});
  assert.equal((await invalid.voice.synthesize('Thiếu đuôi.')).audioUrl,null);
  assert.equal(invalid.voice.status().stats.failures,1);
});

test('provider attempts and internal online retries have distinct diagnostics',async t=>{
  const f=await fixture(t,{attempts:3,boundary:'WordBoundary'});
  await f.voice.synthesize('Ông nhớ con.');
  const status=f.voice.status();assert.equal(status.lastAttempts,1);assert.equal(status.lastEdgeAttempts,3);assert.deepEqual(status.lastProviderChain,['edge']);assert.equal(status.stats.recovered,1);
  assert.equal(status.lastBoundary,'WordBoundary');assert.equal(status.voice,'vi-VN-NamMinhNeural');
});

function localProvider(options={}){
  let dataDir,ready=true,busy=false,calls=0,resets=0,warmups=0;
  const pending=[],files=[];
  return{
    bind:value=>{dataDir=value;},
    warmup:async()=>{warmups++;ready=true;return true;},
    status:()=>({configured:true,ready,busy,computeDevice:options.computeDevice||'cpu'}),
    reset:async()=>{resets++;busy=false;ready=false;},
    dispose(){},
    async synthesize(text){
      calls++;busy=true;
      if(options.fail){busy=false;return{audioUrl:null,error:'local unavailable'};}
      if(options.hang&&calls===1)await new Promise(resolve=>pending.push(resolve));
      const filename=randomUUID()+'.wav',bytes=Buffer.alloc(4096);bytes.write('RIFF');bytes.write('WAVE',8);
      files.push(filename);
      await writeFile(path.join(dataDir,'ai-audio',filename),bytes);busy=false;
      return{audioUrl:'/api/ai/audio/'+filename,filename,durationMs:3200,completed:true,provider:'local',voice:'Ông Ba · mô phỏng cục bộ'};
    },
    release:()=>pending.shift()?.(),
    get calls(){return calls;},get resets(){return resets;},get warmups(){return warmups;},get files(){return [...files];},
  };
}
async function until(check){const end=Date.now()+1000;while(!check()){if(Date.now()>end)throw Error('fixture did not advance');await new Promise(resolve=>setImmediate(resolve));}}

test('chat uses the approved local voice once and never starts online speech on success',async t=>{
  const local=localProvider(),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const result=await f.voice.synthesize('Con hỏi thì ông trả lời liền.',{priority:'chat'});
  assert.equal(result.provider,'local');assert.equal(local.calls,1);assert.equal(f.calls,0);
  assert.equal(f.voice.status().lastAttempts,1);assert.equal(f.voice.status().lastEdgeAttempts,0);assert.deepEqual(f.voice.status().lastProviderChain,['local']);
  assert.equal(f.voice.status().stats.localPrimary,1);assert.equal(f.voice.status().stats.localFallbacks,0);
  const cached=await f.voice.synthesize('Con hỏi thì ông trả lời liền.',{priority:'chat'});
  assert.deepEqual(cached,result);assert.equal(local.calls,1);assert.equal(f.calls,0);assert.equal(f.voice.status().lastAttempts,0);assert.deepEqual(f.voice.status().lastProviderChain,[]);
});

test('a failed local chat voice tries online once and does not invoke local twice',async t=>{
  const local=localProvider({fail:true}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const result=await f.voice.synthesize('Ông nghe con hỏi.',{priority:'chat'});
  assert.equal(result.provider,'edge');assert.equal(local.calls,1);assert.equal(f.calls,1);
  assert.equal(f.voice.status().lastAttempts,2);assert.deepEqual(f.voice.status().lastProviderChain,['local','edge']);
});

test('a chat online fallback is capped at three seconds even with a larger normal timeout',async t=>{
  const local=localProvider({fail:true}),f=await fixture(t,{localVoice:local,hang:true,timeoutMs:6000});local.bind(f.dataDir);
  const start=Date.now(),result=await f.voice.synthesize('Câu này không chờ mạng lâu.',{priority:'chat'}),elapsed=Date.now()-start;
  assert.equal(result.audioUrl,null);assert.equal(local.calls,1);assert.equal(f.calls,1);assert.ok(elapsed<4000,`chat fallback waited ${elapsed}ms`);
});

test('normal situation speech keeps the original online-first order',async t=>{
  const local=localProvider(),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const result=await f.voice.synthesize('Gió vừa thổi qua mấy chai nước.');
  assert.equal(result.provider,'edge');assert.equal(f.calls,1);assert.equal(local.calls,0);assert.deepEqual(f.voice.status().lastProviderChain,['edge']);
});

test('interrupt cancels online work while preserving cached clips, counters and an idle warmed model',async t=>{
  const settings={localVoice:localProvider()},f=await fixture(t,settings);settings.localVoice.bind(f.dataDir);
  const cached=await f.voice.synthesize('Câu đã có trong bộ nhớ.');settings.hang=true;
  const pending=f.voice.synthesize('Câu online cần hủy.');await until(()=>f.calls===2);
  await f.voice.interrupt();assert.equal((await pending).cancelled,true);
  assert.equal(settings.localVoice.resets,0);assert.equal(f.voice.status().stats.failures,0);assert.equal(f.voice.status().stats.cancelled,1);assert.equal(f.voice.status().stats.successes,1);
  assert.ok(await f.voice.getAudio(cached.audioUrl.split('/').at(-1)));
  const before=settings.localVoice.warmups;await f.voice.interrupt();assert.equal(settings.localVoice.warmups,before);assert.equal(settings.localVoice.resets,0);
  assert.deepEqual(await f.voice.synthesize('Câu đã có trong bộ nhớ.',{priority:'chat'}),cached);
});

test('abort signals stop pending local speech and late local files cannot enter the cache',async t=>{
  const local=localProvider({hang:true}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const controller=new AbortController(),pending=f.voice.synthesize('Câu bị bình luận mới ngắt.',{priority:'chat',signal:controller.signal});
  await until(()=>local.calls===1);controller.abort();assert.equal((await pending).cancelled,true);await f.voice.interrupt();
  assert.equal(local.resets,1);assert.equal(f.calls,0);assert.equal(f.voice.status().stats.failures,0);
  local.release();await new Promise(resolve=>setTimeout(resolve,15));
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.wav')),[]);
});

test('a new chat waits for an ongoing interruption instead of failing busy',async t=>{
  const local=localProvider({hang:true}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const old=f.voice.synthesize('Câu cũ.',{priority:'chat'});await until(()=>local.calls===1);
  const stopping=f.voice.interrupt(),next=f.voice.synthesize('Câu mới.',{priority:'chat'});
  assert.equal((await old).cancelled,true);await stopping;assert.equal((await next).provider,'local');assert.equal(local.calls,2);assert.equal(f.calls,0);
  local.release();await new Promise(resolve=>setTimeout(resolve,15));
});

test('interrupted CUDA finishes within grace, discards its WAV and keeps the next chat warm',async t=>{
  const local=localProvider({hang:true,computeDevice:'cuda'}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const cached=await f.voice.synthesize('Câu gốc đã có sẵn.');
  const old=f.voice.synthesize('Câu tình huống vừa bị ngắt.',{priority:'chat'});await until(()=>local.calls===1);
  const warmups=local.warmups,stopping=f.voice.interrupt(),next=f.voice.synthesize('Trả lời bình luận mới.',{priority:'chat'});
  assert.equal((await old).cancelled,true);assert.equal(local.resets,0);assert.equal(local.calls,1);
  local.release();await stopping;
  assert.equal((await next).provider,'local');assert.equal(local.calls,2);assert.equal(local.resets,0);assert.equal(local.warmups,warmups);
  assert.equal(await f.voice.getAudio(local.files[0]),null);
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.wav')),local.files.slice(1));
  assert.ok(await f.voice.getAudio(cached.audioUrl.split('/').at(-1)));assert.equal(f.voice.status().stats.cancelled,1);assert.equal(f.voice.status().stats.failures,0);
});

test('an abort signal also preserves CUDA when its canceled inference finishes promptly',async t=>{
  const local=localProvider({hang:true,computeDevice:'cuda'}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const controller=new AbortController(),old=f.voice.synthesize('Câu cũ bị hủy.',{priority:'chat',signal:controller.signal});
  await until(()=>local.calls===1);controller.abort();assert.equal((await old).cancelled,true);
  local.release();await f.voice.interrupt();assert.equal(local.resets,0);
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.wav')),[]);
});

test('a hung CUDA inference is reset after bounded grace and never cached later',async t=>{
  const local=localProvider({hang:true,computeDevice:'cuda'}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const old=f.voice.synthesize('CUDA không hoàn tất.',{priority:'chat'});await until(()=>local.calls===1);
  const started=Date.now(),stopping=f.voice.interrupt();assert.equal((await old).cancelled,true);assert.equal(local.resets,0);
  await stopping;const elapsed=Date.now()-started;
  assert.equal(local.resets,1);assert.ok(elapsed>=800&&elapsed<2000,`grace took ${elapsed}ms`);
  assert.equal((await f.voice.synthesize('Câu mới sau khi khởi động lại.',{priority:'chat'})).provider,'local');
  local.release();await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(await f.voice.getAudio(local.files.at(-1)),null);
});

test('full reset bypasses CUDA grace and kills the worker immediately',async t=>{
  const local=localProvider({hang:true,computeDevice:'cuda'}),f=await fixture(t,{localVoice:local});local.bind(f.dataDir);
  const old=f.voice.synthesize('Câu sẽ xóa toàn bộ.',{priority:'chat'});await until(()=>local.calls===1);
  const stopping=f.voice.interrupt();assert.equal((await old).cancelled,true);assert.equal(local.resets,0);
  const reset=f.voice.reset();assert.equal(local.resets,1,'full reset starts provider reset without waiting for grace');
  await reset;await stopping;assert.equal(local.resets,1);assert.equal(local.warmups,1);
  local.release();await new Promise(resolve=>setTimeout(resolve,15));
  assert.deepEqual((await readdir(path.join(f.dataDir,'ai-audio'))).filter(name=>name.endsWith('.wav')),[]);
});

test('the approved local clone reads the same reply when original Nam Minh fails',async t=>{
  let textReceived='',resets=0;
  const local={warmup:async()=>true,status:()=>({configured:true,ready:true,busy:false}),reset:async()=>{resets++;},dispose(){},synthesize:async text=>{
    textReceived=text;const filename=randomUUID()+'.wav';
    const bytes=Buffer.alloc(4096);bytes.write('RIFF');bytes.write('WAVE',8);
    await writeFile(path.join(f.dataDir,'ai-audio',filename),bytes);
    return{audioUrl:'/api/ai/audio/'+filename,filename,durationMs:3200,completed:true,provider:'local',voice:'Ông Ba · mô phỏng cục bộ'};
  }};
  const f=await fixture(t,{fail:true,localVoice:local});
  const result=await f.voice.synthesize('Ông nhớ chuyện con vừa kể.');
  assert.equal(textReceived,'Ông nhớ chuyện con vừa kể.');assert.equal(result.provider,'local');
  assert.match(result.audioUrl,/\.wav$/);assert.match(result.voice,/mô phỏng/);assert.equal(f.voice.status().stats.localFallbacks,1);
  const audio=await f.voice.getAudio(result.audioUrl.split('/').at(-1));assert.equal(audio.toString('ascii',0,4),'RIFF');
  f.voice.dispose();
  const restored=createAiVoice({root:process.cwd(),dataDir:f.dataDir,localVoice:local,spawnImpl:()=>{throw Error('cached clone must not synthesize');}});
  t.after(()=>restored.dispose());
  assert.deepEqual(await restored.synthesize('Ông nhớ chuyện con vừa kể.'),result);
  await restored.reset();assert.equal(resets,1);assert.equal(await restored.getAudio(result.audioUrl.split('/').at(-1)),null);
});
