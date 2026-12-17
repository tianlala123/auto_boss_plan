const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '../src');
const bg = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
function section(a, b) { const start = bg.indexOf(a), end = bg.indexOf(b, start + a.length); assert.ok(start >= 0 && end > start); return bg.slice(start, end); }
function harness({ pages = [], auto = true, groups = [] } = {}) {
  const state = { queue: [], queueIndex: 0, jobOutcomes: [], results: [], greetings: {}, greetingMeta: {}, phase: 'idle' };
  const requests = [], messages = [], saved = {};
  const c = vm.createContext({ state, console, Set, Map, Date, URL, crypto: require('node:crypto'),
    RUNTIME_FUNNEL_SNAPSHOT_KEY: 'snapshot', DeliveryCheckpoint: { ...require('../src/delivery-checkpoint'), STORAGE_KEY: 'checkpoints', ACTIVE_KEY: 'active' },
    chrome: { storage: { local: { get: async () => saved, set: async patch => Object.assign(saved, structuredClone(patch)), remove: async () => {} } }, runtime: { sendMessage: async msg => messages.push(msg) } },
    defaultCfg: x => x, getCfg: async () => ({ count: 3, keyword: '工程师', city: '深圳', salaryRange: null }),
    SalaryPolicy: { normalize: () => null, describe: () => '' },
    checkDailyLimit: async () => ({ reached: false, count: 0, limit: 150 }), isPeakHour: () => true,
    parseKeywords: x => [x], parseCities: x => [{ name: x }], parseWelfare: () => [],
    buildSearchUrlForKeywordCity: (kw, city) => `https://example.test/?query=${kw}&city=${city.name}`,
    ensureTab: async url => ({ id: 1 }), ensureInjected: async () => {},
    sendToTab: async (_, msg) => { requests.push(msg); return pages.shift() || { success: true, jobs: [], nextPage: msg.startPage, exhausted: true }; },
    log() {}, progress() {}, rand: async () => {}, updateJobTracker: async () => {},
    waitForCollectionResume: async () => !state.aborted,
    DeliveryHistory: { pruneHistory: () => ({ records: [] }), duplicateReason: () => ({ duplicate: false }) },
    HeadhunterPolicy: { shouldExclude: () => ({ exclude: false }) }, detectBoss: () => false,
    normalizeCompany: x => x, rankJobsByHR: x => x, rankJobsByRecencyAndHR: x => x,
    persistExecutionQueue: async patch => Object.assign(saved, structuredClone(patch)),
    publicJobOutcomes: () => state.jobOutcomes,
    replaceRunJobStates: async items => { state.jobOutcomes = items.map(c.RunFunnel.normalizeOutcome); },
    updateRunJobState: async (job, patch) => { const key = c.RunFunnel.jobKey(job); const item = c.RunFunnel.normalizeOutcome({ ...job, ...patch }); const i = state.jobOutcomes.findIndex(x => c.RunFunnel.jobKey(x) === key); if (i < 0) state.jobOutcomes.push(item); else state.jobOutcomes[i] = item; },
    persistRunViewSnapshot: async () => { saved.snapshot = structuredClone({ searchRun: state.searchRun, outcomes: state.jobOutcomes, funnel: state.funnel }); },
    pushPhase() {}, clearCompletedExecutionState: async () => {}, completeScheduledRun: async () => {},
    readDeliveryScheduleState: async () => ({ runtime: { groupProgress: Object.fromEntries(groups.map(g => [g.id, { quota: g.quota, succeeded: g.succeeded || 0 }])) } }),
    writeDeliveryScheduleRuntime: async () => {}, enterPausedState: async reason => { state.paused = true; state.phase = 'paused'; state.blocker = reason; },
    runDeliver: async () => { throw Error('测试不允许真实发送'); },
    generateGreeting: async () => '您好，我有相关项目经验。',
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'run-funnel.js'), 'utf8') + fs.readFileSync(path.join(root, 'extension-schedule.js'), 'utf8'), c);
  vm.runInContext(section('async function runCollectInternal', 'async function startReviewedDelivery') + section('function currentRunSummary', 'function runDeliver('), c);
  return { c, state, requests, messages, saved, collect: () => c.runCollectInternal({ autoDeliver: auto, deferDelivery: true, scheduleGroups: groups, scheduleSlotKey: groups.length ? 'slot' : '' }) };
}
const job = id => ({ id, name: id, company: `公司${id}`, tags: [] });
test('同公司不同岗位跨补充批次保留，补充与恢复沿用轮次，新任务换轮次', async () => {
  const h = harness({ pages: [
    { success: true, jobs: [{ ...job('a'), company: '同公司' }], nextPage: 2, exhausted: false },
    { success: true, jobs: [{ ...job('b'), company: '同公司' }], nextPage: 3, exhausted: true },
  ] });
  await h.collect();
  const runId = h.state.queue[0].runId;
  assert.ok(runId);
  await h.c.updateRunJobState(h.state.queue[0], { status: 'succeeded' });
  await h.c.runCollectInternal({ ...h.state.searchRun.control, supplement: true, deferDelivery: true });
  assert.equal(h.state.queue[0].id, 'b');
  assert.equal(h.state.queue[0].runId, runId);
  assert.equal(h.saved.sw_queue[0].runId, runId);
  await h.collect();
  assert.notEqual(h.state.runId, runId);
});
test('首批跳过后继续下一页，成功达到目标后不再搜索，结果跨批累计', async () => {
  const h = harness({ pages: [
    { success: true, jobs: [job('a'), job('b')], nextPage: 2, exhausted: false },
    { success: true, jobs: [job('c'), job('d')], nextPage: 3, exhausted: false },
  ] });
  await h.collect();
  await h.c.updateRunJobState(job('a'), { status: 'succeeded' });
  await h.c.updateRunJobState(job('b'), { status: 'skipped' });
  h.state.queueIndex = 2;
  assert.equal(await h.c.continueSuccessRun(), true);
  assert.deepEqual(h.requests.map(x => x.startPage), [1, 2]);
  assert.equal(h.state.funnel.collected, 4);
  assert.equal(h.c.currentRunSummary().ok, 1);
  for (const id of ['c', 'd']) await h.c.updateRunJobState(job(id), { status: 'succeeded' });
  assert.equal(await h.c.continueSuccessRun(), false);
  assert.equal(h.requests.length, 2);
  assert.equal(h.c.currentRunSummary().ok, 3);
  assert.equal(h.c.currentRunSummary().skipped, 1);
  assert.match(h.state.searchRun.endReason, /达到/);
});
test('空的后续页结束，不重新执行上一批；错误保留为暂停而不是耗尽', async () => {
  for (const error of [false, true]) {
    const h = harness({ pages: [{ success: true, jobs: [job('a')], nextPage: 2 }, error ? { success: false, error: 'HTTP 503' } : { success: true, jobs: [], exhausted: true }] });
    await h.collect(); await h.c.updateRunJobState(job('a'), { status: 'skipped' }); h.state.queueIndex = 1;
    assert.equal(await h.c.continueSuccessRun(), false);
    assert.equal(h.state.queue.length, 0);
    assert.equal(h.state.phase, error ? 'paused' : 'done');
    assert.match(error ? h.state.blocker : h.state.searchRun.endReason, error ? /503/ : /用尽/);
  }
});
test('补充候选交还手动挑选，既不发送也不丢已成功记录', async () => {
  const h = harness({ auto: false, pages: [{ success: true, jobs: [job('a')], nextPage: 2 }, { success: true, jobs: [job('b')], nextPage: 3 }] });
  await h.collect(); await h.c.updateRunJobState(job('a'), { status: 'succeeded' }); h.state.queueIndex = 1;
  assert.equal(await h.c.continueSuccessRun(), false);
  assert.equal(h.state.phase, 'review');
  assert.equal(h.messages.at(-1).type, 'QUEUE_READY');
  assert.equal(h.c.currentRunSummary().ok, 1);
});
test('暂停不补充，成功组不再搜索，其他组保留自己的目标', async () => {
  const h = harness({ groups: [{ id: 'g1', enabled: true, keyword: 'A', city: '深圳', quota: 1, succeeded: 1 }, { id: 'g2', enabled: true, keyword: 'B', city: '深圳', quota: 2 }] });
  await h.collect();
  assert.equal(h.requests.length, 1);
  assert.equal(h.state.searchRun.target, 3);
  h.state.paused = true;
  assert.equal(await h.c.continueSuccessRun(), false);
  assert.equal(h.requests.length, 1);
});
test('发送校验期间暂停不启动招呼语，招呼语返回期间暂停不启动附件', async () => {
  for (const duringVerification of [true, false]) {
    const state = {}; const sent = [];
    const send = vm.runInNewContext(section('async function runVerifiedDeliverySteps', 'async function recordDeliveryCompletionOnce') + '\nrunVerifiedDeliverySteps', {
      state,
      verifyDeliveryTarget: async (_, checkpoint) => { if (duringVerification) state.paused = true; return { checkpoint, result: { success: true } }; },
      markDeliveryStep: async (cp, step, status) => { cp.steps[step].status = status; return cp; },
      sendToTab: async (_, message) => { if (message.type === 'PREPARE_GREETING_EVIDENCE') return { success: true, baseline: { token: 'fixture' } }; sent.push(message.type); state.paused = true; return { success: true }; },
    });
    const result = await send(1, { expectedTarget: {}, steps: { contact: { status: 'confirmed' }, greeting: { status: 'pending' }, resume: { status: 'pending' } } }, {}, '你好', {});
    assert.equal(result.paused, true);
    assert.deepEqual(sent, duringVerification ? [] : ['SEND_GREETING_STEP']);
  }
});

