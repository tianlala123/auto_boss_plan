const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'src');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const source = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');

function loadCompactStateApi(storedCompact = false) {
  const end = source.indexOf('// config-ui-helpers:start');
  assert.ok(end > 0, '紧凑状态函数区块必须位于侧栏初始化之前');
  const classes = new Set();
  const attributes = {};
  const nodes = {
    panelCompactToggle: {
      title: '',
      setAttribute(name, value) { attributes[name] = value; },
    },
    panelCompactLabel: { textContent: '' },
  };
  const writes = [];
  const scrolls = [];
  const sandbox = {
    document: {
      getElementById: id => nodes[id],
      body: {
        classList: {
          toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
        },
      },
    },
    window: {
      matchMedia: () => ({ matches: false }),
      scrollTo: options => scrolls.push(options),
    },
    chrome: {
      storage: {
        local: {
          get: async () => ({ sidePanelCompact: storedCompact }),
          set: value => writes.push(value),
        },
      },
    },
    requestAnimationFrame: callback => callback(),
  };
  vm.runInNewContext(source.slice(0, end) + '\n;globalThis.compactApi = { setPanelCompact, loadPanelCompactState };', sandbox);
  return { api: sandbox.compactApi, classes, attributes, nodes, writes, scrolls };
}

test('侧栏提供持久化收起与展开控制', () => {
  assert.match(html, /id="panelCompactToggle"[^>]+aria-expanded="true"[^>]+aria-controls="panelWorkspace"/);
  assert.match(html, /id="panelCompactLabel">收起</);
  assert.match(source, /const PANEL_COMPACT_KEY = 'sidePanelCompact'/);
  assert.match(source, /function setPanelCompact\(compact/);
  assert.match(source, /chrome\.storage\.local\.set\(\{ \[PANEL_COMPACT_KEY\]: next \}\)/);
  assert.match(source, /function loadPanelCompactState/);
  assert.match(source, /loadPanelCompactState\(\)/);
});

test('收起与展开真实更新 DOM、文案和持久状态', async () => {
  const state = loadCompactStateApi();
  state.api.setPanelCompact(true);
  assert.equal(state.classes.has('panel-compact'), true);
  assert.equal(state.attributes['aria-expanded'], 'false');
  assert.equal(state.nodes.panelCompactLabel.textContent, '展开');
  assert.equal(state.writes[0].sidePanelCompact, true);
  assert.equal(state.scrolls[0].top, 0);

  state.api.setPanelCompact(false);
  assert.equal(state.classes.has('panel-compact'), false);
  assert.equal(state.attributes['aria-expanded'], 'true');
  assert.equal(state.nodes.panelCompactLabel.textContent, '收起');
  assert.equal(state.writes[1].sidePanelCompact, false);

  const restored = loadCompactStateApi(true);
  await restored.api.loadPanelCompactState();
  assert.equal(restored.classes.has('panel-compact'), true);
  assert.equal(restored.writes.length, 0, '恢复状态不应重复写入存储');
  assert.equal(restored.scrolls.length, 0, '恢复状态不应强制跳到顶部');
});

test('收起状态隐藏次要设置但保留运行区和岗位审核主动作', () => {
  for (const id of ['quickApplyCard', 'autoReplyCard', 'searchFilterCard', 'aiServiceCard', 'runtimeLogCard']) {
    assert.match(css, new RegExp(`body\\.panel-compact #[^\\n]*${id}|body\\.panel-compact #${id}`));
  }
  const compactRule = css.slice(css.indexOf('body.panel-compact #quickApplyCard'), css.indexOf('body.panel-compact .runtime-console'));
  assert.doesNotMatch(compactRule, /#runtimeCard|#reviewCard/);
  assert.match(html, /id="reviewCard"[\s\S]*id="btnDeliver">投递选中岗位/);
});

test('待审核阶段自动定位关键动作，配置修复会先展开侧栏', () => {
  assert.match(source, /function focusReviewCard\(\)[\s\S]*reviewCard\.scrollIntoView/);
  assert.match(source, /function showReviewList[\s\S]*renderReviewList\(\);[\s\S]*focusReviewCard\(\)/);
  assert.match(source, /function focusConfigurationTarget\(targetId\) \{[\s\S]*setPanelCompact\(false\)/);
});

test('折叠动画遵循减少动态效果偏好', () => {
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*panel-compact-chevron/);
});
