const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Policy = require('../src/auto-reply-policy.js');
require('../src/auto-reply-policy.js');
const Strategy = require('../src/conversation-strategy.js');

test('不同会话标识生成不同且稳定的键', () => {
  assert.equal(Policy.conversationKey('chat-a'), Policy.conversationKey('chat-a'));
  assert.notEqual(Policy.conversationKey('chat-a'), Policy.conversationKey('chat-b'));
});

test('会话历史只保留最近 20 条并限制消息长度', () => {
  let history = [];
  for (let i = 0; i < 25; i++) history = Policy.appendHistory(history, i % 2 ? 'assistant' : 'user', `${i}-${'x'.repeat(600)}`, i);
  assert.equal(history.length, 20);
  assert.match(history[0].content, /^5-/);
  assert.equal(history.at(-1).content.length, 500);
});

test('会话集合按最近更新时间裁剪', () => {
  const states = {};
  for (let i = 0; i < 35; i++) states[`c${i}`] = { updatedAt: i, history: [] };
  const pruned = Policy.pruneStates(states);
  assert.equal(Object.keys(pruned).length, 30);
  assert.ok(pruned.c34);
  assert.equal(pruned.c0, undefined);
});

test('解析结构化 reply 并通过安全校验', () => {
  const parsed = Policy.parseModelResponse('{"action":"reply","reply":"有的，我在项目中持续使用 Node.js 开发接口，可以进一步介绍相关实现。","confidence":0.91,"riskFlags":[],"answerBasis":["resume"]}');
  assert.equal(parsed.legacy, false);
  assert.deepEqual(Policy.validateForAutoSend(parsed), {
    ok: true,
    action: 'reply',
    reply: '有的，我在项目中持续使用 Node.js 开发接口，可以进一步介绍相关实现。',
  });
});

test('旧模型纯文本只降级为草稿，不再自动发送', () => {
  const parsed = Policy.parseModelResponse('方便的，请问具体安排在什么时间？');
  assert.equal(parsed.legacy, true);
  assert.equal(parsed.action, Policy.ACTIONS.DRAFT);
  assert.equal(Policy.validateForAutoSend(parsed).ok, false);
  assert.equal(Policy.validateForAutoSend(parsed).action, Policy.ACTIONS.DRAFT);
});

test('保留动作和正文检查，不用模型自评分和风险标签重复阻断', () => {
  assert.equal(Policy.validateForAutoSend(Policy.parseModelResponse('{"action":"handoff","reply":"","confidence":0.9,"riskFlags":[]}')).ok, false);
  assert.equal(Policy.validateForAutoSend(Policy.parseModelResponse('{"action":"reply","reply":"可以","confidence":0.9,"riskFlags":["unknown_fact"]}')).ok, true);
  assert.equal(Policy.validateForAutoSend(Policy.parseModelResponse('{"action":"reply","reply":"可以","confidence":0.2,"riskFlags":[]}')).ok, true);
  assert.equal(Policy.validateForAutoSend(Policy.parseModelResponse('作为AI，我建议你回复可以')).ok, false);
});

test('提示词包含历史上下文和结构化动作契约', () => {
  const prompt = Strategy.buildPrompt(Strategy.PHASES.GENERAL, '方便聊聊吗', '后端工程师', 'Node.js经验', '', 'balanced', [
    { role: 'assistant', content: '您好，我对岗位感兴趣' },
  ], '我有三年后端经验');
  assert.match(prompt.user, /最近对话[\s\S]*我：您好，我对岗位感兴趣/);
  assert.match(prompt.user, /用户补充说明与求职偏好.*三年后端经验/);
  assert.match(prompt.system, /reply\|draft\|ignore\|handoff/);
  assert.match(prompt.system, /只输出 JSON/);
  assert.match(prompt.system, /missingInformation/);
  assert.match(prompt.system, /最多追问一个/);
});

test('三态回复方式兼容旧开关但新用户默认关闭', () => {
  assert.equal(Policy.normalizeMode('draft', false), Policy.MODES.DRAFT);
  assert.equal(Policy.normalizeMode('auto_routine', false), Policy.MODES.AUTO_ROUTINE);
  assert.equal(Policy.normalizeMode(undefined, true), Policy.MODES.AUTO_ROUTINE);
  assert.equal(Policy.normalizeMode(undefined, false), Policy.MODES.OFF);
});

test('稳定会话字段与消息键不会依赖会变化的整块文本', () => {
  const stable = Policy.buildConversationFingerprint({ recruiterId: 'boss-1', jobId: 'job-2', pathname: '/web/geek/chat' });
  const fallback = Policy.buildConversationFingerprint({ pathname: '/web/geek/chat' });
  assert.equal(stable.stable, true);
  assert.equal(fallback.stable, false);
  assert.equal(Policy.messageKey(stable.id, '您好，方便聊聊吗', 'm-1'), Policy.messageKey(stable.id, '文本已变化', 'm-1'));
  assert.notEqual(Policy.messageKey(stable.id, '您好', 'm-1'), Policy.messageKey(stable.id, '您好', 'm-2'));
});

