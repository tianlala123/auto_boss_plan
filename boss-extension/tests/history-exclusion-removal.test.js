const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const Checkpoint = require('../src/delivery-checkpoint');
const History = require('../src/delivery-history');
const Transport = require('../src/delivery-transport');
const read = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const bg = read('background.js');
const part = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)));

test('same-company positions survive ranking; history exclusion and old inputs are removed', () => {
  const rank = vm.runInNewContext(part(bg, 'function rankJobsByHR', '// ── 法人') + '\nrankJobsByHR', { scoreHRTitle: () => 1 });
  assert.equal(rank([{ id: 'a', company: 'same' }, { id: 'b', company: 'same' }]).length, 2);
  assert.equal(History.duplicateReason, undefined);
  assert.doesNotMatch(bg, /priorCompanies|DeliveryHistory\.duplicateReason|每公司最多/);
  assert.doesNotMatch(read('sidepanel.html') + read('sidepanel.js'), /dedupeJobDays|dedupeCompanyDays/);
});

test('checkpoint selection resets ended older rounds, retains same round and unresolved legacy evidence', async () => {
  const job = { id: 'a', runId: 'new' }, old = Checkpoint.create({ id: 'a', runId: 'old' }, { greeting: 'hi' });
  old.steps.greeting.status = 'confirmed'; old.steps.record.status = 'confirmed';
  let stored = old;
  const get = vm.runInNewContext(part(bg, 'async function readDeliveryCheckpoint', 'async function writeDeliveryCheckpoint') + '\nreadDeliveryCheckpoint', {
    DeliveryCheckpoint: Checkpoint, checkpointOptions: greeting => ({ greeting }),
    chrome: { storage: { local: { get: async () => ({ [Checkpoint.STORAGE_KEY]: { a: stored } }) } } },
  });
  assert.equal((await get(job, 'hi', {})).steps.greeting.status, 'pending');
  assert.equal((await get({ ...job, runId: 'old' }, 'hi', {})).steps.greeting.status, 'confirmed');
  old.steps.greeting.status = 'uncertain';
  assert.equal((await get(job, 'hi', {})).runId, 'old');
  delete old.runId;
  assert.equal((await get(job, 'hi', {})).runId, '');
  assert.equal((await get(job, 'hi', {})).steps.greeting.status, 'uncertain');
  stored = undefined;
  assert.equal((await get(job, 'hi', {})).runId, 'new');
});

test('ledger counts each new round once, survives restart, and preserves legacy accounting and history', async () => {
  const stored = { ledger: { a: { recordedAt: 1 } }, day: 3, deliveryHistoryV2: History.recordDelivery({ id: 'a' }, {}, Date.now()) };
  const c = { DeliveryCheckpoint: Checkpoint, DeliveryHistory: History, DELIVERY_COMPLETION_LEDGER_KEY: 'ledger', DELIVERY_SCHEDULE_RUNTIME_KEY: 'schedule',
    chrome: { storage: { local: { get: async () => structuredClone(stored), set: async p => Object.assign(stored, structuredClone(p)) } } } };
  const load = () => vm.runInNewContext(part(bg, 'async function recordDeliveryCompletionOnce', '// ── 流程 2') + '\nrecordDeliveryCompletionOnce', c);
  assert.equal((await load()({ id: 'a' }, { key: 'day' }, {})).firstRecord, false);
  for (const runId of ['one', 'one', 'two', 'two']) await load()({ id: 'a', runId }, { key: 'day' }, {});
  assert.equal(stored.day, 5);
  assert.equal(stored.deliveryHistoryV2.records.length, 3);
  assert.ok(stored.ledger.a);
});

test('contacted jobs use existing chat without friend/add including server already-contacted response', async () => {
  for (const contact of [true, false]) {
    let direct = 0, dom = 0;
    const result = await Transport.routeContact({ id: 'a', securityId: 's', lid: 'l', contact }, {
      enableDirect: true,
      direct: async () => { direct++; return { status: 'skipped', reasonCode: 'already_contacted' }; },
      dom: async job => { assert.equal(job.contact, true); dom++; return { success: true }; },
    });
    assert.equal(direct, contact ? 0 : 1); assert.equal(dom, 1); assert.equal(result.status, 'success');
  }
});

