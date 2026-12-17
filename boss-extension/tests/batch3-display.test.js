const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ui = require('../src/delivery-ui-state');
const source = fs.readFileSync(require('node:path').join(__dirname, '../src/sidepanel.js'), 'utf8');

test('已处理数量不再表示成功数，未执行项与跳过分开统计', () => {
  assert.equal(ui.formatProgress({cur:18,total:18,label:'投递'}), '已处理 18/18 个岗位');
  for (const status of ['skipped','deferred','stopped']) {
    assert.equal(ui.summarizeRunResults([{status}]).counts[status === 'skipped' ? 'skipped' : 'pending'], 1);
    assert.equal(ui.resolveReceiptStatus({}, {status}), status === 'skipped' ? 'skipped' : 'pending');
  }
  assert.equal(ui.resolveReceiptStatus({}, {status:'failed'}), 'failed');
  assert.ok(ui.summarizeRunResults([{status:'failed',reasonCode:'other'}]).nextAction);
});

test('历史队列不会成为可选岗位数量，试运行标记保留', () => {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, {hidden:false, classList:{toggle(){}}, setAttribute(){}});
    return nodes.get(id);
  };
  const ctx = {$, reviewIsDryRun:false};
  vm.runInNewContext(source.split('// RUN_REVIEW_STATE_START')[1].split('// RUN_REVIEW_STATE_END')[0], ctx);
  for (const phase of ['done','paused','delivering','idle']) {
    ctx.applyReviewActionState(phase,18);
    assert.equal($('reviewTabBadge').textContent,'0');
    assert.equal($('reviewCount').textContent,'0 个岗位');
    assert.equal($('reviewList').hidden,true);
  }
  ctx.reviewIsDryRun=true;
  ctx.applyReviewActionState('review',3);
  assert.equal($('reviewTabBadge').textContent,'3');
  assert.equal($('reviewCount').textContent,'试运行 · 3 个岗位');
  assert.equal($('btnDeliver').disabled,false);
});
