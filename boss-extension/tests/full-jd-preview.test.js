const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const handler = source.slice(source.indexOf("  if (msg.type === 'PREVIEW_FULL_JD_GREETING')"), source.indexOf("  if (msg.type === 'DEBUG_AI_REPLY')"));

function preview(input, generate) {
  return new Promise(resolve => {
    const cfg = { resumeText: '完整简历', aiRole: '补充资料', smartGreetingPrompt: '自定义要求', aiModel: 'mock' };
    vm.runInNewContext('(function(){' + handler + '})()', {
      msg: { type: 'PREVIEW_FULL_JD_GREETING', ...input }, sendResponse: resolve,
      getCfg: async () => cfg, generateGreeting: generate,
      state: { greetingMeta: {} },
    });
  });
}

test('完整JD预览复用正式生成参数，目标名称和公司独立，不调用投递能力', async () => {
  const jobs = [];
  for (const company of ['甲公司', '乙公司']) {
    const result = await preview({ name: '会计', company, jd: '完整岗位职责与任职要求' }, async (cfg, job, jd, fit) => {
      assert.equal(cfg.resumeText, '完整简历');
      assert.equal(cfg.aiRole, '补充资料');
      assert.equal(cfg.smartGreetingPrompt, '自定义要求');
      assert.equal(job.name, '会计');
      assert.equal(job.company, company);
      assert.equal(jd, '完整岗位职责与任职要求');
      assert.equal(fit, true);
      jobs.push(job.id);
      return '您好，我有月结经验。';
    });
    assert.equal(result.greeting, '您好，我有月结经验。');
    assert.equal(result.ok, true);
  }
  assert.notEqual(jobs[0], jobs[1]);
});

test('完整JD缺失不生成；不适配展示原因；API失败返回错误', async () => {
  const missing = await preview({name:'会计',jd:' '}, () => { throw new Error('不应调用'); });
  assert.match(missing.error, /完整 JD/);
  const skip = await preview({name:'会计',jd:'JD'}, () => { throw Object.assign(new Error('明确必要条件不符'), {code:'JOB_NOT_SUITABLE'}); });
  assert.equal(skip.ok, true);
  assert.equal(skip.greeting, '');
  assert.equal(skip.reason, '明确必要条件不符');
  const failure = await preview({name:'会计',jd:'JD'}, () => { throw new Error('API超时'); });
  assert.equal(failure.ok, false);
  assert.equal(failure.error, 'API超时');
});

test('预览按钮清除旧结果、等待时禁用，结果按文本显示，失败后可重试', async () => {
  const panel = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
  const block = panel.slice(panel.indexOf('// ── 完整 JD 招呼语预览'), panel.indexOf('// ── P1：AI 回复模拟调试台'));
  const nodes = {};
  let click, calls = 0, fail = false, references = [];
  const $ = id => nodes[id] ||= { value: '', hidden: false, addEventListener(_, fn) { click = fn; } };
  vm.runInNewContext(block, { $, saveCfg: async () => {}, chrome: {runtime: {sendMessage: async msg => {
    calls++;
    assert.equal($('runGreetingPreview').disabled, true);
    assert.equal($('greetingPreviewResult').hidden, true);
    assert.equal(msg.type, 'PREVIEW_FULL_JD_GREETING');
    return fail ? {ok:false,error:'超时'} : {ok:true,greeting:'<b>纯文本招呼语</b>',source:'cache',model:'mock',references};
  }}} });
  await click();
  assert.equal(calls, 0);
  $('greetingPreviewName').value = '会计';
  $('greetingPreviewJd').value = '完整JD';
  await click();
  assert.equal($('greetingPreviewBody').textContent, '<b>纯文本招呼语</b>');
  assert.equal($('greetingPreviewResult').hidden, false);
  assert.match($('greetingPreviewMeta').textContent, /缓存/);
  assert.equal($('greetingPreviewReferences').hidden, true);
  references = [{quote:'<原文经历>',excerpt:'纯文本招呼语'}];
  await click();
  assert.match($('greetingPreviewReferences').textContent, /本次参考.*<原文经历>/);
  assert.equal($('greetingPreviewBody').textContent, '<b>纯文本招呼语</b>');
  references = []; await click();assert.equal($('greetingPreviewReferences').hidden, true);
  fail = true;
  await click();
  assert.equal($('greetingPreviewResult').hidden, true);
  assert.equal($('runGreetingPreview').disabled, false);
  assert.match($('greetingPreviewStatus').textContent, /超时/);
});
