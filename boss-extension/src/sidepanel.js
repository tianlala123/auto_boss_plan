// ===== Boss海投助手 侧边栏 UI 逻辑 =====
const $ = id => document.getElementById(id);
let latestDeliveryReceipts = [];
let resumeContentSaveTimer = null;
let lastSavedResumeText = '';
let runtimeEligibilityOverride = null;
let executorSnapshotError = '';
const PANEL_COMPACT_KEY = 'sidePanelCompact';
const WORKSPACE_VIEW_KEY = 'sidePanelWorkspaceView';
const WORKSPACE_PANES = ['taskPane', 'reviewPane', 'runDetailsCard', 'assistantPane', 'filtersPane', 'aiPane', 'logsPane'];
const IS_OVERLAY_EMBEDDED = document.documentElement?.classList?.contains('is-overlay-embedded') === true;


function prefersReducedMotion() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function setPanelCompact(compact, options = {}) {
  const next = IS_OVERLAY_EMBEDDED ? false : compact === true;
  document.body.classList.toggle('panel-compact', next);
  const toggle = $('panelCompactToggle');
  toggle.setAttribute('aria-expanded', String(!next));
  toggle.title = next
    ? '展开全部设置'
    : '收起次要设置，保留运行和岗位挑选';
  $('panelCompactLabel').textContent = next ? '展开' : '收起';
  if (!IS_OVERLAY_EMBEDDED && options.persist !== false) chrome.storage.local.set({ [PANEL_COMPACT_KEY]: next });
  if (next && options.scroll !== false) {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
}

async function loadPanelCompactState() {
  const stored = await chrome.storage.local.get(PANEL_COMPACT_KEY);
  setPanelCompact(stored[PANEL_COMPACT_KEY] === true, { persist: false, scroll: false });
}

// workspace-tabs:start
function resolveWorkspaceView(value) {
  return WORKSPACE_PANES.includes(value) ? value : 'taskPane';
}

function setWorkspaceView(value, options = {}) {
  let next = resolveWorkspaceView(value);
  let nextTab = document.querySelector(`[data-workspace-tab="${next}"]`);
  if (!nextTab || nextTab.getAttribute('aria-disabled') === 'true') {
    next = 'taskPane';
    nextTab = document.querySelector('[data-workspace-tab="taskPane"]');
  }

  document.querySelectorAll('[data-workspace-tab]').forEach(tab => {
    const active = tab === nextTab;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  WORKSPACE_PANES.forEach(id => {
    const pane = $(id);
    if (!pane) return;
    const active = id === next;
    pane.hidden = !active;
    pane.classList.toggle('is-active', active);
  });
  document.body.dataset.workspaceView = next;
  if (options.persist !== false) chrome.storage.local.set({ [WORKSPACE_VIEW_KEY]: next });
  if (options.focusTab === true) nextTab?.focus();
  return next;
}

async function loadWorkspaceView() {
  const stored = await chrome.storage.local.get(WORKSPACE_VIEW_KEY);
  setWorkspaceView(stored[WORKSPACE_VIEW_KEY], { persist: false });
}

function revealWorkspaceForTarget(target) {
  const pane = target?.closest?.('.workspace-pane');
  if (pane?.id) setWorkspaceView(pane.id);
}
// workspace-tabs:end

function focusReviewCard() {
  const reviewCard = $('reviewCard');
  if (!reviewCard || reviewCard.hidden) return;
  setWorkspaceView('reviewPane');
  requestAnimationFrame(() => reviewCard.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'start',
  }));
}

// config-ui-helpers:start
function splitConfigValues(value) {
  return String(value || '').split(/[,，、\s\n]+/).map(item => item.trim()).filter(Boolean);
}

function resolveConfigReadiness(config) {
  const result = {
    search: { level: 'success', messages: [] },
    ai: { level: 'success', messages: [] },
    delivery: { level: 'success', messages: [] },
    resume: { level: 'success', messages: [] },
  };
  if (!String(config.keyword || '').trim()) {
    result.search.level = 'error';
    result.search.messages.push('请填写岗位关键词');
  }
  if (!String(config.aiApiKey || '').trim()) {
    result.ai.level = 'error';
    result.ai.messages.push('AI 服务需要 API Key');
  }
  if (!String(config.aiApiUrl || '').trim()) {
    result.ai.level = 'error';
    result.ai.messages.push('AI 服务需要 API URL');
  }
  if (!String(config.aiModel || '').trim()) {
    result.ai.level = 'error';
    result.ai.messages.push('AI 服务需要选择模型');
  }
  if (config.smartSchedule && config.windowsInvalid) {
    result.delivery.level = 'error';
    result.delivery.messages.push('发送时间窗口格式不正确');
  }
  if (config.browseBeforeGreet && Number(config.browseMin) > Number(config.browseMax)) {
    result.delivery.level = 'error';
    result.delivery.messages.push('最短浏览时间不能大于最长浏览时间');
  }
  if (config.autoReply && result.ai.level === 'error') {
    result.delivery.level = 'error';
    result.delivery.messages.push('AI 自动回复需要可用的 AI 服务');
  }
  if (config.useResumeMatch && !String(config.resumeText || '').trim()) {
    result.resume.level = 'warning';
    result.resume.messages.push('已开启简历匹配，但尚未准备简历');
  } else if (config.resumeAnalysisState === 'stale') {
    result.resume.level = 'warning';
    result.resume.messages.push('简历分析对应旧内容，建议重新分析');
  } else if (config.useResumeMatch && config.resumeAnalysisState !== 'success') {
    result.resume.level = 'warning';
    result.resume.messages.push('简历尚未完成 AI 分析');
  }
  return result;
}

function resolveRunEligibility(config) {
  const missing = [];
  if (!String(config.keyword || '').trim()) missing.push({ label: '岗位关键词', reasonCode: 'missing_keyword', actionTarget: 'keyword', actionLabel: '填写岗位' });
  if (!String(config.aiApiKey || '').trim()) missing.push({ label: 'AI API Key', reasonCode: 'missing_ai_key', actionTarget: 'aiApiKey', actionLabel: '配置 AI' });
  if (!String(config.aiApiUrl || '').trim() || !String(config.aiModel || '').trim()) missing.push({ label: 'AI 接口与模型', reasonCode: 'missing_ai_profile', actionTarget: 'aiServiceCard', actionLabel: '配置 AI' });
  if (!String(config.resumeText || '').trim()) missing.push({ label: '简历文本', reasonCode: 'missing_resume_text', actionTarget: 'resumeTextInput', actionLabel: '导入简历' });
  if (missing.length) return {
    ...missing[0], state: 'needs_input', title: `还需填写 ${missing.length} 项配置`,
    detail: missing.map(item => item.label).join('、'),
  };
  return {
    state: 'ready', title: '可以立即投递',
    detail: '岗位、AI 与简历文本已就绪。', reasonCode: 'ready', actionTarget: '', actionLabel: '',
  };
}
// config-ui-helpers:end

let configHydrating = true;
let configSaveTimer = null;
let configSaveSequence = 0;
let runningUiState = false;
let activeRecoveryReceipt = null;
let reviewIsDryRun = false;
let latestRunOutcomes = [];
let lastRunEndReason = '';

const CFG_KEYS = [
  'keyword', 'city', 'count', 'dailyLimit', 'dailyLimitExplicit', 'welfare', 'salaryRange',
  'aiApiKey', 'aiApiUrl', 'aiModel',
  'useAutoSendResume', 'defaultResumeName', 'useAutoSendImageResume', 'imageResumes', 'excludeHeadhunters', 'recruiterActivityStatus',
  'skipUncertainContactTarget', 'recentPublishDays',
  'useResumeMatch',
  'autoReplyMode', 'autoReply', 'highIntentHandoff', 'aiRole', 'conversationStrategy',
  'hrInactiveDays', 'blacklist',
  'smartGreetingPrompt', 'dealBreakers', 'jdDealBreakers',
  'resumeText', 'resumeAnalysis', 'publishedResumeText'
];

// 折叠面板
$('panelCompactToggle').addEventListener('click', () => {
  setPanelCompact(!document.body.classList.contains('panel-compact'));
});

document.querySelectorAll('.card-h[data-toggle]').forEach(h => {
  h.addEventListener('click', () => {
    const body = $(h.dataset.toggle);
    body.classList.toggle('collapsed');
    h.classList.toggle('open');
    h.setAttribute('aria-expanded', String(!body.classList.contains('collapsed')));
  });
});

$('openDeliveryInfo').addEventListener('click', event => {
  event.preventDefault();
  setWorkspaceView('runDetailsCard', { focusTab: true });
  $('runDetailsCard').scrollIntoView({ block: 'start', behavior: 'auto' });
});

document.querySelectorAll('[data-workspace-tab]').forEach(tab => {
  tab.addEventListener('click', () => {
    if (tab.getAttribute('aria-disabled') === 'true') return;
    setWorkspaceView(tab.dataset.workspaceTab);
  });
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const available = [...document.querySelectorAll('[data-workspace-tab]')]
      .filter(item => item.getAttribute('aria-disabled') !== 'true');
    const currentIndex = Math.max(0, available.indexOf(tab));
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? available.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
    event.preventDefault();
    setWorkspaceView(available[nextIndex].dataset.workspaceTab, { focusTab: true });
  });
});

document.querySelectorAll('[data-open-section]').forEach(button => {
  button.addEventListener('click', () => {
    const body = $(button.dataset.openSection);
    const header = document.querySelector(`.card-h[data-toggle="${button.dataset.openSection}"]`);
    if (!body || !header) return;
    body.classList.remove('collapsed');
    header.classList.add('open');
    header.setAttribute('aria-expanded', 'true');
    header.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const first = body.querySelector('input:not([type="hidden"]), textarea, select, button');
    if (first) setTimeout(() => first.focus(), 200);
  });
});

