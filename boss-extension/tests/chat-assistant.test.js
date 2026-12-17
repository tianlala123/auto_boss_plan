const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/chat-assistant.js');
const Policy = require('../src/auto-reply-policy.js');
const Service = require('../src/chat-assistant-service.js');
const Strategy = require('../src/conversation-strategy.js');
const Realtime = require('../src/realtime-message-policy.js');

function fixture(overrides = {}) {
  const data = {};
  const cfg = { resumeText: '个人做过简历 Agent 原型。\n负责工具调用，目前未上线。' };
  let counter = 0;
  const deps = {
    storage: {
      async get(key) { await Promise.resolve(); return structuredClone({ [key]: data[key] }); },
      async set(value) { await Promise.resolve(); Object.assign(data, structuredClone(value)); },
    },
    config: async () => cfg,
    control: async () => ({ paused: false }),
    uuid: () => `fact-${++counter}`,
    desktop: async () => [],
    generate: async () => ({ action: 'reply', reply: '了解，谢谢说明。', sourceRefs: [] }),
    ...overrides,
  };
  return { service: Service.create(deps), deps, cfg, data };
}
const msg = (action, extra = {}, conversationId = 'hr-A|job-1') => ({ action, conversationId, ...extra });

test('岗位卡保留HR与JD原话，不把多条说明当成已验证事实', () => {
  const state = A.emptyState('A');
  A.observe(state, { companyName: '甲', jobDescription: '双休。薪资结构固定加绩效。', hrMessage: '这边单休，薪资面议。', messageKey: 'm1' }, 100);
  const card = A.jobCard(state);
  assert.equal(card.find(t => t.id === 'schedule').quotes.length, 2);
  assert.equal(card.find(t => t.id === 'schedule').status, '有多条说明，请对照');
  assert.deepEqual(new Set(card.find(t => t.id === 'schedule').quotes.map(q => q.kind)), new Set(['JD', 'HR']));
  assert.equal(card.find(t => t.id === 'employer').status, '尚未说明');
  assert.equal(state.quotes[0].at, 100);
});

