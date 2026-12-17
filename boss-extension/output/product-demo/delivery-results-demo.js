'use strict';
// 全部虚构；只读复用生产分类/标签，不调用 runtime、storage、fetch 或发送接口。
const categories = [
  ['succeeded', '成功'], ['filtered', '筛选排除'], ['skipped', '跳过'],
  ['failed', '失败'], ['uncertain', '待确认'], ['pending', '未完成'],
];
const pageSize = 5;
const examples = [];
const receipts = new Map();
const greeting = '您好，我参与过客户需求访谈，整理需求清单并制作方案演示，协调项目交付。希望结合这些经历，进一步了解贵公司的客户方案工作。';
function example(id, status, name, reasonCode, reason) {
  return { jobId: id, status, jobName: name, company: `虚构示例公司 ${id.toUpperCase()}`, reasonCode, reason, updatedAt: '2026-10-12T14:30:00+08:00' };
}
for (let i = 1; i <= 7; i++) {
  const item = example(`s${i}`, 'succeeded', ['客户方案专员', '会计助理', '项目协调专员', '产品运营专员', '前端开发工程师', '渠道销售专员', '采购专员'][i - 1], 'success', '已成功投递，发送结果与本地记录均已确认。');
  item.greeting = i === 1 ? greeting : '您好，我对这个岗位很感兴趣，希望进一步了解具体工作内容，期待有机会沟通。';
  examples.push(item);
  receipts.set(item.jobId, DeliveryUiState.normalizeReceipt({ jobKey: item.jobId, steps: {
    contact: { status: 'confirmed' }, target: { status: 'confirmed' }, greeting: { status: 'confirmed' },
    resume: { status: 'not_requested' }, record: { status: 'confirmed' },
  } }, item));
}
const exclusions = [
  ['salary_mismatch', '岗位月薪 25–35K，与设定的 9–20K 没有重叠。'],
  ['headhunter', '招聘者身份标注为猎头；当前设置排除猎头/代招岗位。'],
  ['duplicate_job', '该岗位在设定的同岗位去重窗口内已有成功投递记录。'],
  ['duplicate_company', '该公司在设定的同公司去重窗口内已有成功投递记录。'],
  ['welfare_mismatch', '岗位卡片未命中已填写的福利条件，本示例沿用现有初筛排除原因。'],
  ['hr_inactive', '招聘者最后活跃时间超过当前设置的天数。'],
  ['blacklist', '岗位公司名称命中当前设置的黑名单。'],
  ['deal_breaker', '岗位描述命中当前设置的不考虑条件。'],
  ['same_company_in_batch', '本轮该公司已保留另一个岗位。'],
];
for (let i = 1; i <= 13; i++) {
  const [code, reason] = exclusions[(i - 1) % exclusions.length];
  examples.push(example(`f${i}`, 'filtered', i === 2 ? '跨区域企业客户解决方案与项目交付协调专员（长岗位名称示例）' : `客户方案专员 · 示例 ${i}`, code, reason));
}
examples.push(example('k1', 'skipped', '实施工程师', 'job_unavailable', '读取完整岗位信息时，页面显示岗位已下线，未建立联系。'));
examples.push(example('k2', 'skipped', '行业方案顾问（历史记录示例）', 'job_not_suitable', '历史适配判断：候选人未提及该行业相关经历，因此跳过。这是旧记录中的原因，不代表已证实存在必要条件冲突。'));
const uncertain = example('u1', 'uncertain', '客户交付专员', 'send_uncertain', '点击发送后页面跳转，未取得可确认的消息证据。现有记录无法判断是否已发出，需核对实际会话，不能将其计为成功或明确失败。');
examples.push(uncertain);
receipts.set('u1', DeliveryUiState.normalizeReceipt({ jobKey: 'u1', steps: {
  contact: { status: 'confirmed' }, target: { status: 'confirmed' }, greeting: { status: 'uncertain' }, record: { status: 'pending' },
} }, uncertain));
examples.push(example('p1', 'stopped', '财务专员', 'run_stopped', '停止任务时尚未轮到该岗位，没有开始发送。'));
examples.push(example('p2', 'deferred', '项目助理', 'pending_delivery', '正在排队，尚未轮到；没有最终投递结果。'));
const failed = example('e1', 'failed', '售前方案专员', 'send_failed', '页面明确提示消息发送失败，未确认发送成功。此示例仅展示失败结果与已有步骤，不提供实际重试。');
receipts.set('e1', DeliveryUiState.normalizeReceipt({ jobKey: 'e1', steps: {
  contact: { status: 'confirmed' }, target: { status: 'confirmed' }, greeting: { status: 'failed' }, record: { status: 'pending' },
} }, failed));
let selected = 'succeeded';
const pages = Object.fromEntries(categories.map(([key]) => [key, 1]));
const opened = new Set();
const $ = id => document.getElementById(id);
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function render() {
  const data = $('scenario').value === 'failure' ? [...examples, failed] : examples;
  const summary = DeliveryUiState.summarizeRunResults(data);
  $('total').textContent = `${summary.total} 条岗位记录`;
  $('overview').textContent = `本轮成功 ${summary.counts.succeeded} 个`;
  $('categories').replaceChildren();
  for (const [key, title] of categories) {
    const button = node('button'); button.type = 'button';
    button.dataset.category = key;
    button.setAttribute('aria-pressed', String(key === selected));
    button.setAttribute('aria-controls', 'list');
    button.setAttribute('aria-label', `${title} ${summary.counts[key]} 个`);
    button.append(node('span', title), node('b', String(summary.counts[key])));
    button.addEventListener('click', () => {
      selected = key; render();
      document.querySelector(`[data-category="${key}"]`).focus();
    });
    $('categories').append(button);
  }
  const items = summary.groups[selected];
  const maxPage = Math.max(1, Math.ceil(items.length / pageSize));
  pages[selected] = Math.min(pages[selected], maxPage);
  const start = (pages[selected] - 1) * pageSize;
  $('categoryHeading').textContent = `${categories.find(([key]) => key === selected)[1]} · ${items.length} 个`;
  $('range').textContent = items.length ? `显示 ${start + 1}–${Math.min(start + pageSize, items.length)} / ${items.length} 个` : '0 个岗位';
  $('list').replaceChildren();
  if (!items.length) {
    const empty = node('div', undefined, 'empty');
    empty.append(node('strong', `本轮没有${categories.find(([key]) => key === selected)[1]}记录`), node('p', '可以点击其他分类查看岗位结果。'));
    $('list').append(empty);
  }
  for (const item of items.slice(start, start + pageSize)) {
    const row = node('article', undefined, 'result-row'); row.dataset.jobId = item.jobId;
    const head = node('div', undefined, 'row-heading');
    const time = node('time', '14:30'); time.dateTime = item.updatedAt;
    head.append(node('h3', item.jobName), time);
    const reason = node('p', undefined, 'reason');
    const label = selected === 'filtered' ? RunFunnel.reasonLabel(item.reasonCode, item.reason) : item.label;
    reason.append(node('span', label + '：', 'reason-label'), document.createTextNode(item.reason || '记录未提供具体原因'));
    row.append(head, node('p', item.company, 'company'), reason);
    if (item.jobId === 'k2') row.append(node('small', '旧判断原样展示，不作为新规则已验证的证据。', 'history'));
    const receipt = receipts.get(item.jobId);
    const visibleSteps = receipt?.steps.filter(step => step.status !== 'not_requested') || [];
    const hasGreeting = item.greeting && selected === 'succeeded';
    if (!hasGreeting && !visibleSteps.length) { $('list').append(row); continue; }
    const details = node('details'); details.open = opened.has(item.jobId);
    details.append(node('summary', '查看详情'));
    const body = node('div', undefined, 'detail-body');
    if (hasGreeting) body.append(node('h4', '已发送招呼语（虚构示例）'), node('p', item.greeting));
    if (visibleSteps.length) {
      body.append(node('h4', '发送步骤'));
      const steps = node('ul', undefined, 'steps');
      visibleSteps.forEach(step => steps.append(node('li', `${step.label}：${step.statusLabel}`)));
      body.append(steps);
    }
    details.append(body);
    details.addEventListener('toggle', () => { if (details.isConnected) details.open ? opened.add(item.jobId) : opened.delete(item.jobId); });
    row.append(details); $('list').append(row);
  }
  $('previous').disabled = pages[selected] === 1 || !items.length;
  $('next').disabled = pages[selected] === maxPage || !items.length;
  $('page').textContent = items.length ? `第 ${pages[selected]} / ${maxPage} 页` : '暂无可翻页记录';
}
$('scenario').addEventListener('change', render);
$('previous').addEventListener('click', () => { pages[selected]--; render(); });
$('next').addEventListener('click', () => { pages[selected]++; render(); });
render();
