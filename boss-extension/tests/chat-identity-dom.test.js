const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const policy = require('../src/auto-reply-policy');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');

function harness() {
  let listener;
  const attrs = new Map();
  const parent = { __vue__: { source: { uid: 'A', encryptJobId: 'job-A', securityId: 'not-exported' } } };
  const node = {
    parentElement: parent, dataset: {}, querySelector: () => null,
    setAttribute: (key, value) => attrs.set(key, value),
    removeAttribute: key => attrs.delete(key),
    getAttribute: key => attrs.get(key) || null,
    dispatchEvent: () => { if (listener) listener({ target: node }); },
  };
  let selected = node;
  const document = {
    querySelector: selector => selector.includes('.friend-content.selected') ? selected : null,
    addEventListener: (name, fn) => { listener = fn; },
  };
  vm.runInNewContext(read('chat-identity-main.js'), { document });
  const context = vm.createContext({ document, URL, URLSearchParams, Event,
    location: { href: 'https://www.zhipin.com/web/geek/chat?lid=stale', pathname: '/web/geek/chat' },
    AutoReplyPolicy: policy, activeConversationNodeIds: new WeakMap(), activeConversationNodeSequence: 0,
    observedConversationId: '', conversationChangedAt: 0,
  });
  const code = read('content-chat.js');
  vm.runInContext(code.slice(code.indexOf('  function readStableNodeId'), code.indexOf('  function currentJobContext')), context);
  return { context, parent, attrs, node,
    dispatch: event => { if (listener) listener(event); },
    disable: () => { listener = null; }, select: value => { selected = value; } };
}

test('page identity: A/B/A on reused DOM reads fresh source, ignores stale URL and removes transient attributes', () => {
  const h = harness();
  const a = h.context.currentConversationMeta();
  assert.equal(a.id, 'A|job-A'); assert.equal(a.stable, true);
  h.parent.__vue__.source = { uid: 'B', encryptJobId: 'job-B' };
  assert.equal(h.context.currentConversationMeta().id, 'B|job-B');
  h.parent.__vue__.source = { uid: 'A', encryptJobId: 'job-A' };
  assert.equal(h.context.currentConversationMeta().id, a.id);
  assert.equal(h.attrs.size, 0);
});

test('missing source or page listener never reuses an old selected identity', () => {
  const h = harness();
  assert.equal(h.context.currentConversationMeta().stable, true);
  h.parent.__vue__.source = { uid: 'B' };
  assert.equal(h.context.currentConversationMeta().stable, false);
  h.attrs.set('data-boss-ext-chat-identity', JSON.stringify({ recruiterId: 'A', jobId: 'job-A' }));
  h.disable();
  assert.equal(h.context.currentConversationMeta().stable, false);
  assert.equal(h.attrs.size, 0);
});

test('page script is registered in MAIN world for the chat route', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
  const script = manifest.content_scripts.find(item => item.js.includes('src/chat-identity-main.js'));
  assert.equal(script.world, 'MAIN');
  assert.deepEqual(script.matches, ['*://*.zhipin.com/web/geek/chat*']);
});

test('context comes from selected source, not first contact or generic positionName', () => {
  const h = harness();
  h.parent.__vue__.source = { uid: 'A', encryptJobId: 'job-A', brandName: '公司A', jobName: '产品工程师', positionName: 'Java', name: '招聘者A' };
  const code = read('content-chat.js');
  h.context.findVisible = () => null;
  vm.runInContext(code.slice(code.indexOf('  function currentPositionName'), code.indexOf('  function readStableNodeId')), h.context);
  vm.runInContext(code.slice(code.indexOf('  function currentJobContext'), code.indexOf('  function normalizeIdentityText')), h.context);
  const meta = h.context.currentConversationMeta();
  assert.equal(h.context.currentPositionName(meta), '产品工程师');
  assert.equal(h.context.currentJobContext(meta).companyName, '公司A');
  assert.equal(h.context.currentJobContext(meta).contextIdentity, 'A|job-A');
  assert.equal(meta.hrName, '招聘者A');
  h.parent.__vue__.source = { uid: 'B', encryptJobId: 'job-B', brandName: '公司B', jobName: '岗位B' };
  assert.equal(h.context.currentPositionName(), '岗位B');
  assert.equal(h.context.currentJobContext().companyName, '公司B');
});