function focusConfigurationTarget(targetId) {
  setPanelCompact(false);
  const target = $(targetId);
  if (!target) return;
  revealWorkspaceForTarget(target);
  const dialog = target.closest('dialog');
  if (dialog && !dialog.open) dialog.showModal();
  const details = target.closest('details');
  if (details) details.open = true;
  const section = target.matches('section') ? target : target.closest('section');
  if (section) {
    const header = section.querySelector('.card-h[data-toggle]');
    if (header) {
      const body = $(header.dataset.toggle);
      body?.classList.remove('collapsed');
      header.classList.add('open');
      header.setAttribute('aria-expanded', 'true');
    }
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const focusTarget = target.matches('input, textarea, select, button')
    ? target
    : section?.querySelector('input:not([type="hidden"]), textarea, select, button');
  if (focusTarget) setTimeout(() => focusTarget.focus({ preventScroll: true }), 200);
}

document.querySelectorAll('[data-jump-section]').forEach(button => {
  button.addEventListener('click', () => focusConfigurationTarget(button.dataset.jumpSection));
});

// 模型预设选项
const MODEL_PRESETS = {
  'deepseek': {
    url: 'https://api.deepseek.com/v1/chat/completions',
    models: ['deepseek-v4-flash', 'deepseek-v4-pro']
  },
  'openai': {
    url: 'https://api.openai.com/v1/chat/completions',
    models: ['gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-6-astra', 'gpt-4.1-mini', 'gpt-4o-mini']
  },
  'siliconflow': {
    url: 'https://api.siliconflow.cn/v1/chat/completions',
    models: ['deepseek-ai/DeepSeek-V4-Flash', 'deepseek-ai/DeepSeek-V4-Pro', 'Qwen/Qwen3.6-35B-A3B', 'Qwen/Qwen3.6-27B', 'zai-org/GLM-5.3', 'Pro/moonshotai/Kimi-K2.6', 'MiniMaxAI/MiniMax-M2.5']
  }
};

function selectedAIModel() {
  return ($('aiModelSelect').value || $('aiModelCustom')?.value || '').trim();
}

function populateModelSelect(provider, currentModel, models = MODEL_PRESETS[provider]?.models || []) {
  const sel = $('aiModelSelect');
  sel.innerHTML = '<option value="">-- 自定义模型 --</option>';
  [...new Set([...models, ...(currentModel ? [currentModel] : [])])].forEach(m => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    if (m === currentModel) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.value = currentModel || '';
  $('aiModelCustom').value = currentModel || '';
  $('aiModelCustomField').hidden = Boolean(sel.value);
}

$('aiModelSelect').addEventListener('change', () => {
  $('aiModelCustomField').hidden = Boolean($('aiModelSelect').value);
  if (!$('aiModelSelect').value) $('aiModelCustom').focus();
});

$('refreshModelsBtn').addEventListener('click', async () => {
  const button = $('refreshModelsBtn');
  const status = $('modelListStatus');
  const apiUrl = $('aiApiUrl').value.trim();
  const apiKey = $('aiApiKey').value.trim();
  button.disabled = true;
  status.textContent = '正在获取模型…';
  try {
    if (!apiKey) throw new Error('请先填写 API Key');
    const url = new URL(apiUrl);
    if (!['api.deepseek.com', 'api.openai.com', 'api.siliconflow.cn', 'api.siliconflow.com'].includes(url.hostname)) {
      throw new Error('自定义服务请直接填写模型 ID');
    }
    url.pathname = '/v1/models';
    url.search = url.hostname.includes('siliconflow') ? '?sub_type=chat' : '';
    url.hash = '';
    const response = await fetch(url.href, {
      headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('API 返回 ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.data)) throw new Error('模型列表格式不兼容');
    const models = data.data.map(item => item?.id).filter(id => typeof id === 'string' && id.trim());
    if (!models.length) throw new Error('该账号没有返回模型');
    if (apiUrl !== $('aiApiUrl').value.trim() || apiKey !== $('aiApiKey').value.trim()) {
      status.textContent = '连接设置已变化，请重新获取';
      return;
    }
    populateModelSelect('', selectedAIModel(), models);
    status.textContent = `已获取 ${models.length} 个模型，当前选择保持不变`;
  } catch (error) {
    status.textContent = '获取失败：' + error.message + '；仍可使用预设或自定义模型';
  } finally {
    button.disabled = false;
  }
});

// 预设按钮 → 同步更新下拉框
document.querySelectorAll('.preset-btn[data-provider]').forEach(btn => {
  btn.addEventListener('click', () => {
    $('aiApiUrl').value = btn.dataset.url;
    // 推断 provider 并更新下拉框
    const url = btn.dataset.url;
    let provider = '';
    if (url.includes('deepseek.com')) provider = 'deepseek';
    else if (url.includes('openai.com')) provider = 'openai';
    else if (url.includes('siliconflow')) provider = 'siliconflow';
    populateModelSelect(provider, btn.dataset.model);
    $('aiModelSelect').value = btn.dataset.model;
    $('modelListStatus').textContent = '';
    renderConfigurationUi();
    scheduleConfigSave();
  });
});

// 活跃状态 chips
let selectedActivity = ['在线', '刚刚活跃', '今日活跃', '3日内活跃', '本周活跃'];
function syncActivityChips() {
  document.querySelectorAll('#activityChips .chip').forEach(chip => {
    const active = selectedActivity.includes(chip.dataset.val);
    chip.classList.toggle('active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
}
document.querySelectorAll('#activityChips .chip').forEach(chip => {
  chip.addEventListener('click', () => {
    const val = chip.dataset.val;
    if (val === '不限') {
      selectedActivity = ['不限'];
    } else {
      selectedActivity = selectedActivity.filter(v => v !== '不限');
      if (selectedActivity.includes(val)) {
        selectedActivity = selectedActivity.filter(v => v !== val);
      } else {
        selectedActivity.push(val);
      }
      if (selectedActivity.length === 0) {
        selectedActivity = ['不限'];
      }
    }
    syncActivityChips();
    renderConfigurationUi();
    scheduleConfigSave();
  });
});
syncActivityChips();

// 策略选择器
let conversationStrategy = 'balanced';
function applyConversationStrategy(value) {
  const inputs = [...document.querySelectorAll('.strategy-card input')];
  const input = inputs.find(item => item.value === value)
    || inputs.find(item => item.value === 'balanced');
  conversationStrategy = input ? input.value : 'balanced';
  document.querySelectorAll('.strategy-card').forEach(card => card.classList.remove('active'));
  if (input) {
    input.checked = true;
    input.closest('.strategy-card').classList.add('active');
  }
}
document.querySelectorAll('.strategy-card').forEach(card => {
  card.addEventListener('click', () => {
    const input = card.querySelector('input');
    applyConversationStrategy(input ? input.value : 'balanced');
    renderConfigurationUi();
    scheduleConfigSave(0, 'greeting');
  });
});

function selectedAutoReplyMode() {
  return document.querySelector('input[name="autoReplyMode"]:checked')?.value || AutoReplyPolicy.MODES.OFF;
}

function applyAutoReplyMode(value, legacyAutoReply) {
  const mode = AutoReplyPolicy.normalizeMode(value, legacyAutoReply);
  const input = document.querySelector(`input[name="autoReplyMode"][value="${mode}"]`);
  if (input) input.checked = true;
  $('autoReply').checked = mode !== AutoReplyPolicy.MODES.OFF;
  return mode;
}


function readSalaryForm() {
  const error = $('salaryError');
  try {
    if (!$('salaryMin').validity.valid || !$('salaryMax').validity.valid) throw new Error('薪资请输入不小于 0 的有效数字');
    const range = SalaryPolicy.normalize({ min: $('salaryMin').value, max: $('salaryMax').value, mode: $('salaryMode').value });
    error.hidden = true;
    error.textContent = '';
    $('salaryMin').setAttribute('aria-invalid', 'false');
    $('salaryMax').setAttribute('aria-invalid', 'false');
    return range;
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    $('salaryMin').setAttribute('aria-invalid', 'true');
    $('salaryMax').setAttribute('aria-invalid', 'true');
    throw e;
  }
}

// ── 配置区状态、依赖与自动保存 ──
function setDependentPanel(id, visible) {
  const panel = $(id);
  if (!panel) return;
  panel.hidden = !visible;
  panel.setAttribute('aria-hidden', String(!visible));
}

function setReadinessIndicator(id, section) {
  const node = $(id);
  if (!node) return;
  node.className = 'state-' + section.level;
  node.textContent = section.level === 'success' ? '✓' : (section.level === 'warning' ? '!' : '×');
  node.title = section.messages.join('；') || '已准备';
}

function buildCurrentReadiness() {
  return resolveConfigReadiness({
    keyword: $('keyword').value,
    aiApiKey: $('aiApiKey').value,
    aiApiUrl: $('aiApiUrl').value,
    aiModel: selectedAIModel(),
    smartSchedule: false,
    windowsInvalid: false,
    browseBeforeGreet: false,
    autoReply: selectedAutoReplyMode() !== AutoReplyPolicy.MODES.OFF,
    useResumeMatch: $('useResumeMatch').checked,
    resumeText: $('resumeTextInput').value,
    resumeAnalysisState: $('resumeTextInput').value.trim() ? 'success' : 'empty',
  });
}

function buildCurrentRunEligibility() {
  return resolveRunEligibility({
    keyword: $('keyword').value,
    aiApiKey: $('aiApiKey').value,
    aiApiUrl: $('aiApiUrl').value,
    aiModel: selectedAIModel(),
    resumeText: $('resumeTextInput').value,
  });
}

function renderRunEligibility(eligibility = runtimeEligibilityOverride || buildCurrentRunEligibility()) {
  const node = $('runReadiness');
  const stateClass = eligibility.state === 'ready'
    ? 'success'
    : (eligibility.state === 'safety_pause' ? 'error' : (eligibility.state === 'waiting' ? 'waiting' : 'warning'));
  node.className = `run-readiness unified-run-status state-${stateClass}`;
  $('runEligibilityTitle').textContent = eligibility.title;
  $('runEligibilityDetail').textContent = eligibility.detail;
  if (typeof lastExecutorSnapshotPhase !== 'undefined' && (lastExecutorSnapshotPhase === 'done' || (lastExecutorSnapshotPhase === 'idle' && lastRunEndReason)) && eligibility.state === 'ready') {
    $('runEligibilityTitle').textContent = '本轮已结束';
    $('runEligibilityDetail').textContent = lastRunEndReason || '本轮结果见投递信息；再次执行将开始新一轮。';
  }
  const action = $('runEligibilityAction');
  action.hidden = !eligibility.actionTarget;
  action.dataset.target = eligibility.actionTarget || '';
  action.textContent = eligibility.actionLabel || '去处理';
  setImmediateRunDisabled(runningUiState || eligibility.state !== 'ready');
  if (executorSnapshotError) {
    node.className = 'run-readiness unified-run-status state-warning';
    $('runEligibilityTitle').textContent = hasExtensionRuntime() ? '无法读取运行状态' : '当前为页面预览';
    $('runEligibilityDetail').textContent = executorSnapshotError + (hasExtensionRuntime() ? ' 当前运行状态未知；页面其余进度及结果为上次读取。连接恢复后自动更新。' : '');
    action.hidden = true;
  }
  return eligibility;
}

function renderConfigurationUi() {
  $('manageLegacyResume').hidden = !($('aiRole').value.trim() || $('smartGreetingPrompt').value.trim());
  const cityCount = splitConfigValues($('city').value).length || 1;
  const target = RunFunnel.resolveCandidateTarget($('count').value);
  $('collectionEstimate').textContent = `目标成功投递 ${target} 个岗位；跳过后继续补充，搜索用尽或额度不足时说明原因`;
  $('searchScaleHint').textContent = $('city').value.trim() ? `已填写 ${cityCount} 个城市` : '未填写时按全国搜索';

  const filterCount = [
    Boolean($('salaryMin').value || $('salaryMax').value), Boolean($('welfare').value.trim()), $('excludeHeadhunters').checked,
    !selectedActivity.includes('不限'), Boolean($('blacklist').value.trim()),
    Boolean($('dealBreakers').value.trim()), Boolean($('jdDealBreakers').value.trim()),
  ].filter(Boolean).length;
  $('searchSectionStatus').textContent = `${filterCount} 项筛选`;

  $('aiSectionStatus').textContent = $('aiApiKey').value.trim()
    ? `直连 · ${selectedAIModel() || '待选模型'}`
    : 'API 待配置';

  const replyMode = selectedAutoReplyMode();
  $('autoReply').checked = replyMode !== AutoReplyPolicy.MODES.OFF;
  setDependentPanel('autoReplyConfig', replyMode !== AutoReplyPolicy.MODES.OFF);
  const directProfile = AutoReplyPolicy.resolveModelProfile({
    channel: 'direct',
    apiUrl: $('aiApiUrl').value.trim(),
    model: selectedAIModel(),
  });
  const replyProfile = directProfile;
  const replyPolicy = $('autoReplyModelPolicy');
  replyPolicy.className = 'field-help';
  if (!replyProfile?.model) {
    replyPolicy.textContent = '配置 AI 通道和模型后显示自动回复能力';
  } else {
    replyPolicy.classList.toggle('state-success', replyProfile.autoSendEligible === true);
    replyPolicy.classList.toggle('state-error', replyProfile.autoSendEligible !== true);
    replyPolicy.textContent = replyProfile.autoSendEligible
      ? `${replyProfile.model} · 已配置，按所选回复方式执行`
      : `${replyProfile.model} · 尚未配置模型，请先完成 AI 服务设置`;
  }
  setDependentPanel('resumeMatchConfig', $('useResumeMatch').checked);
  $('resumeMatchHint').textContent = $('useResumeMatch').checked
    ? '关键词仅辅助排序；投递前结合完整 JD 与个人资料判断'
    : '已关闭关键词排序；完整 JD 适配判断仍生效';

  $('deliverySectionStatus').textContent = ({ off: '已关闭', draft: '只写草稿', auto_routine: '自动回复' })[replyMode] || '已关闭';
  updateInstantFlowUi();
  renderRunEligibility();
}

function setSaveStatus(state, text, retryAction = 'save') {
  const node = $('configSaveStatus');
  node.className = 'save-status state-' + state;
  node.textContent = text;
  node.disabled = state !== 'error';
  node.dataset.retryAction = retryAction;
  node.title = state === 'error' ? (retryAction === 'load' ? '点击重新读取配置' : '点击立即重试保存') : '';
}

function setScheduleSaveState(state, text) {
  const node = $('scheduleConfigSaveState');
  node.className = `section-summary state-${state}`;
  node.textContent = text || ({ saved: '已保存', busy: '保存中…', dirty: '有未保存修改', error: '保存失败' })[state] || state;
}

function setRunActionFeedback(message = '') {
  const node = $('runActionFeedback');
  node.textContent = message;
  node.hidden = !message;
}

function isExtensionContextInvalidated(error) {
  return /Extension context invalidated|context invalidated|Receiving end does not exist|message port closed/i.test(String(error?.message || error || ''));
}

function hasExtensionRuntime() {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
}

function userFacingExtensionError(error, fallback = '操作失败，请重试') {
  if (isExtensionContextInvalidated(error)) {
    return '扩展刚刚重新加载，当前面板已失效。请刷新 BOSS 页面，或再次点击浏览器工具栏中的扩展图标后重试。';
  }
  if (!hasExtensionRuntime()) return '当前为普通页面预览，无法读取扩展配置和运行状态。请从浏览器工具栏打开 Boss 投递助手。';
  return String(error?.message || fallback);
}

function recheckDeliveryScheduleAfterConfigChange() {
  chrome.runtime.sendMessage({ type: 'RECHECK_DELIVERY_SCHEDULE_PREFLIGHT' }, response => {
    if (chrome.runtime.lastError || !response?.ok || !response.data) return;
    renderDeliveryScheduleStatus(response.data);
  });
}

function scheduleConfigSave(delay = 500) {
  if (configHydrating) return;
  clearTimeout(configSaveTimer);
  setSaveStatus('busy', '保存中…');

  const sequence = ++configSaveSequence;
  configSaveTimer = setTimeout(async () => {
    try {
      await saveCfg();
      if (sequence === configSaveSequence) {
        setSaveStatus('success', '已保存');


      }
    } catch (error) {
      if (sequence === configSaveSequence) {
        setSaveStatus('error', isExtensionContextInvalidated(error) ? '扩展已更新，请刷新网页' : '保存失败，点击重试');

      }
    }
  }, delay);
}

$('configSaveStatus').addEventListener('click', () => {
  if ($('configSaveStatus').dataset.retryAction === 'load') return loadCfg();
  scheduleConfigSave(0);
});

$('count').addEventListener('input', () => {
  const target = RunFunnel.resolveCandidateTarget($('count').value);
  const currentDaily = parseInt($('dailyLimit').value, 10) || 100;
  if (target > currentDaily) {
    $('dailyLimit').value = target;
    if ($('dailyLimit').dataset) $('dailyLimit').dataset.explicit = 'false';
  }
});

$('dailyLimit').addEventListener('input', () => {
  if ($('dailyLimit').dataset) $('dailyLimit').dataset.explicit = 'true';
});

document.querySelectorAll('.config-card input, .config-card textarea, .config-card select').forEach(control => {
  if (control.closest('#greetingPreviewPanel, #aiReplyDebugPanel, #imageResumeConfig')) return;
  const eventName = control.matches('input[type="checkbox"], input[type="radio"], select') ? 'change' : 'input';
  control.addEventListener(eventName, () => {
    renderConfigurationUi();
    scheduleConfigSave(eventName === 'change' ? 0 : 500);
  });
});

// ── 载入/保存配置 ──
async function loadCfg() {
  if (!hasExtensionRuntime()) {
    setSaveStatus('preview', '页面预览');
    $('configSaveStatus').title = userFacingExtensionError(null);
    renderResumeContentStatus($('resumeTextInput').value);
    renderImageResumes();
    return;
  }
  setSaveStatus('busy', '正在读取配置…');
  if (imageResumeSaving) await imageResumeSaving;
  imageResumeLoaded = false;
  renderImageResumes();
  try {
    const data = await chrome.storage.local.get(CFG_KEYS);
    if (data.keyword) $('keyword').value = data.keyword;
    if (data.city) $('city').value = data.city;
    if (data.count) $('count').value = data.count;
    const parsedStoredDaily = parseInt(data.dailyLimit, 10);
    const baseDaily = Number.isFinite(parsedStoredDaily) && parsedStoredDaily > 0 ? Math.min(500, parsedStoredDaily) : 100;
    const rawTarget = parseInt(data.count || $('count').value, 10);
    const effectiveTarget = typeof RunFunnel !== 'undefined'
      ? RunFunnel.resolveCandidateTarget(data.count || $('count').value)
      : (Number.isFinite(rawTarget) && rawTarget > 0 ? Math.min(200, rawTarget) : 60);
    const explicitDaily = data.dailyLimitExplicit === true;
    $('dailyLimit').value = explicitDaily ? baseDaily : Math.max(baseDaily, effectiveTarget);
    if ($('dailyLimit').dataset) $('dailyLimit').dataset.explicit = String(explicitDaily);
    if (data.welfare) $('welfare').value = data.welfare;
    const salary = SalaryPolicy.normalize(data.salaryRange);
    $('salaryMin').value = salary.min ?? '';
    $('salaryMax').value = salary.max ?? '';
    $('salaryMode').value = salary.mode;
    if (data.aiApiKey) $('aiApiKey').value = data.aiApiKey;
    if (data.aiApiUrl) $('aiApiUrl').value = data.aiApiUrl;
    if (data.smartGreetingPrompt) $('smartGreetingPrompt').value = data.smartGreetingPrompt;
    if (data.blacklist) $('blacklist').value = data.blacklist;
    if (data.dealBreakers) $('dealBreakers').value = data.dealBreakers;
    $('jdDealBreakers').value = data.jdDealBreakers || '';
    if (data.aiRole) $('aiRole').value = data.aiRole;
    if (data.hrInactiveDays != null) $('hrInactiveDays').value = data.hrInactiveDays;
    $('resumeTextInput').value = String(data.resumeText || data.publishedResumeText || '');
    lastSavedResumeText = $('resumeTextInput').value.trim();
    renderResumeContentStatus($('resumeTextInput').value);
    refreshResumeReport();

    const detectedProvider = AutoReplyPolicy.detectProvider(data.aiApiUrl);
    const provider = MODEL_PRESETS[detectedProvider] ? detectedProvider : 'custom';
    document.querySelectorAll('.provider-pill').forEach(button => {
      button.classList.toggle('active', button.dataset.provider === provider);
    });
    populateModelSelect(provider, data.aiModel || '');

    $('useAutoSendResume').checked = data.useAutoSendResume === true;
    $('defaultResumeName').value = data.defaultResumeName !== undefined ? data.defaultResumeName : '张严-测试开发工程师-简历-数据.pdf';
    $('skipUncertainContactTarget').checked = data.skipUncertainContactTarget !== false;
    $('recentPublishDays').value = data.recentPublishDays ?? 5;
    imageResumes = Array.isArray(data.imageResumes) ? data.imageResumes : [];
    imageResumeEnabled = data.useAutoSendImageResume === true;
    imageResumeLoaded = true;
    renderImageResumes();
    $('excludeHeadhunters').checked = data.excludeHeadhunters !== false;
    $('useResumeMatch').checked = data.useResumeMatch !== false;
    applyAutoReplyMode(data.autoReplyMode, data.autoReply);
    selectedActivity = Array.isArray(data.recruiterActivityStatus) && data.recruiterActivityStatus.length
      ? data.recruiterActivityStatus : selectedActivity;
    syncActivityChips();
    applyConversationStrategy(data.conversationStrategy || 'balanced');
    configHydrating = false;
    renderConfigurationUi();
    setSaveStatus('saved', '配置已载入');


  } catch (error) {
    setSaveStatus('error', '配置读取失败，点击重试', 'load');
    $('configSaveStatus').title = userFacingExtensionError(error, '无法读取配置，请重试') + ' 点击重新读取配置。';
  }
}

// image-resume-ui:start
let imageResumes = [];
let imageResumeEnabled = false;
let imageResumeLoaded = false;
let imageResumeSaving = null;

function renderImageResumes() {
  const busy = !imageResumeLoaded || Boolean(imageResumeSaving);
  $('addImageBtn').disabled = busy;
  $('useAutoSendImageResume').disabled = busy;
  $('useAutoSendImageResume').checked = imageResumeEnabled;
  $('imageResumeSummary').textContent = !imageResumeLoaded ? '图片设置尚未读取，请先载入扩展配置。'
    : imageResumes.length ? `已添加 ${imageResumes.length} 张；${imageResumeEnabled ? '投递时按列表顺序发送' : '自动发送已关闭，图片仅保存在本机'}`
      : `尚未添加图片${imageResumeEnabled ? '；开关已开启，当前没有图片可发送' : ''}。`;
  const list = $('imageResumeList');
  list.replaceChildren();
  imageResumes.forEach((resume, index) => {
    const row = document.createElement('div');
    row.className = 'image-resume-item';
    const image = document.createElement('img');
    image.alt = `图片简历 ${index + 1}`;
    if (typeof resume?.data === 'string' && /^data:image\//i.test(resume.data)) image.src = resume.data;
    const name = document.createElement('span');
    name.textContent = resume?.path || `图片 ${index + 1}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'mini-btn';
    remove.textContent = '删除';
    remove.setAttribute('aria-label', '删除 ' + name.textContent);
    remove.disabled = busy;
    remove.addEventListener('click', () => saveImageResumeChange(() => ({
      imageResumes: imageResumes.filter((_, position) => position !== index), useAutoSendImageResume: imageResumeEnabled,
    })));
    row.append(image, name, remove);
    list.appendChild(row);
  });
}

function readResumeImage(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('请选择图片文件：' + file.name));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取图片：' + file.name));
    reader.onabort = () => reject(new Error('图片读取已取消：' + file.name));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('无法解析图片：' + file.name));
      image.onload = () => image.naturalWidth && image.naturalHeight
        ? resolve({ path: file.name, data: reader.result }) : reject(new Error('图片内容为空：' + file.name));
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function saveImageResumeChange(makeConfig) {
  if (!imageResumeLoaded || imageResumeSaving) return imageResumeSaving;
  // Dedicated writes keep failed/uncommitted image changes out of general autosave.
  imageResumeSaving = Promise.resolve().then(makeConfig).then(async config => {
    await chrome.storage.local.set(config);
    imageResumes = config.imageResumes;
    imageResumeEnabled = config.useAutoSendImageResume;
    $('imageResumeStatus').textContent = '图片设置已保存；本次操作未发送图片。';
  }).catch(error => {
    $('imageResumeStatus').textContent = '保存失败，已保留原设置：' + userFacingExtensionError(error);
  }).finally(() => {
    imageResumeSaving = null;
    renderImageResumes();
  });
  $('imageResumeStatus').textContent = '正在读取并保存…';
  renderImageResumes();
  return imageResumeSaving;
}

$('addImageBtn').addEventListener('click', () => $('imageResumeInput').click());
$('imageResumeInput').addEventListener('change', event => {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  saveImageResumeChange(async () => ({
    imageResumes: imageResumes.concat(await Promise.all(files.map(readResumeImage))),
    useAutoSendImageResume: imageResumeEnabled,
  }));
});
$('useAutoSendImageResume').addEventListener('change', event => {
  const enabled = event.target.checked;
  saveImageResumeChange(() => ({ imageResumes, useAutoSendImageResume: enabled }));
});
// image-resume-ui:end

function readDaySetting(value, fallback) {
  const days = parseInt(value, 10);
  return Number.isFinite(days) ? days : fallback;
}

async function saveCfg() {
  const salaryRange = readSalaryForm();
  const parsedDailyLimit = parseInt($('dailyLimit').value, 10);
  const dailyLimit = Number.isFinite(parsedDailyLimit) && parsedDailyLimit > 0 ? Math.min(500, parsedDailyLimit) : 100;
  const dailyLimitExplicit = $('dailyLimit').dataset?.explicit === 'true';
  const config = {
    salaryRange,
    keyword: $('keyword').value.trim(),
    city: $('city').value.trim(),
    count: parseInt($('count').value, 10) || 60,
    dailyLimit,
    dailyLimitExplicit,
    welfare: $('welfare').value.trim(),
    aiApiKey: $('aiApiKey').value.trim(),
    aiApiUrl: $('aiApiUrl').value.trim() || 'https://api.deepseek.com/v1/chat/completions',
    aiModel: selectedAIModel(),
    useAutoSendResume: $('useAutoSendResume').checked,
    defaultResumeName: $('defaultResumeName').value.trim(),
    skipUncertainContactTarget: $('skipUncertainContactTarget').checked,
    recentPublishDays: Math.max(0, Math.min(90, readDaySetting($('recentPublishDays').value, 5))),
    excludeHeadhunters: $('excludeHeadhunters').checked,
    recruiterActivityStatus: selectedActivity,
    useResumeMatch: $('useResumeMatch').checked,
    autoReplyMode: selectedAutoReplyMode(),
    autoReply: selectedAutoReplyMode() !== AutoReplyPolicy.MODES.OFF,
    highIntentHandoff: true,
    aiRole: $('aiRole').value.trim(),
    conversationStrategy,
    hrInactiveDays: readDaySetting($('hrInactiveDays').value, 14),
    blacklist: $('blacklist').value.trim(),
    smartGreetingPrompt: $('smartGreetingPrompt').value.trim(),
    dealBreakers: $('dealBreakers').value.trim(),
    jdDealBreakers: $('jdDealBreakers').value.trim(),
    resumeText: $('resumeTextInput').value.trim(),
  };
  await chrome.storage.local.set(config);
  renderConfigurationUi();
  recheckDeliveryScheduleAfterConfigChange();
  return config;
}

// 日志：用户摘要 / 警告与阻塞 / 技术诊断
const runtimeLogEntries = [];
let runtimeLogView = 'process';

function inferLogCategory(text, level, category) {
  if (['summary', 'warning', 'diagnostic'].includes(category)) return category;
  if (/^(useResumeMatch|resumeAnalysis|提取关键词|提取弱项|welfare|excludeHeadhunters|hrInactiveDays|blacklist|dailyLimit|salaryRange)|Service Worker|finish_reason|AI通道|缓存|调试|→/.test(String(text || ''))) return 'diagnostic';
  if (level === 'warn' || level === 'error') return 'warning';
  return 'summary';
}

function renderRuntimeLogs() {
  const list = $('runtimeLogList');
  const previousTop = list.scrollTop;
  const followTail = list.scrollHeight - list.clientHeight - previousTop <= 2;
  const listTop = list.getBoundingClientRect().top;
  const anchor = followTail ? null : Array.from(list.children).find(row => row.getBoundingClientRect().bottom > listTop);
  const anchorKey = anchor?.dataset.logKey;
  const anchorOffset = anchor ? anchor.getBoundingClientRect().top - listTop : 0;
  const showDetails = runtimeLogView === 'technical';
  $('runtimeLogProcess').setAttribute('aria-pressed', String(!showDetails));
  $('runtimeLogTechnical').setAttribute('aria-pressed', String(showDetails));
  const entries = runtimeLogEntries.filter(entry => showDetails || entry.category !== 'diagnostic' || ['warn', 'error'].includes(entry.level));
  list.replaceChildren();
  for (const entry of entries) {
    const row = document.createElement('div');
    row.dataset.logKey = JSON.stringify([entry.at, entry.text]);
    row.className = entry.level;
    const label = entry.level === 'error' ? '失败 · ' : entry.level === 'warn' ? '提醒 · ' : entry.category === 'diagnostic' ? '技术 · ' : '';
    row.textContent = '[' + new Date(entry.at).toLocaleTimeString() + '] ' + label + entry.text;
    list.appendChild(row);
  }
  list.hidden = entries.length === 0;
  $('runtimeLogEmpty').hidden = entries.length > 0;
  $('runtimeLogEmpty').textContent = runtimeLogEntries.length ? '暂无运行过程记录，可切换“技术详情”查看已有记录。' : '暂无运行记录。';
  if (followTail) list.scrollTop = list.scrollHeight;
  else {
    const restoredAnchor = Array.from(list.children).find(row => row.dataset.logKey === anchorKey);
    list.scrollTop = restoredAnchor
      ? list.scrollTop + restoredAnchor.getBoundingClientRect().top - list.getBoundingClientRect().top - anchorOffset
      : previousTop;
  }
}

function addLog(text, level, category, at) {
  const atIso = (at ? new Date(at) : new Date()).toISOString();
  if (runtimeLogEntries.some(entry => entry.at === atIso && entry.text === String(text || ''))) return;
  runtimeLogEntries.push({ text: String(text || ''), level: level || 'info', category: inferLogCategory(text, level, category), at: atIso });
  runtimeLogEntries.sort((a, b) => new Date(a.at) - new Date(b.at));
  if (runtimeLogEntries.length > 500) runtimeLogEntries.shift();
  renderRuntimeLogs();
}

for (const [id, view] of [['runtimeLogProcess', 'process'], ['runtimeLogTechnical', 'technical']]) {
  $(id).addEventListener('click', () => {
    runtimeLogView = view;
    renderRuntimeLogs();
  });
}
$('clearLog').addEventListener('click', () => {
  runtimeLogEntries.length = 0;
  renderRuntimeLogs();
  chrome.runtime.sendMessage({ type: 'CLEAR_RUNTIME_LOGS' }).catch(() => {});
});
$('copyLog').addEventListener('click', async () => {
  const lines = runtimeLogEntries.slice().sort((a, b) => new Date(a.at) - new Date(b.at)).map(entry => '[' + new Date(entry.at).toLocaleTimeString() + '] [' + entry.category + '] ' + entry.text);
  const text = lines.join('\n');
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    // 短暂反馈
    const btn = $('copyLog');
    const orig = btn.textContent;
    btn.textContent = '✅ 已复制';
    setTimeout(() => { btn.textContent = orig; }, 1500);
  } catch (e) {
    // fallback
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    const btn = $('copyLog');
    const orig = btn.textContent;
    btn.textContent = '✅ 已复制';
    setTimeout(() => { btn.textContent = orig; }, 1500);
  }
});

// ── 完整 JD 招呼语预览 ──
let greetingPreviewRevision = 0;
['greetingPreviewName', 'greetingPreviewCompany', 'greetingPreviewJd'].forEach(id => {
  $(id).addEventListener('input', () => {
    greetingPreviewRevision++;
    $('greetingPreviewResult').hidden = true;
    $('greetingPreviewStatus').className = 'field-help';
    $('greetingPreviewStatus').textContent = '输入已变化，请生成预览';
  });
});
$('runGreetingPreview').addEventListener('click', async () => {
  const button = $('runGreetingPreview');
  const status = $('greetingPreviewStatus');
  $('greetingPreviewResult').hidden = true;
  const name = $('greetingPreviewName').value.trim();
  const jd = $('greetingPreviewJd').value.trim();
  const company = $('greetingPreviewCompany').value.trim();
  const revision = greetingPreviewRevision;
  status.className = 'field-help';
  if (!name || !jd) {
    status.textContent = '请填写岗位名称并粘贴完整 JD';
    return;
  }
  button.disabled = true;
  status.textContent = '正在生成完整 JD 招呼语预览…';
  try {
    await saveCfg();
    if (revision !== greetingPreviewRevision) return;
    const result = await chrome.runtime.sendMessage({ type: 'PREVIEW_FULL_JD_GREETING', name, jd, company });
    if (revision !== greetingPreviewRevision) return;
    if (!result?.ok) throw new Error(result?.error || '后台未返回预览结果');
    $('greetingPreviewBody').textContent = result.greeting || '本次适配判断未生成招呼语：' + result.reason;
    const references = Array.isArray(result.references) ? result.references : [];
    $('greetingPreviewReferences').hidden = !references.length;
    $('greetingPreviewReferences').textContent = references.length ? '本次参考（模型标注，可对照正文）：' + references.map(ref => `原文「${ref.quote}」→ 正文「${ref.excerpt}」`).join('；') : '';
    $('greetingPreviewMeta').textContent = [result.model, result.source === 'cache' ? '复用相同资料的缓存；本次不重复列举参考依据' : '按正式投递策略生成', '未发送'].filter(Boolean).join(' · ');
    $('greetingPreviewResult').hidden = false;
    status.textContent = '预览完成，未建立联系或发送消息';
  } catch (error) {
    if (revision !== greetingPreviewRevision) return;
    status.className = 'field-help state-error';
    status.textContent = '预览失败：' + error.message;
  } finally {
    button.disabled = false;
  }
});

// ── P1：AI 回复模拟调试台 ──
const DEBUG_PHASE_LABELS = { 0: '普通沟通', 1: '首次招呼', 2: '经历展示', 3: '具体问答', 4: '薪资沟通', 5: '面试邀约' };
const DEBUG_ACTION_LABELS = { reply: '允许回复', draft: '仅生成草稿', ignore: '无需回复', handoff: '转人工处理' };

$('runReplyDebug').addEventListener('click', async () => {
  const button = $('runReplyDebug');
  const status = $('replyDebugStatus');
  const hrMessage = $('debugHrMessage').value.trim();
  if (!hrMessage) {
    status.className = 'field-help state-error';
    status.textContent = '请输入本轮 HR 消息';
    return;
  }
  button.disabled = true;
  status.className = 'field-help';
  status.textContent = '正在运行生产策略链路…';
  $('replyDebugResult').hidden = true;
  try {
    await saveCfg();
    const result = await chrome.runtime.sendMessage({
      type: 'DEBUG_AI_REPLY',
      positionName: $('debugPositionName').value.trim(),
      transcript: $('debugTranscript').value,
      hrMessage,
      strategy: conversationStrategy,
    });
    if (!result || !result.ok) throw new Error(result?.error || '后台未返回调试结果');
    $('replyDebugResult').hidden = false;
    $('debugAction').textContent = DEBUG_ACTION_LABELS[result.action] || result.action;
    const debugEngine = result.highIntent ? '高意向规则门禁（未调用 AI）' : (result.modelProfile?.model || '未知模型');
    $('debugMeta').textContent = `${DEBUG_PHASE_LABELS[result.phase] || result.phase} · ${debugEngine} · ${result.latencyMs}ms`;
    $('debugReply').textContent = result.reply || '本轮没有候选回复';
    $('debugReason').textContent = result.reason || (result.parsed?.legacy ? '模型返回纯文本，已通过兼容解析' : '结构化响应通过校验');
    $('debugRawDetails').textContent = [
      '【System Prompt】', result.prompt?.system || '',
      '', '【User Prompt】', result.prompt?.user || '',
      '', '【模型原始输出】', result.raw || '',
      '', '【解析结果】', JSON.stringify(result.parsed || {}, null, 2),
    ].join('\n');
    status.className = 'field-help state-success';
    status.textContent = '模拟完成；未写入会话，未发送消息';
  } catch (error) {
    status.className = 'field-help state-error';
    status.textContent = '模拟失败：' + (error.message || '未知错误');
  } finally {
    button.disabled = false;
    button.textContent = '运行模拟';
  }
});

// ── 最近 AI 操作：用户可见的回复、草稿、待处理与失败 ──
let latestAutoReplyOperations = [];

function updateOperationsSummary() {
  const pending = latestAutoReplyOperations.filter(item => ['pending', 'draft'].includes(item.status)).length;
  $('operationsSummary').textContent = pending
    ? `${pending} 项待处理`
    : (latestAutoReplyOperations.length ? `${latestAutoReplyOperations.length} 条记录` : '暂无操作');
}

function sortAutoReplyOperations(records) {
  const manualPauseReasons = ['检测到用户手动发送，已转为人工接管', '当前会话已由人工接管', '生成期间已转为人工接管'];
  const actionable = record => ['pending', 'draft'].includes(record.status);
  const time = record => Date.parse(record.createdAt || record.updatedAt) || 0;
  return (Array.isArray(records) ? records : []).map(record =>
    ['failed', 'pending'].includes(record.status) && manualPauseReasons.includes(record.reason)
      ? { ...record, status: 'paused' } : record
  ).sort((a, b) =>
    Number(actionable(b)) - Number(actionable(a)) || (actionable(a)
      ? time(a) - time(b)
      : (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)));
}

function operationWaitLabel(record, now = Date.now()) {
  if (!['pending', 'draft'].includes(record.status)) return '';
  const started = Date.parse(record.createdAt);
  if (!Number.isFinite(started)) return '待处理时长未知';
  const minutes = Math.max(0, Math.floor((now - started) / 60000));
  return `待处理 ${minutes < 60 ? minutes + ' 分钟' : Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分钟'}（自记录创建）`;
}

function renderAutoReplyOperations(records) {
  latestAutoReplyOperations = sortAutoReplyOperations(records);
  const list = $('autoReplyOperationList');
  list.textContent = '';
  $('autoReplyOperationCount').textContent = `${latestAutoReplyOperations.length} 项`;
  $('autoReplyOperationCount').className = 'run-record-status' + (latestAutoReplyOperations.some(item => ['pending', 'draft'].includes(item.status)) ? ' state-warning' : '');
  updateOperationsSummary();
  if (!latestAutoReplyOperations.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-inline';
    empty.textContent = selectedAutoReplyMode() === 'off'
      ? 'AI 沟通已关闭。启用后，在 BOSS 聊天页接收新消息时开始处理。'
      : '等待 BOSS 聊天页的新消息；开启前的历史消息不会自动补回复。无法识别会话等原因会显示在这里。';
    list.appendChild(empty);
    return;
  }
  const statusLabels = { replied: '已回复', draft: '草稿', pending: '待处理', paused: '已暂停', failed: '失败' };
  const statusClasses = { replied: 'state-success', draft: '', pending: 'state-warning', paused: '', failed: 'state-error' };
  const actionableCount = latestAutoReplyOperations.filter(item => ['pending', 'draft'].includes(item.status)).length;
  for (const record of latestAutoReplyOperations.slice(0, Math.max(10, actionableCount))) {
    const item = document.createElement('div');
    item.className = 'run-record-item';
    const head = document.createElement('div');
    head.className = 'run-record-head';
    const title = document.createElement('strong');
    title.textContent = record.positionName || '招聘会话';
    const badge = document.createElement('span');
    badge.className = `run-record-status ${statusClasses[record.status] || ''}`.trim();
    badge.textContent = statusLabels[record.status] || '待处理';
    head.append(title, badge);
    const meta = document.createElement('div');
    meta.className = 'run-record-meta';
    meta.textContent = `${record.messageSummary || '未保存 HR 消息摘要'} · ${new Date(record.updatedAt || record.createdAt).toLocaleString()}`;
    const waitLabel = operationWaitLabel(record);
    if (waitLabel) {
      const wait = document.createElement('div');
      wait.className = 'run-record-meta operation-wait-age';
      wait.dataset.createdAt = record.createdAt || '';
      wait.textContent = waitLabel;
      meta.appendChild(wait);
    }
    if (record.reply) {
      const reply = document.createElement('div');
      reply.className = 'auto-reply-operation-text';
      reply.textContent = `AI：${record.reply}`;
      item.append(head, meta, reply);
    } else {
      item.append(head, meta);
    }
    if (record.reason && record.status !== 'replied') {
      const reason = document.createElement('div');
      reason.className = 'auto-reply-operation-reason';
      reason.textContent = record.reason;
      item.appendChild(reason);
    }
    list.appendChild(item);
  }
}

async function refreshAutoReplyOperations() {
  const response = await chrome.runtime.sendMessage({ type: 'GET_AUTO_REPLY_OPERATIONS' }).catch(() => null);
  renderAutoReplyOperations(response?.ok ? response.records : []);
}

// 运行控制
function renderExecutorCurrentJob(job, phase) {
  const node = $('executorCurrentJob');
  if (!node) return;
  node.hidden = !job?.name || ['idle', 'done', 'stopped'].includes(phase);
  node.textContent = job?.name ? [job.name, job.company].filter(Boolean).join(' · ') : '';
  $('progText').hidden = ['idle', 'done', 'stopped'].includes(phase);

}

function renderRunFunnel(stats, queueLength, outcomes) {
  lastRunEndReason = stats?.endReason || '';
  if (typeof lastExecutorSnapshotPhase !== 'undefined' && (lastExecutorSnapshotPhase === 'done' || (lastExecutorSnapshotPhase === 'idle' && lastRunEndReason))) renderRunEligibility();
  const funnel = $('filterFunnel');
  if (!funnel || !stats) {
    if (funnel) funnel.hidden = true;
    $('runtimeTargetSummary').textContent = '';
    $('runtimeTargetSummary').hidden = true;
    return;
  }
  const collected = Math.max(0, Number(stats.collected) || 0);
  const excluded = Math.max(0, Number(stats.excludedTotal) || RunFunnel.excludedCount(stats));
  const candidates = Math.max(0, Number(stats.finalCandidates) || Number(queueLength) || 0);
  const target = Math.max(1, Number(stats.target) || candidates || 1);
  const successTarget = stats.successTarget === true;
  const delivered = (Array.isArray(outcomes) ? outcomes : []).filter(item => item?.status === 'succeeded').length;
  const shortfall = Math.max(0, target - (successTarget ? delivered : candidates));
  $('runtimeTargetSummary').hidden = false;
  $('runtimeTargetSummary').textContent = successTarget ? `成功 ${delivered}/${target}` : `${candidates} 个预览候选`;
  funnel.hidden = false;
  funnel.textContent = '';
  const title = document.createElement('strong');
  title.textContent = stats.endReason || (successTarget && delivered >= target ? '已达到本轮成功投递目标' : '本轮投递进度');
  const metrics = document.createElement('div');
  metrics.className = 'funnel-metrics';
  [[collected, '已检查'], [excluded, '筛选排除'], [candidates, '初筛通过'], [successTarget ? `${delivered}/${target}` : delivered, '本轮成功']].forEach(([value, label]) => {
    const item = document.createElement('div');
    item.className = 'funnel-metric';
    const number = document.createElement('b');
    number.textContent = String(value);
    const caption = document.createElement('span');
    caption.textContent = label;
    item.append(number, caption);
    metrics.appendChild(item);
  });
  funnel.append(title, metrics);
  if (shortfall > 0) {
    const note = document.createElement('div');
    note.className = 'funnel-shortfall';
    note.textContent = stats.endReason || (successTarget ? `本轮成功 ${delivered}/${target}；排除或跳过不占成功名额。` : '试运行只生成预览，不发送。');
    funnel.appendChild(note);
  }
}

const RUN_RESULT_CATEGORIES = [
  ['succeeded', '成功'], ['filtered', '筛选排除'], ['skipped', '跳过'],
  ['failed', '失败'], ['uncertain', '待确认'], ['pending', '未完成'],
];
const RUN_RESULT_PAGE_SIZE = 5;
const FILTER_REASON_CATEGORIES = [
  ['all', '全部'], ['salary_mismatch', '薪资'], ['headhunter', '猎头/代招'],
  ['welfare_mismatch', '福利'], ['hr_inactive', '招聘者活跃度'],
  ['deal_breaker', '否决词'], ['blacklist', '黑名单'], ['other', '历史/其他'],
];
function filterReasonCategory(item) {
  return FILTER_REASON_CATEGORIES.some(([key]) => key !== 'all' && key !== 'other' && key === item.reasonCode) ? item.reasonCode : 'other';
}
let selectedFilterReason = 'all';
let selectedRunResultCategory = 'succeeded';
const runResultPages = Object.fromEntries(RUN_RESULT_CATEGORIES.map(([key]) => [key, 1]));
const runResultOpenDetails = new Set();
const runFilterDetails = new Map();

// filterSamples 仅补充说明；数量与类别始终由 outcomes 决定，不额外创建记录。
function renderNonDeliveryOutcomes(outcomes, filterSamples) {
  const keys = new Set((Array.isArray(outcomes) ? outcomes : []).filter(item => item.status === 'filtered').map(RunFunnel.jobKey));
  for (const key of runFilterDetails.keys()) if (!keys.has(key)) runFilterDetails.delete(key);
  for (const sample of (Array.isArray(filterSamples) ? filterSamples : [])) {
    const key = RunFunnel.jobKey(sample);
    if (keys.has(key) && sample.detail) runFilterDetails.set(key, String(sample.detail));
  }
}

function renderDeliveryReceipts(receipts) {
  latestDeliveryReceipts = (Array.isArray(receipts) ? receipts : []).map(receipt => DeliveryUiState.normalizeReceipt(receipt.checkpoint || receipt, receipt.outcome));
}

function renderRunResults(outcomes) {
  const list = $('runResultList');
  if (!list || typeof DeliveryUiState === 'undefined') return;
  latestRunOutcomes = Array.isArray(outcomes) ? outcomes : [];
  const summary = DeliveryUiState.summarizeRunResults(latestRunOutcomes);
  renderClearRunViewAction();
  const rawItems = new Map(latestRunOutcomes.map(item => [RunFunnel.jobKey(item), item]));
  for (const key of runResultOpenDetails) if (!rawItems.has(key)) runResultOpenDetails.delete(key);
  // 先读当前展开状态，避免后台刷新早于原生 toggle 事件时丢失选择。
  list.querySelectorAll('details[data-job-id]').forEach(detail => {
    if (!rawItems.has(detail.dataset.jobId)) return;
    if (detail.open) runResultOpenDetails.add(detail.dataset.jobId);
    else runResultOpenDetails.delete(detail.dataset.jobId);
  });
  $('runResultSummary').textContent = '本轮结果 · ' + summary.total + ' 条岗位记录';
  $('runResultNextAction').textContent = summary.nextAction ? '下一步：' + summary.nextAction : '';
  const retryButton = $('retryFailedDeliveries');
  retryButton.textContent = '重试失败岗位（' + summary.retryableFailed + '）';
  retryButton.hidden = summary.retryableFailed === 0;
  retryButton.disabled = summary.counts.uncertain > 0 || runningUiState;
  retryButton.title = summary.counts.uncertain > 0 ? '请先核对结果不确定的岗位' : '';
  for (const [key, label] of RUN_RESULT_CATEGORIES) {
    const button = $('runResultCategory_' + key);
    button.querySelector('span').textContent = label;
    button.querySelector('b').textContent = summary.counts[key];
    button.setAttribute('aria-pressed', String(selectedRunResultCategory === key));
    button.setAttribute('aria-label', label + ' ' + summary.counts[key] + ' 个');
  }
  const key = selectedRunResultCategory;
  let label = RUN_RESULT_CATEGORIES.find(([category]) => category === key)[1];
  let items = summary.groups[key];
  const reasonCounts = { all: summary.groups.filtered.length };
  for (const item of summary.groups.filtered) {
    const reason = filterReasonCategory(item);
    reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
  }
  if (selectedFilterReason !== 'all' && !reasonCounts[selectedFilterReason]) {
    selectedFilterReason = 'all';
    runResultPages.filtered = 1;
  }
  const reasonButtons = $('runFilterReasons');
  const focusedReason = document.activeElement?.dataset?.filterReason;
  reasonButtons.hidden = key !== 'filtered';
  reasonButtons.replaceChildren();
  if (key === 'filtered') {
    for (const [reason, caption] of FILTER_REASON_CATEGORIES) {
      if (reason !== 'all' && !reasonCounts[reason]) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.filterReason = reason;
      button.textContent = caption + ' ' + (reasonCounts[reason] || 0);
      button.setAttribute('aria-pressed', String(reason === selectedFilterReason));
      button.addEventListener('click', () => {
        selectedFilterReason = reason;
        runResultPages.filtered = 1;
        renderRunResults(latestRunOutcomes);
        [...reasonButtons.children].find(node => node.dataset.filterReason === reason)?.focus();
      });
      reasonButtons.appendChild(button);
    }
    if (focusedReason) [...reasonButtons.children].find(node => node.dataset.filterReason === focusedReason || node.dataset.filterReason === selectedFilterReason)?.focus();
    if (selectedFilterReason !== 'all') {
      items = items.filter(item => filterReasonCategory(item) === selectedFilterReason);
      label += ' / ' + FILTER_REASON_CATEGORIES.find(([reason]) => reason === selectedFilterReason)[1];
    }
  }
  const pageCount = Math.max(1, Math.ceil(items.length / RUN_RESULT_PAGE_SIZE));
  runResultPages[key] = Math.min(runResultPages[key], pageCount);
  const start = (runResultPages[key] - 1) * RUN_RESULT_PAGE_SIZE;
  $('runResultCategoryHeading').textContent = label + ' · ' + items.length + ' 个';
  $('runResultRange').textContent = items.length
    ? '显示 ' + (start + 1) + '–' + Math.min(start + RUN_RESULT_PAGE_SIZE, items.length) + ' / ' + items.length + ' 个' : '0 个岗位';
  $('runResultPage').textContent = items.length ? '第 ' + runResultPages[key] + ' / ' + pageCount + ' 页' : '暂无可翻页记录';
  $('runResultPrevious').disabled = runResultPages[key] === 1 || !items.length;
  $('runResultNext').disabled = runResultPages[key] === pageCount || !items.length;
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'run-result-empty';
    empty.textContent = summary.total ? '本轮没有' + label + '记录，可以点击其他分类查看。' : '暂无投递结果。执行任务后，可在这里按分类查看岗位及原因。';
    list.appendChild(empty);
  }
  for (const item of items.slice(start, start + RUN_RESULT_PAGE_SIZE)) {
    const raw = rawItems.get(item.jobId);
    const row = document.createElement('article');
    row.className = 'run-result-item state-' + key;
    const heading = document.createElement('div');
    heading.className = 'run-result-item-heading';
    const name = document.createElement('b');
    name.textContent = [item.jobName, item.company].filter(Boolean).join(' · ');
    const time = document.createElement('time');
    time.textContent = item.updatedAt ? new Date(item.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    heading.append(name, time);
    const reason = document.createElement('p');
    const sourceReason = String(raw?.reason || item.reason || '');
    const reasonLabel = key === 'filtered' ? RunFunnel.reasonLabel(item.reasonCode, sourceReason) : '';
    const detail = key === 'filtered' ? (raw?.detail || runFilterDetails.get(item.jobId) || '具体依据：未保存') : '';
    reason.textContent = [...new Set([reasonLabel, sourceReason, detail].filter(Boolean))].join(' · ') || item.label;
    row.append(heading, reason);
    if (key === 'filtered') {
      for (const text of ['岗位原薪资：' + (raw?.salary || '未保存'), '筛选当时条件：' + (raw?.filterCondition || '未保存')]) {
        const info = document.createElement('p');
        info.textContent = text;
        row.appendChild(info);
      }
    }
    const receipt = latestDeliveryReceipts.find(receipt => receipt.jobKey === item.jobId);
    const stepLabels = { contact: '建立联系', target: '目标会话', greeting: '招呼语', resume: '附件简历', images: '图片简历', record: '投递记录' };
    const steps = Object.keys(stepLabels).map(name => receipt?.steps.find(step => step.name === name))
      .filter(step => step && step.status !== 'not_requested');
    const greeting = key === 'succeeded' ? item.greeting : '';
    if (greeting || steps.length) {
      const details = document.createElement('details');
      details.dataset.jobId = item.jobId;
      details.open = runResultOpenDetails.has(item.jobId);
      const caption = document.createElement('summary');
      caption.textContent = '查看详情';
      const body = document.createElement('div');
      body.className = 'run-result-detail-body';
      if (greeting) {
        const title = document.createElement('strong');
        title.textContent = '已发送招呼语';
        const text = document.createElement('p');
        text.textContent = greeting;
        body.append(title, text);
      }
      if (steps.length) {
        const title = document.createElement('strong');
        title.textContent = '发送步骤';
        body.appendChild(title);
        const summary = document.createElement('div');
        summary.className = 'run-result-step-summary';
        steps.forEach(step => {
          const item = document.createElement('span');
          item.className = 'run-result-step state-' + step.status;
          const confirmedLabel = step.name === 'record' ? '已保存'
            : ['greeting', 'resume', 'images'].includes(step.name) ? '已发送' : '已确认';
          const statusLabel = step.status === 'confirmed' ? confirmedLabel : step.status === 'uncertain' ? '待确认' : step.statusLabel;
          item.textContent = stepLabels[step.name] + '：' + statusLabel;
          summary.appendChild(item);
        });
        body.appendChild(summary);
        const problems = steps.filter(step => ['failed', 'uncertain'].includes(step.status));
        const reasons = problems.filter(step => step.error).map(step => stepLabels[step.name] + '：' + step.error);
        if (problems.length && !reasons.length && receipt.reason) reasons.push(receipt.reason);
        for (const text of [...new Set(reasons)]) {
          const reason = document.createElement('p');
          reason.className = 'run-result-step-reason';
          reason.textContent = text;
          body.appendChild(reason);
        }
      }
      details.append(caption, body);
      row.appendChild(details);
    }
    list.appendChild(row);
  }
}
for (const [key] of RUN_RESULT_CATEGORIES) {
  $('runResultCategory_' + key).addEventListener('click', () => {
    selectedRunResultCategory = key;
    renderRunResults(latestRunOutcomes);
  });
}
$('runResultPrevious').addEventListener('click', () => {
  runResultPages[selectedRunResultCategory]--;
  renderRunResults(latestRunOutcomes);
});
$('runResultNext').addEventListener('click', () => {
  runResultPages[selectedRunResultCategory]++;
  renderRunResults(latestRunOutcomes);
});
$('retryFailedDeliveries').addEventListener('click', async () => {
  const button = $('retryFailedDeliveries');
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'RETRY_FAILED_DELIVERIES' });
    if (!response?.ok) throw new Error(response?.error || '无法开始重试');
    addLog(`正在重试 ${response.count} 个明确失败岗位；结果不确定的岗位未加入队列`, 'info');
    setRunning(true);

  } catch (error) {
    $('runResultNextAction').textContent = '重试未启动：' + userFacingExtensionError(error);
    addLog('失败项重试未启动：' + userFacingExtensionError(error), 'error');
    button.disabled = false;
  }
});

function renderUncertainRecovery(response) {
  const panel = $('uncertainRecovery');
  if (!panel) return;
  const receipt = response?.activeReceipt
    ? DeliveryUiState.normalizeReceipt(response.activeReceipt.checkpoint || response.activeReceipt, response.activeReceipt.outcome)
    : null;
  const sendWasAttempted = receipt && ['contact', 'target', 'greeting', 'resume', 'images'].includes(receipt.activeStep);
  const uncertain = response?.phase === 'paused' && sendWasAttempted && ['uncertain', 'failed', 'running'].includes(receipt.status);
  activeRecoveryReceipt = uncertain ? receipt : null;
  panel.hidden = !uncertain;
  if (!uncertain) return;
  const step = receipt.steps.find(item => item.name === receipt.activeStep);
  $('uncertainRecoveryTitle').textContent = `需要核对：${receipt.jobName}${receipt.company ? ` · ${receipt.company}` : ''}`;
  $('uncertainRecoveryDetail').textContent = step
    ? `${step.label}的页面结果尚未确认。剩余岗位保持暂停，不会自动重复发送。`
    : '当前岗位的页面结果尚未确认。剩余岗位保持暂停，不会自动重复发送。';
  $('uncertainRecoveryEvidence').textContent = receipt.reason || response.blocker || '请打开对应会话，确认实际结果后再选择下一步。';
  $('openRecoveryTarget').disabled = !receipt.chatUrl;
  const cannotManuallyConfirm = receipt.activeStep === 'target';
  $('confirmRecoverySent').hidden = cannotManuallyConfirm;
  $('confirmRecoverySent').textContent = receipt.activeStep === 'contact' ? '我确认已建立联系' : '我确认已经完成';
  $('retryRecoveryStep').textContent = cannotManuallyConfirm ? '重新检查目标会话' : '我确认未完成，重试';
}

const EXECUTOR_PHASE_LABELS = {
  idle: '就绪', collecting: '收集中...', screening: '筛选中...', review: '待挑选',
  preparing: '预生成中...', delivering: '投递中...', paused: '已暂停', done: '完成',
};
let lastExecutorSnapshotPhase = '';
let executorSnapshotVersion = 0;
let executorActivityVersion = 0;
let clearRunViewBusy = false;
let clearRunViewBackendReason = '正在读取运行状态…';
let clearRunViewHasRecords = false;

function renderClearRunViewAction() {
  const reason = clearRunViewBusy ? '正在清空…'
    : lastExecutorSnapshotPhase === 'paused' ? '本轮已暂停，仍可继续，不能清空'
      : runningUiState || lastExecutorSnapshotPhase === 'review' ? '本轮尚未结束，不能清空'
      : latestRunOutcomes.some(item => item.status === 'uncertain') ? '仍有待确认的发送结果，请先核对'
        : clearRunViewBackendReason || (!clearRunViewHasRecords && !latestRunOutcomes.length && !lastRunEndReason ? '暂无本轮记录' : '');
  $('clearRunView').disabled = Boolean(reason);
  $('clearRunView').title = reason;
  $('clearRunViewStatus').textContent = reason || '只清空本轮展示，保留今日统计、投递历史和日志。';
}

function resetClearedRunView() {
  executorSnapshotVersion++;
  lastExecutorSnapshotPhase = 'idle';
  lastRunEndReason = '';
  clearRunViewHasRecords = false;
  selectedRunResultCategory = 'succeeded';
  for (const [key] of RUN_RESULT_CATEGORIES) runResultPages[key] = 1;
  selectedFilterReason = 'all';
  runResultOpenDetails.clear();
  runFilterDetails.clear();
  latestRunOutcomes = [];
  renderRunFunnel(null, 0, []);
  renderRunResults([]);
  $('phaseText').textContent = '就绪';
  $('progText').textContent = '';
  renderExecutorCurrentJob(null, 'idle');
  renderRuntimeEligibility('idle', '');
}

$('clearRunView').addEventListener('click', async () => {
  let failure = '';
  const activityVersion = executorActivityVersion;
  clearRunViewBusy = true;
  executorSnapshotVersion++;
  renderClearRunViewAction();
  try {
    const response = await chrome.runtime.sendMessage({ type: 'CLEAR_RUN_VIEW' });
    if (!response?.ok) throw new Error(response?.error || '未能清空记录');
    if (activityVersion === executorActivityVersion) resetClearedRunView();
    refreshExecutorSnapshot();
  } catch (error) {
    failure = '清空失败：' + userFacingExtensionError(error);
  } finally {
    clearRunViewBusy = false;
    renderClearRunViewAction();
    if (failure) $('clearRunViewStatus').textContent = failure;
  }
});

function refreshExecutorSnapshot() {
  const requestVersion = ++executorSnapshotVersion;
  try {
    chrome.runtime.sendMessage({ type: 'GET_STATE' }, response => {
      if (requestVersion !== executorSnapshotVersion) return;
      const error = chrome.runtime.lastError;
      if (error || !response?.phase) {
        executorSnapshotError = userFacingExtensionError(error, '后台未返回运行状态。');
        renderRunEligibility();
        return;
      }
      executorSnapshotError = '';
      const previousPhase = lastExecutorSnapshotPhase;
      lastExecutorSnapshotPhase = response.phase || '';
      clearRunViewBackendReason = response.clearRunViewReason || '';
      clearRunViewHasRecords = Boolean(response.funnel || response.outcomes?.length || response.progress?.label);
      const queue = Array.isArray(response.queue) ? response.queue : [];
      const current = queue[Number(response.queueIndex) || 0] || null;
      $('phaseText').textContent = EXECUTOR_PHASE_LABELS[response.phase] || response.phase || '就绪';
      renderRunFunnel(response.funnel, queue.length, response.outcomes);
      renderExecutorCurrentJob(current, response.phase);
      renderRuntimeEligibility(response.phase, response.blocker);
      renderDeliveryReceipts(response.receipts);
      renderNonDeliveryOutcomes(response.outcomes, []);
      renderUncertainRecovery(response);
      renderRunResults(response.outcomes);

      $('progText').textContent = response.progress ? DeliveryUiState.formatProgress(response.progress) : '';
      if (response.phase === 'review') {
        const shouldHydrateReview = $('reviewCard').hidden || reviewQueue.length !== queue.length;
        if (shouldHydrateReview) showReviewList(queue, response.funnel, [], response.outcomes, {
          focus: previousPhase !== 'review',
          dryRun: response.runKind === 'dry_run',
          greetingMeta: response.greetingMeta,
        });
        else applyReviewActionState('review', queue.length);
        return;
      }
      applyReviewActionState(response.phase, queue.length);
      if (['collecting', 'screening', 'preparing', 'delivering', 'paused'].includes(response.phase)) {
        setRunning(true);
        $('btnPause').textContent = response.phase === 'paused' ? '继续' : '暂停';
      } else if (response.phase === 'done' || response.phase === 'idle') {
        setRunning(false);
      }
      renderClearRunViewAction();
    });
  } catch (error) {
    executorSnapshotError = userFacingExtensionError(error, '无法连接扩展后台。');
    renderRunEligibility();
  }
}

function renderRuntimeEligibility(phase, blocker) {
  lastExecutorSnapshotPhase = phase || '';
  if ($('runActionFeedback').textContent === '正在恢复…') setRunActionFeedback();
  const reason = String(blocker || '').trim();
  $('runtimeCard').classList.toggle('is-sticky', ['collecting', 'screening', 'preparing', 'delivering', 'paused', 'review'].includes(phase));
  const safetyPause = /验证码|安全验证|账号风险|发送不确定|结果不确定/.test(reason);
  if (phase === 'paused') {
    runtimeEligibilityOverride = safetyPause
      ? { state: 'safety_pause', title: '投递已安全暂停', detail: reason || '请检查 BOSS 页面和账号状态。' }
      : { state: 'waiting', title: '投递已暂停', detail: reason || '队列已保留，可点击“继续”恢复。' };
  } else if (['collecting', 'screening', 'preparing', 'delivering'].includes(phase)) {
    runtimeEligibilityOverride = { state: 'waiting', title: EXECUTOR_PHASE_LABELS[phase], detail: '关闭侧边栏不会中断当前批次。' };
  } else if (phase === 'stopped') {
    runtimeEligibilityOverride = { state: 'ready', title: '本轮已停止', detail: lastRunEndReason || '已停止本轮任务；已保存的定时计划不受影响。' };
  } else if (phase === 'review') {
    runtimeEligibilityOverride = { state: 'waiting', title: '岗位已收集，等待挑选', detail: '在“挑选岗位”中选好后即可投递。' };
  } else {
    runtimeEligibilityOverride = null;
  }
  renderRunEligibility();
}

function setImmediateRunDisabled(disabled) {
  $('btnDeliverNow').disabled = disabled;
  $('btnDryRun').disabled = disabled;
}

function selectedInstantFlowMode() {
  return document.querySelector('input[name="instantFlowMode"]:checked')?.value || 'deliver';
}

function updateInstantFlowUi() {
  const autoDeliver = selectedInstantFlowMode() === 'deliver';
  $('btnDeliverNow').textContent = autoDeliver
    ? '收集、筛选并自动投递'
    : '收集岗位，由我挑选';
}

function updateTaskRunModeUi(options = {}) {
  const scheduled = $('runModeSchedule').checked;
  $('instantFlowModeList').hidden = scheduled;
  $('deliveryScheduleCard').hidden = !scheduled;
  $('instantRunPanel').hidden = scheduled;
  if (scheduled && options.enableDraft !== false) {
    $('deliveryScheduleEnabled').checked = true;
    markDeliveryScheduleDirty();
  }
}

document.querySelectorAll('input[name="instantFlowMode"]').forEach(input => {
  input.addEventListener('change', updateInstantFlowUi);
});
document.querySelectorAll('input[name="taskRunMode"]').forEach(input => {
  input.addEventListener('change', () => updateTaskRunModeUi());
});

function setRunning(run) {
  runningUiState = run;
  renderRunResults(latestRunOutcomes);
  updateInstantFlowUi();
  setImmediateRunDisabled(run);
  $('btnPause').disabled = !run;
  $('btnStop').disabled = !run;
  document.querySelectorAll('#publishedResumeCard textarea, #keyword, #city, #count, input[name="taskRunMode"], input[name="instantFlowMode"]').forEach(control => {
    control.disabled = run;
  });
  if (!run) renderConfigurationUi();
}

// 审核操作区只由运行阶段驱动，避免上一轮 disabled 状态污染下一轮。
// RUN_REVIEW_STATE_START
function resolveReviewActionState(phase, queueSize) {
  const count = Math.max(0, Number(queueSize) || 0);
  return {
    showReview: true,
    hasReviewQueue: phase === 'review' && count > 0,
    deliverDisabled: phase !== 'review' || count === 0,
  };
}

function applyReviewActionState(phase, queueSize) {
  const next = resolveReviewActionState(phase, queueSize);
  $('reviewCard').hidden = !next.showReview;
  $('btnDeliver').disabled = next.deliverDisabled;
  const actions = $('reviewActions');
  const emptyState = $('reviewEmptyState');
  const list = $('reviewList');
  const dryRunNotice = $('dryRunNotice');
  if (actions) actions.hidden = !next.hasReviewQueue;
  if (emptyState) emptyState.hidden = next.hasReviewQueue;
  if (list) list.hidden = !next.hasReviewQueue;
  const isDryRun = typeof reviewIsDryRun !== 'undefined' && reviewIsDryRun === true;
  if (dryRunNotice) dryRunNotice.hidden = !next.hasReviewQueue || !isDryRun;
  const reviewTab = $('workspaceTabReview');
  const reviewBadge = $('reviewTabBadge');
  if (reviewTab) reviewTab.setAttribute('aria-disabled', 'false');
  const available = next.hasReviewQueue ? Math.max(0, Number(queueSize) || 0) : 0;
  if (reviewBadge) reviewBadge.textContent = String(available);
  const countLabel = $('reviewCount');
  if (countLabel) countLabel.textContent = `${isDryRun && available ? '试运行 · ' : ''}${available} 个岗位`;
  $('reviewPane')?.classList.toggle('is-review-ready', next.hasReviewQueue);
}
// RUN_REVIEW_STATE_END

$('reviewEmptyAction').addEventListener('click', () => {
  setWorkspaceView('taskPane');
  $('quickApplyCard').scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

async function startImmediateRun(autoDeliver, options = {}) {
  setRunActionFeedback();
  try {
    await saveResumeContent();
    await saveCfg();
    setSaveStatus('success', '已保存');


  } catch (error) {
    const message = userFacingExtensionError(error, '配置保存失败，请重试');
    setSaveStatus('error', isExtensionContextInvalidated(error) ? '扩展已更新，请刷新网页' : '保存失败，无法开始');
    renderResumeContentStatus($('resumeTextInput').value, { error: message });
    setRunActionFeedback('无法开始投递：' + message);
    return addLog('无法开始投递：' + message, 'error');
  }
  renderConfigurationUi();
  const eligibility = renderRunEligibility();
  if (eligibility.state !== 'ready') {
    addLog(eligibility.title, 'warn');
    return;
  }
  reviewQueue = [];
  renderRunFunnel(null, 0);
  renderNonDeliveryOutcomes([], []);
  renderRunResults([]);
  applyReviewActionState('collecting', 0);
  setRunning(true);

  $('phaseText').textContent = '收集中...';
  renderRuntimeEligibility('collecting', '');
  addLog(options.dryRun
    ? '开始 3 岗位试运行：只收集、筛选和生成招呼语，不建立联系、不发送消息'
    : (autoDeliver
      ? '开始自动投递流程：收集和筛选后直接进入投递'
      : '开始收集岗位，筛选完成后可挑选岗位'), 'info');
  chrome.runtime.sendMessage({ type: options.dryRun ? 'START_DRY_RUN' : 'START_COLLECT', autoDeliver }, response => {
    if (!chrome.runtime.lastError && response?.ok) return;
    const error = response?.error || chrome.runtime.lastError?.message || '后台未响应';
    setRunning(false);
    renderRuntimeEligibility('idle', '');
    $('phaseText').textContent = '未启动';
    renderExecutorCurrentJob(null, 'idle');
    setRunActionFeedback('无法开始收集：' + error);
    addLog('无法开始收集：' + error, 'error');
  });
}

$('btnDeliverNow').addEventListener('click', () => startImmediateRun(selectedInstantFlowMode() === 'deliver'));
$('btnDryRun').addEventListener('click', () => startImmediateRun(false, { dryRun: true }));
$('btnSyncDesktop')?.addEventListener('click', async () => {
  const button = $('btnSyncDesktop');
  const status = $('syncDesktopStatus');
  button.disabled = true;
  if (status) status.textContent = '同步中…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'SYNC_DESKTOP_HISTORY', force: true });
    if (!response?.ok) throw new Error(response?.error || '同步失败');
    if (response.offline) {
      if (status) status.textContent = '桌面端 localhost:5001 未启动或不可访问';
    } else if (!response.total) {
      if (status) status.textContent = '本地暂无可同步的已投递记录';
    } else {
      if (status) status.textContent = `已同步 ${response.synced}/${response.total} 条到 localhost:5001`;
      addLog(`已同步 ${response.synced}/${response.total} 条投递记录到桌面端`, 'success');
    }
  } catch (error) {
    const message = userFacingExtensionError(error, '同步失败');
    if (status) status.textContent = message;
    addLog('同步到桌面端失败：' + message, 'error');
  } finally {
    button.disabled = false;
  }
});
$('btnScanChatFollowUp')?.addEventListener('click', async () => {
  const button = $('btnScanChatFollowUp');
  const status = $('chatFollowUpStatus');
  button.disabled = true;
  if (status) status.textContent = '正在启动沟通列表补发…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'START_CHAT_FOLLOW_UP_SCAN' });
    if (!response?.ok) throw new Error(response?.error || '未能启动沟通列表补发');
    if (status) status.textContent = '已在后台开始扫描沟通列表，进度与结果请看运行条与日志。';
    addLog('已启动沟通列表补发扫描', 'info');
  } catch (error) {
    const message = userFacingExtensionError(error, '未能启动沟通列表补发');
    if (status) status.textContent = message;
    addLog('沟通列表补发未启动：' + message, 'error');
  } finally {
    button.disabled = false;
  }
});
$('runEligibilityAction').addEventListener('click', event => {
  const target = event.currentTarget.dataset.target;
  if (target) focusConfigurationTarget(target);
});

$('btnPause').addEventListener('click', async () => {
  const button = $('btnPause');
  const isPausing = button.textContent === '暂停';
  setRunActionFeedback();
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: isPausing ? 'PAUSE' : 'RESUME' });
    if (!response?.ok) throw new Error(response?.error || (isPausing ? '暂停失败' : '继续失败'));
    button.textContent = isPausing ? '继续' : '暂停';
    if (isPausing) { $('phaseText').textContent = '已暂停'; renderRuntimeEligibility('paused', '用户暂停'); }
    else {
      $('phaseText').textContent = '正在恢复…';
      setRunActionFeedback('正在恢复…');
      refreshExecutorSnapshot();
    }
  } catch (error) {
    const message = (isPausing ? '暂停失败：' : '继续失败：') + userFacingExtensionError(error);
    setRunActionFeedback(message);
    addLog(message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('btnStop').addEventListener('click', async () => {
  const button = $('btnStop');
  setRunActionFeedback();
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'STOP' });
    if (!response?.ok) throw new Error(response?.error || '停止失败');
    applyReviewActionState('stopped', reviewQueue.length);
    setRunning(false);
    $('phaseText').textContent = '本轮已停止';
    renderRuntimeEligibility('stopped', '');
  } catch (error) {
    button.disabled = false;
    setRunActionFeedback('停止失败：' + userFacingExtensionError(error));
    addLog('停止失败：' + userFacingExtensionError(error), 'error');
  }
});

async function resolveUncertainDelivery(decision) {
  const labels = {
    confirmed: '已按你的核对结果继续剩余岗位',
    retry: '已重置当前步骤，将在重新验证后重试',
    skip: '已跳过当前岗位，继续处理剩余岗位',
  };
  const buttons = [$('confirmRecoverySent'), $('retryRecoveryStep'), $('skipRecoveryJob')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    const response = await chrome.runtime.sendMessage({ type: 'RESOLVE_UNCERTAIN_DELIVERY', decision });
    if (!response?.ok) throw new Error(response?.error || '未能处理当前暂停状态');
    addLog(labels[decision] || '已处理暂停状态', 'success');
    await refreshExecutorSnapshot();
  } catch (error) {
    addLog('处理失败：' + userFacingExtensionError(error, '请重新核对后再试'), 'error');
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

$('openRecoveryTarget').addEventListener('click', async () => {
  if (!activeRecoveryReceipt?.chatUrl) return addLog('当前没有可打开的目标会话地址', 'warn');
  try {
    await chrome.tabs.create({ url: activeRecoveryReceipt.chatUrl, active: true });
    addLog('已打开待核对会话；确认实际发送结果后再选择下一步', 'info');
  } catch (error) {
    addLog('打开会话失败：' + userFacingExtensionError(error), 'error');
  }
});
$('confirmRecoverySent').addEventListener('click', () => resolveUncertainDelivery('confirmed'));
$('retryRecoveryStep').addEventListener('click', () => resolveUncertainDelivery('retry'));
$('skipRecoveryJob').addEventListener('click', () => {
  if (!window.confirm('确定跳过当前岗位吗？该岗位本轮不会再次自动尝试。')) return;
  resolveUncertainDelivery('skip');
});

// ── 审核确认 ──
let reviewQueue = [];
let reviewGreetingMeta = {};

function showReviewList(queue, filterStats, filterSamples, outcomes, options = {}) {
  reviewQueue = queue;
  reviewGreetingMeta = options.greetingMeta || {};
  reviewIsDryRun = options.dryRun === true;
  applyReviewActionState('review', queue.length);
  setRunning(false);
  if (queue.length) {
    setImmediateRunDisabled(true);
    $('btnPause').disabled = true;
    $('btnStop').disabled = false;
  }
  $('phaseText').textContent = '待挑选';
  $('reviewCount').textContent = reviewIsDryRun ? `试运行 · ${queue.length} 个岗位` : `${queue.length} 个岗位`;
  $('dryRunNotice').hidden = !reviewIsDryRun;
  $('selAll').checked = true;
  renderRunFunnel(filterStats, queue.length, outcomes);
  renderNonDeliveryOutcomes(outcomes, filterSamples);
  renderRunResults(outcomes);
  renderReviewList();
  if (options.focus !== false) focusReviewCard();
}

function renderReviewList(filtered) {
  const list = filtered || reviewQueue;
  const escapeHtml = DesktopBridge.escapeHtml;

  // 按公司聚合：同公司多岗位折叠显示
  const companyGroups = {};
  const companyOrder = [];
  for (const j of list) {
    const key = (j.company || '未知').replace(/\s/g, '');
    if (!companyGroups[key]) { companyGroups[key] = []; companyOrder.push(key); }
    companyGroups[key].push(j);
  }

  let html = '';
  for (const key of companyOrder) {
    const jobs = companyGroups[key];
    const company = escapeHtml(jobs[0].company || '未知');
    if (jobs.length > 1) {
      html += '<details class="company-group"><summary class="company-group-header">' + company + '（' + jobs.length + ' 个岗位）</summary>';
      html += '<div class="company-group-body">';
    }
    for (const j of jobs) {
      const i = reviewQueue.indexOf(j);
      const score = j.matchScore || 0;
      const match = j.matchEvidence;
      const matchLabel = match ? `本地关键词匹配 ${score} 分` : (match === null ? '本地关键词匹配未启用或无关键词' : `本地关键词匹配 ${score} 分 · 旧记录未保留依据`);
      const matchDetails = match
        ? (match.hits || []).map(hit => escapeHtml(hit.word) + '（' + escapeHtml((hit.sources || []).join('、')) + '）').join('；') || '未命中关键词'
        : '';
      const bossBadge = j.isBoss ? '<span class="review-direct-badge">直招</span>' : '';
      const requirementMeta = [
        j.salary,
        SalaryPolicy.parse(j.salary) ? '' : '薪资待确认（未判定符合范围）',
        j.location || j.city,
        j.experience ? '经验 ' + j.experience : '',
        j.education ? '学历 ' + j.education : '',
      ].filter(Boolean).map(escapeHtml).join(' · ');
      const recruiter = [j.hrName, j.hrTitle].filter(Boolean).join(' ');
      const contextMeta = [
        j.company,
        recruiter ? '招聘者 ' + recruiter : '',
        j.activeTime ? '活跃 ' + j.activeTime : '',
      ].filter(Boolean).map(escapeHtml).join(' · ');
      const tags = [...new Set([...(j.skills || []), ...(j.tags || [])].filter(Boolean))].slice(0, 4);
      const tagHtml = tags.length
        ? '<span class="review-tags">' + tags.map(tag => '<span>' + escapeHtml(tag) + '</span>').join('') + '</span>'
        : '';
      html += '<label class="review-item">' +
        '<input type="checkbox" class="review-cb" data-idx="' + i + '" checked>' +
        '<span class="review-item-body">' +
        '<span class="review-title"><b>' + escapeHtml(j.name || '未知') + '</b>' + bossBadge + '</span>' +
        (requirementMeta ? '<span class="review-primary-meta">' + requirementMeta + '</span>' : '') +
        (contextMeta ? '<span class="review-context-meta">' + contextMeta + '</span>' : '') +
        tagHtml +
        '<details class="review-keyword-details"><summary>关键词排序依据（非适配结论）</summary><span class="review-context-meta">' + escapeHtml(matchLabel) + '</span>' +
        (match ? '<span class="review-context-meta">依据：' + matchDetails + (match.penalty ? '；弱项扣分 ' + escapeHtml(String(match.penalty)) : '') + '</span>' : '') +
        '</details>' +
        (reviewIsDryRun ? '<details class="review-keyword-details" open><summary>招呼语预览（基于卡片资料）</summary><span class="debug-reply">' + escapeHtml(j.greeting || j.generatedGreeting || '本岗位未生成招呼语，可使用“AI 服务 → 完整 JD 招呼语预览”单独检验。') + '</span>' + ((reviewGreetingMeta[j.id]?.references || []).length ? '<p class="field-help">本次参考（模型标注，可对照正文）：' + reviewGreetingMeta[j.id].references.map(ref => escapeHtml('原文「' + ref.quote + '」→ 正文「' + ref.excerpt + '」')).join('；') + '</p>' : '') + '</details>' : '') +
        '<span class="review-item-actions"><span class="review-context-meta">投递前才进行完整 JD 适配判断</span>' +
        '<button class="btn-sm analyze-btn" data-idx="' + i + '">卡片资料分析</button></span>' +
        '</span></label>';
    }
    if (jobs.length > 1) html += '</div></details>';
  }

  $('reviewList').innerHTML = html || '<div style="color:#888;text-align:center;padding:12px;">无匹配岗位</div>';

  $('reviewList').querySelectorAll('.review-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      updateSelAll();
    });
  });
  // JD 分析按钮
  $('reviewList').querySelectorAll('.analyze-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const idx = parseInt(btn.dataset.idx);
      const job = reviewQueue[idx];
      if (!job) return;
      btn.disabled = true;
      let status = btn.parentElement.querySelector('[role="status"]');
      if (!status) { status = document.createElement('span'); status.setAttribute('role', 'status'); btn.parentElement.appendChild(status); }
      status.textContent = '正在分析卡片资料…';
      try { await analyzeJD(job, btn); status.textContent = '分析已完成'; }
      catch (error) { status.textContent = '分析失败：' + userFacingExtensionError(error); }
      finally { btn.disabled = false; }
    });
  });
}
async function analyzeJD(job, returnFocus) {
  addLog('分析中: ' + (job.name || ''), 'info');

  // 构建请求体：用户导入的纯文本优先，旧发布包仅作兼容回退。
  const resumeStorage = await chrome.storage.local.get([
    'resumeText', 'resumeAnalysis', 'publishedResumeText', 'publishedResumeAnalysis',
  ]);
  const body = JSON.stringify({
    job_title: job.name || '',
    company: job.company || '',
    description: job.jdText || (job.tags || []).join('、'),
    resume_text: String(resumeStorage.resumeText || resumeStorage.publishedResumeText || '').trim(),
    resume_analysis: resumeStorage.resumeAnalysis || resumeStorage.publishedResumeAnalysis || '',
  });

  const apiKey = $('aiApiKey').value.trim();
  if (!apiKey) throw new Error('请先在 AI 服务中配置 API Key');
  const apiUrl = $('aiApiUrl').value.trim() || 'https://api.deepseek.com/v1/chat/completions';
  const model = selectedAIModel();

  try {
    const req = JSON.parse(body);
    const hasResume = req.resume_text && req.resume_text.length > 10;
    const sys = '你是求职辅导专家。分析岗位JD' + (hasResume ? '并对比求职者简历' : '') + '，输出严格JSON。';
    const user = (hasResume
      ? '## 求职者简历\n' + req.resume_text.slice(0, 2000) + '\n\n' + (req.resume_analysis ? '## 简历分析\n' + req.resume_analysis.slice(0, 600) + '\n\n' : '')
      : '')
      + '## 岗位信息\n- 公司: ' + req.company + '\n- 职位: ' + req.job_title + '\n- JD: ' + req.description.slice(0, 2000)
      + '\n\n## 输出格式（严格JSON，不要markdown）\n{"match_score":85,"decision":"建议投递","key_skills":["技能1"],"gap":"缺口","advice":"建议","summary":"总结","reasons":["理由"],"risks":["风险"],"suggested_questions":["追问1"]}';

    const resp = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify(AIResponseAdapter.requestBody(apiUrl, model,
        [{ role: 'system', content: sys }, { role: 'user', content: user }], 800, 0.3)),
      signal: AbortSignal.timeout(25000),
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    const raw = AIResponseAdapter.requireText(data);
    // 解析 JSON
    let result = null;
    try { result = JSON.parse(raw); } catch (e) {
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) { try { result = JSON.parse(m[0]); } catch (e2) {} }
    }
    if (result) {
      if (returnFocus) returnFocus.disabled = false;
      showJdReport(job, result, false, returnFocus);
    } else {
      throw new Error('AI 返回格式无法识别，请重试');
    }
  } catch (e) {
    addLog('JD分析失败: ' + e.message, 'error');
    throw e;
  }
}

function showJdReport(job, d, cached, returnFocus = document.activeElement) {
  const report = '【匹配评分】' + (d.match_score || '?') + '/100 ' + (d.decision || '') + '\n' +
    '【关键技能】' + (d.key_skills || []).join('、') + '\n' +
    '【技能缺口】' + (d.gap || '无') + '\n' +
    '【投递建议】' + (d.advice || '无') + '\n' +
    '【匹配理由】' + (d.reasons || []).join('；') + '\n' +
    '【风险提示】' + (d.risks || []).join('；') + '\n' +
    '【建议追问】' + (d.suggested_questions || []).map((q, i) => (i + 1) + '. ' + q).join('\n');
  const overlay = document.createElement('dialog');
  overlay.className = 'report-overlay';
  overlay.setAttribute('aria-labelledby', 'jdReportTitle');
  const box = document.createElement('div');
  box.className = 'report-box';
  const title = document.createElement('h3');
  title.id = 'jdReportTitle';
  title.tabIndex = -1;
  title.textContent = '卡片资料分析：' + (job.name || '未知岗位');
  const content = document.createElement('pre');
  content.className = 'report-content';
  content.textContent = '仅供挑选参考：可能只有卡片标签，简历最多使用前 2000 字，未包含补充说明；不代表投递前完整 JD 适配结论。\n\n' + report + (cached ? '\n\n(缓存结果)' : '');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '关闭';
  box.append(title, content, close);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  close.addEventListener('click', () => overlay.close());
  // 只读报告仅有关闭按钮，Tab 与 Shift+Tab 均保持在对话框内。
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); close.focus(); }
  });
  overlay.addEventListener('close', () => {
    overlay.remove();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }, { once: true });
  overlay.addEventListener('click', e => {
    const rect = overlay.getBoundingClientRect();
    if (e.target === overlay && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) overlay.close();
  });
  overlay.showModal();
  title.focus();
  addLog('JD分析完成: ' + (d.match_score || '?') + '/100', 'success');
}

