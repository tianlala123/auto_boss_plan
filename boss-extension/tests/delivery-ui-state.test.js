const test = require('node:test');
const assert = require('node:assert/strict');
const Ui = require('../src/delivery-ui-state.js');

test('逐岗位回执优先展示不确定和失败步骤', () => {
  const receipt = Ui.normalizeReceipt({
    jobKey: 'job-1',
    expectedTarget: { jobName: '大客户销售', companyName: '甲公司' },
    steps: {
      contact: { status: 'confirmed' },
      target: { status: 'confirmed' },
      greeting: { status: 'uncertain', error: '未验证到本人消息' },
      resume: { status: 'pending' },
    },
  }, { status: 'uncertain', reason: '发送结果无法确认' });
  assert.equal(receipt.status, 'uncertain');
  assert.equal(receipt.activeStep, 'greeting');
  assert.match(receipt.reason, /无法确认/);
});

test('回执汇总只把有证据的岗位计入已确认', () => {
  const summary = Ui.summarizeReceipts([
    { status: 'confirmed' }, { status: 'uncertain' }, { status: 'pending' }, { status: 'skipped' },
  ]);
  assert.deepEqual(summary, { total: 4, confirmed: 1, uncertain: 1, failed: 0, skipped: 1, pending: 1 });
});

test('本轮结果区分明确失败和结果不确定，只允许重试明确发送失败', () => {
  const summary = Ui.summarizeRunResults([
    { id: '1', name: '售前顾问', status: 'succeeded', reasonCode: 'success', greeting: '你好' },
    { id: '2', name: '销售经理', status: 'failed', reasonCode: 'send_failed', reason: '发送按钮不可用' },
    { id: '3', name: '客户成功', status: 'uncertain', reasonCode: 'send_uncertain', reason: '页面回执不足' },
    { id: '4', name: '产品经理', status: 'filtered', reasonCode: 'low_match', reason: '匹配度不足' },
  ]);
  assert.equal(summary.counts.succeeded, 1);
  assert.equal(summary.counts.failed, 1);
  assert.equal(summary.counts.uncertain, 1);
  assert.equal(summary.retryableFailed, 1);
  assert.match(summary.nextAction, /核对客户成功/);
});

test('计划中心同时给出下次运行、今日额度和上次结果', () => {
  const plan = Ui.buildSchedulePlan({
    schedule: { enabled: true, mode: 'deliver', dailyLimit: 80 },
    runtime: {
      blocker: '',
      lastUpdatedAt: '2026-09-03T01:00:00.000Z',
      lastRunAt: '2026-09-03T00:30:00.000Z',
      lastRunSummary: { succeeded: 6, failed: 1, skipped: 2 },
    },
    nextSlot: { scheduledAt: '2026-09-03T06:00:00.000Z' },
    daily: { count: 12, limit: 80 },
  }, value => value.slice(11, 16));
  assert.equal(plan.enabledLabel, '已启用');
  assert.equal(plan.modeLabel, '自动投递');
  assert.equal(plan.nextRunLabel, '06:00');
  assert.equal(plan.todayLabel, '12/80');
  assert.match(plan.lastRunLabel, /成功 6/);
  assert.match(plan.lastRunLabel, /00:30/);
  assert.match(plan.requirementLabel, /BOSS/);
});
