const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
const chat = fs.readFileSync(path.join(root, 'src', 'content-chat.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('后台在每个副作用前落检查点并按步骤发送，不再调用整包 SEND_ALL', () => {
  assert.match(background, /delivery-checkpoint\.js/);
  assert.match(background, /markDeliveryStep\(checkpoint, 'contact', 'started'/);
  assert.match(background, /markDeliveryStep\(checkpoint, step\.name, 'started'/);
  assert.match(background, /type: 'VERIFY_DELIVERY_TARGET'/);
  assert.match(background, /type: 'SEND_GREETING_STEP'/);
  assert.match(background, /type: 'SEND_RESUME_STEP'/);
  assert.match(background, /type: 'SEND_IMAGES_STEP'/);
  assert.doesNotMatch(background, /type:\s*'SEND_ALL'/);
  assert.match(background, /if \(deliveryRunPromise\) return deliveryRunPromise/);
});

test('聊天页必须先核对目标身份，并用新出现的本人消息作为招呼语证据', () => {
  const verify = chat.indexOf('async function selectAndVerifyTarget');
  const sendText = chat.indexOf('async function sendText');
  const evidence = chat.indexOf('findSentTextEvidence(text, beforeNodes)', sendText);
  assert.ok(verify > 0 && sendText > verify && evidence > sendText);
  assert.match(chat, /matched >= 2/);
  assert.match(chat, /job-id-conflict/);
  assert.match(chat, /recruiter-id-conflict/);
  assert.match(chat, /输入框已清空，但未验证到本人发送的对应文字/);
});

test('Worker 重载保留用户暂停和发送中断保护，继续时先对账而不是直接重放', () => {
  assert.match(background, /pauseInterruptedDeliveryOnWorkerLoad/);
  assert.match(background, /if \(stored\.deliverPaused\)[\s\S]*?state\.phase = 'paused'/);
  assert.match(background, /浏览器后台在“\$\{stepLabel\}”期间重载/);
  assert.match(background, /findRecoverableChatTab/);
  assert.match(background, /verified-existing-chat/);
  assert.match(background, /曾开始发送但当前页面无法确认；为避免重复发送已暂停/);
});

test('结果不确定支持人工确认、确认未完成重试和跳过当前岗位', () => {
  assert.match(background, /function resolveUncertainDelivery\(decision\)/);
  assert.match(background, /manual-user-confirmation/);
  assert.match(background, /manual-user-confirmed-not-complete/);
  assert.match(background, /用户核对后跳过结果不确定的岗位/);
  assert.match(background, /msg\.type === 'RESOLVE_UNCERTAIN_DELIVERY'/);
  assert.match(background, /目标会话身份不能仅凭人工确认跳过验证/);
});

test('发送前未进入或无法确认聊天页时跳过当前岗位并继续批次', () => {
  const targetStart = background.indexOf('async function runVerifiedDeliverySteps');
  const targetEnd = background.indexOf('const steps = [', targetStart);
  const targetGuard = background.slice(targetStart, targetEnd);
  assert.match(targetGuard, /markDeliveryStep\(checkpoint, 'target', 'failed'/);
  assert.match(targetGuard, /uncertain: false/);
  assert.match(targetGuard, /attempted: false/);

  const chatGuardStart = background.indexOf('if (!DeliveryTransport.isChatPageUrl(u))');
  const chatGuard = background.slice(chatGuardStart, chatGuardStart + 600);
  assert.match(chatGuard, /skipBeforeSend\(job, i/);
  assert.match(chatGuard, /continue/);
  assert.doesNotMatch(chatGuard, /enterPausedState/);

  assert.match(background, /markDeliveryStep\(checkpoint, 'contact', 'uncertain', \{ observedUrl: observedContactUrl \}/);
  assert.doesNotMatch(background, /markDeliveryStep\(checkpoint, 'contact', 'failed', \{ observedUrl:/);
  assert.match(background, /async function skipBeforeSend\(job, index, reason, reasonCode = 'missing_chat_target'\)[\s\S]*?status: 'skipped'[\s\S]*?state\.queueIndex = index \+ 1/);
  assert.match(background, /if \(r2\?\.attempted === false\)[\s\S]*?skipBeforeSend\(job, i[\s\S]*?continue/);
  assert.doesNotMatch(background, /当前岗位已有建立联系记录，但招呼语未持久化；请人工核对后再继续/);
});

test('GET_STATE 返回逐岗位检查点回执和当前待核对回执', () => {
  assert.match(background, /function publicDeliveryReceipts\(checkpointMap, activeStep\)/);
  assert.match(background, /receipts: receiptState\.receipts/);
  assert.match(background, /activeReceipt: receiptState\.activeReceipt/);
});

test('成功后的计数、历史与幂等账本在同一次 storage 写入中提交', () => {
  const start = background.indexOf('async function recordDeliveryCompletionOnce');
  const end = background.indexOf('// ── 流程 2：投递', start);
  const source = background.slice(start, end);
  assert.match(source, /DELIVERY_COMPLETION_LEDGER_KEY/);
  assert.match(source, /deliveryHistoryV2:/);
  assert.match(source, /deliveryHistoryV2: DeliveryHistory.recordDelivery/);
  assert.match(source, /jobTracker:/);
  assert.equal((source.match(/await chrome\.storage\.local\.set\(patch\)/g) || []).length, 1);
});

test('聊天内容脚本仍由 manifest 的完整依赖链加载', () => {
  const entry = manifest.content_scripts.find(item => item.js.includes('src/content-chat.js'));
  assert.ok(entry);
  assert.ok(entry.js.includes('src/selectors.js'));
  assert.ok(entry.js.includes('src/auto-reply-policy.js'));
  assert.ok(entry.js.includes('src/resume-attachment.js'));
});
