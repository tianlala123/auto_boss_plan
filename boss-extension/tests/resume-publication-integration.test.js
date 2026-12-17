const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'src', 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src', 'sidepanel.html'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'src', 'desktop-bridge.js'), 'utf8');

test('desktop publication sync is retired while shared download integrity remains', () => {
  assert.doesNotMatch(background, /syncPublishedResume|resume-publications\/current|SYNC_PUBLISHED_RESUME/);
  assert.match(background, /ResumePublication\.getCachedPackage/);
  assert.match(bridge, /X-Resume-Publication/);
});

test('directly imported resume text is primary and published text is compatibility fallback', () => {
  assert.match(background, /if \(!cfg\.resumeText && cfg\.publishedResumeText\) cfg\.resumeText = cfg\.publishedResumeText/);
  assert.match(background, /const published = await ResumePublication\.getCachedPackage\(\)/);
  assert.match(background, /if \(published\) return executePublishedResumeSend/);
  assert.match(background, /return executeApprovedResumeSend\(event\)/);
});

test('desktop offline does not block a cached resume request', () => {
  const catchBlock = background.split("log('反馈事件暂未同步到桌面端', 'warn');", 2)[1].slice(0, 400);
  assert.match(catchBlock, /executeConfiguredResumeSend\(payload\)/);
  assert.match(background, /publishedResumeSendReceipts/);
  assert.match(background, /ResumeAttachment\.shouldRecordSent\(result\.evidence\)/);
});

test('side panel replaces PDF package import with direct MD/TXT resume text', () => {
  for (const id of ['resumeContentBadge', 'resumeTextInput', 'importResumeTextBtn', 'resumeTextFileInput']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /\.md,\.txt,text\/markdown,text\/plain/);
  assert.match(sidepanel, /请选择 \.md 或 \.txt 文件/);
  assert.match(sidepanel, /if \(text !== lastSavedResumeText\) patch\.resumeAnalysis = ''/);
  assert.doesNotMatch(html + sidepanel, /importPublishedResumeFiles|ResumePublication\.importOfflinePackage/);
});
