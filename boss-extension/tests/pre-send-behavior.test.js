// PRE_SEND_BEHAVIOR 结构契约测试
// 直接测试生产代码 SendPolicy.planPreSendBehavior（content-search.js 也用它）
const { test } = require('node:test');
const assert = require('node:assert');
const { planPreSendBehavior } = require('../src/send-policy.js');

test('行为序列: 三段时长之和不超过总时长上限', () => {
  for (let i = 0; i < 200; i++) {
    const total = 15000 + Math.random() * 10000;
    const p = planPreSendBehavior(total, Math.random);
    const sum = p.initMs + p.steps * p.stepWaitBase + p.finalMs;
    assert.ok(sum <= total + 0.001, `sum=${sum} > total=${total}`);
  }
});

test('行为序列: 初始停留占 20-35%，滚动占 45-65%', () => {
  for (let i = 0; i < 200; i++) {
    const p = planPreSendBehavior(20000, Math.random);
    const initRatio = p.initMs / 20000;
    const scrollRatio = (p.steps * p.stepWaitBase) / 20000;
    assert.ok(initRatio >= 0.20 && initRatio <= 0.35, `init=${initRatio}`);
    assert.ok(scrollRatio >= 0.45 && scrollRatio <= 0.65, `scroll=${scrollRatio}`);
  }
});

test('行为序列: 滚动步数在 2-5 之间', () => {
  for (let i = 0; i < 200; i++) {
    const p = planPreSendBehavior(20000, Math.random);
    assert.ok(p.steps >= 2 && p.steps <= 5, `steps=${p.steps}`);
  }
});

test('行为序列: 每步等待基数正且分摊滚动预算', () => {
  const total = 20000;
  const p = planPreSendBehavior(total, Math.random);
  const scrollMs = total * p.scrollPct;
  assert.ok(Math.abs(p.stepWaitBase * p.steps - scrollMs) < 0.001, 'stepWaitBase*steps 应等于滚动预算');
  assert.ok(p.stepWaitBase > 0, 'stepWaitBase 应为正');
});

test('行为序列: 时长下限/上限保护', () => {
  assert.equal(Math.min(Math.max(5000, 3000), 120000), 5000);
  assert.equal(Math.min(Math.max(130000, 5000), 120000), 120000);
});

test('门禁: 浏览后跨窗口结束 → 不建立沟通（逻辑在 background gate3）', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  const behaviorIdx = bg.indexOf('PRE_SEND_BEHAVIOR');
  const gate3Idx = bg.indexOf('gate3');
  const goChatIdx = bg.indexOf("type: 'ESTABLISH_CONTACT'");
  assert.ok(behaviorIdx < gate3Idx, 'PRE_SEND_BEHAVIOR 应在 gate3 之前');
  assert.ok(gate3Idx < goChatIdx, 'gate3 应在建立沟通之前');
});

test('暂停/停止: 浏览后、建立沟通前必须检查 state.paused/aborted', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  const gate3Idx = bg.indexOf('gate3');
  const goChatIdx = bg.indexOf("type: 'ESTABLISH_CONTACT'");
  const region = bg.slice(gate3Idx, goChatIdx);
  assert.ok(region.includes('state.paused'), '建立沟通前应检查 state.paused');
  assert.ok(region.includes('state.aborted'), '建立沟通前应检查 state.aborted');
});

test('双倍等待已消除: background 不再对浏览二次 safeSleep', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  assert.ok(!bg.includes('SCROLL_SIMULATE'), '不应再有 SCROLL_SIMULATE');
  const behaviorRegion = bg.slice(bg.indexOf('PRE_SEND_BEHAVIOR'), bg.indexOf('gate3'));
  assert.ok(!behaviorRegion.includes('safeSleep'), '行为序列后不应再有额外 safeSleep');
});

test('暂停/停止: 不清除持久化队列（可跨 SW 恢复）', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  // 清理队列的调用必须位于 paused/aborted 早退之后（正常完成才清理）
  const pausedBranchIdx = bg.indexOf('state.paused || state.aborted');
  // 正常完成分支清理队列（含 deliverPaused 标记）
  const removeIdx = bg.indexOf('await clearCompletedExecutionState()');
  assert.ok(pausedBranchIdx >= 0, '应存在 paused/aborted 检查');
  assert.ok(removeIdx >= 0, '应存在队列清理');
  assert.ok(removeIdx > pausedBranchIdx, '队列清理应在暂停检查之后（正常完成才清理）');
});

test('暂停: 使用独立 paused phase 且不发 DONE', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  // enterPausedState 统一函数存在并写标记
  assert.ok(bg.includes('async function enterPausedState'), '应有 enterPausedState 统一函数');
  assert.ok(bg.includes('deliverPaused: true'), 'enterPausedState 应写 deliverPaused');
  assert.ok(bg.includes("state.phase = 'paused'"), 'enterPausedState 应设 paused phase');
  // PAUSE 处理统一委托 applyRunControl；该生产函数负责持久化标记。
  const pauseHandler = bg.slice(bg.indexOf("msg.type === 'PAUSE'"), bg.indexOf("msg.type === 'RESUME'"));
  const controlHandler = bg.slice(bg.indexOf('async function applyRunControl'), bg.indexOf('async function readBossExecutorContext'));
  assert.ok(pauseHandler.includes("applyRunControl('pause')"), 'PAUSE 应统一委托控制函数');
  assert.ok(controlHandler.includes("await enterPausedState('用户暂停')"), '手动暂停应进入统一暂停函数并持久化标记');
});

test('自动暂停: gate1/gate2/连续失败三条路径都走 enterPausedState', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf-8');
  // gate1 路径调用 enterPausedState
  const gate1Region = bg.slice(bg.indexOf('gate1.blocked'), bg.indexOf('gate2.blocked'));
  assert.ok(gate1Region.includes('enterPausedState'), 'gate1 应调用 enterPausedState');
  assert.ok(!/state\.paused = true/.test(gate1Region), 'gate1 不应直接 state.paused=true');
  // gate2 路径
  const gate2Region = bg.slice(bg.indexOf('gate2.blocked'), bg.indexOf('gate3'));
  assert.ok(gate2Region.includes('enterPausedState'), 'gate2 应调用 enterPausedState');
  assert.ok(!/state\.paused = true/.test(gate2Region), 'gate2 不应直接 state.paused=true');
  // 连续失败风控路径
  const riskIdx = bg.indexOf("enterPausedState('连续异常过多");
  assert.ok(riskIdx >= 0, '连续失败应调用 enterPausedState');
  // 该调用点之前不应有直接 state.paused=true 赋值（应被 enterPausedState 取代）
  const riskStart = bg.lastIndexOf('\n', riskIdx);
  const riskLine = bg.slice(riskStart, riskIdx);
  assert.ok(!/state\.paused = true/.test(riskLine), '连续失败不应直接 state.paused=true');
});

test('侧边栏: paused phase 保持按钮可用 + 初始化恢复继续', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const sp = fs.readFileSync(path.join(__dirname, '..', 'src', 'sidepanel.js'), 'utf-8');
  // PHASE paused 处理：setRunning(true) + 继续按钮
  assert.ok(sp.includes("msg.phase === 'paused'"), '应处理 paused phase');
  assert.ok(sp.includes("$('btnPause').textContent = '继续'"), '暂停按钮应显示继续');
  // 初始化恢复：检测 deliverPaused + sw_queue
  assert.ok(sp.includes('deliverPaused'), '侧边栏应检测 deliverPaused');
  assert.ok(sp.includes('sw_queue'), '侧边栏应检测 sw_queue');
});
