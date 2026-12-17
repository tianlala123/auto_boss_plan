const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Policy = require('../src/auto-reply-policy.js');
const source = fs.readFileSync(require('node:path').join(__dirname, '../src/content-chat.js'), 'utf8');

test('真实合并入口：重复消息不入队，连续消息只生成一次并使用最新上下文', async () => {
  const timers = new Set(), handled = [];
  let job = '旧JD';
  const c = vm.createContext({ AutoReplyPolicy: Policy, Date, Map, Set, Promise,
    recentIncomingKeys: new Map(), latestMessageKeyByConversation: new Map(), pendingIncomingBatches: new Map(), autoReplyQueue: Promise.resolve(),
    currentJobContext: () => ({ jobDescription: job }), currentPositionName: () => 'FDE', location: { href: 'local' },
    chrome: { runtime: { sendMessage: async () => ({}) } },
    setTimeout: fn => { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn),
    handleIncomingMessage: async value => handled.push(value),
  });
  vm.runInContext(source.slice(source.indexOf('  function queueIncomingPayload'), source.indexOf('  function queueIncomingMessage')), c);
  const meta = { id: 'A', stable: true };
  assert.equal(c.queueIncomingPayload('薪资多少？', meta, 'm1'), true);
  assert.equal(c.queueIncomingPayload('薪资多少？', meta, 'm1'), false);
  job = '新JD'; c.queueIncomingPayload('能出差吗？', meta, 'm2');
  assert.equal(timers.size, 1);
  [...timers][0](); await c.autoReplyQueue;
  assert.equal(handled.length, 1);
  assert.equal(handled[0].text, '薪资多少？\n能出差吗？');
  assert.equal(handled[0].context.jobDescription, '新JD');
});

function sendingHarness(model) {
  const sent = [], reports = [], keys = new Map([['A', 'm1']]);
  const meta = { id: 'A', stable: true };
  const c = vm.createContext({ AutoReplyPolicy: Policy, Date, generatingConversations: new Set(),
    currentAutoReplyMode: 'auto_routine', latestMessageKeyByConversation: keys, conversationChangedAt: 0,
    refreshAutoReplyControl: async () => {}, currentConversationMeta: () => meta,
    currentPositionName: () => 'FDE', INPUT_SELS: [], findVisible: () => ({}), inputText: () => '',
    readAutoReplyControl: async () => ({ ok: true, paused: false, revision: 1 }),
    chrome: { runtime: { sendMessage: model || (async () => ({ ok: true, action: 'reply', reply: '可以出差。', revision: 1 })) } },
    sendText: async (text, options) => { if (!await options.guard()) return { guarded: true }; sent.push(text); return { ok: true }; },
    placeDraft: async () => { throw new Error('正常自动回复不应放入草稿'); },
    reportReplyResult: async value => reports.push(value), chatAssistantPanel: null, location: { href: 'local' },
  });
  vm.runInContext(source.slice(source.indexOf('  async function handleIncomingMessage'), source.indexOf('  async function setupAutoReply')), c);
  return { c, sent, reports, keys, run: key => c.handleIncomingMessage({ text: '能出差吗？', meta, messageKey: key, context: {} }) };
}
test('真实发送入口：两轮有效消息不因15秒冷却变草稿，过时队列不发送', async () => {
  const h = sendingHarness();
  await h.run('m1'); h.keys.set('A', 'm2'); await h.run('m2'); await h.run('m1');
  assert.equal(h.sent.length, 2);
  assert.equal(h.reports.filter(r => r.status === 'replied').length, 2);
});
test('真实发送入口：生成期间收到新消息，旧回复不发送也不落草稿', async () => {
  const h = sendingHarness(async () => { h.keys.set('A', 'm2'); return { ok: true, action: 'reply', reply: '旧回答', revision: 1 }; });
  await h.run('m1');
  assert.equal(h.sent.length, 0); assert.equal(h.reports[0].status, 'ignored');
});
test('真实发送入口：即将发送时人工接管，发送回调再次核对并停止', async () => {
  const h = sendingHarness(); let reads = 0;
  h.c.readAutoReplyControl = async () => ({ ok: true, paused: ++reads > 1, revision: 1 });
  await h.run('m1'); assert.equal(h.sent.length, 0);
});
