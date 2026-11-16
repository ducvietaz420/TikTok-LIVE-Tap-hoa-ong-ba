import test from 'node:test';
import assert from 'node:assert/strict';
import {createAiSpeechPlayer} from '../public/ai-speech.js';

const url = '/api/ai/audio/11111111-1111-1111-1111-111111111111.mp3';
const reply = (id = 'one', extra = {}) => ({id, text:'Ông mời con chén trà.', user:'Khách', kind:'chat', audioUrl:url, at:100000, contextVersion:1, ...extra});
function fixture(options = {}) {
  const recordings = [], starts = [], ends = [], statuses = [];
  const player = createAiSpeechPlayer({now:()=>100000,
    createAudio:()=>{const audio={paused:false,volume:1,play:async()=>{},pause(){this.paused=true;}};recordings.push(audio);return audio;},
    onStart:value=>starts.push(value),onEnd:(...value)=>ends.push(value),onStatus:value=>statuses.push(value),...options});
  player.update({enabled:true,unlocked:true,contextVersion:1});
  return {player,recordings,starts,ends,statuses};
}
test('AI waits behind fixed gift speech, caps the queue and drops old or duplicate replies', async()=>{
  let giftPlaying=true;
  const {player,recordings,starts}=fixture({canStart:()=>!giftPlaying});
  assert.equal(player.enqueue(reply('old',{at:1000})),false);
  player.enqueue(reply('one'));player.enqueue(reply('two'));player.enqueue(reply('three'));
  assert.equal(player.queueLength,2);assert.equal(recordings.length,0);
  assert.equal(player.enqueue(reply('two')),false);
  giftPlaying=false;await player.pump();
  assert.equal(starts[0].id,'two');assert.equal(recordings.length,1);
  recordings[0].onended();await player.pump();assert.equal(starts[1].id,'three');
  player.dispose();
});
test('muting during a pending play prevents late playback and clears pending AI',async()=>{
  let resolvePlay;const loading=new Promise(resolve=>{resolvePlay=resolve;});
  const audio={paused:false,play:()=>loading,pause(){this.paused=true;}};
  const {player,ends}=fixture({createAudio:()=>audio});
  player.enqueue(reply());player.enqueue(reply('two'));player.update({muted:true});
  resolvePlay();await loading;await Promise.resolve();
  assert.equal(audio.paused,true);assert.equal(player.queueLength,0);assert.equal(player.playing,false);
  assert.equal(ends[0][1].cancelled,true);player.dispose();
});
test('resetting memory invalidates both active and pending speech and stale context cannot replay',async()=>{
  const {player,recordings}=fixture();player.enqueue(reply());player.enqueue(reply('two'));
  player.update({contextVersion:2});assert.equal(recordings[0].paused,true);
  assert.equal(player.enqueue(reply('late')),false);assert.equal(player.queueLength,0);
  assert.equal(player.enqueue(reply('new',{contextVersion:2})),true);player.dispose();
});
test('preview and disabled or locked voices never create audio',()=>{
  const {player,recordings}=fixture();
  for(const setting of [{preview:true},{preview:false,enabled:false},{enabled:true,voiceEnabled:false},{voiceEnabled:true,unlocked:false},{unlocked:true,paused:true}]){
    player.update(setting);assert.equal(player.enqueue(reply(String(recordings.length))),false);
  }
  assert.equal(recordings.length,0);player.dispose();
});
test('an unavailable Edge clip keeps the original recordings instead of another browser speaker',async()=>{
  let spoken=0,fallbacks=0;
  const synthesis={getVoices:()=>[{lang:'vi-VN',name:'Microsoft An'}],speak:()=>spoken++};
  const {player,recordings,statuses}=fixture({synthesis,Utterance:class{},onFallback:()=>fallbacks++});
  player.enqueue(reply());recordings[0].onerror();
  assert.equal(spoken,0);assert.equal(fallbacks,1);assert.equal(statuses[0].provider,'fallback');player.dispose();
});

test('without Vietnamese speech the fallback is reported once and no English voice is used',()=>{
  let speaks=0,fallbacks=0;
  const {player,statuses}=fixture({synthesis:{getVoices:()=>[{lang:'en-US'}],speak:()=>speaks++},Utterance:class{},onFallback:()=>fallbacks++});
  player.enqueue(reply('text',{audioUrl:null}));
  assert.equal(speaks,0);assert.equal(fallbacks,1);assert.equal(statuses[0].ok,false);assert.equal(player.playing,false);player.dispose();
});
test('gift interruption stops AI immediately and does not resume its old queue',()=>{
  const {player,recordings}=fixture();player.enqueue(reply());player.enqueue(reply('second'));
  player.interrupt();assert.equal(recordings[0].paused,true);assert.equal(player.queueLength,0);assert.equal(player.playing,false);player.dispose();
});
test('old Windows audio is rejected to keep one consistent speaker',()=>{
  let fallbacks=0;
  const {player,recordings,statuses}=fixture({onFallback:()=>fallbacks++});
  player.enqueue(reply('windows',{audioUrl:url.replace('.mp3','.wav'),voiceProvider:'windows'}));
  assert.equal(recordings.length,0);assert.equal(fallbacks,1);assert.equal(statuses[0].provider,'fallback');
  assert.equal(player.playing,false);player.dispose();
});

test('the user approved local clone WAV shares the existing speech and music lifecycle',()=>{
  const {player,recordings,statuses}=fixture();
  player.enqueue(reply('local',{audioUrl:url.replace('.mp3','.wav'),voiceProvider:'local'}));
  assert.equal(recordings.length,1);assert.equal(player.playing,true);
  recordings[0].onended();assert.equal(statuses[0].provider,'local');assert.equal(statuses[0].ok,true);
  assert.equal(player.playing,false);player.dispose();
});
