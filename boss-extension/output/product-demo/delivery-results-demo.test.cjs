// 离线 DOM 替身只验证展示事件和数据，不模拟浏览器排版或验收。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const directory = __dirname;
function load() {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.events = {}; this.isConnected = true; this.text = ''; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children.forEach(child => { child.isConnected = false; }); this.children = children; this.text = ''; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(type, handler) { this.events[type] = handler; }
    dispatch(type) { if (!(type === 'click' && this.disabled)) this.events[type]?.(); }
    focus() { this.focused = true; }
  }
  const html = fs.readFileSync(path.join(directory, 'delivery-results-demo.html'), 'utf8');
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], new Element('div')]));
  nodes.scenario.value = 'normal';
  const document = {
    getElementById: id => nodes[id], createElement: tag => new Element(tag),
    createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
    querySelector: selector => nodes.categories.children.find(node => node.dataset.category === selector.match(/"(.*?)"/)[1]),
  };
  const context = vm.createContext({ document });
  for (const file of ['../../src/delivery-ui-state.js', '../../src/run-funnel.js', 'delivery-results-demo.js'])
    vm.runInContext(fs.readFileSync(path.join(directory, file), 'utf8'), context, { filename: file });
  const select = key => nodes.categories.children.find(node => node.dataset.category === key).dispatch('click');
  return { nodes, select };
}
function descendants(node, tag) { return node.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...descendants(child, tag)]); }
test('默认成功；六类数量来自真实分类函数，分页范围与列表一致', () => {
  const { nodes, select } = load();
  assert.equal(nodes.total.textContent, '25 条岗位记录');
  assert.deepEqual(nodes.categories.children.map(node => node.textContent), ['成功7', '筛选排除13', '跳过2', '失败0', '待确认1', '未完成2']);
  assert.equal(nodes.categories.children[0].attributes['aria-pressed'], 'true');
  assert.equal(nodes.list.children.length, 5);
  nodes.next.dispatch('click'); assert.equal(nodes.list.children.length, 2);
  assert.equal(nodes.range.textContent, '显示 6–7 / 7 个');
  select('filtered'); nodes.next.dispatch('click'); nodes.next.dispatch('click');
  assert.equal(nodes.range.textContent, '显示 11–13 / 13 个'); assert.equal(nodes.list.children.length, 3);
  assert.equal(nodes.next.disabled, true);
  select('succeeded'); assert.equal(nodes.page.textContent, '第 2 / 2 页');
  select('filtered'); assert.equal(nodes.page.textContent, '第 3 / 3 页');
});
test('零数分类可点击有空态；场景变化保留当前选择', () => {
  const { nodes, select } = load(); select('failed');
  assert.match(nodes.list.textContent, /本轮没有失败记录/);
  assert.equal(nodes.previous.disabled, true); assert.equal(nodes.next.disabled, true);
  nodes.scenario.value = 'failure'; nodes.scenario.dispatch('change');
  assert.equal(nodes.categoryHeading.textContent, '失败 · 1 个');
  assert.equal(nodes.total.textContent, '26 条岗位记录');
  assert.match(nodes.list.textContent, /明确提示消息发送失败/);
});
test('单详情合并正文和有效步骤；无额外信息不造详情入口', () => {
  const { nodes, select } = load();
  const details = descendants(nodes.list.children[0], 'details'); assert.equal(details.length, 1);
  assert.match(details[0].textContent, /已发送招呼语/); assert.match(details[0].textContent, /确认目标会话：已确认/);
  assert.doesNotMatch(details[0].textContent, /无需执行/);
  details[0].open = true; details[0].dispatch('toggle');
  select('filtered'); assert.equal(descendants(nodes.list, 'details').length, 0);
  assert.match(nodes.list.textContent, /薪资不符合要求：岗位月薪/);
  select('pending'); assert.equal(descendants(nodes.list, 'details').length, 0);
  select('succeeded'); assert.equal(descendants(nodes.list.children[0], 'details')[0].open, true);
});
test('历史跳过保留旧原因；待确认与未完成保持独立语义', () => {
  const { nodes, select } = load(); select('skipped');
  assert.match(nodes.list.textContent, /历史适配判断/); assert.match(nodes.list.textContent, /不代表已证实存在必要条件冲突/);
  select('uncertain'); assert.match(nodes.list.textContent, /不能将其计为成功或明确失败/);
  assert.match(nodes.list.textContent, /发送招呼语：需要核对/);
  select('pending'); assert.match(nodes.list.textContent, /停止任务时尚未轮到/);
});
test('窄屏三列两行规则、选中实底白字及仅本地只读依赖存在（静态检查）', () => {
  const css = fs.readFileSync(path.join(directory, 'delivery-results-demo.css'), 'utf8');
  const js = fs.readFileSync(path.join(directory, 'delivery-results-demo.js'), 'utf8');
  assert.match(css, /@media\(max-width:650px\).*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/s);
  assert.match(css, /aria-pressed=true\]:active\{color:#fff;background:var\(--accent\)/);
  assert.match(css, /overflow-wrap:anywhere/);
  assert.doesNotMatch(js, /(?:fetch|sendMessage|setItem)\s*\(/);
});
