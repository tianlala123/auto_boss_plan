const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const policy = require(path.join(root, 'src', 'realtime-message-policy.js'));

test('实时消息必须同时包含正文和稳定标识并限制长度', () => {
  assert.equal(policy.normalizeEnvelope({ source: 'socket', text: '你好' }).ok, false);
  const result = policy.normalizeEnvelope({ source: 'socket', messageId: 'm1', text: 'a'.repeat(3000) });
  assert.equal(result.ok, true);
  assert.equal(result.envelope.text.length, policy.MAX_TEXT_LENGTH);
});

test('Socket 与 DOM 消息可用同一消息键去重并匹配当前会话', () => {
  const envelope = { source: 'socket', messageId: 'm1', conversationId: 'c1', recruiterId: 'r1', text: '方便聊聊吗' };
  assert.equal(policy.messageKey(envelope), 'rt|m1');
  assert.equal(policy.matchesConversation(envelope, { id: 'c1', conversationId: 'c1', recruiterId: 'r1' }), true);
  assert.equal(policy.matchesConversation(envelope, { id: 'c2', conversationId: 'c2', recruiterId: 'r2' }), false);
});

test('主世界桥只读取 JSON 消息，不重写远程脚本也不发送消息', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'socket-bridge-main.js'), 'utf8');
  const manifest = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
  assert.match(source, /addEventListener\('message'/);
  assert.doesNotMatch(source, /new Function|eval\(|\.send\(/);
  assert.doesNotMatch(manifest, /socket-bridge-main\.js/, '真实消息捕获须在独立授权和契约验证后再激活');
});
