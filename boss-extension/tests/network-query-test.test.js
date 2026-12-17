const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../src/network-query-test.js');
const adapter = require('../src/ai-response-adapter.js');
const now = new Date('2026-10-13T06:00:00Z');
const config = { apiUrl: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-v4-flash', apiKey: 'test-secret-not-real' };
const answer = { title: 'NASA Reports New Scientific Measurements', publishedDate: '2026-10-12', url: 'https://www.nasa.gov/news/test-announcement/',
  summary: 'The research team measured the atmosphere using a newly calibrated instrument and published the observations for independent scientific analysis.' };
const envelope = content => ({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) }, finish_reason: 'stop' }] });

// DOM 契约模拟：来源提取与 UI 交互测试；不声称是浏览器解析/布局验收。
function documentFixture({ title = answer.title, dates = [answer.publishedDate], paragraphs = [answer.summary], jsonld = [] } = {}) {
  const nodes = {};
  function node() { return { events: {}, children: [], disabled: false, textContent: '',
    addEventListener(event, handler) { this.events[event] = handler; },
    replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); } }; }
  return {
    nodes, getElementById(id) { return nodes[id] ||= node(); },
    createElement(tag) {
      if (tag !== 'template') return node();
      return { content: {
        querySelector(selector) {
          if (selector === 'h1') return { textContent: title };
          if (selector === 'article') return { querySelectorAll(selector) { return selector === 'p' ? paragraphs.map(textContent => ({ textContent })) : []; } };
          return null;
        },
        querySelectorAll(selector) { return selector.startsWith('meta') ? dates.map(date => ({ getAttribute() { return date; } })) : jsonld.map(textContent => ({ textContent })); },
      } };
    },
  };
}
async function execute(content, options = {}) {
  const calls = [];
  const response = await api.run(config, { adapter, now, signal: new AbortController().signal, document: documentFixture(options.page),
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        if (options.error) throw options.error;
        return { ok: !options.http, status: options.http, json: async () => envelope(content) };
      }
      if (options.sourceError) throw options.sourceError;
      return { ok: !options.sourceHttp, status: options.sourceHttp, headers: new Headers({ 'content-type': options.sourceType || 'text/html' }), text: async () => '<article>fixture</article>' };
    } });
  return { response, calls };
}

test('recent fixed public question and adapter use no personal data or guessed search parameters', async () => {
  const { response, calls } = await execute(answer);
  assert.equal(response.state, 'verified');
  assert.match(response.reason, /不证明模型内部/);
  assert.equal(calls.length, 2);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.messages.length, 1);
  assert.match(body.messages[0].content, /2026-10-07 至 2026-10-13/);
  assert.equal(body.tools, undefined); assert.equal(body.web_search_options, undefined);
  assert.deepEqual(body, adapter.requestBody(config.apiUrl, config.model, body.messages, 2048, 0));
  assert.doesNotMatch(calls[0].init.body, /resumeText|chatHistory|test-secret/);
  assert.equal(calls[1].init.headers, undefined);
  assert.equal(calls[1].init.credentials, 'omit'); assert.equal(calls[1].init.redirect, 'error');
  assert.equal(calls[1].init.referrerPolicy, 'no-referrer');
  assert.doesNotMatch(JSON.stringify(response), /test-secret/);
});

test('OK, self claims, fabricated or unsafe links never constitute search evidence', async () => {
  for (const content of ['OK', '我已搜索 https://www.nasa.gov/', { unavailable: true }, { ...answer, url: 'https://invented.example/news' },
    { ...answer, publishedDate: '' }, { ...answer, summary: 'I searched.' }]) {
    const { response, calls } = await execute(content);
    assert.equal(response.state, 'unverified'); assert.equal(calls.length, 1);
  }
  for (const url of ['http://127.0.0.1/', 'http://10.0.0.1/', 'https://localhost/', 'https://[::1]/', 'https://www.nasa.gov.evil.test/a',
    'https://user:pass@www.nasa.gov/news/a', 'https://www.nasa.gov:5001/a', 'file:///etc/passwd', 'javascript:alert(1)',
    'https://www.nasa.gov/a?secret=x', 'https://www.nasa.gov/a#secret']) assert.equal(api.sourceUrl(url), null);
});

