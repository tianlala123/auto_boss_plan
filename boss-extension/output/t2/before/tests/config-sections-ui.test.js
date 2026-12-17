const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extensionRoot = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(extensionRoot, 'src', 'sidepanel.html'), 'utf8');
const source = fs.readFileSync(path.join(extensionRoot, 'src', 'sidepanel.js'), 'utf8');
const background = fs.readFileSync(path.join(extensionRoot, 'src', 'background.js'), 'utf8');

function loadConfigHelpers() {
  const startMarker = '// config-ui-helpers:start';
  const endMarker = '// config-ui-helpers:end';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, '生产代码必须保留可测试的配置 UI helper 区块');
  const block = source.slice(start + startMarker.length, end);
  const sandbox = {};
  vm.runInNewContext(block + `
    globalThis.configUiTestApi = { splitConfigValues, resolveConfigReadiness, resolveRunEligibility };
  `, sandbox);
  return sandbox.configUiTestApi;
}

const helpers = loadConfigHelpers();

test('侧边栏采用运行条、横向模块导航和单一任务工作区', () => {
  assert.doesNotMatch(html, /s3-section-nav|data-jump-section=/);
  assert.match(html, /id="workspaceTabs"[^>]+role="tablist"/);
  for (const paneId of ['taskPane', 'reviewPane', 'assistantPane', 'filtersPane', 'aiPane', 'logsPane']) {
    assert.match(html, new RegExp(`data-workspace-tab="${paneId}"`));
    assert.match(html, new RegExp(`id="${paneId}"[^>]+role="tabpanel"`));
  }
  const runtimeStart = html.indexOf('id="runtimeCard"');
  const taskStart = html.indexOf('id="quickApplyCard"');
  const autoReplyStart = html.indexOf('id="autoReplyCard"');
  const advancedStart = html.indexOf('id="searchFilterCard"');
  const aiStart = html.indexOf('id="aiServiceCard"');
  assert.ok(runtimeStart >= 0 && runtimeStart < taskStart && taskStart < autoReplyStart && autoReplyStart < advancedStart && advancedStart < aiStart);
  const runRegion = html.slice(runtimeStart, html.indexOf('id="deliveryScheduleCard"'));
  for (const id of ['resumeTextInput', 'keyword', 'city', 'count', 'runModeNow', 'runModeSchedule', 'runtimeCard']) {
    assert.match(runRegion, new RegExp(`id="${id}"`));
  }
  assert.match(runRegion, /id="runReadiness"/);
  assert.match(runRegion, /id="runEligibilityTitle"/);
  assert.match(runRegion, /id="runEligibilityDetail"/);
  assert.match(runRegion, /id="runEligibilityAction"/);
  assert.match(runRegion, /name="instantFlowMode" value="deliver" checked/);
  assert.match(runRegion, /name="instantFlowMode" value="deliver"/);
  assert.match(runRegion, /id="instantFlowModeList"/);
  assert.match(runRegion, /id="btnDeliverNow">收集、筛选并自动投递</);
  const bottomRegion = html.slice(html.indexOf('id="runDetailsCard"'));
  assert.match(bottomRegion, /id="btnDryRun">试运行 3 个岗位（不发送）</);
  assert.doesNotMatch(runRegion, /id="btnCollect"/);
  assert.match(bottomRegion, /<details class="run-preview-options">/);
  assert.match(runRegion, /id="executorCurrentJob"/);
  assert.match(runRegion, /本轮成功投递目标/);
  assert.match(runRegion, /目标成功投递 100 个岗位/);
  assert.match(bottomRegion, /id="filterFunnel"/);
  assert.match(bottomRegion, /id="notDeliveredDetails"/);
  assert.doesNotMatch(runRegion, /id="runResultDetails"|id="filterFunnel"|id="btnDryRun"/);
  assert.ok(html.indexOf('id="runDetailsCard"') > html.indexOf('id="logsPane"'));
  assert.doesNotMatch(runRegion, /s3-retired-control|btnJdAnalysis|btnInterview|btnReport|btnExport|btnReset/);
  assert.doesNotMatch(source, /等待桌面端任务|等待桌面端审核/);
  assert.match(html, /id="executorCurrentJob"[^>]*hidden/);
  assert.match(source, /无法开始收集：/);
  assert.match(source, /startImmediateRun\(false, \{ dryRun: true \}\)/);
  assert.match(source, /selectedInstantFlowMode\(\) === 'deliver'/);
  assert.match(source, /function updateTaskRunModeUi/);
  assert.match(source, /\$\('instantFlowModeList'\)\.hidden = scheduled/);
  assert.match(source, /function setImmediateRunDisabled\(disabled\)/);
  assert.match(source, /msg\.phase === 'collecting' \|\| msg\.phase === 'screening' \|\| msg\.phase === 'preparing' \|\| msg\.phase === 'delivering'[\s\S]*setRunning\(true\)/);
});