function chatHarness(result = { ok: true, attempted: true, evidence: { verified: true } }) {
  const c = { crypto, document: { body: { innerText: '平台次数限制' }, title: '平台提示' },
    selectAndVerifyTarget: async () => ({ success: true }),
    inspectConversationReplyStatus: () => ({ hasHrReply: false }),
    sendText: async () => { c.sends++; return result; }, sends: 0 };
  vm.createContext(c);
  vm.runInContext(part(read('content-chat.js'), '  const greetingAttempts', '  async function sendResumeStep'), c);
  return c;
}

test('only this attempt receipt confirms recovery; same text, DOM loading and page reload cannot confirm', async () => {
  const c = chatHarness(), msg = { expectedTarget: { jobId: 'a' }, greeting: 'same text' };
  msg.baseline = (await c.prepareGreetingEvidence(msg)).baseline;
  assert.equal((await c.verifyGreetingPresent(msg)).success, false);
  const result = await c.sendGreetingStep(msg); assert.equal(result.success, true);
  assert.equal((await c.sendGreetingStep(msg)).success, true); assert.equal(c.sends, 1);
  assert.equal((await c.verifyGreetingPresent(msg)).success, true);
  const next = { ...msg, baseline: (await c.prepareGreetingEvidence(msg)).baseline };
  assert.equal((await c.verifyGreetingPresent(next)).success, false);
  assert.equal((await chatHarness().verifyGreetingPresent(msg)).success, false);
  assert.equal((await c.verifyGreetingPresent({ ...msg, expectedTarget: { jobId: 'b' } })).success, false);
});

test('platform failure fields and persisted attempt proof survive uncertain results', async () => {
  const c = chatHarness({ ok: false, attempted: true, err: '发送失败' });
  const msg = { expectedTarget: {}, greeting: 'hello' }; msg.baseline = (await c.prepareGreetingEvidence(msg)).baseline;
  const result = await c.sendGreetingStep(msg);
  assert.equal(result.pageText, '平台次数限制'); assert.equal(result.pageTitle, '平台提示');
  let cp = Checkpoint.create({ id: 'a', runId: 'r' }, { greeting: 'hello' });
  cp = Checkpoint.updateStep(cp, 'greeting', 'started', { baseline: msg.baseline });
  cp = Checkpoint.updateStep(cp, 'greeting', 'uncertain', { verified: false });
  assert.equal(cp.steps.greeting.evidence.baseline.token, msg.baseline.token);
  assert.equal((await c.verifyGreetingPresent(msg)).success, false);
});

test('previous-round uncertainty retains an actionable review queue after other work and manual skip does not loop', async () => {
  const job = { id: 'a', runId: 'new' };
  const cp = Checkpoint.create({ id: 'a', runId: 'old' }, { greeting: 'hello' });
  cp.steps.contact.status = 'uncertain';
  const state = { queue: [{ id: 'other', runId: 'new' }], searchRun: { unresolvedJobs: [job] } };
  const stored = { [Checkpoint.STORAGE_KEY]: { a: cp } };
  let outcome = { id: 'a', status: 'uncertain' };
  const c = { state, DeliveryCheckpoint: Checkpoint, RunFunnel: { jobKey: x => x.id }, publicJobOutcomes: () => [outcome],
    chrome: { storage: { local: { get: async () => stored } } },
    persistExecutionQueue: async patch => Object.assign(stored, structuredClone(patch)),
    writeDeliveryCheckpoint: async (cp, step) => { stored.active = { jobKey: cp.jobKey, step }; },
    enterPausedState: async () => { state.phase = 'paused'; },
  };
  const park = vm.runInNewContext(part(bg, 'async function pausePreviousRoundReview', 'async function continueSuccessRun') + '\npausePreviousRoundReview', c);
  assert.equal(await park(), true);
  assert.equal(state.phase, 'paused'); assert.equal(stored.sw_queue[0].id, 'a'); assert.equal(stored.sw_queue_index, 0);
  assert.equal(stored.sw_queue[0].runId, 'old'); assert.equal(stored.sw_queue[0].greeting, 'hello');
  assert.equal(stored.sw_queue[0].recoveringPriorRound, true);
  assert.equal(stored.active.step, 'contact'); assert.equal(cp.steps.greeting.status, 'pending');
  outcome = { ...outcome, reasonCode: 'rejected_by_user' };
  assert.equal(await park(), false);
  assert.equal(cp.steps.contact.status, 'uncertain');
});