function updateSelAll() {
  const cbs = $('reviewList').querySelectorAll('.review-cb');
  const allChecked = Array.from(cbs).every(c => c.checked);
  $('selAll').checked = allChecked;
}

$('selAll').addEventListener('change', () => {
  $('reviewList').querySelectorAll('.review-cb').forEach(cb => { cb.checked = $('selAll').checked; });
});

function selectedReviewJobs() {
  const cbs = $('reviewList').querySelectorAll('.review-cb');
  const selected = [];
  cbs.forEach(cb => {
    if (cb.checked) {
      const idx = parseInt(cb.dataset.idx);
      if (idx >= 0 && idx < reviewQueue.length) selected.push(reviewQueue[idx]);
    }
  });
  return selected;
}

async function startSelectedDelivery(selected) {
  setRunActionFeedback();
  if (!selected.length) return addLog('请至少勾选一个岗位', 'warn');
  const button = $('btnDeliver');
  button.disabled = true;
  button.textContent = '正在启动…';

  const preGenerated = selected.filter(job => job.greetingApproved && String(job.greeting || '').trim()).length;
  addLog('投递 ' + selected.length + ' 个岗位：' + preGenerated + ' 个已预生成，其余读取完整 JD 后现场生成', 'info');
  setRunning(true);
  $('phaseText').textContent = '投递中...';
  applyReviewActionState('delivering', selected.length);
  chrome.runtime.sendMessage({ type: 'START_DELIVER', queue: selected }, response => {
    if (chrome.runtime.lastError || !response?.ok) {
      setRunning(false);
      applyReviewActionState('review', reviewQueue.length);
      $('phaseText').textContent = '待挑选';
      setRunActionFeedback('启动投递失败：' + (response?.error || chrome.runtime.lastError?.message || '未知错误'));
      addLog('启动投递失败：' + (response?.error || chrome.runtime.lastError?.message || '未知错误'), 'error');
      button.disabled = false;
      button.textContent = '投递选中岗位';
      return;
    }
    button.textContent = '投递选中岗位';
  });
}