test('试运行即使同时携带自动模式也只展示三份预览，不创建补充搜索任务', async () => {
  const h = harness({ pages: [{ success: true, jobs: [job('a'), job('b'), job('c'), job('d')], nextPage: 2 }] });
  await h.c.runCollectInternal({ autoDeliver: true, dryRun: true });
  assert.equal(h.state.searchRun, null);
  assert.equal(h.state.queue.length, 3);
  assert.equal(h.state.queue.every(x => x.greetingApproved), true);
  assert.equal(h.messages.at(-1).dryRun, true);
});

test('已有运行快照恢复后沿用下一页和本轮成功数', async () => {
  const original = harness({ pages: [{ success: true, jobs: [job('a')], nextPage: 6 }] });
  await original.collect();
  await original.c.updateRunJobState(job('a'), { status: 'succeeded' });
  await original.c.persistRunViewSnapshot();
  const restored = harness({ pages: [{ success: true, jobs: [job('b')], nextPage: 7 }] });
  restored.state.searchRun = structuredClone(original.saved.snapshot.searchRun);
  restored.state.jobOutcomes = structuredClone(original.saved.snapshot.outcomes);
  restored.state.funnel = structuredClone(original.saved.snapshot.funnel);
  assert.equal(await restored.c.continueSuccessRun(), true);
  assert.equal(restored.requests[0].startPage, 6);
  assert.equal(restored.c.currentRunSummary().ok, 1);
});

