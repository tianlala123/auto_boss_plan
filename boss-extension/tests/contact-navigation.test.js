const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
const bg = read('background.js'), search = read('content-search.js'), chat = read('content-chat.js');
const DeliveryTransport = require('../src/delivery-transport.js');
function part(source, start, end) { const i = source.indexOf(start); assert.ok(i >= 0); return source.slice(i, source.indexOf(end, i)); }

test('only actual visible same-origin chat links/iframe sources qualify; no constructed route or detail title', () => {
  const location = { href: 'https://www.zhipin.com/job_detail/a.html', origin: 'https://www.zhipin.com' };
  const node = (url, tagName = 'A', visible = true) => ({ tagName, getClientRects: () => visible ? [{}] : [], getAttribute: () => url });
  let nodes = [node('https://evil.test/web/geek/chat'), node('javascript:alert(1)'), node('/web/geek/chat?x=hidden', 'A', false)];
  const readLink = vm.runInNewContext(part(search, '  function readChatPageLink(', '  // ── zp_stoken') + '\nreadChatPageLink', {
    URL, location, DeliveryTransport, document: { querySelectorAll: () => nodes },
  });
  assert.equal(readLink(), '');
  nodes.push(node('/web/geek/chat?from=actual', 'IFRAME'));
  assert.equal(readLink(), 'https://www.zhipin.com/web/geek/chat?from=actual');
});

function navigationHarness(link = '') {
  let now = 0;
  const state = { paused: false, aborted: false }, updates = [];
  const current = { url: 'https://www.zhipin.com/job_detail/a.html', status: 'complete' };
  const c = { URL, state, DeliveryTransport, Date: { now: () => now },
    sleep: async ms => { now += ms; }, sendToTab: async () => ({ url: link }),
    chrome: { runtime: {}, tabs: { get: (_, cb) => cb(current), update: async (_, patch) => { updates.push(patch.url); current.url = patch.url; } } },
  };
  const wait = vm.runInNewContext(part(bg, 'async function waitForChatNavigation', 'async function ensureTab') + '\nwaitForChatNavigation', c);
  return { c, state, current, updates, wait, elapsed: () => now };
}

test('contact navigation uses a read actual URL once and waits for complete; rejects external or invented results', async () => {
  const h = navigationHarness('https://www.zhipin.com/web/geek/chat?from=actual');
  assert.equal(await h.wait(1, 10000), 'https://www.zhipin.com/web/geek/chat?from=actual');
  assert.equal(h.updates.length, 1);
  const bad = navigationHarness('https://evil.test/web/geek/chat');
  assert.equal(await bad.wait(1, 1000), ''); assert.equal(bad.updates.length, 0);
});

test('stop or pause ends navigation wait on the next 250ms check, without navigation or claiming success', async () => {
  for (const kind of ['aborted', 'paused']) {
    const h = navigationHarness(); h.c.sleep = async () => { h.state[kind] = true; };
    assert.equal(await h.wait(1, 10000), ''); assert.equal(h.updates.length, 0);
    const delayed = navigationHarness('https://www.zhipin.com/web/geek/chat');
    delayed.c.sendToTab = async () => { delayed.state[kind] = true; return { url: 'https://www.zhipin.com/web/geek/chat' }; };
    assert.equal(await delayed.wait(1, 10000), ''); assert.equal(delayed.updates.length, 0);
  }
});

test('search cancellation before any contact click reports explicitly unattempted; late cancellation does not erase an attempted click', async () => {
  for (const beforeClick of [true, false]) {
    let now = 0, clicks = 0;
    const button = { textContent: '立即沟通' };
    const c = { contactWaitCancelled: false, Date: { now: () => now }, DeliveryTransport,
      window: { location: { href: 'https://www.zhipin.com/job_detail/a.html' } },
      SELECTORS: { jobs: { immediateChatBtn: '.chat' } }, document: { querySelector: () => beforeClick ? null : button, querySelectorAll: () => [] },
      sleep: async ms => { now += ms; c.contactWaitCancelled = true; }, readChatPageLink: () => '',
      credibleClick: async () => { clicks++; return true; },
    };
    const go = vm.runInNewContext(part(search, '  async function goChat', '  function extractPlatformToken') + '\ngoChat', c);
    const result = DeliveryTransport.unifiedResult(await go({ id: 'a' }), 'dom');
    assert.equal(result.status, 'uncertain'); assert.equal(result.navigated, false);
    assert.equal(clicks, beforeClick ? 0 : 1);
    assert.equal(result.contactAttempted === false, beforeClick);
  }
});