test('立即投递和运行控制只有后台确认后才更新界面', () => {
  assert.match(source, /function userFacingExtensionError/);
  assert.match(source, /扩展刚刚重新加载，当前面板已失效/);
  assert.match(source, /const response = await chrome\.runtime\.sendMessage\(\{ type: isPausing \? 'PAUSE' : 'RESUME' \}\)/);
  assert.match(source, /const response = await chrome\.runtime\.sendMessage\(\{ type: 'STOP' \}\)/);
  assert.match(source, /if \(!response\?\.ok\) throw new Error/);
  assert.match(source, /无法开始投递：/);
});

test('运行资格只展示首要缺项并提供一步修复目标', () => {
  const missingKeyword = helpers.resolveRunEligibility({});
  assert.equal(missingKeyword.state, 'needs_input');
  assert.equal(missingKeyword.reasonCode, 'missing_keyword');
  assert.equal(missingKeyword.actionTarget, 'keyword');

  const missingAi = helpers.resolveRunEligibility({ keyword: '产品经理' });
  assert.equal(missingAi.reasonCode, 'missing_ai_key');
  assert.equal(missingAi.actionTarget, 'aiApiKey');

  const missingResume = helpers.resolveRunEligibility({
    keyword: '产品经理', aiApiKey: 'key', aiApiUrl: 'https://api.example.com', aiModel: 'model',
  });
  assert.equal(missingResume.reasonCode, 'missing_resume_text');
  assert.equal(missingResume.actionTarget, 'resumeTextInput');

  const ready = helpers.resolveRunEligibility({
    keyword: '产品经理', aiApiKey: 'key', aiApiUrl: 'https://api.example.com', aiModel: 'model', resumeText: '真实简历内容',
  });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.reasonCode, 'ready');
  assert.match(source, /function renderRunEligibility/);
  assert.match(source, /function renderRuntimeEligibility/);
  assert.match(source, /投递已安全暂停/);
  assert.match(source, /title: EXECUTOR_PHASE_LABELS\[phase\]/);
  assert.match(source, /focusConfigurationTarget/);
  assert.match(background, /type: 'PHASE',[\s\S]*blocker: state\.blocker/);
  assert.match(background, /GET_STATE'[\s\S]*blocker: state\.blocker/);
});

test('简历入口只保留纯文本粘贴和 MD/TXT 导入', () => {
  for (const id of ['resumeTextInput', 'importResumeTextBtn', 'resumeTextFileInput', 'resumeContentStatus']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /accept="\.md,\.txt,text\/markdown,text\/plain"/);
  assert.match(html, /无需扫描 PDF 或 Word/);
  assert.match(source, /importResumeTextFile/);
  assert.match(source, /if \(text !== lastSavedResumeText\) patch\.resumeAnalysis = ''/);
  assert.doesNotMatch(html + source, /importPublishedResumeFiles|importPublishedResumeBtn|syncPublishedResumeBtn/);
});

test('审核流程紧跟运行区，高意向待办保留且退出模块已物理删除', () => {
  const runStart = html.indexOf('id="runtimeCard"');
  const reviewStart = html.indexOf('id="reviewCard"');
  const operationsStart = html.indexOf('id="handoffCard"');
  assert.ok(runStart < reviewStart, '岗位审核应位于运行区之后');
  assert.ok(reviewStart < operationsStart, '岗位审核应早于高意向待办');
  assert.doesNotMatch(html, /feedback-card|runRecordList|configImportPreview|dashStats|s3-retired-control/);
});

test('运行控制台展示最终目标漏斗与逐岗未投原因', () => {
  assert.match(source, /RunFunnel\.resolveCandidateTarget/);
  assert.match(source, /function renderRunFunnel/);
  assert.match(source, /已检查/);
  assert.match(source, /初筛通过/);
  assert.match(source, /已投递/);
  assert.match(source, /function renderNonDeliveryOutcomes/);
  assert.match(source, /初筛排除.*按原因查看/);
  assert.match(html, /id="runtimeTargetSummary"/);
  assert.match(html, /id="notDeliveredList"/);
  assert.match(html, /id="copyLog">复制全部/);
});

