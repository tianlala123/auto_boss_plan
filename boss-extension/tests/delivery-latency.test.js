const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const bg = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const search = fs.readFileSync(path.join(__dirname, '../src/content-search.js'), 'utf8');
const Transport = require('../src/delivery-transport.js');
function section(src, from, to) { return src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from))); }

test('页面已完成时立即返回，仍等待未完成页面的complete事件', async () => {
  let listener, complete = true, removed = 0;
  const timers = [];
  const fn = vm.runInNewContext(section(bg, 'function waitTabComplete', 'async function curUrl') + '\nwaitTabComplete', {
    chrome: { tabs: { onUpdated: { addListener: fn => { listener = fn; }, removeListener: () => { removed++; } }, get: (id, cb) => cb({ status: complete ? 'complete' : 'loading' }) } },
    setTimeout: (cb, ms) => { timers.push(ms); return timers.length; },
    clearTimeout: () => {},
  });
  await fn(1); assert.equal(removed, 1); assert.equal(timers.length, 0);
  complete = false; let done = false; const pending = fn(1).then(() => { done = true; });
  await Promise.resolve(); assert.equal(done, false); assert.equal(timers.length, 1); assert.ok(timers[0] >= 1000);
  listener(2, { status: 'complete' }); await Promise.resolve(); assert.equal(done, false);
  listener(1, { status: 'complete' }); await pending; assert.equal(removed, 2);
});

test('waitTabComplete在超时、标签页关闭或旧页尚未跳转时不会永久卡死', async () => {
  let onRemovedCb, onUpdatedCb, timeoutCb, removed = 0, updatedRemoved = 0;
  const waitTimeout = vm.runInNewContext(section(bg, 'function waitTabComplete', 'async function curUrl') + '\nwaitTabComplete', {
    chrome: { tabs: {
      onUpdated: { addListener: cb => { onUpdatedCb = cb; }, removeListener: () => { updatedRemoved++; } },
      onRemoved: { addListener: cb => { onRemovedCb = cb; }, removeListener: () => { removed++; } },
      get: (id, cb) => cb({ status: 'loading', url: 'https://www.zhipin.com/web/geek/jobs?query=test' }),
    } },
    setTimeout: (cb, ms) => { if (ms >= 1000) timeoutCb = cb; return 1; },
    clearTimeout: () => {},
  });
  let done1 = false; const p1 = waitTimeout(7, 5000).then(() => { done1 = true; });
  await Promise.resolve(); assert.equal(done1, false);
  timeoutCb(); await p1; assert.equal(updatedRemoved, 1); assert.equal(removed, 1);

  let done2 = false; const p2 = waitTimeout(9, 5000).then(() => { done2 = true; });
  await Promise.resolve(); assert.equal(done2, false);
  onRemovedCb(9); await p2; assert.equal(updatedRemoved, 2); assert.equal(removed, 2);
  assert.equal(typeof onUpdatedCb, 'function');
});

test('sendToTab超时与取消不会永久挂起', async () => {
  let timeoutCb;
  const sendCtx = vm.createContext({
    chrome: { runtime: {}, tabs: { sendMessage: () => {} } },
    setTimeout: cb => { timeoutCb = cb; return 1; },
    clearTimeout: () => {},
  });
  vm.runInContext(section(bg, 'let scrapeWaitTabId', '// ── AI 直接调用'), sendCtx);
  const p1 = sendCtx.sendToTab(1, { type: 'SCRAPE' }, 5000);
  timeoutCb();
  const r1 = await p1;
  assert.equal(r1.success, false);
  assert.equal(r1.timedOut, true);
  const p2 = sendCtx.sendToTab(1, { type: 'SCRAPE' }, 5000);
  vm.runInContext('cancelPendingScrapeWait()', sendCtx);
  const r2 = await p2;
  assert.equal(r2.success, false);
  assert.equal(r2.cancelled, true);
});

test('ensureTab优先复用搜索页而非覆盖正在聊天的标签页', async () => {
  const updated = [];
  const fn = vm.runInNewContext(section(bg, 'async function ensureTab', 'function resolveContentScriptBundle') + '\nensureTab', {
    chrome: { tabs: {
      query: async () => [
        { id: 10, url: 'https://www.zhipin.com/web/geek/chat' },
        { id: 20, url: 'https://www.zhipin.com/web/geek/jobs?query=test' },
      ],
      update: async (id, info) => { updated.push({ id, url: info.url }); },
    } },
    waitTabComplete: async () => {},
  });
  const tab = await fn('https://www.zhipin.com/web/geek/jobs?query=qa');
  assert.equal(tab.id, 20);
  assert.deepEqual(updated, [{ id: 20, url: 'https://www.zhipin.com/web/geek/jobs?query=qa' }]);
});

