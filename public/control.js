const $=id=>document.getElementById(id);
let state,toastTimer,giftCatalog=[],giftDraft=[],giftDirty=false,giftEditorKey='';
const format=n=>new Intl.NumberFormat('vi-VN').format(n||0);
function toast(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3500);}
async function post(path,data={}){try{const r=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await r.json();if(!r.ok)throw Error(result.error);return result;}catch(e){toast('Chưa thực hiện được: '+e.message);throw e;}}
function render(next){state=next;renderGiftEditor();renderVisitors();renderAi();const online=state.connection==='connected';$('connection-title').textContent=online?'Đã nối TikFinity':state.connection==='connecting'?'Đang tìm TikFinity…':'Đang chờ TikFinity Desktop';$('connection-detail').textContent=online?'Cầu nối đã sẵn sàng · Chờ sự kiện từ phòng LIVE':'Mở TikFinity và kết nối tài khoản LIVE · localhost:21213';$('status-icon').parentElement.classList.toggle('connected',online);$('stat-points').textContent=format(state.points);$('stat-level').innerHTML=`${state.level}<small> / 5</small>`;$('stat-likes').textContent=format(state.likes);$('stat-follows').textContent=format(state.followers);
for(const key of ['voiceEnabled','autoSpeech','ambientEnabled','night'])$(key).checked=state.settings[key];
$('musicEnabled').checked=state.settings.musicEnabled!==false;
for(const key of ['shopName','weather','quality','speechInterval'])if(document.activeElement!==$(key))$(key).value=state.settings[key];
if(document.activeElement!==$('volume'))$('volume').value=state.settings.volume*100;
if(document.activeElement!==$('musicVolume'))$('musicVolume').value=(Number.isFinite(state.settings.musicVolume)?state.settings.musicVolume:.28)*100;
$('music-volume-label').textContent=`${Math.round(Number($('musicVolume').value))}%`;
$('volume-label').textContent=`${Math.round(state.settings.volume*100)}%`;$('speech-label').textContent=`${state.settings.speechInterval} giây`;$('pause').textContent=state.settings.paused?'▶ Mở cửa lại':'Ⅱ Tạm nghỉ';}
const stream=new EventSource('/events');stream.addEventListener('state',event=>render(JSON.parse(event.data)));stream.onerror=()=>{$('connection-title').textContent='Mất kết nối bộ cảnh';$('connection-detail').textContent='Chạy lại BAT-DAU.cmd nếu máy chủ đã tắt.';};
for(const button of document.querySelectorAll('[data-action]'))button.onclick=async()=>{button.disabled=true;try{await post('action',{action:button.dataset.action});toast(state?.settings.paused?'Tiệm đang nghỉ. Bấm Mở cửa lại để thử hiệu ứng.':'Đã gửi hiệu ứng đến màn hình phát.');}finally{setTimeout(()=>button.disabled=false,600);}};
for(const key of ['voiceEnabled','autoSpeech','ambientEnabled','musicEnabled','night','shopName','weather','quality'])$(key).addEventListener('change',()=>post('settings',{[key]:$(key).type==='checkbox'?$(key).checked:$(key).value}));
for(const key of ['volume','speechInterval']){$(key).oninput=()=>{$(key==='volume'?'volume-label':'speech-label').textContent=key==='volume'?`${$(key).value}%`:`${$(key).value} giây`;};$(key).onchange=()=>post('settings',{[key]:Number($(key).value)/(key==='volume'?100:1)});}
$('musicVolume').oninput=()=>{$('music-volume-label').textContent=`${$('musicVolume').value}%`;};
$('musicVolume').onchange=()=>post('settings',{musicVolume:Number($('musicVolume').value)/100});
$('pause').onclick=()=>post('settings',{paused:!state?.settings.paused});$('reconnect').onclick=()=>post('reconnect').then(()=>toast('Đang kết nối lại TikFinity…'));
const overlayURL=location.origin+'/overlay';$('overlay-url').textContent=overlayURL;
$('copy-url').onclick=async()=>{try{await navigator.clipboard.writeText(overlayURL);toast('Đã sao chép URL màn hình phát.');}catch{const range=document.createRange();range.selectNodeContents($('overlay-url'));getSelection().removeAllRanges();getSelection().addRange(range);toast('Đã chọn URL. Nhấn Ctrl+C để sao chép.');}};
$('reset').onclick=()=>{if(confirm('Đặt lại điểm quà và danh sách khách quý về 0? Thao tác này không thay đổi quà trên TikTok.'))post('reset').then(()=>toast('Đã đặt lại điểm và danh sách khách quý.'));};