test('生产分页处理器支持第六页，保留整页岗位，并只用有效空列表确认耗尽', async () => {
  let listener; const requests = [];
  const c = vm.createContext({ URL, console, setTimeout: fn => fn(),
    window: { location: { href: 'https://www.zhipin.com/web/geek/job?query=test' } },
    document: { cookie: '', querySelectorAll: () => [] },
    HeadhunterPolicy: { annotateJob: x => x },
    chrome: { runtime: { onMessage: { addListener: fn => { listener = fn; } } } },
    fetch: async url => { requests.push(url); const page = Number(new URL(url, 'https://www.zhipin.com').searchParams.get('page')); return { ok: true, json: async () => ({ code: 0, zpData: { jobList: page === 6 ? Array.from({ length: 30 }, (_, i) => ({ encryptJobId: `j${i}`, jobName: `岗位${i}` })) : [] } }) }; },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'content-search.js'), 'utf8'), c);
  const first = await new Promise(resolve => listener({ type: 'SCRAPE', count: 1, startPage: 6 }, {}, resolve));
  assert.equal(first.jobs.length, 30);
  assert.equal(first.nextPage, 7);
  assert.equal(first.exhausted, false);
  const last = await new Promise(resolve => listener({ type: 'SCRAPE', count: 30, startPage: first.nextPage }, {}, resolve));
  assert.equal(last.exhausted, true);
  assert.equal(last.jobs.length, 0);
  assert.equal(requests.length, 2);
});

