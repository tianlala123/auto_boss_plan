(function (root) {
  'use strict';

  const SCHEMA_VERSION = 2;
  const RETAIN_DAYS = 90;
  const MAX_RECORDS = 3000;

  function normalizeText(value, maxLength) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, maxLength || 300);
  }

  function normalizeCompany(name) {
    return normalizeText(name, 300)
      .replace(/[（(].*?[）)]/g, '')
      .replace(/有限(责任)?公司|股份有限(责任)?公司|集团有限公司?|有限公司/g, '')
      .replace(/\s/g, '')
      .toLowerCase();
  }

  function hashText(value) {
    const text = String(value || '');
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function normalizeHistory(raw) {
    const source = raw && typeof raw === 'object' && Array.isArray(raw.records) ? raw : {};
    const records = (source.records || []).map(item => ({
      jobId: normalizeText(item && item.jobId, 180),
      companyKey: normalizeCompany((item && (item.companyKey || item.companyName)) || ''),
      jobName: normalizeText(item && item.jobName, 200),
      companyName: normalizeText(item && item.companyName, 200),
      sentAt: Number(item && item.sentAt) || 0,
      result: normalizeText(item && item.result, 40) || 'applied',
      source: normalizeText(item && item.source, 40) || 'v2',
    })).filter(item => item.sentAt > 0 && (item.jobId || item.companyKey));
    return { schemaVersion: SCHEMA_VERSION, records: records.slice(-MAX_RECORDS) };
  }

  function migrateLegacyCompanies(value, now) {
    const sentAt = Number(now) || Date.now();
    const seen = new Set();
    const records = String(value || '').split(',').map(normalizeCompany).filter(companyKey => {
      if (!companyKey || seen.has(companyKey)) return false;
      seen.add(companyKey);
      return true;
    }).map(companyKey => ({
      jobId: '',
      companyKey,
      jobName: '',
      companyName: '',
      sentAt,
      result: 'applied',
      source: 'legacy-migration',
      legacyId: `legacy_${hashText(companyKey)}`,
    }));
    return { schemaVersion: SCHEMA_VERSION, records };
  }

  function pruneHistory(raw, now, retainDays) {
    const history = normalizeHistory(raw);
    const cutoff = (Number(now) || Date.now()) - Math.max(1, Number(retainDays) || RETAIN_DAYS) * 86400000;
    history.records = history.records
      .filter(record => record.sentAt >= cutoff)
      .sort((a, b) => a.sentAt - b.sentAt)
      .slice(-MAX_RECORDS);
    return history;
  }

  function recordDelivery(job, raw, now) {
    const history = normalizeHistory(raw);
    history.records.push({
      jobId: normalizeText(job && job.id, 180),
      companyKey: normalizeCompany(job && (job.company || job.companyName)),
      jobName: normalizeText(job && (job.name || job.jobName), 200),
      companyName: normalizeText(job && (job.company || job.companyName), 200),
      sentAt: Number(now) || Date.now(),
      result: 'applied',
      source: 'v2',
    });
    return pruneHistory(history, now, RETAIN_DAYS);
  }

  const api = {
    SCHEMA_VERSION,
    RETAIN_DAYS,
    normalizeCompany,
    normalizeHistory,
    migrateLegacyCompanies,
    pruneHistory,
    recordDelivery,
  };
  root.DeliveryHistory = api;
  if (typeof module !== 'undefined') module.exports = api;
}(globalThis));
