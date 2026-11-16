import http from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createWorld, snapshot, updateSettings, applyEvent, setGiftRules } from './lib/world.mjs';
import { createEventNormalizer } from './lib/events.mjs';
import { fetchAvatar } from './lib/avatar.mjs';
import { createAiDirector } from './lib/ai.mjs';
import { createAiVoice } from './lib/ai-voice.mjs';
import { loadAiConfig, validateAiConfig, publicAiConfig, saveAiConfig } from './lib/ai-config.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3210;
const baseURL = `http://127.0.0.1:${port}`;
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root,'.runtime');
const tikfinityURL = process.env.TIKFINITY_URL || 'ws://localhost:21213/';
const wsConfig = new URL(tikfinityURL);
if(wsConfig.protocol!=='ws:'||!['localhost','127.0.0.1','[::1]'].includes(wsConfig.hostname)) throw new Error('TikFinity phải là WebSocket trên máy cục bộ.');
const clients = new Set();
let saved = {};
try { saved = JSON.parse(await readFile(path.join(dataDir,'state.json'),'utf8')); } catch {}
const defaultGiftRules = JSON.parse(await readFile(path.join(root,'public','gift-map.json'),'utf8'));
const world = createWorld(saved, {giftRules:defaultGiftRules});
let aiConfig = await loadAiConfig(dataDir);
let initialUsage = {};
try { initialUsage = JSON.parse(await readFile(path.join(dataDir,'ai-usage.json'),'utf8')); } catch {}
const aiVoice = createAiVoice({root,dataDir,onStatus:()=>publishAI(),prewarm:aiConfig.enabled&&world.settings.voiceEnabled&&!world.settings.paused});
let ai, aiUsageTimer, speechStatus = null, manualVoiceBusy = false;
let pendingChat=null,chatDrainTimer=null,chatDraining=false;
const deliveredReplies = new Map();
let latestPlaybackReplyId=null,voiceReplay=null;
function clearPlaybackStatus(){speechStatus=null;latestPlaybackReplyId=null;}
function clearPlaybackTracking(){clearPlaybackStatus();voiceReplay=null;deliveredReplies.clear();}
function beginVoiceAttempt(){clearPlaybackStatus();voiceReplay=null;publishAI();}
function registerDeliveredReply(reply){
  speechStatus=null;latestPlaybackReplyId=reply.id;deliveredReplies.set(reply.id,reply.at);
  while(deliveredReplies.size>30)deliveredReplies.delete(deliveredReplies.keys().next().value);
}
function primeVoice(){if(aiConfig.enabled&&world.settings.voiceEnabled&&!world.settings.paused)void aiVoice.warmup().catch(()=>{});}
function aiSnapshot() {
  const status = ai?.status() || {};
  if(voiceReplay){
    if(status.lastReply?.id===voiceReplay.sourceId&&status.contextVersion===voiceReplay.reply.contextVersion)status.lastReply={...voiceReplay.reply};
    else voiceReplay=null;
  }
  return {...publicAiConfig(aiConfig),contextVersion:status.contextVersion,pendingChat:Boolean(pendingChat),status,voice:{...aiVoice.status(),playback:speechStatus}};
}
function clearPendingChat(){pendingChat=null;clearTimeout(chatDrainTimer);chatDrainTimer=null;}
function scheduleChatDrain(delay=0){
  clearTimeout(chatDrainTimer);
  if(!pendingChat||chatDraining)return;
  chatDrainTimer=setTimeout(()=>{chatDrainTimer=null;void drainChat();},Math.max(0,delay));
}
function enqueueChat(event){
  if(!aiConfig.enabled||!aiConfig.apiKey||world.settings.paused||!world.settings.voiceEnabled)return;
  if(!ai.canAcceptChat(event))return;
  pendingChat={event,expiresAt:Date.now()+15000};
  publishAI();scheduleChatDrain();
}
async function drainChat(){
  if(chatDraining||!pendingChat)return;
  if(!aiConfig.enabled||!aiConfig.apiKey||world.settings.paused||!world.settings.voiceEnabled||Date.now()>pendingChat.expiresAt){clearPendingChat();publishAI();return;}
  const status=ai.status();
  if(manualVoiceBusy||status.activeKind==='chat'){scheduleChatDrain(Math.max(1,pendingChat.expiresAt-Date.now()));return;}
  const available=ai.chatAvailableAt(pendingChat.event);
  if(available>Date.now()){scheduleChatDrain(Math.min(available-Date.now(),Math.max(1,pendingChat.expiresAt-Date.now())));return;}
  const selected=pendingChat;pendingChat=null;chatDraining=true;publishAI();
  try{await ai.chat(selected.event);}catch{}finally{chatDraining=false;publishAI();scheduleChatDrain();}
}
function publishAI() {
  if (!ai) return;
  broadcast('ai-status',aiSnapshot());
  if(pendingChat&&!chatDraining)scheduleChatDrain(0);
  clearTimeout(aiUsageTimer);
  aiUsageTimer=setTimeout(async()=>{
    const status=ai.status();
    try { await mkdir(dataDir,{recursive:true});await writeFile(path.join(dataDir,'ai-usage.json'),JSON.stringify({date:status.usageDate,requestsToday:status.requestsToday})); } catch {}
  },250);
}
ai = createAiDirector({
  getConfig:()=>aiConfig,getWorld:()=>snapshot(world),initialUsage,onStatus:publishAI,
  onCancel:()=>aiVoice.interrupt(),
  onReply:async reply=>{
    reply.createdAt=reply.at;
    beginVoiceAttempt();
    const voiceStartedAt=Date.now();
    const spoken=await aiVoice.synthesize(reply.text,{priority:reply.kind==='chat'?'chat':'normal'});
    if(spoken.cancelled||!ai.isCurrent(reply)||reply.contextVersion!==ai.status().contextVersion||!aiConfig.enabled||world.settings.paused||!world.settings.voiceEnabled)return;
    reply.timings={...reply.timings,queueMs:Math.max(0,(reply.requestedAt||voiceStartedAt)-(reply.receivedAt||reply.requestedAt||voiceStartedAt)),voiceMs:Math.max(0,Date.now()-voiceStartedAt),totalMs:Math.max(0,Date.now()-(reply.receivedAt||reply.requestedAt||voiceStartedAt))};
    reply.audioUrl=spoken.audioUrl||null;
    reply.durationMs=spoken.durationMs||Math.max(2000,reply.text.length*75);
    reply.voiceProvider=spoken.provider||null;
    reply.voiceError=spoken.error||'';
    registerDeliveredReply(reply);
    broadcast('ai-reply',reply);
    publishAI();
  },
});
let persistTimer;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(async () => {
    try { await mkdir(dataDir, {recursive:true}); await writeFile(path.join(dataDir,'state.json'), JSON.stringify({settings:world.settings,points:world.points,supporters:world.supporters,giftRules:world.giftRules,shopLevelOverride:world.shopLevelOverride},null,2)); }
    catch (e) { console.error('Không lưu được cài đặt:', e.message); }
  },250);
}
function broadcast(type, data) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) client.write(payload);
}
const publishState = () => broadcast('state', snapshot(world));
const cooldowns = new Map();
function receive(event) {
  // Likes and chat commands can arrive in bursts. Ledger is still updated for every real gift.
  const now = Date.now();
  event.receivedAt=now;
  const key = event.type === 'chat' ? `chat:${event.userId || event.user}` : event.type;
  const limited = ['like','chat','follow','share'].includes(event.type) && now - (cooldowns.get(key) || 0) < (event.type === 'chat' ? 12000 : 3000);
  if (event.type === 'chat' && limited) {ai.observe(event,null);enqueueChat(event);return;}
  const effect = applyEvent(world,event,now);
  ai.observe(event,effect);
  if(event.type==='chat') {
    // The existing keyword effect remains immediate; AI never blocks the event bridge.
    enqueueChat(event);
  } else if(event.type!=='member'&&!manualVoiceBusy&&(!limited||event.type==='gift')) {
    void ai.react(event,effect).catch(()=>{});
  }
  if (!effect) { if (['gift','like','follow'].includes(event.type)) {publishState();persist();} return; }
  if (!limited) { cooldowns.set(key, now); broadcast('effect',effect); }
  if (cooldowns.size > 1000) for (const [k,t] of cooldowns) if (now-t>60000) cooldowns.delete(k);
  publishState(); persist();
}
const normalizer = createEventNormalizer();
let socket, reconnectTimer, stopped = false;
function connectTikfinity() {
  if (stopped) return;
  world.connection = 'connecting'; publishState();
  try {
    const activeSocket = new WebSocket(tikfinityURL);
    socket = activeSocket;
    activeSocket.addEventListener('open',()=>{if(socket!==activeSocket)return;world.connection='connected';publishState();console.log('Đã kết nối TikFinity · 21213');});
    activeSocket.addEventListener('message', event=> {
      if(socket!==activeSocket)return;
      try { for (const item of normalizer(event.data)) receive(item); } catch(e) { console.error('Sự kiện không hợp lệ:',e.message); }
    });
    activeSocket.addEventListener('error',()=>{});
    activeSocket.addEventListener('close',()=> {
      if(socket!==activeSocket)return;
      world.connection='disconnected';publishState();clearTimeout(reconnectTimer);
      if (!stopped) reconnectTimer=setTimeout(connectTikfinity,4000);
    });
  } catch { world.connection='disconnected';publishState();reconnectTimer=setTimeout(connectTikfinity,4000); }
}
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.ico':'image/x-icon','.ttf':'font/ttf','.woff2':'font/woff2'};
function json(res,body,status=200) {res.writeHead(status,{'Content-Type':types['.json']});res.end(JSON.stringify(body));}
async function body(req) {
  let value=''; for await (const chunk of req) {value+=chunk;if(value.length>40000) throw new Error('Nội dung quá dài');}
  return JSON.parse(value || '{}');
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cache-Control','no-store');
  const allowedHost = new Set([`127.0.0.1:${port}`,`localhost:${port}`]);
  if (!allowedHost.has(req.headers.host)) return json(res,{error:'Máy chủ không hợp lệ'},403);
  const url = new URL(req.url,baseURL);
  try {
    if(url.pathname==='/api/avatar'&&req.method==='GET'){
      try{const avatar=await fetchAvatar(url.searchParams.get('url'));res.setHeader('Cache-Control','private, max-age=300');res.writeHead(200,{'Content-Type':avatar.mimeType,'Content-Length':avatar.body.length});res.end(avatar.body);}
      catch{const placeholder=await readFile(path.join(root,'public','avatar-placeholder.svg'));res.writeHead(200,{'Content-Type':types['.svg'],'Content-Length':placeholder.length});res.end(placeholder);}
      return;
    }
    if (url.pathname==='/api/state' && req.method==='GET') return json(res,snapshot(world));
    if (url.pathname==='/api/ai' && req.method==='GET') return json(res,aiSnapshot());
    if(url.pathname.startsWith('/api/ai/audio/')&&req.method==='GET'){
      const id=url.pathname.slice('/api/ai/audio/'.length);
      const audio=await aiVoice.getAudio(id);
      if(!audio)return json(res,{error:'Đoạn giọng nói đã hết hạn.'},404);
      res.writeHead(200,{'Content-Type':id.endsWith('.wav')?'audio/wav':'audio/mpeg','Content-Length':audio.length});return res.end(audio);
    }
    if (url.pathname==='/api/health' && req.method==='GET') return json(res,{app:'tap-hoa-ong-ba',ok:true});
    if (url.pathname==='/events' && req.method==='GET') {
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive','Cache-Control':'no-cache'});
      res.write(`event: state\ndata: ${JSON.stringify(snapshot(world))}\n\n`);
      res.write(`event: ai-status\ndata: ${JSON.stringify(aiSnapshot())}\n\n`); clients.add(res);
      req.on('close',()=>clients.delete(res)); return;
    }
    if (req.method==='POST' && url.pathname.startsWith('/api/')) {
      if (req.headers.origin && ![baseURL,`http://localhost:${port}`].includes(req.headers.origin)) return json(res,{error:'Chỉ chấp nhận điều khiển từ máy này'},403);
      if (!String(req.headers['content-type']||'').includes('application/json')) return json(res,{error:'Cần JSON'},415);
      const data=await body(req);
      if (url.pathname==='/api/ai/settings') {
        const next=validateAiConfig(aiConfig,data);
        const keepWarmVoice=aiConfig.enabled&&next.enabled&&Boolean(next.apiKey);
        await saveAiConfig(dataDir,next);
        clearPendingChat();clearPlaybackTracking();aiConfig=next;ai.reset();
        if(keepWarmVoice)await aiVoice.interrupt();
        else await aiVoice.reset();
        primeVoice();publishAI();
        return json(res,aiSnapshot());
      }
      if (url.pathname==='/api/ai/reset') {
        clearPendingChat();clearPlaybackTracking();ai.reset();await aiVoice.reset();primeVoice();publishAI();return json(res,aiSnapshot());
      }
      if(url.pathname==='/api/ai/retry-voice'){
        const previous=ai.status().lastReply;
        if(!aiConfig.enabled||world.settings.paused||!world.settings.voiceEnabled)return json(res,{error:'Bật AI, mở cửa tiệm và bật giọng trước khi đọc lại.'},400);
        if(pendingChat||manualVoiceBusy||ai.status().busy||aiVoice.status().busy)return json(res,{error:'Ông đang ưu tiên bình luận hoặc chuẩn bị câu trước. Chờ một chút rồi thử lại.'},409);
        if(!previous?.text)return json(res,{error:'Chưa có lời đáp AI để đọc lại.'},400);
        const version=ai.status().contextVersion;
        manualVoiceBusy=true;
        beginVoiceAttempt();
        const replayStartedAt=Date.now();
        try{
          const spoken=await aiVoice.synthesize(previous.text,{priority:'chat'});
          if(version!==ai.status().contextVersion||!aiConfig.enabled||world.settings.paused||!world.settings.voiceEnabled)return json(res,{ok:false,error:'Lượt đọc đã hủy vì cài đặt hoặc trí nhớ vừa thay đổi.'});
          if(!spoken.audioUrl)return json(res,{ok:false,error:spoken.error||'Giọng Nam Minh đang bận. Hãy thử lại sau.'});
          const readyAt=Date.now(),voiceMs=Math.max(0,readyAt-replayStartedAt);
          const reply={...previous,id:'ai-voice-'+randomUUID(),action:'speak',voiceOnly:true,inputChars:0,receivedAt:replayStartedAt,requestedAt:replayStartedAt,createdAt:readyAt,at:readyAt,timings:{voiceMs,queueMs:0,totalMs:voiceMs},audioUrl:spoken.audioUrl,durationMs:spoken.durationMs,voiceProvider:spoken.provider,voiceError:''};
          voiceReplay={sourceId:previous.id,reply};registerDeliveredReply(reply);
          broadcast('ai-reply',reply);publishAI();
          return json(res,{ok:true,reply});
        }finally{manualVoiceBusy=false;publishAI();}
      }
      if (url.pathname==='/api/ai/test') {
        if(manualVoiceBusy)return json(res,{error:'Ông đang đọc lại câu trước. Chờ một chút rồi thử lại.'},409);
        if(typeof data.text!=='string'||!data.text.trim()||data.text.length>500)return json(res,{error:'Nhập bình luận thử từ 1 đến 500 ký tự.'},400);
        if(!aiConfig.enabled||!aiConfig.apiKey)return json(res,{error:'Bật Ông Ba AI và lưu khóa Gemini trước khi thử.'},400);
        if(world.settings.paused||!world.settings.voiceEnabled)return json(res,{error:'Mở cửa tiệm và bật Giọng ông Ba trước khi thử.'},400);
        const event={type:'chat',user:String(data.user||'Khách thử AI').slice(0,60),userId:'demo-ai',text:data.text,demo:true,receivedAt:Date.now()};
        ai.observe(event,null);
        const reply=await ai.chat(event,{demo:true,force:true});
        return json(res,{ok:Boolean(reply),reply:reply||null,error:reply?'':ai.status().lastError||'Ông Ba đang bận hoặc bình luận chưa phù hợp. Hãy thử lại sau.'});
      }
      if (url.pathname==='/api/ai/test-situation') {
        if(manualVoiceBusy)return json(res,{error:'Ông đang đọc lại câu trước. Chờ một chút rồi thử lại.'},409);
        const action=String(data.action||'storm');
        if(!['storm','dog','sit','gift'].includes(action))return json(res,{error:'Tình huống thử không hợp lệ.'},400);
        if(!aiConfig.enabled||!aiConfig.apiKey||world.settings.paused||!world.settings.voiceEnabled)return json(res,{error:'Bật AI, lưu khóa Gemini, mở cửa tiệm và bật giọng trước khi thử.'},400);
        const user=String(data.user||'Khách thử tình huống').slice(0,60);
        const rule=world.giftRules.find(item=>item.action===(action==='gift'?'stock':action));
        const event={type:'gift',user,userId:'demo-ai-situation',giftId:rule?.giftId,giftName:rule?.giftName||'Quà thử',coins:rule?.diamonds||0,count:1,demo:true};
        const effect=applyEvent(world,event);
        if(effect){if(action==='sit')effect.avatar='/avatar-demo.svg';broadcast('effect',effect);}
        ai.observe(event,effect);publishState();
        const reply=await ai.react(event,effect,{demo:true,force:true});
        return json(res,{ok:Boolean(reply),reply:reply||null,error:reply?'':ai.status().lastError||'Ông Ba đang bận. Hãy thử lại sau.'});
      }
      if (url.pathname==='/api/ai/speech-status') {
        if(data.id!==latestPlaybackReplyId||!deliveredReplies.has(data.id))return json(res,{ok:false},400);
        if(typeof data.ok!=='boolean'||!['local','edge','fallback'].includes(data.provider))return json(res,{ok:false},400);
        speechStatus={id:data.id,ok:data.ok,provider:data.provider,at:Date.now(),message:data.ok?'Đã phát lời AI.':data.provider==='fallback'?'Đang dùng lời thoại có sẵn; chưa phát được giọng AI.':'Chưa phát được giọng AI. Bấm bật tiếng trên màn hình phát.'};
        publishAI();return json(res,{ok:true});
      }
      if (url.pathname==='/api/settings') {
        const before={paused:world.settings.paused,voiceEnabled:world.settings.voiceEnabled,weather:world.settings.weather,night:world.settings.night};
        updateSettings(world,data);
        if(before.paused!==world.settings.paused||before.voiceEnabled!==world.settings.voiceEnabled){clearPendingChat();clearPlaybackTracking();ai.reset();await aiVoice.reset();primeVoice();publishAI();}
        if(before.weather!==world.settings.weather||before.night!==world.settings.night)ai.observe({type:'scene',text:`Thời tiết ${world.settings.weather==='rain'?'mưa':'nắng'}, ${world.settings.night?'chiều tối':'ban ngày'}`},null);
        publishState();persist();return json(res,snapshot(world));
      }
      if(url.pathname==='/api/test-viewer'){
        const key='demo:'+randomUUID();
        broadcast('effect',{action:'viewer',user:'Khách vừa vào · DEMO',userId:key,viewerKey:key,avatar:'/avatar-demo.svg',voice:null,demo:true,at:Date.now(),text:'Khách thử avatar đi ngang tiệm'});
        return json(res,{ok:true,demo:true});
      }
      if (url.pathname==='/api/gifts') {
        setGiftRules(world,data.restore ? defaultGiftRules : data.rules);
        publishState();persist();return json(res,snapshot(world));
      }
      if (url.pathname==='/api/test-gift') {
        const rule=world.giftRules.find(item=>item.id===data.ruleId);
        if(!rule?.giftId) return json(res,{error:'Quà này chưa được gán'},400);
        const effect=applyEvent(world,{type:'gift',giftId:rule.giftId,giftName:rule.giftName,coins:rule.diamonds||0,count:1,user:'Bạn đang thử quà',userId:'local-preview',demo:true});
        if(effect&&rule.action==='sit'){effect.user='Khách thử avatar';effect.avatar='/avatar-demo.svg';}
        if(effect)broadcast('effect',effect);
        const demoEvent={type:'gift',giftId:rule.giftId,giftName:rule.giftName,count:1,user:'Bạn đang thử quà',demo:true};
        ai.observe(demoEvent,effect);void ai.react(demoEvent,effect,{demo:true}).catch(()=>{});
        return json(res,{ok:true,action:effect?.action||null,demo:true});
      }
      if (url.pathname==='/api/action') {
        const actions=['wave','tea','cat','stock','rain','upgrade','heart','fireworks','speak','share'];
        if (!actions.includes(data.action)) return json(res,{error:'Hành động không hợp lệ'},400);
        if (data.action==='rain') updateSettings(world,{weather:world.settings.weather==='rain'?'sunny':'rain'});
        if (data.action==='upgrade') data.action='fireworks'; // Preview must never change real gift points.
        const sharing=data.action==='share';
        const effect={action:sharing?'wave':data.action,voice:sharing?'share':data.action==='speak'?'ambient':({tea:'tea',wave:'greeting',stock:'gift',rain:'rain'}[data.action]||null),text:sharing?'Cảm ơn Khách thử chia sẻ đã chia sẻ LIVE!':'Đang thử hiệu ứng',demo:true,at:Date.now()};
        broadcast('effect',effect);
        const demoEvent={type:sharing?'share':'scene',user:'Khách thử',text:effect.text,demo:true};
        ai.observe(demoEvent,effect);void ai.react(demoEvent,effect,{demo:true}).catch(()=>{});
        publishState();persist();return json(res,{ok:true});
      }
      if (url.pathname==='/api/reset') {
        clearPendingChat();clearPlaybackTracking();ai.reset();await aiVoice.reset();primeVoice();publishAI();
        world.points=0;world.shopLevelOverride=1;world.supporters=[];world.likes=0;world.followers=0;world.lastEvent=null;publishState();persist();return json(res,{ok:true});
      }
      if (url.pathname==='/api/reconnect') {const old=socket;socket=null;old?.close();clearTimeout(reconnectTimer);reconnectTimer=setTimeout(connectTikfinity,100);return json(res,{ok:true});}
      return json(res,{error:'Không có thao tác này'},404);
    }
    if(req.method!=='GET'&&req.method!=='HEAD') return json(res,{error:'Không hỗ trợ'},405);
    let filePath;
    if(url.pathname==='/voice-lines.json') filePath=path.join(root,'voice-lines.json');
    else {
      let name=decodeURIComponent(url.pathname);
      if(name==='/'||name==='/control') name='/control.html';
      if(name==='/overlay') name='/overlay.html';
      const publicRoot=path.join(root,'public'); filePath=path.resolve(publicRoot,'.'+name);
      if(!filePath.startsWith(publicRoot+path.sep)) return json(res,{error:'Không hợp lệ'},403);
    }
    const info=await stat(filePath);if(!info.isFile()) return json(res,{error:'Không tìm thấy'},404);
    res.writeHead(200,{'Content-Type':types[path.extname(filePath)]||'application/octet-stream','Content-Length':info.size});
    res.end(req.method==='HEAD'?undefined:await readFile(filePath));
  } catch(e) {if(!res.headersSent) json(res,{error:e.code==='ENOENT'?'Không tìm thấy':e.message},e.code==='ENOENT'?404:400);else res.end();}
});
const heartbeat=setInterval(()=>{for(const client of clients) client.write(': heartbeat\n\n');},15000);
server.listen(port,'127.0.0.1',()=> {console.log(`TẠP HOÁ ÔNG BA · ${baseURL}\nMàn hình phát: ${baseURL}/overlay\nChờ TikFinity: ${tikfinityURL}`);connectTikfinity();});
server.on('error', e=>{console.error(e.code==='EADDRINUSE'?`Cổng ${port} đang được sử dụng. Mở ${baseURL} hoặc chọn cổng PORT khác.`:e.message);process.exitCode=1;stopped=true;clearInterval(heartbeat);aiVoice.dispose();clearTimeout(aiUsageTimer);});
function shutdown(){stopped=true;clearPendingChat();ai.reset();aiVoice.dispose?.();clearTimeout(aiUsageTimer);clearInterval(heartbeat);clearTimeout(reconnectTimer);socket?.close();for(const client of clients)client.end();server.close();}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
