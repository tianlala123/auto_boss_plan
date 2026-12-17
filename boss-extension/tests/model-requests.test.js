const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Adapter = require('../src/ai-response-adapter');
const messages = [{ role: 'user', content: '真实资料与完整JD' }];

test('新版 OpenAI 使用 Chat Completions 低推理及总输出预算，不发送 temperature', () => {
  for (const model of ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']) {
    const body = Adapter.requestBody('https://api.openai.com/v1/chat/completions', model, messages, 1200, 0.5);
    assert.deepEqual(body, { model, messages, max_completion_tokens: 5296, reasoning_effort: 'low' });
    assert.equal(Adapter.requestBody('https://api.openai.com/v1/chat/completions', model, messages, 2400).max_completion_tokens, 6496);
  }
});

test('DeepSeek 与硅基流动使用各自的非思考参数，普通自定义模型不被改写', () => {
  const deepseek = Adapter.requestBody('https://api.deepseek.com/v1/chat/completions', 'deepseek-v4-flash', messages, 1200);
  assert.deepEqual(deepseek.thinking, { type: 'disabled' });
  assert.equal(deepseek.max_tokens, 1200);
  assert.equal(Adapter.requestBody('https://api.siliconflow.cn/v1/chat/completions', 'deepseek-ai/DeepSeek-V4-Flash', messages).enable_thinking, false);
  assert.deepEqual(Adapter.requestBody('https://custom.test/chat/completions', 'my-model', messages), { model: 'my-model', messages, max_tokens: 500, temperature: 0.5 });
  assert.equal(Adapter.requestBody('https://custom.test/chat/completions', 'deepseek-v4-flash', messages).thinking, undefined);
});

test('实际后台共享适配，一次成功只调用一次，不改原文与模型', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
  const code = source.slice(source.indexOf('const AI_REQUEST_TIMEOUT_MS'), source.indexOf('// ── 招呼语生成'));
  const calls = [];
  const call = vm.runInNewContext(code + '\ncallAIDirectDetailed', {
    URL, AbortController, setTimeout, clearTimeout, AIResponseAdapter: Adapter, log() {},
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ choices: [{ message: { content: '合格招呼正文' }, finish_reason: 'stop' }] }) };
    },
  });
  const result = await call({ aiApiKey: 'mock', aiApiUrl: 'https://api.openai.com/v1/chat/completions', aiModel: 'gpt-6-astra' }, messages, 1200, 0.5);
  assert.equal(result.text, '合格招呼正文');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'gpt-6-astra');
  assert.deepEqual(calls[0].body.messages, messages);
  assert.equal(calls[0].body.max_completion_tokens, 5296);
});