test('target verification cancellation stops candidate clicks within the 100ms candidate wait', async () => {
  let now = 0, clicks = 0;
  const c = { deliveryTargetCancelVersion: 0, normalizeExpectedTarget: x => x, evaluateTargetMatch: () => ({ verified: false }),
    conversationItemScore: () => 30, SELECTORS: { chat: { userList: '.users' } }, Date: { now: () => now },
    document: { querySelectorAll: () => [{ click: () => clicks++ }, { click: () => clicks++ }] },
    sleep: async ms => { now += ms; c.deliveryTargetCancelVersion++; },
  };
  const verify = vm.runInNewContext(part(chat, '  async function selectAndVerifyTarget', '  function normalizedMessageText') + '\nselectAndVerifyTarget', c);
  const result = await verify({ jobId: 'a' });
  assert.equal(result.cancelled, true); assert.equal(result.success, false); assert.equal(clicks, 1); assert.equal(now, 100);
});

test('target mismatch retains attempted-contact checkpoint and never reaches greeting/resume/images', async () => {
  const marked = [], sent = [];
  const c = { state: {}, verifyDeliveryTarget: async (_, checkpoint) => ({ checkpoint, result: { success: false } }),
    markDeliveryStep: async (cp, step, status) => { marked.push([step, status]); cp.steps[step].status = status; return cp; },
    sendToTab: async (_, msg) => sent.push(msg.type),
  };
  const run = vm.runInNewContext(part(bg, 'async function runVerifiedDeliverySteps', 'async function recordDeliveryCompletionOnce') + '\nrunVerifiedDeliverySteps', c);
  const result = await run(1, { expectedTarget: {}, steps: { contact: { status: 'started' } } }, {}, 'hello', {});
  assert.equal(result.uncertain, true); assert.deepEqual(marked, [['contact', 'uncertain']]); assert.equal(sent.length, 0);
  assert.match(bg, /const recoveringContact = \['confirmed', 'started', 'uncertain'\]/);
});

test('verified target confirms contact once and uses the original ordered sending steps', async () => {
  const events = [], state = {};
  const c = { state, verifyDeliveryTarget: async (_, checkpoint) => { events.push('target'); return { checkpoint, result: { success: true } }; },
    markDeliveryStep: async (cp, step, status) => { events.push(step + ':' + status); cp.steps[step].status = status; return cp; },
    sendToTab: async (_, msg) => { events.push(msg.type); return { success: true }; },
  };
  const run = vm.runInNewContext(part(bg, 'async function runVerifiedDeliverySteps', 'async function recordDeliveryCompletionOnce') + '\nrunVerifiedDeliverySteps', c);
  const steps = Object.fromEntries(['contact', 'greeting', 'resume', 'images'].map(name => [name, { status: name === 'contact' ? 'started' : 'pending' }]));
  const result = await run(1, { expectedTarget: {}, steps }, {}, 'hello', { imageResumes: [] });
  assert.equal(result.success, true);
  assert.deepEqual(events.filter(x => x.startsWith('SEND_')), ['SEND_GREETING_STEP', 'SEND_RESUME_STEP', 'SEND_IMAGES_STEP']);
  assert.ok(events.indexOf('contact:confirmed') > events.indexOf('target'));
});

