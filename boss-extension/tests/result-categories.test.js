// 离线 DOM 替身只验证展示事件和数据，不模拟浏览器排版或验收。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const directory = path.join(__dirname, '../src');
function load() {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.events = {}; this.isConnected = true; this.text = ''; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.append(child); }
    querySelector(tag) { return descendants(this, tag)[0]; }
    querySelectorAll(selector) { return selector === 'details[data-job-id]' ? descendants(this, 'details').filter(node => node.dataset.jobId) : []; }
    replaceChildren(...children) { this.children.forEach(child => { child.isConnected = false; }); this.children = children; this.text = ''; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(type, handler) { this.events[type] = handler; }
    dispatch(type) { if (!(type === 'click' && this.disabled)) this.events[type]?.(); }
    focus() { this.focused = true; }
  }
  const html = fs.readFileSync(path.join(directory, 'sidepanel.html'), 'utf8');
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(match => [match[1], new Element('div')]));
  const keys = ['succeeded', 'filtered', 'skipped', 'failed', 'uncertain', 'pending'];
  for (const key of keys) nodes['runResultCategory_' + key].append(new Element('span'), new Element('b'));
  const document = {
    getElementById: id => nodes[id], createElement: tag => new Element(tag),
    createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
    querySelector: selector => nodes.categories.children.find(node => node.dataset.category === selector.match(/"(.*?)"/)[1]),
  };
  const context = vm.createContext({ renderClearRunViewAction() {}, document, $: id => nodes[id], latestRunOutcomes: [], latestDeliveryReceipts: [], runningUiState: false });
  for (const file of ['delivery-ui-state.js', 'run-funnel.js'])
    vm.runInContext(fs.readFileSync(path.join(directory, file), 'utf8'), context);
  const source = fs.readFileSync(path.join(directory, 'sidepanel.js'), 'utf8');
  vm.runInContext(source.slice(source.indexOf('const RUN_RESULT_CATEGORIES'), source.indexOf("$('retryFailedDeliveries').addEventListener")), context);
  const select = key => nodes['runResultCategory_' + key].dispatch('click');
  return { nodes, select, context };
}
function descendants(node, tag) { return node.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...descendants(child, tag)]); }

