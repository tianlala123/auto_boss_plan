const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const srcDir = path.join(__dirname, '../src');
const read = file => fs.readFileSync(path.join(srcDir, file), 'utf8');
function sliceBetween(source, start, end) {
  const i = source.indexOf(start);
  assert.ok(i >= 0, `missing start marker: ${start}`);
  const j = source.indexOf(end, i);
  assert.ok(j > i, `missing end marker: ${end}`);
  return source.slice(i, j);
}

test('content-search extracts createTime/publishTime only and never falls back to lastModifyTime', () => {
  const search = read('content-search.js');
  const parseTs = vm.runInNewContext(
    sliceBetween(search, '  function parsePublishTimestamp', '  // ── 方案B') + '\nparsePublishTimestamp',
    { Date },
  );
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  assert.equal(parseTs(now), now);
  assert.equal(parseTs(Math.floor(now / 1000)), Math.floor(now / 1000) * 1000);
  assert.equal(parseTs('2026-12-14T00:00:00Z'), Date.UTC(2026, 11, 14, 0, 0, 0));
  assert.equal(parseTs(''), 0);
  assert.equal(parseTs(null), 0);
  assert.equal(parseTs('invalid-date'), 0);
  assert.match(search, /publishTime:\s*parsePublishTimestamp\(item\.createTime \?\? item\.publishTime\)/);
  assert.doesNotMatch(search, /lastModifyTime/);
});

test('rankJobsByRecencyAndHR always ranks newest publishTime first and puts missing publishTime behind', () => {
  const bg = read('background.js');
  const scoreHR = sliceBetween(bg, 'function scoreHRTitle', 'function rankJobsByHR');
  const rankFns = sliceBetween(bg, 'function rankJobsByHR', 'const CHAT_FOLLOW_UP_STORAGE_KEY');
  const rank = vm.runInNewContext(`${scoreHR}\n${rankFns}\nrankJobsByRecencyAndHR`, {});

  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const day = 86400 * 1000;
  const jobs = [
    { id: 'old-30d', matchScore: 99, hrTitle: 'CEO', publishTime: now - 30 * day },
    { id: 'old-8d', matchScore: 10, hrTitle: '专员', publishTime: now - 8 * day },
    { id: 'unknown-high', matchScore: 95, hrTitle: '经理', publishTime: 0 },
    { id: 'unknown-low', matchScore: 10, hrTitle: '专员', publishTime: 0 },
    { id: 'fresh-4d', matchScore: 10, hrTitle: '专员', publishTime: now - 4 * day },
    { id: 'fresh-1d', matchScore: 1, hrTitle: '专员', publishTime: now - 1 * day },
  ];
  assert.deepEqual(
    rank(jobs, 5, now).map(j => j.id),
    ['fresh-1d', 'fresh-4d', 'old-8d', 'old-30d', 'unknown-high', 'unknown-low'],
  );
  assert.deepEqual(
    rank(jobs, 0, now).map(j => j.id),
    ['fresh-1d', 'fresh-4d', 'old-8d', 'old-30d', 'unknown-high', 'unknown-low'],
  );
  assert.match(bg, /const selected = rankJobsByRecencyAndHR\(selectedRaw\)/);
});

test('content-chat parses Chinese timestamps and filters BOSS system cards from HR replies', () => {
  const chat = read('content-chat.js');
  const FeedbackEvents = require('../src/feedback-events.js');
  const api = vm.runInNewContext(
    sliceBetween(chat, '  function isRealHrReplyText', '  function findMessageTimeMs')
      + '\n({ isRealHrReplyText, parseChatTimestampMs })',
    { FeedbackEvents, Date },
  );
  const now = new Date(2026, 11, 15, 15, 0, 0).getTime();
  assert.equal(api.isRealHrReplyText(''), false);
  assert.equal(api.isRealHrReplyText('竞争者 PK 查看详细分析'), false);
  assert.equal(api.isRealHrReplyText('您好，请问方便发份简历吗？'), true);

  assert.equal(api.parseChatTimestampMs('刚刚', now), now);
  assert.equal(api.parseChatTimestampMs('30分钟前', now), now - 30 * 60 * 1000);
  assert.equal(api.parseChatTimestampMs('5小时前', now), now - 5 * 3600 * 1000);
  assert.equal(api.parseChatTimestampMs('3天前', now), now - 3 * 86400 * 1000);
  const yest = new Date(api.parseChatTimestampMs('昨天 14:30', now));
  assert.equal(yest.getDate(), 14);
  assert.equal(yest.getHours(), 14);
  assert.equal(yest.getMinutes(), 30);
  const full = new Date(api.parseChatTimestampMs('2026-12-10 09:20', now));
  assert.equal(full.getFullYear(), 2026);
  assert.equal(full.getMonth(), 11);
  assert.equal(full.getDate(), 10);
  assert.equal(api.parseChatTimestampMs('无时间文本', now), 0);
});

