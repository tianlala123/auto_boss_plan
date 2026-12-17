const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(src, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(src, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(src, 'sidepanel.html'), 'utf8');

test('生产筛选链路保留用户可见筛选结果和岗位初始状态', () => {
  assert.match(background, /replaceRunJobStates\(\[\.\.\.previousOutcomes, \.\.\.jobStates\]\)/);
  assert.match(background, /rejectJob\(job, '猎头\/代招岗位'/);
  assert.match(background, /rejectJob\(job, duplicate\.reason === 'job' \? '同岗位去重' : '同公司去重'/);
});

test('每个岗位记录人工选岗、预生成或完整JD生成来源及最终投递状态', () => {
  assert.match(background, /status: 'skipped', reason: '人工审核未选择'/);
  assert.match(background, /greetingSource: generation\.source/);
  assert.match(background, /greetingSource: 'pending-full-jd'/);
  assert.match(background, /status: 'approved-for-delivery'/);
  assert.match(background, /greetingApproved: true/);
  for (const status of ['succeeded', 'failed', 'deferred']) {
    assert.match(background, new RegExp(`status: '${status}'`));
  }
});

test('日志集中展示、技术详情按需显示并保留持久恢复', () => {
  assert.match(html, /id="runtimeLogList"/);
  assert.match(html, /id="showTechnicalLogs"/);
  assert.doesNotMatch(html, /data-log-tab=/);
  assert.match(sidepanel, /structuredRuntimeLogs/);
  assert.match(background, /const RUNTIME_LOGS_KEY = 'structuredRuntimeLogs'/);
  assert.match(background, /msg\.type === 'CLEAR_RUNTIME_LOGS'/);
});

test('只保留可见日志，不再维护隐藏运行审计', () => {
  assert.doesNotMatch(background, /structuredRunRecords|recordFilterDiagnostics|recordAiCall|recordLifecycle/);
  assert.doesNotMatch(sidepanel + html, /runRecordList|refreshRunRecords/);
});
