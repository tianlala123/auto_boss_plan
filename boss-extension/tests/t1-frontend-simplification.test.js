const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
function harness() {
  const nodes = {};
  function node() {
    return {textContent:'', value:'', hidden:false, checked:false, disabled:false, dataset:{}, children:[], events:{}, classList:{toggle(){}},
      attributes:{}, setAttribute(k,v){this.attributes[k]=v}, clientHeight:40, top:0,
      get scrollHeight(){return this.children.length * 20},
      get scrollTop(){return this.top},
      set scrollTop(value){this.top=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight))},
      getBoundingClientRect(){const top=this.parent ? this.parent.children.indexOf(this)*20-this.parent.scrollTop : 0;return {top,bottom:top+20}},
      addEventListener(k,fn){this.events[k]=fn}, replaceChildren(){this.children=[];this.top=0}, appendChild(n){n.parent=this;this.children.push(n)}};
  }
  const $ = id => nodes[id] ||= node();
  return {imageResumeSaving:null,imageResumeLoaded:false,imageResumes:[],imageResumeEnabled:false,renderImageResumes(){},executorSnapshotVersion:0,clearRunViewBackendReason:'',renderClearRunViewAction(){},$, document:{createElement:node,querySelectorAll:()=>[]}, setTimeout(){}};
}

function loadFunctions(c, names) {
  for (const name of names) {
    const start = src.indexOf('function ' + name + '(');
    const asyncStart = src.slice(start-6,start) === 'async ' ? start-6 : start;
    vm.runInNewContext(src.slice(asyncStart, src.indexOf('\n}',start)+2),c);
  }
}

test('configuration loading reports pending, rejection and read-only retry before success', async()=>{
  const c=harness(); let rejectRead; let saves=0;
  Object.assign(c,{CFG_KEYS:[],configHydrating:true,selectedActivity:[],MODEL_PRESETS:{},
    chrome:{runtime:{sendMessage(){}},storage:{local:{get:()=>new Promise((_resolve,reject)=>{rejectRead=reject})}}},
    SalaryPolicy:{normalize:()=>({mode:'overlap'})},AutoReplyPolicy:{detectProvider:()=> 'custom'},
    renderResumeContentStatus(){},refreshResumeReport(){},populateModelSelect(){},applyAutoReplyMode(){},syncActivityChips(){},applyConversationStrategy(){},renderConfigurationUi(){},
    scheduleConfigSave(){saves++}});
  loadFunctions(c,['setSaveStatus','hasExtensionRuntime','isExtensionContextInvalidated','userFacingExtensionError','loadCfg']);
  vm.runInNewContext(src.slice(src.indexOf("$('configSaveStatus').addEventListener"),src.indexOf('// ── 载入/保存配置')),c);
  const pending=c.loadCfg();
  assert.equal(c.$('configSaveStatus').textContent,'正在读取配置…');
  rejectRead(new Error('模拟读取失败'));await pending;
  assert.equal(c.$('configSaveStatus').disabled,false);
  assert.match(c.$('configSaveStatus').textContent,/配置读取失败/);
  assert.equal(c.configHydrating,true);
  c.chrome.storage.local.get=async()=>({keyword:'会计',count:80,hrInactiveDays:0,smartGreetingPrompt:'原有要求'});
  await c.$('configSaveStatus').events.click();
  assert.equal(saves,0,'读取失败重试不能保存页面默认值');
  assert.equal(c.$('keyword').value,'会计');assert.equal(c.$('count').value,80);
  assert.equal(c.$('hrInactiveDays').value,0);assert.equal(c.$('smartGreetingPrompt').value,'原有要求');
  assert.equal(c.$('configSaveStatus').textContent,'配置已载入');assert.equal(c.configHydrating,false);
  c.setSaveStatus('error','保存失败');c.$('configSaveStatus').events.click();assert.equal(saves,1);
  c.chrome.storage.local.get=()=>{throw new Error('Extension context invalidated')};
  await c.loadCfg();assert.match(c.$('configSaveStatus').title,/刷新 BOSS 页面/);
  const html=fs.readFileSync(path.join(__dirname,'../src/sidepanel.html'),'utf8');
  assert.match(html,/id="configSaveStatus"[^>]*>正在读取配置…/);
});

