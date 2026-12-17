const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const Policy=require('../src/greeting-policy');
const Checkpoint=require('../src/delivery-checkpoint');
const bg=fs.readFileSync(path.join(__dirname,'../src/background.js'),'utf8');
const ui=fs.readFileSync(path.join(__dirname,'../src/sidepanel.js'),'utf8');
const slice=(a,b)=>bg.slice(bg.indexOf(a),bg.indexOf(b));
const resume='虚构候选人：在甲厂参与客户访谈并制作POC。为乙店整理核算数据，项目处于上线审核阶段。个人项目中练习任务编排。';
const items=[{summary:'将客户问题转化为可演示方案',quote:'在甲厂参与客户访谈并制作POC。'},
 {summary:'用数据梳理经营核算流程',quote:'为乙店整理核算数据，项目处于上线审核阶段。'}];
const digest=t=>crypto.createHash('sha256').update(t).digest('hex');
function harness(withReport=true){
 const stored={resumeText:resume}; if(withReport)stored.resumeAnalysisReport={resumeHash:digest(resume),items,generatedAt:'2026-10-10'};
 const messages=[],cache=new Map(),sent=[];let answer=()=>JSON.stringify({decision:'apply',reason:'相关',greeting:'您好，我参与客户访谈并制作POC。',references:[{quote:items[0].quote,excerpt:'参与客户访谈并制作POC'}]});
 const c=vm.createContext({TextEncoder,Date,GreetingPolicy:Policy,state:{greetingMeta:{}},log(){},
  getCfg:async()=>({resumeText:stored.resumeText}),sha256Hex:async bytes=>digest(bytes),
  chrome:{storage:{local:{get:async()=>stored,set:async p=>Object.assign(stored,p)}}},
  getCachedGreeting:async k=>cache.get(k),setCachedGreeting:async(k,v)=>cache.set(k,v),
  callAISmart:async(cfg,msg)=>{messages.push(msg);return answer(msg)},
  verifyDeliveryTarget:async(_,checkpoint)=>({checkpoint,result:{success:true}}),
  markDeliveryStep:async(cp,name,status)=>{cp.steps[name].status=status;return cp},
  sendToTab:async(_,payload)=>{if(payload.type==='PREPARE_GREETING_EVIDENCE')return {success:true,baseline:{token:'fixture'}};sent.push(payload);return {success:true}}});
 vm.runInContext(slice('// resume-analysis-report:start','// resume-analysis-report:end')+slice('function buildJobSignalText','// ── AI 调用')+slice('async function runVerifiedDeliverySteps','async function recordDeliveryCompletionOnce'),c);
 const cfg=()=>({resumeText:stored.resumeText,aiRole:'虚构补充',smartGreetingPrompt:'语气自然',aiModel:'mock'});
 return {c,stored,messages,cache,sent,answer:fn=>answer=fn,run:(fit=true,id='a',jd='客户调研与方案演示')=>c.generateGreeting(cfg(),{id,name:jd},jd,fit)};
}
test('matching legacy-shaped report supplements greeting; original facts and custom writing remain',async()=>{
 const h=harness();const body=await h.run();assert.equal(body,'您好，我参与客户访谈并制作POC。');
 assert.match(h.messages[0][1].content,/虚构候选人/);assert.match(h.messages[0][1].content,/将客户问题转化/);assert.match(h.messages[0][1].content,/语气自然/);
 assert.equal(h.c.state.greetingMeta.a.references.length,1);assert.equal(h.c.state.greetingMeta.a.references[0].quote,items[0].quote);
 const again=await h.run();assert.equal(again,body);assert.equal(h.messages.length,1);assert.equal(h.c.state.greetingMeta.a.references.length,0);
 h.stored.resumeAnalysisReport={...h.stored.resumeAnalysisReport,items:[{...items[0],summary:'更新后的能力结论'}]};await h.run();assert.equal(h.messages.length,2);
});
test('no report, changed text and invalid report use original resume without a new gate',async()=>{
 for(const kind of ['none','changed','invalid','read failure']){
  const h=harness(kind!=='none');if(kind==='changed')h.stored.resumeText='虚构新简历：会计月结。';
  if(kind==='invalid')h.stored.resumeAnalysisReport.items=[{summary:'虚构',quote:'不在原文'}];
  if(kind==='read failure')h.c.readResumeAnalysisReport=async()=>{throw Error('storage read failed')};
  await h.run();assert.doesNotMatch(h.messages[0][1].content,/已保存的能力归纳/);assert.equal(h.c.state.greetingMeta.a.references.length,0);
 }
});
test('references require a real original quote and literal local body excerpt; unused input is not listed',async()=>{
 const h=harness();h.answer(()=>JSON.stringify({decision:'apply',reason:'相关',greeting:'您好，我参与客户访谈。',references:[{quote:items[0].quote,excerpt:'参与客户访谈'},{quote:items[1].quote,excerpt:'不存在的正文'},{quote:'虚构原文',excerpt:'参与客户访谈'}]}));
 await h.run();assert.equal(h.c.state.greetingMeta.a.references.length,1);
});
test('broken structured replies never become sendable text and keep the original one-retry budget',async()=>{
 for(const raw of ['{"greeting":"您好", "references":', '{"references":[]}', '您好，参与客户访谈。 references: []',JSON.stringify({greeting:'您好。 本次参考：原文',references:[]})]){
  const h=harness();h.answer(()=>raw);await assert.rejects(h.run(false));assert.equal(h.messages.length,2);assert.equal(h.cache.size,0);assert.equal(h.sent.length,0);
 }
 const h=harness();h.answer(()=>'您好，我参与客户访谈。');assert.equal(await h.run(false),'您好，我参与客户访谈。');assert.equal(h.c.state.greetingMeta.a.references.length,0);
});
test('shared verified-send path receives only body for full-JD and card generation',async()=>{
 for(const fit of [true,false]){
  const h=harness();const greeting=await h.run(fit);const job={id:'a'};
  const cp=Checkpoint.create(job,{greeting,useAutoSendResume:false,useAutoSendImageResume:false});
  const result=await h.c.runVerifiedDeliverySteps(7,cp,job,greeting,{});assert.equal(result.success,true);
  assert.equal(h.sent.length,1);assert.equal(h.sent[0].type,'SEND_GREETING_STEP');assert.equal(h.sent[0].greeting,greeting);
  assert.deepEqual(Object.keys(h.sent[0]).sort(),['baseline','expectedTarget','greeting','type']);assert.doesNotMatch(JSON.stringify(h.sent),/references|本次参考|能力归纳|summary|quote/);
 }
});

