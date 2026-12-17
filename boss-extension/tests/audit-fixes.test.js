const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
const bg=read('background.js'), panel=read('sidepanel.js'), search=read('content-search.js');
const S=require('../src/extension-schedule.js');
const chat=read('content-chat.js');
const Reply=require('../src/auto-reply-policy.js');
function part(s,a,b){ const x=s.indexOf(a),y=s.indexOf(b,x); assert(x>=0&&y>x);return s.slice(x,y); }
function load(code,values){const c=vm.createContext(values);vm.runInContext(code,c);return c;}
const schedule={enabled:true,scheduleId:'test',mode:'deliver',groups:[{id:'a',keyword:'FDE',quota:20,enabled:true}],windows:['00:00-23:59'],days:[1,2,3,4,5,6,7],dailyLimit:100,jitterMinutes:0};

test('新计划默认自动投递，已保存的挑选模式保留',()=>{
  assert.equal(S.normalizeSchedule({}).mode,'deliver');
  assert.equal(S.normalizeSchedule({...schedule,mode:'review'}).mode,'review');
});
test('停止今日后，安排的下一窗口不属于今天',()=>{
  const now=new Date(2026,8,14,14);
  const next=S.findNextSlot(schedule,{stoppedLocalDate:S.localDateKey(now)},now,{includeActiveWindow:true});
  assert.equal(S.localDateKey(next.scheduledAt),'2026-09-15');
});
test('旧随机休息阻塞清除，允许原窗口重新执行',async()=>{
  let stored={plan:schedule,runtime:{status:'waiting',pauseKind:'day_off',currentSlotKey:'old',usedSlotKeys:['old','finished'],blocker:'休息'}};
  const c=load(part(bg,'function normalizeScheduleRuntime(', 'async function writeDeliveryScheduleRuntime('),{
    Date,ExtensionSchedule:S,DELIVERY_SCHEDULE_KEY:'plan',DELIVERY_SCHEDULE_RUNTIME_KEY:'runtime',state:{},
    chrome:{storage:{local:{get:async()=>stored,set:async p=>Object.assign(stored,p)}}},
  });
  const result=await c.readDeliveryScheduleState();
  assert.equal(result.runtime.pauseKind,'');assert.equal(result.runtime.status,'idle');
  assert.deepEqual(Array.from(result.runtime.usedSlotKeys),['finished']);
  assert.doesNotMatch(bg,/SendPolicy\.resolveDayDecision/);
});
function controls(){
  const state={phase:'collecting',queue:[],queueIndex:0,jobOutcomes:[]};
  const runtime={status:'collecting',currentSlotKey:'slot',pauseKind:''};let deliveries=0,alarms=0;
  const c=load(part(bg,'async function applyRunControl(', '// resume-analysis-report:start'),{
    contactWaitTabId:null,runViewClearPromise:null,runViewCommandCount:0,
    state,collectionRunPromise:Promise.resolve(),deliveryRunPromise:null,collectionPhaseBeforePause:'collecting',
    chrome:{storage:{local:{remove:async()=>{}}}},log(){},pushPhase(){},RunFunnel:{jobKey:()=>''},
    enterPausedState:async()=>{state.paused=true;state.phase='paused';runtime.pauseKind='runtime';},
    runDeliver:async()=>{deliveries++;},updateRunJobState:async()=>{},
    readDeliveryScheduleState:async()=>({runtime}),writeDeliveryScheduleRuntime:async p=>Object.assign(runtime,p),
    scheduleNextDeliveryAlarm:async()=>{alarms++;},
  });return {c,state,runtime,get deliveries(){return deliveries;},get alarms(){return alarms;}};
}
test('暂停收集后继续恢复收集，不启动空投递',async()=>{
  const h=controls();await h.c.applyRunControl('pause');await h.c.applyRunControl('resume');
  assert.equal(h.state.phase,'collecting');assert.equal(h.state.paused,false);assert.equal(h.deliveries,0);
});
test('停止本轮结束定时批次，并安排下一窗口',async()=>{
  const h=controls();await h.c.applyRunControl('stop');assert.equal(h.runtime.status,'completed');
  assert.equal(h.runtime.pendingQueue,false);assert.equal(h.alarms,1);assert.equal(h.state.aborted,true);
});
test('收集暂停会等待，继续释放；等待期间停止返回false',async()=>{
  for(const stop of [false,true]){
    const state={paused:true,aborted:false};let wake;
    const c=load(part(bg,'async function waitForCollectionResume(', 'async function runCollectInternal('),{state,sleep:()=>new Promise(r=>{wake=r;})});
    let done=false;const p=c.waitForCollectionResume().then(x=>{done=true;return x;});
    await Promise.resolve();assert.equal(done,false);state.paused=false;state.aborted=stop;wake();assert.equal(await p,!stop);
  }
});
test('收集到自动投递转换在暂停期间不会启动发送',async()=>{
  let proceed,started=0;
  const c=load('async function transition(controlContext){'+part(bg,'  if (!await waitForCollectionResume()) return;\n  if (controlContext?.autoDeliver', '  if ((controlContext?.autoDeliver || controlContext?.scheduleSlotKey)')+'}',{
    state:{queue:[{}]},waitForCollectionResume:()=>new Promise(r=>{proceed=r;}),
    updateRunJobState:async()=>{},runDeliver:async()=>{started++;},log(){},
  });
  const p=c.transition({autoDeliver:true});await Promise.resolve();assert.equal(started,0);proceed(false);await p;assert.equal(started,0);
});
test('JD下载提示超时失败，职责正文优先于提示容器',async()=>{
  const valid='岗位职责：负责企业客户需求调研、方案设计、软件开发与交付。任职要求：掌握项目开发和客户沟通能力。';
  for(const text of ['下载 BOSS直聘 App 查看更多岗位'.repeat(4),valid]){
    let now=0;const c=load(part(search,'  async function openJD(', '  // 保留指针'),{
      window:{location:{pathname:'/job_detail/a.html'}},Date:{now:()=>now},sleep:async ms=>{now+=ms;},
      SELECTORS:{jobs:{jobDesc:'.desc',jobDetailBox:'.box'}},
      document:{querySelectorAll:s=>[{innerText:s==='.desc'?text:'下载 App 查看更多职位'}]},
    });const r=await c.openJD({id:'a'});assert.equal(r.success,text===valid);
  }
});
test('JD失败只重试一次，仍失败跳过且不进入AI步骤',async()=>{
  for(const recover of [false,true]){
    let attempts=0,skips=0;
    const code=part(bg,'      let jdr;', '      // 完整 JD 否决词');
    const c=load('async function probe(){let jd="";for(let i=0;i<1;i++){'+code+'return true;}return false;}',{
      state:{},tab:{id:1},job:{},sendToTab:async()=>{attempts++;return recover&&attempts===2?{success:true,jd:'正文'}:{success:false,error:'下载提示'};},
      sleep:async()=>{},log(){},skipBeforeSend:async()=>{skips++;},
    });assert.equal(await c.probe(),recover);assert.equal(attempts,2);assert.equal(skips,recover?0:1);
  }
});
test('计划保存返回不覆盖用户当前的现在执行选择',()=>{
  const nodes={runModeSchedule:{checked:false},deliveryScheduleDays:{querySelectorAll:()=>[]}};
  const c=load(part(panel,'function renderDeliveryScheduleStatus(', 'function renderDeliveryScheduleDraftState('),{
    deliveryScheduleFormHydrated:true,renderScheduleRuntimeStrip(){},renderSchedulePlanCenter(){},renderScheduleGroups(){},renderScheduleWindows(){},
    ExtensionSchedule:S,document:{querySelector:()=>null},updateTaskRunModeUi(){throw Error('不应切换模式');},
    $:id=>{if(id==='deliveryScheduleBadge')throw Error('render done');return nodes[id]||(nodes[id]={});},
  });assert.throws(()=>c.renderDeliveryScheduleStatus({schedule},{forceForm:true}),/render done/);assert.equal(nodes.runModeSchedule.checked,false);
});
test('空节点补齐正文后入队一次，切换会话时的历史不补发',()=>{
  let queued=0;
  const c=load(part(chat,'  function queueIncomingMessage(', '  async function reportReplyResult('),{
    Date,processedIncomingNodes:new WeakSet(),currentConversationMeta:()=>({id:'a',stable:true}),conversationChangedAt:0,
    chrome:{runtime:{sendMessage:async()=>{}}},currentPositionName:()=>'',location:{href:'mock'},
    incomingMessageId:()=>'',queueIncomingPayload:()=>{queued++;return true;},
  });
  const node={textContent:''};c.queueIncomingMessage(node);node.textContent='能介绍一下项目吗？';c.queueIncomingMessage(node);c.queueIncomingMessage(node);
  assert.equal(queued,1);
  c.conversationChangedAt=Date.now();const history={textContent:'历史消息'};c.queueIncomingMessage(history);
  c.conversationChangedAt=0;c.queueIncomingMessage(history);assert.equal(queued,1);
});
test('会话识别失败回执展示待处理原因，不尝试发送',async()=>{
  const reports=[];
  const c=load(part(chat,'  async function handleIncomingMessage(', '  async function setupAutoReply('),{
    AutoReplyPolicy:Reply,currentAutoReplyMode:'auto_routine',latestMessageKeyByConversation:new Map([['a','m']]),
    generatingConversations:new Set(),refreshAutoReplyControl:async()=>{},
    chrome:{runtime:{sendMessage:async()=>({ok:true,action:'handoff',reason:'无法识别会话'})}},
    reportReplyResult:async p=>reports.push(p),chatAssistantPanel:null,location:{href:'mock'},
  });
  await c.handleIncomingMessage({text:'消息',meta:{id:'a'},messageKey:'m',context:{}});
  assert.equal(reports.length,1);assert.equal(reports[0].status,'pending');assert.equal(reports[0].sent,false);
  assert.equal(reports[0].reason,'无法识别会话');
});
