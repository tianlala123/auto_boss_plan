const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Adapter = require('../src/ai-response-adapter');
const Ui = require('../src/delivery-ui-state');
const background = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
function section(start, end) {
  const a = background.indexOf(start), b = background.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return background.slice(a, b);
}
const envelope = (content, finish_reason = 'stop') => ({ choices: [{ message: { content }, finish_reason }] });

test('结构错误与空正文分开诊断，不泄露推理、正文或未知usage字段', () => {
  assert.throws(() => Adapter.requireText({ output: '不能猜测' }), e => e.code === 'AI_RESPONSE_FORMAT');
  assert.throws(() => Adapter.requireText(envelope([{type:'image',url:'未知'}])), e => e.code === 'AI_RESPONSE_FORMAT');
  assert.throws(() => Adapter.requireText(envelope('调用工具而非完成', 'tool_calls')), e => e.code === 'AI_RESPONSE_FORMAT');
  const data = envelope('', 'length');
  data.choices[0].message.reasoning_content = 'SECRET_REASONING';
  data.usage = { prompt_tokens: 30, completion_tokens: 1200, completion_tokens_details: { reasoning_tokens: 1200 }, private: 'SECRET' };
  assert.match(Adapter.diagnostics(data), /正文=0字，含推理=是，tokens 输入\/输出\/推理=30\/1200\/1200/);
  assert.doesNotMatch(Adapter.diagnostics(data), /SECRET/);
  assert.match(Adapter.diagnostics(envelope('hello')), /未知\/未知\/未知/);
  assert.throws(() => Adapter.requireText(data), e => e.code === 'AI_EMPTY_RESPONSE');
});

test('通道配置、鉴权和限流立即暂停；5xx保留为临时错误', () => {
  for (const status of [400, 401, 402, 403, 404, 422, 429]) {
    assert.equal(Adapter.channelError(status, {}).code, 'AI_CHANNEL_UNAVAILABLE');
  }
  assert.equal(Adapter.channelError(503, {}).code, 'AI_SERVICE_ERROR');
  assert.equal(Adapter.channelError(200, { error: { code: 'insufficient_quota' } }).code, 'AI_CHANNEL_UNAVAILABLE');
  assert.doesNotMatch(Adapter.channelError(401, { error: { message: 'SECRET' } }).message, /SECRET/);
});

function loadCalls(responses) {
  const budgets = [], logs = [];
  const sandbox = {
    AIResponseAdapter: Adapter, AbortController, URL, setTimeout, clearTimeout,
    log: (...args) => logs.push(args[0]),
    fetch: async (_, options) => {
      budgets.push(JSON.parse(options.body).max_tokens);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return { ok: !next.http || next.http === 200, status: next.http || 200, json: async () => next.data || next };
    },
  };
  const code = section('const AI_REQUEST_TIMEOUT_MS', '// ── 招呼语生成') ;
  const smart = section('const AI_LENGTH_RETRY_MAX_TOKENS', '// ── AI 缓存键');
  const call = vm.runInNewContext(code + smart + '\ncallAISmart', sandbox);
  return { budgets, logs, run: () => call({ aiApiKey: 'test', aiApiUrl: 'https://example.test/chat' }, [], 1200) };
}

test('1200截断只扩容一次至2400，成功后返回正文', async () => {
  const run = loadCalls([envelope('', 'length'), envelope('完整回复')]);
  assert.equal(await run.run(), '完整回复');
  assert.deepEqual(run.budgets, [1200, 2400]);
  assert.ok(run.logs.some(text => text.includes('正文=0字')));
  assert.match(background, /\], 1200, 0\.5/);
});

test('二次截断不发送；非长度空响应、结构错误、鉴权错误不扩容', async () => {
  const truncated = loadCalls([envelope('半句', 'length'), envelope('', 'length')]);
  await assert.rejects(truncated.run, e => e.code === 'AI_EMPTY_RESPONSE');
  assert.deepEqual(truncated.budgets, [1200, 2400]);
  for (const response of [envelope(''), { output: '未知格式' }, { http: 401, data: { error: { message: 'SECRET' } } }]) {
    const run = loadCalls([response]);
    await assert.rejects(run.run);
    assert.deepEqual(run.budgets, [1200]);
    assert.doesNotMatch(run.logs.join(' '), /SECRET/);
  }
});

test('请求超时保留专用错误码，不进行长度扩容', async () => {
  const run = loadCalls([Object.assign(new Error('aborted'), { name:'AbortError' })]);
  await assert.rejects(run.run, e => e.code === 'AI_REQUEST_TIMEOUT');
  assert.deepEqual(run.budgets, [1200]);
});