test('verified selected context repairs old label conflicts without removing conversation materials', () => {
  const A = require('../src/chat-assistant');
  const state = A.emptyState('A|job-A');
  state.context = { companyName: '列表中另一位招聘者', positionName: '旧岗位' };
  state.contextConflict = true;
  state.facts.push({ id: 'fact-1', text: '用户补充' });
  state.resume = { content: '用户简历' };
  state.draft = { reply: '旧草稿' };
  A.observe(state, { contextIdentity: 'A|job-A', companyName: '公司A', positionName: '产品工程师' });
  assert.equal(state.contextConflict, false);
  assert.equal(state.context.companyName, '公司A');
  assert.equal(state.facts.length, 1);
  assert.equal(state.resume.content, '用户简历');
  assert.equal(state.draft, null);
  A.observe(state, { contextIdentity: 'B|job-B', companyName: '其他公司', positionName: '其他岗位' });
  assert.equal(state.contextConflict, true);
});

test('chat-identity-main is idempotent and exports encryptBossId without securityId', () => {
  let addCount = 0;
  let listener;
  const attrs = new Map();
  const node = {
    parentElement: { __vue__: { source: { uid: 123456, encryptBossId: 'enc-boss-1~~', encryptJobId: 'job-1', securityId: 'secret' } } },
    setAttribute: (key, value) => attrs.set(key, value),
  };
  const document = {
    querySelector: () => node,
    addEventListener: (_name, fn) => { addCount++; listener = fn; },
  };
  const sandbox = { document };
  vm.runInNewContext(read('chat-identity-main.js'), sandbox);
  vm.runInNewContext(read('chat-identity-main.js'), sandbox);
  assert.equal(addCount, 1);
  listener({ target: node });
  const exported = JSON.parse(attrs.get('data-boss-ext-chat-identity'));
  assert.equal(exported.recruiterId, '123456');
  assert.equal(exported.encryptBossId, 'enc-boss-1~~');
  assert.equal(exported.jobId, 'job-1');
  assert.equal('securityId' in exported, false);
});

test('evaluateTargetMatch avoids cross-space uid vs encryptBossId false conflict and checks encryptBossId when present', () => {
  const code = read('content-chat.js');
  const context = vm.createContext({ location: { href: 'https://www.zhipin.com/web/geek/chat' } });
  vm.runInContext(code.slice(code.indexOf('  function normalizeIdentityText'), code.indexOf('  function conversationItemScore')), context);
  context.conversationIdentitySnapshot = () => ({});

  const jobMatch = context.evaluateTargetMatch(
    { jobId: 'job-1', recruiterId: 'enc-boss-1~~', companyName: '软帝联合', jobName: '测试工程师' },
    { jobId: 'job-1', recruiterId: '987654321', encryptBossId: '', companyName: '软帝联合', jobName: '测试工程师', activeText: '' },
  );
  assert.equal(jobMatch.verified, true);
  assert.equal(jobMatch.method, 'job-id');

  const encMatch = context.evaluateTargetMatch(
    { jobId: '', recruiterId: 'enc-boss-1~~', companyName: '软帝联合', jobName: '测试工程师' },
    { jobId: '', recruiterId: '987654321', encryptBossId: 'enc-boss-1~~', companyName: '', jobName: '', activeText: '' },
  );
  assert.equal(encMatch.verified, true);
  assert.equal(encMatch.method, 'recruiter-id');

  const encConflict = context.evaluateTargetMatch(
    { jobId: '', recruiterId: 'enc-boss-1~~', companyName: '软帝联合', jobName: '测试工程师' },
    { jobId: '', recruiterId: '987654321', encryptBossId: 'enc-boss-OTHER~~', companyName: '软帝联合', jobName: '测试工程师', activeText: '' },
  );
  assert.equal(encConflict.verified, false);
  assert.equal(encConflict.conflict, true);
  assert.equal(encConflict.method, 'recruiter-id-conflict');

  const fallbackText = context.evaluateTargetMatch(
    { jobId: '', recruiterId: 'enc-boss-1~~', companyName: '软帝联合', jobName: '测试工程师' },
    { jobId: '', recruiterId: '987654321', encryptBossId: '', companyName: '软帝联合', jobName: '测试工程师', activeText: '软帝联合 测试工程师' },
  );
  assert.equal(fallbackText.verified, true);
  assert.equal(fallbackText.method, 'identity-text-pair');
});

