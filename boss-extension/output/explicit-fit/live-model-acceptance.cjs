'use strict';
// 临时验收工具：只加载生产生成函数，不启动扩展，不提供投递接口。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'live-cases.json'), 'utf8'));
const cancelled = () => Object.assign(new Error('已取消'), { code: 'CANCELLED' });

function hiddenInput(label, input = process.stdin, output = process.stdout) {
  if (!input.isTTY || !input.setRawMode) return Promise.reject(new Error('请在本机交互终端启动'));
  output.write(label + '（隐藏输入，Enter 确认，Ctrl+C 取消）：');
  return new Promise((resolve, reject) => {
    let value = '';
    const wasRaw = !!input.isRaw;
    const finish = (error) => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.setRawMode(wasRaw);
      input.pause();
      output.write('\n');
      const result = value.trim();
      value = '';
      error ? reject(error) : resolve(result);
    };
    const onEnd = () => finish(cancelled());
    const onData = chunk => {
      for (const char of String(chunk)) {
        if (char === '\u0003' || char === '\u0004' || char === '\u001b') return finish(cancelled());
        if (char === '\r' || char === '\n') return finish();
        if (char === '\b' || char === '\u007f') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    input.setEncoding('utf8');
    input.setRawMode(true);
    input.on('data', onData);
    input.once('end', onEnd);
    input.resume();
  });
}

function validateConfig(endpoint, model, key) {
  let url;
  try { url = new URL(endpoint); } catch { throw new Error('接口地址格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('请输入完整接口地址，不含账户、查询参数或片段');
  if (!model || !key || /[\r\n]/.test(model + key)) throw new Error('模型和 Key 不能为空或包含换行');
  return { aiApiUrl: url.href, aiModel: model, aiApiKey: key };
}

function redact(value, key) {
  if (typeof value === 'string') {
    for (const secret of [key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)].filter(Boolean))
      value = value.split(secret).join('[REDACTED]');
    return value.replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [REDACTED]');
  }
  if (Array.isArray(value)) return value.map(item => redact(item, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined).map(([name, item]) => [name, redact(item, key)]));
  return value;
}

async function run(config, transport, signal, mode = 'live', progress = () => {}) {
  const source = fs.readFileSync(path.join(root, 'src/background.js'), 'utf8');
  const slice = (a, b) => {
    const start = source.indexOf(a), end = source.indexOf(b, start);
    if (start < 0 || end < 0) throw new Error('生产函数边界已变化，请让开发检查工具');
    return source.slice(start, end);
  };
  const report = {
    mode, startedAt: new Date().toISOString(), endpointOrigin: new URL(config.aiApiUrl).origin,
    requestedModel: config.aiModel, sourceSha256: crypto.createHash('sha256').update(source).digest('hex'),
    fictionalOnly: true, sentToRecruiter: false, analysisReport: null,
    status: 'running', networkRequests: 0, cases: [],
  };
  let current, channelFailed = false;
  const memory = {};
  const context = vm.createContext({
    URL, AbortController, setTimeout, clearTimeout,
    AIResponseAdapter: require(path.join(root, 'src/ai-response-adapter.js')),
    GreetingPolicy: require(path.join(root, 'src/greeting-policy.js')),
    state: { greetingMeta: {} }, log() {}, readResumeAnalysisReport: async () => null,
    chrome: { storage: { local: {
      get: async key => ({ [key]: memory[key] }),
      set: async data => Object.assign(memory, data),
    } } },
    fetch: async (url, options) => {
      if (signal.aborted) throw cancelled();
      if (channelFailed || report.networkRequests >= 14)
        throw Object.assign(new Error('渠道失败或已达14次上限，停止批次'), { code: 'AI_CHANNEL_UNAVAILABLE' });
      report.networkRequests++;
      const request = { number: report.networkRequests, response: null };
      current.requests.push(request);
      try {
        const response = await transport(url, { ...options, redirect: 'error', signal: AbortSignal.any([signal, options.signal]) });
        request.httpStatus = response.status;
        if (!response.ok) channelFailed = true;
        const data = await response.clone().json().catch(() => null);
        if (data?.error) channelFailed = true;
        // 不保存响应头、供应商错误体或完整请求；只保存模型输出字段。
        request.response = data && !data.error ? {
          model: data.model, content: data.choices?.[0]?.message?.content,
          finishReason: data.choices?.[0]?.finish_reason,
        } : null;
        return response;
      } catch (error) {
        channelFailed = true;
        throw error;
      }
    },
  });
  vm.runInContext(slice('const AI_REQUEST_TIMEOUT_MS', '// ── 招呼语生成') +
    slice('function buildJobSignalText', '// ── AI 缓存键（通用）'), context);
  for (const item of cases.cases) {
    if (signal.aborted || channelFailed || report.networkRequests >= 14) break;
    current = { ...item, resume: cases.resume, requests: [] };
    report.cases.push(current);
    progress(item.id);
    try {
      current.greeting = await context.generateGreeting({ ...config, resumeText: cases.resume, aiRole: item.supplement },
        { id: item.id, name: cases.jobName, company: '虚构验收公司' }, item.jd, true);
      current.status = 'generated';
    } catch (error) {
      current.status = signal.aborted ? 'cancelled' : error.code === 'JOB_NOT_SUITABLE' ? 'skip' : 'generation_error';
      current.error = { code: error.code || 'GENERATION_ERROR', message: error.message };
    }
    current.requestCount = current.requests.length;
    current.retryCount = Math.max(0, current.requestCount - 1);
  }
  report.status = signal.aborted ? 'cancelled' : channelFailed ? 'channel_failed' :
    report.cases.length < cases.cases.length ? 'request_limit' : 'completed_pending_review';
  report.finishedAt = new Date().toISOString();
  return redact(report, config.aiApiKey);
}

function saveReport(report) {
  const filename = `${report.mode}-result-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  const destination = path.join(__dirname, filename);
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return destination;
}

async function selfTest() {
  const assert = require('node:assert/strict');
  const { PassThrough } = require('node:stream');
  const input = new PassThrough(); input.isTTY = true;
  input.setRawMode = value => { input.isRaw = value; };
  let printed = ''; const output = { write: value => { printed += value; } };
  const entered = hiddenInput('test', input, output);
  input.write('fake-secret-X\u007f\r');
  assert.equal(await entered, 'fake-secret-');
  assert(!printed.includes('fake-secret')); assert.equal(input.isRaw, false);
  const cancel = hiddenInput('cancel', input, output);
  input.write('\u0003'); await assert.rejects(cancel, { code: 'CANCELLED' });
  assert.equal(input.listenerCount('data'), 0);
  assert.throws(() => validateConfig('https://example.invalid/?key=x', 'mock', 'fake'));
  const config = validateConfig('https://example.invalid/v1/chat/completions', 'mock', 'fake-secret-only');
  const greeting = '您好，我参与过客户需求访谈，整理需求清单并制作方案演示，协调项目交付，希望结合这些具体经历参与贵公司的客户方案工作。';
  const controller = new AbortController();
  let calls = 0;
  const report = await run(config, async (_url, options) => {
    calls++;
    assert.equal(options.headers.Authorization, 'Bearer ' + config.aiApiKey);
    const body = JSON.parse(options.body);
    assert.equal(body.temperature, 0.5);
    const user = body.messages[1].content;
    const skip = user.includes('我不接受长期驻场') && !user.includes('请修正');
    return new Response(JSON.stringify({ model: 'mock', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
      decision: skip ? 'skip' : 'apply', reason: 'mock ' + config.aiApiKey,
      greeting: skip ? '' : greeting,
      conflict: skip ? { jdQuote: '必须长期驻场。', candidateQuote: '我不接受长期驻场。' } : {},
    }) } }] }), { status: 200 });
  }, controller.signal, 'offline-self-test');
  assert.equal(report.cases.length, 7); assert.equal(calls, 9);
  assert.equal(report.cases[3].status, 'skip');
  assert.equal(report.cases[5].status, 'generated');
  assert.equal(report.cases[6].retryCount, 1);
  assert(!JSON.stringify(report).includes(config.aiApiKey));
  let failedCalls = 0;
  const failure = await run(config, async () => { failedCalls++; throw new Error('Bearer ' + config.aiApiKey); }, controller.signal, 'offline-self-test');
  assert.equal(failedCalls, 1); assert.equal(failure.status, 'channel_failed');
  assert(!JSON.stringify(failure).includes(config.aiApiKey));
  assert.equal(redact({ message: 'prefix a"b\\c suffix' }, 'a"b\\c').message, 'prefix [REDACTED] suffix');
  const midflight = new AbortController();
  const interrupted = await run(config, async (_url, options) => {
    midflight.abort();
    options.signal.throwIfAborted();
  }, midflight.signal, 'offline-self-test');
  assert.equal(interrupted.networkRequests, 1); assert.equal(interrupted.status, 'cancelled');
  const stopped = new AbortController(); stopped.abort();
  const stop = await run(config, () => { throw new Error('must not call'); }, stopped.signal, 'offline-self-test');
  assert.equal(stop.networkRequests, 0); assert.equal(stop.status, 'cancelled');
  let cappedCalls = 0;
  const capped = await run(config, async () => { cappedCalls++; return new Response(JSON.stringify({ choices: [{ message: { content: 'invalid-json' }, finish_reason: 'stop' }] })); }, controller.signal, 'offline-self-test');
  assert.equal(cappedCalls, 14); assert.equal(capped.networkRequests, 14);
  report.selfTest = { passed: true, realNetworkRequests: 0, hiddenInput: true, cancellation: true, redaction: true, channelStop: true, requestCap: true };
  const destination = saveReport(report);
  assert.deepEqual(JSON.parse(fs.readFileSync(destination, 'utf8')), report);
  console.log('离线自检通过；真实网络请求0次。报告：' + destination);
}

async function main() {
  if (process.argv.includes('--self-test')) return selfTest();
  console.log('7组虚构资料真实模型验收；最多14次请求。不会投递，不读取或修改扩展配置。');
  console.log('填写现有渠道的完整 chat/completions 地址、模型名和 Key。输入三项后开始；Ctrl+C取消。');
  let config;
  try {
    const endpoint = await hiddenInput('完整接口地址');
    const model = await hiddenInput('模型名');
    const key = await hiddenInput('API Key');
    config = validateConfig(endpoint, model, key);
    const controller = new AbortController();
    const onCancel = () => controller.abort();
    process.on('SIGINT', onCancel);
    try {
      const report = await run(config, fetch, controller.signal, 'live', id => console.log('验收：' + id));
      const destination = saveReport(report);
      console.log('状态：' + report.status + '；请求数：' + report.networkRequests);
      console.log('脱敏报告：' + destination);
      console.log('请告诉PM“已运行完成”，由开发读取报告。完成运行不等于质量验收通过。');
    } finally { process.removeListener('SIGINT', onCancel); }
  } catch (error) {
    // 顶层未知错误不输出供应商内容或堆栈，避免意外包含凭据。
    console.log(error.code === 'CANCELLED' ? '已取消，未保存配置。' : '未完成；请检查输入和目录权限，或告知开发。未保存配置。');
    process.exitCode = error.code === 'CANCELLED' ? 0 : 1;
  } finally { if (config) config.aiApiKey = ''; }
}
if (require.main === module) main().catch(() => { console.error('验收工具未完成。'); process.exitCode = 1; });