const outcomes = () => [
  ...Array.from({ length: 7 }, (_, index) => ({ jobId: 's' + index, jobName: '成功岗位' + index, status: 'succeeded', greeting: '您好，虚构招呼语' })),
  { jobId: 'f', jobName: '筛选岗位', status: 'filtered', reasonCode: 'salary_mismatch', reason: '薪资不符' },
  { jobId: 'k', jobName: '历史跳过', status: 'skipped', reason: '旧判断：未提及行业经历' },
  { jobId: 'u', jobName: '待核对岗位', status: 'uncertain', reason: '无法确认发送结果' },
  { jobId: 'p', jobName: '未完成岗位', status: 'stopped', reason: '已停止，尚未轮到' },
];
test('生产渲染六类数量与单列表一致，默认成功、分页和刷新保留选择及有效页码', () => {
  const { nodes, context, select } = load();
  const data = outcomes(); context.renderRunResults(data);
  assert.equal(nodes.runResultCategory_succeeded.attributes['aria-pressed'], 'true');
  assert.equal(nodes.runResultSummary.textContent, '本轮结果 · 11 条岗位记录');
  assert.equal(nodes.runResultList.children.length, 5);
  nodes.runResultNext.dispatch('click');
  assert.equal(nodes.runResultRange.textContent, '显示 6–7 / 7 个');
  context.renderRunResults(data); assert.equal(nodes.runResultPage.textContent, '第 2 / 2 页');
  select('filtered'); assert.equal(nodes.runResultCategoryHeading.textContent, '筛选排除 · 1 个');
  assert.doesNotMatch(nodes.runResultList.textContent, /历史跳过/);
  select('succeeded'); assert.equal(nodes.runResultPage.textContent, '第 2 / 2 页');
  context.renderRunResults(data.slice(0, 3));
  assert.equal(nodes.runResultPage.textContent, '第 1 / 1 页');
  assert.equal(nodes.runResultNext.disabled, true);
});
test('filterSamples只补充明细，PHASE/DONE空样本不丢失，清空轮次后不串旧详情', () => {
  const { nodes, context, select } = load();
  const data = outcomes();
  context.renderNonDeliveryOutcomes(data, [{ jobId: 'f', detail: '岗位25–35K，设定9–20K' }, { jobId: 'missing', detail: '不应新增记录' }]);
  context.renderRunResults(data); select('filtered');
  assert.match(nodes.runResultList.textContent, /薪资不符合要求.*薪资不符.*岗位25–35K/);
  context.renderNonDeliveryOutcomes(data, []); context.renderRunResults(data);
  assert.match(nodes.runResultList.textContent, /岗位25–35K/);
  assert.equal(nodes.runResultList.children.length, 1);
  const hunter = [{ jobId: 'h', status: 'filtered', reasonCode: 'headhunter', reason: '猎头/代招岗位' }];
  context.renderNonDeliveryOutcomes(hunter, [{ jobId: 'h', detail: '招聘者身份显示为人才寻访顾问' }]);
  context.renderRunResults(hunter);
  assert.match(nodes.runResultList.textContent, /猎头\/代招岗位.*人才寻访顾问/);
  context.renderNonDeliveryOutcomes([], []); context.renderRunResults([]);
  context.renderNonDeliveryOutcomes(data, []); context.renderRunResults(data);
  assert.doesNotMatch(nodes.runResultList.textContent, /岗位25–35K/);
});
test('详情仅一个入口，正文与发送步骤合并，展开状态在刷新和分类切换后保留', () => {
  const { nodes, context, select } = load();
  context.renderDeliveryReceipts([{ jobKey: 's0', steps: { greeting: { status: 'confirmed' }, resume: { status: 'not_requested' } } }]);
  context.renderRunResults(outcomes());
  const details = descendants(nodes.runResultList.children[0], 'details');
  assert.equal(details.length, 1); assert.match(details[0].textContent, /已发送招呼语.*发送步骤.*招呼语：已发送/);
  assert.doesNotMatch(details[0].textContent, /无需执行/);
  details[0].open = true;
  context.renderRunResults(outcomes()); assert.equal(descendants(nodes.runResultList.children[0], 'details')[0].open, true);
  select('filtered'); assert.equal(descendants(nodes.runResultList, 'details').length, 0);
  select('pending'); assert.equal(descendants(nodes.runResultList, 'details').length, 0);
  select('succeeded'); assert.equal(descendants(nodes.runResultList.children[0], 'details')[0].open, true);
});

