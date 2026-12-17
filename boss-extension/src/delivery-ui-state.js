(function (root) {
  'use strict';

  const STEP_LABELS = Object.freeze({
    contact: '建立联系',
    target: '确认目标会话',
    greeting: '发送招呼语',
    resume: '发送附件简历',
    images: '发送图片简历',
    record: '保存投递记录',
  });

  const STATUS_LABELS = Object.freeze({
    not_requested: '无需执行',
    pending: '等待执行',
    started: '正在确认',
    confirmed: '已确认',
    uncertain: '需要核对',
    failed: '失败',
  });

  function clean(value, maxLength) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, maxLength || 240);
  }

  function normalizeStep(name, value) {
    const source = value && typeof value === 'object' ? value : {};
    const status = STATUS_LABELS[source.status] ? source.status : 'pending';
    return {
      name,
      label: STEP_LABELS[name] || name,
      status,
      statusLabel: STATUS_LABELS[status],
      error: clean(source.error, 240),
      confirmedAt: Math.max(0, Number(source.confirmedAt) || 0),
    };
  }

  function resolveReceiptStatus(checkpoint, outcome) {
    const outcomeStatus = String(outcome?.status || '');
    if (outcomeStatus === 'succeeded') return 'confirmed';
    if (outcomeStatus === 'skipped') return 'skipped';
    if (['deferred', 'stopped'].includes(outcomeStatus)) return 'pending';
    if (outcomeStatus === 'failed') return 'failed';
    if (outcomeStatus === 'uncertain') return 'uncertain';
    const steps = Object.values(checkpoint?.steps || {});
    if (steps.some(step => step?.status === 'uncertain')) return 'uncertain';
    if (steps.some(step => step?.status === 'failed')) return 'failed';
    if (steps.length && steps.every(step => ['confirmed', 'not_requested'].includes(step?.status))) return 'confirmed';
    if (steps.some(step => step?.status === 'started')) return 'running';
    return 'pending';
  }

  function normalizeReceipt(checkpoint, outcome) {
    const source = checkpoint && typeof checkpoint === 'object' ? checkpoint : {};
    const target = source.expectedTarget && typeof source.expectedTarget === 'object' ? source.expectedTarget : {};
    const steps = Object.entries(source.steps || {}).map(([name, value]) => normalizeStep(name, value));
    const activeStep = steps.find(step => ['started', 'uncertain', 'failed'].includes(step.status)) || null;
    return {
      jobKey: clean(source.jobKey || outcome?.jobId, 240),
      jobName: clean(target.jobName || outcome?.jobName || '未命名岗位', 120),
      company: clean(target.companyName || outcome?.company, 120),
      chatUrl: clean(source.chatUrl, 500),
      status: resolveReceiptStatus(source, outcome),
      reason: clean(outcome?.reason || activeStep?.error, 240),
      activeStep: activeStep?.name || '',
      steps,
      updatedAt: Math.max(0, Number(source.updatedAt) || 0),
    };
  }

  function summarizeReceipts(receipts) {
    const list = Array.isArray(receipts) ? receipts : [];
    return list.reduce((summary, receipt) => {
      summary.total += 1;
      if (receipt.status === 'confirmed') summary.confirmed += 1;
      else if (receipt.status === 'uncertain') summary.uncertain += 1;
      else if (receipt.status === 'failed') summary.failed += 1;
      else if (receipt.status === 'skipped') summary.skipped += 1;
      else summary.pending += 1;
      return summary;
    }, { total: 0, confirmed: 0, uncertain: 0, failed: 0, skipped: 0, pending: 0 });
  }

  const RESULT_GROUPS = Object.freeze({
    succeeded: { key: 'succeeded', label: '成功投递' },
    filtered: { key: 'filtered', label: '筛选排除' },
    skipped: { key: 'skipped', label: '已跳过' },
    deferred: { key: 'pending', label: '尚未投递' },
    stopped: { key: 'pending', label: '已停止，未投递' },
    failed: { key: 'failed', label: '明确失败' },
    uncertain: { key: 'uncertain', label: '需要核对' },
  });

  function summarizeRunResults(outcomes) {
    const groups = { succeeded: [], filtered: [], skipped: [], failed: [], uncertain: [], pending: [] };
    for (const raw of (Array.isArray(outcomes) ? outcomes : [])) {
      const source = raw && typeof raw === 'object' ? raw : {};
      const definition = RESULT_GROUPS[String(source.status || '')] || { key: 'pending', label: '尚未完成' };
      groups[definition.key].push({
        jobId: clean(source.jobId || source.id, 180),
        jobName: clean(source.jobName || source.name || '未命名岗位', 120),
        company: clean(source.company || source.companyName, 120),
        status: clean(source.status || 'unknown', 60),
        label: definition.label,
        reason: clean(source.reason || '', 240),
        reasonCode: clean(source.reasonCode, 80),
        greeting: clean(source.greeting, 600),
        greetingSource: clean(source.greetingSource, 80),
        updatedAt: clean(source.updatedAt, 80),
        retryable: source.status === 'failed' && ['send_failed', 'greeting_failed'].includes(source.reasonCode),
      });
    }
    const counts = Object.fromEntries(Object.entries(groups).map(([key, items]) => [key, items.length]));
    return {
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      groups,
      counts,
      retryableFailed: groups.failed.filter(item => item.retryable).length,
      nextAction: groups.uncertain.length
        ? `核对${groups.uncertain[0].jobName}的实际发送结果`
        : (groups.failed.some(item => item.retryable) ? '只重试明确失败的岗位' : (groups.failed.length ? '查看失败原因，处理后再执行' : '')),
    };
  }

  function buildSchedulePlan(data, timeFormatter) {
    const source = data && typeof data === 'object' ? data : {};
    const schedule = source.schedule && typeof source.schedule === 'object' ? source.schedule : {};
    const runtime = source.runtime && typeof source.runtime === 'object' ? source.runtime : {};
    const formatTime = typeof timeFormatter === 'function' ? timeFormatter : value => clean(value, 80);
    const nextAt = source.nextSlot?.scheduledAt ? formatTime(source.nextSlot.scheduledAt) : '尚未安排';
    const dailyCount = Math.max(0, Number(source.daily?.count) || 0);
    const dailyLimit = Math.max(0, Number(source.daily?.limit) || Number(schedule.dailyLimit) || 0);
    const last = runtime.lastRunSummary && typeof runtime.lastRunSummary === 'object' ? runtime.lastRunSummary : {};
    const hasLastRun = Object.keys(last).length > 0;
    const lastResult = hasLastRun
      ? `成功 ${Math.max(0, Number(last.succeeded) || 0)} · 失败 ${Math.max(0, Number(last.failed) || 0)} · 跳过 ${Math.max(0, Number(last.skipped) || 0)}`
      : '尚无运行记录';
    return {
      enabledLabel: schedule.enabled === true ? '已启用' : '未启用',
      modeLabel: schedule.mode === 'deliver' ? '自动投递' : '收集后待确认',
      nextRunLabel: nextAt,
      todayLabel: dailyLimit ? `${dailyCount}/${dailyLimit}` : String(dailyCount),
      lastRunLabel: (runtime.lastRunAt || runtime.lastUpdatedAt) && hasLastRun
        ? `${formatTime(runtime.lastRunAt || runtime.lastUpdatedAt)} · ${lastResult}`
        : lastResult,
      blockerLabel: clean(runtime.blocker, 240) || '无阻塞',
      requirementLabel: '浏览器需保持运行，BOSS 需保持登录',
    };
  }

  function formatProgress(progress) {
    const current = Math.max(0, Number(progress?.cur) || 0);
    const total = Math.max(0, Number(progress?.total) || 0);
    const label = String(progress?.label || '');
    return label === '投递' ? `已处理 ${current}/${total} 个岗位` : `${current}/${total} ${label}`.trim();
  }

  root.DeliveryUiState = {
    formatProgress,
    STEP_LABELS, STATUS_LABELS, RESULT_GROUPS,
    normalizeReceipt, summarizeReceipts, resolveReceiptStatus,
    summarizeRunResults, buildSchedulePlan,
  };
  if (typeof module !== 'undefined') module.exports = root.DeliveryUiState;
}(typeof globalThis !== 'undefined' ? globalThis : self));
