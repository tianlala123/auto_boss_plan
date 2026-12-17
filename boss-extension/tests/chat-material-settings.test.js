const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

function harness() {
  let current = { conversationId: 'A', conversationStable: true, companyName: '公司A', positionName: '岗位A' };
  let adapter;
  const sent = [];
  const nodes = { chatMaterialSettings: { open: true, addEventListener() {} }, assistantPane: { hidden: false }, chatMaterialContext: {}, chatMaterialHost: {}, chatMaterialTitle: {} };
  const c = vm.createContext({
    $: id => nodes[id], hasExtensionRuntime: () => true, document: { hidden: false }, setInterval() {},
    chrome: {
      tabs: { query: async () => [{ id: 7, url: 'https://www.zhipin.com/web/geek/chat' }], sendMessage: async () => structuredClone(current) },
      runtime: { sendMessage: async msg => { sent.push(msg); return { ok: true }; } },
    },
    ChatAssistantPanel: { mount: (_, value) => { adapter = value; return { refresh: async () => {} }; } },
  });
  const source = read('sidepanel.js');
  vm.runInContext(source.slice(source.indexOf('// Material tools share')), c);
  return { c, sent, nodes, adapter: () => adapter, switch: value => { current = value; } };
}

test('settings reuses conversation operations and rejects stale material binding after switching', async () => {
  const h = harness();
  await h.c.refreshChatMaterialSettings();
  assert.equal(h.adapter().settings, true);
  assert.equal(h.nodes.chatMaterialContext.textContent, '公司A / 岗位A');
  await h.adapter().request({ type: 'CHAT_ASSISTANT', action: 'bind', conversationId: 'A', resumeId: 'extension' });
  assert.equal(h.sent.length, 1);
  h.switch({ conversationId: 'B', conversationStable: true });
  await assert.rejects(h.adapter().request({ type: 'CHAT_ASSISTANT', action: 'bind', conversationId: 'A' }), /会话已切换/);
  assert.equal(h.sent.length, 1);
});

test('settings does not forward operations when the active conversation cannot be identified', async () => {
  const h = harness();
  await h.c.refreshChatMaterialSettings();
  h.switch({ conversationId: 'unknown', conversationStable: false });
  await assert.rejects(h.adapter().request({ type: 'CHAT_ASSISTANT', action: 'supplement', conversationId: 'A' }), /会话已切换/);
  assert.equal(h.sent.length, 0);
});

test('content context request only reads context and does not trigger a reply', () => {
  const source = read('content-chat.js');
  const start = source.indexOf("    if (msg.type === 'CHAT_ASSISTANT' && msg.action === 'context')");
  const end = source.indexOf("    if (msg.type === 'VERIFY_DELIVERY_TARGET')", start);
  let response;
  const run = vm.runInNewContext('(function(msg,sendResponse){' + source.slice(start, end) + '})', {
    assistantContext: () => ({ conversationId: 'A', conversationStable: true }),
  });
  run({ type: 'CHAT_ASSISTANT', action: 'context' }, value => { response = value; });
  assert.equal(response.conversationId, 'A');
});


test('material settings are visible only for a stable conversation without an expand step', async () => {
  const h = harness();
  h.nodes.chatMaterialSettings.open = false;
  h.switch({ conversationStable: false });
  await h.c.refreshChatMaterialSettings();
  assert.equal(h.nodes.chatMaterialHost.hidden, true);
  assert.equal(h.adapter(), undefined);
  h.switch({ conversationStable: true, conversationId: 'B' });
  await h.c.refreshChatMaterialSettings();
  assert.equal(h.nodes.chatMaterialHost.hidden, false);
  assert.equal(h.nodes.chatMaterialTitle.hidden, false);
  h.switch({ conversationStable: false });
  await h.c.refreshChatMaterialSettings();
  assert.equal(h.nodes.chatMaterialHost.hidden, true);
  h.c.hasExtensionRuntime = () => false;
  await h.c.refreshChatMaterialSettings();
  assert.match(h.nodes.chatMaterialContext.textContent, /页面预览/);
});