test('invalid skip uses the same fit rule with or without analysis; preview and send isolate metadata',async()=>{
 for(const withReport of [true,false]){
  const h=harness(withReport),body='您好，我参与客户访谈并制作POC。';
  h.answer(()=>JSON.stringify({decision:'skip',reason:'没有同业头衔',greeting:body,
   conflict:{jdQuote:'必须英语沟通',candidateQuote:'不会英语'},references:[{quote:items[0].quote,excerpt:'参与客户访谈并制作POC'}]}));
  const handler=slice("  if (msg.type === 'PREVIEW_FULL_JD_GREETING')","  if (msg.type === 'DEBUG_AI_REPLY')");
  h.c.msg={type:'PREVIEW_FULL_JD_GREETING',name:'客户方案',jd:'必须英语沟通'};
  const preview=await new Promise(resolve=>{h.c.sendResponse=resolve;vm.runInContext('(function(){'+handler+'})()',h.c)});
  assert.equal(preview.ok,true);assert.equal(preview.greeting,body);assert.equal(preview.reason,undefined);
  assert.equal(h.messages.length,1);
  const job={id:'a'},cp=Checkpoint.create(job,{greeting:preview.greeting,useAutoSendResume:false,useAutoSendImageResume:false});
  await h.c.runVerifiedDeliverySteps(7,cp,job,preview.greeting,{});
  assert.equal(h.sent[0].greeting,body);assert.doesNotMatch(JSON.stringify(h.sent),/conflict|jdQuote|candidateQuote|没有同业|references/);
 }
});

test('actual preview parser distinguishes evidenced skip from exhausted invalid-skip repair',async()=>{
 for(const withReport of [true,false]) for(const valid of [true,false]){
  const h=harness(withReport);h.stored.resumeText+='\n我不接受长期驻场';
  if(withReport)h.stored.resumeAnalysisReport.resumeHash=digest(h.stored.resumeText);
  h.answer(()=>JSON.stringify({decision:'skip',reason:'模型判断',greeting:'',conflict:valid?{jdQuote:'必须长期驻场',candidateQuote:'我不接受长期驻场'}:undefined}));
  h.c.msg={type:'PREVIEW_FULL_JD_GREETING',name:'虚构交付岗位',jd:'必须长期驻场'};
  const handler=slice("  if (msg.type === 'PREVIEW_FULL_JD_GREETING')","  if (msg.type === 'DEBUG_AI_REPLY')");
  const result=await new Promise(resolve=>{h.c.sendResponse=resolve;vm.runInContext('(function(){'+handler+'})()',h.c)});
  if(valid){assert.equal(result.ok,true);assert.equal(result.greeting,'');assert.match(result.reason,/JD：必须长期驻场；个人资料：我不接受长期驻场/)}
  else{assert.equal(result.ok,false);assert.match(result.error,/不能证明明确条件冲突/);assert.equal(result.reason,undefined)}
  assert.equal(h.messages.length,valid?1:2);assert.equal(h.cache.size,0);assert.equal(h.sent.length,0);
 }
});
test('synthetic before/after scenarios distinguish selected material without claiming model quality',async()=>{
 const outputs=[];
 for(const [jd,index,body] of [['方案交付',0,'您好，我参与客户访谈并制作POC。'],['经营数据',1,'您好，我整理核算数据，项目处于上线审核阶段。']]){
  const before=harness(false);before.answer(()=>'您好，我参与客户访谈，也整理核算数据，相关项目处于上线审核阶段。');outputs.push(await before.run(false,'before',jd));
  const after=harness();after.answer(()=>JSON.stringify({greeting:body,references:[{quote:items[index].quote,excerpt:index?'整理核算数据':'参与客户访谈并制作POC'}]}));
  assert.equal(await after.run(false,'after',jd),body);assert.equal(after.c.state.greetingMeta.after.references[0].quote,items[index].quote);
 }
 assert.equal(outputs[0],outputs[1]); // fixed fixtures, not a model-quality verdict
});
test('analysis prompt synthesizes rather than paraphrases and keeps project maturity',()=>{
 const source=slice('async function analyzeResumeReport','// resume-analysis-report:end');
 assert.match(source,/跨经历归纳/);assert.match(source,/不按段落逐句复述/);assert.match(source,/个人项目性质及上线审核/);
 assert.match(ui,/分析已保存 · 生成招呼语时使用/);assert.match(ui,/本次参考（模型标注，可对照正文）/);
 assert.doesNotMatch(slice('async function getCfg','function defaultCfg'),/resumeAnalysisReport/);
});