$('btnDeliver').addEventListener('click', () => {
  const selected = selectedReviewJobs();
  startSelectedDelivery(selected);
});

// 接收 Background 消息
chrome.runtime?.onMessage?.addListener(msg => {
  if (msg.type === 'HIGH_INTENT_HANDOFF_UPDATED' || msg.type === 'AUTO_REPLY_OPERATIONS_UPDATED') refreshAutoReplyOperations();
  if (msg.type === 'DELIVERY_SCHEDULE_UPDATED') refreshDeliveryScheduleStatus().catch(() => {});
  if (msg.type === 'DELIVERY_SCHEDULE_STARTED') {
    const resumed = msg.action === 'resume';
    const groupSummary = Array.isArray(msg.groups) && msg.groups.length ? msg.groups.slice(0, 2).join('、') : '岗位任务';
    showScheduleStartToast(
      resumed ? '定时计划已恢复' : '定时计划已开始',
      resumed ? '正在继续投递保留岗位' : `正在启动“${groupSummary}”任务`,
    );
    refreshDeliveryScheduleStatus().catch(() => {});
  }
  if (msg.type === 'LOG') { addLog(msg.text, msg.level, msg.category, msg.at); }
  if (msg.type === 'RUN_VIEW_CLEARED') {
    resetClearedRunView();
    refreshExecutorSnapshot();
  }
  if (msg.type === 'PHASE') {
    executorActivityVersion++;
    executorSnapshotVersion++;
    lastExecutorSnapshotPhase = msg.phase;
    $('phaseText').textContent = EXECUTOR_PHASE_LABELS[msg.phase] || msg.phase;
    renderExecutorCurrentJob(msg.currentJob, msg.phase);
    renderRuntimeEligibility(msg.phase, msg.blocker);
    renderRunFunnel(msg.funnel, reviewQueue.length, msg.outcomes);
    if (Array.isArray(msg.outcomes)) {
      renderNonDeliveryOutcomes(msg.outcomes, []);
      renderRunResults(msg.outcomes);
    }

    if (msg.phase === 'done' || msg.phase === 'idle') setRunning(false);
    if (msg.phase === 'collecting' || msg.phase === 'screening' || msg.phase === 'preparing' || msg.phase === 'delivering') {
      setRunning(true);
      $('btnPause').textContent = '暂停';
      applyReviewActionState(msg.phase, reviewQueue.length);
    }
    // 暂停：保持运行按钮可用，暂停按钮显示"继续"
    if (msg.phase === 'paused') {
      setRunning(true);
      $('btnPause').textContent = '继续';
    }
    refreshDeliveryScheduleStatus().catch(() => {});
    refreshExecutorSnapshot();
  }
  if (msg.type === 'PROGRESS') {
    $('progText').textContent = DeliveryUiState.formatProgress(msg);
  }
  if (msg.type === 'QUEUE_READY') {
    executorActivityVersion++;
    showReviewList(msg.queue, msg.filterStats, msg.filterSamples, msg.outcomes, {
      dryRun: msg.dryRun === true,
      greetingMeta: msg.greetingMeta,
    });
    refreshDeliveryScheduleStatus().catch(() => {});
  }
  if (msg.type === 'PREPARATION_FAILED') {
    setRunning(false);
    applyReviewActionState('review', reviewQueue.length);
    $('phaseText').textContent = '待挑选';
    addLog('生成流程已停止：' + msg.error, 'error');
  }
  if (msg.type === 'DONE') {
    executorActivityVersion++;
    const noCandidates = !msg.stopped && !msg.ok && !msg.fail && !msg.skipped && !msg.funnel?.finalCandidates;
    $('phaseText').textContent = msg.stopped ? '已停止' : (msg.funnel?.endReason || (noCandidates ? '本轮无可投岗位' : '已完成'));
    renderExecutorCurrentJob(null, msg.stopped ? 'idle' : 'done');
    if (msg.stopped) {
      addLog('本轮任务已停止；投递历史和已保存的定时计划不受影响', 'warn');
    } else if (noCandidates) {
      addLog('本轮无可投岗位：请查看筛选结果中的排除原因。本轮没有发送消息。', 'warn');
    } else {
      addLog('投递完成：成功 ' + msg.ok + ' | 跳过 ' + (msg.skipped || 0) + ' | 失败 ' + msg.fail, msg.ok > 0 ? 'success' : 'warn');
    }
    renderRunFunnel(msg.funnel, 0, msg.outcomes);
    renderNonDeliveryOutcomes(msg.outcomes, []);
    renderRunResults(msg.outcomes);
    reviewQueue = [];
    applyReviewActionState('done', 0);
    setRunning(false);
    renderRuntimeEligibility(msg.stopped ? 'stopped' : 'done', '');

    refreshDeliveryScheduleStatus().catch(() => {});
  }
});

