const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
require('../src/chat-assistant.js');
require('../src/auto-reply-policy.js');
require('../src/conversation-strategy.js');
const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const stateCode = source.slice(source.indexOf("const AUTO_REPLY_STATES_KEY ="), source.indexOf('async function runAutoReplyDebug'));
const handler = source.slice(source.indexOf("  if (msg.type === 'AI_REPLY') {"), source.indexOf("  if (msg.type === 'CHAT_FEEDBACK_EVENT')"));

function harness(model) {
  const data = {}, calls = [];
  const cfg = { autoReplyMode: 'auto_routine', aiModel: 'deepseek-chat', aiApiUrl: 'https://api.deepseek.com', resumeText: '负责企业软件交付', aiRole: '期望薪资20–25K，可以出差，会Visio' };
  const context = vm.createContext({
    Date, Map, Promise, crypto: require('node:crypto').webcrypto, console,
    AutoReplyPolicy: globalThis.AutoReplyPolicy, ChatAssistant: globalThis.ChatAssistant,
    ChatAssistantService: require('../src/chat-assistant-service.js'), ConversationStrategy: globalThis.ConversationStrategy,
    chrome: { storage: { local: {
      async get(key) { await Promise.resolve(); return structuredClone({ [key]: data[key] }); },
      async set(value) { await Promise.resolve(); Object.assign(data, structuredClone(value)); },
    } }, runtime: { sendMessage: async () => ({}) } },
    getCfg: async () => structuredClone(cfg), defaultCfg: value => value,
    DesktopBridge: { request: async () => { throw new Error('No real desktop access allowed'); } },
    callAISmart: async (...args) => { calls.push(args); return model ? model(...args) : JSON.stringify({ action: 'reply', reply: '了解，谢谢说明。', confidence: 0.9, answerBasis: ['job_context'], sourceRefs: [] }); },
    appendAutoReplyAudit: async () => {}, saveAutoReplyOperation: async value => ({ ...value, operationId: 'test-operation' }), log: () => {},
  });
  vm.runInContext(stateCode, context);
  const route = vm.runInContext(`(function(msg,sender,sendResponse) { ${handler} })`, context);
  const controls = vm.runInContext('({service:chatAssistantService, control:controlAutoReplyConversation, handoff:saveHighIntentHandoff, state:getAutoReplyState})', context);
  return { data, calls, cfg, ...controls, run: message => new Promise(resolve => route({ type: 'AI_REPLY', conversationId: 'A', conversationStable: true, messageKey: 'm1', ...message }, { tab: { url: 'https://www.zhipin.com/web/geek/chat' } }, resolve)) };
}

