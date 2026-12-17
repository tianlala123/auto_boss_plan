const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Policy = require('../src/greeting-policy.js');
const src = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');

function section(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const scoreJobMatch = vm.runInNewContext(section(background, 'function scoreJobMatch', '// 从简历分析文本中提取弱项关键词') + '\nscoreJobMatch', { CONFIG: { MATCH: { TITLE_WEIGHT: 2, DESC_WEIGHT: 1 } } });
const ui = vm.runInNewContext(section(sidepanel, 'function sortAutoReplyOperations', 'function renderAutoReplyOperations') + '\n({sortAutoReplyOperations, operationWaitLabel})');

test('匹配合并技能与标签，重复关键词及重复来源不额外加分', () => {
  const result = scoreJobMatch({ name: 'Python开发', skills: ['SQL', 'Python'], tags: ['SQL', 'Python'] }, ['Python', 'python', ' SQL ', '']);
  assert.equal(result.score, 4);
  assert.equal(result.hits.length, 2);
  assert.equal(result.hits[0].sources.join('/'), '标题/技能/标签');
  assert.equal(scoreJobMatch({ name: '销售', skills: ['Java'] }, ['SQL']).score, 0);
  assert.equal(scoreJobMatch({}, []).score, 0);
});

test('待处理与草稿按创建时间优先，已回复更新时间不会挤走待办', () => {
  const records = [
    { id: 'reply', status: 'replied', updatedAt: '2026-09-07T10:30:00Z' },
    { id: 'pending', status: 'pending', createdAt: '2026-09-07T10:00:00Z', updatedAt: '2026-09-07T10:35:00Z' },
    { id: 'draft', status: 'draft', createdAt: '2026-09-07T09:00:00Z' },
  ];
  assert.equal(ui.sortAutoReplyOperations(records).map(r => r.id).join(','), 'draft,pending,reply');
  assert.equal(records[0].id, 'reply', '不能修改原始记录顺序');
  const now = Date.parse('2026-09-07T10:10:00Z');
  assert.match(ui.operationWaitLabel(records[1], now), /10 分钟（自记录创建）/);
  assert.equal(ui.operationWaitLabel(records[0], now), '');
  assert.match(ui.operationWaitLabel({ status: 'pending' }, now), /未知/);
  assert.match(ui.operationWaitLabel({ status: 'draft', createdAt: '2026-09-08' }, now), /0 分钟/);
});

test('后台返回保留的完整操作记录，超过十条时待办仍可供界面排序', () => {
  const records = Array.from({ length: 15 }, (_, i) => ({ status: i === 0 ? 'pending' : 'replied', updatedAt: String(i) }));
  let response;
  const block = section(background, "  if (msg.type === 'GET_AUTO_REPLY_OPERATIONS')", "  if (msg.type === 'CLEAR_RUNTIME_LOGS')");
  vm.runInNewContext('(function(){' + block + '})()', { msg: { type: 'GET_AUTO_REPLY_OPERATIONS' }, AUTO_REPLY_OPERATIONS_KEY: 'ops', chrome: { storage: { local: { get: (_, cb) => cb({ ops: records }) } } }, sendResponse: r => response = r });
  assert.equal(response.records.length, 15);
  assert.equal(ui.sortAutoReplyOperations(response.records)[0].status, 'pending');
});

function element() {
  return { children: [], dataset: {}, textContent: '', append(...nodes) { this.children.push(...nodes); }, appendChild(node) { this.children.push(node); }, addEventListener() {} };
}
test('界面显示全部待处理及草稿，不因十条限制丢失；移除无准确定位能力的打开会话入口', () => {
  const nodes = Object.fromEntries(['autoReplyOperationList', 'autoReplyOperationCount'].map(key => [key, element()]));
  const records = Array.from({ length: 12 }, (_, i) => ({ status: i % 2 ? 'pending' : 'draft', positionName: '岗位' + i, createdAt: '2026-09-07T00:00:00Z', conversationUrl: 'https://www.zhipin.com/web/geek/chat' }));
  const sandbox = { records, latestAutoReplyOperations: [], updateOperationsSummary() {}, $: key => nodes[key], document: { createElement: element }, chrome: { tabs: { create() { throw new Error("不应打开标签页"); } } } };
  vm.runInNewContext(section(sidepanel, 'function sortAutoReplyOperations', 'async function refreshAutoReplyOperations') + '\nrenderAutoReplyOperations(records)', sandbox);
  assert.equal(nodes.autoReplyOperationList.children.length, 12);
  const flatten = node => [node.textContent, ...node.children.flatMap(flatten)];
  const texts = flatten(nodes.autoReplyOperationList).join(' ');
  assert.match(texts, /自记录创建/);
  assert.doesNotMatch(texts, /打开会话|会话链接不可用/);
});

const resume = '参与甲项目，团队20人，使用Python开发接口。乙项目采用SQL优化查询，耗时降低30%。';
const goodGreeting = '参与甲项目，团队20人，使用Python开发接口。我希望进一步了解贵岗位的接口开发任务和实际业务场景，结合已有项目经历交流具体工作内容。';
function loadGenerator({ cached = '', outputs = [goodGreeting] } = {}) {
  const calls = [], saved = [];
  const sandbox = {
    GreetingPolicy: Policy, ConversationStrategy: { STRATEGIES: { balanced: { instruction: '自然表达' } } },
    state: { greetingMeta: {} }, log() {}, readResumeAnalysisReport:async()=>null,getCachedGreeting: async () => cached,
    setCachedGreeting: async (key, text) => saved.push(text),
    callAISmart: async (cfg, messages, tokens, temp, unused, unused2, meta) => {
      calls.push({ messages, meta });
      if (meta.purpose === 'greeting-generate') return outputs.shift();
      return JSON.stringify({ avg: 8, naturalness: 8, relevance: 8, differentiation: 8 });
    },
  };
  const api = vm.runInNewContext(section(background, 'function buildJobSignalText', '// ── AI 调用') + '\n({generateGreeting})', sandbox);
  return { api, calls, saved };
}

test('关闭自评时只生成一次，保留原始简历约束，不额外审核', async () => {
  const { api, calls, saved } = loadGenerator();
  assert.equal(await api.generateGreeting({ resumeText: resume, resumeAnalysis: '主导商业项目，效率提升90%' }, { id: 'j1', name: 'Python开发', skills: ['Python'] }, '使用Python开发接口'), goodGreeting);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].meta.purpose, 'greeting-generate');
  assert.doesNotMatch(calls[0].messages[1].content, /90%/);
  assert.match(calls[0].messages[0].content, /从简历与补充说明/);
  assert.deepEqual(saved, [goodGreeting]);
});