// ── 简历纯文本：直接粘贴或导入 MD/TXT，不扫描 PDF/Word ──
// resume-report-ui:start
let resumeReport = null;
let resumeReportText = '';
let resumeAnalysisBusy = false;

function displayResumeReport() {
  if (!resumeReport || resumeReportText !== $('resumeTextInput').value.trim()) return;
  const body = $('resumeReportBody');
  body.replaceChildren();
  for (const item of resumeReport.items) {
    const section = document.createElement('section');
    section.className = 'resume-report-item';
    const title = document.createElement('h3');
    title.textContent = item.summary;
    const quote = document.createElement('blockquote');
    quote.textContent = item.quote;
    section.append(title, quote);
    body.appendChild(section);
  }
  if (!$('resumeReportDialog').open) $('resumeReportDialog').showModal();
}

async function refreshResumeReport() {
  const text = $('resumeTextInput').value.trim();
  if (!hasExtensionRuntime() || !text) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_RESUME_ANALYSIS_REPORT', text });
    if ($('resumeTextInput').value.trim() !== text || resumeAnalysisBusy) return;
    if (!response?.ok) throw new Error(response?.error || '报告读取失败');
    resumeReport = response.report;
    resumeReportText = text;
    $('resumeAnalysisSummary').textContent = resumeReport ? resumeReport.items.slice(0, 2).map(item => item.summary).join('；') : '';
    $('resumeReportActions').hidden = !resumeReport;
    $('analyzeResumeBtn').hidden = !!resumeReport;
    $('resumeAnalysisStatus').textContent = resumeReport ? '分析已保存 · 生成招呼语时使用' : '待分析';
  } catch (error) {
    if ($('resumeTextInput').value.trim() === text) $('resumeAnalysisStatus').textContent = '报告读取失败：' + userFacingExtensionError(error);
  }
}

