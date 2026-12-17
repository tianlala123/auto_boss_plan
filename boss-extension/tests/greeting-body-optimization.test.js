const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Policy = require('../src/greeting-policy');
const bg = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
function section(start, end) {
  const a = bg.indexOf(start), b = bg.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return bg.slice(a, b);
}
const body = '您好，我自研过求职助手，独立做完工作流编排和前后端联调。平时习惯从需求到上线自己盯到底，和贵司AI应用交付很贴近，方便聊聊具体业务吗？';
const screenshot = '这个打招呼自然段我帮你准备好，某求职助手直接对应Boss生态，又覆盖AI应用与全栈，开头就能点中岗位共同点。以下内容可直接原样发送：\n\n' + body;
const ctx = {resumeText:'AI全栈工作流 某求职助手',jobText:'AI全栈工作流',skills:['AI']};

test('用户截图的助手说明被准确分离，正文逐字保留，清洗幂等', () => {
  assert.equal(Policy.clean(screenshot), body);
  assert.equal(Policy.clean(screenshot), body);
  assert.equal(Policy.clean(Policy.clean(screenshot)), body);
  assert.equal(Policy.validate(body,ctx).ok,true);
  assert.equal(Policy.clean('```text\n'+body+'\n```'),body);
});

test('没有可靠分隔或混入附言时修正，而不是把说明拼入正文；正常求职表达保留', () => {
  for(const text of ['这个打招呼自然段我帮你准备好了。'+body, body+'\n说明：以上内容突出岗位相关性。', '版本一：'+body+'\n版本二：'+body]) {
    assert.equal(Policy.validate(text,ctx).code,'assistant_commentary');
  }
  assert.equal(Policy.clean(body),body);
  assert.equal(Policy.hasAssistantCommentary('我为客户准备了AI系统培训资料。'),false);
});

function generator(cached='', outputs=[screenshot]) {
  const calls=[], saved=[];
  const generate = vm.runInNewContext(section('function buildJobSignalText','// ── AI 调用')+'\ngenerateGreeting',{
    GreetingPolicy:Policy, ConversationStrategy:{STRATEGIES:{balanced:{instruction:'自然表达'}}},
    state:{greetingMeta:{}}, log(){}, readResumeAnalysisReport:async()=>null,getCachedGreeting:async()=>cached,
    setCachedGreeting:async(_,text)=>saved.push(text),
    callAISmart:async(_,messages,...rest)=>{calls.push({messages,rest});return outputs.shift();},
  });
  return {calls,saved,run:()=>generate({resumeText:ctx.resumeText},{id:'job',name:'AI全栈',skills:['AI']},ctx.jobText)};
}
test('新生成只需一次调用；旧缓存零调用清洗并更新；无法分离时仅复用一次质量修正', async () => {
  const fresh=generator();
  assert.equal(await fresh.run(),body);
  assert.equal(fresh.calls.length,1);
  assert.match(fresh.calls[0].messages[0].content,/从简历与补充说明/);
  assert.ok(fresh.calls[0].messages[0].content.length<1000);
  const cached=generator(screenshot);
  assert.equal(await cached.run(),body);
  assert.equal(cached.calls.length,0);
  assert.deepEqual(cached.saved,[body]);
  const repair=generator('', ['这个打招呼我帮你准备好了。'+body, body]);
  assert.equal(await repair.run(),body);
  assert.equal(repair.calls.length,2);
  assert.match(repair.calls[1].messages[1].content,/只输出给HR的消息正文/);
  const rejected=generator('', ['这个打招呼我帮你准备好了。'+body,'这个打招呼我帮你准备好了。'+body]);
  await assert.rejects(rejected.run,/只输出给HR/);
  assert.equal(rejected.calls.length,2);
  assert.equal(rejected.saved.length,0);
  const verbose = '您好，'.padEnd(115, '我做过相关项目经验很扎实。');
  const shortened = generator('', [verbose, body]);
  assert.equal(await shortened.run(), body);
  assert.equal(shortened.calls.length, 2);
  assert.match(shortened.calls[1].messages[1].content, /100 字以内/);
});

test('发送步骤收到清洗后的原文，同时保留目标核对与回执', async () => {
  const payloads=[];
  const send=vm.runInNewContext(section('async function runVerifiedDeliverySteps','async function recordDeliveryCompletionOnce')+'\nrunVerifiedDeliverySteps',{
    state: { paused: false, aborted: false }, verifyDeliveryTarget:async(_,checkpoint)=>({checkpoint,result:{success:true,evidence:{verified:true}}}),
    markDeliveryStep:async(checkpoint)=>checkpoint,
    sendToTab:async(_,msg)=>{if(msg.type==='PREPARE_GREETING_EVIDENCE')return {success:true,baseline:{token:'fixture'}};payloads.push(msg);return {success:true,evidence:{verified:true}};},
  });
  const greeting=await generator().run();
  const result=await send(1,{expectedTarget:{jobId:'job'},steps:{greeting:{status:'pending'}}},{},greeting,{});
  assert.equal(result.success,true);
  assert.equal(payloads.length,1);
  assert.equal(payloads[0].greeting,body);
  assert.equal(payloads[0].type,'SEND_GREETING_STEP');
  assert.equal(payloads[0].expectedTarget.jobId,'job');
});

