// Offline storage/DOM contracts; no real browser, model requests or delivery.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const bg = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const panel = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
function fn(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  return source.slice(source.slice(start - 6, start) === 'async ' ? start - 6 : start, source.indexOf('\n}', start) + 2);
}
function deferred() { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; }
function backgroundHarness() {
  const state = { phase: 'done', paused: false, queue: [{ id: 'a' }], queueIndex: 1,
    jobOutcomes: [{ id: 'a', status: 'failed', reasonCode: 'greeting_failed' }], funnel: { collected: 1 }, progress: { label: '完成' } };
  const stored = { snapshot: clone(state), sw_queue: clone(state.queue), sw_queue_index: 1,
    dailyCount: 8, deliveryHistoryV2: [{ id: 'sent' }], checkpoints: { sent: { verified: true } },
    deliveryScheduleV1: { enabled: true }, structuredRuntimeLogs: ['old'], imageResumes: [], aiModel: 'fixed' };
  stored.snapshot.outcomes = clone(state.jobOutcomes);
  const writes = [], messages = [];
  const c = vm.createContext({ state, stored, RUNTIME_FUNNEL_SNAPSHOT_KEY: 'snapshot', DeliveryCheckpoint: { ACTIVE_KEY: 'active', STORAGE_KEY: 'checkpoints' },
    RunFunnel: { normalizeOutcome: x => x, jobKey: x => x.id }, workerRecoveryPromise: Promise.resolve(),
    runViewWriteQueue: Promise.resolve(), runViewClearPromise: null, runViewCommandCount: 0,
    collectionRunPromise: null, deliveryRunPromise: null, publicJobOutcomes: () => state.jobOutcomes,
    publicDeliveryReceipts: () => ({ receipts: [], activeReceipt: null }),
    backfillDesktopHistory: async () => {},
    chrome: { storage: { local: { get: async () => clone(stored), set: async patch => { writes.push(clone(patch)); Object.assign(stored, clone(patch)); } } },
      runtime: { sendMessage: async msg => messages.push(clone(msg)) } }, log() {},
  });
  for (const name of ['persistRunViewSnapshot', 'runViewClearReason', 'clearRunView', 'retryFailedDeliveries', 'runCollect', 'applyRunControl']) vm.runInContext(fn(bg, name), c);
  const begin = bg.indexOf("  if (msg.type === 'GET_STATE') {");
  vm.runInContext('function getState(sendResponse) { const msg={type:"GET_STATE"};' + bg.slice(begin, bg.indexOf('\n});', begin)) + '}', c);
  return { c, state, stored, writes, messages, getState: () => new Promise(resolve => c.getState(resolve)) };
}

test('ended-run clear persists an empty view, preserves every other storage key, and removes retry source after reload', async () => {
  const h = backgroundHarness(); const before = clone(h.stored); delete before.snapshot;
  await h.c.clearRunView();
  const after = clone(h.stored); delete after.snapshot;
  assert.deepEqual(after, before);
  assert.equal(h.state.queueIndex, 1); assert.equal(h.state.queue[0].id, 'a');
  assert.deepEqual(clone(h.state.jobOutcomes), []); assert.equal(h.state.funnel, null);
  assert.equal(h.state.progress.label, ''); assert.equal(h.state.phase, 'idle');
  const response = await h.getState(); assert.deepEqual(clone(response.outcomes), []); assert.equal(response.funnel, null);
  h.state.jobOutcomes = []; h.state.funnel = null; // cold worker fallback must also be empty
  const reopened = await h.getState(); assert.deepEqual(clone(reopened.outcomes), []); assert.equal(reopened.funnel, null);
  await assert.rejects(h.c.retryFailedDeliveries(), /没有可安全重试/);
  assert.deepEqual(h.messages, [{ type: 'RUN_VIEW_CLEARED' }]);
});

