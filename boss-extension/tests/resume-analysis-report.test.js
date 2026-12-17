const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const bg = fs.readFileSync(path.join(__dirname,'../src/background.js'),'utf8');
const ui = fs.readFileSync(path.join(__dirname,'../src/sidepanel.js'),'utf8');
const html = fs.readFileSync(path.join(__dirname,'../src/sidepanel.html'),'utf8');
const text='负责访谈客户，整理需求并制作原型。';
function backend(stored={resumeText:text,resumeAnalysis:'旧分析不变'}) {
  let calls=0;let responder=async()=>JSON.stringify({items:[{summary:'需求调研与原型制作',quote:text}]});
  const writes=[];
  const c={TextEncoder,Date,getCfg:async()=>({...stored,resumeText:stored.resumeText||stored.publishedResumeText||''}),
    sha256Hex:async bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),
    callAI:async(...args)=>{calls++;return responder(...args)},
    chrome:{storage:{local:{get:async()=>({...stored}),set:async patch=>{writes.push(patch);Object.assign(stored,patch)}}}}};
  vm.createContext(c);vm.runInContext(bg.slice(bg.indexOf('// resume-analysis-report:start'),bg.indexOf('// resume-analysis-report:end')),c);
  return {c,stored,writes,calls:()=>calls,respond:fn=>{responder=fn}};
}
test('successful report persists independently, same text reload reuses without another AI call',async()=>{
  const h=backend();const report=await h.c.analyzeResumeReport(' '+text+' ');
  assert.equal(h.calls(),1);assert.equal(h.stored.resumeAnalysis,'旧分析不变');
  assert.deepEqual(Object.keys(h.writes[0]),['resumeAnalysisReport']);
  assert.deepEqual(Object.keys(report).sort(),['generatedAt','items','resumeHash']);
  const fresh=backend(h.stored);assert.equal((await fresh.c.readResumeAnalysisReport(text)).resumeHash,report.resumeHash);
  await fresh.c.analyzeResumeReport(text);assert.equal(fresh.calls(),0);
  h.respond(async(cfg,messages)=>{assert.equal(messages[1].content,text);return JSON.stringify({items:[{summary:'整理需求',quote:'整理需求'}]})});
  await h.c.analyzeResumeReport(text,true);assert.equal(h.calls(),2);assert.equal(h.stored.resumeAnalysisReport.items[0].summary,'整理需求');
});
test('malformed, ungrounded or failed reanalysis retains last successful report',async()=>{
  const h=backend();await h.c.analyzeResumeReport(text);const previous=h.stored.resumeAnalysisReport;
  for(const bad of ['not json','{"items":[]}',JSON.stringify({items:[{summary:'销售业绩',quote:'创造百万收入'}]})]) {
    h.respond(async()=>bad);await assert.rejects(h.c.analyzeResumeReport(text,true));assert.equal(h.stored.resumeAnalysisReport,previous);
  }
  h.respond(async()=>{throw new Error('AI timeout')});await assert.rejects(h.c.analyzeResumeReport(text,true),/timeout/);
  assert.equal(h.stored.resumeAnalysisReport,previous);
});
test('different resume hides old report and in-flight result cannot replace it',async()=>{
  const h=backend();await h.c.analyzeResumeReport(text);const previous=h.stored.resumeAnalysisReport;
  let finish;h.respond(()=>new Promise(resolve=>{finish=resolve}));const work=h.c.analyzeResumeReport(text,true);
  while(!finish) await new Promise(resolve=>setImmediate(resolve));
  h.stored.resumeText='新的简历原文';finish(JSON.stringify({items:[{summary:'需求整理',quote:text}]}));
  await assert.rejects(work,/已更换/);assert.equal(h.stored.resumeAnalysisReport,previous);
  assert.equal(await h.c.readResumeAnalysisReport('新的简历原文'),null);
});
function frontend() {
  const nodes={};function node(){return {value:'',textContent:'',hidden:false,disabled:false,open:false,children:[],append(...v){this.children.push(...v)},appendChild(v){this.children.push(v)},replaceChildren(){this.children=[]},showModal(){this.open=true},close(){this.open=false}}}
  const $=id=>nodes[id]??=node();$('resumeTextInput').value=text;$('aiApiKey').value='fixture';
  let response={ok:true,report:{items:[{summary:'<script>literal</script>',quote:text}]}};
  const c={$ ,document:{createElement:node},hasExtensionRuntime:()=>true,userFacingExtensionError:e=>e?.message||'普通预览',saveResumeContent:async()=>text,
    chrome:{runtime:{sendMessage:async()=>response}}};vm.createContext(c);vm.runInContext(ui.slice(ui.indexOf('// resume-report-ui:start'),ui.indexOf('// resume-report-ui:end')),c);
  return {c,$,response:value=>{response=value}};
}
test('UI opens full report on success, safely displays text and keeps old report on failed retry',async()=>{
  const h=frontend();await h.c.requestResumeAnalysis();assert.equal(h.$('resumeReportDialog').open,true);
  const item=h.$('resumeReportBody').children[0];assert.equal(item.children[0].textContent,'<script>literal</script>');assert.equal(item.children[0].innerHTML,undefined);
  h.$('resumeReportDialog').close();h.response({ok:false,error:'模拟失败'});await h.c.requestResumeAnalysis(true);
  assert.equal(h.$('resumeReportActions').hidden,false);assert.match(h.$('resumeAnalysisStatus').textContent,/已有成功报告仍可查看/);
  h.c.displayResumeReport();assert.equal(h.$('resumeReportDialog').open,true);
  h.$('resumeReportDialog').close();h.$('resumeTextInput').value='新内容';h.c.displayResumeReport();assert.equal(h.$('resumeReportDialog').open,false);
});
test('UI lacks AI config without creating a delivery gate; preview never claims success',async()=>{
  const h=frontend();h.$('aiApiKey').value='';await h.c.requestResumeAnalysis();assert.equal(h.$('resumeAnalysisSettings').hidden,false);
  assert.match(h.$('resumeAnalysisStatus').textContent,/未分析不影响投递/);
  h.c.hasExtensionRuntime=()=>false;await h.c.requestResumeAnalysis();assert.match(h.$('resumeAnalysisStatus').textContent,/普通预览/);
  assert.doesNotMatch(h.$('resumeAnalysisStatus').textContent,/已保存|已分析/);
});
test('report key is isolated from config consumers; retired sync is absent; dialogs expose truthful privacy',()=>{
  const cfg=bg.slice(bg.indexOf('async function getCfg'),bg.indexOf('function defaultCfg'));
  assert.doesNotMatch(cfg,/resumeAnalysisReport/);
  const greeting=bg.slice(bg.indexOf('async function generateGreeting'),bg.indexOf('async function callAISmart'));
  assert.doesNotMatch(greeting,/resumeAnalysisReport/);
  assert.doesNotMatch(bg,/syncPublishedResume|pollDesktopAgent|SYNC_PUBLISHED_RESUME/);
  assert.match(bg,/DesktopBridge.requestFile/);assert.match(html,/将简历原文发送给已配置的 AI 服务/);
  assert.match(html,/id="resumeReportDialog"/);assert.doesNotMatch(html,/desktopPairingCode|演示旧用户|模拟保存/);
});

