const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'run-funnel.js'), 'utf8');
const sandbox = {};
vm.runInNewContext(source, sandbox);
const RunFunnel = sandbox.RunFunnel;

test('用户填写的是最终候选目标，内部搜索会增加补量但不超过上限', () => {
  assert.equal(RunFunnel.resolveCandidateTarget(0), 1);
  assert.equal(RunFunnel.resolveCandidateTarget(30), 30);
  assert.equal(RunFunnel.resolveCandidateTarget(999), 200);
  assert.equal(RunFunnel.resolveScanLimit(30), 60);
  assert.equal(RunFunnel.resolveScanLimit(100), 150);
  assert.equal(RunFunnel.resolveScanLimit(200), 200);
});

test('手动任务按最终目标封顶并保留超出岗位的解释入口', () => {
  const jobs = Array.from({ length: 35 }, (_, index) => ({ id: String(index + 1) }));
  const result = RunFunnel.limitCandidates(jobs, 30, []);
  assert.equal(result.target, 30);
  assert.equal(result.selected.length, 30);
  assert.equal(result.overflow.length, 5);
});

test('定时任务按岗位组配额分别封顶', () => {
  const groups = [{ id: 'a', quota: 2 }, { id: 'b', quota: 1 }];
  const jobs = [
    { id: 'a1', scheduleGroupId: 'a' }, { id: 'a2', scheduleGroupId: 'a' },
    { id: 'a3', scheduleGroupId: 'a' }, { id: 'b1', scheduleGroupId: 'b' },
    { id: 'b2', scheduleGroupId: 'b' },
  ];
  const result = RunFunnel.limitCandidates(jobs, 99, groups);
  assert.deepEqual(Array.from(result.selected, job => job.id), ['a1', 'a2', 'b1']);
  assert.deepEqual(Array.from(result.overflow, job => job.id), ['a3', 'b2']);
  assert.equal(result.target, 3);
});

test('未投原因按稳定原因码转成用户语言并分组', () => {
  const result = RunFunnel.summarizeNonDelivery([
    { id: '1', name: '岗位一', status: 'filtered', reasonCode: 'headhunter' },
    { id: '2', name: '岗位二', status: 'skipped', reasonCode: 'duplicate_company' },
    { id: '3', name: '岗位三', status: 'succeeded', reasonCode: 'success' },
  ]);
  assert.equal(result.total, 2);
  assert.equal(result.groups['猎头/代招岗位'], 1);
  assert.equal(result.groups['近期已投递同一公司'], 1);
});

test('排除计数覆盖筛选、去重与达到目标后的溢出', () => {
  assert.equal(RunFunnel.excludedCount({ headhunter: 8, duplicateCompany: 2, targetOverflow: 5 }), 15);
});
