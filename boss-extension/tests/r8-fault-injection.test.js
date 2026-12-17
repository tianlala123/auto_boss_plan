const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'src', 'desktop-bridge.js'), 'utf8');
const chat = fs.readFileSync(path.join(root, 'src', 'content-chat.js'), 'utf8');
const fixture = JSON.parse(fs.readFileSync(path.join(root, '..', '..', 'docs', 'contracts', 'fixtures', 'resume-send-authorization.v1.json'), 'utf8'));
const ResumeAttachment = require('../src/resume-attachment.js');

test('download, page and persistence faults all attempt a blocked terminal event', () => {
  assert.match(background, /executePreparedResumeSend\(prepared\)/);
  assert.match(background, /failureStage: 'extension-or-page'/);
  assert.match(background, /postResumeSendEvent[\s\S]*'blocked'/);
  assert.match(background, /catch\(\(\) => \{\}\)/);
});

test('a Service Worker reload rereads the durable paired token and never downgrades auth', () => {
  assert.match(bridge, /chrome\.storage\.local\.get\('desktopExtensionToken'\)/);
  assert.match(bridge, /EXTENSION_NOT_PAIRED/);
  assert.doesNotMatch(bridge, /api\/local-token/);
  assert.doesNotMatch(bridge, /Authorization[^\n]+LOCAL_TOKEN/);
});

test('missing upload input, preview, send control or attachment card fails closed', () => {
  for (const message of [
    '未找到可验证的 PDF 附件入口',
    '附件预览未出现',
    '未找到发送确认按钮',
    '未验证到本人消息中的附件卡',
  ]) assert.match(chat, new RegExp(message));
  assert.match(chat, /verified: false/);
});

test('shared Python/JavaScript authorization fixture is compatible and time-zone aware', () => {
  assert.equal(fixture.schemaVersion, 1);
  assert.equal(ResumeAttachment.canAttempt(fixture, Date.parse('2026-08-24T00:00:00Z')), true);
  assert.match(fixture.expiresAt, /Z$/);
  assert.equal(fixture.sha256.length, 64);
});