test('shouldSkipChatFollowUp skips replied chats and <24h own messages only', () => {
  const bg = read('background.js');
  const fn = vm.runInNewContext(
    sliceBetween(bg, 'function shouldSkipChatFollowUp', '// ── 法人/老板识别') + '\nshouldSkipChatFollowUp',
    { Date },
  );
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const h = 3600 * 1000;
  assert.deepEqual({ ...fn({ hasHrReply: true, lastOwnSentAt: 0 }, 0, now) }, { skip: true, reason: 'already_replied' });
  assert.deepEqual({ ...fn({ hasHrReply: false, lastOwnSentAt: now - 23 * h }, 0, now) }, { skip: true, reason: 'recent_own_message' });
  assert.deepEqual({ ...fn({ hasHrReply: false, lastOwnSentAt: 0 }, now - 10 * h, now) }, { skip: true, reason: 'recent_own_message' });
  assert.deepEqual({ ...fn({ hasHrReply: false, lastOwnSentAt: now - 25 * h }, 0, now) }, { skip: false, reason: '' });
  assert.deepEqual({ ...fn({ hasHrReply: false, lastOwnSentAt: 0 }, now - 26 * h, now) }, { skip: false, reason: '' });
  assert.deepEqual({ ...fn({ hasHrReply: false, lastOwnSentAt: 0 }, 0, now) }, { skip: false, reason: '' });
});

test('sendGreetingStep skips sending greeting when HR already replied so attachments still proceed', async () => {
  const chat = read('content-chat.js');
  let sentCalls = 0;
  const expectedTarget = { jobId: 'job-1' };
  const attempts = new Map([['tok', { target: JSON.stringify(expectedTarget), result: null }]]);
  const sendGreetingStep = vm.runInNewContext(
    sliceBetween(chat, '  async function sendGreetingStep', '  async function sendResumeStep') + '\nsendGreetingStep',
    {
      greetingAttempts: attempts,
      selectAndVerifyTarget: async () => ({ success: true }),
      inspectConversationReplyStatus: () => ({ hasHrReply: true }),
      sendText: async () => { sentCalls++; return { ok: true }; },
      document: { body: { innerText: '' }, title: '' },
    },
  );
  const result = await sendGreetingStep({ expectedTarget, greeting: '您好', baseline: { token: 'tok' } });
  assert.equal(result.success, true);
  assert.equal(result.skipped, true);
  assert.equal(result.skippedReason, 'already_replied');
  assert.equal(result.attempted, false);
  assert.equal(sentCalls, 0);
});

test('UI and background wire recentPublishDays (default 5) and btnScanChatFollowUp', () => {
  const html = read('sidepanel.html');
  const sidepanel = read('sidepanel.js');
  const bg = read('background.js');
  assert.match(html, /id="recentPublishDays"[^>]*value="5"/);
  assert.match(html, /id="btnScanChatFollowUp"/);
  assert.match(sidepanel, /'recentPublishDays'/);
  assert.match(sidepanel, /START_CHAT_FOLLOW_UP_SCAN/);
  assert.match(bg, /'recentPublishDays'/);
  assert.match(bg, /msg\.type === 'START_CHAT_FOLLOW_UP_SCAN'/);
});