test('详情步骤横向摘要按执行顺序显示，未启用项隐藏，异常原因独立显示', () => {
  const { nodes, context } = load();
  context.renderDeliveryReceipts([{ jobKey: 's0', steps: {
    record: { status: 'confirmed' }, images: { status: 'not_requested' }, greeting: { status: 'confirmed' },
    target: { status: 'uncertain', error: '当前会话尚未核对' }, resume: { status: 'failed', error: '附件上传失败' }, contact: { status: 'confirmed' },
  } }]);
  context.renderRunResults(outcomes());
  const detail = descendants(nodes.runResultList.children[0], 'details')[0];
  const summary = descendants(detail, 'div').find(node => node.className === 'run-result-step-summary');
  assert.deepEqual(summary.children.map(node => node.textContent), [
    '建立联系：已确认', '目标会话：待确认', '招呼语：已发送', '附件简历：失败', '投递记录：已保存',
  ]);
  assert.equal(summary.children[1].className, 'run-result-step state-uncertain');
  assert.equal(summary.children[3].className, 'run-result-step state-failed');
  assert.deepEqual(descendants(detail, 'p').filter(node => node.className === 'run-result-step-reason').map(node => node.textContent), [
    '目标会话：当前会话尚未核对', '附件简历：附件上传失败',
  ]);
  assert.equal(descendants(detail, 'details').length, 0);
  const css = fs.readFileSync(path.join(directory, 'sidepanel.css'), 'utf8');
  const summaryRule = css.match(/\.run-result-step-summary\s*\{([^}]+)\}/)[1];
  assert.match(summaryRule, /display: flex/); assert.match(summaryRule, /flex-wrap: wrap/);
  assert.doesNotMatch(summaryRule, /font-size|overflow-x|nowrap/);
});
test('零数可点空态，历史原因与长原因原样显示，重试条件不变', () => {
  const { nodes, context, select } = load();
  const data = outcomes(); context.renderRunResults(data); select('failed');
  assert.match(nodes.runResultList.textContent, /本轮没有失败记录/);
  assert.equal(nodes.runResultNext.disabled, true);
  data.push({ jobId: 'e', status: 'failed', reasonCode: 'send_failed', reason: '发送失败' });
  context.renderRunResults(data); assert.equal(nodes.retryFailedDeliveries.disabled, true);
  context.renderRunResults(data.filter(item => item.status !== 'uncertain'));
  assert.equal(nodes.retryFailedDeliveries.disabled, false); assert.equal(nodes.retryFailedDeliveries.hidden, false);
  context.runningUiState = true; context.renderRunResults(data.filter(item => item.status !== 'uncertain'));
  assert.equal(nodes.retryFailedDeliveries.disabled, true);
  select('skipped'); assert.match(nodes.runResultList.textContent, /旧判断：未提及行业经历/);
  const longReason = '很长的原始原因'.repeat(80);
  context.renderRunResults([{ jobId: 'k', status: 'skipped', reason: longReason }]);
  assert(nodes.runResultList.textContent.includes(longReason));
});
test('正式入口与快照顺序、窄屏规则和恢复操作保留', () => {
  const html = fs.readFileSync(path.join(directory, 'sidepanel.html'), 'utf8');
  const css = fs.readFileSync(path.join(directory, 'sidepanel.css'), 'utf8');
  const js = fs.readFileSync(path.join(directory, 'sidepanel.js'), 'utf8');
  assert.match(html, /<section id="runResultDetails"/);
  assert.doesNotMatch(html, /id="notDeliveredDetails"|id="notDeliveredList"/);
  for (const id of ['retryFailedDeliveries', 'openRecoveryTarget', 'confirmRecoverySent', 'retryRecoveryStep', 'skipRecoveryJob']) assert(html.includes('id="' + id + '"'));
  assert.match(js, /renderDeliveryReceipts\(response.receipts\);\s*renderNonDeliveryOutcomes\(response.outcomes, \[\]\);\s*renderUncertainRecovery\(response\);\s*renderRunResults\(response.outcomes\)/);
  assert.match(css, /@media \(max-width: 650px\)[\s\S]*?repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(css, /aria-pressed="true"\]:active \{ background: #174ea6; color: #fff/);
});

test('筛选原因全量计数、分页重置、刷新保留和历史归类，JD跳过不跨类', () => {
  const { nodes, context, select } = load();
  const data = [
    ...Array.from({ length: 7 }, (_, i) => ({ jobId: 'salary' + i, status: 'filtered', reasonCode: 'salary_mismatch' })),
    ...['headhunter', 'welfare_mismatch', 'hr_inactive', 'deal_breaker', 'blacklist', 'duplicate_company', 'future_code'].map((code, i) => ({ jobId: 'r' + i, status: 'filtered', reasonCode: code })),
    { jobId: 'jd', status: 'skipped', reasonCode: 'deal_breaker', reason: '完整JD否决' },
  ];
  context.renderRunResults(data); select('filtered');
  const buttons = () => nodes.runFilterReasons.children;
  const choose = key => buttons().find(node => node.dataset.filterReason === key).dispatch('click');
  assert.equal(buttons()[0].textContent, '全部 14');
  assert.equal(buttons().slice(1).reduce((sum, button) => sum + Number(button.textContent.split(' ').at(-1)), 0), 14);
  assert.equal(buttons().at(-1).textContent, '历史/其他 2');
  nodes.runResultNext.dispatch('click');
  choose('salary_mismatch'); assert.equal(nodes.runResultRange.textContent, '显示 1–5 / 7 个');
  nodes.runResultNext.dispatch('click'); context.renderRunResults(data);
  assert.equal(nodes.runResultRange.textContent, '显示 6–7 / 7 个');
  select('skipped'); assert.equal(nodes.runFilterReasons.hidden, true); assert.match(nodes.runResultList.textContent, /完整JD否决/);
  select('filtered'); assert.equal(nodes.runResultRange.textContent, '显示 6–7 / 7 个');
  choose('other'); assert.equal(nodes.runResultList.children.length, 2);
  context.renderRunResults(data.filter(item => !['duplicate_company', 'future_code'].includes(item.reasonCode)));
  assert.equal(buttons()[0].attributes['aria-pressed'], 'true');
  assert.equal(nodes.runResultRange.textContent, '显示 1–5 / 12 个');
  context.renderRunResults([]); assert.equal(buttons().length, 1); assert.equal(buttons()[0].textContent, '全部 0');
});
test('持久化原薪资与筛选条件直接显示，旧缺项明确且不渲染HTML', () => {
  const { nodes, context, select } = load();
  const data = [{ jobId: 'a', status: 'filtered', reasonCode: 'salary_mismatch', salary: '25–40K·14薪', detail: '岗位范围与设定无重叠', filterCondition: '9–20 K/月（有重叠即可）' },
    { jobId: 'old', status: 'filtered', reasonCode: 'blacklist' },
    { jobId: 'week', status: 'filtered', reasonCode: 'salary_mismatch', salary: '2000元/周<script>', filterCondition: '测试原文' }];
  context.renderRunResults(data); select('filtered');
  assert.match(nodes.runResultList.textContent, /岗位原薪资：25–40K·14薪/);
  assert.match(nodes.runResultList.textContent, /筛选当时条件：9–20 K\/月（有重叠即可）/);
  assert.match(nodes.runResultList.children[1].textContent, /具体依据：未保存.*岗位原薪资：未保存.*筛选当时条件：未保存/);
  assert.match(nodes.runResultList.textContent, /2000元\/周<script>/);
  assert.equal(descendants(nodes.runResultList, 'script').length, 0);
  assert.equal(descendants(nodes.runResultList, 'details').length, 0);
  const before = nodes.runResultList.textContent;
  context.cfg = { salaryRange: { min: 40, max: 60 } }; context.renderRunResults(JSON.parse(JSON.stringify(data)));
  assert.equal(nodes.runResultList.textContent, before);
});
test('排除规则常驻且保留原输入，原因按钮使用可换行布局', () => {
  const html = fs.readFileSync(path.join(directory, 'sidepanel.html'), 'utf8');
  const section = html.match(/<section class="filter-exclusion-settings">([\s\S]*?)<\/section>/)[1];
  assert.doesNotMatch(section, /<details|<summary/);
  for (const id of ['blacklist', 'dealBreakers', 'jdDealBreakers']) assert(section.includes('id="' + id + '"'));
  const css = fs.readFileSync(path.join(directory, 'sidepanel.css'), 'utf8');
  assert.match(css, /\.run-filter-reasons \{[^}]*flex-wrap: wrap/);
  assert.match(css, /#cfg > \.filter-exclusion-settings \{ grid-column: 1 \/ -1/);
  assert.match(css, /#cfg > \.filter-exclusion-settings \{ grid-column: auto/);
  assert.match(css, /@media \(max-width: 700px\) \{ \.filter-exclusions \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert(css.indexOf('.run-filter-reasons button { padding: 8px 12px') > css.indexOf('.run-result-categories button, .run-filter-reasons button {'));
});