async function requestResumeAnalysis(force = false) {
  if (resumeAnalysisBusy) return;
  if (!hasExtensionRuntime()) { $('resumeAnalysisStatus').textContent = userFacingExtensionError(null); return; }
  if (!$('aiApiKey').value.trim()) {
    $('resumeAnalysisStatus').textContent = '请先在 AI 服务中配置连接；未分析不影响投递。';
    $('resumeAnalysisSettings').hidden = false;
    return;
  }
  const text = $('resumeTextInput').value.trim();
  if (!text) return;
  resumeAnalysisBusy = true;
  $('analyzeResumeBtn').disabled = true;
  $('reanalyzeResumeBtn').disabled = true;
  $('resumeAnalysisSettings').hidden = true;
  $('resumeAnalysisStatus').textContent = '正在分析…';
  try {
    await saveResumeContent();
    $('resumeAnalysisStatus').textContent = '正在分析…';
    const response = await chrome.runtime.sendMessage({ type: 'ANALYZE_RESUME_REPORT', text, force });
    if ($('resumeTextInput').value.trim() !== text) return;
    if (!response?.ok || !response.report) throw new Error(response?.error || '未获得分析报告');
    resumeReport = response.report;
    resumeReportText = text;
    $('resumeAnalysisSummary').textContent = resumeReport ? resumeReport.items.slice(0, 2).map(item => item.summary).join('；') : '';
    $('resumeReportActions').hidden = false;
    $('analyzeResumeBtn').hidden = true;
    $('resumeAnalysisStatus').textContent = '分析已保存 · 生成招呼语时使用';
    displayResumeReport();
  } catch (error) {
    if ($('resumeTextInput').value.trim() === text) $('resumeAnalysisStatus').textContent = '分析失败：' + userFacingExtensionError(error) + (resumeReport && resumeReportText === text ? '；已有成功报告仍可查看。' : '；可以重试，不影响投递。');
  } finally {
    resumeAnalysisBusy = false;
    $('analyzeResumeBtn').disabled = false;
    $('reanalyzeResumeBtn').disabled = false;
  }
}
// resume-report-ui:end