test('生产入口：邀请面试进入模型，不预先暂停会话', async () => {
  const h = harness();
  const result = await h.run({ hrMessage: '邀请你明天参加面试' });
  assert.equal(result.action, 'reply'); assert.equal(h.calls.length, 1);
  assert.equal((await h.state('A')).paused, false);
  assert.equal((await h.state('B')).paused, false);
  assert.equal((await h.state('A')).history[0].content, '邀请你明天参加面试');
  assert.equal(h.data.highIntentHandoffs, undefined);
});
test('生产入口：薪资说明允许短回应，携带发送前版本、全局简历与补充偏好', async () => {
  const h = harness();
  const result = await h.run({ hrMessage: '薪资结构是固定工资加绩效' });
  assert.equal(result.action, 'reply'); assert.equal(typeof result.revision, 'number');
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0][1][1].content, /负责企业软件交付/);
  assert.match(h.calls[0][1][1].content, /期望薪资20–25K，可以出差，会Visio/);
});
test('生产入口：模型明确需要决定时留下待办，不锁住会话', async () => {
  const h = harness(async () => JSON.stringify({ action: 'handoff', reply: '', missingInformation: '请补充Agent项目中的职责', answerBasis: [] }));
  const result = await h.run({ hrMessage: '做过哪些Agent项目？' });
  assert.equal(result.action, 'handoff'); assert.equal((await h.state('A')).paused, false);
  assert.equal(h.data.highIntentHandoffs.length, 1);
  assert.equal((await h.service.read('A')).draft.reply, '');
});
test('生产入口：生成期间人工接管使旧响应作废，即使模型返回可自动发送', async () => {
  let resolve, begin;
  const ready = new Promise(r => { begin = r; });
  const h = harness(async () => { begin(); return new Promise(r => { resolve = r; }); });
  const pending = h.run({ hrMessage: '我们是双休' }); await ready;
  await h.control('A', 'pause');
  resolve(JSON.stringify({ action: 'reply', reply: '了解，谢谢说明。', confidence: 0.9, answerBasis: ['job_context'] }));
  const result = await pending;
  assert.notEqual(result.action, 'reply'); assert.equal((await h.state('A')).paused, true);
});
test('生产入口：旧队列不能反向覆盖新消息的状态', async () => {
  const h = harness();
  await h.service.observe('A', { hrMessage: '新消息', messageKey: 'm2' });
  const result = await h.run({ hrMessage: '旧消息' });
  assert.equal(result.action, 'ignore'); assert.equal(h.calls.length, 0);
  assert.equal((await h.service.read('A')).latestMessageKey, 'm2');
});
test('用户主动生成草稿遇到事实缺失，也暂停本会话并留下补充入口', async () => {
  const h = harness(async () => JSON.stringify({ action: 'handoff', reply: '', missingInformation: '请补充项目职责' }));
  await h.service.observe('A', { hrMessage: '做过什么项目', messageKey: 'm1' });
  const result = await h.service.handle({ action: 'draft', conversationId: 'A' });
  assert.equal(result.paused, true);
  assert.equal(result.state.draft.reply, '');
  assert.equal(result.state.draft.reason, '请补充项目职责');
  assert.equal(h.data.highIntentHandoffs.length, 1);
});
test('生产存储：并发接管提醒不丢失、不重复，显式恢复只解决当前会话', async () => {
  const h = harness();
  const detection = { category: 'interview', label: '面试安排', reason: '请确认' };
  await Promise.all(['A', 'A', 'B'].map(id => h.handoff(id, detection, { hrMessage: '邀请面试' })));
  assert.equal(h.data.highIntentHandoffs.length, 2);
  await Promise.all([h.control('A', 'pause'), h.control('B', 'pause')]);
  await h.control('A', 'resume');
  assert.equal((await h.state('A')).paused, false); assert.equal((await h.state('B')).paused, true);
  assert.equal(h.data.highIntentHandoffs.filter(r => r.status === 'pending').length, 1);
});
test('生产入口：保存补充说明使生成中的旧回复失效', async () => {
  let finish, begin;
  const ready = new Promise(r => { begin = r; });
  const h = harness(async () => { begin(); return new Promise(r => { finish = r; }); });
  const pending = h.run({ hrMessage: '期望薪资多少？' }); await ready;
  h.cfg.aiRole = '期望薪资30K';
  finish(JSON.stringify({ action: 'reply', reply: '期望20–25K。' }));
  const result = await pending;
  assert.equal(result.action, 'ignore');
  assert.equal((await h.service.read('A')).draft, null);
});
test('生产入口：自定义模型可以自动追问，不需要来源编号或置信分', async () => {
  const h = harness(async () => JSON.stringify({ action: 'reply', reply: '请问主要使用什么流程绘图工具？' }));
  h.cfg.aiModel = 'custom-model'; h.cfg.aiApiUrl = 'https://custom.example/v1';
  const result = await h.run({ hrMessage: '你熟悉我们的绘图工具吗？' });
  assert.equal(result.action, 'reply');
  assert.match(result.reply, /工具？/);
});
test('生产入口：新消息到达使生成中的旧回复失效', async () => {
  let finish, begin;
  const ready = new Promise(r => { begin = r; });
  const h = harness(async () => { begin(); return new Promise(r => { finish = r; }); });
  const pending = h.run({ hrMessage: '你好' }); await ready;
  await h.service.observe('A', { hrMessage: '具体做过什么？', messageKey: 'm2' });
  finish(JSON.stringify({ action: 'reply', reply: '你好。' }));
  assert.equal((await pending).action, 'ignore');
});
test('生产入口：需要新决定只影响本条，下一条普通问题仍自动回复', async () => {
  let turn = 0;
  const h = harness(async () => JSON.stringify(++turn === 1
    ? { action: 'handoff', missingInformation: '请确定明天下午面试时间' }
    : { action: 'reply', reply: '可以出差。' }));
  assert.equal((await h.run({ hrMessage: '确认明天下午面试吗？' })).action, 'handoff');
  await h.service.observe('A', { hrMessage: '能出差吗？', messageKey: 'm2' });
  assert.equal((await h.run({ hrMessage: '能出差吗？', messageKey: 'm2' })).action, 'reply');
});
test('过时结果回报只移除自己的待发送记录，不记录成发送失败', async () => {
  const data = { autoReplyOperations: [{ operationId: 'old' }, { operationId: 'keep' }] };
  const routeCode = source.slice(source.indexOf("  if (msg.type === 'AI_REPLY_RESULT')"), source.indexOf("  if (msg.type === 'CHAT_ASSISTANT_UNKNOWN')"));
  const c = vm.createContext({
    AUTO_REPLY_OPERATIONS_KEY: 'autoReplyOperations', getAutoReplyState: async () => ({}),
    chrome: { storage: { local: {
      get: async () => structuredClone(data),
      set: async value => Object.assign(data, value)
    } }, runtime: { sendMessage: async () => ({}) } },
  });
  const route = vm.runInContext('(function(msg,sendResponse){'+routeCode+'})', c);
  const result = await new Promise(resolve => route({type:'AI_REPLY_RESULT', conversationId:'A', status:'ignored', operationId:'old'}, resolve));
  assert.equal(result.ok, true);
  assert.deepEqual(data.autoReplyOperations.map(r=>r.operationId), ['keep']);
});