test('结构化回复不要求模型再填写来源标签', () => {
  const parsed = Policy.parseModelResponse('{"action":"reply","reply":"请问主要使用什么绘图工具？","confidence":0.9,"riskFlags":[]}');
  const validation = Policy.validateForAutoSend(parsed);
  assert.equal(validation.ok, true);
  assert.equal(validation.action, Policy.ACTIONS.REPLY);
});

test('已配置的自定义端点和模型沿用用户选择，不受白名单限制', () => {
  const known = Policy.resolveModelProfile({ channel: 'direct', apiUrl: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-chat' });
  const customEndpoint = Policy.resolveModelProfile({ channel: 'direct', apiUrl: 'https://example.com/v1/chat/completions', model: 'deepseek-chat' });
  const customModel = Policy.resolveModelProfile({ channel: 'direct', apiUrl: 'https://api.openai.com/v1/chat/completions', model: 'my-fine-tune' });
  assert.equal(known.autoSendEligible, true);
  assert.equal(customEndpoint.autoSendEligible, true);
  assert.equal(customModel.autoSendEligible, true);
});

test('会话状态保留固定的模型能力档案', () => {
  const modelProfile = Policy.resolveModelProfile({ channel: 'desktop', apiUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3.2' });
  const state = Policy.normalizeState({ modelProfile, history: [] });
  assert.equal(state.modelProfile.channel, 'desktop');
  assert.equal(state.modelProfile.model, 'deepseek-ai/DeepSeek-V3.2');
  assert.equal(state.modelProfile.autoSendEligible, true);
});

test('异步旧快照不能覆盖人工接管，只有显式恢复可以解除暂停', () => {
  const paused = { paused: true, pauseReason: '人工接管', history: [] };
  const staleSnapshot = { paused: false, history: [{ role: 'user', content: '旧快照' }] };
  assert.equal(Policy.mergeState(paused, staleSnapshot).paused, true);
  assert.equal(Policy.mergeState(paused, staleSnapshot).pauseReason, '人工接管');
  assert.equal(Policy.mergeState(paused, staleSnapshot, { allowPauseOverride: true }).paused, false);
});

test('高意向规则识别面试、薪资、联系方式、材料、Offer 和入职事项', () => {
  const cases = [
    ['明天下午方便参加线上面试吗？', 'interview'],
    ['你的期望薪资是多少，我们再确认一下', 'salary'],
    ['方便留一下手机号或微信吗', 'contact'],
    ['可以电话沟通一下这个岗位吗', 'contact'],
    ['麻烦提供一份正式简历和作品集', 'materials'],
    ['能发一份作品集吗', 'materials'],
    ['可以发一份简历过来吗', 'materials'],
    ['恭喜你已通过面试，我们准备发 Offer', 'offer'],
    ['请确认入职时间，后续需要做背景调查', 'onboarding'],
    ['方便说一下目前在职情况和离职原因吗', 'employment'],
    ['请问这是本人回复还是 AI 代聊？', 'identity'],
  ];
  for (const [message, category] of cases) {
    const result = Policy.detectHighIntent(message);
    assert.equal(result.matched, true);
    assert.equal(result.category, category);
  }
});

test('普通岗位咨询不会误判为高意向', () => {
  assert.equal(Policy.detectHighIntent('你好，我们这边正在招聘后端工程师').matched, false);
  assert.equal(Policy.detectHighIntent('能简单介绍一下你的项目经验吗').matched, false);
  assert.equal(Policy.detectHighIntent('你平时会使用 AI 工具吗？').matched, false);
});

test('answerBasis 只接受已定义的事实来源', () => {
  const parsed = Policy.parseModelResponse('{"action":"reply","reply":"我熟练使用 Visio。","confidence":0.9,"riskFlags":[],"answerBasis":["made_up"]}');
  assert.deepEqual(parsed.answerBasis, []);
  assert.equal(Policy.validateForAutoSend(parsed).action, Policy.ACTIONS.REPLY);
});

test('高意向待办摘要会脱敏联系方式、证件号和链接', () => {
  const summary = Policy.redactSensitiveSummary('电话 13800138000，邮箱 hr@example.com，身份证 110101199001011234，链接 https://example.com/interview');
  assert.equal(summary, '电话 [手机号]，邮箱 [邮箱]，身份证 [证件号]，链接 [链接]');
});

test('禁止自动回复和招呼语发送交换手机号要求，且不误伤正常表达与明确婉拒', () => {
  const GreetingPolicy = require('../src/greeting-policy.js');
  const blocked = [
    '方便交换一下手机号吗？',
    '可以换电话沟通吗',
    '我们换个电话聊吧',
    '能留一下手机号吗',
    '麻烦发一下您的手机号',
    '把手机号码发我',
    '您手机号多少？',
    '方便提供一下电话号码吗',
    '方不方便交换手机号',
    '能不能换个电话',
    '同意交换手机号',
    '我发起了交换电话',
    'exchange phone number please',
    '不方便留微信，把你的手机号发我',
  ];
  const allowed = [
    '您好，我有三年手机端应用测试经验，期待沟通。',
    '做过电话销售与客户跟进，擅长需求拆解。',
    '请问后续会安排电话面试吗？',
    '不好意思，目前暂时不方便交换手机号，可以先在这里沟通。',
    '我这边不方便留手机号，先文字聊吧。',
    '暂不交换电话，有岗位问题可以先在这里沟通。',
    '了解，谢谢说明。',
    '提供电话支持与客户答疑，累计处理工单200+。',
    '好的，可以电话沟通，具体时间需要我确认一下。',
    '我刚更换了手机设备，消息正常接收。',
  ];
  for (const text of blocked) {
    assert.equal(Policy.isPhoneExchangeRequest(text), true, `auto-reply should block: ${text}`);
    assert.equal(GreetingPolicy.hasPhoneExchangeRequest(text), true, `greeting should block: ${text}`);
    const replyResult = Policy.validateForAutoSend(Policy.parseModelResponse(JSON.stringify({ action: 'reply', reply: text })));
    assert.equal(replyResult.ok, false, `validateForAutoSend should block: ${text}`);
    assert.equal(replyResult.action, Policy.ACTIONS.HANDOFF, `validateForAutoSend should handoff: ${text}`);
    const greetingResult = GreetingPolicy.validate(text);
    assert.equal(greetingResult.ok, false, `GreetingPolicy.validate should block: ${text}`);
    assert.equal(greetingResult.code, 'phone_exchange_forbidden', text);
  }
  for (const text of allowed) {
    assert.equal(Policy.isPhoneExchangeRequest(text), false, `auto-reply should allow: ${text}`);
    assert.equal(GreetingPolicy.hasPhoneExchangeRequest(text), false, `greeting should allow: ${text}`);
    assert.equal(Policy.validateForAutoSend(Policy.parseModelResponse(JSON.stringify({ action: 'reply', reply: text }))).ok, true, text);
    assert.equal(GreetingPolicy.validate(text).ok, true, text);
  }
  const prompt = Strategy.buildPrompt(Strategy.PHASES.GENERAL, '方便进一步沟通吗', '测试工程师', '自动化测试', '', 'balanced', [], '');
  assert.match(prompt.system, /禁止主动发送或提出交换手机号/);
});

test('生产链路传递 conversationId、处理人工接管并二次检查暂停状态', () => {
  const srcDir = path.join(__dirname, '..', 'src');
  const chat = fs.readFileSync(path.join(srcDir, 'content-chat.js'), 'utf8');
  const background = fs.readFileSync(path.join(srcDir, 'background.js'), 'utf8');
  assert.match(chat, /type:\s*'AI_REPLY_CONTROL'/);
  assert.match(chat, /conversationId,/);
  assert.match(chat, /setupManualTakeoverObserver\(chatList\)/);
  assert.match(chat, /response\.action === AutoReplyPolicy\.ACTIONS\.REPLY/);
  assert.match(background, /AUTO_REPLY_STATES_KEY/);
  assert.match(background, /const latestState = await getAutoReplyState\(conversationId\)/);
  assert.match(background, /if \(latestState\.paused\)/);
  assert.match(background, /conversationState\.modelProfile = await resolveAutoReplyModel\(cfg\)/);
  assert.match(background, /AUTO_REPLY_AUDIT_KEY/);
  assert.match(background, /strictChannel/);
  assert.match(background, /msg\.type === 'AI_REPLY_RESULT'/);
  assert.match(chat, /type: 'AI_REPLY_RESULT'/);
  assert.match(chat, /AutoReplyPolicy\.ACTIONS\.DRAFT/);
  assert.match(chat, /placeDraft\(reply, meta\.id,/);
  assert.match(chat, /pendingIncomingBatches/);
  assert.match(chat, /latestMessageKeyByConversation/);
  assert.doesNotMatch(chat, /lastAutoSentAt/);
  assert.match(chat, /typeof options\.guard === 'function'/);
  assert.match(chat, /if \(guarded && !\(await options\.guard\(\)\)\)/);
  assert.match(chat, /inputText\(input\)\.trim\(\).*未覆盖用户草稿/);
  assert.match(chat, /changes\.autoReplyMode/);
  assert.match(background, /AUTO_REPLY_OPERATIONS_KEY/);
  assert.match(background, /GET_AUTO_REPLY_OPERATIONS/);
});
