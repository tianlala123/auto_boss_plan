const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
const chat = fs.readFileSync(path.join(src, 'content-chat.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(src, 'sidepanel.html'), 'utf8');

test('生产自动回复不按话题预先阻断模型', () => {
  const handlerStart = background.indexOf("if (msg.type === 'AI_REPLY')");
  const handlerEnd = background.indexOf("if (msg.type === 'CHAT_FEEDBACK_EVENT')", handlerStart);
  const handler = background.slice(handlerStart, handlerEnd);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  assert.doesNotMatch(handler, /AutoReplyPolicy\.detectHighIntent/);
  assert.doesNotMatch(handler, /controlAutoReplyConversation\(conversationId, 'pause', validation\.reason\)/);
  assert.match(handler, /saveHighIntentHandoff/);
  assert.match(handler, /grounding\.missing/);
});

test('聊天页传递会话 URL 且命中后刷新人工接管状态', () => {
  assert.match(chat, /conversationUrl: location\.href/);
  assert.match(chat, /finally \{[\s\S]*refreshAutoReplyControl\(\)/);
});

test('需本人决定的事项沿用最近 AI 操作统一展示', () => {
  assert.match(background, /resolveHighIntentHandoffs\(conversationId\)/);
  assert.match(background, /record\.status === 'pending'/);
  assert.match(background, /record\.status = 'resolved'/);
  assert.match(background, /msg\.type === 'GET_HIGH_INTENT_HANDOFFS'/);
  assert.match(background, /saveAutoReplyOperation/);
  assert.match(sidepanel, /refreshAutoReplyOperations/);
  assert.match(html, /id="autoReplyOperationList"/);
  assert.match(html, /最近 AI 操作/);
  assert.doesNotMatch(html, /id="highIntentHandoff"/);
});

test('模拟调试台与生产一样不按话题提前返回', () => {
  const start = background.indexOf('async function runAutoReplyDebug');
  const end = background.indexOf('async function appendAutoReplyAudit', start);
  const fn = background.slice(start, end);
  const detection = fn.indexOf('AutoReplyPolicy.detectHighIntent');
  const modelCall = fn.indexOf('callAISmart');
  assert.equal(detection, -1); assert.ok(modelCall >= 0);
  assert.doesNotMatch(fn, /高意向规则在模型调用前命中/);
});