async function runGenerationBatch(sequence) {
  const advanced = [], contacted = [], paused = [], outcomes = [];
  const sandbox = {
    sequence, state: { greetings: {}, greetingMeta: {}, results: [], queue: [], queueIndex: 0 },
    cfg: {}, jd: 'JD', jdr: { success: true }, greetingContext: {}, total: sequence.length,
    GreetingPolicy: { validate: text => ({ ok: Boolean(text), message: '空内容' }) },
    generateGreeting: async (_, job) => { const result = sequence[job.id]; if (result instanceof Error) throw result; return result; },
    persistExecutionQueue: async patch => { if ('sw_queue_index' in patch) advanced.push(patch.sw_queue_index); },
    updateRunJobState: async (job, patch) => outcomes.push({ id: job.id, ...patch }),
    skipBeforeSend: async (job, i, reason, reasonCode) => { advanced.push(i + 1); outcomes.push({id:job.id,status:'skipped',reason,reasonCode}); },
    recordScheduledJobResult: async () => {}, clearActiveDeliveryStep: async () => {}, progress() {}, log() {},
    enterPausedState: async reason => paused.push(reason), contacted,
  };
  const block = section('      // 完整JD适配与招呼语：', '      checkpoint = await readDeliveryCheckpoint(job, greeting, cfg);');
  await vm.runInNewContext('(async()=>{ let consecutiveGreetingFailures=0; for(let i=0;i<sequence.length;i++){ const job={id:i}; let greeting="", greetingValidation={ok:false}; ' + block + ' contacted.push(i); } })()', sandbox);
  return { advanced, contacted, paused, outcomes, results: sandbox.state.results };
}
const failure = () => Object.assign(new Error('生成未完成'), { code: 'AI_EMPTY_RESPONSE' });

test('连续生成失败仍跳过并继续，不联系失败岗位', async () => {
  const run = await runGenerationBatch([failure(), '好', failure(), failure(), '好', failure(), failure(), failure(), '不应执行']);
  assert.deepEqual(run.contacted, [1, 4, 8]);
  assert.deepEqual(run.advanced, [1, 3, 4, 6, 7, 8]);
  assert.equal(run.paused.length, 0);
  assert.equal(run.outcomes.filter(o => o.status === 'failed').length, 6);
  assert.ok(run.outcomes.filter(o => o.status === 'failed').every(o => o.reasonCode === 'greeting_failed'));
});

test('明确通道故障立即暂停，临时服务失败和超时允许继续', async () => {
  const fatal = await runGenerationBatch([Adapter.channelError(429, {}), '不应执行']);
  assert.equal(fatal.contacted.length, 0);
  assert.equal(fatal.advanced.length, 0);
  assert.match(fatal.paused[0], /AI通道不可用/);
  const transient = await runGenerationBatch([Adapter.channelError(503, {}), Object.assign(new Error('超时'), { code: 'AI_REQUEST_TIMEOUT' }), '好']);
  assert.deepEqual(transient.contacted, [2]);
  assert.equal(transient.paused.length, 0);
});

test('生成失败复用现有重试入口，成功和不确定结果不混入重试', async () => {
  const outcomes = [{id:'a',status:'failed',reasonCode:'greeting_failed'}, {id:'b',status:'succeeded',reasonCode:'success'}];
  const state = { phase:'done', jobOutcomes:outcomes, queue:outcomes };
  const sandbox = { runViewClearPromise:null, runViewCommandCount:0, state, publicJobOutcomes:()=>outcomes, RUNTIME_FUNNEL_SNAPSHOT_KEY:'snapshot', DeliveryCheckpoint:{ACTIVE_KEY:'active'},
    RunFunnel:{ normalizeOutcome:x=>x, jobKey:x=>x.id }, chrome:{storage:{local:{get:async()=>({}), remove:async()=>{}}}},
    clearActiveDeliveryStep:async()=>{}, persistExecutionQueue:async()=>{}, updateRunJobState:async()=>{}, log(){}, runDeliver:async()=>{} };
  const retry = vm.runInNewContext(section('async function retryFailedDeliveries', 'async function findRecoverableChatTab') + '\nretryFailedDeliveries', sandbox);
  assert.equal((await retry()).count, 1);
  assert.equal(state.queue[0].id, 'a');
  assert.equal(Ui.summarizeRunResults(outcomes).retryableFailed, 1);
  outcomes.push({id:'c',status:'uncertain',reasonCode:'send_uncertain'});
  await assert.rejects(retry, /结果不确定/);
});

test('完成后有明确失败则保留现有队列供重载后重试；全成功时照常清理', async () => {
  let outcomes = [{status:'failed',reasonCode:'greeting_failed'}], removed;
  const clean = vm.runInNewContext(section('async function clearCompletedExecutionState', 'async function applyRunControl') + '\nclearCompletedExecutionState', {
    publicJobOutcomes:()=>outcomes, DeliveryCheckpoint:{ACTIVE_KEY:'active'}, chrome:{storage:{local:{remove:async keys=>removed=keys}}},
  });
  await clean();
  assert.equal(removed.includes('sw_queue'), false);
  assert.equal(removed.includes('sw_queue_index'), false);
  assert.equal(removed.includes('active'), true);
  outcomes = [{status:'succeeded',reasonCode:'success'}];
  await clean();
  assert.equal(removed.includes('sw_queue'), true);
});
test('适配跳过不建立联系、不暂停，继续后续岗位',async()=>{
  const run=await runGenerationBatch([Object.assign(new Error('明确不满足必要条件'),{code:'JOB_NOT_SUITABLE'}),'可发送正文']);
  assert.deepEqual(run.contacted,[1]);assert.equal(run.paused.length,0);assert.equal(run.outcomes[0].reasonCode,'job_not_suitable');
});
