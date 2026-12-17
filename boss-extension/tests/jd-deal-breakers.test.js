const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const src = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');

async function check(rules, jdr) {
  const start = background.indexOf('      // 完整 JD 否决词');
  const end = background.indexOf('      // 3. 复用已有正文', start);
  assert.ok(start > 0 && end > start);
  const skipped = [];
  const sandbox = { jdDealBreakers: rules.split('\n').map(word => word.trim()).filter(Boolean),
    jd: jdr?.jd || '', jdr, job: { id: 'test' }, skipped, log() {},
    skipBeforeSend: async (job, index, reason, reasonCode) => skipped.push({ reason, reasonCode }),
  };
  // Execute the production branch in a loop: continue must bypass downstream contact/AI work.
  const reached = await vm.runInNewContext('(async () => { let reached = 0; for (let i = 0; i < 1; i++) {' +
    background.slice(start, end) + '\nreached++; } return reached; })()', sandbox);
  return { skipped, reached };
}

test('完整JD命中任一否决词即跳过，支持换行、空白及英文大小写', async () => {
  const result = await check('  外包\r\n\n SALES \n', { success: true, jd: '岗位职责：Enterprise Sales' });
  assert.equal(result.reached, 0);
  assert.equal(result.skipped[0].reasonCode, 'jd_deal_breaker');
  assert.match(result.skipped[0].reason, /SALES/);
});

test('未命中继续，空规则不改变原有JD缺失处理', async () => {
  assert.equal((await check('外包', { success: true, jd: '产品研发' })).reached, 1);
  assert.equal((await check(' \n ', { success: false })).reached, 1);
});

test('启用规则后空JD、失败回执和非文本JD均不进入后续发送流程', async () => {
  for (const response of [undefined, { success: true, jd: '  ' }, { success: false, jd: '产品研发' }, { success: true, jd: {} }]) {
    const result = await check('外包', response);
    assert.equal(result.reached, 0);
    assert.equal(result.skipped[0].reasonCode, 'jd_unavailable');
  }
});

test('按字面匹配否定句，不添加语义判断或正则规则', async () => {
  assert.equal((await check('外包', { success: true, jd: '不是外包岗位' })).reached, 0);
  assert.equal((await check('C++', { success: true, jd: '要求熟悉C++' })).reached, 0);
});

test('标题与JD配置分别读取，旧配置默认不启用JD规则', async () => {
  const block = background.slice(background.indexOf('async function getCfg()'), background.indexOf('function replaceRunJobStates'));
  for (const stored of [{ dealBreakers: '外包' }, { dealBreakers: '外包', jdDealBreakers: '驻场' }]) {
    const sandbox = { chrome: { storage: { local: { get: async keys => Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]])) } } } };
    const cfg = await vm.runInNewContext(block + '\ngetCfg()', sandbox);
    assert.equal(cfg.dealBreakers, '外包');
    assert.equal(cfg.jdDealBreakers, stored.jdDealBreakers);
  }
  assert.match(sidepanel, /jdDealBreakers: \$\('jdDealBreakers'\)\.value\.trim\(\)/);
  assert.match(sidepanel, /\$\('jdDealBreakers'\)\.value = data\.jdDealBreakers \|\| ''/);
});

test('完整JD规则在读取后、招呼语生成前，标题初筛不使用JD配置', () => {
  const collectStart = background.indexOf('async function runCollect');
  const collectEnd = background.indexOf('async function startReviewedDelivery', collectStart);
  assert.ok(collectEnd > collectStart);
  const collect = background.slice(collectStart, collectEnd);
  assert.match(collect, /cfg\.dealBreakers/);
  assert.doesNotMatch(collect, /cfg\.jdDealBreakers/);
  const read = background.indexOf("type: 'OPEN_JD', job");
  const guard = background.indexOf('      // 完整 JD 否决词', read);
  const evaluate = background.indexOf("await generateGreeting(cfg, job, jdr?.success ? jd : '', true)", read);
  assert.ok(read < guard && guard < evaluate);
});
