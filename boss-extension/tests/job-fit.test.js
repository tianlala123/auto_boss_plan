const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const Policy = require('../src/greeting-policy');
const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const code = source.slice(source.indexOf('function buildJobSignalText'),source.indexOf('// ── AI 调用'));
function harness(outputs) {
  const cache = new Map(), calls=[], state={greetingMeta:{}};
  const generate=vm.runInNewContext(code+'\ngenerateGreeting',{
    GreetingPolicy:Policy,state,log(){},readResumeAnalysisReport:async()=>null,getCachedGreeting:async key=>cache.get(key),
    setCachedGreeting:async(key,value)=>cache.set(key,value),
    callAISmart:async(cfg,messages)=>{calls.push(messages);return outputs.shift();},
  });
  return {cache,calls,state,run:(jd='FDE，负责客户交付，Dify优先',extra={})=>generate({resumeText:'负责客户需求拆解和交付，React项目',aiRole:'会Visio；预计节省30%',...extra},{id:'a',name:'FDE'},jd,true)};
}
test('适配与招呼语一次生成，只有正文发送；同资料缓存零调用',async()=>{
  const h=harness([JSON.stringify({decision:'apply',reason:'有客户交付经验；Dify是加分项，资料未提及',greeting:'熟悉客户需求与项目交付，做过相关系统落地，期待沟通。'})]);
  const body=await h.run(); assert.match(body,/^熟悉/);assert.doesNotMatch(body,/decision|Dify/);
  assert.equal(h.calls.length,1);assert.match(h.state.greetingMeta.a.reason,/加分项/);
  assert.equal(await h.run(),body);assert.equal(h.calls.length,1);
  for(const text of ['未提及工具','React不等于Vue','预计节省30%','需求拆解']) assert.ok(h.calls[0][0].content.includes(text));
  assert.match(h.calls[0][1].content,/会Visio/);
});
test('明确不适合不重试、不缓存；判断格式错误最多两次；没有JD不调用模型',async()=>{
  const skip=harness([JSON.stringify({decision:'skip',reason:'要求与偏好冲突',greeting:'',conflict:{jdQuote:'必须长期驻场',candidateQuote:'我不接受长期驻场'}})]);
  await assert.rejects(skip.run('必须长期驻场',{aiRole:'我不接受长期驻场'}),e=>e.code==='JOB_NOT_SUITABLE');assert.equal(skip.calls.length,1);assert.equal(skip.cache.size,0);
  const bad=harness(['普通正文','{"decision":"maybe"}']);await assert.rejects(bad.run());assert.equal(bad.calls.length,2);assert.equal(bad.cache.size,0);
  const empty=harness([]);await assert.rejects(empty.run(''),/完整JD/);assert.equal(empty.calls.length,0);
});
test('零关键词分仍进入候选，不调用低分拒绝分支',async()=>{
  const start=source.indexOf('    // 简历匹配\n');const end=source.indexOf('  // ── 调试日志：筛选统计',start);
  const state={queue:[]};const filterStats={passed:0};
  await vm.runInNewContext('(async()=>{for(const job of [{id:"low"}]){'+source.slice(start,end)+'})()',{
    state,filterStats,keywords:['项目管理'],weaknesses:[],cfg:{matchMinScore:10},
    scoreJobMatch:()=>({score:0,hits:[]}),penalizeWeakness:()=>0,detectBoss:()=>false,
    rejectJob:()=>{throw Error('不应低分淘汰');},log(){}
  });
  assert.equal(state.queue.length,1);assert.equal(state.queue[0].matchScore,0);
});