test('background rejects running, paused, pending review, uncertain, and still-exiting loops', async () => {
  for (const setup of [
    h => { h.state.phase = 'delivering'; }, h => { h.state.phase = 'paused'; },
    h => { h.stored.deliverPaused = true; }, h => { h.stored.snapshot.phase = 'review'; },
    h => { h.stored.snapshot.outcomes = [{ status: 'uncertain' }]; },
    h => { h.stored.active = { status: 'started' }; },
    h => { h.c.deliveryRunPromise = Promise.resolve(); }, h => { h.c.runViewCommandCount = 1; },
  ]) {
    const h = backgroundHarness(); setup(h); const before = clone(h.stored);
    await assert.rejects(h.c.clearRunView(), /不能清空|先核对|结束/);
    assert.deepEqual(h.stored, before); assert.equal(h.messages.length, 0); assert.equal(h.writes.length, 0);
  }
});

test('clear rechecks state after asynchronous reads and retains memory on storage failure', async () => {
  const h = backgroundHarness(); const gate = deferred();
  h.c.chrome.storage.local.get = async () => { await gate.promise; return clone(h.stored); };
  const clearing = h.c.clearRunView(); h.state.phase = 'collecting'; gate.resolve();
  await assert.rejects(clearing, /尚未结束/); assert.equal(h.writes.length, 0);
  h.state.phase = 'done'; const before = clone(h.state);
  h.c.chrome.storage.local.set = async () => { throw new Error('disk full'); };
  await assert.rejects(h.c.clearRunView(), /disk full/);
  assert.deepEqual(h.state, before); assert.equal(h.messages.length, 0);
});

test('prior snapshot writes finish before clearing, and a new manual run waits then owns the new snapshot', async () => {
  const h = backgroundHarness(); const oldGate = deferred();
  h.c.runViewWriteQueue = oldGate.promise.then(() => { h.stored.snapshot.funnel = { collected: 99 }; });
  const gate = deferred(); const originalSet = h.c.chrome.storage.local.set;
  let clearWriting = false;
  h.c.chrome.storage.local.set = async patch => {
    if (!patch.snapshot.outcomes.length) { clearWriting = true; await gate.promise; }
    return originalSet(patch);
  };
  const clearing = h.c.clearRunView();
  await Promise.resolve(); assert.equal(clearWriting, false); oldGate.resolve();
  while (!clearWriting) await new Promise(resolve => setImmediate(resolve));
  let started = false;
  h.c.runCollectInternal = async () => {
    started = true; h.state.phase = 'collecting'; h.state.jobOutcomes = [{ id: 'new', status: 'collected' }];
    h.state.funnel = { collected: 1 }; await h.c.persistRunViewSnapshot();
  };
  const start = h.c.applyRunControl('start_collect', { autoDeliver: false });
  await Promise.resolve(); assert.equal(started, false);
  gate.resolve(); await clearing; await start; await h.c.collectionRunPromise;
  assert.equal(h.stored.snapshot.outcomes[0].id, 'new'); assert.equal(h.state.phase, 'collecting');
});

function imageHarness(initial = {}) {
  const nodes = {};
  const element = () => ({ children: [], events: {}, value: '', checked: false, dataset: {},
    replaceChildren() { this.children = []; }, append(...children) { this.children.push(...children); }, appendChild(child) { this.children.push(child); },
    setAttribute() {}, addEventListener(name, handler) { this.events[name] = handler; }, classList: { toggle() {} },
  });
  const $ = id => nodes[id] ||= element();
  const stored = { ...initial }, writes = [];
  const c = vm.createContext({ $, document: { createElement: element, querySelectorAll: () => [] },
    chrome: { storage: { local: { get: async () => clone(stored), set: async patch => { writes.push(clone(patch)); Object.assign(stored, clone(patch)); } } } },
    userFacingExtensionError: e => e.message, hasExtensionRuntime: () => true, setSaveStatus() {}, configHydrating: true,
    CFG_KEYS: ['useAutoSendImageResume', 'imageResumes'], SalaryPolicy: { normalize: () => ({ mode: 'overlap' }) },
    AutoReplyPolicy: { detectProvider: () => 'custom' }, MODEL_PRESETS: {}, selectedActivity: [],
    renderResumeContentStatus() {}, refreshResumeReport() {}, populateModelSelect() {}, applyAutoReplyMode() {},
    syncActivityChips() {}, applyConversationStrategy() {}, renderConfigurationUi() {},
  });
  vm.runInContext(panel.slice(panel.indexOf('// image-resume-ui:start'), panel.indexOf('// image-resume-ui:end')), c);
  vm.runInContext(fn(panel, 'loadCfg'), c);
  return { c, nodes, $, stored, writes, current: () => clone(vm.runInContext('({imageResumes, imageResumeEnabled})', c)) };
}

