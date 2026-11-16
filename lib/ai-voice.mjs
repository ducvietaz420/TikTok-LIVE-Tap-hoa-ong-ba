import { spawn } from 'node:child_process';
import { mkdir, readFile, unlink, readdir, stat, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createLocalVoice } from './ai-local-voice.mjs';

const TOKEN = /^[a-f0-9-]{36}\.(?:mp3|wav)$/;
const UNAVAILABLE = 'Chưa tạo được câu nói mới bằng giọng online hoặc dự phòng trên máy. Ông sẽ dùng lời thoại gốc có sẵn.';
const PROFILE = 'vi-VN-NamMinhNeural|-10%|-12Hz|vieneu-3.8.4-greeting01|complete-v3';

/** Edge's online Vietnamese voice needs no paid TTS key. All text travels over stdin. */
export function createAiVoice({root, dataDir, python = process.env.PYTHON || 'python', spawnImpl = spawn,
  timeoutMs = 26000, maxFiles = 40, ttlMs = 20 * 60 * 1000, now = Date.now, onStatus = () => {}, localVoice: injectedLocalVoice, prewarm = true} = {}) {
  const cacheDir = path.join(dataDir, 'ai-audio');
  const entries = new Map(), byText = new Map();
  let ready = false, lastError = '', activeJob = null, generation = 0, clearing = false, disposed = false, initializationError = false;
  let lastAttempts = 0, lastEdgeAttempts = 0, lastProviderChain = [], lastBoundary = '', lastLatencyMs = 0, lastErrorCode = '', indexWrites = Promise.resolve(), interruption = null, interruptedJob = null;
  const stats = {requests:0,successes:0,failures:0,recovered:0,cacheHits:0,localFallbacks:0,localPrimary:0,cancelled:0};
  let provider = 'edge', voiceName = 'vi-VN-NamMinhNeural';
  const localVoice=injectedLocalVoice||createLocalVoice({root,dataDir,onStatus:()=>emit()});
  if(prewarm)void Promise.resolve(localVoice.warmup?.()).catch(()=>{});
  const initialization = mkdir(cacheDir, {recursive: true}).then(async () => {
    // Retain verified, unexpired audio through a restart; never persist the spoken text.
    let index = [];
    try { const saved=JSON.parse(await readFile(path.join(cacheDir,'index.json'),'utf8'));if(saved.profile===PROFILE&&Array.isArray(saved.entries))index=saved.entries.slice(-Math.max(1,maxFiles)); } catch {}
    for (const item of index) {
      if(!item||typeof item!=='object')continue;
      if(!TOKEN.test(item.filename)||!/^[a-f0-9]{64}$/.test(item.hash||'')||!/^[a-f0-9]{64}$/.test(item.digest||'')||!Number.isFinite(item.expires)||item.expires<=now()||item.expires>now()+ttlMs||!Number.isFinite(item.result?.durationMs)||item.result.durationMs<1000||item.result.durationMs>30000)continue;
      try {
        const bytes=await readFile(path.join(cacheDir,item.filename));
        if(bytes.length<2048||bytes.length>4_000_000||createHash('sha256').update(bytes).digest('hex')!==item.digest)continue;
        const local=item.filename.endsWith('.wav')&&item.result.provider==='local';
        if(!local&&(!item.filename.endsWith('.mp3')||item.result.provider!=='edge'))continue;
        const result={audioUrl:`/api/ai/audio/${item.filename}`,durationMs:item.result.durationMs,provider:local?'local':'edge',voice:local?'Ông Ba · mô phỏng cục bộ':'vi-VN-NamMinhNeural',rate:local?null:'-10%',pitch:local?null:'-12Hz'};
        entries.set(item.filename,{hash:item.hash,digest:item.digest,expires:item.expires,result});byText.set(item.hash,item.filename);
      }catch{}
    }
    for (const name of await readdir(cacheDir)) if (/^[a-f0-9-]{36}\.(?:mp3|wav)(?:\.part)?$/.test(name)&&!entries.has(name)) await unlink(path.join(cacheDir, name)).catch(() => {});
    ready=entries.size>0;
    await saveIndex();
  }).catch(() => {initializationError = true;});

  function emit(){try{onStatus();}catch{}}
  function saveIndex(){
    const version=generation;
    const snapshot={profile:PROFILE,entries:[...entries].map(([filename,item])=>({filename,...item}))};
    indexWrites=indexWrites.catch(()=>{}).then(async()=>{
      if(disposed||version!==generation)return;
      const temp=path.join(cacheDir,`index-${randomUUID()}.tmp`);
      try {await writeFile(temp,JSON.stringify(snapshot));if(version!==generation)return;await rename(temp,path.join(cacheDir,'index.json'));}finally{await unlink(temp).catch(()=>{});}
    });
    return indexWrites;
  }

  async function remove(filename) {
    const entry = entries.get(filename);
    if (entry && byText.get(entry.hash) === filename) byText.delete(entry.hash);
    entries.delete(filename);
    await unlink(path.join(cacheDir, filename)).catch(() => {});
  }
  async function prune() {
    let changed=false;
    for (const [filename,entry] of entries) if (entry.expires <= now()) {await remove(filename);changed=true;}
    if(changed)await saveIndex().catch(()=>{});
  }
  const expiryTimer = setInterval(() => {void prune();}, Math.max(100, Math.min(ttlMs, 60000)));
  expiryTimer.unref?.();

  const cancelledResult = () => ({audioUrl:null,cancelled:true,error:''});
  const cancellationError = () => Object.assign(new Error('cancelled'),{cancelled:true});
  function cancelJob(job){
    if(job.cancelled)return;
    job.cancelled=true;stats.cancelled++;job.resolveAbort();job.child?.kill();job.cancel?.();
  }
  function interrupt({prewarm:rewarm=true}={}){
    if(interruption)return interruption;
    const previous=activeJob;
    if(!previous)return Promise.resolve(false);
    const localState=localVoice.status();
    generation++;cancelJob(previous);
    // Cancelling an idle online request must preserve the already warmed local model.
    const cancelLocal=previous.localPending===true||localState.busy===true;
    const finishCuda=cancelLocal&&localState.computeDevice==='cuda'&&previous.localPromise;
    const pending=(async()=>{
      if(finishCuda&&!clearing&&!disposed){
        // Discard the old reply immediately, but let a short GPU render finish so
        // the next comment can reuse its loaded model. Reset/disable bypass this.
        let timer;
        try{await Promise.race([previous.localPromise.catch(()=>{}),new Promise(resolve=>{previous.endGrace=resolve;timer=setTimeout(resolve,900);})]);}
        finally{clearTimeout(timer);previous.endGrace=null;}
      }
      if(cancelLocal&&!previous.localResetCalled&&(!finishCuda||localVoice.status().busy===true)){
        previous.localResetCalled=true;await localVoice.reset?.();
      }
      await previous.done;
      await saveIndex().catch(()=>{});
      if(cancelLocal&&rewarm&&!disposed&&!clearing&&(previous.localResetCalled||!localVoice.status().ready))void Promise.resolve(localVoice.warmup?.()).catch(()=>{});
      return true;
    })();
    interruption=pending;interruptedJob=previous;
    void pending.finally(()=>{if(interruption===pending){interruption=null;interruptedJob=null;}}).catch(()=>{});
    return pending;
  }

  async function reset() {
    clearing = true;
    generation++;
    const previous = activeJob;
    if(previous)cancelJob(previous);
    // A full reset always kills inference immediately, including during grace.
    const interrupted=interruptedJob;
    if(previous)previous.localResetCalled=true;
    if(interrupted)interrupted.localResetCalled=true;
    interrupted?.endGrace?.();
    await localVoice.reset?.();
    if(interruption)await interruption;
    await initialization;
    if (previous) await previous.done;
    entries.clear(); byText.clear();
    try {for (const name of await readdir(cacheDir)) if (/^[a-f0-9-]{36}\.(?:mp3|wav)(?:\.part)?$/.test(name)) await unlink(path.join(cacheDir, name)).catch(() => {});} catch {}
    await saveIndex().catch(()=>{});
    ready=false;lastError = '';lastErrorCode='';lastAttempts=0;lastEdgeAttempts=0;lastProviderChain=[]; clearing = false;emit();
  }

  async function synthesize(value,{priority='normal',signal}={}) {
    const text = String(value || '').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240);
    if(signal?.aborted)return cancelledResult();
    if (!text || disposed || clearing) return {audioUrl: null, error: UNAVAILABLE};
    await initialization;
    if(interruption)await interruption;
    if(signal?.aborted)return cancelledResult();
    if(disposed||clearing)return {audioUrl:null,error:UNAVAILABLE};
    stats.requests++;
    const hash = createHash('sha256').update(PROFILE+'\n'+text).digest('hex');
    const cached = byText.get(hash);
    if (cached && entries.has(cached) && entries.get(cached).expires > now()) {
      const bytes=await getAudio(cached);
      if(signal?.aborted)return cancelledResult();
      if(bytes){const result=entries.get(cached).result;provider=result.provider;voiceName=result.voice;stats.cacheHits++;lastAttempts=0;lastEdgeAttempts=0;lastProviderChain=[];lastLatencyMs=0;lastError='';lastErrorCode='';ready=true;emit();return {...result};}
    }
    if (activeJob) return {audioUrl: null, error: 'Giọng nói đang chuẩn bị câu trước.'};
    const job = {generation,priority:priority==='chat'?'chat':'normal',phase:'preparing',child:null,cancel:null,cancelled:false,done:null,resolveDone:null,abort:null,resolveAbort:null,providers:[],edgeAttempts:0,boundary:'',startedAt:now()};
    job.done = new Promise(resolve => {job.resolveDone = resolve;}); activeJob = job;
    job.abort = new Promise(resolve => {job.resolveAbort=resolve;});
    const abortHandler=()=>{if(activeJob===job)void interrupt();};
    signal?.addEventListener?.('abort',abortHandler,{once:true});
    if(signal?.aborted)abortHandler();
    lastAttempts=0;lastEdgeAttempts=0;lastProviderChain=[];lastBoundary='';lastError='';lastErrorCode='';emit();
    let filename;
    try {
      await initialization;
      await prune();
      if (initializationError) throw new Error('unavailable');
      if (disposed || job.cancelled || generation !== job.generation) return cancelledResult();
      const run = (command, args, deadline) => new Promise((resolve, reject) => {
        let output = '', settled = false, timer;
        const child = spawnImpl(command, args, {
          windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
          env: {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'},
        });
        job.child = child;
        const finish = (error, data) => {
          if (settled) return;
          settled = true; clearTimeout(timer);
          error ? reject(error) : resolve(data);
        };
        job.cancel = () => finish(cancellationError());
        // Never echo provider diagnostics or viewer text into application logs.
        child.stdout.on('data', data => { output = (output + data.toString('utf8')).slice(0, 2048); });
        child.stderr.on('data', () => {});
        child.stdin.on('error', () => {});
        child.on('error', () => finish(new Error('unavailable')));
        child.on('close', code => {
          let details;
          try{details=JSON.parse(output);}catch{return finish(new Error('invalid audio'));}
          if(code!==0){const error=new Error('unavailable');error.details=details;return finish(error);}
          finish(null,details);
        });
        timer = setTimeout(() => { child.kill(); finish(new Error('timeout')); }, deadline);
        child.stdin.end(Buffer.from(text, 'utf8'));
      });
      let destination,result,lastProviderError;
      const localState=localVoice.status(),hasLocal=localState.configured===true||localState.ready===true;
      const chain=job.priority==='chat'&&hasLocal?['local','edge']:hasLocal?['edge','local']:['edge'];
      for(const candidate of chain){
        if(disposed||job.cancelled||generation!==job.generation)throw cancellationError();
        job.phase=candidate;job.providers.push(candidate);lastAttempts=job.providers.length;lastProviderChain=[...job.providers];emit();
        try{
          if(candidate==='edge'){
            filename=`${randomUUID()}.mp3`;destination=path.join(cacheDir,filename);
            const edgeDeadline=job.priority==='chat'?Math.min(timeoutMs,3000):localVoice.status().ready?Math.min(timeoutMs,10000):timeoutMs;
            const details=await Promise.race([run(python,[path.join(root,'scripts','speak-ai.py'),destination],edgeDeadline),job.abort.then(()=>{throw cancellationError();})]);
            job.edgeAttempts=Math.max(1,Math.min(3,Number(details.attempts)||1));
            if(details.completed!==true)throw new Error('incomplete audio');
            const info=await stat(destination);if(info.size<2048||info.size>2_000_000)throw new Error('invalid audio');
            provider='edge';voiceName='vi-VN-NamMinhNeural';job.boundary=['WordBoundary','SentenceBoundary'].includes(details.boundary)?details.boundary:'';
            result={audioUrl:`/api/ai/audio/${filename}`,durationMs:Math.max(1000,Math.min(30000,Number(details.durationMs)||text.length*75)),provider,voice:voiceName,rate:'-10%',pitch:'-12Hz'};
          }else{
            // Keep cancellation immediate even if a provider's reset callback settles slowly.
            job.localPending=true;
            const pending=Promise.resolve().then(()=>{
              if(disposed||job.cancelled||generation!==job.generation)throw cancellationError();
              return localVoice.synthesize(text);
            });
            job.localPromise=pending.then(async backup=>{
              const stale=disposed||job.cancelled||generation!==job.generation;
              const name=backup?.filename||backup?.audioUrl?.split('/').at(-1);
              if(stale&&/^[a-f0-9-]{36}\.wav$/.test(name||'')&&!entries.has(name))await unlink(path.join(cacheDir,name)).catch(()=>{});
              return backup;
            });
            void job.localPromise.catch(()=>{});
            let backup;
            try{backup=await Promise.race([job.localPromise,job.abort.then(()=>{throw cancellationError();})]);}
            finally{job.localPending=false;}
            if(!backup?.audioUrl||backup.completed!==true)throw new Error('local unavailable');
            const localFilename=backup.filename||backup.audioUrl.split('/').at(-1);
            if(!/^[a-f0-9-]{36}\.wav$/.test(localFilename))throw new Error('invalid local audio');
            filename=localFilename;
            destination=path.join(cacheDir,filename);
            const info=await stat(destination);if(info.size<2048||info.size>4_000_000)throw new Error('invalid local audio');
            provider='local';voiceName='Ông Ba · mô phỏng cục bộ';job.boundary='local';
            result={audioUrl:`/api/ai/audio/${filename}`,durationMs:backup.durationMs,provider,voice:voiceName,rate:null,pitch:null};
          }
          break;
        }catch(error){
          if(candidate==='edge')job.edgeAttempts=Math.max(0,Math.min(3,Number(error.details?.attempts)||job.edgeAttempts||0));
          if(destination&&!entries.has(filename)){await unlink(destination).catch(()=>{});await unlink(destination+'.part').catch(()=>{});}
          if(disposed||job.cancelled||generation!==job.generation||error.cancelled)throw cancellationError();
          lastProviderError=error;
        }
      }
      if(!result)throw lastProviderError||new Error('unavailable');
      if(disposed||job.cancelled||generation!==job.generation)throw cancellationError();
      job.phase='saving';
      const bytes=await readFile(destination);
      entries.set(filename, {hash, result, digest:createHash('sha256').update(bytes).digest('hex'),expires:now()+ttlMs}); byText.set(hash, filename);
      while (entries.size > Math.max(1, maxFiles)) {
        const oldest = entries.keys().next().value;
        await remove(oldest);
      }
      ready = true; lastError = '';lastErrorCode='';
      await saveIndex().catch(()=>{});
      if(disposed||job.cancelled||generation!==job.generation)throw cancellationError();
      lastAttempts=job.providers.length;lastEdgeAttempts=job.edgeAttempts;lastProviderChain=[...job.providers];lastBoundary=job.boundary;
      stats.successes++;if(lastAttempts>1||lastEdgeAttempts>1)stats.recovered++;
      if(provider==='local'){if(job.providers[0]==='local')stats.localPrimary++;else stats.localFallbacks++;}
      return {...result};
    } catch(error) {
      if (filename&&!entries.has(filename)) await unlink(path.join(cacheDir, filename)).catch(() => {});
      if(job.cancelled||error.cancelled||disposed||generation!==job.generation){lastAttempts=job.providers.length;lastEdgeAttempts=job.edgeAttempts;lastProviderChain=[...job.providers];lastBoundary='';lastError='';lastErrorCode='';return cancelledResult();}
      if (generation === job.generation && !disposed) {ready = false; lastError = UNAVAILABLE;stats.failures++;lastAttempts=job.providers.length;lastEdgeAttempts=job.edgeAttempts;lastProviderChain=[...job.providers];lastBoundary='';lastErrorCode=/^(?:NO_AUDIO|INCOMPLETE_AUDIO|TIMEOUT|CONNECTION|UNAVAILABLE|INVALID_TEXT|HTTP_\d{3})$/.test(error.details?.errorCode||'')?error.details.errorCode:'UNAVAILABLE';}
      return {audioUrl: null, error: UNAVAILABLE};
    } finally {signal?.removeEventListener?.('abort',abortHandler);if(activeJob===job){activeJob=null;lastLatencyMs=Math.max(0,now()-job.startedAt);emit();}job.resolveDone();}
  }

  async function getAudio(filename){
    if(disposed||clearing)return null;
    await initialization;
    if(disposed||clearing)return null;
    await prune();
    if(!TOKEN.test(String(filename))||!entries.has(filename))return null;
    try{
      const bytes=await readFile(path.join(cacheDir,filename));
      if(createHash('sha256').update(bytes).digest('hex')!==entries.get(filename)?.digest)throw new Error('corrupt audio');
      return bytes;
    }catch{await remove(filename);await saveIndex().catch(()=>{});return null;}
  }

  return {
    synthesize,
    interrupt,
    warmup:()=>Promise.resolve(localVoice.warmup?.()),
    reset,
    clear:reset,
    getAudio,
    status: () => ({ready, lastError, provider, voice:voiceName, rate:provider==='edge'?'-10%':null,pitch:provider==='edge'?'-12Hz':null,busy:Boolean(activeJob),lastAttempts,lastEdgeAttempts,lastProviderChain:[...lastProviderChain],lastBoundary,lastLatencyMs,lastErrorCode,stats:{...stats},fallback:localVoice.status()}),
    dispose() { disposed = true;generation++;clearInterval(expiryTimer);if(activeJob)cancelJob(activeJob);interruptedJob?.endGrace?.();localVoice.dispose?.(); },
  };
}