test('references use this response source quote, not a representative quote from a different result',async()=>{
 const h=harness();
 const monthly='虚构试验：月结整理由8天缩短到2天。';
 const daily='虚构试验：日常核对由80分钟缩短到12分钟。';
 h.stored.resumeText=monthly+daily;
 h.stored.resumeAnalysisReport={resumeHash:digest(h.stored.resumeText),items:[{summary:'核算流程改进',quote:monthly}]};
 h.answer(()=>JSON.stringify({greeting:'您好，日常核对由80分钟缩短到12分钟。',references:[
   {index:0,excerpt:'日常核对由80分钟缩短到12分钟'},
   {quote:monthly,excerpt:'日常核对由80分钟缩短到12分钟'},
   {quote:daily,excerpt:'日常核对由80分钟缩短到12分钟'}]}));
 const body=await h.run(false);
 assert.equal(body,'您好，日常核对由80分钟缩短到12分钟。');
 assert.equal(h.messages.length,1);assert.equal(h.c.state.greetingMeta.a.references.length,1);
 assert.equal(h.c.state.greetingMeta.a.references[0].quote,daily);
});
test('one quote cannot annotate a broad multi-clause or enumerated excerpt',()=>{
 const h=harness();
 const source='在虚构工厂梳理需求。';
 for(const excerpt of ['完成访谈，开发原型，项目在审核阶段','深入学校、工厂梳理需求','梳理需求。提出分析建议']) {
  assert.equal(h.c.greetingReferences([{quote:source,excerpt}],source,excerpt).length,0);
 }
 assert.equal(h.c.greetingReferences([{quote:source,excerpt:'梳理需求'}],source,'您好，我梳理需求。').length,1);
 // Scope rejection does not establish semantic equivalence for an otherwise local paraphrase.
});
test('explicit time-unit/order mismatches are rejected without converting quantities',()=>{
 const h=harness();const source='核验从8天缩短至2天。';
 for(const excerpt of ['核验从8小时缩短至2小时','核验从2天缩短至8天'])
  assert.equal(h.c.greetingReferences([{quote:source,excerpt}],source,excerpt).length,0);
 assert.equal(h.c.greetingReferences([{quote:source,excerpt:'从8天缩短至2天'}],source,'核验从8天缩短至2天').length,1);
});
test('short greetings may omit stage; both paths retain existing fact boundaries without mandatory wording',async()=>{
 for(const report of [false,true])for(const fit of [false,true]){
  const h=harness(report);const body='您好，我整理过核算数据。';
  h.answer(()=>fit?JSON.stringify({decision:'apply',reason:'相关',greeting:body,references:[]}):body);
  assert.equal(await h.run(fit),body);assert.equal(h.messages.length,1);
  const sys=h.messages[0][0].content;
  assert.doesNotMatch(sys,/事实阶段约束|同一句成果表述中保留|篇幅不足时删减次要成果，不省略阶段/);
  assert.match(sys,/区分主导与协作、预计与已实现成果/);
  if(report) assert.match(sys,/不要为了满足引用格式改写、拆短或限制正文/);
 }
});


test('missing or malformed reference metadata does not block valid numerical greeting text',async()=>{
 for(const references of [null,'bad metadata',[],[{index:0,excerpt:'从8天到2天'}],[{quote:'不存在的原句',excerpt:'从8天到2天'}]]){
  const h=harness();h.stored.resumeText='虚构项目：核验从8天到2天。';
  h.stored.resumeAnalysisReport={resumeHash:digest(h.stored.resumeText),items:[{summary:'核验改进',quote:h.stored.resumeText}]};
  const greeting='您好，我将核验从8天到2天。';
  h.answer(()=>JSON.stringify({decision:'apply',reason:'相关',greeting,references}));
  assert.equal(await h.run(),greeting);assert.equal(h.messages.length,1);
  assert.equal(h.c.state.greetingMeta.a.references.length,0);assert.equal(h.cache.size,1);
 }
});
