const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const background = read('background.js'), chat = read('content-chat.js');

test('旧主动跟进入口和生成路径移除，首次投递与新消息回复保留', () => {
  assert.doesNotMatch(background + chat, /FOLLOW_UP_NOW|SEND_FOLLOW_UP|checkFollowUps|_generateFollowUp/);
  assert.match(background, /function generateGreeting\(/);
  assert.match(background, /msg.type === 'AI_REPLY'/);
  assert.match(chat, /function handleIncomingMessage\(/);
  assert.match(chat, /msg.type === 'SEND_GREETING_STEP'/);
});

test('只清理跟进专用数据，保留历史、计数、队列、身份与AI设置', async () => {
  const stored = {
    followUpEnabled: true, followUpIntervalHours: 48, followUpSent: {a:1}, followUpJob_a: {id:'a'},
    sentJobTimestamps: {a:1}, deliveryHistoryV2: [{id:'a'}], sw_queue: [{id:'a'}], sw_queue_index: 0,
    jobTracker: {applied:1}, autoReplyMode:'auto_routine', aiApiKey:'mock', dailyCount:1,
  };
  const preserved = Object.fromEntries(Object.entries(stored).filter(([key]) => !key.startsWith('followUp')));
  let removals=0;
  const code = background.slice(background.indexOf('async function removeRetiredFollowUpSettings()'), background.indexOf('const workerRecoveryPromise = (async function recordServiceWorkerLoad()'));
  const c = vm.createContext({chrome:{storage:{local:{get:async()=>({...stored}),remove:async keys=>{removals++;keys.forEach(key=>delete stored[key]);}}}}});
  vm.runInContext(code,c);
  await c.removeRetiredFollowUpSettings();
  assert.deepEqual(stored,preserved);
  await c.removeRetiredFollowUpSettings();assert.equal(removals,1);
  assert.match(background, /await removeRetiredFollowUpSettings\(\)/);
});

test('收起重复状态后仍说明配置生效时机，不承诺全程冻结', () => {
  assert.match(read('sidepanel.html'), /筛选设置在下次收集时生效；招呼语、模型及附件设置在开始或恢复投递时读取/);
  assert.doesNotMatch(read('sidepanel.html'), /id="runConfigSnapshotState"/);
});
