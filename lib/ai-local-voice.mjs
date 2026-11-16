import {spawn} from 'node:child_process';
import {mkdir,readFile,lstat,stat,realpath,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {StringDecoder} from 'node:string_decoder';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const FILE=/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.wav$/i;
const UNAVAILABLE='Chưa phát được giọng dự phòng trên máy. Ông sẽ dùng lời thoại gốc có sẵn.';
const BUSY='Giọng dự phòng đang chuẩn bị câu trước.';
const DEFAULT_VOICE='Ông Ba · giọng dự phòng trên máy';
const DEVICES=new Set(['cpu','cuda']);
const deviceOf=value=>value===undefined?'cpu':value;
const absolutePath=value=>typeof value==='string'&&path.isAbsolute(value)&&!value.includes('\0');
const within=(directory,filename)=>{const relative=path.relative(directory,filename);return !relative||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith(`..${path.sep}`));};

function wavDuration(bytes){
  if(bytes.length<2048||bytes.length>4_000_000||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)+8!==bytes.length)throw Error('invalid wave');
  let offset=12,byteRate=0,blockAlign=0,dataBytes=0;
  while(offset+8<=bytes.length){
    const kind=bytes.toString('ascii',offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8;
    if(start+size>bytes.length)throw Error('truncated wave');
    if(kind==='fmt '){
      if(size<16)throw Error('invalid format');
      const format=bytes.readUInt16LE(start),channels=bytes.readUInt16LE(start+2),rate=bytes.readUInt32LE(start+4),bits=bytes.readUInt16LE(start+14);
      byteRate=bytes.readUInt32LE(start+8);blockAlign=bytes.readUInt16LE(start+12);
      if(![1,3,65534].includes(format)||![1,2].includes(channels)||rate<8000||rate>96000||![16,24,32].includes(bits)||blockAlign!==channels*bits/8||byteRate!==rate*blockAlign)throw Error('invalid format');
    }
    if(kind==='data')dataBytes+=size;
    offset=start+size+(size%2);
  }
  if(offset!==bytes.length||!byteRate||!dataBytes||dataBytes%blockAlign)throw Error('incomplete wave');
  const duration=Math.round(dataBytes*1000/byteRate);
  if(duration<1000||duration>30000)throw Error('invalid duration');
  return duration;
}