test('恢复队列只清洗尚未发送的消息，已开始或结果不确定的原文保留', async () => {
  const recovery=section('    if (recoveringContact) {','      if (!greeting) {');
  for (const status of ['pending','started','uncertain','confirmed']) {
    let saves=0;
    const job={id:'job',greeting:screenshot,jdText:ctx.jobText,skills:['AI']};
    const result=await vm.runInNewContext('(async()=>{let greeting=job.greeting; for(let i=0;i<1;i++){'+recovery+'}\n} return greeting;})()',{
      job, recoveringContact:true, checkpoint:{steps:{greeting:{status}}},
      cfg:{resumeText:ctx.resumeText}, state:{queue:[job],greetings:{}}, GreetingPolicy:Policy,
      persistExecutionQueue:async()=>saves++,
      generateGreeting:async()=>{throw new Error('不应额外生成');},
    });
    assert.equal(result,status==='pending'?body:screenshot);
    assert.equal(saves,status==='pending'?1:0);
  }
});

test('短间隔有明确上限且最后一岗不再额外等待，已加载脚本不重复探测', async () => {
  for (const n of [0,0.05,0.5,0.99999]) {
    const sample=vm.runInNewContext(section('async function sampleDeliveryDelay','// SW-safe sleep')+'\nsampleDeliveryDelay',{Math:{random:()=>n,floor:Math.floor}});
    const ms=await sample();assert.ok(ms>=2500&&ms<4500);
  }
  assert.doesNotMatch(bg,/samplePoisson|delay \+= 30000/);
  assert.match(bg,/if \(i \+ 1 < total\) \{\s*const normalDelay/);
  let reads=0, injections=0;
  const ensure=vm.runInNewContext(section('async function ensureInjected','function sendToTab')+'\nensureInjected',{
    resolveContentScriptBundle:()=>['chat'], CONTENT_SCRIPT_READY_KEY:{chat:'ready'},
    inspectContentScriptReadiness:async()=>{reads++;return {ready:true};},
    chrome:{scripting:{executeScript:async()=>injections++}}, log(){},
  });
  await ensure(1,'chat');
  assert.equal(reads,1);assert.equal(injections,0);
});

test('零共同关键词可生成，完整资料及补充Visio不被证据卡截掉', async () => {
  const calls=[];
  const run=vm.runInNewContext(section('function buildJobSignalText','// ── AI 调用')+'\ngenerateGreeting',{
    GreetingPolicy:Policy,state:{greetingMeta:{}},readResumeAnalysisReport:async()=>null,getCachedGreeting:async()=>'',setCachedGreeting:async()=>{},log(){},
    callAISmart:async(_,messages)=>{calls.push(messages);return '熟悉业务流程梳理，做过客户需求访谈，希望沟通';},
  });
  const resume='销售经历。'.repeat(400)+'末尾的带教经验';
  const jd='岗位详情。'.repeat(550)+'末尾的Visio要求';
  assert.match(await run({resumeText:resume,aiRole:'会使用Visio'}, {id:'j',name:'FDE'},jd),/业务流程/);
  assert.equal(calls.length,1);
  assert.ok(calls[0][1].content.includes(resume));
  assert.ok(calls[0][1].content.includes(jd));
  assert.match(calls[0][1].content,/会使用Visio/);
});

test('长度扩容和格式修复共享一次重试，失败正文不会缓存', async () => {
  const Adapter=require('../src/ai-response-adapter');
  for(const sequence of [
    ['length','这个打招呼我帮你准备好了。'],
    ['这个打招呼我帮你准备好了。','length'],
    ['length','熟悉交付，期待沟通'],
    ['error','熟悉交付，期待沟通'],
  ]) {
    const pending=[...sequence],budgets=[],saved=[];
    const code=section('function buildJobSignalText','// ── AI 调用')+section('const AI_LENGTH_RETRY_MAX_TOKENS','// ── AI 缓存键')+'\ngenerateGreeting';
    const run=vm.runInNewContext(code,{
      GreetingPolicy:Policy,AIResponseAdapter:Adapter,state:{greetingMeta:{}},readResumeAnalysisReport:async()=>null,getCachedGreeting:async()=>'',setCachedGreeting:async(_,v)=>saved.push(v),log(){},
      callAIDirectDetailed:async(_,__,budget)=>{
        budgets.push(budget);const value=pending.shift();
        if(value==='length')throw Object.assign(new Error('截断'),{code:'AI_RESPONSE_TRUNCATED',finishReason:'length'});
        if(value==='error')throw new Error('网络错误');
        return {text:value};
      },
    });
    const task=run({resumeText:'客户访谈'}, {id:'j',name:'FDE'},'交付实施');
    if(sequence[1]==='熟悉交付，期待沟通') assert.equal(await task,sequence[1]);
    else {await assert.rejects(task);assert.equal(saved.length,0);}
    assert.equal(budgets.length,2);
  }
});