test('HTTP 200 with matching title/date but unrelated body fails, and each evidence element is required', async () => {
  for (const page of [{ paragraphs: ['Unrelated facts'] }, { title: 'Another article' }, { dates: [] },
    { dates: ['2026-09-12'] }, { dates: ['2026-10-12', '2026-10-11'] }]) {
    const { response } = await execute(answer, { page }); assert.equal(response.state, 'unverified');
  }
  const { response } = await execute({ ...answer, publishedDate: '2026-10-01' }, { page: { dates: ['2026-10-01'] } });
  assert.equal(response.state, 'unverified'); assert.match(response.reason, /范围/);
  const fabricated = await execute(answer, { sourceError: new Error('404') });
  assert.equal(fabricated.response.state, 'unverified');
});

test('publication metadata must belong to matching article; updated date or plain date mention is insufficient', () => {
  const good = JSON.stringify({ '@graph': [{ '@type': 'NewsArticle', headline: answer.title, datePublished: '2026-10-12T12:00:00Z' }] });
  const page = api.extractPage('', documentFixture({ dates: [], jsonld: [good] }));
  assert.deepEqual(page.dates, ['2026-10-12']);
  for (const record of [{ '@type': 'Organization', headline: answer.title, datePublished: answer.publishedDate },
    { '@type': 'Article', headline: 'Other title', datePublished: answer.publishedDate },
    { '@type': 'Article', headline: answer.title, dateModified: answer.publishedDate }]) {
    assert.deepEqual(api.extractPage('', documentFixture({ dates: [], jsonld: [JSON.stringify(record)] })).dates, []);
  }
});

test('unreadable source is unverified; API failures, timeout and invalid envelope are request failures without secret echo', async () => {
  const source = await execute(answer, { sourceError: new TypeError('CORS') });
  assert.equal(source.response.state, 'unverified'); assert.match(source.response.reason, /CORS/);
  for (const options of [{ http: 401 }, { http: 429 }, { error: new TypeError(config.apiKey) }, { error: new DOMException('timeout', 'TimeoutError') }]) {
    const { response, calls } = await execute(answer, options);
    assert.equal(response.state, 'failed'); assert.equal(calls.length, 1); assert.doesNotMatch(JSON.stringify(response), /test-secret/);
  }
  const empty = await execute(''); assert.equal(empty.response.state, 'failed');
  const leaked = await execute({ ...answer, summary: answer.summary + config.apiKey });
  assert.equal(leaked.response.state, 'unverified'); assert.equal(leaked.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(leaked.response), /test-secret/);
});

test('UI prevents concurrent clicks; changing then restoring config invalidates late response and clears prior result', async () => {
  const document = documentFixture(); let current = { ...config }; let resolve; let calls = 0;
  api.mount(document, () => current, adapter, () => { calls++; return new Promise(done => { resolve = done; }); });
  const button = document.nodes.testNetworkBtn, status = document.nodes.networkTestStatus;
  const click = button.events.click(); assert.equal(button.disabled, true);
  await button.events.click(); assert.equal(calls, 1);
  current = { ...config, model: 'another-model' }; document.nodes.directApiConfig.events.input();
  assert.match(status.textContent, /配置已变化/);
  current = { ...config }; document.nodes.directApiConfig.events.change();
  resolve({ ok: true, json: async () => envelope('OK') }); await click;
  assert.match(status.textContent, /配置已变化/); assert.equal(button.disabled, false);
  assert.equal(document.nodes.networkTestDetails.children.length, 0);
  const retry = button.events.click(); assert.equal(status.textContent, '正在查询…');
  resolve({ ok: true, json: async () => envelope('OK') }); await retry;
  assert.equal(status.textContent, '本次查询未通过');
  assert.ok(document.nodes.networkTestDetails.children.length > 0);
  current = { ...config, apiUrl: 'https://api.openai.com/v1/chat/completions' }; document.nodes.directApiConfig.events.click();
  assert.match(status.textContent, /配置已变化/); assert.equal(document.nodes.networkTestDetails.children.length, 0);
});