function renderVisitors(){
  const interval=Number.isFinite(state.settings.residentInterval)?state.settings.residentInterval:5;
  if(document.activeElement!==$('residentsEnabled'))$('residentsEnabled').checked=state.settings.residentsEnabled!==false;
  if(document.activeElement!==$('residentInterval'))$('residentInterval').value=interval;
  $('resident-interval-label').textContent=`${$('residentInterval').value} giây`;
  $('stat-visitors').textContent=format(state.visitorsEntered);
}
$('residentsEnabled').onchange=()=>post('settings',{residentsEnabled:$('residentsEnabled').checked});
$('residentInterval').oninput=()=>{$('resident-interval-label').textContent=`${$('residentInterval').value} giây`;};
$('residentInterval').onchange=()=>post('settings',{residentInterval:Number($('residentInterval').value)});
$('test-viewer').onclick=async()=>{
  const button=$('test-viewer');button.disabled=true;
  try{await post('test-viewer');toast(state?.settings.paused?'Tiệm đang nghỉ. Bấm Mở cửa lại trước khi thử.':'Đã gửi khách thử mang avatar mẫu đi qua. Không cộng điểm quà.');}
  catch{}
  finally{setTimeout(()=>button.disabled=false,800);}
};

function renderGiftEditor(force=false){
  if(!state||giftDirty)return;
  const key=JSON.stringify(state.giftRules||[])+giftCatalog.length;if(!force&&key===giftEditorKey)return;giftEditorKey=key;
  giftDraft=structuredClone(state.giftRules||[]);$('gift-editor').replaceChildren();
  const options=giftCatalog.length?giftCatalog:giftDraft;
  for(const rule of giftDraft){
    const row=document.createElement('div');row.className='gift-editor-row';row.dataset.ruleId=rule.id;
    const action=document.createElement('div');action.className='gift-editor-action';const image=document.createElement('img');image.alt=rule.giftName;if(rule.icon)image.src=rule.icon;
    const caption=document.createElement('div');const label=document.createElement('b');label.textContent=rule.label;const id=document.createElement('small');id.textContent=`ID ${rule.giftId||'chưa gán'} · ${rule.diamonds??'–'} xu`;caption.append(label,id);action.append(image,caption);
    const select=document.createElement('select');select.setAttribute('aria-label',`Quà cho ${rule.label}`);
    for(const item of options){const option=document.createElement('option');option.value=item.giftId;option.textContent=`${item.giftName} · ${item.diamonds??'–'} xu`;select.append(option);}
    select.value=rule.giftId;
    select.onchange=()=>{const gift=options.find(item=>item.giftId===select.value);if(!gift)return;Object.assign(rule,{giftId:gift.giftId,giftName:gift.giftName,icon:gift.icon,aliases:gift.aliases||[],diamonds:gift.diamonds});image.src=rule.icon;image.alt=rule.giftName;id.textContent=`ID ${rule.giftId} · ${rule.diamonds} xu`;giftDirty=true;row.classList.add('edited');$('save-gifts').disabled=false;$('gift-summary').textContent='CÓ THAY ĐỔI CHƯA LƯU';};
    const test=document.createElement('button');test.className='gift-test';test.textContent='Thử';test.setAttribute('aria-label',`Thử quà ${rule.label}`);
    test.onclick=async()=>{if(giftDirty)return toast('Lưu cách gán quà trước khi thử.');test.disabled=true;try{const result=await post('test-gift',{ruleId:rule.id});row.classList.add('testing');toast(result.action?`Đang thử ${rule.label}: ${rule.giftName}. Không cộng điểm.`:'Tiệm đang nghỉ. Bấm Mở cửa lại trước khi thử.');}finally{setTimeout(()=>{test.disabled=false;row.classList.remove('testing');},1300);}};
    row.append(action,select,test);$('gift-editor').append(row);
  }
  $('gift-summary').textContent=`${giftDraft.filter(rule=>rule.giftId&&rule.icon).length} / ${giftDraft.length} QUÀ ĐÃ GÁN`;
}
fetch('/gift-catalog.json').then(r=>r.json()).then(data=>{giftCatalog=data;renderGiftEditor(true);}).catch(()=>toast('Chưa nạp được danh sách quà để chỉnh sửa.'));
$('save-gifts').onclick=async()=>{const button=$('save-gifts');button.disabled=true;try{const result=await post('gifts',{rules:giftDraft});giftDirty=false;giftEditorKey='';render(result);toast('Đã lưu cách gán quà và cập nhật cột bên phải.');}catch{button.disabled=false;}};
$('restore-gifts').onclick=async()=>{const result=await post('gifts',{restore:true});giftDirty=false;giftEditorKey='';$('save-gifts').disabled=true;render(result);toast('Đã dùng lại 16 quà mặc định.');};

