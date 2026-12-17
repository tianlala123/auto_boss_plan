const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const overlay = fs.readFileSync(path.join(root, 'src', 'overlay-host.js'), 'utf8');
const background = fs.readFileSync(path.join(root, 'src', 'background.js'), 'utf8');
const sidepanel = fs.readFileSync(path.join(root, 'src', 'sidepanel.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src', 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src', 'sidepanel.css'), 'utf8');

function loadStateHelpers() {
  const startMarker = '// OVERLAY_STATE_HELPERS_START';
  const endMarker = '// OVERLAY_STATE_HELPERS_END';
  const start = overlay.indexOf(startMarker);
  const end = overlay.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, '浮层状态函数标记必须存在');
  const context = {};
  vm.runInNewContext(overlay.slice(start + startMarker.length, end), context);
  return context;
}

test('扩展主入口改为全站网页浮层', () => {
  assert.equal(manifest.side_panel, undefined);
  assert.equal(manifest.permissions.includes('sidePanel'), false);
  const shellScript = manifest.content_scripts.find(item => item.js.includes('src/overlay-host.js'));
  assert.ok(shellScript);
  assert.deepEqual(shellScript.matches, ['*://*.zhipin.com/*', '*://zhipin.com/*']);
  assert.equal(shellScript.run_at, 'document_start');
  assert.ok(manifest.web_accessible_resources.some(item => item.resources.includes('src/sidepanel.html')));
});

test('浮层提供展开、折叠和关闭三态', () => {
  const { normalizeOverlayState, resolveOverlayActionState } = loadStateHelpers();
  assert.equal(normalizeOverlayState('collapsed'), 'collapsed');
  assert.equal(normalizeOverlayState('unknown'), 'open');
  assert.equal(resolveOverlayActionState('open'), 'closed');
  assert.equal(resolveOverlayActionState('collapsed'), 'open');
  assert.equal(resolveOverlayActionState('closed'), 'open');
});

test('浮层隔离样式并复用现有侧栏页面', () => {
  assert.match(overlay, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.match(overlay, /src\/sidepanel\.html\?embedded=1/);
  assert.match(overlay, /prefers-reduced-motion: reduce/);
  assert.match(overlay, /aria-label', '关闭助手浮层'/);
  assert.match(html, /embedded-mode\.js/);
  assert.match(css, /\.is-overlay-embedded \.header \{ display: none; \}/);
  assert.match(sidepanel, /IS_OVERLAY_EMBEDDED \? false : compact === true/);
});

test('折叠态固定在浏览器右下角并缩窄为启动条', () => {
  const collapsedPanel = overlay.match(/\.shell\[data-state="collapsed"\] \.panel \{([\s\S]*?)\n    \}/)?.[1] || '';
  assert.match(collapsedPanel, /top: auto/);
  assert.match(collapsedPanel, /right: var\(--boss-space-4\)/);
  assert.match(collapsedPanel, /bottom: var\(--boss-space-4\)/);
  assert.match(collapsedPanel, /width: min\(300px, calc\(100vw - 32px\)\)/);
  assert.match(collapsedPanel, /min-width: 0/);
  assert.match(overlay, /\.shell\[data-state="collapsed"\] \.identity span \{ display: none; \}/);
});

test('工具栏按钮切换浮层，不再调用原生 sidePanel', () => {
  assert.doesNotMatch(background, /chrome\.sidePanel/);
  assert.match(background, /chrome\.action\.onClicked\.addListener/);
  assert.match(background, /TOGGLE_BOSS_OVERLAY/);
  assert.match(background, /OPEN_BOSS_OVERLAY/);
});

test('扩展重载后会淘汰旧浮层并验证新浮层已响应', () => {
  assert.match(overlay, /const staleHost = document\.getElementById\(HOST_ID\)/);
  assert.match(overlay, /data-boss-extension-stale/);
  assert.match(overlay, /staleHost\.style\.setProperty\('display', 'none', 'important'\)/);
  assert.doesNotMatch(overlay, /if \(document\.getElementById\(HOST_ID\)\) return/);
  assert.match(background, /网页浮层重新注入后未响应/);
});