const greeting='您好，我参与客户需求梳理和方案交付，期待进一步沟通。';
const conflict={jdQuote:'必须长期驻场',candidateQuote:'我不接受长期驻场'};
test('完整引用含句末标点仍一次核实',async()=>{
  const full={jdQuote:'必须长期驻场。',candidateQuote:'我不接受长期驻场。'};
  const yes=harness([JSON.stringify({decision:'skip',reason:'冲突',greeting:'',conflict:full})]);
  await assert.rejects(yes.run(full.jdQuote,{resumeText:full.candidateQuote,aiRole:''}),e=>e.code==='JOB_NOT_SUITABLE');
  assert.equal(yes.calls.length,1);
});
for(const [jd,resumeText] of [
    ['以下为优先条件。工作地点深圳。必须长期驻场。','我不接受长期驻场。'],
    ['必须长期驻场。','以前的求职偏好。工作地点深圳。我不接受长期驻场。'],
    ['必须长期驻场。工作地点深圳。上述为优先条件。','我不接受长期驻场。'],
  ]) test('跨句限定不能丢失：'+jd+' / '+resumeText,async()=>{
    const h=harness([JSON.stringify({decision:'skip',reason:'冲突',greeting,conflict})]);
    assert.equal(await h.run(jd,{resumeText,aiRole:''}),greeting);
    assert.equal(h.calls.length,1);
});
test('错误skip：缺失、捏造、不同对象、未知、优先项和历史偏好均不能直接拒绝',async()=>{
  const cases=[
    ['英语为工作语言','负责客户交付',undefined,'未提及英语'],
    ['必须长期驻场','接受长期驻场',conflict,'捏造拒绝事实'],
    ['长期驻场优先','我不接受长期驻场',{...conflict,jdQuote:'长期驻场优先'},'优先不等于必需'],
    ['优先条件\n必须长期驻场','我不接受长期驻场',conflict,'截去优先标题'],
    ['必须长期驻场，但并非必须','我不接受长期驻场',conflict,'截去非必须'],
    ['必须长期驻场','未提及长期驻场',{...conflict,candidateQuote:'未提及长期驻场'},'未知不是否定'],
    ['必须长期驻场','我不接受长期出差',{...conflict,candidateQuote:'我不接受长期出差'},'不同条件'],
    ['必须长期驻场','过去\n我不接受长期驻场',conflict,'过去不等于当前'],
    ['必须长期驻场','我不接受长期驻场。现在接受长期驻场',conflict,'不能忽略后文改变偏好'],
    ['必须长期驻场。长期驻场非强制','我不接受长期驻场',conflict,'不能忽略后文JD限定'],
    ['必须长期驻场','同事不接受长期驻场',{...conflict,candidateQuote:'同事不接受长期驻场'},'他人不等于本人'],
    ['必须持有甲证','我未持有乙证',{jdQuote:'必须持有甲证',candidateQuote:'我未持有乙证'},'资格对象不同'],
    ['负责会计核算','负责客户交付',undefined,'职责明显不相关'],
    ['产品经理','项目需求拆解',undefined,'没有产品经理头衔'],
  ];
  for(const [jd,resumeText,evidence,reason] of cases){
    const h=harness([JSON.stringify({decision:'skip',reason,greeting,conflict:evidence})]);
    assert.equal(await h.run(jd,{resumeText,aiRole:''}),greeting,reason);
    assert.equal(h.calls.length,1,reason);assert.equal(h.cache.size,1);
    assert.match(h.state.greetingMeta.a.reason,/未核实明确条件冲突/);
  }
});

test('无效skip空正文仅共享一次修复；重复错误按生成失败而非岗位跳过',async()=>{
  const bad=JSON.stringify({decision:'skip',reason:'缺少同行经历',greeting:''});
  const h=harness([bad,JSON.stringify({decision:'apply',reason:'未知能力不拒绝',greeting})]);
  assert.equal(await h.run(),greeting);assert.equal(h.calls.length,2);
  assert.match(h.calls[1][1].content,/decision=apply/);
  const failed=harness([bad,bad]);
  await assert.rejects(failed.run(),e=>e.code!=='JOB_NOT_SUITABLE'&&/不能证明/.test(e.message));
  assert.equal(failed.calls.length,2);assert.equal(failed.cache.size,0);
});

test('同条件明确否定才跳过，理由采用双方原句且不缓存',async()=>{
  for(const [jd,resumeText] of [['必须长期驻场','我不接受长期驻场'],['必须持有甲证','我未持有甲证']]){
    const h=harness([JSON.stringify({decision:'skip',reason:'模型任意解释不作为已确认原因',greeting:'',conflict:{jdQuote:jd,candidateQuote:resumeText}})]);
    await assert.rejects(h.run(jd,{resumeText,aiRole:''}),e=>e.code==='JOB_NOT_SUITABLE'&&e.message===`JD：${jd}；个人资料：${resumeText}`);
    assert.equal(h.calls.length,1);assert.equal(h.cache.size,0);
  }
});

test('旧fit缓存不复用，新fit正文缓存复用，不清理旧缓存',async()=>{
  const jd='完整JD',resumeText='客户需求拆解';
  const h=harness([JSON.stringify({decision:'apply',reason:'有相关能力',greeting})]);
  const key=Policy.cacheKey({id:'a',name:'FDE'},{resumeText,jobText:jd,model:'',prompt:'fit-v1|greeting-v7|[]'});
  h.cache.set(key,'旧策略正文');
  assert.equal(await h.run(jd,{resumeText,aiRole:''}),greeting);
  assert.equal(h.cache.get(key),'旧策略正文');
  assert.equal(await h.run(jd,{resumeText,aiRole:''}),greeting);assert.equal(h.calls.length,1);
});

test('新增冲突元数据不能混入发送正文，复用原有修复预算',async()=>{
  const raw=JSON.stringify({decision:'apply',reason:'可继续',greeting:'您好，conflict: {jdQuote: "条件"}'});
  const h=harness([raw,JSON.stringify({decision:'apply',reason:'可继续',greeting})]);
  assert.equal(await h.run(),greeting);assert.equal(h.calls.length,2);
  const bad=harness([raw,raw]);await assert.rejects(bad.run(),/正文混入适配依据/);
  assert.equal(bad.cache.size,0);assert.equal(bad.calls.length,2);
});