test('搜索配置明确福利 OR 语义，并集中招聘者筛选', () => {
  const searchRegion = html.slice(html.indexOf('id="searchFilterCard"'), html.indexOf('id="aiServiceCard"'));
  assert.match(searchRegion, /匹配任意一项即可通过（OR）/);
  for (const id of ['excludeHeadhunters', 'activityChips', 'hrInactiveDays', 'enableCompanyCheck']) {
    assert.match(searchRegion, new RegExp(`id="${id}"`));
  }
});

test('配置值支持常用分隔符', () => {
  assert.deepEqual(Array.from(helpers.splitConfigValues('Python, 后端\nAI')), ['Python', '后端', 'AI']);
});

test('准备度会阻止缺少关键词、AI 凭据和非法发送配置', () => {
  const result = helpers.resolveConfigReadiness({
    keyword: '',
    aiApiKey: '',
    aiApiUrl: '',
    aiModel: '',
    smartSchedule: true,
    windowsInvalid: true,
    browseBeforeGreet: true,
    browseMin: 30,
    browseMax: 10,
    autoReply: true,
    useResumeMatch: true,
    resumeText: '',
    resumeAnalysisState: 'empty',
  });
  assert.equal(result.search.level, 'error');
  assert.equal(result.ai.level, 'error');
  assert.equal(result.delivery.level, 'error');
  assert.equal(result.resume.level, 'warning');
  assert.ok(result.delivery.messages.some(message => message.includes('自动回复')));
});