let aiState=null,aiTaskPending=false,aiVoiceRetryPending=false,aiSaving=false,aiLocalError='';
const aiDirty=new Set();
const aiConfigFields=['aiEnabled','aiSituationReactions','aiApiKey','aiModel','aiReplyInterval','aiDailyLimit'];
function safeAiMessage(value,fallback='Chưa thực hiện được. Vui lòng thử lại.'){
  return typeof value==='string'&&value.trim()?value.trim().slice(0,350):fallback;
}
function aiError(message=''){
  aiLocalError=message;
  $('ai-error').hidden=!message;
  $('ai-error').textContent=message;
}
function aiBusy(){return Boolean(aiTaskPending||aiVoiceRetryPending||aiState?.pendingChat||aiState?.status?.pendingChat||aiState?.status?.busy||aiState?.voice?.busy||aiState?.voice?.fallback?.busy||aiState?.voice?.fallback?.warming);}
function timingSeconds(value){return Number.isFinite(value)&&value>=0?`${(value/1000).toLocaleString('vi-VN',{maximumFractionDigits:1})} giây`:null;}
function renderAi(next){
  if(next){
    // Some updates contain only director status; keep the saved form settings.
    aiState=next.status?{...aiState,...next}:{...aiState,status:{...aiState?.status,...next}};
  }
  if(!aiState)return;
  const status=aiState.status||{},voice=aiState.voice||{},localVoice=voice.fallback||{},busy=aiBusy(),playback=voice.playback;
  const playbackVoice={edge:'giọng gốc Microsoft Nam Minh',local:'giọng mô phỏng Ông Ba trên máy',fallback:'lời thoại gốc đã thu sẵn'}[playback?.provider]||'giọng Ông Ba';
  const originalVoiceFallback='Chưa tạo được câu nói mới. Ông dùng lại lời thoại gốc đã thu sẵn.';
  const enabled=Boolean(aiState.enabled),configured=Boolean(aiState.configured);
  const savedFields={aiEnabled:enabled,aiSituationReactions:aiState.situationReactions!==false,aiModel:aiState.model||'gemini-3.1-flash-lite',aiReplyInterval:aiState.replyInterval??3,aiDailyLimit:aiState.dailyLimit??150};
  for(const [id,value] of Object.entries(savedFields)){
    if(aiDirty.has(id)||document.activeElement===$(id))continue;
    if($(id).type==='checkbox')$(id).checked=value;else $(id).value=value;
  }
  $('ai-key-status').textContent=configured?'Đã lưu khóa trên máy':'Chưa có khóa';
  let title='Ông Ba AI đang tắt',detail='Bật trò chuyện rồi lưu cài đặt để ông tham gia.';
  if(!configured){title='Cần khóa Gemini';detail='Nhập khóa API rồi lưu để thử trò chuyện.';}
  else if(enabled&&aiVoiceRetryPending){title='Ông đang đọc lại lời đáp…';detail='Giữ nguyên câu trả lời · không gọi lại Gemini.';}
  else if(enabled&&localVoice.warming){title='Ông đang nạp sẵn giọng…';detail='Hãy đợi bộ giọng sẵn sàng. Sau khi nạp xong, giọng được giữ sẵn cho các lượt tiếp theo.';}
  else if(enabled&&(aiState.pendingChat||status.pendingChat)&&!status.busy&&!voice.busy&&!localVoice.busy){title='Đang chờ xử lý bình luận tiếp theo';detail='Bình luận được ưu tiên trước lời thoại ngẫu nhiên và phản ứng tình huống.';}
  else if(enabled&&localVoice.busy){title='Ông đang tạo giọng mô phỏng trên máy…';detail='Đang chuyển câu trả lời thành tiếng · ưu tiên bình luận của khán giả.';}
  else if(enabled&&(voice.busy||status.stage==='voice'||status.stage==='speech')){title='Ông đang tạo tiếng cho lời đáp…';detail='Câu trả lời đã có; lời đáp sẽ phát khi tạo tiếng xong.';}
  else if(enabled&&busy){title='Ông đang nghĩ câu trả lời…';detail='Gemini đang chuẩn bị một câu ngắn · ưu tiên trả lời bình luận.';}
  else if(enabled&&state?.settings.paused){title='Tiệm đang tạm nghỉ';detail='Bấm Mở cửa lại để tiếp tục trò chuyện.';}
  else if(enabled&&state?.settings.voiceEnabled===false){title='Giọng Ông Ba đang tắt';detail='Bật Giọng ông Ba trong Nhịp sống của tiệm để nghe lời đáp.';}
  else if(enabled&&playback?.ok===false){title=playback.provider==='fallback'?'Chuyển về lời thoại gốc':'Lời đáp AI chưa phát được tiếng';detail=playback.provider==='fallback'?originalVoiceFallback:safeAiMessage(playback.message,'Mở màn hình phát và bấm bật tiếng để thử lại.');}
  else if(enabled){title=status.lastError?'AI cần kiểm tra':'Ông Ba sẵn sàng trò chuyện';detail=status.lastError?'Xem thông báo bên dưới để tiếp tục.':playback?.ok===true?'Đã phát lời đáp · '+playbackVoice:'Nhớ diễn biến gần đây trong phiên · trả lời ngắn, theo lượt.';}
  $('ai-status-title').textContent=title;$('ai-status-detail').textContent=detail;
  $('ai-status-dot').className='ai-status-dot'+(busy?' busy':enabled&&configured&&!status.lastError&&playback?.ok!==false?' ready':'');
  $('ai-usage').textContent=`${format(status.requestsToday)} / ${format(status.dailyLimit??aiState.dailyLimit??150)} lượt hôm nay`;
  const count=Number(status.memoryCount)||0;
  $('ai-memory').textContent=count?`Đang nhớ ${format(count)} diễn biến gần đây`:'Chưa có chuyện được ghi nhớ';
  const reply=status.lastReply,replyText=typeof reply==='string'?reply:reply?.text||'';
  $('ai-last-reply').textContent=replyText||'Ông đang chờ câu chuyện đầu tiên.';
  const currentVoice=voice.provider==='local'||localVoice.busy?'giọng mô phỏng Ông Ba trên máy':'giọng gốc Microsoft Nam Minh';
  const timings=reply?.timings||status.lastTimings||{},timingParts=[];
  if(timingSeconds(timings.modelMs)!==null)timingParts.push(`AI nghĩ: ${timingSeconds(timings.modelMs)}`);
  if(timingSeconds(timings.voiceMs)!==null)timingParts.push(`tạo giọng: ${timingSeconds(timings.voiceMs)}`);
  if(timings.queueMs>0&&timingSeconds(timings.queueMs)!==null)timingParts.push(`chờ lượt: ${timingSeconds(timings.queueMs)}`);
  $('ai-voice-detail').textContent=voice.busy||localVoice.busy||aiVoiceRetryPending?`Đang tạo tiếng cho lời đáp gần nhất · ${currentVoice}`:timingParts.length?timingParts.join(' · '):Number(voice.lastLatencyMs)>0?`Thời gian tạo giọng lượt gần nhất: ${(Number(voice.lastLatencyMs)/1000).toLocaleString('vi-VN',{maximumFractionDigits:1})} giây · ${currentVoice}`:'Chưa có lượt tạo giọng mới.';
  const totalTime=timingSeconds(timings.totalMs);
  $('ai-latency-total').textContent=totalTime===null?'':`Chuẩn bị lời đáp: ${totalTime}`;
  $('ai-latency-total').hidden=totalTime===null;
  $('ai-voice-total').textContent=`Tổng lượt tạo giọng thành công trong phiên: ${format(voice.stats?.successes)}`;
  let localDetail='Giọng mô phỏng Ông Ba trên máy: chưa được thiết lập.';
  if(localVoice.warming)localDetail='Giọng mô phỏng Ông Ba trên máy: đang nạp sẵn để trả lời nhanh…';
  else if(localVoice.busy)localDetail='Giọng mô phỏng Ông Ba trên máy: đang đọc câu trả lời bình luận…';
  else if(localVoice.ready)localDetail='Giọng mô phỏng Ông Ba trên máy: sẵn sàng, được ưu tiên để trả lời bình luận.';
  else if(localVoice.configured)localDetail=localVoice.lastError?'Giọng mô phỏng Ông Ba trên máy: tạm chưa sẵn sàng. Ông vẫn dùng các bản ghi gốc khi cần.':'Giọng mô phỏng Ông Ba trên máy: đã thiết lập, chờ lượt đọc đầu tiên.';
  if(localVoice.ready&&localVoice.backend==='cuda')localDetail+=localVoice.computeDevice==='cuda'?' · Tăng tốc GPU':' · CPU dự phòng';
  $('ai-local-voice-status').textContent=localDetail;
  let serverError=status.lastError||(playback?.ok===false?(playback.provider==='fallback'?originalVoiceFallback:safeAiMessage(playback.message,'Chưa phát được giọng AI. Bấm bật tiếng trên màn hình phát.')):playback?.ok!==true&&aiState.voice?.lastError?`${originalVoiceFallback} Kiểm tra lại các giọng đọc rồi thử Đọc lại lời đáp.`:'');
  if(serverError&&voice.lastError&&Number(voice.lastAttempts)>1)serverError+=` Đã thử tạo giọng ${format(voice.lastAttempts)} lần.`;
  $('ai-error').textContent=aiLocalError||safeAiMessage(serverError,'');
  $('ai-error').hidden=!$('ai-error').textContent;
  for(const id of ['test-ai','test-ai-situation'])$(id).disabled=busy||aiSaving||!enabled||!configured;
  $('retry-ai-voice').disabled=busy||aiSaving||!enabled||!replyText.trim()||state?.settings.paused||state?.settings.voiceEnabled===false;
  $('retry-ai-voice').textContent=aiVoiceRetryPending?'Đang đọc lại…':'Đọc lại lời đáp';
  $('test-ai').textContent=aiTaskPending?'Ông đang chuẩn bị lời đáp…':'Thử Ông Ba trả lời';
  $('save-ai').disabled=aiSaving;
  $('clear-ai-key').disabled=aiSaving||!configured;
  $('reset-ai-memory').disabled=aiSaving;
}
async function refreshAi(){
  const response=await fetch('/api/ai');
  const result=await response.json();
  if(!response.ok)throw Error(safeAiMessage(result.error,'Chưa nạp được cài đặt AI.'));
  renderAi(result);return result;
}
for(const id of aiConfigFields){
  $(id).addEventListener($(id).type==='checkbox'?'change':'input',()=>{
    aiDirty.add(id);$('ai-save-state').textContent='Có thay đổi chưa lưu';aiError();
  });
}
$('ai-form').onsubmit=async event=>{
  event.preventDefault();if(aiSaving||!$('ai-form').reportValidity())return;
  const data={enabled:$('aiEnabled').checked,situationReactions:$('aiSituationReactions').checked,model:$('aiModel').value.trim(),replyInterval:Number($('aiReplyInterval').value),dailyLimit:Number($('aiDailyLimit').value)};
  const key=$('aiApiKey').value.trim();if(key)data.apiKey=key;
  aiSaving=true;for(const id of aiConfigFields)$(id).disabled=true;
  $('save-ai').textContent='Đang lưu…';aiError();renderAi();
  try{
    const result=await post('ai/settings',data);
    aiDirty.clear();$('aiApiKey').value='';
    renderAi(result);$('ai-save-state').textContent='Đã lưu trên máy';toast('Đã lưu cài đặt Ông Ba AI.');
  }catch(error){aiError(safeAiMessage(error.message));}
  finally{aiSaving=false;for(const id of aiConfigFields)$(id).disabled=false;$('save-ai').textContent='Lưu cài đặt AI';renderAi();}
};
$('clear-ai-key').onclick=async()=>{
  if(aiSaving)return;aiSaving=true;aiError();renderAi();
  try{const result=await post('ai/settings',{clearApiKey:true});$('aiApiKey').value='';aiDirty.delete('aiApiKey');renderAi(result);toast('Đã xóa khóa Gemini khỏi bộ cảnh.');}
  catch(error){aiError(safeAiMessage(error.message));}
  finally{aiSaving=false;renderAi();}
};
async function testAi(situation=false){
  if(aiBusy()||aiSaving)return;
  if(aiDirty.size){aiError('Lưu cài đặt AI trước khi thử.');return;}
  const text=$('aiTestText').value.trim();
  if(!situation&&!text){aiError('Nhập một bình luận để ông trả lời.');$('aiTestText').focus();return;}
  if(state?.settings.paused){aiError('Tiệm đang nghỉ. Bấm Mở cửa lại trước khi thử.');return;}
  if(state?.settings.voiceEnabled===false){aiError('Bật Giọng ông Ba trong Nhịp sống của tiệm trước khi thử.');return;}
  aiTaskPending=true;aiError();renderAi();
  $('ai-test-note').textContent=situation?'Đang thử bão và lời đáp của ông. Hoạt cảnh DEMO không cộng điểm quà.':'Ông đang đọc bình luận và chuẩn bị lời đáp. Hãy mở màn hình phát và bật tiếng.';
  try{
    const result=await post(situation?'ai/test-situation':'ai/test',situation?{action:'storm',user:'Khách thử AI'}:{text,user:'Khách thử AI'});
    if(result.ok===false||result.error)throw Error(safeAiMessage(result.error,'Ông chưa trả lời được. Kiểm tra trạng thái AI rồi thử lại.'));
    if(result.reply?.text)$('ai-last-reply').textContent=result.reply.text;
    toast(result.reply?'Đã gửi lời đáp của Ông Ba đến màn hình phát.':'Đã gửi lượt thử. Xem trạng thái AI để theo dõi.');
  }catch(error){aiError(safeAiMessage(error.message));}
  finally{
    aiTaskPending=false;
    $('ai-test-note').textContent='Lời đáp phát ở màn hình LIVE khi bật tiếng. Thử bão chạy hoạt cảnh DEMO, không cộng điểm quà; các lượt thử có dùng hạn mức Gemini.';
    try{await refreshAi();}catch{}renderAi();
  }
}
$('retry-ai-voice').onclick=async()=>{
  if(aiBusy()||aiSaving)return;
  if(aiDirty.size){aiError('Lưu cài đặt AI trước khi đọc lại.');return;}
  if(state?.settings.paused||state?.settings.voiceEnabled===false){aiError('Mở cửa tiệm và bật Giọng ông Ba trước khi đọc lại.');return;}
  aiVoiceRetryPending=true;aiError();renderAi();
  try{
    const result=await post('ai/retry-voice');
    if(result.ok===false||result.error)throw Error(safeAiMessage(result.error,'Chưa đọc lại được lời đáp của Ông Ba. Hãy thử lại sau.'));
    if(result.reply?.text&&aiState)renderAi({status:{...aiState.status,lastReply:result.reply}});
    toast('Đã gửi lại lời đáp của Ông Ba. Lượt này không gọi Gemini.');
  }catch(error){aiError(safeAiMessage(error.message));}
  finally{aiVoiceRetryPending=false;try{await refreshAi();}catch{}renderAi();}
};
$('test-ai').onclick=()=>testAi();$('test-ai-situation').onclick=()=>testAi(true);
$('aiTestText').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();if(!$('test-ai').disabled)testAi();}};
$('reset-ai-memory').onclick=async()=>{
  const button=$('reset-ai-memory');button.disabled=true;aiError();
  try{await post('ai/reset');await refreshAi();toast('Ông đã quên các cuộc trò chuyện và diễn biến vừa rồi. Điểm quà được giữ nguyên.');}
  catch(error){aiError(safeAiMessage(error.message));}
  finally{button.disabled=false;}
};
stream.addEventListener('ai-status',event=>{try{renderAi(JSON.parse(event.data));}catch{aiError('Chưa đọc được trạng thái AI. Tải lại bảng điều khiển để thử lại.');}});
stream.addEventListener('ai-reply',event=>{try{const reply=JSON.parse(event.data);if(reply.text&&aiState)renderAi({status:{...aiState.status,lastReply:reply}});}catch{}});
$('test-ai').disabled=true;$('test-ai-situation').disabled=true;
refreshAi().catch(error=>{aiError(safeAiMessage(error.message));$('ai-status-title').textContent='Chưa nối được Ông Ba AI';$('ai-status-detail').textContent='Kiểm tra máy chủ đã chạy bản cập nhật rồi tải lại trang.';});
