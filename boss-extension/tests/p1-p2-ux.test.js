const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');

test('主动作明确区分审核、自动投递和三岗位无发送试运行', () => {
  assert.match(html, /id="btnDeliverNow">收集、筛选并自动投递</);
  assert.match(sidepanel, /收集、筛选并自动投递/);
  assert.match(html, /id="btnDryRun">试运行 3 个岗位（不发送）/);
  assert.match(sidepanel, /type: options\.dryRun \? 'START_DRY_RUN' : 'START_COLLECT'/);
  assert.match(background, /msg\.type === 'START_DRY_RUN'[\s\S]*?autoDeliver: false, dryRun: true/);
});

test('试运行固定最多三个岗位并在建立联系前停在预览页', () => {
  const collect = background.slice(background.indexOf('async function runCollect'), background.indexOf('async function startReviewedDelivery'));
  assert.match(collect, /controlContext\?\.dryRun === true\) cfg\.count = 3/);
  assert.match(collect, /const candidateTarget = controlContext\?\.dryRun === true[\s\S]*?\? 3/);
  const dryRunStart = collect.indexOf("if (controlContext?.dryRun === true) {\n    state.phase = 'review'");
  const autoDeliveryStart = collect.indexOf('if (controlContext?.autoDeliver && state.queue.length)', dryRunStart);
  const dryRunBlock = collect.slice(dryRunStart, autoDeliveryStart);
  assert.match(dryRunBlock, /state\.phase = 'review'/);
  assert.match(dryRunBlock, /未建立联系，未发送消息/);
  assert.match(dryRunBlock, /dryRun: true/);
  assert.match(dryRunBlock, /return;/);
  assert.doesNotMatch(dryRunBlock, /runDeliver\(/);
});

test('自动投递按用户已选模式直接进入发送，不再追加招呼语审批', () => {
  assert.match(background, /if \(controlContext\?\.autoDeliver && state\.queue\.length\)[\s\S]*?runDeliver\(\)/);
  assert.match(background, /用户选择立即投递/);
  assert.doesNotMatch(background + sidepanel + html, /AUTO_DELIVERY_GREETING_APPROVED_KEY|requiresGreetingStyleApproval|autoDeliveryGreetingStyleApprovedV1|firstAutoApprovalNotice/);
});

test('本轮结果提供用户摘要，且只允许重试明确发送或生成失败项', () => {
  assert.match(html, /id="runResultDetails"/);
  assert.match(html, /id="retryFailedDeliveries"[^>]*>只重试明确失败项/);
  assert.match(sidepanel, /DeliveryUiState\.summarizeRunResults/);
  const retry = background.slice(background.indexOf('async function retryFailedDeliveries'), background.indexOf('async function runDeliver'));
  assert.match(retry, /item\.status === 'failed' && \['send_failed', 'greeting_failed'\]\.includes\(item\.reasonCode\)/);
  assert.match(retry, /hasUncertainResult = outcomes\.some\(item => item\.status === 'uncertain'\)/);
  assert.match(retry, /\['started', 'uncertain'\]\.includes\(String\(activeStep\?\.status \|\| ''\)\)/);
  assert.match(retry, /仍有结果不确定的岗位等待核对，不能自动重试/);
});

test('定时计划中心展示运行条件、额度、结果与独立保存状态', () => {
  for (const id of ['schedulePlanEnabled', 'schedulePlanNext', 'schedulePlanMode', 'schedulePlanToday', 'schedulePlanLast', 'schedulePlanRequirement', 'schedulePlanBlocker']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  for (const id of ['configSaveStatus', 'scheduleConfigSaveState']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(sidepanel, /function renderSchedulePlanCenter/);
  assert.match(sidepanel, /setScheduleSaveState\('dirty'\)/);
  assert.match(sidepanel, /setScheduleSaveState\('error'/);
  assert.match(html, /招呼语、模型及附件设置在开始或恢复投递时读取/);
  assert.doesNotMatch(html, /configuration-state-strip|basicConfigSaveState|greetingConfigSaveState|runConfigSnapshotState/);
  assert.doesNotMatch(sidepanel, /使用启动时配置快照/);
});

test('岗位审核空状态可随时查看，窄栏只在有真实队列时固定显示', () => {
  assert.match(html, /id="workspaceTabReview"[^>]+aria-disabled="false"/);
  assert.match(html, /id="reviewEmptyState"[\s\S]*?由我挑选/);
  assert.match(html, /id="dryRunNotice"[\s\S]*?没有发送任何内容/);
  assert.match(css, /body\.panel-compact #reviewPane\.is-review-ready/);
  assert.doesNotMatch(css, /#reviewPane:has\(#reviewCard:not\(\[hidden\]\)\)/);
});
