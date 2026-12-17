const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const policy = require(path.join(__dirname, '..', 'src', 'platform-response-policy.js'));

test('平台明确状态使用不同运行语义', () => {
  assert.equal(policy.classify({ success: true }).type, policy.TYPES.SUCCESS);
  assert.equal(policy.classify({ message: '您今天已与120位BOSS沟通' }).type, policy.TYPES.DAILY_CONTACT_LIMIT);
  assert.equal(policy.classify({ message: '请完成安全验证' }).type, policy.TYPES.VERIFICATION_REQUIRED);
  assert.equal(policy.classify({ message: '登录已失效，请重新登录' }).type, policy.TYPES.AUTH_EXPIRED);
  assert.equal(policy.classify({ message: '已经沟通过，请勿重复沟通' }).type, policy.TYPES.ALREADY_CONTACTED);
  assert.equal(policy.classify({ httpStatus: 429 }).type, policy.TYPES.RATE_LIMIT_COOLDOWN);
  assert.equal(policy.classify({ message: '职位已关闭' }).type, policy.TYPES.RECRUITER_UNAVAILABLE);
});

test('达到每日上限停止今日计划而不是重试或算成功', () => {
  const result = policy.classify({ success: true, message: '今日沟通人数已达上限' });
  assert.equal(result.status, 'blocked');
  assert.equal(result.stopToday, true);
  assert.equal(result.retryable, false);
  assert.match(result.userMessage, /今日平台沟通名额/);
});

test('不确定或协议变化不会自动回退造成重复投递', () => {
  assert.equal(policy.classify({ invalidJson: true }).type, policy.TYPES.CONTRACT_CHANGED);
  assert.equal(policy.classify({ message: '未知错误' }).type, policy.TYPES.UNKNOWN_FAILURE);
  assert.equal(policy.allowsDomFallback(policy.classify({ message: '未知错误' })), false);
});
