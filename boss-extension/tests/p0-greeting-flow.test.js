const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'src');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const sidepanelCss = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');

test('由我确认时先持久化岗位并立即进入审核，仅试运行三并发生成预览', () => {
  const collect = background.slice(background.indexOf('async function runCollect'), background.indexOf('async function approveAndStartDelivery'));
  const checkpointIndex = collect.indexOf('await persistExecutionQueue({');
  const manualReviewIndex = collect.indexOf('if (!controlContext?.autoDeliver && !controlContext?.dryRun && state.queue.length)');
  const preGenerateIndex = collect.indexOf("log('⚡ 预生成 ");
  assert.ok(checkpointIndex >= 0 && checkpointIndex < manualReviewIndex && manualReviewIndex < preGenerateIndex);
  assert.match(collect, /岗位等待你确认；选中后再生成对应招呼语/);
  assert.match(collect, /type: 'QUEUE_READY'/);
  assert.match(collect, /if \(controlContext\?\.dryRun && candidates.length\)/);
  assert.match(collect, /const concurrency = 3/);
  assert.match(collect, /generateGreeting\(cfg, job, ''\)/);
  assert.match(collect, /await persistRunViewSnapshot\(\)/);
  assert.match(collect, /greetingApproved: true/);
  assert.match(collect, /greetingSource: 'pending-full-jd'/);
  assert.match(collect, /-pre-generated/);
  assert.doesNotMatch(background, /PREPARE_GREETINGS/);
  assert.match(background, /sendToTab\(tab\.id, \{ type: 'OPEN_JD', job \}\)/);
  const deliver = background.slice(background.indexOf('async function runDeliver'), background.indexOf('// ── 跟进消息'));
  assert.match(deliver, /generateGreeting\(cfg, job, jdr\?\.success \? jd : '', true\)/);
  assert.match(sidepanel, /type: 'START_DELIVER', queue: selected/);
  const contentSearch = fs.readFileSync(path.join(root, 'content-search.js'), 'utf8');
  assert.match(deliver, /ensureTab\(job\.link \|\| searchUrl\)/);
  assert.doesNotMatch(contentSearch, /jd:\s*jd\.slice\(/);
});

test('投递阶段优先使用预生成，未命中时才按完整JD现场生成', () => {
  const deliver = background.slice(background.indexOf('async function runDeliver'), background.indexOf('// ── 跟进消息'));
  assert.match(deliver, /job\.greetingApproved/);
  assert.match(deliver, /generateGreeting\(cfg, job, jdr\?\.success \? jd : '', true\)/);
  assert.match(deliver, /尚无可发送正文，结合完整JD生成招呼语/);
  assert.match(background, /greetingApproved: true/);
  assert.doesNotMatch(sidepanel, /type: 'CONFIRM_GREETINGS'/);
});

test('招呼语直接介绍岗位相关经历，只清洗包装，共享一次重试预算', () => {
  const generate = background.slice(background.indexOf('async function generateGreeting'), background.indexOf('// ── AI 调用'));
  assert.match(generate, /GreetingPolicy.clean/);
  assert.match(generate, /retryBudget: \{ remaining: 1 \}/);
  assert.match(generate, /以“您好，”自然开头/);
  assert.doesNotMatch(generate, /sharedEvidence|buildResumeEvidenceCard|_reviewGreeting/);
});

test('定时计划和即时投递均可在收集后自动选择全部候选并进入投递', () => {
  const collect = background.slice(background.indexOf('async function runCollect'), background.indexOf('async function approveAndStartDelivery'));
  assert.match(collect, /controlContext\?\.autoDeliver/);
  assert.match(collect, /自动投递已选择/);
  assert.match(collect, /controlContext\?\.scheduleSlotKey/);
  assert.match(collect, /runDeliver\(\)\.catch/);
});

test('即时执行显式传递自动投递意图且不等待定时计划窗口', () => {
  assert.match(sidepanel, /type: options\.dryRun \? 'START_DRY_RUN' : 'START_COLLECT', autoDeliver/);
  assert.match(background, /applyRunControl\('start_collect', \{ autoDeliver: msg\.autoDeliver === true \}\)/);
  const deliver = background.slice(background.indexOf('async function runDeliver'), background.indexOf('// ── 跟进消息'));
  assert.match(deliver, /ignoreScheduleTiming: !state\.scheduledExecution/);
  const gate = background.slice(background.indexOf('async function gateSendBlocked'), background.indexOf('// ── 统一暂停状态'));
  assert.match(gate, /if \(options\?\.ignoreScheduleTiming\) return \{ blocked: false \}/);
});

test('所选AI通道失败不会静默切换', () => {
  const smart = background.slice(background.indexOf('async function callAISmart'), background.indexOf('// ── AI 缓存键'));
  assert.doesNotMatch(smart, /return callAI[\s\S]*useDesktopBridge/);
  assert.doesNotMatch(sidepanel, /桌面端分析失败，降级直调AI|桌面端不可用，降级直调AI/);
});

test('侧边栏保留岗位筛选漏斗，点击选中岗位后直接启动投递', () => {
  assert.match(html, /id="filterFunnel"/);
  assert.doesNotMatch(html, /id="greetingReviewCard"/);
  assert.doesNotMatch(html, /id="btnConfirmDeliver"/);
  assert.match(html, /id="btnDeliver"[^>]*>投递选中岗位/);
  assert.doesNotMatch(html, /id="deliveryConfirmation"|id="confirmSelectedDelivery"/);
  assert.match(sidepanel, /type: 'START_DELIVER', queue: selected/);
  assert.match(sidepanel, /个已预生成，其余读取完整 JD 后现场生成/);
});

test('待确认岗位展示已有的公司、要求、招聘者状态和技能信息', () => {
  const review = sidepanel.slice(sidepanel.indexOf('function renderReviewList'), sidepanel.indexOf('async function analyzeJD'));
  for (const field of ['j.company', 'j.experience', 'j.education', 'j.activeTime', 'j.skills', 'j.tags']) {
    assert.match(review, new RegExp(field.replace('.', '\\.')));
  }
  for (const className of ['review-primary-meta', 'review-context-meta', 'review-tags', 'review-item-actions']) {
    assert.match(review, new RegExp(className));
    assert.match(sidepanelCss, new RegExp(`\\.${className}`));
  }
  assert.match(review, /\.filter\(Boolean\)/, '缺失字段不应输出占位信息');
});

test('发送前确认完整文本已写入输入框，平台截断时停止发送', () => {
  const chat = fs.readFileSync(path.join(root, 'content-chat.js'), 'utf8');
  assert.match(chat, /insertedText !== String\(text \|\| ''\)\.trim\(\)/);
  assert.match(chat, /文字未完整填入输入框/);
});

test('发送日志同时展示招呼语开头和结尾，截断问题可见', () => {
  const deliver = background.slice(background.indexOf('async function runDeliver'), background.indexOf('// ── 跟进消息'));
  assert.match(deliver, /const greetingTail = greeting\.slice\(-24\)/);
  assert.match(deliver, /结尾：/);
});

test('AI/JD报告使用textContent渲染而不是拼接模型内容', () => {
  const report = sidepanel.slice(sidepanel.indexOf('function showJdReport'), sidepanel.indexOf('function updateSelAll'));
  assert.doesNotMatch(report, /innerHTML/);
  assert.match(report, /content\.textContent/);
});