test('image UI loads legacy configuration, preserves enabled-with-no-images and defaults missing flag off', async () => {
  for (const config of [{ useAutoSendImageResume: true, imageResumes: [{ path: 'old.png', data: 'data:image/png;base64,old' }] },
    { useAutoSendImageResume: true, imageResumes: [] }, {}]) {
    const h = imageHarness(config); await h.c.loadCfg();
    assert.equal(h.$('useAutoSendImageResume').checked, config.useAutoSendImageResume === true);
    assert.deepEqual(h.current().imageResumes, config.imageResumes || []);
    assert.equal(h.$('imageResumeList').children.length, (config.imageResumes || []).length);
    assert.equal(h.writes.length, 0);
  }
});

test('image add/delete/toggle persist original shape; reload retains the confirmed values', async () => {
  const h = imageHarness(); await h.c.loadCfg();
  const images = [{ path: 'a.png', data: 'data:image/png;base64,a' }, { path: 'b.png', data: 'data:image/png;base64,b' }];
  await h.c.saveImageResumeChange(() => ({ imageResumes: images, useAutoSendImageResume: false }));
  assert.equal(h.$('imageResumeList').children[0].children[0].src, images[0].data);
  await h.$('imageResumeList').children[0].children[2].events.click();
  assert.deepEqual(h.stored.imageResumes, [images[1]]);
  await h.$('useAutoSendImageResume').events.change({ target: { checked: true } });
  await vm.runInContext('imageResumeSaving', h.c);
  await h.c.loadCfg(); assert.equal(h.$('useAutoSendImageResume').checked, true);
  assert.deepEqual(h.current().imageResumes, [images[1]]);
  assert.ok(h.writes.every(patch => Object.keys(patch).sort().join(',') === 'imageResumes,useAutoSendImageResume'));
});

test('image read or storage errors preserve old values; general autosave cannot write failed image changes', async () => {
  const old = { path: 'old.png', data: 'data:image/png;base64,old' };
  const h = imageHarness({ imageResumes: [old], useAutoSendImageResume: true }); await h.c.loadCfg();
  await h.c.saveImageResumeChange(async () => { throw new Error('bad image'); });
  assert.deepEqual(h.current(), { imageResumes: [old], imageResumeEnabled: true });
  h.c.chrome.storage.local.set = async () => { throw new Error('quota'); };
  await h.c.saveImageResumeChange(() => ({ imageResumes: [], useAutoSendImageResume: false }));
  assert.deepEqual(h.current(), { imageResumes: [old], imageResumeEnabled: true });
  assert.equal(h.$('useAutoSendImageResume').checked, true); assert.match(h.$('imageResumeStatus').textContent, /保留原设置.*quota/);
  assert.doesNotMatch(fn(panel, 'saveCfg'), /imageResumes|useAutoSendImageResume/);
  assert.match(panel, /control\.closest\('#greetingPreviewPanel, #aiReplyDebugPanel, #imageResumeConfig'\)/);
});

test('image decoding rejects invalid MIME, read errors and malformed image bytes, accepts a decoded image', async () => {
  const h = imageHarness();
  h.c.FileReader = class { readAsDataURL(file) { if (file.fail) this.onerror(); else { this.result = 'data:image/png;base64,fixed'; this.onload(); } } };
  h.c.Image = class { set src(_) { this.onerror(); } };
  await assert.rejects(h.c.readResumeImage({ name: 'text', type: 'text/plain' }), /图片文件/);
  await assert.rejects(h.c.readResumeImage({ name: 'broken', type: 'image/png', fail: true }), /无法读取/);
  await assert.rejects(h.c.readResumeImage({ name: 'broken', type: 'image/png' }), /无法解析/);
  h.c.Image = class { set src(_) { this.naturalWidth = 20; this.naturalHeight = 20; this.onload(); } };
  assert.deepEqual(clone(await h.c.readResumeImage({ name: 'valid.png', type: 'image/png' })), { path: 'valid.png', data: 'data:image/png;base64,fixed' });
});

