const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../src/delivery-history.js');

const DAY = 86400000;
const NOW = Date.UTC(2026, 7, 20, 8, 0, 0);

test('公司名归一化会合并公司后缀与括号别名', () => {
  assert.equal(History.normalizeCompany('示例科技（深圳）有限公司'), '示例科技');
});

test('旧版公司历史迁移为有时间的7天保护记录且去重', () => {
  const migrated = History.migrateLegacyCompanies('甲有限公司,乙公司,甲有限公司', NOW);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.records.length, 2);
  assert.ok(migrated.records.every(item => item.sentAt === NOW && item.source === 'legacy-migration'));
});

test('成功投递写入岗位与公司记录', () => {
  const next = History.recordDelivery({ id: 'job-2', name: '解决方案', company: '乙有限公司' }, { records: [] }, NOW);
  assert.equal(next.records.length, 1);
  assert.equal(next.records[0].jobId, 'job-2');
  assert.equal(next.records[0].companyKey, '乙');
});
