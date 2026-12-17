const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const api = require('../src/boss-company-profile.js');
const jobUrl = 'https://www.zhipin.com/job_detail/jobA.html';
const companyUrl = 'https://www.zhipin.com/gongsi/companyA.html';
const context = { conversationId: 'A', jobId: 'jobA', jobUrl, companyName: '示例品牌' };
const visible = props => ({ getClientRects: () => [1], closest: () => null, ...props });
const profile = { source: companyUrl, readAt: '2026-10-14T01:00:00Z', companyName: '示例品牌', fields: { description: '仅用于离线测试的公司业务介绍，提供企业软件产品与客户技术服务。', legalName: '', industry: '软件', location: '', scale: '' } };
function browser(tabs = [], link = { url: companyUrl }, page = profile) {
  const created = [], executed = []; let reads = 0;
  const chrome = {
    tabs: { query: async () => tabs, create: async value => { created.push(value); const tab = { ...value, id: created.length + 10 }; tabs.push(tab); return tab; },
      get: async () => ({ status: 'complete' }), onUpdated: { addListener() {}, removeListener() {} } },
    scripting: { executeScript: async opts => { executed.push(opts); return [{ result: ++reads === 1 ? link : page }]; } },
  };
  return { chrome, created, executed };
}
test('actual associated job and company links open inactive tabs without updating the chat', async () => {
  const h = browser(); const result = await api.read(h.chrome, context);
  assert.deepEqual(h.created, [{ url: jobUrl, active: false }, { url: companyUrl, active: false }]);
  assert.equal(result.source, companyUrl); assert.equal(result.fields.legalName, '');
  assert.deepEqual(h.executed[0].args, ['示例品牌', 'jobA']);
  assert.equal(h.executed[0].func, api.readCompanyLink); assert.equal(h.executed[1].func, api.readCompanyPage);
});
test('reuse only matching job/company URLs; same-name company tab cannot replace missing association', async () => {
  const h = browser([{ id: 1, url: jobUrl }, { id: 2, url: companyUrl }]);
  await api.read(h.chrome, { ...context, jobUrl: '' }); assert.equal(h.created.length, 0);
  const noLink = browser([{ id: 2, url: companyUrl }]);
  await assert.rejects(api.read(noLink.chrome, { ...context, jobUrl: '' }), /尚未取得公司页面链接/);
  assert.equal(noLink.executed.length, 0);
  const ambiguous = browser([], { error: '未取得唯一关联公司页面链接' });
  await assert.rejects(api.read(ambiguous.chrome, context), /唯一关联/); assert.equal(ambiguous.created.length, 1);
});
test('unsafe URLs, redirect and missing rendered company content fail without fabrication', async () => {
  for (const url of ['http://www.zhipin.com/gongsi/x.html', 'https://www.zhipin.com.evil/gongsi/x.html', 'https://localhost/gongsi/x.html', 'https://a:b@www.zhipin.com/gongsi/x.html']) assert.equal(api.bossUrl(url, 'company'), '');
  const h = browser([], { url: companyUrl }, { error: '未取得足够的公司资料' });
  await assert.rejects(api.read(h.chrome, context), /未取得足够/);
  const redirected = vm.runInNewContext('(' + api.readCompanyPage.toString() + ')', { URL, location: { origin: 'https://www.zhipin.com', pathname: '/login' } });
  assert.match(redirected(companyUrl).error, /跳转/);
});
test('injected link reader requires matching job and one company-block anchor', () => {
  let anchors = [visible({ textContent: '示例品牌', href: companyUrl })];
  const read = vm.runInNewContext('(' + api.readCompanyLink.toString() + ')', { getComputedStyle: () => ({ visibility: 'visible' }), location: { pathname: '/job_detail/jobA.html' }, document: { querySelectorAll(selector) { assert.match(selector, /sider-company/); return anchors; } } });
  assert.equal(read('示例品牌', 'jobA').url, companyUrl);
  anchors.push(visible({ textContent: '示例品牌', href: 'https://www.zhipin.com/gongsi/other.html' }));
  assert.match(read('示例品牌', 'jobA').error, /唯一/);
  assert.match(read('示例品牌', 'otherJob').error, /岗位页面已变化/);
});
test('DOM contract reads only company sections and explicit legal label, strips contact text', () => {
  const text = '企业软件业务及产品研发服务，支持客户业务数字化和应用落地。邮箱：person@example.com';
  let fields = [visible({ innerText: '公司规模：100人', tagName: 'LI' })];
  const read = vm.runInNewContext('(' + api.readCompanyPage.toString() + ')', { URL, getComputedStyle: () => ({ visibility: 'visible' }), location: { origin: 'https://www.zhipin.com', pathname: '/gongsi/companyA.html' }, document: {
    querySelectorAll(selector) { return selector === 'h2,h3,h4' ? [visible({ textContent: '公司简介', nextElementSibling: visible({ tagName: 'DIV', innerText: text, querySelector: () => null }) })] : fields; },
  } });
  const result = read(companyUrl); assert.equal(result.fields.legalName, ''); assert.equal(result.fields.scale, '100人');
  assert.doesNotMatch(result.fields.description, /person@example/);
  fields = [visible({ innerText: '公司名称：示例品牌', tagName: 'LI' })];
  assert.equal(read(companyUrl).fields.legalName, '');
  fields = [visible({ innerText: '公司名称：示例法律主体有限公司', tagName: 'LI', closest: selector => selector === '.business-info, .company-business' ? {} : null })];
  assert.equal(read(companyUrl).fields.legalName, '示例法律主体有限公司');
  fields[0].getClientRects = () => []; assert.equal(read(companyUrl).fields.legalName, '');
  fields = [visible({ innerText: '公司全称：推荐的另一公司', tagName: 'LI', closest: () => ({}) })];
  assert.equal(read(companyUrl).fields.legalName, '');
});
test('AI uses independent public fields once, omits resume/chat and preserves failure for caller', async () => {
  let calls = 0;
  const cfg = { resumeText: 'PRIVATE RESUME', hrMessage: 'PRIVATE CHAT' };
  const result = await api.summarize(async (_cfg, messages) => { calls++; const text = JSON.stringify(messages); assert.doesNotMatch(text, /PRIVATE/); assert.match(text, /不进行外网调查/); return '业务简介与可追问事项'; }, cfg, { ...profile, hrMessage: 'PRIVATE CHAT' });
  assert.equal(calls, 1); assert.match(result, /业务简介/);
  await assert.rejects(api.summarize(async () => { throw new Error('未配置AI'); }, {}, profile), /未配置AI/);
});