test('content-search的fetch超时与CANCEL_SCRAPE不会卡死', async () => {
  let listener, aborted = false;
  const ctx = vm.createContext({
    URL, console: { warn() {} },
    setTimeout: () => 1, clearTimeout: () => {},
    AbortController: class { constructor() { this.signal = {}; } abort() { aborted = true; } },
    window: { location: { href: 'https://www.zhipin.com/web/geek/jobs?query=test' }, scrollTo() {} },
    document: { cookie: '', body: { scrollHeight: 0 }, querySelectorAll: () => [] },
    HeadhunterPolicy: { annotateJob: x => x },
    SELECTORS: { jobs: { jobCard: '.c', jobName: '.n', jobSalary: '.s', jobArea: '.a', tagList: '.t', bossOnlineTag: '.o', bossActiveTime: '.at' } },
    chrome: { runtime: { onMessage: { addListener: fn => { listener = fn; } } } },
    fetch: () => new Promise((_, reject) => {
      setImmediate(() => { if (aborted) reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    }),
  });
  vm.runInContext(search, ctx);
  const scrapePromise = new Promise(resolve => listener({ type: 'SCRAPE', count: 5, startPage: 2 }, {}, resolve));
  const cancelRes = await new Promise(resolve => listener({ type: 'CANCEL_SCRAPE' }, {}, resolve));
  assert.equal(cancelRes.success, true);
  assert.equal(aborted, true);
  const result = await scrapePromise;
  assert.equal(result.success, false);
  assert.equal(result.cancelled, true);
});

test('ensureTab加载完成后不叠加2秒休眠', async () => {
  const calls = [];
  const fn = vm.runInNewContext(section(bg, 'async function ensureTab', 'function resolveContentScriptBundle') + '\nensureTab', {
    chrome: { tabs: { query: async () => [], create: async () => ({id:1}) } },
    waitTabComplete: async id => calls.push(id), sleep: () => { throw new Error('重复休眠'); },
  });
  await fn('https://www.zhipin.com/job_detail/a.html'); assert.deepEqual(calls, [1]);
});

test('直接岗位页JD就绪即返回，延迟渲染按需等待，超时不冒充成功', async () => {
  for (const readyAt of [0, 600, Infinity]) {
    let now = 0;
    const fn = vm.runInNewContext(section(search, '  async function openJD', '  // 保留指针') + '\nopenJD', {
      window: {location:{pathname:'/job_detail/a.html'}}, Date:{now:()=>now}, sleep:async ms=>{now+=ms;},
      SELECTORS:{jobs:{jobDetailBox:'.jd',jobDesc:'.desc'}},
      document:{querySelectorAll:()=>now>=readyAt?[{innerText:'岗位职责：负责客户需求调研、技术方案设计与项目交付。任职要求：能够独立开发并与客户沟通。'}]:[]},
    });
    const result = await fn({id:'a'});
    assert.equal(result.success, readyAt!==Infinity);
    assert.equal(now, readyAt===Infinity?5000:readyAt);
  }
});

test('进入聊天即结束等待；同按钮切换为继续沟通时只补点一次；未跳转不重复点击', async () => {
  for (const scenario of ['navigate', 'change', 'unchanged']) {
    let now = 0, clicks = 0;
    const location = {href:'https://www.zhipin.com/job_detail/a.html'};
    const btn = {textContent:scenario==='unchanged'?'继续沟通':'立即沟通',offsetParent:{}};
    const fn = vm.runInNewContext(section(search, '  async function goChat', '  function extractPlatformToken')+'\ngoChat', {
      contactWaitCancelled:false, readChatPageLink:()=>'', Date:{now:()=>now}, sleep:async ms=>{now+=ms;}, window:{location}, DeliveryTransport:Transport,
      SELECTORS:{jobs:{immediateChatBtn:'.chat'}}, waitFor:async()=>btn,
      document:{querySelector:()=>btn,querySelectorAll:()=>[btn]}, credibleClick:async()=>{
        clicks++; if(scenario==='navigate') location.href='https://www.zhipin.com/web/geek/chat';
        if(scenario==='change') btn.textContent='继续沟通';
      },
    });
    const result=await fn({id:'a'});
    assert.equal(clicks,scenario==='change'?2:1);
    assert.equal(result.navigated,scenario==='navigate', '点击继续沟通本身不能证明导航成功');
    assert.equal(now,scenario==='navigate'?0:5600);
  }
});