function renderResumeContentStatus(text, options = {}) {
  const content = String(text || '').trim();
  $('openResumeImport').textContent = content ? '更换简历' : '导入简历';
  $('viewResumeOriginal').hidden = !content;
  $('resumeAnalysisArea').hidden = !content;
  if (content !== resumeReportText) {
    resumeReport = null;
    $('resumeAnalysisSummary').textContent = '';
    $('resumeReportActions').hidden = true;
    $('resumeReportDialog').close();
    $('resumeAnalysisStatus').textContent = content ? '待分析' : '';
    $('analyzeResumeBtn').hidden = false;
  }
  const status = $('resumeContentStatus');
  const badge = $('resumeContentBadge');
  const matchBadge = $('resumeSectionStatus');
  if (!hasExtensionRuntime()) {
    status.className = 'field-help';
    status.textContent = '页面预览，简历不会保存。';
    badge.className = 'resume-section-status state-empty';
    badge.textContent = '预览';
    matchBadge.className = 'resume-section-status state-empty';
    matchBadge.textContent = '预览';
    return;
  }
  if (options.error) {
    status.className = 'field-help state-error';
    status.textContent = options.error;
    badge.className = 'resume-section-status state-error';
    badge.textContent = '导入失败';
    return;
  }
  if (options.saving) {
    status.className = 'field-help';
    status.textContent = '正在保存简历内容…';
    badge.className = 'resume-section-status state-busy';
    badge.textContent = '保存中';
    return;
  }
  if (content) {
    status.className = 'field-help state-success';
    status.textContent = `${content.length} 个字符 · 已保存，可用于岗位匹配和招呼语`;
    badge.className = 'resume-section-status state-success';
    badge.textContent = '已就绪';
    matchBadge.className = 'resume-section-status state-success';
    matchBadge.textContent = '已导入';
  } else {
    status.className = 'field-help';
    status.textContent = '尚未导入简历内容。';
    badge.className = 'resume-section-status state-empty';
    badge.textContent = '未导入';
    matchBadge.className = 'resume-section-status state-empty';
    matchBadge.textContent = '未准备';
  }
  renderConfigurationUi();
}

async function saveResumeContent(options = {}) {
  if (resumeContentSaveTimer) {
    clearTimeout(resumeContentSaveTimer);
    resumeContentSaveTimer = null;
  }
  const text = $('resumeTextInput').value.trim();
  if (!hasExtensionRuntime()) { renderResumeContentStatus(text); return text; }
  renderResumeContentStatus(text, { saving: true });
  const patch = { resumeText: text };
  if (text !== lastSavedResumeText) patch.resumeAnalysis = '';
  await chrome.storage.local.set(patch);
  lastSavedResumeText = text;
  renderResumeContentStatus(text);
  refreshResumeReport();
  recheckDeliveryScheduleAfterConfigChange();
  if (options.log) addLog(text ? '简历文本已导入并保存' : '简历文本已清空', 'success');
  return text;
}

function scheduleResumeContentSave() {
  if (resumeContentSaveTimer) clearTimeout(resumeContentSaveTimer);
  renderResumeContentStatus($('resumeTextInput').value, { saving: true });
  resumeContentSaveTimer = setTimeout(() => {
    saveResumeContent().catch(error => renderResumeContentStatus('', { error: '保存失败：' + error.message }));
  }, 400);
}

async function importResumeTextFile(file) {
  const name = String(file?.name || '').toLowerCase();
  if (!file || (!name.endsWith('.md') && !name.endsWith('.txt'))) throw new Error('请选择 .md 或 .txt 文件');
  const text = (await file.text()).replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('文件中没有可用的简历文字');
  $('resumeTextInput').value = text;
  await saveResumeContent({ log: true });
}

$('openResumeImport').addEventListener('click', () => { $('resumeImportDialog').showModal(); $('resumeTextInput').focus(); });
$('closeResumeImport').addEventListener('click', async () => {
  try { await saveResumeContent(); $('resumeImportDialog').close(); }
  catch (error) { renderResumeContentStatus($('resumeTextInput').value, { error: userFacingExtensionError(error) }); }
});
$('viewResumeOriginal').addEventListener('click', () => { $('resumeOriginalText').textContent = $('resumeTextInput').value; $('resumeOriginalDialog').showModal(); });
document.querySelectorAll('[data-close-resume-dialog]').forEach(button => button.addEventListener('click', () => $(button.dataset.closeResumeDialog).close()));
$('analyzeResumeBtn').addEventListener('click', () => requestResumeAnalysis(false));
$('reanalyzeResumeBtn').addEventListener('click', () => requestResumeAnalysis(true));
$('viewResumeReport').addEventListener('click', displayResumeReport);
$('resumeAnalysisSettings').addEventListener('click', () => focusConfigurationTarget('aiApiKey'));
$('manageLegacyResume').addEventListener('click', () => $('personalExtraDetails').showModal());
$('closeLegacyResume').addEventListener('click', () => $('personalExtraDetails').close());
$('personalExtraDetails').addEventListener('close', renderConfigurationUi);
$('clearLegacyResume').addEventListener('click', async () => {
  const previous = { aiRole: $('aiRole').value, prompt: $('smartGreetingPrompt').value };
  $('aiRole').value = ''; $('smartGreetingPrompt').value = '';
  try { await saveCfg(); $('legacyResumeStatus').textContent = '已有内容已清空。'; }
  catch (error) {
    $('aiRole').value = previous.aiRole; $('smartGreetingPrompt').value = previous.prompt;
    renderConfigurationUi();
    $('legacyResumeStatus').textContent = '清空保存失败：' + userFacingExtensionError(error);
  }
});
$('resumeTextInput').addEventListener('input', scheduleResumeContentSave);
$('importResumeTextBtn').addEventListener('click', () => $('resumeTextFileInput').click());
$('resumeTextFileInput').addEventListener('change', async event => {
  try {
    await importResumeTextFile(event.target.files?.[0]);
  } catch (error) {
    renderResumeContentStatus($('resumeTextInput').value, { error: '导入失败：' + error.message });
  } finally {
    event.target.value = '';
  }
});

async function refreshFeedbackSyncStatus(syncNow = false) {
  const type = syncNow ? 'SYNC_PENDING_FEEDBACK' : 'GET_PENDING_FEEDBACK_COUNT';
  try {
    const response = await chrome.runtime.sendMessage({ type });
    const data = response && response.data;
    return Number(response && (data ? data.pendingCount : response.pendingCount)) || 0;
  } catch (error) {
    return 0;
  }
}

$('testAiBtn').addEventListener('click', async () => {
  const button = $('testAiBtn');
  const status = $('aiTestStatus');
  const startedAt = Date.now();
  let requestSignal;
  button.disabled = true;
  status.className = '';
  status.textContent = '正在测试…';
  try {
    const apiKey = $('aiApiKey').value.trim();
    if (!apiKey) throw new Error('请先填写 API Key');
    const apiUrl = $('aiApiUrl').value.trim();
    const model = selectedAIModel();
    if (!apiUrl || !model) throw new Error('请先选择模型并填写 API URL');
    requestSignal = AbortSignal.timeout(45000);
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify(AIResponseAdapter.requestBody(apiUrl, model,
        [{ role: 'user', content: '仅回复 OK，不要解释或展示思考过程' }], 8192, 0)),
      signal: requestSignal,
    });
    if (!response.ok) throw new Error('API 返回 ' + response.status);
    const data = await response.json();
    const text = AIResponseAdapter.requireText(data);
    if (!String(text || '').trim()) throw new Error('AI 未返回内容');
    status.className = 'state-success';
    status.textContent = `连接成功 · ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`;
  } catch (error) {
    status.className = 'state-error';
    const timedOut = error.name === 'TimeoutError' || requestSignal?.reason?.name === 'TimeoutError';
    status.textContent = timedOut
      ? '连接测试超时：45 秒内未完成响应，请检查网络或 AI 服务状态后重试。'
      : error.name === 'AbortError'
        ? '连接测试请求被中止，请重试。'
        : '测试失败：' + (error.message || '未知错误');
  } finally {
    button.disabled = false;
    renderConfigurationUi();
  }
});

// ── API Key 眼睛切换 ──
$('toggleApiKey').addEventListener('click', () => {
  const input = $('aiApiKey');
  const btn = $('toggleApiKey');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '隐藏';
  } else {
    input.type = 'password';
    btn.textContent = '显示';
  }
});

// ── S2：扩展端定时投递计划 ──
let deliveryScheduleCurrent = null;
let deliveryScheduleFormHydrated = false;
let deliveryScheduleDirty = false;
let scheduleStartToastTimer = null;

function createScheduleGroupRow(group, index) {
  const row = document.createElement('div');
  row.className = 'schedule-group-row';
  row.dataset.groupId = group.id || `group-${index + 1}`;
  row.innerHTML = `
    <label class="schedule-group-enabled"><span>启用</span><input class="schedule-group-enabled-input" type="checkbox"></label>
    <label><span>岗位关键词</span><input class="schedule-group-keyword" type="text" maxlength="200" placeholder="如：AI 解决方案"></label>
    <label class="schedule-group-city"><span>城市</span><input class="schedule-group-city-input" type="text" maxlength="100" placeholder="深圳"></label>
    <label><span>成功目标</span><input class="schedule-group-quota" type="number" min="1" max="200" value="20"></label>
    <button type="button" class="mini-btn schedule-group-remove" aria-label="删除岗位组">×</button>`;
  row.querySelector('.schedule-group-keyword').value = group.keyword || '';
  row.querySelector('.schedule-group-city-input').value = group.city || '';
  row.querySelector('.schedule-group-quota').value = group.quota || 20;
  row.querySelector('.schedule-group-enabled-input').checked = group.enabled !== false;
  return row;
}

function renderScheduleGroups(groups) {
  const list = $('deliveryScheduleGroups');
  list.replaceChildren();
  const values = Array.isArray(groups) && groups.length ? groups : [{ id: 'group-1', keyword: '', city: '', quota: 20, enabled: true }];
  values.forEach((group, index) => list.appendChild(createScheduleGroupRow(group, index)));
}

function parseScheduleWindowValue(value) {
  const match = String(value || '').trim().match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/);
  return match ? { start: match[1], end: match[2] } : { start: '', end: '' };
}

function createScheduleWindowRow(value, index) {
  const window = parseScheduleWindowValue(value);
  const row = document.createElement('div');
  row.className = 'schedule-window-row';
  row.innerHTML = `
    <label><span>开始时间</span><input class="schedule-window-start" type="time" step="300" aria-label="第 ${index + 1} 个时段开始时间"></label>
    <span class="schedule-window-separator" aria-hidden="true">至</span>
    <label><span>结束时间</span><input class="schedule-window-end" type="time" step="300" aria-label="第 ${index + 1} 个时段结束时间"></label>
    <button type="button" class="mini-btn schedule-window-remove" aria-label="删除第 ${index + 1} 个时间段">×</button>`;
  row.querySelector('.schedule-window-start').value = window.start;
  row.querySelector('.schedule-window-end').value = window.end;
  return row;
}

function collectScheduleWindows() {
  const windows = [...$('deliveryScheduleWindowRows').querySelectorAll('.schedule-window-row')].map(row => {
    const start = row.querySelector('.schedule-window-start').value;
    const end = row.querySelector('.schedule-window-end').value;
    return start || end ? `${start}-${end}` : '';
  }).filter(Boolean);
  $('deliveryScheduleWindows').value = windows.join('\n');
  return windows.join('\n');
}

function renderScheduleWindows(windows) {
  const list = $('deliveryScheduleWindowRows');
  list.replaceChildren();
  const values = Array.isArray(windows) && windows.length ? windows : ['09:00-11:30', '14:00-17:30'];
  values.forEach((value, index) => list.appendChild(createScheduleWindowRow(value, index)));
  collectScheduleWindows();
}

function collectDeliveryScheduleForm() {
  const groups = [...$('deliveryScheduleGroups').querySelectorAll('.schedule-group-row')].map((row, index) => ({
    id: row.dataset.groupId || `group-${index + 1}`,
    keyword: row.querySelector('.schedule-group-keyword').value.trim(),
    city: row.querySelector('.schedule-group-city-input').value.trim(),
    quota: Number.parseInt(row.querySelector('.schedule-group-quota').value, 10),
    enabled: row.querySelector('.schedule-group-enabled-input').checked,
  }));
  return {
    ...(deliveryScheduleCurrent || {}),
    enabled: $('deliveryScheduleEnabled').checked,
    mode: document.querySelector('input[name="deliveryScheduleMode"]:checked')?.value || 'deliver',
    groups,
    windows: collectScheduleWindows(),
    days: [...$('deliveryScheduleDays').querySelectorAll('input:checked')].map(input => Number(input.value)),
    dailyLimit: Number.parseInt($('deliveryScheduleDailyLimit').value, 10),
    jitterMinutes: Number.parseInt($('deliveryScheduleJitter').value, 10),
  };
}

// schedule-runtime-ui:start
function resolveScheduleBlockerKind(value) {
  const blocker = String(value || '');
  if (/(?:当前|发送|投递).{0,8}结果.{0,8}无法确认|结果不确定|发送不确定|避免重复投递/.test(blocker)) return 'uncertain';
  if (/验证码|安全验证|账号风险/.test(blocker)) return 'safety';
  return 'configuration';
}

function resolveScheduleRuntimePresentation(data, timeFormatter) {
  const schedule = data?.schedule && typeof data.schedule === 'object' ? data.schedule : {};
  const runtime = data?.runtime && typeof data.runtime === 'object' ? data.runtime : {};
  const validation = data?.validation && typeof data.validation === 'object' ? data.validation : { ok: true, errors: [] };
  if (schedule.enabled !== true) return { visible: false, state: 'waiting', title: '', detail: '', action: '', actionTarget: '' };

  const formatTime = typeof timeFormatter === 'function' ? timeFormatter : value => String(value || '');
  const nextRun = data?.nextSlot?.scheduledAt ? formatTime(data.nextSlot.scheduledAt) : '';
  const enabledGroups = Array.isArray(schedule.groups) ? schedule.groups.filter(group => group?.enabled !== false) : [];
  const groupNames = enabledGroups.map(group => String(group?.keyword || '').trim()).filter(Boolean);
  const groupSummary = groupNames.length ? groupNames.slice(0, 2).join('、') : `${enabledGroups.length || 0} 个岗位组`;
  const modeText = schedule.mode === 'deliver' ? '自动投递' : '收集后待挑选';
  const progressValues = Object.values(runtime.groupProgress && typeof runtime.groupProgress === 'object' ? runtime.groupProgress : {});
  const progressText = progressValues.length
    ? progressValues.map(item => `${item.keyword || '岗位'} ${Number(item.succeeded || 0)}/${Number(item.quota || 0)}`).join(' · ')
    : '';
  const settingsAction = { action: '查看定时设置', actionTarget: 'settings' };

  if (!validation.ok) {
    return { visible: true, state: 'error', title: '定时计划配置有误', detail: validation.errors?.[0] || '请检查定时设置。', ...settingsAction };
  }
  if (runtime.status === 'blocked') {
    const blockerKind = resolveScheduleBlockerKind(runtime.blocker);
    const safetyPause = blockerKind !== 'configuration';
    return {
      visible: true,
      state: safetyPause ? 'error' : 'warning',
      title: safetyPause ? '定时计划已安全暂停' : '定时计划未能开始',
      detail: blockerKind === 'uncertain'
        ? '无法确认上一岗位是否已联系。请在 BOSS 最近沟通中核对后，再继续剩余岗位。'
        : (runtime.blocker || '请处理阻塞项后重新检查。'),
      ...(safetyPause ? { action: '查看本轮状态', actionTarget: 'runtime' } : settingsAction),
    };
  }
  if (runtime.status === 'stopped_today') {
    return { visible: true, state: 'warning', title: '今日定时计划已停止', detail: nextRun ? `下一次运行：${nextRun}` : '等待下一个执行日。', ...settingsAction };
  }
  if (runtime.status === 'collecting') {
    return { visible: true, state: 'running', title: '定时计划已开始 · 正在收集岗位', detail: progressText || `目标岗位：${groupSummary}`, action: '', actionTarget: '' };
  }
  if (runtime.status === 'screening') {
    return { visible: true, state: 'running', title: '定时计划已开始 · 正在筛选岗位', detail: progressText || `目标岗位：${groupSummary}`, action: '', actionTarget: '' };
  }
  if (runtime.status === 'review') {
    return { visible: true, state: 'warning', title: '定时计划正在等待你确认', detail: '岗位已完成筛选，确认后才会投递。', action: '确认岗位', actionTarget: 'review' };
  }
  if (runtime.status === 'delivering') {
    return { visible: true, state: 'running', title: '定时计划已开始 · 正在自动投递', detail: progressText || `正在处理：${groupSummary}`, action: '', actionTarget: '' };
  }
  if (runtime.status === 'paused') {
    const windowEnded = runtime.pauseKind === 'window';
    return {
      visible: true,
      state: 'warning',
      title: windowEnded ? '当前时间段已结束' : '定时计划已暂停',
      detail: windowEnded && nextRun ? `将在 ${nextRun} 自动恢复。` : (runtime.blocker || '请检查当前运行状态。'),
      ...settingsAction,
    };
  }
  if (runtime.status === 'completed') {
    return { visible: true, state: 'success', title: '本轮定时任务已完成', detail: nextRun ? `下一次运行：${nextRun}` : '等待下一个执行日。', ...settingsAction };
  }
  return {
    visible: true,
    state: 'waiting',
    title: '定时计划已启用，尚未开始',
    detail: nextRun ? `下一次运行：${nextRun} · ${modeText}` : `尚未安排下一次运行 · ${modeText}`,
    ...settingsAction,
  };
}
// schedule-runtime-ui:end

function renderScheduleRuntimeStrip(data) {
  const presentation = resolveScheduleRuntimePresentation(data, formatScheduleTime);
  const strip = $('scheduleRuntimeStrip');
  strip.hidden = !presentation.visible;
  if (!presentation.visible) return presentation;
  strip.className = `schedule-runtime-strip state-${presentation.state}`;
  $('scheduleRuntimeTitle').textContent = `已保存计划：${presentation.title}`;
  $('scheduleRuntimeDetail').textContent = presentation.detail;
  const action = $('scheduleRuntimeAction');
  action.hidden = !presentation.action;
  action.textContent = presentation.action || '';
  action.dataset.target = presentation.actionTarget || '';
  return presentation;
}