test('stop old round → finish other jobs → confirm old greeting → resume does not resend or count as new', async () => {
  let cp = Checkpoint.create({ id: 'a', runId: 'old' }, { greeting: 'original', useAutoSendResume: false });
  cp.steps.contact.status = 'confirmed'; cp.steps.target.status = 'confirmed'; cp.steps.greeting.status = 'uncertain';
  const newJob = { id: 'a', runId: 'new', greeting: 'new draft' };
  const state = { queue: [newJob], queueIndex: 1, searchRun: { unresolvedJobs: [newJob] }, phase: 'delivering' };
  const store = { [Checkpoint.STORAGE_KEY]: { a: cp }, ledger: {}, day: 0 };
  let sendCount = 0, resumed;
  const c = { state, DeliveryCheckpoint: Checkpoint, DeliveryHistory: History, DELIVERY_COMPLETION_LEDGER_KEY: 'ledger', DELIVERY_SCHEDULE_RUNTIME_KEY: 'schedule',
    RunFunnel: { jobKey: x => x.id }, publicJobOutcomes: () => [{ id: 'a', status: 'uncertain' }, { id: 'b', status: 'succeeded' }],
    chrome: { storage: { local: { get: async () => structuredClone(store), set: async p => Object.assign(store, structuredClone(p)) } } },
    persistExecutionQueue: async p => Object.assign(store, structuredClone(p)),
    writeDeliveryCheckpoint: async (value, step) => { store[Checkpoint.STORAGE_KEY].a = structuredClone(value); store[Checkpoint.ACTIVE_KEY] = { jobKey: 'a', step }; },
    enterPausedState: async () => { state.phase = 'paused'; state.paused = true; store.deliverPaused = true; },
    getCfg: async () => ({ useAutoSendResume: true }), defaultCfg: x => x, checkpointOptions: (greeting, cfg) => ({ greeting, ...cfg }), checkDailyLimit: async () => ({ key: 'day' }),
    markDeliveryStep: async (value, step, status, evidence) => { cp = Checkpoint.updateStep(value, step, status, evidence); store[Checkpoint.STORAGE_KEY].a = cp; return cp; },
    clearActiveDeliveryStep: async () => { delete store[Checkpoint.ACTIVE_KEY]; }, updateRunJobState: async () => {},
    verifyDeliveryTarget: async (_, checkpoint) => ({ checkpoint, result: { success: true } }),
    sendToTab: async () => { sendCount++; throw Error('confirmed old greeting must not send'); },
  };
  vm.createContext(c);
  vm.runInContext(part(bg, 'async function recordDeliveryCompletionOnce', '// ── 流程 2') + part(bg, 'async function pausePreviousRoundReview', 'async function continueSuccessRun')
    + part(bg, 'async function resolveUncertainDelivery', 'async function retryFailedDeliveries')
    + part(bg, 'async function readDeliveryCheckpoint', 'async function writeDeliveryCheckpoint')
    + part(bg, 'async function runVerifiedDeliverySteps', 'async function recordDeliveryCompletionOnce'), c);
  c.applyRunControl = async () => {
    state.paused = false;
    resumed = state.queue[0];
    const oldCp = await c.readDeliveryCheckpoint(resumed, resumed.greeting, { useAutoSendResume: true });
    assert.equal(oldCp.steps.resume.status, 'not_requested');
    assert.equal((await c.runVerifiedDeliverySteps(1, oldCp, resumed, resumed.greeting, {})).success, true);
    await c.recordDeliveryCompletionOnce(resumed, { key: 'day' }, {});
  };
  assert.equal(await c.pausePreviousRoundReview(), true);
  await c.resolveUncertainDelivery('confirmed');
  assert.equal(resumed.runId, 'old'); assert.equal(resumed.greeting, 'original'); assert.equal(resumed.recoveringPriorRound, true);
  assert.equal(sendCount, 0); assert.equal(store.day, 1);
  assert.ok(store.ledger[Checkpoint.completionKey({ id: 'a', runId: 'old' })]);
  assert.equal(store.ledger[Checkpoint.completionKey(newJob)], undefined);
  assert.equal((await c.readDeliveryCheckpoint({ id: 'a', runId: 'later' }, 'later greeting', {})).steps.greeting.status, 'pending');
});

