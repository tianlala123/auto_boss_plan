const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

test('historical manual takeover displays paused; actual failure and draft remain unchanged', () => {
  const source = read('sidepanel.js');
  const c = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function sortAutoReplyOperations'), source.indexOf('function renderAutoReplyOperations')), c);
  const records = [
    { status: 'failed', reason: '检测到用户手动发送，已转为人工接管' },
    { status: 'pending', reason: '当前会话已由人工接管' },
    { status: 'failed', reason: 'API 返回 401' },
    { status: 'draft', reason: '当前会话已由人工接管' },
    { status: 'pending', reason: '需要确认面试时间' },
  ];
  const result = c.sortAutoReplyOperations(records);
  assert.equal(result.filter(item => item.status === 'paused').length, 2);
  assert.equal(result.find(item => item.reason === 'API 返回 401').status, 'failed');
  assert.equal(result.filter(item => item.status === 'draft').length, 1);
  assert.equal(result.filter(item => item.status === 'pending').length, 1);
  assert.equal(records[0].status, 'failed'); // display correction does not rewrite storage
  assert.equal(c.operationWaitLabel(result.find(item => item.status === 'paused')), '');
});

test('reply-result route preserves pending, while send failures remain failed', { timeout: 3000 }, async () => {
  const source = read('background.js');
  const code = source.slice(source.indexOf("  if (msg.type === 'AI_REPLY_RESULT')"), source.indexOf("  if (msg.type === 'CHAT_ASSISTANT_UNKNOWN')"));
  const saved = [];
  const route = vm.runInNewContext('(function(msg,sendResponse){' + code + '})', {
    getAutoReplyState: async () => ({}), appendAutoReplyAudit: async () => {},
    AutoReplyPolicy: { ACTIONS: { DRAFT: 'draft', REPLY: 'reply' } },
    saveAutoReplyOperation: async record => saved.push(record),
  });
  for (const status of ['pending', 'failed']) {
    const result = await new Promise(resolve => route({ type: 'AI_REPLY_RESULT', conversationId: 'A', sent: false, status, reason: '原因' }, resolve));
    assert.equal(result.ok, true);
  }
  assert.equal(saved[0].status, 'pending');
  assert.equal(saved[1].status, 'failed');
});