function panelHarness() {
  const nodes = {};
  const node = () => ({ textContent: '', value: '', hidden: false, disabled: false, children: [], setAttribute() {},
    replaceChildren() { this.children = []; }, append(...items) { this.children.push(...items); } });
  const get = id => nodes[id] ||= node();
  const shadow = { getElementById: get, querySelectorAll(selector) { return selector === '.shell button' ? [get('generate'), get('control'), get('place')] : []; } };
  let active = { ...context }, handle = async () => ({ ok: false, error: '模拟状态读取未就绪' });
  const mount = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/chat-assistant-panel.js'), 'utf8') + '; ChatAssistantPanel.mount', { document: { createElement: node, createTextNode: node }, URL, Map });
  const panel = mount({ attachShadow: () => shadow }, { companyContext: () => active,
    context: () => ({ conversationId: active.conversationId, companyName: active.companyName, conversationStable: true }), mode: () => 'draft', request: msg => handle(msg) });
  return { nodes, panel, setActive(value) { active = value; }, handle(fn) { handle = fn; } };
}
test('platform facts render before AI completion; failure leaves facts and independent busy state', async () => {
  const h = panelHarness(); await Promise.resolve(); let finish, reads = 0;
  h.nodes.generate.disabled = false;
  h.handle(async msg => msg.type === 'CHAT_ASSISTANT' ? { ok: true, state: { id: 'A', revision: 1, facts: [], context: {} }, paused: false }
    : msg.action === 'read' ? (reads++, { ok: true, profile }) : new Promise(resolve => { finish = resolve; }));
  const pending = h.nodes.companyRead.onclick(); await new Promise(setImmediate);
  assert.ok(h.nodes.companyFacts.children.some(n => n.textContent === 'BOSS 平台资料'), h.nodes.companyStatus.textContent);
  assert.equal(h.nodes.companyRead.disabled, true); assert.equal(h.nodes.generate.disabled, false);
  const original = h.nodes.companyRead.onclick;
  await h.panel.update();
  await original(); assert.equal(reads, 1); assert.equal(h.nodes.companyRead.disabled, true);
  finish({ ok: false, error: '未配置AI API Key' }); await pending;
  assert.match(h.nodes.companyStatus.textContent, /平台资料已保留/); assert.ok(h.nodes.companyFacts.children.length > 0);
});
test('switch while page read is pending discards facts and never starts AI for the old company', async () => {
  const h = panelHarness(); await Promise.resolve(); let finish, aiCalls = 0;
  h.handle(async msg => msg.type === 'CHAT_ASSISTANT' ? { ok: false, error: '模拟未就绪' } : msg.action === 'read'
    ? new Promise(resolve => { finish = resolve; }) : (aiCalls++, { ok: true, summary: 'obsolete' }));
  const pending = h.nodes.companyRead.onclick();
  h.setActive({ ...context, conversationId: 'B', jobId: 'jobB' }); await h.panel.refresh();
  finish({ ok: true, profile }); await pending;
  assert.equal(aiCalls, 0); assert.equal(h.nodes.companyFacts.children.length, 0);
});
test('conversation switch clears facts and rejects delayed model result', async () => {
  const h = panelHarness(); await Promise.resolve(); let finish;
  h.handle(async msg => msg.type === 'CHAT_ASSISTANT' ? { ok: false, error: '模拟状态读取未就绪' }
    : msg.action === 'read' ? { ok: true, profile } : new Promise(resolve => { finish = resolve; }));
  const pending = h.nodes.companyRead.onclick(); await new Promise(setImmediate);
  h.setActive({ ...context, conversationId: 'B', jobId: 'jobB' }); await h.panel.refresh();
  assert.equal(h.nodes.companyFacts.children.length, 0);
  finish({ ok: true, summary: 'OLD COMPANY' }); await pending;
  assert.equal(h.nodes.companyAdvice.children.length, 0);
});
test('source and AI strings render as text; no storage, send or greeting changes in reader', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/boss-company-profile.js'), 'utf8');
  assert.doesNotMatch(source, /chrome\.storage|generateGreeting|AI_REPLY|btnSend|\.click\(/);
  const panel = fs.readFileSync(path.join(__dirname, '../src/chat-assistant-panel.js'), 'utf8');
  assert.match(panel, /el\('p', organized.summary\)/); assert.doesNotMatch(panel, /querySelectorAll\('button'\)/);
});
