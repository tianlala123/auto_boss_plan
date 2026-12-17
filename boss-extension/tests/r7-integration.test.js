const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
const chat = fs.readFileSync(path.join(root, 'src', 'content-chat.js'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'src', 'desktop-bridge.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'src', 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src', 'sidepanel.html'), 'utf8');
const FeedbackEvents = require('../src/feedback-events.js');

test('resume request classification alone activates the approved attachment workflow', () => {
  const event = { eventType: FeedbackEvents.classify('麻烦发一份最新简历过来'), summary: '麻烦发一份最新简历过来' };
  assert.equal(event.eventType, 'materials');
  assert.equal(FeedbackEvents.isResumeRequest(event), true);
  assert.equal(FeedbackEvents.isResumeRequest({ eventType: 'materials', summary: '请发作品集' }), false);
  assert.match(background, /executeApprovedResumeSend/);
  assert.match(background, /postResumeSendEvent\(prepared\.authorizationId, 'sent'/);
});

test('extension never fetches the desktop local token and retains shared bridge without pairing UI', () => {
  assert.doesNotMatch(bridge, /api\/local-token/);
  assert.doesNotMatch(sidepanel, /api\/local-token/);
  assert.match(bridge, /desktopExtensionToken/);
  assert.doesNotMatch(html, /desktopPairingCode/);
});

test('PDF path validates conversation, preview and sent attachment card', () => {
  assert.match(chat, /currentConversationId\(\) !== meta\.conversationId/);
  assert.match(chat, /attachmentPreview/);
  assert.match(chat, /attachment-card-visible/);
  assert.match(chat, /DataTransfer/);
  assert.doesNotMatch(chat, /method: 'input-changed'/);
});