test('runtime state read failure is visible, survives other renders and recovers on next snapshot',()=>{
  const c=harness();let response={phase:'delivering',progress:'1/3'};let callback;
  Object.assign(c,{executorSnapshotError:'',runtimeEligibilityOverride:null,lastExecutorSnapshotPhase:'',lastRunEndReason:'',runningUiState:false,reviewQueue:[],
    EXECUTOR_PHASE_LABELS:{delivering:'投递中...',paused:'已暂停',idle:'就绪'},
    buildCurrentRunEligibility:()=>({state:'ready',title:'可以立即投递',detail:'已就绪'}),
    chrome:{runtime:{sendMessage:(_message,cb)=>{callback=cb}}},DeliveryUiState:{formatProgress:p=>p},
    renderExecutorCurrentJob(){},renderDeliveryReceipts(){},renderUncertainRecovery(){},renderRunResults(){},
    applyReviewActionState(){},renderRunFunnel(){},renderNonDeliveryOutcomes(){},setRunning(){}});
  loadFunctions(c,['hasExtensionRuntime','isExtensionContextInvalidated','userFacingExtensionError','setRunActionFeedback','setImmediateRunDisabled','renderRunEligibility','renderRuntimeEligibility','refreshExecutorSnapshot']);
  c.refreshExecutorSnapshot();callback(response);assert.match(c.$('runEligibilityTitle').textContent,/投递中/);
  c.refreshExecutorSnapshot();c.chrome.runtime.lastError={message:'模拟连接中断'};callback();delete c.chrome.runtime.lastError;
  assert.equal(c.$('runEligibilityTitle').textContent,'无法读取运行状态');
  assert.match(c.$('runEligibilityDetail').textContent,/模拟连接中断.*上次读取/);
  c.renderRunEligibility();assert.equal(c.$('runEligibilityTitle').textContent,'无法读取运行状态');
  c.refreshExecutorSnapshot();callback({phase:'paused',blocker:'用户暂停',progress:'2/3'});
  assert.equal(c.$('runEligibilityTitle').textContent,'投递已暂停');assert.equal(c.$('progText').textContent,'2/3');
  assert.equal(c.$('btnPause').textContent,'继续');
  c.refreshExecutorSnapshot();callback(undefined);assert.equal(c.$('runEligibilityTitle').textContent,'无法读取运行状态');
  c.refreshExecutorSnapshot();callback({phase:'idle'});
  assert.equal(c.$('runEligibilityTitle').textContent,'可以立即投递');assert.equal(c.$('progText').textContent,'');
  c.chrome.runtime.sendMessage=()=>{throw new Error('Extension context invalidated')};c.refreshExecutorSnapshot();
  assert.match(c.$('runEligibilityDetail').textContent,/刷新 BOSS 页面/);
  assert.equal(c.$('btnDeliverNow').disabled,false,'连接提示本身不增加投递门禁');
  c.chrome={};c.refreshExecutorSnapshot();
  assert.equal(c.$('runEligibilityTitle').textContent,'当前为页面预览');
  assert.doesNotMatch(c.$('runEligibilityDetail').textContent,/undefined|上次读取|自动更新/);
});

