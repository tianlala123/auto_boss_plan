const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const transport = require(path.join(root, 'src', 'delivery-transport.js'));

test('平台标识缺失或直连未验证时自动使用现有页面流程', async () => {
  let domCalls = 0;
  const result = await transport.routeContact({ id: 'job' }, {
    enableDirect: true,
    direct: async () => ({ success: true }),
    dom: async () => { domCalls++; return { success: true, navigated: true }; },
  });
  assert.equal(domCalls, 1);
  assert.equal(result.transport, 'dom');
  assert.equal(result.navigated, true);
});

test('只有技术性不可用才回退 DOM，业务阻塞与不确定结果不重放', async () => {
  let domCalls = 0;
  const base = { id: 'job', securityId: 'sec', lid: 'lid' };
  const blocked = await transport.routeContact(base, {
    enableDirect: true,
    direct: async () => ({ status: 'blocked', type: 'daily_contact_limit', stopToday: true }),
    dom: async () => { domCalls++; return { success: true }; },
  });
  assert.equal(blocked.reasonCode, 'daily_contact_limit');
  assert.equal(blocked.stopToday, true);
  assert.equal(domCalls, 0);

  const fallback = await transport.routeContact(base, {
    enableDirect: true,
    direct: async () => ({ status: 'failed', reasonCode: 'transport_unavailable' }),
    dom: async () => { domCalls++; return { success: true }; },
  });
  assert.equal(fallback.transport, 'dom');
  assert.equal(domCalls, 1);
});

test('网络结果不确定时不自动点击页面造成重复联系', async () => {
  let domCalls = 0;
  const result = await transport.routeContact({ id: 'job', securityId: 'sec', lid: 'lid' }, {
    enableDirect: true,
    direct: async () => { throw new Error('timeout'); },
    dom: async () => { domCalls++; return { success: true }; },
  });
  assert.equal(result.status, 'uncertain');
  assert.equal(result.pause, true);
  assert.equal(domCalls, 0);
});

test('搜索页回执因导航丢失时，以已进入聊天页作为建立联系证据', () => {
  const recovered = transport.reconcileContactResult(
    { success: false, error: 'The message port closed before a response was received.' },
    'https://www.zhipin.com/web/geek/chat?id=conversation-1',
  );
  assert.equal(recovered.status, 'success');
  assert.equal(recovered.contactEstablished, true);
  assert.equal(recovered.navigated, true);
  assert.equal(recovered.pause, false);

  const unresolved = transport.reconcileContactResult(
    { success: false, error: 'The message port closed before a response was received.' },
    'https://www.zhipin.com/web/geek/jobs?query=AI',
  );
  assert.equal(unresolved.status, 'failed');

  const explicitSkip = transport.reconcileContactResult(
    { status: 'skipped', reasonCode: 'already_contacted', userMessage: '该岗位已沟通' },
    'https://www.zhipin.com/web/geek/chat?id=conversation-1',
  );
  assert.equal(explicitSkip.status, 'skipped');
  assert.equal(explicitSkip.reasonCode, 'already_contacted');
});

test('生产默认继续使用兼容页面流程且不新增敏感扩展权限', () => {
  const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
  const content = fs.readFileSync(path.join(root, 'src', 'content-search.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.match(background, /PLATFORM_DIRECT_CONTACT_LIVE_VALIDATED = false/);
  assert.match(background, /type: 'ESTABLISH_CONTACT'/);
  assert.match(background, /waitForChatNavigation\(tab\.id, 10000\)/);
  assert.match(background, /DeliveryTransport\.reconcileContactResult\(contactResult, observedContactUrl\)/);
  assert.match(content, /async function credibleClick\(el, cancelled/);
  assert.match(content, /el\.dispatchEvent\(new PointerEvent\('pointerup', opts\)\);\s*if \(cancelled\(\)\) return false;\s*el\.click\(\)/);
  assert.doesNotMatch(content, /dispatchEvent\(new MouseEvent\('click'/);
  assert.match(content, /await credibleClick\(btn,/);
  assert.match(content, /await credibleClick\(go,/);
  assert.match(content, /friend\/add\.json/);
  assert.equal(manifest.permissions.includes('cookies'), false);
  assert.equal(manifest.permissions.includes('webRequest'), false);
});

test('手动补注入必须复用 manifest 完整依赖链，避免岗位页缺少投递模块', () => {
  const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const searchBundle = manifest.content_scripts
    .find(entry => Array.isArray(entry.js) && entry.js.includes('src/content-search.js'))
    .js;
  const chatBundle = manifest.content_scripts
    .find(entry => Array.isArray(entry.js) && entry.js.includes('src/content-chat.js'))
    .js;

  assert.ok(searchBundle.includes('src/delivery-transport.js'));
  assert.ok(searchBundle.indexOf('src/delivery-transport.js') < searchBundle.indexOf('src/content-search.js'));
  assert.ok(chatBundle.includes('src/resume-attachment.js'));
  assert.ok(chatBundle.indexOf('src/resume-attachment.js') < chatBundle.indexOf('src/content-chat.js'));
  assert.match(background, /chrome\.runtime\.getManifest\(\)\.content_scripts/);
  assert.match(background, /item\.js\.includes\(file\)/);
  assert.match(background, /const files = resolveContentScriptBundle\(file\)/);
  assert.match(background, /const missingFiles = files\.filter\(script => !readiness\[CONTENT_SCRIPT_READY_KEY\[script\]\]\)/);
  assert.match(background, /files: missingFiles/);
  assert.match(background, /const unresolved = files\.filter\(script => !verified\[CONTENT_SCRIPT_READY_KEY\[script\]\]\)/);
  assert.doesNotMatch(background, /files: \['src\/selectors\.js', file\]/);
  assert.match(background, /内容脚本注入失败/);
});