test('有效缓存直接复用；旧自评配置不再增加调用', async () => {
  const cfg = { resumeText: resume, greetingSelfReview: true };
  const job = { id: 'j', skills: ['Python'] };
  const cached = loadGenerator({ cached: goodGreeting });
  assert.equal(await cached.api.generateGreeting(cfg, job, 'Python'), goodGreeting);
  assert.equal(cached.calls.length, 0);
  const fresh = loadGenerator();
  assert.equal(await fresh.api.generateGreeting(cfg, job, 'Python'), goodGreeting);
  assert.equal(fresh.calls.map(c => c.meta.purpose).join(','), 'greeting-generate');
});

test('移除事实审核专用阻断，保留发送前基础内容检查', () => {
  assert.equal(Policy.validateFactReview, undefined);
  assert.doesNotMatch(background, /validateFactReview|factsSupported|greeting_fact_review_failed|greeting-fact-review/);
  const deliver = section(background, 'async function runDeliverInternal', '// ── 发送时间检查');
  assert.match(deliver, /GreetingPolicy.validate\(greeting\)/);
  assert.match(deliver, /完整JD适配与招呼语[\s\S]*?generateGreeting\(cfg, job, jdr\?\.success \? jd : '', true\)/);
});

test('手动确认、恢复、失败重试不承接定时时间限制；自动入口明确传入定时来源', async () => {
  const reviewed = section(background, 'async function startReviewedDelivery', 'function checkpointOptions');
  assert.match(reviewed, /runDeliver\(\)/);
  const control = section(background, 'async function applyRunControl', 'chrome.runtime.onMessage');
  assert.match(control, /runDeliver\(\)/);
  const retry = section(background, 'async function retryFailed', 'async function findRecoverableChatTab');
  assert.match(retry, /runDeliver\(\)/);
  assert.match(background, /runDeliver\(state\.scheduledExecution\)/);
  assert.match(background, /进入新的有效时间段，恢复定时投递队列[\s\S]*?runDeliver\(true\)/);
  const wrapper = section(background, 'function runDeliver(', 'async function runDeliverInternal');
  const received = [];
  const api = vm.runInNewContext('let deliveryRunPromise = null;\n' + wrapper + '\nrunDeliver', {
    runViewClearPromise: null,
    runDeliverInternal: async scheduled => received.push(scheduled),
  });
  await api();
  await api(true);
  assert.equal(received.join(','), 'false,true');

  // 执行实际投递入口到首个时间检查；模拟遗留定时队列，不允许据此改变手动来源。
  const entry = section(background, 'async function runDeliverInternal', '  const searchUrl = buildSearchUrl(cfg);');
  for (const scheduled of [false, true]) {
    let ignoreTiming;
    const context = {
      state: { queue: [{}], queueIndex: 0 }, defaultCfg: x => x, getCfg: async () => ({}),
      readDeliveryScheduleState: async () => { throw new Error('不应根据残留定时状态判断来源'); },
      pushPhase() {}, enterPausedState: async () => {},
      gateSendBlocked: async (_, options) => { ignoreTiming = options.ignoreScheduleTiming; return { blocked: true, reason: '测试停止点' }; },
    };
    await vm.runInNewContext(entry + '\n}\nrunDeliverInternal(' + scheduled + ')', context);
    assert.equal(ignoreTiming, !scheduled);
  }
  const deliver = section(background, 'async function runDeliverInternal', '// ── 发送时间检查');
  assert.equal((deliver.match(/ignoreScheduleTiming: !state\.scheduledExecution/g) || []).length, 3);
});
