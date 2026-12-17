const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Policy = require('../src/greeting-policy');
const panel = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
const background = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');

test('配置缺项完整列出，沿用第一个缺项定位，填完即可执行', () => {
  const resolve = vm.runInNewContext(panel.slice(panel.indexOf('function resolveRunEligibility'), panel.indexOf('// config-ui-helpers:end')) + '\nresolveRunEligibility');
  const empty = resolve({});
  assert.match(empty.title, /4 项/);
  for (const label of ['岗位关键词', 'AI API Key', 'AI 接口与模型', '简历文本']) assert.ok(empty.detail.includes(label));
  assert.equal(empty.actionTarget, 'keyword');
  const cfg = { keyword: 'FDE', aiApiKey: 'mock', aiApiUrl: 'https://mock.test', aiModel: 'mock' };
  assert.equal(resolve(cfg).actionTarget, 'resumeTextInput');
  assert.equal(resolve({...cfg, resumeText: '客户交付经历'}).state, 'ready');
});

test('预览和完整JD均提示自然开头，更新缓存键且一次生成原样返回', async () => {
  const code = background.slice(background.indexOf('function buildJobSignalText'), background.indexOf('// ── AI 调用'));
  for (const assessFit of [false, true]) {
    const calls = [], keys = [], cache = new Map();
    const body = '您好，做过客户需求拆解与系统交付，可结合项目经历进一步沟通。';
    const generate = vm.runInNewContext(code + '\ngenerateGreeting', {
      GreetingPolicy: {...Policy, cacheKey(job, context) { keys.push(context.prompt); return Policy.cacheKey(job, context); }},
      state: {greetingMeta: {}}, log() {}, readResumeAnalysisReport:async()=>null,getCachedGreeting: async key => cache.get(key),
      setCachedGreeting: async (key, value) => cache.set(key, value),
      callAISmart: async (cfg, messages) => { calls.push(messages); return assessFit ? JSON.stringify({decision:'apply', reason:'有相关交付经历', greeting:body}) : body; },
    });
    const args = [{resumeText:'负责客户需求拆解与交付'}, {id:'a',name:'FDE'}, '客户交付岗位', assessFit];
    assert.equal(await generate(...args), body);
    assert.equal(await generate(...args), body);
    assert.equal(calls.length, 1);
    assert.match(calls[0][0].content, /以“您好，”自然开头/);
    assert.match(calls[0][0].content, /避免“软件工程背景的求职者”/);
    assert.ok(keys.every(key => key.includes('greeting-v7|')));
    assert.doesNotMatch(calls[0][1].content, /开头必须"熟悉/);
  }
});
