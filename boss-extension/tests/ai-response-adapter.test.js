const test = require('node:test');
const assert = require('node:assert/strict');
const Adapter = require('../src/ai-response-adapter.js');
const fs = require('node:fs');
const path = require('node:path');

test('读取 OpenAI 兼容字符串 content', () => {
  const result = Adapter.normalize({ choices: [{ finish_reason: 'stop', message: { content: '  有效回复  ' } }] });
  assert.deepEqual(result, { ok: true, text: '有效回复', finishReason: 'stop', hasReasoning: false, errorCode: null });
});

test('读取分段 content 且不把 reasoning_content 当最终回复', () => {
  const result = Adapter.normalize({ choices: [{ message: { content: [{ type: 'text', text: '第一段' }, { output_text: '第二段' }], reasoning_content: '内部推理' } }] });
  assert.equal(result.text, '第一段第二段');
  assert.equal(result.hasReasoning, true);
});

test('空回复返回可诊断错误并由 requireText 阻断', () => {
  const envelope = { choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '只有推理' } }] };
  assert.equal(Adapter.normalize(envelope).errorCode, 'AI_EMPTY_RESPONSE');
  assert.throws(() => Adapter.requireText(envelope), error => {
    assert.match(error.message, /AI 返回为空.*finish_reason=length/);
    assert.equal(error.code, 'AI_EMPTY_RESPONSE');
    assert.equal(error.finishReason, 'length');
    return true;
  });
});

test('非空但finish_reason=length仍判定为截断并阻断', () => {
  const envelope = { choices: [{ finish_reason: 'length', message: { content: 'LangGraph项目经验与岗位匹配，并' } }] };
  const result = Adapter.normalize(envelope);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'AI_RESPONSE_TRUNCATED');
  assert.equal(result.text, 'LangGraph项目经验与岗位匹配，并');
  assert.throws(() => Adapter.requireText(envelope), error => {
    assert.equal(error.code, 'AI_RESPONSE_TRUNCATED');
    assert.equal(error.finishReason, 'length');
    assert.equal(error.responseLength, result.text.length);
    assert.match(error.message, /AI 返回未完成.*finish_reason=length.*结尾/);
    return true;
  });
});

test('非空但content_filter中止时不得作为成功内容', () => {
  const envelope = { choices: [{ finish_reason: 'content_filter', message: { content: '部分内容' } }] };
  assert.equal(Adapter.normalize(envelope).errorCode, 'AI_RESPONSE_BLOCKED');
  assert.throws(() => Adapter.requireText(envelope), error => error.code === 'AI_RESPONSE_BLOCKED');
});

test('连接测试使用足够输出预算，生产调用遇到截断时采用受控扩容和25秒超时', () => {
  const src = path.join(__dirname, '..', 'src');
  const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
  const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
  const testRegion = sidepanel.slice(sidepanel.indexOf("$('testAiBtn').addEventListener"), sidepanel.indexOf('// ── API Key 眼睛切换'));
  assert.match(testRegion, /AIResponseAdapter\.requestBody/);
  assert.match(testRegion, /8192, 0/);
  assert.equal(Adapter.requestBody('https://api.openai.com/v1/chat/completions', 'gpt-6-astra', [], 8192, 0).max_completion_tokens, 12288);
  assert.doesNotMatch(testRegion, /max_tokens: 10/);
  assert.match(background, /const AI_REQUEST_TIMEOUT_MS = 25 \* 1000/);
  assert.match(background, /const controller = new AbortController\(\)/);
  assert.match(background, /signal: controller\.signal/);
  assert.match(background, /const AI_LENGTH_RETRY_MAX_TOKENS = 2400/);
  assert.match(background, /error\.code === 'AI_EMPTY_RESPONSE' \|\| error\.code === 'AI_RESPONSE_TRUNCATED'/);
  assert.match(background, /AIResponseAdapter\.isLengthLimitFinishReason\(error\.finishReason\)/);
  assert.match(background, /const retryResult = await invoke\(AI_LENGTH_RETRY_MAX_TOKENS\)/);
  assert.match(background, /扩容重试仍失败，禁止缓存和发送/);
});