test('same recruiter with a different conversation jobId verifies instead of false job-id-conflict', () => {
  const code = read('content-chat.js');
  const context = vm.createContext({ location: { href: 'https://www.zhipin.com/web/geek/chat' } });
  vm.runInContext(code.slice(code.indexOf('  function normalizeIdentityText'), code.indexOf('  function conversationItemScore')), context);
  context.conversationIdentitySnapshot = () => ({});

  const sameRecruiterOtherJob = context.evaluateTargetMatch(
    { jobId: 'job-new', recruiterId: 'enc-boss-1~~', companyName: '盛势启创', jobName: '实验室 测试工程师', hrName: '王先生' },
    { jobId: 'job-old', recruiterId: '987654321', encryptBossId: 'enc-boss-1~~', companyName: '盛势启创', jobName: '测试工程师', activeText: '', hrName: '' },
  );
  assert.equal(sameRecruiterOtherJob.verified, true);
  assert.equal(sameRecruiterOtherJob.method, 'recruiter-id');
  assert.equal(sameRecruiterOtherJob.jobIdMismatch, true);

  const otherRecruiter = context.evaluateTargetMatch(
    { jobId: 'job-new', recruiterId: 'enc-boss-1~~', companyName: '盛势启创', jobName: '实验室 测试工程师' },
    { jobId: 'job-old', recruiterId: '987654321', encryptBossId: 'enc-boss-OTHER~~', companyName: '盛势启创', jobName: '测试工程师', activeText: '' },
  );
  assert.equal(otherRecruiter.verified, false);
  assert.equal(otherRecruiter.conflict, true);
  assert.equal(otherRecruiter.method, 'job-id-conflict');

  const noRecruiterProof = context.evaluateTargetMatch(
    { jobId: 'job-new', recruiterId: '', companyName: '盛势启创', jobName: '实验室 测试工程师' },
    { jobId: 'job-old', recruiterId: '', encryptBossId: '', companyName: '盛势启创', jobName: '测试工程师', activeText: '' },
  );
  assert.equal(noRecruiterProof.verified, false);
  assert.equal(noRecruiterProof.conflict, true);
  assert.equal(noRecruiterProof.method, 'job-id-conflict');

  const noRecruiterTextFallback = context.evaluateTargetMatch(
    { jobId: 'job-new', recruiterId: '', hrName: '王先生', companyName: '盛势启创', jobName: '实验室 测试工程师' },
    { jobId: 'job-old', recruiterId: '', encryptBossId: '', hrName: '王先生', companyName: '盛势启创', jobName: '测试工程师', activeText: '' },
  );
  assert.equal(noRecruiterTextFallback.verified, true);
  assert.equal(noRecruiterTextFallback.method, 'identity-text-pair');
  assert.equal(noRecruiterTextFallback.jobIdMismatch, true);
});

test('conversation list candidate selection can identify the recruiter from page Vue even when conversation jobId differs', () => {
  const h = harness();
  const code = read('content-chat.js');
  const context = h.context;
  context.Event = Event;
  vm.runInContext(code.slice(code.indexOf('  function readStableNodeId'), code.indexOf('  let deliveryTargetCancelVersion')), context);
  const attrs = new Map();
  const content = {
    parentElement: { __vue__: { source: { uid: 'A', encryptBossId: 'enc-boss-1~~', encryptJobId: 'job-old', brandName: '盛势启创', jobName: '测试工程师', name: '王先生' } } },
    textContent: '盛势启创 王先生',
    setAttribute: (key, value) => attrs.set(key, value),
    removeAttribute: key => attrs.delete(key),
    getAttribute: key => attrs.get(key) || null,
    dispatchEvent: event => { if (event.type === 'boss-ext-read-chat-identity') h.dispatch({ target: content, type: event.type }); },
    querySelector: () => null,
  };
  const item = { querySelector: selector => selector === '.friend-content' ? content : null, textContent: '盛势启创 王先生', getAttribute: () => null, dataset: {} };
  const score = context.conversationItemScore(item, { jobId: 'job-new', recruiterId: 'enc-boss-1~~', companyName: '盛势启创', jobName: '实验室 测试工程师', hrName: '王先生' });
  assert.ok(score >= 80, `expected recruiter identity to outrank jobId mismatch, got ${score}`);
  assert.equal(attrs.size, 0, 'transient identity attribute must be removed after reading');
});