test('logs follow only at bottom and keep the reading anchor when view switches',()=>{
  const c=harness();
  vm.runInNewContext(src.slice(src.indexOf('// 日志：用户摘要'),src.indexOf('// ── 完整 JD 招呼语预览')),c);
  const list=c.$('runtimeLogList');
  for(let i=0;i<10;i++)c.addLog('记录'+i,'info',i%2?'summary':'diagnostic',`2026-10-09T00:00:${String(i).padStart(2,'0')}Z`);
  assert.equal(list.scrollTop,60);
  list.scrollTop=20;
  c.addLog('新记录','info','summary','2026-10-09T00:01:00Z');
  assert.equal(list.scrollTop,20);
  const key=list.children[1].dataset.logKey;
  c.$('runtimeLogTechnical').events.click();
  assert.equal(list.children.find(n=>n.dataset.logKey===key).getBoundingClientRect().top,0);
  c.$('runtimeLogProcess').events.click();
  assert.equal(list.scrollTop,20);
  list.scrollTop=list.scrollHeight;
  c.addLog('末条','info','summary','2026-10-09T00:02:00Z');
  assert.equal(list.scrollTop,list.scrollHeight-list.clientHeight);
});
test('T1 unified logs retain chronological context, technical errors, full copy and clear', async()=>{
  const c=harness();let copied='';let cleared=false;
  c.navigator={clipboard:{writeText:async text=>{copied=text}}};
  c.chrome={runtime:{sendMessage:async message=>{assert.equal(message.type,'CLEAR_RUNTIME_LOGS');cleared=true}}};
  vm.runInNewContext(src.slice(src.indexOf('// 日志：用户摘要'),src.indexOf('// ── 完整 JD 招呼语预览')),c);
  c.addLog('补充岗位','info','summary','2026-10-06T01:02:00Z');
  c.addLog('技术内容','info','diagnostic','2026-10-06T01:01:00Z');
  c.addLog('开始','info','summary','2026-10-06T01:00:00Z');
  c.addLog('API失败','error','diagnostic','2026-10-06T01:03:00Z');
  c.addLog('开始','info','summary','2026-10-06T01:00:00Z');
  assert.equal(c.$('runtimeLogList').children.length,3);
  assert.match(c.$('runtimeLogList').children[0].textContent,/开始/);
  assert.match(c.$('runtimeLogList').children[2].textContent,/失败.*API失败/);
  await c.$('copyLog').events.click();assert.match(copied,/技术内容/);
  const completeCopy=copied;
  assert.equal(c.$('runtimeLogProcess').attributes['aria-pressed'],'true');
  c.$('runtimeLogTechnical').events.click();
  assert.equal(c.$('runtimeLogList').children.length,4);
  assert.equal(c.$('runtimeLogTechnical').attributes['aria-pressed'],'true');
  await c.$('copyLog').events.click();assert.equal(copied,completeCopy);
  c.addLog('tokens 输入/输出=120/60','info','diagnostic','2026-10-06T01:04:00Z');
  assert.equal(c.$('runtimeLogList').children.length,5);
  c.$('runtimeLogProcess').events.click();assert.equal(c.$('runtimeLogList').children.length,3);
  await c.$('copyLog').events.click();assert.match(copied,/tokens 输入\/输出=120\/60/);
  c.$('clearLog').events.click();assert.equal(cleared,true);
  assert.equal(c.$('runtimeLogList').hidden,true);assert.equal(c.$('runtimeLogEmpty').hidden,false);
});
test('T1 pause, resume and stop errors stay beside controls and allow retry',async()=>{
  const c=harness();
  Object.assign(c,{chrome:{runtime:{sendMessage:async()=>({ok:false,error:'模拟网络错误'})}},userFacingExtensionError:e=>e.message,addLog(){}});
  const feedback=src.slice(src.indexOf('function setRunActionFeedback('));
  vm.runInNewContext(feedback.slice(0,feedback.indexOf('\n}')+2),c);
  vm.runInNewContext(src.slice(src.indexOf("$('btnPause').addEventListener"),src.indexOf('async function resolveUncertainDelivery')),c);
  for(const label of ['暂停','继续']) {
    c.$('btnPause').textContent=label;await c.$('btnPause').events.click();
    assert.equal(c.$('btnPause').disabled,false);assert.equal(c.$('btnPause').textContent,label);
    assert.equal(c.$('runActionFeedback').hidden,false);assert.match(c.$('runActionFeedback').textContent,/模拟网络错误/);
  }
  await c.$('btnStop').events.click();assert.equal(c.$('btnStop').disabled,false);
  assert.match(c.$('runActionFeedback').textContent,/停止失败.*模拟网络错误/);
});
test('T1 rejected start clears collecting state and permits another attempt',async()=>{
  const c=harness();let phase='idle';let sends=0;
  Object.assign(c,{saveResumeContent:async()=>{},saveCfg:async()=>{},setSaveStatus(){},renderConfigurationUi(){},renderRunEligibility:()=>({state:phase==='idle'?'ready':'waiting'}),renderRuntimeEligibility:p=>{phase=p;c.$('btnDeliverNow').disabled=p!=='idle'},renderRunFunnel(){},renderNonDeliveryOutcomes(){},renderRunResults(){},applyReviewActionState(){},setRunning(){},renderExecutorCurrentJob(){},setRunActionFeedback:t=>{c.$('runActionFeedback').textContent=t},addLog(){},chrome:{runtime:{sendMessage:(_msg,cb)=>{sends++;cb({ok:false,error:'模拟启动失败'})}}}});
  vm.runInNewContext(src.slice(src.indexOf('async function startImmediateRun('),src.indexOf("$('btnDeliverNow').addEventListener")),c);
  await c.startImmediateRun(true);assert.equal(phase,'idle');assert.equal(c.$('btnDeliverNow').disabled,false);
  assert.match(c.$('runActionFeedback').textContent,/模拟启动失败/);
  await c.startImmediateRun(true);assert.equal(sends,2);
});