test('late UI reply for a replaced resume cannot open or advertise old results',async()=>{
  const h=frontend();let finish;
  h.c.chrome.runtime.sendMessage=()=>new Promise(resolve=>{finish=resolve});
  const pending=h.c.requestResumeAnalysis();while(!finish)await new Promise(resolve=>setImmediate(resolve));
  h.$('resumeTextInput').value='另一份简历';h.$('resumeReportActions').hidden=true;
  finish({ok:true,report:{items:[{summary:'旧摘要',quote:text}]}});await pending;
  assert.equal(h.$('resumeReportDialog').open,false);assert.equal(h.$('resumeReportActions').hidden,true);
  assert.equal(h.$('analyzeResumeBtn').disabled,false);
});


test('resume preview stays neutral and does not write storage; import has independent native close', async()=>{
  const nodes={};const $=id=>nodes[id]||(nodes[id]={value:text,close(){this.open=false;}});
  let writes=0;
  const c=vm.createContext({$,resumeReportText:'',resumeReport:null,resumeContentSaveTimer:null,
    hasExtensionRuntime:()=>false,renderConfigurationUi(){},chrome:{storage:{local:{set:async()=>writes++}}}});
  vm.runInContext(ui.slice(ui.indexOf('function renderResumeContentStatus('),ui.indexOf('function scheduleResumeContentSave(')),c);
  c.renderResumeContentStatus(text,{error:'导入失败'});
  assert.equal($('resumeContentBadge').textContent,'预览');
  assert.doesNotMatch($('resumeContentStatus').textContent,/失败|已保存/);
  await c.saveResumeContent();assert.equal(writes,0);
  const closeTag=html.match(/<button[^>]*data-close-resume-dialog="resumeImportDialog"[^>]*>/)[0];
  assert.match(closeTag,/aria-label="关闭简历导入窗口"/);
  let closeHandler;
  c.document={querySelectorAll:()=>[{dataset:{closeResumeDialog:'resumeImportDialog'},addEventListener:(_,fn)=>closeHandler=fn}]};
  vm.runInContext(ui.slice(ui.indexOf("document.querySelectorAll('[data-close-resume-dialog]')"),ui.indexOf("$('analyzeResumeBtn').addEventListener")),c);
  $('resumeImportDialog').open=true;closeHandler();assert.equal($('resumeImportDialog').open,false);
  c.hasExtensionRuntime=()=>true;c.renderResumeContentStatus(text,{error:'保存失败'});
  assert.match($('resumeContentStatus').textContent,/保存失败/);
  assert.match(html,/如：会计、行政专员、机械工程师/);
});
