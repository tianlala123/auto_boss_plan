const test = require('node:test');
const assert = require('node:assert/strict');
const Checkpoint = require('../src/delivery-checkpoint.js');

const job = {
  id: 'job-1', encryptBossId: 'boss-1', hrName: '招聘者A',
  company: '公司A', name: '销售岗',
};

test('投递检查点保存目标身份和每个可产生副作用的步骤', () => {
  const checkpoint = Checkpoint.create(job, {
    greeting: '你好', useAutoSendResume: true, useAutoSendImageResume: false, imageCount: 0,
  }, 1000);
  assert.equal(checkpoint.jobKey, 'job-1');
  assert.deepEqual(checkpoint.expectedTarget, {
    jobId: 'job-1', recruiterId: 'boss-1', hrName: '招聘者A', companyName: '公司A', jobName: '销售岗',
  });
  assert.equal(checkpoint.steps.contact.status, 'pending');
  assert.equal(checkpoint.steps.greeting.status, 'pending');
  assert.equal(checkpoint.steps.resume.status, 'pending');
  assert.equal(checkpoint.steps.images.status, 'not_requested');
  assert.equal(checkpoint.steps.record.status, 'pending');
});

test('只有所有请求步骤确认后才完成，确认步骤不会退回待发送', () => {
  let checkpoint = Checkpoint.create(job, { greeting: '你好' }, 1000);
  checkpoint = Checkpoint.updateStep(checkpoint, 'contact', 'confirmed', { method: 'chat-url' }, 1100);
  checkpoint = Checkpoint.updateStep(checkpoint, 'target', 'confirmed', { method: 'job-id' }, 1200);
  checkpoint = Checkpoint.updateStep(checkpoint, 'greeting', 'confirmed', { method: 'message-text' }, 1300);
  assert.deepEqual(Checkpoint.nextStep(checkpoint), { name: 'record', status: 'pending' });
  checkpoint = Checkpoint.updateStep(checkpoint, 'record', 'confirmed', { method: 'atomic-local-ledger' }, 1400);
  assert.equal(Checkpoint.nextStep(checkpoint), null);
  assert.equal(checkpoint.completedAt, 1400);
  assert.equal(checkpoint.steps.greeting.confirmedAt, 1300);
});

test('已确认步骤不会被迟到错误或恢复事件降级', () => {
  let checkpoint = Checkpoint.create(job, { greeting: '你好' }, 1000);
  checkpoint = Checkpoint.updateStep(checkpoint, 'greeting', 'confirmed', { method: 'message-text' }, 1100);
  checkpoint = Checkpoint.updateStep(checkpoint, 'greeting', 'uncertain', null, 1200, '迟到的无回执');
  assert.equal(checkpoint.steps.greeting.status, 'confirmed');
  assert.equal(checkpoint.steps.greeting.confirmedAt, 1100);
  assert.equal(checkpoint.steps.greeting.error, '');
});

test('started 或 uncertain 步骤会成为恢复入口且不能当作成功', () => {
  let checkpoint = Checkpoint.create(job, { greeting: '你好' }, 1000);
  checkpoint = Checkpoint.updateStep(checkpoint, 'contact', 'confirmed', {}, 1100);
  checkpoint = Checkpoint.updateStep(checkpoint, 'target', 'confirmed', {}, 1200);
  checkpoint = Checkpoint.updateStep(checkpoint, 'greeting', 'started', {}, 1300);
  assert.deepEqual(Checkpoint.nextStep(checkpoint), { name: 'greeting', status: 'started' });
  checkpoint = Checkpoint.updateStep(checkpoint, 'greeting', 'uncertain', {}, 1400, '发送未确认');
  assert.deepEqual(Checkpoint.nextStep(checkpoint), { name: 'greeting', status: 'uncertain' });
  assert.equal(checkpoint.completedAt, 0);
});

test('只有投递中断且队列尚未完成时才要求 Worker 恢复暂停', () => {
  assert.equal(Checkpoint.shouldPauseForWorkerRecovery({ snapshotPhase: 'delivering', queueLength: 3, queueIndex: 1 }), true);
  assert.equal(Checkpoint.shouldPauseForWorkerRecovery({ snapshotPhase: 'idle', queueLength: 3, queueIndex: 1, activeStep: { step: 'greeting' } }), true);
  assert.equal(Checkpoint.shouldPauseForWorkerRecovery({ snapshotPhase: 'delivering', queueLength: 3, queueIndex: 1, deliverPaused: true }), false);
  assert.equal(Checkpoint.shouldPauseForWorkerRecovery({ snapshotPhase: 'delivering', queueLength: 3, queueIndex: 3 }), false);
});