test('ordinary preview hides API TypeErrors while real extension failures stay actionable',()=>{
  const c=harness();
  loadFunctions(c,['hasExtensionRuntime','isExtensionContextInvalidated','userFacingExtensionError']);
  for (const api of [undefined, {}, {runtime:{}}]) {
    c.chrome=api;
    assert.match(c.userFacingExtensionError(new TypeError('sendMessage undefined')),/普通页面预览/);
    assert.doesNotMatch(c.userFacingExtensionError(new TypeError('sendMessage undefined')),/TypeError|undefined/);
  }
  c.chrome={runtime:{sendMessage(){}}};
  assert.equal(c.userFacingExtensionError(new Error('网络读取失败')),'网络读取失败');
  assert.match(c.userFacingExtensionError(new Error('Extension context invalidated')),/刷新 BOSS 页面/);
});

function personalSettingsHarness(stored) {
  const c=harness();
  Object.assign(c,{CFG_KEYS:['aiRole','smartGreetingPrompt'],configHydrating:true,selectedActivity:['不限'],MODEL_PRESETS:{},conversationStrategy:'balanced',
    chrome:{runtime:{sendMessage(){}},storage:{local:{get:async()=>({...stored}),set:async value=>Object.assign(stored,value)}}},
    SalaryPolicy:{normalize:()=>({mode:'overlap'})},AutoReplyPolicy:{detectProvider:()=> 'custom',MODES:{OFF:'off'},resolveModelProfile:()=>({})},
    RunFunnel:{resolveCandidateTarget:()=>80},splitConfigValues:()=>[],selectedAIModel:()=>'',selectedAutoReplyMode:()=> 'off',
    renderResumeContentStatus(){},refreshResumeReport(){},populateModelSelect(){},applyAutoReplyMode(){},syncActivityChips(){},applyConversationStrategy(){},
    setDependentPanel(){},updateInstantFlowUi(){},renderRunEligibility(){},readSalaryForm:()=>({}),readDaySetting:()=>0,recheckDeliveryScheduleAfterConfigChange(){}});
  loadFunctions(c,['hasExtensionRuntime','isExtensionContextInvalidated','userFacingExtensionError','setSaveStatus','renderConfigurationUi','loadCfg','saveCfg']);
  return c;
}

