const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');

test('天数保存保留0，空值使用原默认值，重新载入保留0', async () => {
  const nodes = {};
  const $ = id => nodes[id] ||= {value:'',checked:false};
  let saved;
  const context = {$,readSalaryForm:()=>({}),selectedAIModel:()=>'',selectedAutoReplyMode:()=> 'off',
    AutoReplyPolicy:{MODES:{OFF:'off'}},selectedActivity:[],conversationStrategy:'',
    chrome:{storage:{local:{set:async config=>{saved=config}}}},renderConfigurationUi(){},recheckDeliveryScheduleAfterConfigChange(){}};
  const code = src.slice(src.indexOf('function readDaySetting'),src.indexOf('// 日志：用户摘要'));
  vm.runInNewContext(code,context);
  for(const value of ['0','12','']) {
    for(const id of ['hrInactiveDays','dedupeJobDays','dedupeCompanyDays']) $(id).value=value;
    await context.saveCfg();
    assert.equal(saved.hrInactiveDays,value===''?14:Number(value));
    assert.equal(saved.dedupeJobDays,value===''?7:Number(value));
    assert.equal(saved.dedupeCompanyDays,value===''?7:Number(value));
  }
  const lines=src.split('\n').filter(line=>/if \(data\.(hrInactiveDays|dedupeJobDays|dedupeCompanyDays)/.test(line)).join('\n');
  vm.runInNewContext(lines,{$,data:{hrInactiveDays:0,dedupeJobDays:0,dedupeCompanyDays:0}});
  assert.equal($('hrInactiveDays').value,0);
  assert.equal($('dedupeJobDays').value,0);
  assert.equal($('dedupeCompanyDays').value,0);
});

test('试运行显示生成正文与未生成状态，正文转义且普通挑选不混入预览',()=>{
  const node={querySelectorAll:()=>[]};
  const escapeHtml = value=>String(value).replaceAll('<','&lt;').replaceAll('>','&gt;');
  const ctx={$:()=>node,reviewQueue:[{name:'会计',greeting:'<b>已有正文</b>'},{name:'设计'}],reviewIsDryRun:true,DesktopBridge:{escapeHtml},SalaryPolicy:{parse:()=>null}};
  vm.runInNewContext(src.slice(src.indexOf('function renderReviewList('),src.indexOf('async function analyzeJD(')),ctx);
  ctx.renderReviewList();
  assert.match(node.innerHTML,/&lt;b&gt;已有正文/);
  assert.match(node.innerHTML,/本岗位未生成招呼语/);
  ctx.reviewIsDryRun=false;ctx.renderReviewList();
  assert.doesNotMatch(node.innerHTML,/已有正文|本岗位未生成招呼语/);
});

test('预览输入变化使旧结果失效，等待中的旧请求不能重新显示',async()=>{
  const nodes={};const $=id=>nodes[id]||={value:'',hidden:false,events:{},addEventListener(event,fn){this.events[event]=fn}};
  let resolve;
  const ctx={$ ,saveCfg:async()=>{},chrome:{runtime:{sendMessage:()=>new Promise(r=>{resolve=r})}}};
  vm.runInNewContext(src.slice(src.indexOf('// ── 完整 JD 招呼语预览'),src.indexOf('// ── P1：AI 回复模拟调试台')),ctx);
  $('greetingPreviewName').value='岗位A';$('greetingPreviewJd').value='完整JD';
  const pending=$('runGreetingPreview').events.click();
  await new Promise(setImmediate);
  $('greetingPreviewName').value='岗位B';$('greetingPreviewName').events.input();
  resolve({ok:true,greeting:'岗位A的旧结果'});await pending;
  assert.equal($('greetingPreviewResult').hidden,true);
  assert.match($('greetingPreviewStatus').textContent,/输入已变化/);
  assert.equal($('runGreetingPreview').disabled,false);
  const next=$('runGreetingPreview').events.click();await new Promise(setImmediate);
  resolve({ok:true,greeting:'岗位B的正文'});await next;
  assert.equal($('greetingPreviewResult').hidden,false);
  $('greetingPreviewJd').events.input();
  assert.equal($('greetingPreviewResult').hidden,true);
});

test('模拟按钮成功失败后均恢复运行模拟，恢复收集不冒充投递阶段',async()=>{
  const nodes={};const $=id=>nodes[id]||={value:'',checked:false,textContent:'',addEventListener(_,fn){this.click=fn}};
  let fail=false;
  const ctx={$ ,saveCfg:async()=>{},conversationStrategy:'',chrome:{runtime:{sendMessage:async()=>{if(fail)throw new Error('API失败');return {ok:true,action:'draft',phase:0,reply:'模拟正文'}}}}};
  vm.runInNewContext(src.slice(src.indexOf('const DEBUG_PHASE_LABELS'),src.indexOf('// ── 最近 AI 操作')),ctx);
  $('debugHrMessage').value='介绍项目';
  for(const shouldFail of [false,true]){fail=shouldFail;await $('runReplyDebug').click();assert.equal($('runReplyDebug').textContent,'运行模拟');assert.equal($('runReplyDebug').disabled,false);}
  fail=false;
  ctx.setRunActionFeedback=message=>{$('runActionFeedback').textContent=message||''};
  ctx.refreshExecutorSnapshot=()=>{$('phaseText').textContent='收集中...'};
  vm.runInNewContext(src.slice(src.indexOf("$('btnPause').addEventListener"),src.indexOf("$('btnStop').addEventListener")),ctx);
  $('btnPause').textContent='继续';await $('btnPause').click();
  assert.equal($('phaseText').textContent,'收集中...');
});

test('测试字段不触发配置保存，真实配置字段仍保存',()=>{
  const controls=[true,true,false].map(temporary=>({closest:()=>temporary,matches:()=>false,addEventListener(_,fn){this.input=fn}}));
  let saves=0;
  const start=src.indexOf("document.querySelectorAll('.config-card input");
  vm.runInNewContext(src.slice(start,src.indexOf('// ── 载入/保存配置',start)),{document:{querySelectorAll:()=>controls},renderConfigurationUi(){},scheduleConfigSave(){saves++},saveGroupForControl:()=> 'basic'});
  assert.equal(controls[0].input,undefined);assert.equal(controls[1].input,undefined);
  controls[2].input();assert.equal(saves,1);
});

test('活跃选项为原生按钮，点击与载入均同步视觉和可访问选中状态',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../src/sidepanel.html'),'utf8');
  const names=['不限','在线','刚刚活跃','今日活跃','3日内活跃','本周活跃','2周内活跃'];
  const chips=names.map(val=>({dataset:{val},attributes:{},active:false,classList:{toggle(_,active){chips.find(c=>c.dataset.val===val).active=active}},setAttribute(k,v){this.attributes[k]=v},addEventListener(_,fn){this.click=fn}}));
  const ctx={document:{querySelectorAll:()=>chips},renderConfigurationUi(){},scheduleConfigSave(){}};
  vm.runInNewContext(src.slice(src.indexOf('// 活跃状态 chips'),src.indexOf('// 策略选择器')),ctx);
  for(const name of names)assert.ok(html.includes('type="button" class="chip" data-val="'+name+'"'));
  assert.equal(chips[1].attributes['aria-pressed'],'true');
  chips[0].click();assert.equal(chips[0].active,true);assert.equal(chips[1].attributes['aria-pressed'],'false');
  chips[1].click();assert.equal(chips[0].attributes['aria-pressed'],'false');assert.equal(chips[1].active,true);
  vm.runInNewContext("selectedActivity=['2周内活跃'];syncActivityChips()",ctx);
  assert.equal(chips[6].active,true);assert.equal(chips[1].active,false);
  assert.match(src.slice(src.indexOf('function loadCfg'),src.indexOf('function readDaySetting')),/syncActivityChips\(\)/);
});
