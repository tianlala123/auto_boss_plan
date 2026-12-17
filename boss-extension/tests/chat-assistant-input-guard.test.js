const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname, '../src/content-chat.js'), 'utf8');
const placeCode = src.slice(src.indexOf('  async function placeDraft('), src.indexOf('  async function sendResume('));
test('真实填入函数等待输入框时切换会话，不覆盖新会话', async () => {
  let id = 'A', resolve;
  const pending = new Promise(r => { resolve = r; });
  let touched = false;
  const input = { focus() { touched = true; } };
  const place = vm.runInNewContext(`${placeCode}; placeDraft`, { INPUT_SELS: [], waitVisible: () => pending, currentConversationId: () => id });
  const task = place('旧回复', 'A'); id = 'B'; resolve(input);
  const result = await task;
  assert.equal(result.ok, false); assert.equal(touched, false);
});
test('真实填入函数等待事实版本检查时变更素材，不触碰输入框', async () => {
  let touched = false;
  const place = vm.runInNewContext(`${placeCode}; placeDraft`, { INPUT_SELS: [], waitVisible: async () => ({ focus() { touched = true; } }), currentConversationId: () => 'A' });
  const result = await place('旧回复', 'A', async () => false);
  assert.equal(result.ok, false); assert.equal(touched, false);
});
test('真实发送守卫在异步检查返回后重新读取当前会话', async () => {
  const start = src.indexOf('        const guard = async () => {');
  const code = src.slice(start, src.indexOf('        const sendResult =', start));
  let active = { id: 'A', stable: true }, resolve;
  const pending = new Promise(r => { resolve = r; });
  const guard = vm.runInNewContext(`${code}; guard`, {
    readAutoReplyControl: () => pending, currentConversationMeta: () => active,
    currentAutoReplyMode: 'auto_routine', AutoReplyPolicy: { MODES: { AUTO_ROUTINE: 'auto_routine' } },
    meta: { id: 'A', stable: true }, response: { revision: 1 }, messageKey: 'm1',
    latestMessageKeyByConversation: new Map([['A', 'm1']]), conversationChangedAt: 0, Date,
  });
  const task = guard(); active = { id: 'B', stable: true }; resolve({ ok: true, paused: false, revision: 1 });
  assert.equal(await task, false);
});