test('manual confirmation of prior greeting accounts for the old round and resumes through the existing entry', async () => {
  const job = { id: 'a', runId: 'new', greeting: 'hello' };
  const cp = Checkpoint.create({ id: 'a' }, { greeting: 'hello' });
  cp.steps.greeting.status = 'uncertain';
  const state = { queue: [job], queueIndex: 0, phase: 'paused' };
  const recorded = [], actions = [];
  const stored = { deliverPaused: true, [Checkpoint.STORAGE_KEY]: { a: cp }, [Checkpoint.ACTIVE_KEY]: { jobKey: 'a', step: 'greeting' } };
  const c = { state, DeliveryCheckpoint: Checkpoint, chrome: { storage: { local: { get: async () => stored } } },
    getCfg: async () => ({}), defaultCfg: x => x, readDeliveryCheckpoint: async () => cp, checkpointOptions: greeting => ({ greeting }), checkDailyLimit: async () => ({ key: 'day' }),
    markDeliveryStep: async (cp, ...args) => Checkpoint.updateStep(cp, ...args),
    recordDeliveryCompletionOnce: async job => recorded.push(job), clearActiveDeliveryStep: async () => {},
    updateRunJobState: async () => {}, applyRunControl: async action => actions.push(action), persistExecutionQueue: async () => {},
  };
  const resolve = vm.runInNewContext(part(bg, 'async function resolveUncertainDelivery', 'async function retryFailedDeliveries') + '\nresolveUncertainDelivery', c);
  await resolve('confirmed');
  assert.equal(recorded.length, 1); assert.equal(recorded[0].runId, ''); assert.equal(recorded[0].id, 'a');
  assert.deepEqual(actions, ['resume']);
});

test('accounting an old confirmed greeting rechecks quota before this round can send', async () => {
  const start = bg.indexOf("    if (String(checkpoint.runId || '') !== String(job.runId || '') && checkpoint.steps.greeting?.status === 'confirmed'");
  const end = bg.indexOf("    if (String(checkpoint.runId || '') !== String(job.runId || '') && DeliveryCheckpoint.hasUnresolved", start);
  const c = { job: { id: 'a', runId: 'new', scheduleGroupId: 'today-group' }, checkpoint: { runId: 'old', steps: { greeting: { status: 'confirmed' }, record: { status: 'pending' } } },
    daily: { key: 'day' }, cfg: {}, greeting: 'hello', state: { queue: [{ id: 'a' }, { id: 'b' }] }, reachedSend: false, deferred: [],
    recordDeliveryCompletionOnce: async job => { assert.equal(job.runId, 'old'); assert.equal(job.scheduleGroupId, ''); },
    markDeliveryStep: async () => {}, readDeliveryCheckpoint: async () => ({ runId: 'new' }), checkDailyLimit: async () => ({ reached: true }),
    updateRunJobState: async (job, patch) => c.deferred.push({ job, patch }),
  };
  await vm.runInNewContext('(async()=>{for(let i=0;i<1;i++){' + bg.slice(start, end) + 'reachedSend=true;}})()', c);
  assert.equal(c.reachedSend, false); assert.equal(c.deferred.length, 2);
  assert.ok(c.deferred.every(item => item.patch.reasonCode === 'daily_limit_reached'));
});
