const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'src');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');

function loadStatusResolver() {
  const startMarker = '// schedule-runtime-ui:start';
  const endMarker = '// schedule-runtime-ui:end';
  const start = sidepanel.indexOf(startMarker);
  const end = sidepanel.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, '生产代码必须保留定时计划状态 helper 区块');
  const sandbox = {};
  vm.runInNewContext(
    sidepanel.slice(start + startMarker.length, end)
      + '\n;globalThis.scheduleStatusApi = { resolveScheduleBlockerKind, resolveScheduleRuntimePresentation };',
    sandbox,
  );
  return sandbox.scheduleStatusApi;
}

const resolver = loadStatusResolver();
const schedule = {
  enabled: true,
  mode: 'deliver',
  groups: [{ id: 'g1', keyword: 'AI解决方案', quota: 20, enabled: true }],
};
const formatTime = () => '今天 14:03';

test('运行区持续展示定时计划状态而不是要求用户查看日志', () => {
  for (const id of [
    'scheduleRuntimeStrip', 'scheduleRuntimeTitle', 'scheduleRuntimeDetail', 'scheduleRuntimeAction',
    'scheduleStartToast', 'scheduleStartToastTitle', 'scheduleStartToastDetail',
  ]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(css, /\.schedule-runtime-strip/);
  assert.match(css, /\.panel-toast\.is-visible/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

test('已启用与已开始使用不同的用户状态', () => {
  const waiting = resolver.resolveScheduleRuntimePresentation({
    schedule,
    runtime: { status: 'idle' },
    validation: { ok: true, errors: [] },
    nextSlot: { scheduledAt: '2026-09-02T06:03:00.000Z' },
  }, formatTime);
  assert.equal(waiting.title, '定时计划已启用，尚未开始');
  assert.match(waiting.detail, /下一次运行：今天 14:03/);

  const collecting = resolver.resolveScheduleRuntimePresentation({
    schedule,
    runtime: { status: 'collecting' },
    validation: { ok: true, errors: [] },
  }, formatTime);
  assert.equal(collecting.title, '定时计划已开始 · 正在收集岗位');
  assert.equal(collecting.state, 'running');
});

test('等待审核、阻塞、今日停止和完成均提供明确下一步', () => {
  const review = resolver.resolveScheduleRuntimePresentation({ schedule, runtime: { status: 'review' }, validation: { ok: true } }, formatTime);
  assert.equal(review.title, '定时计划正在等待你确认');
  assert.equal(review.actionTarget, 'review');

  const blocked = resolver.resolveScheduleRuntimePresentation({
    schedule,
    runtime: { status: 'blocked', blocker: '请先打开并登录 BOSS 直聘页面' },
    validation: { ok: true },
  }, formatTime);
  assert.equal(blocked.title, '定时计划未能开始');
  assert.match(blocked.detail, /登录 BOSS/);

  const stopped = resolver.resolveScheduleRuntimePresentation({ schedule, runtime: { status: 'stopped_today' }, validation: { ok: true } }, formatTime);
  assert.equal(stopped.title, '今日定时计划已停止');

  const completed = resolver.resolveScheduleRuntimePresentation({ schedule, runtime: { status: 'completed' }, validation: { ok: true } }, formatTime);
  assert.equal(completed.title, '本轮定时任务已完成');
});

test('发送结果无法确认属于安全暂停而不是配置缺失', () => {
  const blocker = '当前结果无法确认，已停止以避免重复投递';
  assert.equal(resolver.resolveScheduleBlockerKind(blocker), 'uncertain');
  const uncertain = resolver.resolveScheduleRuntimePresentation({
    schedule,
    runtime: { status: 'blocked', blocker },
    validation: { ok: true },
  }, formatTime);
  assert.equal(uncertain.state, 'error');
  assert.equal(uncertain.title, '定时计划已安全暂停');
  assert.match(uncertain.detail, /BOSS 最近沟通/);
  assert.equal(uncertain.actionTarget, 'runtime');
  assert.match(sidepanel, /请确认上一岗位是否已投递/);
  assert.match(background, /结果\.\{0,8\}无法确认\|避免重复投递/);
});

test('真正触发时发送页面提醒，停止文案明确限定为本轮任务', () => {
  assert.match(background, /type: 'DELIVERY_SCHEDULE_STARTED'/);
  assert.match(sidepanel, /msg\.type === 'DELIVERY_SCHEDULE_STARTED'/);
  assert.match(sidepanel, /showScheduleStartToast\(/);
  assert.match(sidepanel, /本轮已停止/);
  assert.match(background, /本轮任务已停止；已保存的定时计划不受影响/);
});