test('实际投递循环在成功目标已满时不启动下一岗位，剩余额度不足也不会补充', async () => {
  for (const dailyReached of [false, true]) {
    const h = harness({ pages: [{ success: true, jobs: [job('a')], nextPage: 2 }] });
    await h.collect();
    h.state.queue = [job('next')];
    h.state.queueIndex = 0;
    if (!dailyReached) for (const id of ['x', 'y', 'z']) await h.c.updateRunJobState(job(id), { status: 'succeeded' });
    Object.assign(h.c, {
      gateSendBlocked: async () => ({ blocked: false }), buildSearchUrl: () => '',
      checkDailyLimit: async () => ({ reached: dailyReached, limit: 150 }),
      readDeliveryCheckpoint: async () => { throw Error('不应启动下一岗位'); },
    });
    vm.runInContext(section('async function runDeliverInternal', '// ── 发送时间检查：执行日'), h.c);
    await h.c.runDeliverInternal();
    assert.equal(h.requests.length, 1);
    assert.equal(h.state.phase, 'done');
    assert.match(h.state.searchRun.endReason, dailyReached ? /额度/ : /达到/);
  }
});

test('跨关键词和跨批去重为零仍沿用前进页码，后续新岗位可进入队列', async () => {
  const h = harness({ pages: [
    { success: true, jobs: [job('a')], nextPage: 2 },
    { success: true, jobs: [job('a')], nextPage: 2 },
    { success: true, jobs: [job('a')], nextPage: 3 },
    { success: true, jobs: [job('b')], nextPage: 3 },
  ] });
  h.c.parseKeywords = () => ['A', 'B'];
  await h.collect();
  assert.equal(h.state.searchRun.targets[1].error, '');
  await h.c.updateRunJobState(job('a'), { status: 'skipped' }); h.state.queueIndex = 1;
  assert.equal(await h.c.continueSuccessRun(), true);
  assert.deepEqual(h.requests.map(x => x.startPage), [1, 1, 2, 2]);
  assert.equal(h.state.searchRun.targets.every(x => !x.error), true);
  assert.equal(h.state.queue[0].id, 'b');
});

test('接口未推进页码时保留分页错误，不冒充耗尽或无限重试', async () => {
  const h = harness({ pages: [{ success: true, jobs: [job('a')], nextPage: 1 }] });
  await h.collect();
  await h.c.updateRunJobState(job('a'), { status: 'skipped' }); h.state.queueIndex = 1;
  assert.equal(await h.c.continueSuccessRun(), false);
  assert.match(h.state.blocker, /分页|页码/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.state.searchRun.targets[0].exhausted, false);
});

test('生产采集允许不同页面全部由已见岗位组成，但拒绝相同整页重复响应', async () => {
  for (const repeat of [false, true]) {
    let listener; const requests = [];
    const pages = repeat ? [['a', 'b'], ['a', 'b']] : [['a', 'b'], ['b', 'c'], ['a', 'c'], ['d'], []];
    const c = vm.createContext({ URL, console: { warn() {} }, setTimeout: fn => fn(),
      window: { location: { href: 'https://www.zhipin.com/web/geek/job?query=test' } },
      document: { cookie: '', querySelectorAll: () => [] }, HeadhunterPolicy: { annotateJob: x => x },
      chrome: { runtime: { onMessage: { addListener: fn => { listener = fn; } } } },
      fetch: async url => {
        requests.push(url);
        const ids = pages.shift(); assert.ok(ids, '重复响应应及时结束请求');
        return { ok: true, json: async () => ({ code: 0, zpData: { jobList: ids.map(id => ({ jobId: id, jobName: id })) } }) };
      },
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'content-search.js'), 'utf8'), c);
    const result = await new Promise(resolve => listener({ type: 'SCRAPE', count: 30, startPage: 6 }, {}, resolve));
    assert.equal(result.success, !repeat);
    if (repeat) { assert.match(result.error, /重复返回同一页/); assert.equal(requests.length, 2); }
    else { assert.deepEqual(Array.from(result.jobs, x => x.id), ['a', 'b', 'c', 'd']); assert.equal(result.exhausted, true); }
  }
});

