const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sidepanel.js'), 'utf8');
const background = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');

function loadReviewStateFunctions() {
  const startMarker = '// RUN_REVIEW_STATE_START';
  const endMarker = '// RUN_REVIEW_STATE_END';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, '生产状态函数标记必须存在');
  const nodes = {
    reviewCard: { hidden: true },
    btnDeliver: { disabled: true },
  };
  const context = { $: id => nodes[id] };
  vm.runInNewContext(source.slice(start + startMarker.length, end), context);
  return {
    resolve: context.resolveReviewActionState,
    apply: context.applyReviewActionState,
    nodes,
  };
}

function loadResolver() {
  return loadReviewStateFunctions().resolve;
}

test('连续两轮收集后，新QUEUE_READY必须重新启用投递按钮', () => {
  const resolve = loadResolver();
  const timeline = [
    resolve('collecting', 0),
    resolve('review', 41),
    resolve('delivering', 41),
    resolve('stopped', 41),
    resolve('collecting', 0),
    resolve('review', 41),
  ];

  assert.deepEqual(JSON.parse(JSON.stringify(timeline)), [
    { showReview: true, hasReviewQueue: false, deliverDisabled: true },
    { showReview: true, hasReviewQueue: true, deliverDisabled: false },
    { showReview: true, hasReviewQueue: false, deliverDisabled: true },
    { showReview: true, hasReviewQueue: false, deliverDisabled: true },
    { showReview: true, hasReviewQueue: false, deliverDisabled: true },
    { showReview: true, hasReviewQueue: true, deliverDisabled: false },
  ]);
});

test('空审核队列显示结果但禁止投递', () => {
  const resolve = loadResolver();
  assert.deepEqual(JSON.parse(JSON.stringify(resolve('review', 0))), {
    showReview: true,
    hasReviewQueue: false,
    deliverDisabled: true,
  });
});

test('审核页始终可进入，有队列时启用投递，离开审核后显示空状态', () => {
  const { apply, nodes } = loadReviewStateFunctions();
  apply('review', 68);
  assert.equal(nodes.reviewCard.hidden, false);
  assert.equal(nodes.btnDeliver.disabled, false);

  apply('paused', 68);
  assert.equal(nodes.reviewCard.hidden, false);
  assert.equal(nodes.btnDeliver.disabled, true);
});

test('生产事件路径统一调用审核操作状态函数', () => {
  assert.match(source, /function applyReviewActionState[\s\S]*?reviewCard'\)\.hidden = !next\.showReview/);
  assert.doesNotMatch(source, /reviewCard'\)\.style\.display/);
  assert.match(source, /function refreshExecutorSnapshot[\s\S]*?const previousPhase = lastExecutorSnapshotPhase[\s\S]*?response\.phase === 'review'[\s\S]*?showReviewList\(queue, response\.funnel, \[\], response\.outcomes, \{[\s\S]*?focus: previousPhase !== 'review',[\s\S]*?dryRun: response\.runKind === 'dry_run'/);
  assert.match(source, /function showReviewList[\s\S]*?applyReviewActionState\('review', queue\.length\)/);
  assert.match(source, /msg\.type === 'QUEUE_READY'[\s\S]*?showReviewList\(msg\.queue, msg\.filterStats, msg\.filterSamples, msg\.outcomes, \{[\s\S]*?dryRun:/);
  assert.match(source, /async function startImmediateRun[\s\S]*?applyReviewActionState\('collecting', 0\)/);
  assert.match(source, /btnStop[\s\S]*?applyReviewActionState\('stopped', reviewQueue\.length\)/);
  assert.doesNotMatch(source, /btnReset/);
  assert.match(source, /START_DELIVER[\s\S]*?applyReviewActionState\('review', reviewQueue\.length\)/);
});

test('Service Worker 重载后从持久队列恢复审核阶段', () => {
  assert.match(background, /function pushPhase[\s\S]*?persistRunViewSnapshot\(\)/);
  assert.match(background, /RUNTIME_FUNNEL_SNAPSHOT_KEY\]: \{[\s\S]*?phase: state\.phase[\s\S]*?queueIndex: state\.queueIndex/);
  assert.match(background, /GET_STATE'[\s\S]*?'sw_queue'[\s\S]*?hasAwaitingReview[\s\S]*?state\.phase = 'review'/);
  assert.match(background, /restoreReview[\s\S]*?state\.queue = storedQueue[\s\S]*?RunFunnel\.normalizeOutcome/);
});

test('面板会周期校正后台阶段，避免停留在失效的筛选中', () => {
  assert.match(source, /const EXECUTOR_PHASE_LABELS/);
  assert.match(source, /refreshExecutorSnapshot[\s\S]*?phaseText'\)\.textContent = EXECUTOR_PHASE_LABELS/);
  assert.match(source, /let lastExecutorSnapshotPhase = ''/);
  assert.match(source, /focus: previousPhase !== 'review'/);
  assert.match(source, /setInterval\(\(\) => \{[\s\S]*?refreshExecutorSnapshot\(\)[\s\S]*?\}, 5000\)/);
  assert.match(source, /visibilitychange[\s\S]*?refreshExecutorSnapshot\(\)/);
});

test('点击投递选中岗位即为最终授权并直接启动后台发送', () => {
  assert.match(source, /async function startSelectedDelivery\(selected\)[\s\S]*?type: 'START_DELIVER', queue: selected/);
  assert.match(source, /btnDeliver'\)\.addEventListener\('click'[\s\S]*?startSelectedDelivery\(selected\)/);
  assert.doesNotMatch(source, /openDeliveryConfirmation|startConfirmedDelivery|confirmSelectedDelivery/);
});

test('审核列表使用原队列索引，避免公司聚合后投错岗位', () => {
  assert.match(source, /const i = reviewQueue\.indexOf\(j\)/);
  assert.doesNotMatch(source, /const i = globalIdx\+\+/);
});

test('面板展示逐岗位回执和结果不确定处置入口', () => {
  assert.match(source, /function renderDeliveryReceipts\(receipts\)/);
  assert.match(source, /function renderUncertainRecovery\(response\)/);
  assert.match(source, /\['contact', 'target', 'greeting', 'resume', 'images'\]\.includes\(receipt\.activeStep\)/);
  assert.match(source, /type: 'RESOLVE_UNCERTAIN_DELIVERY'/);
});
