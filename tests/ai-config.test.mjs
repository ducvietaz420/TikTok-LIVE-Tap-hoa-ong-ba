import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { AI_DEFAULTS, loadAiConfig, validateAiConfig, publicAiConfig, saveAiConfig } from '../lib/ai-config.mjs';

test('private AI configuration preserves blank keys and exposes only public fields', async () => {
  const config={...AI_DEFAULTS,apiKey:'private-fake-key-12345'};
  const changed=validateAiConfig(config,{apiKey:'',enabled:true,replyInterval:30});
  assert.equal(changed.apiKey,config.apiKey);
  assert.equal(changed.enabled,true);
  assert.equal(publicAiConfig(changed).configured,true);
  assert.equal(JSON.stringify(publicAiConfig(changed)).includes(config.apiKey),false);
  assert.equal('apiKey' in publicAiConfig(changed),false);
  assert.deepEqual(validateAiConfig(changed,{clearApiKey:true}),{...changed,enabled:false,apiKey:''});
  const root=path.resolve('.runtime');
  const directory=await mkdtemp(path.join(root,'test-ai-config-'));
  try {
    await saveAiConfig(directory,changed);
    assert.equal(JSON.parse(await readFile(path.join(directory,'ai-config.json'),'utf8')).apiKey,config.apiKey);
    assert.deepEqual(await loadAiConfig(directory,{}),changed);
  } finally {
    assert.ok(directory.startsWith(root+path.sep));
    await rm(directory,{recursive:true,force:true});
  }
});

test('AI configuration rejects malformed values atomically',()=>{
  const config={...AI_DEFAULTS,apiKey:''};
  for(const input of [{model:'../../secret'},{model:'https://evil.invalid'},{enabled:'yes'},{replyInterval:0},{dailyLimit:0},{dailyLimit:1001},{apiKey:'bad\nkey'}]) {
    assert.throws(()=>validateAiConfig(config,input));
    assert.deepEqual(config,{...AI_DEFAULTS,apiKey:''});
  }
});

test('comment-first settings accept short intervals without changing the daily budget',()=>{
  const current={...AI_DEFAULTS,apiKey:'private-fake-key-12345',dailyLimit:200};
  assert.equal(AI_DEFAULTS.replyInterval,3);
  assert.equal(validateAiConfig(current,{replyInterval:3}).replyInterval,3);
  assert.equal(validateAiConfig(current,{replyInterval:5}).dailyLimit,200);
  assert.throws(()=>validateAiConfig(current,{replyInterval:2}));
});

test('new configuration defaults to stable 3.1 Flash-Lite while explicit saved models and budgets remain selected', async()=>{
  assert.equal(AI_DEFAULTS.model,'gemini-3.1-flash-lite');
  const workspaceRuntime=path.resolve('.runtime');
  const directory=await mkdtemp(path.join(workspaceRuntime,'test-ai-model-default-'));
  try{
    const fresh=await loadAiConfig(directory,{});
    assert.equal(fresh.model,'gemini-3.1-flash-lite');
    assert.equal(fresh.replyInterval,3);
    const saved={...fresh,apiKey:'private-fake-key-12345',enabled:true,model:'gemini-3.5-flash-lite',dailyLimit:200,replyInterval:5};
    await saveAiConfig(directory,saved);
    assert.deepEqual(await loadAiConfig(directory,{}),saved);
    const selected=validateAiConfig(saved,{model:'gemini-3.1-flash-lite'});
    assert.equal(selected.apiKey,saved.apiKey);
    assert.equal(selected.dailyLimit,200);
    assert.equal(selected.replyInterval,5);
    assert.equal(selected.enabled,true);
  }finally{
    assert.ok(directory.startsWith(workspaceRuntime+path.sep));
    await rm(directory,{recursive:true,force:true});
  }
});
