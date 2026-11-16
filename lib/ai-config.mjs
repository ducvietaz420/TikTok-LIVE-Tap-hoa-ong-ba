import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export const AI_DEFAULTS = Object.freeze({
  enabled: false, model: 'gemini-3.1-flash-lite', replyInterval: 3,
  dailyLimit: 150, situationReactions: true,
});

export async function loadAiConfig(dataDir, env = process.env) {
  let saved = {};
  try { saved = JSON.parse((await readFile(path.join(dataDir, 'ai-config.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch {}
  const apiKey = typeof saved.apiKey === 'string' ? saved.apiKey : (env.GEMINI_API_KEY || '');
  const initial = { ...AI_DEFAULTS, apiKey, enabled: Boolean(apiKey), ...saved };
  try { return validateAiConfig({ ...AI_DEFAULTS, apiKey: '' }, initial); }
  catch { return { ...AI_DEFAULTS, apiKey: '' }; }
}

export function validateAiConfig(current, input = {}) {
  const next = { ...current };
  for (const key of ['enabled', 'situationReactions']) {
    if (key in input) {
      if (typeof input[key] !== 'boolean') throw new Error('Công tắc AI không hợp lệ.');
      next[key] = input[key];
    }
  }
  if ('model' in input) {
    if (typeof input.model !== 'string' || !/^gemini-[a-z0-9][a-z0-9.-]{1,90}$/.test(input.model.trim())) {
      throw new Error('Tên mô hình Gemini không hợp lệ.');
    }
    next.model = input.model.trim();
  }
  if ('apiKey' in input && input.apiKey !== '') {
    if (typeof input.apiKey !== 'string' || !/^[A-Za-z0-9_.-]{10,256}$/.test(input.apiKey.trim())) {
      throw new Error('Khóa Gemini không hợp lệ. Hãy dán lại khóa API.');
    }
    next.apiKey = input.apiKey.trim();
  }
  if (input.clearApiKey === true) { next.apiKey = ''; next.enabled = false; }
  for (const [key, min, max] of [['replyInterval', 3, 120], ['dailyLimit', 1, 1000]]) {
    if (!(key in input)) continue;
    if (!Number.isFinite(input[key]) || input[key] < min || input[key] > max) {
      throw new Error(key === 'replyInterval' ? 'Khoảng cách AI cần từ 3 đến 120 giây.' : 'Giới hạn AI cần từ 1 đến 1.000 lượt mỗi ngày.');
    }
    next[key] = Math.floor(input[key]);
  }
  return next;
}

export function publicAiConfig(config) {
  return { ...AI_DEFAULTS, ...Object.fromEntries(Object.keys(AI_DEFAULTS).map(key => [key, config[key]])), configured: Boolean(config.apiKey) };
}

export async function saveAiConfig(dataDir, config) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'ai-config.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}
