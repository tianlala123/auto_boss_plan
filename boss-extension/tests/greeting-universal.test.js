const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Policy = require('../src/greeting-policy');
const source = fs.readFileSync(require('node:path').join(__dirname,'../src/background.js'),'utf8');
const section = source.slice(source.indexOf('function buildJobSignalText'),source.indexOf('// ── AI 调用'));

test('不同职业和两条生成路径共享通用写作策略，资料与自定义偏好完整传入',async()=>{
  const samples=[['会计','月结、往来核对','负责月度对账与费用审核'],['行政','会议与供应商协调','负责会议安排与采购协调'],['设计','品牌视觉与物料','完成品牌活动视觉设计'],['FDE','需求调研与交付','参与客户调研与方案演示']];
  let shared;
  for(const [name,jd,resume] of samples) for(const fit of [false,true]) {
    let messages, key;
    const run=vm.runInNewContext(section+'\ngenerateGreeting',{
      GreetingPolicy:Policy,state:{greetingMeta:{}},log(){},readResumeAnalysisReport:async()=>null,getCachedGreeting:async k=>{key=k;return null;},setCachedGreeting:async()=>{},
      callAISmart:async(_,m)=>{messages=m;return fit?JSON.stringify({decision:'apply',reason:'相关经历可迁移',greeting:'您好，我有相关工作经验，希望进一步沟通。'}):'您好，我有相关工作经验，希望进一步沟通。';}
    });
    const cfg={resumeText:resume,aiRole:'到岗时间需沟通',smartGreetingPrompt:'语气简洁自信',aiModel:'mock'};
    await run(cfg,{id:name,name},jd,fit);
    const writing=messages[0].content.split('【写作要求】')[1];
    if(shared)assert.equal(writing,shared);else shared=writing;
    for(const term of ['面向所有职业','可迁移能力','简历未提及不等于不会','语气积极自然','不擅自承诺'])assert.ok(writing.includes(term));
    assert.doesNotMatch(writing,/销售|售前|营销|会计|FDE/);
    for(const term of ['一个主要优势','具体行动和成果','不机械限制项目数量','补充不同且重要的价值','重复证明同一种能力','输出前删去','不影响岗位适配判断','不附取舍分析','100字以内','说人话'])assert.ok(writing.includes(term));
    for(const value of [jd,resume,cfg.aiRole,cfg.smartGreetingPrompt])assert.ok(messages[1].content.includes(value));
    for(const term of ['具体场景和行动','删减重复、抽象的能力描述','成果数字保留指标含义和贡献归属','不把部门成果改写为个人独立业绩','不强制使用数字'])assert.ok(writing.includes(term));
    const oldKey=Policy.cacheKey({id:name,name},{resumeText:resume+'\n\n补充说明：\n'+cfg.aiRole,jobText:jd,model:'mock',prompt:(fit?'fit-v1|greeting-v4|':'greeting-v4|')+cfg.smartGreetingPrompt});
    assert.notEqual(key,oldKey);
    if(fit){
      assert.ok(messages[0].content.includes('只有完整JD必需条件与用户明确事实有可核对的直接冲突才skip'));
      assert.doesNotMatch(messages[0].content,/职责明显不相关才skip/);
    }
  }
});
