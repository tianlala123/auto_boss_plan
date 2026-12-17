const test = require('node:test');
const assert = require('node:assert/strict');
const Schedule = require('../src/extension-schedule.js');

function baseSchedule(overrides = {}) {
  return {
    schemaVersion: 1,
    scheduleId: 'schedule-a',
    enabled: true,
    mode: 'deliver',
    groups: [
      { id: 'a', keyword: 'AI解决方案', city: '深圳', quota: 40, enabled: true },
      { id: 'b', keyword: '售前顾问', city: '深圳', quota: 40, enabled: true },
      { id: 'c', keyword: '产品经理', city: '深圳', quota: 40, enabled: true },
    ],
    windows: ['09:00-11:30', '14:00-17:30'],
    days: [1, 2, 3, 4, 5],
    dailyLimit: 120,
    jitterMinutes: 0,
    ...overrides,
  };
}

test('多岗位组配额合计不得超过每日总上限', () => {
  const result = Schedule.validateSchedule(baseSchedule({ dailyLimit: 100 }));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /配额合计 120.*每日总上限 100/);
});

test('配置必须有岗位组、合法窗口和执行日', () => {
  const result = Schedule.validateSchedule(baseSchedule({ groups: [], windows: ['25:00-26:00'], days: [] }));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /目标岗位/);
  assert.match(result.errors.join('\n'), /时间段/);
  assert.match(result.errors.join('\n'), /执行日/);
});

test('稳定随机偏移在同一 slot 跨 SW 重载保持一致', () => {
  const first = Schedule.stableJitterMinutes('schedule-a', '2026-08-26', 540, 5);
  const second = Schedule.stableJitterMinutes('schedule-a', '2026-08-26', 540, 5);
  assert.equal(first, second);
  assert.ok(first >= 0 && first <= 5);
});

test('到点启动并生成稳定 slotKey', () => {
  const decision = Schedule.evaluateSchedule(baseSchedule(), {}, new Date(2026, 7, 26, 9, 0), { trigger: 'alarm' });
  assert.equal(decision.action, 'start');
  assert.equal(decision.slot.slotKey, 'schedule-a:2026-08-26:09:00');
});

test('同一 slotKey 已使用时不会重复启动', () => {
  const runtime = { usedSlotKeys: ['schedule-a:2026-08-26:09:00'] };
  const decision = Schedule.evaluateSchedule(baseSchedule(), runtime, new Date(2026, 7, 26, 9, 1), { trigger: 'alarm' });
  assert.equal(decision.action, 'wait');
  assert.equal(decision.nextSlot.slotKey, 'schedule-a:2026-08-26:14:00');
});

test('窗口结束暂停的保留队列在下个窗口恢复', () => {
  const runtime = { pendingQueue: true, pauseKind: 'window', usedSlotKeys: ['schedule-a:2026-08-26:09:00'] };
  const decision = Schedule.evaluateSchedule(baseSchedule(), runtime, new Date(2026, 7, 26, 14, 0), { trigger: 'alarm' });
  assert.equal(decision.action, 'resume');
  assert.equal(decision.slot.slotKey, 'schedule-a:2026-08-26:14:00');
});

test('平台当日名额用完后保留队列并在下一执行日恢复', () => {
  const schedule = baseSchedule();
  const runtime = {
    stoppedLocalDate: '2026-08-28',
    status: 'stopped_today',
    pendingQueue: true,
    pauseKind: 'platform_limit',
    usedSlotKeys: [],
  };
  const result = Schedule.evaluateSchedule(schedule, runtime, new Date(2026, 7, 31, 9, 0), { trigger: 'alarm' });
  assert.equal(result.action, 'resume');
});

test('浏览器在时间段内启动时加入当前窗口', () => {
  const decision = Schedule.evaluateSchedule(baseSchedule(), {}, new Date(2026, 7, 26, 9, 30), { trigger: 'startup' });
  assert.equal(decision.action, 'start');
  assert.equal(decision.slot.slotKey, 'schedule-a:2026-08-26:09:00');
});

test('alarm 晚到超过两分钟但窗口仍有效时不会跳过', () => {
  const decision = Schedule.evaluateSchedule(baseSchedule(), {}, new Date(2026, 7, 26, 9, 3, 1), { trigger: 'alarm' });
  assert.equal(decision.action, 'start');
  assert.equal(decision.slot.slotKey, 'schedule-a:2026-08-26:09:00');
});

test('计划在窗口开始后保存时会安排当前有效窗口', () => {
  const next = Schedule.findNextSlot(baseSchedule(), {}, new Date(2026, 7, 26, 9, 30), { includeActiveWindow: true });
  assert.equal(next.slotKey, 'schedule-a:2026-08-26:09:00');
});

test('用户停止今日计划后当天不再启动', () => {
  const decision = Schedule.evaluateSchedule(
    baseSchedule(),
    { stoppedLocalDate: '2026-08-26' },
    new Date(2026, 7, 26, 14, 0),
    { trigger: 'alarm' },
  );
  assert.equal(decision.action, 'stopped_today');
  assert.equal(decision.nextSlot.localDate, '2026-08-27');
});

test('非窗口阻塞不会被计划自动恢复', () => {
  const decision = Schedule.evaluateSchedule(
    baseSchedule(),
    { pendingQueue: true, pauseKind: 'risk', status: 'blocked', blocker: '验证码' },
    new Date(2026, 7, 26, 14, 0),
    { trigger: 'alarm' },
  );
  assert.equal(decision.action, 'blocked');
  assert.equal(decision.reason, '验证码');
});

test('岗位组成功数达到配额后不再尝试该组', () => {
  const runtime = { groupProgress: Schedule.initialGroupProgress(baseSchedule().groups) };
  runtime.groupProgress.a.succeeded = 40;
  assert.equal(Schedule.canAttemptGroup(runtime, 'a'), false);
  assert.equal(Schedule.canAttemptGroup(runtime, 'b'), true);
});