test('merged optional settings preserve stored values, edited values and cleared values after reload',async()=>{
  for (const initial of [{aiRole:'',smartGreetingPrompt:''},{aiRole:'会使用Visio',smartGreetingPrompt:''},{aiRole:'',smartGreetingPrompt:'语气自然'},{aiRole:'会使用Visio',smartGreetingPrompt:'语气自然'}]) {
    const stored={...initial};const c=personalSettingsHarness(stored);
    await c.loadCfg();
    assert.equal(c.$('aiRole').value,initial.aiRole);assert.equal(c.$('smartGreetingPrompt').value,initial.smartGreetingPrompt);
    assert.equal(c.$('manageLegacyResume').hidden,!(initial.aiRole||initial.smartGreetingPrompt));
    c.$('aiRole').value=' 补充经历 ';c.$('smartGreetingPrompt').value=' 简洁介绍 ';
    await c.saveCfg();
    const restored=personalSettingsHarness(stored);await restored.loadCfg();
    assert.equal(restored.$('aiRole').value,'补充经历');assert.equal(restored.$('smartGreetingPrompt').value,'简洁介绍');
    assert.equal(restored.$('manageLegacyResume').hidden,false);
    restored.$('aiRole').value='';await restored.saveCfg();assert.equal(restored.$('manageLegacyResume').hidden,false);
    restored.$('smartGreetingPrompt').value='';await restored.saveCfg();assert.equal(restored.$('manageLegacyResume').hidden,true);
    const cleared=personalSettingsHarness(stored);await cleared.loadCfg();
    assert.equal(cleared.$('aiRole').value,'');assert.equal(cleared.$('smartGreetingPrompt').value,'');assert.equal(cleared.$('manageLegacyResume').hidden,true);
  }
});

test('both optional fields retain automatic save and jump opens their single details',()=>{
  const c=personalSettingsHarness({});let saved=0;let compact;let revealed;let focused;
  const details={open:false,showModal(){this.open=true}};
  for(const id of ['aiRole','smartGreetingPrompt']) {
    Object.assign(c.$(id),{closest:selector=>selector==='dialog'?details:null,matches:selector=>selector==='input, textarea, select, button',focus:()=>{focused=id}});
  }
  c.document.querySelectorAll=()=>[c.$('aiRole'),c.$('smartGreetingPrompt')];
  c.scheduleConfigSave=delay=>{assert.equal(delay,500);saved++};
  const begin=src.indexOf("document.querySelectorAll('.config-card input,");
  vm.runInNewContext(src.slice(begin,src.indexOf('async function loadCfg',begin)),c);
  for(const id of ['aiRole','smartGreetingPrompt']) {c.$(id).value='有内容';c.$(id).events.input()}
  assert.equal(saved,2);assert.equal(c.$('manageLegacyResume').hidden,false);
  Object.assign(c,{setPanelCompact:value=>{compact=value},revealWorkspaceForTarget:target=>{revealed=target},setTimeout:fn=>fn()});
  loadFunctions(c,['focusConfigurationTarget']);
  for(const id of ['aiRole','smartGreetingPrompt']) {
    details.open=false;c.focusConfigurationTarget(id);
    assert.equal(details.open,true);assert.equal(compact,false);assert.equal(focused,id);assert.equal(revealed,c.$(id));
  }
});

test('legacy settings are hidden by default and attachment is outside the management dialog',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../src/sidepanel.html'),'utf8');
  const start=html.indexOf('<dialog id="personalExtraDetails"');const end=html.indexOf('</dialog>',start);const block=html.slice(start,end);
  assert.ok(start>=0&&end>start);
  for(const id of ['aiRole','smartGreetingPrompt']) assert.match(block,new RegExp('textarea id="'+id+'"'));
  assert.match(html,/id="manageLegacyResume" hidden/);assert.match(block,/岗位匹配、招呼语和自动回复/);
  assert.ok(html.indexOf('id="useAutoSendResume"',start)>end);
});

