const test = require('node:test');
const assert = require('node:assert/strict');

const {
  assertApiSuccess,
  escapeHtml,
  extractProxyText,
  decodeDispositionFilename,
} = require('../src/desktop-bridge.js');

test('extractProxyText unwraps Flask and OpenAI envelopes', () => {
  const envelope = {
    success: true,
    data: { choices: [{ message: { content: 'hello' } }] },
  };

  assert.equal(extractProxyText(envelope), 'hello');
});

test('assertApiSuccess rejects a failed API envelope', () => {
  assert.throws(
    () => assertApiSuccess({ success: false, error: 'denied' }),
    /denied/,
  );
});

test('escapeHtml neutralizes job text markup', () => {
  assert.equal(
    escapeHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;',
  );
});

test('download filename parser supports UTF-8 and quoted disposition', () => {
  assert.equal(decodeDispositionFilename("attachment; filename*=UTF-8''%E7%AE%80%E5%8E%86.pdf"), '简历.pdf');
  assert.equal(decodeDispositionFilename('attachment; filename="resume.pdf"'), 'resume.pdf');
});
