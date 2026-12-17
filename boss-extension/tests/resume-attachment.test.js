const test = require('node:test');
const assert = require('node:assert/strict');

const ResumeAttachment = require('../src/resume-attachment.js');

function pdfBytes() {
  return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
}

test('validates authorized PDF metadata and magic bytes', () => {
  const bytes = pdfBytes();
  const result = ResumeAttachment.validateDownloadedPdf({
    schemaVersion: 1, authorizationId: 'rsa-1', filename: '岗位定制.pdf', mimeType: 'application/pdf',
    byteSize: bytes.length, sha256: 'abc', status: 'authorized',
  }, { bytes, mimeType: 'application/pdf', byteSize: bytes.length, sha256: 'abc' });
  assert.equal(result.ok, true);
});

test('rejects MIME, size, hash, file header and reused-state mismatches', () => {
  const result = ResumeAttachment.validateDownloadedPdf({
    schemaVersion: 999, authorizationId: 'rsa-1', filename: 'resume.txt', mimeType: 'text/plain',
    byteSize: 99, sha256: 'expected', status: 'downloaded',
  }, { bytes: new Uint8Array([1, 2]), mimeType: 'text/plain', byteSize: 2, sha256: 'actual' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length >= 5);
});

test('only attachment-card evidence is send success', () => {
  assert.equal(ResumeAttachment.shouldRecordSent({ verified: true, method: 'attachment-card-visible' }), true);
  assert.equal(ResumeAttachment.shouldRecordSent({ verified: true, method: 'input-changed' }), false);
  assert.equal(ResumeAttachment.canAttempt('authorized'), true);
  assert.equal(ResumeAttachment.canAttempt('blocked'), false);
});

test('protocol mismatch and expired ISO authorization fail closed', () => {
  assert.equal(ResumeAttachment.canAttempt({ schemaVersion: 2, status: 'authorized', expiresAt: '2099-01-01T00:00:00Z' }), false);
  assert.equal(ResumeAttachment.canAttempt({ schemaVersion: 1, status: 'authorized', expiresAt: '2020-01-01T00:00:00Z' }, Date.parse('2026-08-24T00:00:00Z')), false);
  assert.equal(ResumeAttachment.canAttempt({ schemaVersion: 1, status: 'authorized', expiresAt: '2099-01-01T00:00:00Z' }, Date.parse('2026-08-24T00:00:00Z')), true);
});
