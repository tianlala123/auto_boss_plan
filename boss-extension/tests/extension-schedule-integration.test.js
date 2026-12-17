const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

const manifest = JSON.parse(read('manifest.json'));
const background = read('src/background.js');
const sidepanelHtml = read('src/sidepanel.html');
const sidepanelJs = read('src/sidepanel.js');

test('定时投递由扩展 alarms 持久调度且可加入仍有效的当前窗口', () => {
  assert.ok(manifest.permissions.includes('alarms'));
  assert.match(background, /importScripts\([\s\S]*extension-schedule\.js/);
  assert.match(background, /chrome\.alarms\.create\(DELIVERY_SCHEDULE_ALARM/);
  assert.match(background, /onStartup[\s\S]*scheduleNextDeliveryAlarm\(new Date\(\)\)/);
  assert.match(background, /includeActiveWindow: true/);
  assert.match(background, /Math\.max\(nextSlot\.scheduledAt\.getTime\(\), Date\.now\(\) \+ 250\)/);
});

test('扩展计划具备保存、今日停止、状态刷新和明确运行方式', () => {
  for (const id of [
    'deliveryScheduleCard', 'deliveryScheduleEnabled', 'deliveryScheduleGroups',
    'deliveryScheduleWindows', 'deliveryScheduleWindowRows', 'addDeliveryScheduleWindow',
    'saveDeliverySchedule', 'stopDeliveryScheduleToday',
  ]) assert.match(sidepanelHtml, new RegExp(`id="${id}"`));
  assert.match(sidepanelHtml, /name="deliveryScheduleMode" value="deliver" checked/);
  assert.match(sidepanelHtml, /name="deliveryScheduleMode" value="review"/);
  assert.match(sidepanelJs, /GET_DELIVERY_SCHEDULE_STATUS/);
  assert.match(sidepanelJs, /SAVE_DELIVERY_SCHEDULE/);
  assert.match(sidepanelJs, /STOP_DELIVERY_SCHEDULE_TODAY/);
  assert.match(sidepanelJs, /DELIVERY_SCHEDULE_UPDATED/);
});

test('定时模式直接复用扩展现有收集投递链路', () => {
  assert.match(background, /runCollect\(\{[\s\S]*scheduleGroups: groups/);
  assert.match(background, /runDeliver\(\)/);
  assert.match(background, /schedule\.enabled/);
  assert.match(background, /runDeliver\(state\.scheduledExecution\)/);
  assert.match(background, /runDeliver\(true\)/);
  assert.match(background, /groupProgress: decision\.action === 'resume'[\s\S]*initialGroupProgress\(schedule\.groups\)/);
  assert.doesNotMatch(background, /desktop-auto-schedule|DesktopRunControl|DesktopTaskProtocol|useDesktopBridge/);
  assert.match(background, /await RiskManager\.load\(\)/);
  assert.match(background, /deliverPauseReason/);
});

test('审核确认在扩展主控模式仍是可见流程', () => {
  assert.match(sidepanelHtml, /<section class="card" id="reviewCard"/);
  assert.doesNotMatch(sidepanelHtml, /class="card desktop-legacy-only" id="reviewCard"/);
});

test('保存前校验原始时间文本且岗位组可独立停用', () => {
  assert.match(background, /const validation = ExtensionSchedule\.validateSchedule\(candidate\);[\s\S]*normalizeSchedule\(candidate\)/);
  assert.match(sidepanelJs, /const rawSchedule = collectDeliveryScheduleForm\(\)/);
  assert.match(sidepanelJs, /validateSchedule\(rawSchedule\)/);
  assert.match(sidepanelJs, /schedule-group-enabled-input/);
  assert.match(sidepanelHtml, /type="time"|deliveryScheduleWindowRows/);
  assert.match(sidepanelJs, /collectScheduleWindows\(\)/);
  assert.match(sidepanelJs, /启用设置尚未保存/);
});

test('定时计划只检查必要运行条件，不把旧发布包当作启动门禁', () => {
  const preflight = background.slice(
    background.indexOf('async function checkScheduledRunPreflight'),
    background.indexOf('async function handleScheduledDelivery'),
  );
  assert.match(preflight, /请先打开并登录 BOSS 直聘页面/);
  assert.match(preflight, /配置可用的直连 AI 通道/);
  assert.match(preflight, /RiskManager\.isDangerous/);
  assert.doesNotMatch(preflight, /ResumePublication\.getStatus/);
  assert.doesNotMatch(preflight, /缺少已发布的投递简历/);
});

test('升级后自动清除旧版已发布简历阻塞状态', () => {
  assert.match(background, /function isRetiredResumePublicationBlocker/);
  assert.match(background, /isRetiredResumePublicationBlocker\(storedRuntime\?\.blocker\)/);
  assert.match(background, /runtime\.status = 'idle'/);
  assert.match(background, /runtime\.blocker = ''/);
  assert.match(background, /retired_resume_gate_cleared/);
});

test('配置型暂停在补齐 AI 或简历文本后自动重新检查，安全暂停不自动绕过', () => {
  assert.match(background, /async function recheckDeliverySchedulePreflight/);
  assert.match(background, /runtime\.pauseKind !== 'preflight'/);
  assert.match(background, /请导入简历文本，用于生成个性化招呼语/);
  assert.match(background, /lastDecision: 'preflight_recovered'/);
  assert.match(background, /验证码\|安全验证\|账号风险\|发送不确定\|结果不确定/);
  assert.match(background, /msg\.type === 'RECHECK_DELIVERY_SCHEDULE_PREFLIGHT'/);
  assert.match(sidepanelJs, /function recheckDeliveryScheduleAfterConfigChange/);
  assert.match(sidepanelJs, /type: 'RECHECK_DELIVERY_SCHEDULE_PREFLIGHT'/);
  assert.match(background, /定时计划未启动：/);
  assert.match(background, /定时计划安全暂停：/);
  assert.doesNotMatch(background, /定时计划已阻塞：/);
  assert.match(background, /runtime\.pauseKind !== 'preflight'/);
  assert.match(background, /retryPreflight: true/);
  assert.match(background, /pauseKind: safetyPause \? 'risk' : 'preflight'/);
  assert.doesNotMatch(background, /markScheduleSlot\(runtime, decision\.slot, \{ status: 'blocked', pauseKind: 'preflight'/);
});