test('sendResume selects defaultResumeName when multiple attachments exist and refuses to send wrong file if missing', async () => {
  const chat = read('content-chat.js');
  const html = read('sidepanel.html');
  const sidepanel = read('sidepanel.js');
  const bg = read('background.js');

  const clicked = [];
  const makeItem = (name, meta) => ({
    offsetParent: {},
    textContent: `${name} ${meta} 预览`,
    contains: () => false,
    querySelectorAll: () => [
      { textContent: name, click: () => clicked.push(`title:${name}`) },
      { textContent: '预览', click: () => clicked.push(`preview:${name}`) },
    ],
    click: () => clicked.push(`row:${name}`),
  });
  let items = [
    makeItem('张严-测试开发工程师-简历-数据.pdf', '更新于2026.12.15 14:43 427.4KB'),
    makeItem('张严-测试开发工程师-能良电商.pdf', '更新于2026.12.15 14:40 382.1KB'),
    makeItem('张严网络设备测试简历.docx', '更新于2026.12.10 14:22'),
  ];
  const sentCards = [];
  const confirmBtn = { textContent: '确定', offsetParent: {}, click: () => { clicked.push('confirm'); sentCards.push({ textContent: '已发送附件简历', querySelector: () => null }); } };
  const decoyExchangeBtn = { textContent: '确定', offsetParent: null, className: 'btn-sure-v2', click: () => clicked.push('DECOY_EXCHANGE_PHONE') };
  const panel = {
    className: 'panel-resume',
    offsetParent: {},
    querySelectorAll: sel => {
      if (sel.includes('.btn-sure-v2')) return [confirmBtn];
      if (sel.includes('resume-item')) return items;
      return [];
    },
  };
  const sendBtn = { textContent: '发简历', classList: { contains: () => false }, click: () => clicked.push('open') };
  const context = vm.createContext({
    Set,
    sleep: async () => {},
    getComputedStyle: () => ({ display: 'block' }),
    SELECTORS: { chat: { toolbarBtns: '.toolbar-btn', messageSent: '.item-myself' } },
    document: {
      querySelectorAll: sel => {
        if (sel === '.toolbar-btn') return [sendBtn];
        if (sel === '.item-myself') return sentCards;
        if (sel.includes('panel-resume')) return [panel];
        return [];
      },
      querySelector: sel => sel === '.btn-sure-v2' ? decoyExchangeBtn : null,
    },
  });
  vm.runInContext(
    sliceBetween(chat, '  async function sendResume(', '  async function sendMultipleImages'),
    context,
  );

  const ok = await context.sendResume('张严-测试开发工程师-简历-数据.pdf');
  assert.equal(ok.ok, true);
  assert.deepEqual(clicked, ['open', 'title:张严-测试开发工程师-简历-数据.pdf', 'confirm']);

  clicked.length = 0;
  sentCards.length = 0;
  const missing = await context.sendResume('不存在的简历.pdf');
  assert.equal(missing.ok, false);
  assert.equal(missing.attempted, false);
  assert.deepEqual(clicked, ['open']);

  assert.match(html, /id="defaultResumeName"[^>]*value="张严-测试开发工程师-简历-数据\.pdf"/);
  assert.match(sidepanel, /'defaultResumeName'/);
  assert.match(bg, /'defaultResumeName'/);
  assert.match(bg, /SEND_RESUME_STEP', payload: \{ defaultResumeName:/);
});

test('awaiting HR reply treats disabled resume button as deferred success, skips rejections on reply, and syncs to desktop 5001', async () => {
  const chat = read('content-chat.js');
  const bg = read('background.js');
  const FeedbackEvents = require('../src/feedback-events.js');

  let clicked = false;
  const unableBtn = { textContent: '发简历', classList: { contains: cls => cls === 'unable' }, click: () => { clicked = true; } };
  const ctx = vm.createContext({
    Set,
    sleep: async () => {},
    getComputedStyle: () => ({ display: 'block' }),
    SELECTORS: { chat: { toolbarBtns: '.toolbar-btn', messageSent: '.item-myself' } },
    document: { querySelectorAll: sel => sel === '.toolbar-btn' ? [unableBtn] : [], querySelector: () => null },
  });
  vm.runInContext(sliceBetween(chat, '  async function sendResume(', '  async function sendMultipleImages'), ctx);
  const deferred = await ctx.sendResume('张严-测试开发工程师-简历-数据.pdf');
  assert.equal(deferred.ok, false);
  assert.equal(deferred.skipped, true);
  assert.equal(deferred.skippedReason, 'awaiting_hr_reply');
  assert.equal(deferred.attempted, false);
  assert.equal(clicked, false);

  const policyApi = vm.runInNewContext(
    sliceBetween(bg, 'function isRejectionReplyText', 'async function fetchDesktopLocalToken')
      + '\n({ isRejectionReplyText, shouldAutoSendResumeOnReply })',
    { FeedbackEvents },
  );
  assert.equal(policyApi.isRejectionReplyText('很遗憾，岗位不太合适'), true);
  assert.equal(policyApi.isRejectionReplyText('该岗位已招满'), true);
  assert.equal(policyApi.isRejectionReplyText('方便发份简历看看吗？'), false);
  assert.equal(policyApi.shouldAutoSendResumeOnReply({ useAutoSendResume: false }, '方便发份简历吗', 0, false).allow, false);
  assert.equal(policyApi.shouldAutoSendResumeOnReply({ useAutoSendResume: true }, '方便发份简历吗', 123, false).allow, false);
  assert.equal(policyApi.shouldAutoSendResumeOnReply({ useAutoSendResume: true }, '方便发份简历吗', 0, true).allow, false);
  assert.equal(policyApi.shouldAutoSendResumeOnReply({ useAutoSendResume: true }, '不合适，谢谢', 0, false).allow, false);
  const allow = policyApi.shouldAutoSendResumeOnReply({ useAutoSendResume: true, defaultResumeName: '张严-测试开发工程师-简历-数据.pdf' }, '方便发份简历吗', 0, false);
  assert.equal(allow.allow, true);
  assert.equal(allow.defaultResumeName, '张严-测试开发工程师-简历-数据.pdf');

  assert.match(bg, /result\.skippedReason === 'awaiting_hr_reply'/);
  assert.match(bg, /return \{\s*success:\s*false,\s*attempted,/);
  assert.match(bg, /http:\/\/localhost:5001/);
  assert.match(bg, /\/api\/local-token/);
  assert.match(bg, /\/api\/jobs\/collect/);
  assert.match(bg, /backfillDesktopHistory/);
  assert.match(bg, /msg\.type === 'SHOULD_AUTO_SEND_RESUME_ON_REPLY'/);
  assert.match(bg, /msg\.type === 'MARK_CHAT_RESUME_SENT'/);
  assert.match(bg, /msg\.type === 'SYNC_DESKTOP_HISTORY'/);
});

test('sendResume never clicks global or exchange-phone .btn-sure-v2 buttons and avoids falsely confirming exchange cards', async () => {
  const chat = read('content-chat.js');
  const clicked = [];
  const sendBtn = { textContent: '发简历', classList: { contains: () => false }, click: () => clicked.push('open') };
  const globalExchangeBtn = { textContent: '确定', offsetParent: {}, className: 'btn-sure-v2', click: () => clicked.push('GLOBAL_EXCHANGE') };
  const exchangeDialog = {
    className: 'dialog-wrap operate-exchange-phone',
    offsetParent: {},
    textContent: '确认与对方交换手机号吗？',
    querySelectorAll: sel => sel.includes('.btn-sure-v2') || sel.includes('button') ? [globalExchangeBtn] : [],
  };
  const fakePanel = {
    className: 'panel-resume',
    offsetParent: {},
    textContent: '确认和对方交换手机号吗？',
    querySelectorAll: () => [globalExchangeBtn],
  };
  const ctx = vm.createContext({
    Set,
    sleep: async () => {},
    getComputedStyle: () => ({ display: 'block' }),
    SELECTORS: { chat: { toolbarBtns: '.toolbar-btn', messageSent: '.item-myself' } },
    document: {
      querySelectorAll: sel => {
        if (sel === '.toolbar-btn') return [sendBtn];
        if (sel.includes('panel-resume')) return [fakePanel];
        if (sel.includes('dialog-wrap')) return [exchangeDialog];
        if (sel === '.item-myself') return [{ textContent: '已发送交换手机号请求', querySelector: () => null }];
        return [];
      },
      querySelector: () => globalExchangeBtn,
    },
  });
  vm.runInContext(sliceBetween(chat, '  async function sendResume(', '  async function sendMultipleImages'), ctx);
  const blocked = await ctx.sendResume('');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.attempted, false);
  assert.equal(blocked.evidence.method, 'resume-confirm-unavailable');
  assert.deepEqual(clicked, ['open']);

  // PDF attachment path must also not fall back to global document button queries.
  assert.doesNotMatch(
    sliceBetween(chat, '  async function sendPdfAttachment(', '  async function sendAll('),
    /document\.querySelectorAll\('button'\)/,
  );
  // Real sent resume card matching filename passes while exchange-phone card is ignored.
  assert.equal(ctx.findSentResumeCard(new Set(), '张严-测试.pdf'), null);
});

test('sendText blocks automated phone-exchange messages before touching DOM or chat target', async () => {
  const chat = read('content-chat.js');
  const AutoReplyPolicy = require('../src/auto-reply-policy.js');
  let targetChecked = false;
  let waited = false;
  const sendText = vm.runInNewContext(
    sliceBetween(chat, '  async function sendText(', '  async function placeDraft(') + '\nsendText',
    {
      AutoReplyPolicy,
      selectAndVerifyTarget: async () => { targetChecked = true; return { success: true }; },
      waitVisible: async () => { waited = true; return null; },
    },
  );
  const result = await sendText('方便交换一下手机号吗？', { automated: true, expectedTarget: { jobId: 'j1' } });
  assert.equal(result.ok, false);
  assert.equal(result.attempted, false);
  assert.equal(result.blocked, true);
  assert.equal(result.reasonCode, 'phone_exchange_forbidden');
  assert.equal(targetChecked, false);
  assert.equal(waited, false);
});

test('canAutoSkipUncertainAttachment and canAutoSkipUncertainSendStep skip single-job uncertain steps without blocking platform errors', () => {
  const bg = read('background.js');
  const PlatformResponsePolicy = require('../src/platform-response-policy.js');
  const api = vm.runInNewContext(
    sliceBetween(bg, 'function canAutoSkipUncertainSendStep', 'const MAX_CONSECUTIVE_UNCERTAIN_CONTACT_SKIPS')
      + '\n({ canAutoSkipUncertainSendStep, canAutoSkipUncertainAttachment })',
    { PlatformResponsePolicy },
  );
  const resumeUncertainCp = { steps: { greeting: { status: 'confirmed' }, resume: { status: 'uncertain' }, images: { status: 'not_requested' } } };
  const imagesUncertainCp = { steps: { greeting: { status: 'confirmed' }, resume: { status: 'confirmed' }, images: { status: 'started' } } };
  const greetingUncertainCp = { steps: { greeting: { status: 'uncertain' }, resume: { status: 'pending' }, images: { status: 'not_requested' } } };
  const resumeBeforeGreetingCp = { steps: { greeting: { status: 'pending' }, resume: { status: 'uncertain' }, images: { status: 'not_requested' } } };
  const unknown = PlatformResponsePolicy.classify({ message: '简历附件曾开始发送但当前页面无法确认；为避免重复发送已暂停' });

  assert.equal(api.canAutoSkipUncertainAttachment({}, resumeUncertainCp, unknown), true);
  assert.equal(api.canAutoSkipUncertainAttachment({ skipUncertainContactTarget: true }, imagesUncertainCp, unknown), true);
  assert.equal(api.canAutoSkipUncertainAttachment({ skipUncertainContactTarget: false }, resumeUncertainCp, unknown), false);
  assert.equal(api.canAutoSkipUncertainAttachment({}, greetingUncertainCp, unknown), false);

  assert.equal(api.canAutoSkipUncertainSendStep({}, greetingUncertainCp, unknown), true);
  assert.equal(api.canAutoSkipUncertainSendStep({}, resumeBeforeGreetingCp, unknown), true);
  assert.equal(api.canAutoSkipUncertainSendStep({ skipUncertainContactTarget: false }, greetingUncertainCp, unknown), false);
  for (const msg of ['请完成安全验证', '登录已失效', '操作频繁', '今日沟通上限已满']) {
    const blocked = PlatformResponsePolicy.classify({ message: msg });
    assert.equal(api.canAutoSkipUncertainAttachment({}, resumeUncertainCp, blocked), false, msg);
    assert.equal(api.canAutoSkipUncertainSendStep({}, greetingUncertainCp, blocked), false, msg);
  }
  const contractChanged = PlatformResponsePolicy.classify({ invalidJson: true });
  assert.equal(api.canAutoSkipUncertainAttachment({}, resumeUncertainCp, contractChanged), false);
  assert.equal(api.canAutoSkipUncertainSendStep({}, greetingUncertainCp, contractChanged), false);
  assert.match(bg, /const autoSkipAttachment = !autoSkipContact && canAutoSkipUncertainAttachment/);
  assert.match(bg, /const autoSkipSendStep = !autoSkipContact && !autoSkipAttachment && canAutoSkipUncertainSendStep/);
  assert.match(bg, /consecutiveUncertainAttachmentSkips >= MAX_CONSECUTIVE_UNCERTAIN_CONTACT_SKIPS/);
});

test('generateGreeting refuses cached or newly generated phone-exchange greetings', async () => {
  const bg = read('background.js');
  const GreetingPolicy = require('../src/greeting-policy.js');
  let calls = 0;
  const saved = [];
  const fn = vm.runInNewContext(
    sliceBetween(bg, 'function buildJobSignalText', '// ── AI 调用') + '\ngenerateGreeting',
    {
      GreetingPolicy,
      state: { greetingMeta: {} },
      log() {},
      readResumeAnalysisReport: async () => null,
      getCachedGreeting: async () => '您好，方便交换一下手机号吗？',
      setCachedGreeting: async (_, text) => saved.push(text),
      callAISmart: async () => { calls++; return '您好，我有三年测试开发经验，擅长接口自动化，期待沟通。'; },
    },
  );
  const res = await fn({ resumeText: '测试开发' }, { id: 'j1', name: '测试工程师' }, '负责接口自动化测试');
  assert.equal(calls, 1);
  assert.equal(res, '您好，我有三年测试开发经验，擅长接口自动化，期待沟通。');
  assert.deepEqual(saved, [res]);
  assert.match(bg, /禁止提出交换手机号、换电话或索要手机\/电话号码。/);
});