function recoveryHarness({ phase = 'collecting', paused = false, active = null, scheduled = false, auto = true, pending = true } = {}) {
  const h = harness();
  const queue = pending ? [] : [job('next')];
  Object.assign(h.saved, { sw_queue: queue, sw_queue_index: 0, sw_greetings: {}, deliverPaused: paused,
    deliverPauseReason: paused ? '用户暂停' : '', active,
    snapshot: { phase, funnel: { collected: 2 }, outcomes: [{ ...job('done'), status: 'succeeded' }, ...(pending ? [{ ...job('pending'), status: 'awaiting-job-review' }] : [])],
      searchRun: { target: 3, control: { autoDeliver: auto, scheduleSlotKey: scheduled ? 'slot' : '' },
        targets: [{ keyword: '工程师', city: { name: '深圳' }, nextPage: 6 }],
        pendingJobs: pending ? [job('pending')] : [], previousFunnel: { collected: 1 }, endReason: '' } },
  });
  const starts = [], scheduleWrites = [];
  h.c.DeliveryCheckpoint = { ...require('../src/delivery-checkpoint.js'), ACTIVE_KEY: 'active' };
  h.c.runDeliver = async source => { starts.push(source); };
  h.c.writeDeliveryScheduleRuntime = async patch => { scheduleWrites.push(patch); };
  vm.runInContext(section('async function pauseInterruptedDeliveryOnWorkerLoad', 'async function removeRetiredFollowUpSettings'), h.c);
  return { ...h, starts, scheduleWrites, recover: () => h.c.pauseInterruptedDeliveryOnWorkerLoad() };
}

test('生产恢复函数恢复搜索和筛选，不把后台重载变成人工暂停', async () => {
  for (const phase of ['collecting', 'screening', 'preparing']) for (const scheduled of [false, true]) {
    const h = recoveryHarness({ phase, scheduled });
    const result = await h.recover();
    assert.equal(result.paused, false);
    assert.deepEqual(h.starts, [scheduled]);
    assert.equal(h.state.searchRun.targets[0].nextPage, 6);
    assert.equal(h.state.searchRun.pendingJobs[0].id, 'pending');
    assert.equal(h.c.currentRunSummary().ok, 1);
    assert.equal(h.state.jobOutcomes.some(x => h.c.RunFunnel.jobKey(x) === 'pending'), false);
    assert.equal(h.state.funnel.collected, 1);
    assert.equal(h.saved.deliverPaused, false);
    assert.equal(h.scheduleWrites.length, 0);
  }
});

test('生产恢复保留用户主动暂停，空搜索队列也不能自动继续', async () => {
  for (const pending of [false, true]) {
    const h = recoveryHarness({ phase: 'paused', paused: true, pending });
    assert.equal((await h.recover()).paused, true);
    assert.equal(h.state.phase, 'paused');
    assert.equal(h.state.blocker, '用户暂停');
    assert.deepEqual(h.starts, []);
    assert.equal(h.c.currentRunSummary().ok, 1);
  }
});

test('生产恢复保留原发送中断保护，不自动重放发送队列和检查点', async () => {
  for (const phase of ['delivering', 'collecting']) {
    const active = { jobKey: 'next', step: 'greeting', status: 'started' };
    const h = recoveryHarness({ phase, active, pending: false });
    assert.equal((await h.recover()).paused, true);
    assert.match(h.state.blocker, /招呼语发送/);
    assert.deepEqual(h.starts, []);
    assert.deepEqual(h.saved.active, active);
    assert.equal(h.state.queue[0].id, 'next');
  }
});

test('后台恢复未发送的手动挑选队列仍等待选择，不调用投递', async () => {
  const h = recoveryHarness({ phase: 'screening', auto: false, pending: false });
  assert.equal((await h.recover()).paused, false);
  assert.equal(h.state.phase, 'review');
  assert.deepEqual(h.starts, []);
  assert.equal(h.state.queue[0].id, 'next');
});

test('真实恢复加补充链路重筛未完成批次，沿用累计结果且不重抓已保存页面', async () => {
  const h = recoveryHarness();
  let continuation;
  h.c.runDeliver = source => { assert.equal(source, false); continuation = h.c.continueSuccessRun(); return continuation; };
  await h.recover();
  assert.equal(await continuation, true);
  assert.equal(h.requests.length, 0);
  assert.equal(h.state.queue[0].id, 'pending');
  assert.equal(h.state.funnel.collected, 2);
  assert.equal(h.c.currentRunSummary().ok, 1);
});

