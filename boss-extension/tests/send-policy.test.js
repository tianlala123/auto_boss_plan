// send-policy.js 单元测试 — Node 内建测试
const { test } = require('node:test');
const assert = require('node:assert');
const { parseWindows, parseWindowsDetailed, evaluateWindow, getNextWindow, combineDelay } = require('../src/send-policy.js');

// ── parseWindows ──
test('parseWindows: 解析合法窗口', () => {
  const windows = parseWindows(['09:00-12:00', '14:00-18:00']);
  assert.deepEqual(windows, [
    { start: 9 * 60, end: 12 * 60 },
    { start: 14 * 60, end: 18 * 60 },
  ]);
});

test('parseWindows: 忽略非法行，保留合法行', () => {
  const windows = parseWindows(['09:00-12:00', 'invalid', '14:00-18:00']);
  assert.equal(windows.length, 2);
});

test('parseWindows: 跨午夜窗口被拒绝（start >= end）', () => {
  const windows = parseWindows(['22:00-02:00']);
  assert.equal(windows.length, 0);
});

test('parseWindows: 重叠区间合并', () => {
  const windows = parseWindows(['09:00-12:00', '11:00-14:00']);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].start, 9 * 60);
  assert.equal(windows[0].end, 14 * 60);
});

test('parseWindows: 空输入返回空数组', () => {
  assert.deepEqual(parseWindows(null), []);
  assert.deepEqual(parseWindows([]), []);
});

// ── evaluateWindow ──
test('evaluateWindow: 窗口前/开始/中间/结束/窗口后', () => {
  const windows = [{ start: 9 * 60, end: 12 * 60 }];
  const at = (h, m) => { const d = new Date(2026, 7, 10, h, m); return d; };
  assert.equal(evaluateWindow(at(8, 59), windows), false, '窗口前');
  assert.equal(evaluateWindow(at(9, 0), windows), true, '开始时刻包含');
  assert.equal(evaluateWindow(at(10, 30), windows), true, '中间');
  assert.equal(evaluateWindow(at(11, 59), windows), true, '结束前');
  assert.equal(evaluateWindow(at(12, 0), windows), false, '结束时刻不包含');
  assert.equal(evaluateWindow(at(13, 0), windows), false, '窗口后');
});

test('evaluateWindow: 无窗口返回 false', () => {
  assert.equal(evaluateWindow(new Date(), []), false);
});

// ── getNextWindow ──
test('getNextWindow: 返回下一个未结束的窗口', () => {
  const windows = [
    { start: 9 * 60, end: 12 * 60 },
    { start: 14 * 60, end: 18 * 60 },
  ];
  const at = (h, m) => new Date(2026, 7, 10, h, m);
  // 13:00 → 下一个是 14:00 窗口
  assert.equal(getNextWindow(at(13, 0), windows).start, 14 * 60);
  // 10:00 → 当前窗口
  assert.equal(getNextWindow(at(10, 0), windows).start, 9 * 60);
});

test('getNextWindow: 全部窗口已过返回 null', () => {
  const windows = [{ start: 9 * 60, end: 12 * 60 }];
  const at = (h, m) => new Date(2026, 7, 10, h, m);
  assert.equal(getNextWindow(at(15, 0), windows), null);
});

// ── parseWindows 范围校验（评审修复 F1）──
test('parseWindows: 拒绝小时越界 25:00', () => {
  const windows = parseWindows(['25:00-26:00']);
  assert.equal(windows.length, 0);
});

test('parseWindows: 拒绝分钟越界 09:99', () => {
  const windows = parseWindows(['09:99-12:00']);
  assert.equal(windows.length, 0);
});

test('parseWindows: 拒绝 24:00 作为结束', () => {
  const windows = parseWindows(['09:00-24:00']);
  assert.equal(windows.length, 0);
});

test('parseWindows: 合法边界 23:59 接受', () => {
  const windows = parseWindows(['23:00-23:59']);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].end, 23 * 60 + 59);
});

// ── parseWindowsDetailed（区分空/非法，评审修复 F2）──
test('parseWindowsDetailed: 空配置 empty=true', () => {
  const d = parseWindowsDetailed(undefined);
  assert.equal(d.empty, true);
  assert.deepEqual(d.valid, []);
  assert.deepEqual(d.invalid, []);
});

test('parseWindowsDetailed: 非空但全部非法 → valid 空 + invalid 非空 + empty=false', () => {
  const d = parseWindowsDetailed(['invalid', '25:00-26:00', '09:99-10:00']);
  assert.equal(d.empty, false);
  assert.deepEqual(d.valid, []);
  assert.equal(d.invalid.length, 3);
});

test('parseWindowsDetailed: 部分合法部分非法 → 保留合法 + 记录非法', () => {
  const d = parseWindowsDetailed(['09:00-12:00', 'xx', '14:00-18:00']);
  assert.equal(d.empty, false);
  assert.equal(d.valid.length, 2);
  assert.equal(d.invalid.length, 1);
});

test('parseWindowsDetailed: 空数组视为 empty', () => {
  const d = parseWindowsDetailed([]);
  assert.equal(d.empty, true);
});

// ── combineDelay ──
test('combineDelay: 取较大值', () => {
  assert.equal(combineDelay(3500, 6000), 6000);
  assert.equal(combineDelay(3500, 1000), 3500);
});

test('combineDelay: 无效值按 0 处理', () => {
  assert.equal(combineDelay(3500, NaN), 3500);
  assert.equal(combineDelay(null, 2000), 2000);
  assert.equal(combineDelay(0, 0), 0);
});
