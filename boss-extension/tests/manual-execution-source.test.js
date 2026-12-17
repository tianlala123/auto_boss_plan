const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const bg = fs.readFileSync(process.env.DELIVERY_SOURCE_PATH || path.join(__dirname, '../src/background.js'), 'utf8');
const Schedule = require('../src/extension-schedule.js');
const SendPolicy = require('../src/send-policy.js');
function part(a, b) { const i = bg.indexOf(a), j = bg.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return bg.slice(i, j); }
const cfg = { smartSchedule: true, scheduleDays: '1,2,3,4,5,6,7', sendWindows: '09:00-10:00' };
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [2026, 9, 8, 20, 0])); } }
function harness() {
  const state = { queue: [{ id: 'pending' }], queueIndex: 0, results: [{ ok: true }], jobOutcomes: [{ id: 'done', status: 'succeeded' }], greetings: {},
    searchRun: { control: { scheduleSlotKey: 'original-slot', autoDeliver: true }, target: 3, targets: [{ nextPage: 6, error: '' }], pendingJobs: [] }, scheduledExecution: true };
  const c = vm.createContext({ contactWaitTabId:null,runViewClearPromise:null, runViewCommandCount:0, state, Date: FixedDate, ExtensionSchedule: Schedule, SendPolicy,
    defaultCfg: x => x, getCfg: async () => cfg, pushPhase() {}, log() {},
    publicJobOutcomes: () => state.jobOutcomes,
    checkDailyLimit: async () => ({ reached: false }),
    readDeliveryScheduleState: async () => ({ runtime: { currentSlotKey: 'original-slot', status: 'review', pauseKind: 'runtime' } }),
    writeDeliveryScheduleRuntime: async () => {},
    enterPausedState: async reason => { state.paused = true; state.phase = 'paused'; state.blocker = reason; },
    chrome: { storage: { local: { remove: async () => {} } }, runtime: { sendMessage: async () => {} } },
    persistExecutionQueue: async () => {}, updateRunJobState: async () => {},
    collectionRunPromise: null, deliveryRunPromise: null, collectionPhaseBeforePause: 'delivering',
    runDeliver: async () => {},
  });
  vm.runInContext(part('async function gateSendBlocked', '// ── 统一暂停状态') + part('async function applyRunControl', '// resume-analysis-report:start'), c);
  return { c, state };
}
function entry(c) {
  vm.runInContext(part('async function runDeliverInternal', '  const searchUrl = buildSearchUrl(cfg);') + '\nreturn "passed-time-gate";\n}', c);
}
test('定时队列窗口外：手动投递通过，自动投递仍暂停', async () => {
  for (const scheduled of [false, true]) {
    const { c, state } = harness(); entry(c);
    const result = await c.runDeliverInternal(scheduled);
    assert.equal(result, scheduled ? undefined : 'passed-time-gate');
    assert.equal(Boolean(state.paused), scheduled);
    assert.equal(state.searchRun.control.scheduleSlotKey, 'original-slot');
    assert.equal(state.jobOutcomes[0].status, 'succeeded');
  }
});
test('手动投递不受计划星期影响；自动仍遵守计划星期', async () => {
  const { c } = harness();
  const offDay = { ...cfg, scheduleDays: '1' };
  assert.equal((await c.gateSendBlocked(offDay, { ignoreScheduleTiming: true })).blocked, false);
  assert.match((await c.gateSendBlocked(offDay)).reason, /计划执行日/);
});
test('投递选中岗位真实入口以手动方式进入定时队列', async () => {
  const { c, state } = harness(); entry(c);
  let delivery;
  c.runDeliver = scheduled => { delivery = c.runDeliverInternal(scheduled); return delivery; };
  c.rankJobsByRecencyAndHR = x => x;
  vm.runInContext(part('async function startReviewedDelivery', 'const DELIVERY_COMPLETION_LEDGER_KEY'), c);
  await c.startReviewedDelivery(state.queue);
  assert.equal(await delivery, 'passed-time-gate');
});
test('手动继续覆盖未退出的投递或收集循环，保留计数游标和身份', async () => {
  for (const running of ['deliveryRunPromise', 'collectionRunPromise', 'none']) {
    const { c, state } = harness();
    state.queueIndex = 1; state.paused = true;
    if (running !== 'none') c[running] = Promise.resolve();
    let invoked = 0;
    c.runDeliver = async scheduled => { invoked++; assert.equal(scheduled, undefined); };
    const before = JSON.stringify([state.queue, state.queueIndex, state.results, state.jobOutcomes, state.searchRun]);
    await c.applyRunControl('resume');
    assert.equal(state.scheduledExecution, false);
    assert.equal(state.paused, false);
    assert.equal(invoked, running === 'none' ? 1 : 0);
    assert.equal(JSON.stringify([state.queue, state.queueIndex, state.results, state.jobOutcomes, state.searchRun]), before);
    assert.equal((await c.gateSendBlocked(cfg, { ignoreScheduleTiming: !state.scheduledExecution })).blocked, false);
  }
});
test('新的手动收集清除旧执行来源，自动定时收集明确设置来源', async () => {
  const { c, state } = harness();
  c.runCollectInternal = async () => {};
  vm.runInContext(part('function runCollect(', 'async function waitForCollectionResume'), c);
  await c.runCollect({ autoDeliver: true }); assert.equal(state.scheduledExecution, false);
  await c.runCollect({ autoDeliver: true, scheduleSlotKey: 'slot' }); assert.equal(state.scheduledExecution, true);
});
test('窗口外成功目标补充：自动暂停，手动继续沿用下一页及累计成功', async () => {
  for (const manual of [false, true]) {
    const { c, state } = harness(); state.queue = []; state.queueIndex = 0;
    let collected = 0;
    c.runCollectInternal = async context => {
      collected++;
      assert.equal(context.supplement, true);
      assert.equal(context.scheduleSlotKey, 'original-slot');
      assert.equal(state.searchRun.targets[0].nextPage, 6);
      state.queue = [{ id: 'next' }];
    };
    vm.runInContext(part('function currentRunSummary', 'function runDeliver('), c);
    if (manual) await c.applyRunControl('resume');
    assert.equal(await c.continueSuccessRun(), manual);
    assert.equal(collected, manual ? 1 : 0);
    assert.equal(c.currentRunSummary().ok, 1);
    assert.equal(Boolean(state.paused), !manual);
    if (manual) { entry(c); assert.equal(await c.runDeliverInternal(state.scheduledExecution), 'passed-time-gate'); }
  }
});
test('暂停后继续已确认发送检查点，不重复发送招呼语', async () => {
  const { c, state } = harness(); const sent = [];
  c.verifyDeliveryTarget = async (_, checkpoint) => ({ checkpoint, result: { success: true } });
  c.markDeliveryStep = async (cp, step, status) => { cp.steps[step].status = status; return cp; };
  c.sendToTab = async (_, msg) => { sent.push(msg.type); return { success: true }; };
  vm.runInContext(part('async function runVerifiedDeliverySteps', 'async function recordDeliveryCompletionOnce'), c);
  const cp = { expectedTarget: {}, steps: { contact: { status: 'confirmed' }, greeting: { status: 'confirmed' }, resume: { status: 'pending' }, images: { status: 'not_requested' } } };
  state.paused = true;
  assert.equal((await c.runVerifiedDeliverySteps(1, cp, {}, '正文', {})).paused, true);
  await c.applyRunControl('resume');
  assert.equal((await c.runVerifiedDeliverySteps(1, cp, {}, '正文', {})).success, true);
  assert.deepEqual(sent, ['SEND_RESUME_STEP']);
  assert.equal(state.jobOutcomes[0].status, 'succeeded');
});
test('自动恢复仍显式定时；三个发送检查点及补充链路读取当前来源', () => {
  assert.match(bg, /进入新的有效时间段，恢复定时投递队列[\s\S]*?runDeliver\(true\)/);
  const delivery = part('async function runDeliverInternal', '// ── 发送时间检查');
  assert.equal((delivery.match(/ignoreScheduleTiming: !state\.scheduledExecution/g) || []).length, 3);
  assert.doesNotMatch(delivery, /Boolean\(state\.searchRun\?\.control\.scheduleSlotKey\)/);
  assert.match(delivery, /return runDeliverInternal\(state\.scheduledExecution\)/);
  assert.doesNotMatch(part('async function runCollectInternal', 'async function startReviewedDelivery'), /runDeliver\(Boolean\(state\.searchRun/);
});

test('生产后台恢复入口遵守原触发时间语义，之后用户继续可覆盖定时限制', async () => {
  for (const scheduled of [false, true]) {
    const { c, state } = harness(); entry(c);
    if (!scheduled) state.searchRun.control.scheduleSlotKey = '';
    const stored = { snapshot: { phase: 'screening', searchRun: structuredClone(state.searchRun), outcomes: structuredClone(state.jobOutcomes) },
      sw_queue: structuredClone(state.queue), sw_queue_index: 0, sw_greetings: {} };
    c.RUNTIME_FUNNEL_SNAPSHOT_KEY = 'snapshot';
    c.DeliveryCheckpoint = require('../src/delivery-checkpoint.js');
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/run-funnel.js'), 'utf8'), c);
    c.chrome.storage.local.get = async () => stored;
    let delivery;
    c.runDeliver = source => { delivery = c.runDeliverInternal(source); return delivery; };
    vm.runInContext(part('async function pauseInterruptedDeliveryOnWorkerLoad', 'async function removeRetiredFollowUpSettings'), c);
    await c.pauseInterruptedDeliveryOnWorkerLoad();
    assert.equal(await delivery, scheduled ? undefined : 'passed-time-gate');
    assert.equal(Boolean(state.paused), scheduled);
    if (scheduled) {
      assert.match(state.blocker, /发送窗口/);
      await c.applyRunControl('resume');
      assert.equal(await delivery, 'passed-time-gate');
      assert.equal(state.searchRun.control.scheduleSlotKey, 'original-slot');
    }
  }
});