for (const phrase of ['社保正常缴纳', '薪资结构是固定工资加绩效', '面试流程是先线上再线下', '我们暂时不安排面试', '不用发简历', '你了解面试流程吗', '你做过面试 Agent 项目吗', '你好方便聊聊吗']) {
  test(`说明或否定不触发人工接管：${phrase}`, () => {
    assert.equal(Policy.detectHighIntent(phrase).matched, false);
    assert.notEqual(Strategy.detectPhase(phrase), Strategy.PHASES.INTERVIEW);
  });
}
for (const phrase of ['邀请你参加面试', '明天下午方便聊一下吗', '面试改期了', '取消明天的面试', '暂时不用发简历，但明天方便参加面试吗', '工资8k能接受吗', '请发一份简历', '需要先交1000元押金']) {
  test(`请求话题分类不等于自动接管：${phrase}`, () => assert.equal(Policy.detectHighIntent(phrase).matched, true));
}
test('同一HR的不同岗位不能被相同会话字段强行匹配', () => {
  assert.equal(Realtime.matchesConversation({ conversationId: 'c', recruiterId: 'h', jobId: 'old', text: 'test' }, { conversationId: 'c', recruiterId: 'h', jobId: 'new' }), false);
});
test('暂停记录不因活跃会话裁剪而消失', () => {
  const states = { paused: { paused: true, updatedAt: 1 }, a: { updatedAt: 3 }, b: { updatedAt: 4 } };
  assert.equal(Policy.pruneStates(states, 1).paused.paused, true);
});
test('同一对话重复采集不更改revision或重复添加证据', async () => {
  const { service } = fixture();
  const input = { hrMessage: '双休', messageKey: 'm1' };
  const first = await service.observe('a', input);
  const second = await service.observe('a', input);
  assert.equal(first.revision, second.revision);
  assert.equal(second.quotes.length, 1);
});
test('并发修改不同会话及同一会话不丢失确认事实，服务重建仍恢复', async () => {
  const { service, deps } = fixture();
  await Promise.all(Array.from({ length: 12 }, (_, i) => service.handle(msg('supplement', { text: `项目事实${i}` }, i % 2 ? 'A' : 'B'))));
  const restarted = Service.create(deps);
  assert.equal((await restarted.read('A')).facts.length, 6);
  assert.equal((await restarted.read('B')).facts.length, 6);
});
test('用户确认的素材快照不随全局简历变化，其他会话不继承', async () => {
  const { service, cfg } = fixture();
  const bound = await service.handle(msg('bind', { resumeId: 'extension' }));
  cfg.resumeText = '销售简历';
  assert.equal((await service.read('hr-A|job-1')).resume.content, bound.state.resume.content);
  assert.equal((await service.read('hr-A|job-2')).resume, null);
});
test('桌面简历版本变动后绑定失败，旧快照保持', async () => {
  const { service } = fixture({ desktop: async () => [{ id: 8, title: 'Agent', content: '版本二', updatedAt: 'v2' }] });
  await service.handle(msg('bind', { resumeId: 'extension' }));
  await assert.rejects(service.handle(msg('bind', { resumeId: '8', version: 'v1' })), /已更新/);
  assert.equal((await service.read('hr-A|job-1')).resume.id, 'extension');
});
test('AI建议必须引用真实候选，不能自动绑定简历', async () => {
  const { service } = fixture({ desktop: async () => [{ id: 8, title: 'Agent', content: '工具调用', updatedAt: 'v1' }], recommend: async () => ({ id: '8', reason: '包含工具调用经验' }) });
  const response = await service.handle(msg('recommend'));
  assert.equal(response.state.recommendation.id, '8');
  assert.equal(response.state.resume, null);
});
test('生成途中用户补充事实使旧稿失效，不能污染另一个会话', async () => {
  let resolve, started;
  const ready = new Promise(r => { started = r; });
  const { service } = fixture({ generate: async () => { started(); return new Promise(r => { resolve = r; }); } });
  await service.observe('A', { hrMessage: '做过什么项目', messageKey: 'm1' });
  const generating = service.handle(msg('draft', {}, 'A'));
  await ready;
  await service.handle(msg('supplement', { text: '个人Agent原型' }, 'A'));
  resolve({ action: 'reply', reply: '了解，谢谢说明。' });
  await assert.rejects(generating, /已变化/);
  assert.equal((await service.read('A')).draft, null);
  assert.equal((await service.read('B')).draft, null);
});
test('人工接管的revision使正在生成的草稿失效', async () => {
  let resolve, started;
  const ready = new Promise(r => { started = r; });
  const { service } = fixture({ generate: async () => { started(); return new Promise(r => { resolve = r; }); } });
  await service.observe('A', { hrMessage: '你好', messageKey: 'm1' });
  const generating = service.handle(msg('draft', {}, 'A')); await ready;
  await service.invalidate('A'); resolve({ action: 'reply', reply: '你好' });
  await assert.rejects(generating, /已变化/);
});
test('非稳定会话不能持久化关联素材', async () => {
  const { service } = fixture();
  await assert.rejects(service.handle(msg('bind', { resumeId: 'extension' }, 'unstable:node1')), /无法可靠识别/);
});
test('取消来源编号审计，模型明确缺资料时才留下待办', () => {
  const sources = [{ id: 'resume:0', kind: 'resume', quote: '个人Agent原型' }];
  assert.equal(A.validateGrounding({ action: 'reply', reply: '请问项目具体涉及什么业务？' }, sources).ok, true);
  assert.equal(A.validateGrounding({ action: 'handoff', reply: '' }, []).missing, true);
  assert.equal(A.validateGrounding({ reply: '请介绍一下项目', missingInformation: '请补充项目和个人职责' }, sources).missing, true);
});
test('同一标识切换岗位会阻断关联', async () => {
  const { service } = fixture();
  await service.observe('A', { positionName: 'Agent开发' });
  await service.observe('A', { positionName: '销售' });
  assert.equal((await service.read('A')).contextConflict, true);
  await assert.rejects(service.handle(msg('bind', { resumeId: 'extension' }, 'A')), /标识发生变化/);
});
test('提示词加载自然表达规则与实际来源，不再让薪资说明一律转人工', () => {
  const prompt = Strategy.buildPrompt(0, '社保正常缴纳', '工程师', '', '', 'balanced', [], '', { sources: [{ id: 'fact:x', kind: 'confirmed_dialogue', quote: '个人Agent原型' }] });
  assert.match(prompt.system, /自然表达规则 v1/);
  assert.match(prompt.system, /尚未授权的新决定/);
  assert.match(prompt.user, /\[fact:x\].*个人Agent原型/);
});
test('桌面记住失败保留本地事实，重复点击不会盲目重试POST', async () => {
  let posts = 0;
  const { service } = fixture({ desktop: async (path, opts) => { if (opts?.method === 'POST') { posts++; throw new Error('timeout'); } return []; } });
  const request = msg('supplement', { text: '个人Agent原型', remember: true });
  await service.handle(request); await service.handle(request);
  const state = await service.read(request.conversationId);
  assert.equal(posts, 1); assert.equal(state.facts.length, 1); assert.equal(state.facts[0].rememberStatus, 'unknown');
});
test('记住事实的桌面请求符合既有契约，撤回不擅自删除桌面记录', async () => {
  const requests = [];
  const { service } = fixture({ desktop: async (path, opts) => { requests.push([path, opts]); return []; } });
  const response = await service.handle(msg('supplement', { text: '个人Agent原型', remember: true }));
  const payload = JSON.parse(requests.find(([, opts]) => opts?.method === 'POST')[1].body);
  assert.deepEqual(Object.keys(payload.sources[0]).sort(), ['excerpt', 'kind', 'reference']);
  assert.equal(payload.sources[0].kind, 'user_confirmation');
  await service.handle(msg('removeFact', { factId: response.state.facts[0].id }));
  assert.equal(requests.length, 2);
});
