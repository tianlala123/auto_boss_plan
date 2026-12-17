const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(src, 'sidepanel.html'), 'utf8');

test('AI 回复调试台复用生产策略但不调用页面发送链路', () => {
  const start = background.indexOf('async function runAutoReplyDebug');
  const end = background.indexOf('async function appendAutoReplyAudit', start);
  const fn = background.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /ConversationStrategy\.detectPhase/);
  assert.match(fn, /ConversationStrategy\.buildPrompt/);
  assert.match(fn, /AutoReplyPolicy\.validateForAutoSend/);
  assert.doesNotMatch(fn, /sendToTab|saveAutoReplyState|appendHistory/);
  assert.match(background, /msg\.type === 'DEBUG_AI_REPLY'/);
  assert.match(html, /id="aiReplyDebugPanel"/);
});

test('隐藏运行审计和旧安全配置包已经删除', () => {
  assert.doesNotMatch(background + sidepanel + html, /structuredRunRecords|activeStructuredRunId|P1Tools|GET_RUN_RECORDS|CLEAR_RUN_RECORDS/);
});
