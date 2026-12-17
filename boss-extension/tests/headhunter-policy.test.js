const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src');
const policy = require(path.join(src, 'headhunter-policy.js'));

test('平台 goldHunter 标记是猎头识别的首要依据', () => {
  assert.deepEqual(policy.classifyJob({ goldHunter: 1 }), {
    isHeadhunter: true,
    reason: policy.REASONS.PLATFORM_FLAG,
  });
  assert.equal(policy.classifyJob({ goldHunter: '1' }).isHeadhunter, true);
  assert.equal(policy.classifyJob({ goldHunter: true }).isHeadhunter, true);
  assert.equal(policy.classifyJob({ goldHunter: 0 }).isHeadhunter, false);
});

test('明确身份和匿名代招可以降级识别，宽泛顾问或招聘词不会误伤', () => {
  assert.equal(policy.classifyJob({ hrTitle: '猎头顾问' }).reason, policy.REASONS.VISIBLE_IDENTITY);
  assert.equal(policy.classifyJob({ tags: ['人才寻访'] }).reason, policy.REASONS.VISIBLE_IDENTITY);
  assert.equal(policy.classifyJob({ hrTitle: '高级寻访顾问' }).reason, policy.REASONS.VISIBLE_IDENTITY);
  assert.equal(policy.classifyJob({ company: '某互联网科技公司' }).reason, policy.REASONS.ANONYMOUS_AGENCY);
  assert.equal(policy.classifyJob({ hrTitle: '招聘经理' }).isHeadhunter, false);
  assert.equal(policy.classifyJob({ hrTitle: '产品顾问' }).isHeadhunter, false);
});

test('猎头开关关闭时放行，字段缺失时不阻塞', () => {
  assert.equal(policy.shouldExclude({ goldHunter: 1 }, true).exclude, true);
  assert.equal(policy.shouldExclude({ goldHunter: 1 }, false).exclude, false);
  assert.deepEqual(policy.shouldExclude({}, true), {
    exclude: false,
    isHeadhunter: false,
    reason: policy.REASONS.NONE,
  });
});

test('采集、后台筛选和用户可见结果保留猎头信息', () => {
  const manifest = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
  const content = fs.readFileSync(path.join(src, 'content-search.js'), 'utf8');
  const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
  const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
  const html = fs.readFileSync(path.join(src, 'sidepanel.html'), 'utf8');

  assert.match(manifest, /src\/headhunter-policy\.js/);
  assert.match(content, /goldHunter: item\.goldHunter/);
  assert.match(content, /HeadhunterPolicy\.annotateJob\(job\)/);
  assert.match(background, /HeadhunterPolicy\.shouldExclude\(job, cfg\.excludeHeadhunters === true\)/);
  assert.match(background, /job\.isHeadhunter = headhunter\.isHeadhunter/);
  assert.match(background, /job\.headhunterReason = headhunter\.reason/);
  assert.match(background, /filterSamples: sampleRejects/);
  assert.match(background, /rejectJob\(job, '猎头\/代招岗位',[^\n]+, 'headhunter'\)/);
  assert.match(sidepanel, /renderNonDeliveryOutcomes/);
  assert.match(sidepanel, /runFilterDetails/);
  assert.match(sidepanel, /RunFunnel\.reasonLabel\(item.reasonCode, sourceReason\)/);
  assert.match(html, /排除猎头\/代招岗位/);
  assert.equal((html.match(/id="excludeHeadhunters"/g) || []).length, 1);
});

test('从未设置猎头开关时默认开启，同时保留显式关闭', () => {
  const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
  const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
  assert.match(background, /typeof cfg\.excludeHeadhunters !== 'boolean'\) cfg\.excludeHeadhunters = true/);
  assert.match(sidepanel, /data\.excludeHeadhunters !== false/);
});

test('猎头筛选发生在福利、匹配和招呼语生成之前', () => {
  const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
  const screening = background.slice(
    background.indexOf('state.queue = [];'),
    background.indexOf('// ── 调试日志：筛选统计'),
  );
  const headhunterIndex = screening.indexOf('HeadhunterPolicy.shouldExclude');
  const welfareIndex = screening.indexOf('// 福利筛选');
  const matchIndex = screening.indexOf('// 简历匹配');
  assert.ok(headhunterIndex >= 0 && headhunterIndex < welfareIndex);
  assert.ok(headhunterIndex < matchIndex);
});