test('UI missing configuration returns readable failure and releases only its own button', async () => {
  const document = documentFixture(); let calls = 0;
  api.mount(document, () => ({ ...config, apiKey: '' }), adapter, () => { calls++; });
  await document.nodes.testNetworkBtn.events.click();
  assert.equal(calls, 0); assert.equal(document.nodes.networkTestStatus.textContent, '请求失败');
  assert.equal(document.nodes.testNetworkBtn.disabled, false);
  assert.match(document.nodes.networkTestDetails.children.map(node => node.textContent).join(' '), /API Key/);
});

test('async option rebuild invalidates successful result and escaped display preserves a safe source link', async () => {
  const currentAnswer = { ...answer, publishedDate: new Date().toISOString().slice(0, 10) };
  const document = documentFixture({ dates: [currentAnswer.publishedDate] });
  let changed; let current = { ...config }; let calls = 0;
  document.defaultView = { MutationObserver: class {
    constructor(callback) { changed = callback; }
    observe(target, options) { assert.equal(target, document.nodes.directApiConfig); assert.equal(options.subtree, true); }
  } };
  api.mount(document, () => current, adapter, async () => ++calls === 1
    ? { ok: true, json: async () => envelope(currentAnswer) }
    : { ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<article>fixture</article>' });
  await document.nodes.testNetworkBtn.events.click();
  assert.equal(document.nodes.networkTestStatus.textContent, '已验证联网查询');
  const link = document.nodes.networkTestDetails.children.find(node => node.href);
  assert.equal(link.href, answer.url); assert.equal(link.rel, 'noopener noreferrer');
  current = { ...config, model: 'asynchronously-selected-model' };
  await Promise.resolve(); changed();
  assert.equal(document.nodes.networkTestStatus.textContent, '配置已变化，请重新测试');
  assert.equal(document.nodes.networkTestDetails.children.length, 0);
});

test('integration keeps ordinary connection and business scripts unchanged, adds direct accessible result with wrapping', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/sidepanel.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../src/sidepanel.css'), 'utf8');
  const source = fs.readFileSync(path.join(__dirname, '../src/network-query-test.js'), 'utf8');
  assert.match(html, /id="testAiBtn">测试连接/); assert.match(html, /id="testNetworkBtn"/);
  assert.match(html, /id="networkTestStatus" role="status" aria-live="polite"/);
  assert.ok(html.indexOf('src="network-query-test.js"') > html.indexOf('src="sidepanel.js"'));
  assert.match(css, /\.connection-test \{[^}]*flex-wrap: wrap/);
  assert.doesNotMatch(source, /chrome\.storage|sendMessage|resumeText|chatHistory|innerHTML\s*=\s*result/);
});

test('model diagnostics identify format, unavailable, missing fields and length before any source request', async () => {
  for (const [content, expected] of [['OK', /有效 JSON/], [{ unavailable: true }, /明确返回 unavailable=true/],
    [{ title: answer.title }, /publishedDate、url、summary/], [{ ...answer, summary: 'short' }, /5字符/],
    [{ ...answer, publishedDate: 'unknown' }, /publishedDate/], [{ ...answer, url: 'http://localhost/' }, /url/]]) {
    const { response, calls } = await execute(content);
    assert.match(response.stages.model, expected);
    assert.match(response.stages.source, /^未执行/); assert.match(response.stages.check, /^未执行/);
    assert.equal(calls.length, 1); assert.ok(response.modelReturn);
  }
});

test('three stages distinguish HTTP failures, unreadable source and independent content checks', async () => {
  const apiError = (await execute(answer, { http: 401 })).response;
  assert.match(apiError.stages.model, /认证.*401/); assert.match(apiError.stages.source, /未执行/);
  const timeout = (await execute(answer, { error: new DOMException('', 'TimeoutError') })).response;
  assert.match(timeout.stages.model, /超时/);
  const sourceError = (await execute(answer, { sourceHttp: 403 })).response;
  assert.match(sourceError.stages.model, /通过/); assert.match(sourceError.stages.source, /HTTP 403/); assert.match(sourceError.stages.check, /未执行/);
  const notHtml = (await execute(answer, { sourceType: 'application/json' })).response;
  assert.match(notHtml.stages.source, /不是 HTML/);
  const mismatch = (await execute(answer, { page: { paragraphs: ['Unrelated facts'] } })).response;
  assert.equal(mismatch.stages.source, '读取成功');
  assert.match(mismatch.stages.check, /标题：通过；发布日期：通过；正文事实：来源正文不能支持/);
});

test('HTML acquired but parser failure is a content-stage error, not a source-not-read claim', async () => {
  let calls = 0;
  const result = await api.run(config, { adapter, now, signal: new AbortController().signal,
    document: { createElement() { throw new Error('parser unavailable'); } },
    fetch: async () => ++calls === 1 ? { ok: true, json: async () => envelope(answer) }
      : { ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<html></html>' },
  });
  assert.equal(result.stages.source, '读取成功'); assert.match(result.stages.check, /解析失败：已读取 HTML/);
});

test('redaction covers decoded keys and field names, authentication objects, bearer, JWT, URL secrets and raw text', () => {
  const escaped = config.apiKey.replaceAll('t', '\\u0074');
  const raw = `{"${escaped}":"${escaped}","summary":"public fact","headers":{"Authorization":"Basic hidden-basic"},"access_token":"hidden-token","url":"https://name:hidden-pass@www.nasa.gov/a?token=hidden-query#hidden-fragment"}`;
  const safe = api.redact(raw, config.apiKey);
  assert.ok(!api.redact('```json\n' + raw + '\n```', config.apiKey).includes(config.apiKey));
  assert.match(safe, /public fact/);
  for (const secret of [config.apiKey, 'hidden-basic', 'hidden-token', 'hidden-pass', 'hidden-query', 'hidden-fragment']) assert.ok(!safe.includes(secret), secret);
  const plain = api.redact('Authorization: Bearer unknown-value\napi_key="other-value"\nsk-synthetic-secret\neyJabc.def.ghi', config.apiKey);
  for (const secret of ['unknown-value', 'other-value', 'sk-synthetic-secret', 'eyJabc.def.ghi']) assert.ok(!plain.includes(secret), secret);
  assert.match(api.redact('a'.repeat(13000), config.apiKey), /已截断/);
});

test('unicode-escaped credential in valid response is hidden and cannot reach source or result fields', async () => {
  const content = JSON.stringify({ ...answer, title: config.apiKey + ' article' }).replaceAll('t', '\\u0074');
  const { response, calls } = await execute(content);
  assert.equal(calls.length, 1); assert.equal(response.state, 'unverified');
  assert.match(response.stages.model, /敏感配置/); assert.ok(!JSON.stringify(response).includes(config.apiKey));
});

test('returned content is text only and cleared on config change; late raw result stays invisible', async () => {
  const document = documentFixture(); let current = { ...config }; let resolve;
  api.mount(document, () => current, adapter, async () => ({ ok: true, json: () => new Promise(done => { resolve = done; }) }));
  const pending = document.nodes.testNetworkBtn.events.click(); await Promise.resolve();
  resolve(envelope('<img src=x onerror=alert(1)> Authorization: Bearer hidden-value'));
  await pending;
  const returned = document.nodes.networkTestDetails.children.at(-1);
  assert.match(returned.children[0].textContent, /查看本次返回/);
  assert.match(returned.children[1].textContent, /<img/); assert.equal(returned.children[1].innerHTML, undefined);
  assert.doesNotMatch(returned.children[1].textContent, /hidden-value/);
  const again = document.nodes.testNetworkBtn.events.click(); await Promise.resolve();
  current = { ...config, model: 'changed' }; document.nodes.directApiConfig.events.input();
  resolve(envelope('obsolete response')); await again;
  assert.equal(document.nodes.networkTestDetails.children.length, 0);
  assert.match(document.nodes.networkTestStatus.textContent, /配置已变化/);
});