test('image saving disables mutation controls; concurrent configuration loading waits for its saved state', async () => {
  const h = imageHarness({ imageResumes: [], useAutoSendImageResume: false }); await h.c.loadCfg();
  const gate = deferred();
  const saving = h.c.saveImageResumeChange(async () => { await gate.promise; return { imageResumes: [{ path: 'new', data: 'data:image/png;base64,new' }], useAutoSendImageResume: true }; });
  assert.equal(h.$('addImageBtn').disabled, true); assert.equal(h.$('useAutoSendImageResume').disabled, true);
  const loading = h.c.loadCfg(); gate.resolve(); await saving; await loading;
  assert.equal(h.current().imageResumes[0].path, 'new'); assert.equal(h.$('useAutoSendImageResume').checked, true);
});

function clearUiHarness() {
  const nodes = {};
  const $ = id => nodes[id] ||= { textContent: '', events: {}, addEventListener(type, handler) { this.events[type] = handler; } };
  let refreshed = 0;
  const c = vm.createContext({ $, runningUiState: false, latestRunOutcomes: [{ id: 'old', status: 'failed' }], lastRunEndReason: '旧完成提示',
    selectedRunResultCategory: 'failed', RUN_RESULT_CATEGORIES: [['succeeded'], ['failed']], runResultPages: { succeeded: 3, failed: 2 },
    runResultOpenDetails: new Set(['old']), runFilterDetails: new Map([['old', '旧原因']]),
    renderRunFunnel: () => {}, renderRunResults: () => {}, renderExecutorCurrentJob: () => {}, renderRuntimeEligibility: () => {},
    refreshExecutorSnapshot: () => refreshed++, userFacingExtensionError: e => e.message,
    chrome: { runtime: { sendMessage: async () => ({ ok: true }) } },
  });
  vm.runInContext(panel.slice(panel.indexOf("let lastExecutorSnapshotPhase = ''"), panel.indexOf('function refreshExecutorSnapshot()')), c);
  vm.runInContext("clearRunViewBackendReason = ''; lastExecutorSnapshotPhase = 'done';", c);
  return { c, $, click: () => $('clearRunView').events.click(), refreshed: () => refreshed };
}

test('clear success response alone resets old summary, categories and pagination without needing a broadcast', async () => {
  const h = clearUiHarness(); await h.click();
  assert.equal(h.c.lastRunEndReason, ''); assert.deepEqual(clone(h.c.latestRunOutcomes), []);
  assert.deepEqual(h.c.runResultPages, { succeeded: 1, failed: 1 });
  assert.equal(h.c.runResultOpenDetails.size, 0); assert.equal(h.c.runFilterDetails.size, 0);
  assert.equal(h.$('phaseText').textContent, '就绪'); assert.equal(h.$('clearRunView').disabled, true);
  assert.match(h.$('clearRunViewStatus').textContent, /暂无本轮记录/); assert.equal(h.refreshed(), 1);
});

test('clear failure keeps displayed results; a delayed success does not erase a newer active run', async () => {
  const failed = clearUiHarness(); failed.c.chrome.runtime.sendMessage = async () => ({ ok: false, error: 'disk full' });
  await failed.click(); assert.equal(failed.c.latestRunOutcomes[0].id, 'old'); assert.equal(failed.c.lastRunEndReason, '旧完成提示');
  assert.match(failed.$('clearRunViewStatus').textContent, /清空失败.*disk full/);
  const h = clearUiHarness(); const gate = deferred(); h.c.chrome.runtime.sendMessage = () => gate.promise;
  const click = h.click();
  vm.runInContext("executorActivityVersion++; lastExecutorSnapshotPhase='collecting';", h.c);
  h.c.runningUiState = true; h.c.latestRunOutcomes = [{ id: 'new' }];
  gate.resolve({ ok: true }); await click;
  assert.equal(h.c.latestRunOutcomes[0].id, 'new'); assert.equal(h.$('clearRunView').disabled, true);
});

test('clear refuses an already accepted command immediately rather than racing its queued delivery', async () => {
  const h = backgroundHarness(); h.c.runViewCommandCount = 1;
  const clearing = h.c.clearRunView(); h.c.runViewCommandCount = 0;
  await assert.rejects(clearing, /尚未结束/); assert.equal(h.writes.length, 0);
});
