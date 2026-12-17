const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
const code = source.slice(source.indexOf("$('testAiBtn').addEventListener"), source.indexOf('// ── API Key 眼睛切换'));

async function run(kind) {
  let handler, timeout;
  const signal = {};
  const fields = { testAiBtn: { addEventListener: (_, fn) => { handler = fn; } }, aiTestStatus: {},
    aiApiKey: { value: 'test-key' }, aiApiUrl: { value: 'https://example.invalid/chat' } };
  vm.runInNewContext(code, {
    $: id => fields[id], Date, selectedAIModel: () => 'test-model', renderConfigurationUi: () => {},
    AbortSignal: { timeout: ms => { timeout = ms; return signal; } },
    AIResponseAdapter: { requestBody: () => ({}), requireText: () => 'OK' },
    fetch: async (_, options) => {
      assert.equal(options.signal, signal);
      if (kind === 'timeout') { signal.reason = { name: 'TimeoutError' }; throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }); }
      if (kind === 'http') return { ok: false, status: 401 };
      return { ok: true, json: async () => ({}) };
    },
  });
  await handler();
  assert.equal(timeout, 45000);
  assert.equal(fields.testAiBtn.disabled, false);
  return fields.aiTestStatus.textContent;
}
test('connection timeout retains 45 seconds and explains timer-caused AbortError', async () => {
  assert.match(await run('timeout'), /连接测试超时：45 秒/);
});
test('connection success and HTTP rejection remain distinguishable', async () => {
  assert.match(await run('success'), /连接成功/);
  assert.match(await run('http'), /API 返回 401/);
});