test('全部薪资排除保存原文和当时条件，超过日志抽样仍保留，配置改变不改旧快照', async () => {
  const jobs = Array.from({ length: 8 }, (_, i) => ({ ...job('salary' + i), salary: '25–40K·14薪' }));
  const h = harness({ pages: [{ success: true, jobs, exhausted: true }] });
  const range = { min: 9, max: 20 };
  h.c.getCfg = async () => ({ count: 3, keyword: '工程师', city: '深圳', salaryRange: range });
  h.c.SalaryPolicy = { normalize: x => x, classify: () => 'outside', describe: x => x.min + '–' + x.max + ' K/月（有重叠即可）' };
  await h.collect();
  assert.equal(h.state.queue.length, 0);
  assert.equal(h.state.jobOutcomes.length, 8);
  range.min = 30; range.max = 60;
  const restored = JSON.parse(JSON.stringify(h.saved.snapshot.outcomes)).map(h.c.RunFunnel.normalizeOutcome);
  for (const result of restored) {
    assert.equal(result.salary, '25–40K·14薪');
    assert.equal(result.reasonCode, 'salary_mismatch');
    assert.match(result.detail, /岗位薪资: 25–40K·14薪/);
    assert.equal(result.filterCondition, '9–20 K/月（有重叠即可）');
  }
});

test('手动目标调至 200 时不再被旧默认每日上限 100 锁住，显式上限与定时上限仍生效', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/sidepanel.html'), 'utf8');
  const sidepanel = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
  require('../src/run-funnel.js');
  const RunFunnel = globalThis.RunFunnel;
  const stored = {};
  const ctx = vm.createContext({
    Date,
    Math,
    Number,
    RunFunnel,
    state: { scheduledExecution: false, searchRun: null },
    chrome: { storage: { local: { get: async key => ({ [key]: stored[key] }) } } },
  });
  vm.runInContext(
    section('function resolveEffectiveDailyLimit', 'async function incrDailyCount'),
    ctx,
  );
  // 旧配置：count=200，dailyLimit 未设置或仍为旧默认值 100
  assert.equal((await ctx.checkDailyLimit({ count: 200 })).limit, 200);
  assert.equal((await ctx.checkDailyLimit({ count: 200, dailyLimit: 100 })).limit, 200);
  assert.equal((await ctx.checkDailyLimit({ count: 60, dailyLimit: 100 })).limit, 100);
  // 显式手动上限低于本轮目标时仍按显式上限执行
  assert.equal((await ctx.checkDailyLimit({ count: 200, dailyLimit: 80, dailyLimitExplicit: true })).limit, 80);
  // 定时计划严格遵循计划 dailyLimit
  ctx.state.scheduledExecution = true;
  assert.equal((await ctx.checkDailyLimit({ count: 200, dailyLimit: 100 })).limit, 100);
  // 显式传入 scheduled:false 时覆盖为手动口径
  assert.equal((await ctx.checkDailyLimit({ count: 200, dailyLimit: 100 }, { scheduled: false })).limit, 200);

  // UI 暴露每日成功上限并保存/联动
  assert.match(html, /id="dailyLimit"[^>]*max="500"/);
  assert.match(sidepanel, /'dailyLimit', 'dailyLimitExplicit'/);
  assert.match(sidepanel, /\$\('count'\)\.addEventListener\('input'/);
  assert.match(sidepanel, /\$\('dailyLimit'\)\.addEventListener\('input'/);
});

test('筛选时排除已投递岗位（BOSS已沟通、历史记录、已确认检查点），不误排同公司其他岗位', async () => {
  const jobs = [
    { ...job('contacted'), company: '公司A', contact: true },
    { ...job('history-hit'), company: '公司B' },
    { ...job('cp-hit'), company: '公司C' },
    { ...job('fresh-same-company'), company: '公司B', contact: false },
  ];
  const h = harness({ pages: [{ success: true, jobs, exhausted: true }] });
  h.c.DeliveryHistory = {
    pruneHistory: () => ({ records: [{ jobId: 'history-hit', companyKey: '公司b', sentAt: Date.now(), result: 'applied' }] }),
  };
  h.c.chrome.storage.local.get = async () => ({
    [h.c.DeliveryCheckpoint.STORAGE_KEY]: {
      cp1: { jobKey: 'cp-hit', expectedTarget: { jobId: 'cp-hit' }, steps: { greeting: { status: 'confirmed' } } },
    },
  });
  await h.collect();
  assert.deepEqual(Array.from(h.state.queue, item => item.id), ['fresh-same-company']);
  assert.equal(h.state.funnel.duplicateJob, 3);
  const filtered = h.state.jobOutcomes.filter(item => item.reasonCode === 'duplicate_job');
  assert.equal(filtered.length, 3);
});