test('preview configuration does not offer retry or read storage',async()=>{
  const c=personalSettingsHarness({});let reads=0;
  c.chrome={storage:{local:{get:()=>{reads++;throw new Error('should not read')}}}};
  await c.loadCfg();
  assert.equal(reads,0);assert.equal(c.$('configSaveStatus').textContent,'页面预览');
  assert.equal(c.$('configSaveStatus').disabled,true);assert.equal(c.$('configSaveStatus').className,'save-status state-preview');
  assert.match(c.$('configSaveStatus').title,/普通页面预览/);
});

test('log toolbar stays visible; diagnostic-only logs remain discoverable and warnings remain visible',()=>{
  const c=harness();c.chrome={runtime:{sendMessage:async()=>{}}};
  vm.runInNewContext(src.slice(src.indexOf('// 日志：用户摘要'),src.indexOf('// ── 完整 JD 招呼语预览')),c);
  c.renderRuntimeLogs();assert.equal(c.$('runtimeLogTools').hidden,false);
  assert.equal(c.$('runtimeLogEmpty').textContent,'暂无运行记录。');
  c.addLog('技术数据','info','diagnostic','2026-10-09T00:00:00Z');
  assert.equal(c.$('runtimeLogTools').hidden,false);assert.match(c.$('runtimeLogEmpty').textContent,/技术详情/);
  c.addLog('技术警告','warn','diagnostic','2026-10-09T00:00:01Z');
  c.addLog('技术错误','error','diagnostic','2026-10-09T00:00:02Z');
  assert.equal(c.$('runtimeLogList').children.length,2);
  assert.match(c.$('runtimeLogList').children[0].textContent,/提醒.*技术警告/);
  assert.match(c.$('runtimeLogList').children[1].textContent,/失败.*技术错误/);
  c.$('runtimeLogTechnical').events.click();
  assert.equal(c.$('runtimeLogList').children.length,3);
  assert.match(c.$('runtimeLogList').children[0].textContent,/技术数据/);
  c.$('clearLog').events.click();assert.equal(c.$('runtimeLogTools').hidden,false);
  const html=fs.readFileSync(path.join(__dirname,'../src/sidepanel.html'),'utf8');
  assert.match(html,/id="runtimeLogTools">/);
  assert.doesNotMatch(html, /runtimeLogDetails|data-toggle="runtimeLogBody"/);
  assert.match(html, /id="runtimeLogProcess" aria-pressed="true"/);
  assert.match(html, /id="runtimeLogTechnical" aria-pressed="false"/);
  assert.match(html, /class="log-actions">.*id="copyLog".*id="clearLog"/);
  assert.doesNotMatch(html,/showTechnicalLogs/);
});

test('legacy dialog refreshes entry after native close and clearing reports storage failures honestly',async()=>{
  const stored={aiRole:'旧内容',smartGreetingPrompt:''};const c=personalSettingsHarness(stored);await c.loadCfg();
  vm.runInNewContext(src.slice(src.indexOf("$('manageLegacyResume').addEventListener"),src.indexOf("$('resumeTextInput').addEventListener('input'")),c);
  c.chrome.storage.local.set=async()=>{throw new Error('模拟写入失败')};await c.$('clearLegacyResume').events.click();
  assert.match(c.$('legacyResumeStatus').textContent,/清空保存失败/);assert.equal(stored.aiRole,'旧内容');assert.equal(c.$('aiRole').value,'旧内容');
  c.$('aiRole').value='旧内容';c.renderConfigurationUi();assert.equal(c.$('manageLegacyResume').hidden,false);
  c.$('aiRole').value='';c.$('personalExtraDetails').events.close();assert.equal(c.$('manageLegacyResume').hidden,true);
  c.chrome.storage.local.set=async patch=>Object.assign(stored,patch);await c.$('clearLegacyResume').events.click();
  assert.equal(stored.aiRole,'');assert.equal(c.$('legacyResumeStatus').textContent,'已有内容已清空。');
});