test('配置区通过横向标签渐进展示且活动模块默认展开', () => {
  for (const id of ['searchSectionStatus', 'aiSectionStatus', 'deliverySectionStatus', 'resumeSectionStatus']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(html, /s3-section-nav/);
  assert.match(html, /id="configSaveStatus"/);
  assert.match(source, /function scheduleConfigSave\(/);
  assert.match(source, /setTimeout\(async \(\) =>[\s\S]*await saveCfg\(\)/);
  assert.match(source, /scheduleConfigSave\(eventName === 'change' \? 0 : 500\)/);
  assert.match(source, /configSaveStatus'\)\.addEventListener\('click'/);
  for (const sectionId of ['cfg', 'aiCfg', 'applyCfg', 'runtimeLogBody']) {
    assert.match(html, new RegExp(`<button[^>]+data-toggle="${sectionId}"[^>]+aria-expanded="true"`));
    assert.match(html, new RegExp(`class="card-b[^\"]*" id="${sectionId}"`));
  }
  assert.match(html, /id="taskPane"[^>]+role="tabpanel"[^>]*>/);
  assert.match(html, /id="assistantPane"[^>]+role="tabpanel"[^>]+hidden/);
  assert.match(html, /id="deliveryScheduleCard" hidden/);
  assert.match(source, /\$\('deliveryScheduleCard'\)\.hidden = !scheduled/);
});

test('直连 AI 必须同时具备 Key、URL 和模型，任意非法窗口都会阻塞', () => {
  const result = helpers.resolveConfigReadiness({
    keyword: 'Python',
    aiApiKey: 'secret',
    aiApiUrl: '',
    aiModel: '',
    smartSchedule: true,
    windowsInvalid: true,
  });
  assert.equal(result.ai.level, 'error');
  assert.ok(result.ai.messages.some(message => message.includes('API URL')));
  assert.ok(result.ai.messages.some(message => message.includes('模型')));
  assert.equal(result.delivery.level, 'error');
});

test('扩展 AI 服务只保留直连通道，桌面桥接仅用于可选简历同步', () => {
  const aiRegion = html.slice(html.indexOf('id="aiServiceCard"'), html.indexOf('id="runtimeLogCard"'));
  assert.match(aiRegion, /由扩展直接调用以下 AI 服务/);
  assert.match(aiRegion, /桌面端仅用于可选的简历同步/);
  assert.doesNotMatch(aiRegion, /桌面端代理|useDesktopBridge|useDirectApi|desktopConfig|desktopStatus|checkDesktopBtn/);
  assert.doesNotMatch(source, /desktopAiProfile|desktopBridgeConnected|checkDesktopBridge|DesktopBridge\.proxy|\/api\/ai\/config|\/api\/ai\/analyze-jd/);
  assert.doesNotMatch(source, /useDesktopBridge/);

  const smart = background.slice(background.indexOf('async function callAISmart'), background.indexOf('// ── AI 缓存键'));
  assert.match(smart, /const channel = 'direct'/);
  assert.match(smart, /callAIDirectDetailed/);
  assert.doesNotMatch(smart, /DesktopBridge|cfg\.useDesktopBridge/);

  const modelResolver = background.slice(background.indexOf('async function resolveAutoReplyModel'), background.indexOf('async function runAutoReplyDebug'));
  assert.match(modelResolver, /channel: 'direct'/);
  assert.doesNotMatch(modelResolver, /DesktopBridge|channel: 'desktop'/);

  assert.match(background, /resume-publications\/current/);
  assert.match(background, /resume-sends\/prepare/);
  assert.match(source, /DesktopBridge\.claimPairing/);
});

test('桌面端只轮询简历同步，不再成为运行指令消费者', () => {
  assert.doesNotMatch(source, /agentPollTimer|startAgentPolling|api\/agent\/command/);
  assert.match(background, /async function pollDesktopAgent\(\)/);
  const poll = background.slice(background.indexOf('async function pollDesktopAgent'), background.indexOf('function ensureDesktopAgentAlarm'));
  assert.match(poll, /syncPublishedResume\(\)/);
  assert.doesNotMatch(poll, /api\/agent\/command|applyDesktopAuthority|applyRunControl/);
  assert.match(background, /if \(!paired\.desktopExtensionToken\) return false/);
  assert.match(background, /chrome\.alarms\.clear\(DESKTOP_AGENT_ALARM\)/);
});

test('桌面配对只负责简历同步，旧桌面权威壳已删除', () => {
  assert.match(html, /可领取桌面端已发布的简历；这不是开始投递的必要条件/);
  assert.match(html, /id="desktopPairingCode"/);
  assert.match(html, /<details class="desktop-sync-details" id="diagnosticsCard">/);
  assert.doesNotMatch(html + source, /desktopPrimaryNotice|toggleLegacyConfig|desktop-primary-mode|desktopOpenWorkspace|desktopOpenDiagnostics/);
});

test('窄侧边栏和浏览器缩放下核心控件不产生固定宽度溢出', () => {
  const css = fs.readFileSync(path.join(extensionRoot, 'src', 'sidepanel.css'), 'utf8');
  assert.match(css, /min-width:220px/);
  assert.match(css, /@media \(max-width: 420px\)/);
  assert.match(css, /\.core-field-grid \{ display: grid; grid-template-columns:/);
  assert.match(css, /\.core-field-grid, \.flow-mode-list, \.resume-source-actions \{ grid-template-columns: 1fr/);
  assert.match(css, /\.delivery-schedule-actions \{ grid-template-columns:1fr/);
  assert.match(css, /@media \(max-width: 360px\)[\s\S]*\.funnel-metrics \{ grid-template-columns: repeat\(2, 1fr\)/);
  assert.match(css, /button:focus-visible/);
  assert.match(css, /\.reply-mode-control \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 360px\)[\s\S]*\.reply-mode-control \{ grid-template-columns: 1fr/);
});

test('AI 自动回复配置契约与简历匹配变量使用生产字段', () => {
  assert.match(source, /AutoReplyPolicy\.detectProvider\(data\.aiApiUrl\)/);
  assert.doesNotMatch(source, /const detectedProvider = detectProvider\(/);
  const getCfgRegion = background.slice(background.indexOf('async function getCfg'), background.indexOf('function defaultCfg'));
  assert.match(getCfgRegion, /'autoReply'/);
  assert.match(getCfgRegion, /'autoReplyMode'/);
  assert.match(html, /name="autoReplyMode" value="off" checked/);
  assert.match(html, /name="autoReplyMode" value="draft"/);
  assert.match(html, /name="autoReplyMode" value="auto_routine"/);
  assert.match(html, /仅在 BOSS 聊天页打开时生效/);
  assert.doesNotMatch(html, /id="highIntentHandoff"/);
  assert.match(html, /最近 AI 操作/);
  assert.match(source, /GET_AUTO_REPLY_OPERATIONS/);
  const scoreRegion = background.slice(background.indexOf('function scoreJobMatch'), background.indexOf('function extractWeaknesses'));
  assert.match(scoreRegion, /for \(const kw of keywords\)/);
  assert.doesNotMatch(scoreRegion, /for \(const kw of searchKeywords\)/);
});

test('简历匹配直接读取用户导入文本，旧发布文本只作兼容回退', () => {
  assert.match(source, /resumeText: \$\('resumeTextInput'\)\.value/);
  assert.match(source, /data\.resumeText \|\| data\.publishedResumeText/);
  assert.match(source, /String\(resumeStorage\.resumeText \|\| resumeStorage\.publishedResumeText/);
  assert.match(html, /id="publishedResumeCard"/);
  assert.doesNotMatch(html + source, /resume-publication\.js|publishedResumeReady/);
});

test('未完成安全闭环的自动跟进入口已删除', () => {
  assert.doesNotMatch(html + source, /followUpEnabled|followUpIntervalHours|跟进策略/);
});