test('production stop sends cancellation to the active contact/target tab, and a stopped attempt retains its checkpoint', () => {
  assert.match(bg, /\['pause', 'stop'\].includes\(normalized\)[\s\S]*?type: 'CANCEL_CONTACT_WAIT'/);
  assert.match(bg, /contactResult\?\.contactAttempted === false\) checkpoint = await markDeliveryStep\(checkpoint, 'contact', 'pending'/);
  assert.match(bg, /const observedContactUrl = await waitForChatNavigation[\s\S]*?if \(state.paused \|\| state.aborted\) break;/);
  assert.doesNotMatch(bg, /markDeliveryStep\(checkpoint, 'contact', 'failed', \{ observedUrl:/);
});

test('ESTABLISH_CONTACT route preserves explicitly unattempted cancellation through the transport result', async () => {
  const establish = vm.runInNewContext(part(search, '  async function establishContact(job, options)', '  chrome.runtime.onMessage.addListener') + '\nestablishContact', {
    DeliveryTransport, establishContactDirect: () => { throw new Error('must not use direct contact'); },
    goChat: async () => ({ status: 'uncertain', contactAttempted: false, navigated: false, userMessage: '点击前已停止' }),
  });
  const result = await establish({ id: 'a' }, { directContactVerified: false });
  assert.equal(result.contactAttempted, false); assert.equal(result.status, 'uncertain'); assert.equal(result.transport, 'dom');
  assert.equal(DeliveryTransport.unifiedResult(undefined).contactAttempted, undefined, '失联不得冒充从未点击');
});

test('contact/target recovery panel, MAIN script re-injection, delivery progress reset, and diagnostic method are wired', () => {
  const sidepanel = read('sidepanel.js');
  assert.match(sidepanel, /const sendWasAttempted = receipt && \['contact', 'target', 'greeting', 'resume', 'images'\]\.includes\(receipt\.activeStep\);/);
  assert.match(bg, /if \(file === 'src\/content-chat\.js'\)[\s\S]*?world:\s*'MAIN'[\s\S]*?src\/chat-identity-main\.js/);
  assert.match(bg, /const total = state\.queue\.length;\s*if \(total > 0\) progress\(state\.queueIndex, total, '投递'\);/);
  assert.match(bg, /联系已尝试，目标会话尚未确认\$\{detail\}；不会重复建立联系/);
});

test('skipUncertainContactTarget switch defaults on, respects explicit false, and only auto-skips pre-send contact/target unknown failures with circuit breaker', () => {
  const html = read('sidepanel.html');
  const sidepanel = read('sidepanel.js');
  const latestBg = read('background.js');
  const PlatformResponsePolicy = require('../src/platform-response-policy.js');
  const fn = vm.runInNewContext(
    part(latestBg, 'function canAutoSkipUncertainContactTarget', 'async function listOpenChatTabIds') + '\ncanAutoSkipUncertainContactTarget',
    { PlatformResponsePolicy },
  );
  const contactUncertainCp = { steps: { contact: { status: 'uncertain' }, target: { status: 'pending' }, greeting: { status: 'pending' } } };
  const unknown = PlatformResponsePolicy.classify({ message: '已点击沟通，但尚未确认目标聊天页' });
  assert.equal(fn({}, contactUncertainCp, unknown), true);
  assert.equal(fn({ skipUncertainContactTarget: false }, contactUncertainCp, unknown), false);
  assert.equal(fn({ skipUncertainContactTarget: true }, contactUncertainCp, unknown), true);
  assert.equal(fn({ skipUncertainContactTarget: true }, { steps: { contact: { status: 'confirmed' }, target: { status: 'failed' } } }, unknown), true);

  for (const blockingMsg of ['请完成安全验证', '登录已失效', '操作频繁', '今日沟通上限已满']) {
    const classified = PlatformResponsePolicy.classify({ message: blockingMsg });
    assert.equal(fn({ skipUncertainContactTarget: true }, contactUncertainCp, classified), false, blockingMsg);
  }
  const contractChanged = PlatformResponsePolicy.classify({ invalidJson: true });
  assert.equal(fn({ skipUncertainContactTarget: true }, contactUncertainCp, contractChanged), false);

  for (const stepName of ['greeting', 'resume', 'images']) {
    for (const status of ['started', 'uncertain', 'confirmed']) {
      const cp = { steps: { contact: { status: 'uncertain' }, [stepName]: { status } } };
      assert.equal(fn({ skipUncertainContactTarget: true }, cp, unknown), false, `${stepName}:${status}`);
    }
  }

  assert.match(html, /<input type="checkbox" id="skipUncertainContactTarget" checked>/);
  assert.match(sidepanel, /'skipUncertainContactTarget'/);
  assert.match(sidepanel, /\$\('skipUncertainContactTarget'\)\.checked = data\.skipUncertainContactTarget !== false/);
  assert.match(sidepanel, /skipUncertainContactTarget: \$\('skipUncertainContactTarget'\)\.checked/);
  assert.match(latestBg, /'skipUncertainContactTarget'/);
  assert.match(latestBg, /MAX_CONSECUTIVE_UNCERTAIN_CONTACT_SKIPS = 5/);
  assert.match(latestBg, /skipUncertainContactTargetDefaultOnV1/);
  assert.match(latestBg, /findNewlyOpenedChatTab/);
});

test('goChat detects closed-job, daily-limit, verification modals and reports modal hints without false navigation', async () => {
  const makeDialog = text => ({ offsetParent: {}, innerText: text, textContent: text });
  for (const [modalText, expectedStatus, expectedCode, expectedStopToday, expectedPause] of [
    ['该职位已关闭招聘', 'skipped', 'recruiter_unavailable', false, false],
    ['今日沟通人数已达上限，明日再来', 'failed', 'daily_contact_limit', true, false],
    ['请完成安全验证后继续', 'uncertain', 'verification_required', false, true],
  ]) {
    let now = 0;
    const btn = { textContent: '立即沟通', offsetParent: {} };
    const c = {
      contactWaitCancelled: false, Date: { now: () => now }, DeliveryTransport,
      window: { location: { href: 'https://www.zhipin.com/job_detail/a.html', pathname: '/job_detail/a.html' } },
      SELECTORS: { jobs: { immediateChatBtn: '.chat' } },
      document: {
        querySelector: () => btn,
        querySelectorAll: sel => sel.includes('dialog') ? [makeDialog(modalText)] : [],
      },
      sleep: async ms => { now += ms; }, readChatPageLink: () => '',
      credibleClick: async () => true,
    };
    const go = vm.runInNewContext(part(search, '  async function goChat', '  function extractPlatformToken') + '\ngoChat', c);
    const result = DeliveryTransport.unifiedResult(await go({ id: 'a' }), 'dom');
    assert.equal(result.status, expectedStatus, modalText);
    assert.equal(result.reasonCode, expectedCode, modalText);
    assert.equal(result.stopToday, expectedStopToday, modalText);
    assert.equal(result.pause, expectedPause, modalText);
  }
});