/** One private, persistent local model worker. No text, model logs or keys enter status. */
export function createLocalVoice({root,dataDir,spawnImpl=spawn,timeoutMs=14000,startupTimeoutMs=20000,cudaStartupTimeoutMs=60000,setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout,onStatus=()=>{}}={}){
  const outputDir=path.resolve(dataDir,'ai-audio'),configPath=path.join(dataDir,'local-voice.json');
  let config=null,configured=false,ready=false,lastError='',lastErrorCode='',lastInferenceMs=0,lastStartupMs=0,voice=DEFAULT_VOICE,computeDevice='cpu';
  let worker=null,startup=null,ensuring=null,active=null,generation=0,disposed=false;
  const emit=()=>{try{onStatus();}catch{}};
  const fail=()=>({audioUrl:null,error:UNAVAILABLE});

  async function loadConfig(){
    try{
      const source=JSON.parse(await readFile(configPath,'utf8'));
      if(source?.enabled!==true){configured=false;config=null;return null;}
      if(!absolutePath(source.python)||!absolutePath(source.cacheDir)||!DEVICES.has(deviceOf(source.backend)))throw Error('invalid config');
      const next={python:path.resolve(source.python),cacheDir:path.resolve(source.cacheDir),backend:deviceOf(source.backend)};
      if(next.backend==='cuda'){
        if(!absolutePath(source.modelDir)||!absolutePath(source.referenceFile))throw Error('invalid config');
        const runtime=path.resolve(root,'.runtime');
        next.modelDir=path.resolve(source.modelDir);next.referenceFile=path.resolve(source.referenceFile);
        if(!within(runtime,next.modelDir)||!within(runtime,next.referenceFile))throw Error('invalid config');
        const [rootReal,runtimeReal,modelReal,referenceReal,modelInfo,referenceInfo]=await Promise.all([realpath(root),realpath(runtime),realpath(next.modelDir),realpath(next.referenceFile),stat(next.modelDir),stat(next.referenceFile)]);
        if(!within(rootReal,runtimeReal)||!within(runtimeReal,modelReal)||!within(runtimeReal,referenceReal)||!modelInfo.isDirectory()||!referenceInfo.isFile())throw Error('invalid config');
      }
      const [pythonInfo,cacheInfo,scriptInfo]=await Promise.all([stat(next.python),stat(next.cacheDir),stat(path.join(root,'scripts','local-voice-worker.py'))]);
      if(!pythonInfo.isFile()||!cacheInfo.isDirectory()||!scriptInfo.isFile())throw Error('invalid config');
      config=next;configured=true;return next;
    }catch{configured=false;config=null;return null;}
  }
  const initialization=loadConfig().then(()=>emit());

  async function clean(id){
    if(!UUID.test(id||''))return;
    await Promise.all([`${id}.wav`,`${id}.wav.part`,`${id}.partial.wav`,`${id}.part.wav`].map(name=>unlink(path.join(outputDir,name)).catch(()=>{})));
  }
  function finishActive(job,result){
    if(active!==job)return;
    active=null;clearTimeoutImpl(job.timer);if(job.startedAt)lastInferenceMs=Math.max(0,Date.now()-job.startedAt);job.resolve(result);emit();
  }
  function settleStartup(record,value){
    if(startup!==record)return;
    startup=null;clearTimeoutImpl(record.timer);lastStartupMs=Math.max(0,Date.now()-record.startedAt);record.resolve(value);emit();
  }
  function stopWorker({error=true,code='WORKER_UNAVAILABLE'}={}){
    const previous=worker;worker=null;ready=false;voice=DEFAULT_VOICE;computeDevice='cpu';
    if(error){lastError=UNAVAILABLE;lastErrorCode=code;}
    if(startup)settleStartup(startup,false);
    let cleanup=Promise.resolve();
    if(active){const job=active;finishActive(job,fail());cleanup=clean(job.id);}
    previous?.child.kill();emit();return cleanup;
  }

  async function handleMessage(record,data){
    if(worker!==record||record.generation!==generation||disposed||!data||typeof data!=='object')return;
    if(data.type==='ready'){
      if(ready||data.provider!=='local'||typeof data.voice!=='string'||!data.voice.trim()||!DEVICES.has(deviceOf(data.computeDevice)))return;
      ready=true;computeDevice=deviceOf(data.computeDevice);lastError='';lastErrorCode='';voice=data.voice.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,100);
      if(startup)settleStartup(startup,true);emit();return;
    }
    const job=active;
    if(!ready||!job||job.sent!==true||data.id!==job.id||job.validating)return;
    job.validating=true;
    try{
      if(data.ok!==true||data.completed!==true||data.provider!=='local'||!DEVICES.has(deviceOf(data.computeDevice))||data.filename!==`${job.id}.wav`||!FILE.test(data.filename)||!Number.isFinite(data.durationMs)||data.durationMs<1000||data.durationMs>30000)throw Error('invalid response');
      const filename=path.join(outputDir,data.filename),info=await lstat(filename);
      if(!info.isFile()||info.isSymbolicLink()||info.size<2048||info.size>4_000_000)throw Error('invalid wave');
      const bytes=await readFile(filename),duration=wavDuration(bytes);
      if(Math.abs(duration-data.durationMs)>250)throw Error('incomplete duration');
      if(active!==job||worker!==record||job.generation!==generation||disposed){await clean(job.id);return;}
      lastError='';lastErrorCode='';computeDevice=deviceOf(data.computeDevice);
      finishActive(job,{audioUrl:`/api/ai/audio/${data.filename}`,filename:data.filename,durationMs:duration,provider:'local',voice,computeDevice,completed:true});
    }catch{
      await clean(job.id);
      if(active!==job||worker!==record||job.generation!==generation||disposed)return;
      lastError=UNAVAILABLE;lastErrorCode=data.ok===false?'INFERENCE_ERROR':'INVALID_AUDIO';finishActive(job,fail());
    }
  }

  async function startWorker(){
    const version=generation;
    await initialization;
    if(disposed||version!==generation)return false;
    if(ready&&worker)return true;
    if(startup)return startup.promise;
    const next=await loadConfig();
    if(disposed||version!==generation||!next){emit();return false;}
    if(ready&&worker)return true;
    if(startup)return startup.promise;
    try{await mkdir(outputDir,{recursive:true});}catch{lastError=UNAVAILABLE;emit();return false;}
    if(disposed||version!==generation)return false;
    let resolveStartup;
    const pending={promise:new Promise(resolve=>{resolveStartup=resolve;}),resolve:resolveStartup,timer:null,startedAt:Date.now()};
    // Assign explicitly: the promise executor runs before the record is published.
    pending.resolve=resolveStartup;startup=pending;
    try{
      const args=[path.join(root,'scripts','local-voice-worker.py'),'--cache-dir',next.cacheDir,'--root',root,'--output-dir',outputDir,'--threads','2'];
      if(next.backend==='cuda')args.push('--backend','cuda','--model-dir',next.modelDir,'--reference-file',next.referenceFile);
      const child=spawnImpl(next.python,args,{
        cwd:root,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe'],
        env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONUTF8:'1',HF_HOME:next.cacheDir,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2'},
      });
      const record={child,generation:version};worker=record;
      const decoder=new StringDecoder('utf8');let buffer='',discard=false;
      child.stdout.on('data',chunk=>{
        if(worker!==record||disposed)return;
        let text=decoder.write(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));
        if(discard){const end=text.indexOf('\n');if(end<0)return;text=text.slice(end+1);discard=false;}
        buffer+=text;
        let end;
        while((end=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);
          if(!line||Buffer.byteLength(line,'utf8')>4096)continue;
          try{void handleMessage(record,JSON.parse(line));}catch{}
        }
        if(Buffer.byteLength(buffer,'utf8')>4096){buffer='';discard=true;}
      });
      child.stderr.on('data',()=>{});
      child.stdin.on('error',()=>{if(worker===record)stopWorker({code:'INPUT_ERROR'});});
      child.on('error',()=>{if(worker===record)stopWorker({code:'WORKER_ERROR'});});
      child.on('close',()=>{if(worker===record)stopWorker({code:'WORKER_EXIT'});});
      pending.timer=setTimeoutImpl(()=>{if(startup===pending&&worker===record)stopWorker({code:'STARTUP_TIMEOUT'});},next.backend==='cuda'?cudaStartupTimeoutMs:startupTimeoutMs);
      lastError='';emit();
    }catch{stopWorker();}
    return pending.promise;
  }
  function ensureWorker(){
    if(disposed)return Promise.resolve(false);
    if(ready&&worker)return Promise.resolve(true);
    if(ensuring)return ensuring;
    const pending=startWorker();ensuring=pending;
    emit();
    void pending.finally(()=>{if(ensuring===pending){ensuring=null;emit();}}).catch(()=>{});
    return pending;
  }

  async function synthesize(value,requestedFilename){
    const text=typeof value==='string'?value.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g,' ').trim():'';
    if(!text||text.length>240||disposed)return fail();
    if(active)return {audioUrl:null,error:BUSY};
    let id=randomUUID();
    if(requestedFilename!==undefined){const match=typeof requestedFilename==='string'&&FILE.exec(requestedFilename);if(!match)return fail();id=match[1].toLowerCase();}
    const job={id,generation,sent:false,validating:false,timer:null,resolve:null};
    const result=new Promise(resolve=>{job.resolve=resolve;});active=job;emit();
    try{
      if(!await ensureWorker()||active!==job||job.generation!==generation||disposed){finishActive(job,fail());return result;}
      job.sent=true;job.startedAt=Date.now();
      job.timer=setTimeoutImpl(()=>{if(active===job)stopWorker({code:'INFERENCE_TIMEOUT'});},timeoutMs);
      worker.child.stdin.write(JSON.stringify({id,text})+'\n','utf8',error=>{if(error&&active===job)stopWorker();});
    }catch{if(active===job)stopWorker();}
    return result;
  }

  return {
    synthesize,
    warmup:ensureWorker,
    async reset(){generation++;ensuring=null;lastError='';lastErrorCode='';await stopWorker({error:false});},
    status:()=>({configured,ready,warming:Boolean(startup||ensuring)&&!ready,busy:Boolean(active),backend:config?.backend||'cpu',computeDevice,lastError,lastErrorCode,lastInferenceMs,lastStartupMs,provider:'local',voice}),
    dispose(){if(disposed)return;disposed=true;generation++;ensuring=null;void stopWorker({error:false});},
  };
}