function showScheduleStartToast(title, detail) {
  const toast = $('scheduleStartToast');
  clearTimeout(scheduleStartToastTimer);
  $('scheduleStartToastTitle').textContent = title;
  $('scheduleStartToastDetail').textContent = detail;
  toast.classList.add('is-visible');
  toast.setAttribute('aria-hidden', 'false');
  scheduleStartToastTimer = setTimeout(() => {
    toast.classList.remove('is-visible');
    toast.setAttribute('aria-hidden', 'true');
  }, 5000);
}

function formatScheduleTime(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '尚未计算';
  const today = new Date();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const day = date.toDateString() === today.toDateString() ? '今天'
    : (date.toDateString() === tomorrow.toDateString() ? '明天' : `周${'日一二三四五六'[date.getDay()]}`);
  return `${day} ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

function scheduleProgressText(runtime) {
  const values = Object.values(runtime?.groupProgress || {});
  if (!values.length) return '';
  return values.map(item => `${item.keyword || '岗位'} ${Number(item.succeeded || 0)}/${Number(item.quota || 0)}`).join(' · ');
}

function renderSchedulePlanCenter(data) {
  if (typeof DeliveryUiState === 'undefined') return null;
  const daily = data?.daily;
  $('todayDeliveryCount').textContent = Number.isFinite(Number(daily?.count)) ? String(Math.max(0, Number(daily.count))) : '—';
  $('todayDeliveryLimit').textContent = daily?.limit ? `每日上限 ${daily.limit}` : '等待读取统计';
  const plan = DeliveryUiState.buildSchedulePlan(data, formatScheduleTime);
  $('schedulePlanEnabled').textContent = plan.enabledLabel;
  $('schedulePlanNext').textContent = plan.nextRunLabel;
  $('schedulePlanMode').textContent = plan.modeLabel;
  $('schedulePlanToday').textContent = plan.todayLabel;
  $('schedulePlanLast').textContent = plan.lastRunLabel;
  $('schedulePlanRequirement').textContent = plan.requirementLabel;
  $('schedulePlanBlocker').textContent = plan.blockerLabel;
  $('schedulePlanBlocker').classList.toggle('state-error', plan.blockerLabel !== '无阻塞');
  return plan;
}

function renderDeliveryScheduleStatus(data, options = {}) {
  const schedule = data?.schedule || ExtensionSchedule.normalizeSchedule({});
  const runtime = data?.runtime || {};
  const validation = data?.validation || ExtensionSchedule.validateSchedule(schedule);
  deliveryScheduleCurrent = schedule;
  renderScheduleRuntimeStrip({ ...data, schedule, runtime, validation });
  renderSchedulePlanCenter({ ...data, schedule, runtime, validation });
  if (!deliveryScheduleFormHydrated || options.forceForm) {
    const scheduleModeRequested = $('runModeSchedule').checked;
    renderScheduleGroups(schedule.groups);
    $('deliveryScheduleEnabled').checked = schedule.enabled === true;
    renderScheduleWindows(schedule.windows);
    $('deliveryScheduleDailyLimit').value = schedule.dailyLimit || 100;
    $('deliveryScheduleJitter').value = schedule.jitterMinutes ?? 5;
    $('deliveryScheduleDays').querySelectorAll('input').forEach(input => { input.checked = schedule.days.includes(Number(input.value)); });
    const mode = document.querySelector(`input[name="deliveryScheduleMode"][value="${schedule.mode}"]`);
    if (mode) mode.checked = true;
    deliveryScheduleFormHydrated = true;
    deliveryScheduleDirty = false;
    if (options.forceForm && scheduleModeRequested) {
      $('deliveryScheduleEnabled').checked = true;
      deliveryScheduleDirty = schedule.enabled !== true;
      updateTaskRunModeUi({ enableDraft: false });
    }
  }

  let state = { key: 'empty', label: '未配置', title: '尚未启用计划', detail: '设置岗位、时间段并保存后，浏览器可在桌面端关闭时独立执行。' };
  const configured = schedule.groups.some(group => group.keyword) && schedule.windows.length && schedule.days.length;
  if (!schedule.enabled && configured) state = { key: 'warning', label: '已配置，未启用', title: '定时设置尚未启用', detail: '确认时间和岗位后，点击“保存并启用定时投递”。' };
  else if (schedule.enabled && !validation.ok) state = { key: 'error', label: '配置有误', title: '计划无法启用', detail: validation.errors[0] };
  else if (schedule.enabled && runtime.status === 'blocked') {
    const blockerKind = resolveScheduleBlockerKind(runtime.blocker);
    state = blockerKind !== 'configuration'
      ? (blockerKind === 'uncertain'
        ? { key: 'error', label: '安全暂停', title: '请确认上一岗位是否已投递', detail: '扩展无法确认发送结果。请在 BOSS 最近沟通中核对，再从“本轮运行”继续剩余岗位。' }
        : { key: 'error', label: '安全暂停', title: '需要人工检查', detail: runtime.blocker || '检测到账号或发送风险。' })
      : { key: 'warning', label: '需要补充', title: '计划尚未启动', detail: runtime.blocker || '请检查必要配置。' };
  }
  else if (schedule.enabled && runtime.status === 'stopped_today') state = { key: 'warning', label: '今日已停止', title: '今天不会再次自动启动', detail: data?.nextSlot ? `下次运行：${formatScheduleTime(data.nextSlot.scheduledAt)}` : '等待下一个执行日。' };
  else if (schedule.enabled && ['collecting', 'screening', 'delivering'].includes(runtime.status)) state = { key: 'success', label: '正在执行', title: runtime.status === 'delivering' ? '正在投递岗位' : '正在收集和筛选', detail: scheduleProgressText(runtime) || '关闭侧边栏不会中断当前批次。' };
  else if (schedule.enabled && runtime.status === 'review') state = { key: 'warning', label: '等待挑选', title: '岗位已完成筛选', detail: '请在“挑选岗位”中选好后开始投递。' };
  else if (schedule.enabled && runtime.status === 'paused') state = { key: 'warning', label: '已暂停', title: runtime.pauseKind === 'window' ? '当前窗口已结束' : '计划已暂停', detail: runtime.pauseKind === 'window' && data?.nextSlot ? `将在 ${formatScheduleTime(data.nextSlot.scheduledAt)} 自动恢复。` : (runtime.blocker || '可使用运行区继续或停止。') };
  else if (schedule.enabled) state = { key: 'success', label: '已启用', title: data?.nextSlot ? `下次运行：${formatScheduleTime(data.nextSlot.scheduledAt)}` : '计划已启用', detail: `${schedule.groups.filter(group => group.enabled).length} 个岗位组 · 每日最多 ${schedule.dailyLimit} 个 · ${schedule.mode === 'deliver' ? '自动筛选并投递' : '收集后待挑选'}` };

  $('deliveryScheduleBadge').className = `resume-section-status state-${state.key === 'warning' ? 'stale' : state.key}`;
  $('deliveryScheduleBadge').textContent = state.label;
  const status = $('deliveryScheduleStatus');
  status.className = `delivery-schedule-status state-${state.key}`;
  status.replaceChildren();
  const title = document.createElement('strong'); title.textContent = state.title;
  const detail = document.createElement('span'); detail.textContent = state.detail;
  status.append(title, detail);
  $('saveDeliverySchedule').textContent = schedule.enabled ? '保存定时设置' : '保存并启用定时投递';
  $('stopDeliveryScheduleToday').disabled = !schedule.enabled || runtime.status === 'stopped_today';
  if (deliveryScheduleDirty && validation.ok) renderDeliveryScheduleDraftState();
  else if (!deliveryScheduleDirty) {
    setScheduleSaveState('saved', schedule.enabled ? '已保存并生效' : (configured ? '已保存，未启用' : '未配置'));
  }
}

function renderDeliveryScheduleDraftState() {
  if (!deliveryScheduleFormHydrated || !deliveryScheduleDirty) return;
  const enabled = $('deliveryScheduleEnabled').checked;
  const mode = document.querySelector('input[name="deliveryScheduleMode"]:checked')?.value || 'deliver';
  $('deliveryScheduleBadge').className = 'resume-section-status state-stale';
  $('deliveryScheduleBadge').textContent = '待保存';
  const status = $('deliveryScheduleStatus');
  status.className = 'delivery-schedule-status state-warning';
  status.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = enabled ? '启用设置尚未保存' : '停用设置尚未保存';
  const detail = document.createElement('span');
  detail.textContent = enabled
    ? (mode === 'deliver'
      ? '点击“保存并启用”后，计划会在下一个有效时间段自动筛选并投递。'
      : '点击“保存并启用”后，计划会在下一个有效时间段收集岗位，并等待你挑选后投递。')
    : '点击“保存并停用”后，后续时间段不会自动启动。';
  status.append(title, detail);
  $('saveDeliverySchedule').textContent = enabled ? '保存并启用定时投递' : '保存定时设置';
  $('schedulePlanEnabled').textContent = enabled ? '待保存（启用）' : '待保存（停用）';
  $('schedulePlanMode').textContent = mode === 'deliver' ? '自动投递' : '收集后待挑选';
  setScheduleSaveState('dirty');
}

function markDeliveryScheduleDirty() {
  deliveryScheduleDirty = true;
  collectScheduleWindows();
  renderDeliveryScheduleDraftState();
}

async function refreshDeliveryScheduleStatus(options) {
  const response = await chrome.runtime.sendMessage({ type: 'GET_DELIVERY_SCHEDULE_STATUS' });
  if (!response?.ok) throw new Error(response?.error || '无法读取定时计划');
  renderDeliveryScheduleStatus(response.data, options);
  return response.data;
}

$('addDeliveryScheduleGroup').addEventListener('click', () => {
  const count = $('deliveryScheduleGroups').children.length;
  if (count >= 12) return;
  $('deliveryScheduleGroups').appendChild(createScheduleGroupRow({ id: `group-${Date.now()}`, quota: 20, enabled: true }, count));
  markDeliveryScheduleDirty();
});

$('deliveryScheduleGroups').addEventListener('click', event => {
  const button = event.target.closest('.schedule-group-remove');
  if (!button) return;
  const rows = $('deliveryScheduleGroups').querySelectorAll('.schedule-group-row');
  if (rows.length <= 1) return;
  button.closest('.schedule-group-row').remove();
  markDeliveryScheduleDirty();
});

$('addDeliveryScheduleWindow').addEventListener('click', () => {
  const list = $('deliveryScheduleWindowRows');
  const count = list.querySelectorAll('.schedule-window-row').length;
  if (count >= 6) return;
  list.appendChild(createScheduleWindowRow('', count));
  markDeliveryScheduleDirty();
  list.lastElementChild.querySelector('.schedule-window-start').focus();
});

$('deliveryScheduleWindowRows').addEventListener('click', event => {
  const button = event.target.closest('.schedule-window-remove');
  if (!button) return;
  const rows = $('deliveryScheduleWindowRows').querySelectorAll('.schedule-window-row');
  if (rows.length <= 1) return;
  button.closest('.schedule-window-row').remove();
  markDeliveryScheduleDirty();
});

$('deliveryScheduleCard').addEventListener('input', event => {
  if (event.target.closest('button')) return;
  markDeliveryScheduleDirty();
});
$('deliveryScheduleCard').addEventListener('change', () => { markDeliveryScheduleDirty(); });

$('saveDeliverySchedule').addEventListener('click', async () => {
  const button = $('saveDeliverySchedule');
  const rawSchedule = collectDeliveryScheduleForm();
  const validation = ExtensionSchedule.validateSchedule(rawSchedule);
  if (rawSchedule.enabled && !validation.ok) {
    setScheduleSaveState('error', '配置有误');
    renderDeliveryScheduleStatus({ schedule: ExtensionSchedule.normalizeSchedule(rawSchedule), runtime: {}, validation }, { forceForm: false });
    return;
  }
  button.disabled = true;
  button.textContent = '正在保存…';
  try {
    const response = await chrome.runtime.sendMessage({ type: 'SAVE_DELIVERY_SCHEDULE', schedule: rawSchedule });
    if (!response?.ok) throw new Error(response?.error || '保存失败');
    deliveryScheduleDirty = false;
    setScheduleSaveState('saved', rawSchedule.enabled ? '已保存并生效' : '已保存，未启用');
    renderDeliveryScheduleStatus(response.data, { forceForm: true });
  } catch (error) {
    setScheduleSaveState('error');
    const status = $('deliveryScheduleStatus');
    status.className = 'delivery-schedule-status state-error';
    status.innerHTML = `<strong>保存失败</strong><span></span>`;
    status.querySelector('span').textContent = userFacingExtensionError(error, '无法保存定时计划');
  } finally {
    button.disabled = false;
    if (deliveryScheduleDirty) {
      button.textContent = $('deliveryScheduleEnabled').checked ? '重新保存并启用定时投递' : '重新保存定时设置';
    }
  }
});

$('stopDeliveryScheduleToday').addEventListener('click', async () => {
  const button = $('stopDeliveryScheduleToday');
  button.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'STOP_DELIVERY_SCHEDULE_TODAY' });
    if (!response?.ok) throw new Error(response?.error || '停止失败');
    renderDeliveryScheduleStatus(response.data);
  } catch (error) {
    addLog('停止今日计划失败：' + error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('scheduleRuntimeAction').addEventListener('click', () => {
  const target = $('scheduleRuntimeAction').dataset.target;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  if (target === 'runtime') {
    $('runtimeCard').scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    return;
  }
  if (target === 'review') {
    setWorkspaceView('reviewPane');
    $('reviewCard').scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
    return;
  }
  $('runModeSchedule').checked = true;
  updateTaskRunModeUi({ enableDraft: false });
  setWorkspaceView('taskPane');
  $('deliveryScheduleCard').scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
});

// 初始化
loadPanelCompactState();
loadWorkspaceView();
loadCfg();
refreshExecutorSnapshot();
setInterval(() => {
  if (!document.hidden) {
    refreshExecutorSnapshot();
    refreshDeliveryScheduleStatus().catch(() => {
      $('todayDeliveryCount').textContent = '—';
      $('todayDeliveryLimit').textContent = '统计暂不可用';
    });
    document.querySelectorAll('.operation-wait-age').forEach(node => {
      node.textContent = operationWaitLabel({ status: 'pending', createdAt: node.dataset.createdAt });
    });
  }
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshExecutorSnapshot();
});
refreshAutoReplyOperations();
refreshDeliveryScheduleStatus({ forceForm: true }).catch(error => {
  const status = $('deliveryScheduleStatus');
  status.className = 'delivery-schedule-status state-error';
  status.textContent = '读取定时计划失败：' + error.message;
});
chrome.storage.local.get('structuredRuntimeLogs', data => {
  for (const entry of (data.structuredRuntimeLogs || [])) addLog(entry.text, entry.level, entry.category, entry.at);
});

// 恢复可恢复的暂停状态：有 deliverPaused 标记 + 持久化队列 → 保持"继续"可用
chrome.storage.local.get(['deliverPaused', 'sw_queue'], d => {
  if (d.deliverPaused && d.sw_queue && d.sw_queue.length) {
    setRunning(true);
    $('phaseText').textContent = '已暂停';
    $('btnPause').textContent = '继续';
    addLog('检测到上次投递已暂停（' + d.sw_queue.length + ' 个岗位待继续），点击"继续"可恢复', 'warn');
  }
});

refreshFeedbackSyncStatus();

// Material tools share the existing chat panel and service; target only the active BOSS chat.
let chatMaterialContext = { conversationId: 'unknown', conversationStable: false };
let chatMaterialPanel = null;
let chatMaterialRefreshing = false;
async function readChatMaterialContext() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find(item => /^https:\/\/(?:www\.)?zhipin\.com\/web\/geek\/chat/.test(item.url || ''));
  if (!tab) return { conversationId: 'unknown', conversationStable: false };
  return await chrome.tabs.sendMessage(tab.id, { type: 'CHAT_ASSISTANT', action: 'context' });
}

async function refreshChatMaterialSettings() {
  if ($('assistantPane').hidden || chatMaterialRefreshing) return;
  if (!hasExtensionRuntime()) {
    $('chatMaterialContext').textContent = '页面预览，暂无当前会话。';
    $('chatMaterialHost').hidden = true;
    $('chatMaterialTitle').hidden = true;
    return;
  }
  chatMaterialRefreshing = true;
  try {
    chatMaterialContext = await readChatMaterialContext();
    $('chatMaterialContext').textContent = chatMaterialContext?.conversationStable
      ? [chatMaterialContext.companyName, chatMaterialContext.positionName].filter(Boolean).join(' / ')
      : '请在当前 BOSS 聊天页选中招聘方。';
    if (!chatMaterialContext) chatMaterialContext = { conversationId: 'unknown', conversationStable: false };
    $('chatMaterialHost').hidden = !chatMaterialContext.conversationStable;
    $('chatMaterialTitle').hidden = !chatMaterialContext.conversationStable;
    if (!chatMaterialContext.conversationStable) return;
    if (!chatMaterialPanel) {
      chatMaterialPanel = ChatAssistantPanel.mount($('chatMaterialHost'), {
        settings: true,
        context: () => chatMaterialContext,
        request: async message => {
          const current = await readChatMaterialContext();
          if (!current?.conversationStable || current.conversationId !== message.conversationId) {
            throw new Error('会话已切换，请等待当前会话读取完成后重试。');
          }
          const response = await chrome.runtime.sendMessage(message);
          const latest = await readChatMaterialContext();
          if (latest?.conversationId !== message.conversationId) throw new Error('会话已切换，请查看当前会话的素材。');
          return response;
        },
      });
    } else await chatMaterialPanel.refresh();
  } catch (error) {
    chatMaterialContext = { conversationId: 'unknown', conversationStable: false };
    $('chatMaterialContext').textContent = '读取会话失败，请刷新 BOSS 聊天页后重试。';
    $('chatMaterialHost').hidden = true;
    $('chatMaterialTitle').hidden = true;
  } finally { chatMaterialRefreshing = false; }
}
setInterval(() => { if (!document.hidden) refreshChatMaterialSettings(); }, 1000);
