const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

globalThis.crypto = crypto.webcrypto;
const ResumePublication = require('../src/resume-publication.js');

const PDF = new TextEncoder().encode('%PDF-1.7\nfrozen');

async function validManifest(overrides = {}) {
  const manifest = {
    schemaVersion: 1,
    publicationId: 'rsp-0123456789abcdef0123456789abcdef',
    resumeId: 7,
    versionId: 9,
    versionNumber: 3,
    title: 'AI 解决方案简历',
    structuredContent: { name: '胡涛', skills: ['RAG', 'Agent'] },
    resumeText: '冻结简历正文',
    analysisText: '冻结分析',
    attachment: {
      fileName: 'AI 解决方案简历.pdf',
      mimeType: 'application/pdf',
      byteSize: PDF.length,
      sha256: crypto.createHash('sha256').update(PDF).digest('hex'),
    },
    publishedAt: '2026-08-26T12:00:00',
    ...overrides,
  };
  const payload = {
    analysisText: manifest.analysisText,
    resumeText: manifest.resumeText,
    structuredContent: manifest.structuredContent,
    title: manifest.title,
    versionId: manifest.versionId,
    versionNumber: manifest.versionNumber,
  };
  manifest.contentHash = `sha256:${crypto.createHash('sha256').update(ResumePublication.stableStringify(payload)).digest('hex')}`;
  return manifest;
}

test('accepts a valid frozen resume publication package', async () => {
  const checked = await ResumePublication.validatePackage(await validManifest(), PDF);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.errors, []);
});

test('rejects changed resume content even when PDF is intact', async () => {
  const manifest = await validManifest();
  manifest.resumeText = '被篡改的正文';
  const checked = await ResumePublication.validatePackage(manifest, PDF);
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.includes('简历内容哈希不一致'));
});

test('rejects corrupted PDF bytes and unsupported schema versions', async () => {
  const manifest = await validManifest({ schemaVersion: 2 });
  const checked = await ResumePublication.validatePackage(manifest, new TextEncoder().encode('not-a-pdf'));
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.includes('发布包协议版本不兼容'));
  assert.ok(checked.errors.includes('PDF 文件头无效'));
  assert.ok(checked.errors.includes('PDF 文件哈希与清单不一致'));
});

test('normalizes unsafe filenames without mutating frozen content fields', async () => {
  const manifest = await validManifest();
  manifest.attachment.fileName = '../投递:简历.pdf';
  const normalized = ResumePublication.normalizeManifest(manifest);
  assert.equal(normalized.attachment.fileName.includes('/'), false);
  assert.equal(normalized.resumeText, '冻结简历正文');
});
