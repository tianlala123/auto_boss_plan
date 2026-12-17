const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');
function harness() {
  const nodes = {};
  const $ = id => nodes[id] ||= {textContent:'', value:'', hidden:false, checked:false, disabled:false, dataset:{}, children:[], events:{}, classList:{toggle(){}}, addEventListener(k,fn){this.events[k]=fn}, replaceChildren(){this.children=[]}, appendChild(n){this.children.push(n)}};
  return {$, document:{createElement:()=>({})}, setTimeout(){}};
}
test('T1 unified logs retain chronological context, technical errors, full copy and clear', async()=>{
  const c=harness();let copied='';let cleared=false;
  c.navigator={clipboard:{writeText:async text=>{copied=text}}};
  c.chrome={runtime:{sendMessage:async()=>{cleared=true}}};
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
  c.$('showTechnicalLogs').checked=true;c.$('showTechnicalLogs').events.change();
  assert.equal(c.$('runtimeLogList').children.length,4);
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
