const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = path.join(__dirname, '..', 'src');
const content = fs.readFileSync(path.join(src, 'content-search.js'), 'utf8');
const selectors = fs.readFileSync(path.join(src, 'selectors.js'), 'utf8');

// DOM test doubles exercise the production message handler without network or sending.
async function collect({ data, status = 200, cards = [], domThrows = false }) {
  let listener;
  let domReads = 0;
  const sandbox = {
    URL, console: { warn() {} },
    setTimeout: callback => callback(),
    window: { location: { href: 'https://www.zhipin.com/web/geek/job?query=test' }, scrollTo() {} },
    document: {
      cookie: '', body: { scrollHeight: 0 },
      querySelectorAll(selector) {
        if (selector === 'script') return [];
        domReads++;
        if (domThrows) throw new Error('DOM unavailable');
        return cards;
      },
    },
    fetch: async () => ({ ok: status === 200, status, json: async () => data }),
    HeadhunterPolicy: { annotateJob: job => job },
    chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } } },
  };
  vm.runInNewContext(selectors + '\n' + content, sandbox);
  const result = await new Promise(resolve => listener({ type: 'SCRAPE', count: 1 }, {}, resolve));
  return { result, domReads };
}

function card(valid) {
  return {
    querySelector(selector) {
      if (!valid) return null;
      if (selector === '.job-name') return { textContent: '测试岗位' };
      if (selector === 'a[href*="/job_detail/"]') return { href: 'https://www.zhipin.com/job_detail/test-id.html' };
      return null;
    },
    querySelectorAll() { return []; },
  };
}

test('有效接口空列表确认无岗位且不再触发DOM降级', async () => {
  const { result, domReads } = await collect({ data: { code: 0, zpData: { jobList: [] } } });
  assert.equal(result.success, true);
  assert.equal(result.source, 'api');
  assert.equal(result.jobs.length, 0);
  assert.match(result.diagnostic, /已确认.*无岗位/);
  assert.equal(domReads, 0);
});

test('接口成功采集保留原岗位字段', async () => {
  const { result } = await collect({ data: { code: 0, zpData: { jobList: [
    { encryptJobId: 'id', jobName: '岗位', jobDegree: '本科', salaryDesc: '10-20K' },
  ] } } });
  assert.equal(result.success, true);
  assert.equal(result.jobs[0].education, '本科');
  assert.equal(result.jobs[0].salary, '10-20K');
});

test('接口结构缺失、类型错误和无有效岗位标识均不能当成空结果', async () => {
  for (const data of [{ code: 0 }, { code: 0, zpData: { jobList: {} } },
    { code: 0, zpData: { jobList: [{ jobName: '岗位' }] } }]) {
    const { result } = await collect({ data });
    assert.equal(result.success, false);
    assert.match(result.apiError, /结构异常/);
    assert.match(result.error, /无法确认是否无岗位/);
  }
});

test('接口失败后DOM成功可见来源，混合异常卡片不会进入岗位队列', async () => {
  const { result } = await collect({ status: 503, cards: [card(false), card(true)] });
  assert.equal(result.success, true);
  assert.equal(result.source, 'dom');
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].id, 'test-id');
  assert.match(result.diagnostic, /部分卡片/);
});

test('DOM只有不完整卡片时报告可能的结构变化，不返回伪造的未知岗位', async () => {
  const { result } = await collect({ status: 503, cards: [card(false)] });
  assert.equal(result.success, false);
  assert.equal(result.jobs.length, 0);
  assert.match(result.error, /结构可能已变化/);
});

test('401与普通失败保留不同证据，DOM异常通过消息返回失败', async () => {
  const unauthorized = await collect({ status: 401 });
  assert.match(unauthorized.result.apiError, /登录凭据未被接受/);
  const unavailable = await collect({ status: 503 });
  assert.equal(unavailable.result.apiError, 'API HTTP 503');
  const broken = await collect({ status: 503, domThrows: true });
  assert.equal(broken.result.success, false);
  assert.match(broken.result.error, /采集未完成/);
});

test('后台将失败与空结果分开报告且不输出收集成功提示', () => {
  const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
  const block = background.slice(background.indexOf('    if (collected) {\n      if (r.diagnostic)'), background.indexOf('    progress(allJobs.length'));
  assert.ok(block.length > 0);
  for (const success of [true, false]) {
    const logs = [];
    const sandbox = { collected: success, r: { success, jobs: [], diagnostic: '确认无岗位', error: '采集结构异常' },
      allJobs: [], collectionFailures: 0, log: (message, level) => logs.push({ message, level }) };
    vm.runInNewContext(block, sandbox);
    assert.equal(sandbox.collectionFailures, success ? 0 : 1);
    assert.equal(logs.some(entry => entry.message.includes('收集到')), success);
    assert.equal(logs.some(entry => entry.level === 'error'), !success);
  }
});
