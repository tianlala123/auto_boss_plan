const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', 'src');
const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'sidepanel.css'), 'utf8');
const source = fs.readFileSync(path.join(root, 'sidepanel.js'), 'utf8');
const overlay = fs.readFileSync(path.join(root, 'overlay-host.js'), 'utf8');

function loadWorkspaceApi() {
  const startMarker = '// workspace-tabs:start';
  const endMarker = '// workspace-tabs:end';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, '生产代码必须保留 workspace tab helper 区块');

  const paneIds = ['taskPane', 'reviewPane', 'runDetailsCard', 'assistantPane', 'filtersPane', 'aiPane', 'logsPane'];
  const panes = Object.fromEntries(paneIds.map(id => [id, {
    id,
    hidden: id !== 'taskPane',
    classList: { toggle() {} },
  }]));
  const tabs = paneIds.map(id => {
    const attributes = {
      'aria-disabled': id === 'reviewPane' ? 'true' : 'false',
      'aria-selected': id === 'taskPane' ? 'true' : 'false',
    };
    return {
      dataset: { workspaceTab: id },
      tabIndex: id === 'taskPane' ? 0 : -1,
      classList: { toggle() {} },
      getAttribute: name => attributes[name],
      setAttribute: (name, value) => { attributes[name] = value; },
      focus() {},
    };
  });
  const writes = [];
  const document = {
    body: { dataset: {} },
    querySelector(selector) {
      const match = selector.match(/data-workspace-tab="([^"]+)"/);
      return match ? tabs.find(tab => tab.dataset.workspaceTab === match[1]) : null;
    },
    querySelectorAll: selector => selector === '[data-workspace-tab]' ? tabs : [],
  };
  const sandbox = {
    document,
    chrome: { storage: { local: { get: async () => ({}), set: value => writes.push(value) } } },
    WORKSPACE_VIEW_KEY: 'sidePanelWorkspaceView',
    WORKSPACE_PANES: paneIds,
    $: id => panes[id],
  };
  vm.runInNewContext(source.slice(start + startMarker.length, end) + '\n;globalThis.workspaceApi = { resolveWorkspaceView, setWorkspaceView };', sandbox);
  return { api: sandbox.workspaceApi, panes, tabs, writes, document };
}

test('横向导航映射七个独立工作区且默认只显示岗位任务', () => {
  assert.match(html, /id="workspaceTabs"[^>]+role="tablist"/);
  assert.match(html, /class="workspace-pane is-active" id="taskPane"/);
  for (const id of ['reviewPane', 'runDetailsCard', 'assistantPane', 'filtersPane', 'aiPane', 'logsPane']) {
    assert.match(html, new RegExp(`class="(?:card )?workspace-pane" id="${id}"[^>]+hidden`));
  }
});

test('切换标签只激活目标工作区并持久化选择', () => {
  const state = loadWorkspaceApi();
  const selected = state.api.setWorkspaceView('aiPane');
  assert.equal(selected, 'aiPane');
  assert.equal(state.panes.aiPane.hidden, false);
  assert.equal(state.panes.taskPane.hidden, true);
  assert.equal(state.document.body.dataset.workspaceView, 'aiPane');
  assert.equal(state.writes[0].sidePanelWorkspaceView, 'aiPane');
});

test('没有审核队列时不能进入空白审核工作区', () => {
  const state = loadWorkspaceApi();
  assert.equal(state.api.setWorkspaceView('reviewPane'), 'taskPane');
  assert.equal(state.panes.taskPane.hidden, false);
  assert.equal(state.panes.reviewPane.hidden, true);
});

test('宽浮层、运行条状态与操作分组和响应式单列使用明确结构', () => {
  assert.match(overlay, /width: min\(1120px, calc\(100vw - 24px\)\)/);
  assert.match(css, /\.runtime-top \{ display: flex;/);
  assert.match(css, /\.quick-apply-card[\s\S]*grid-template-columns:/);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*\.quick-apply-card \{ grid-template-columns: minmax\(0, 1fr\)/);
});

test('results view leaves stage empty and returning restores the selected pane',()=>{
  const state=loadWorkspaceApi();
  state.api.setWorkspaceView('runDetailsCard');
  for (const [id,pane] of Object.entries(state.panes)) assert.equal(pane.hidden,id!=='runDetailsCard');
  assert.match(css,/\.workspace-stage:not\(:has\(> \.workspace-pane:not\(\[hidden\]\)\)\)\s*\{ display: none;/);
  state.api.setWorkspaceView('taskPane');
  assert.equal(state.panes.taskPane.hidden,false);
  assert.equal(state.panes.runDetailsCard.hidden,true);
});
