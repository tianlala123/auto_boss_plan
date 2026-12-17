const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'../src',f),'utf8');const bg=read('background.js');
async function simulate(enabled,error){
 const outcomes=[],paused=[],skips=[],logs=[];let generated=0;
 const c={cfg:{enableCompanyCheck:enabled},jdDealBreakers:[],jd:'完整 JD',jdr:{success:true},job:{id:'j',name:'虚构岗位'},greeting:'',greetingValidation:null,state:{greetingMeta:{},greetings:{},queue:[],results:[]},GreetingPolicy:{clean:x=>x,validate:()=>({ok:true})},log:s=>logs.push(s),generateGreeting:async()=>{generated++;if(error)throw error;return '合适的招呼语'},updateRunJobState:async(_j,o)=>outcomes.push(o),enterPausedState:async r=>paused.push(r),skipBeforeSend:async(_j,_i,r,code)=>skips.push(code),persistExecutionQueue:async()=>{},evaluateCompany:()=>{throw new Error('旧公司评分不应调用')}};
 const a=bg.indexOf('      // 完整 JD 否决词'),b=bg.indexOf('      checkpoint = await readDeliveryCheckpoint',a);
 assert.ok(a>0&&b>a);
 const reached=await vm.runInNewContext('(async()=>{let reached=false;for(let i=0;i<1;i++){'+bg.slice(a,b)+'\nreached=true;}return reached;})()',c);
 return {generated,reached,outcomes,paused,skips,logs};
}
test('T2 stale company switches never call scoring or block suitable jobs',async()=>{
 for(const enabled of [true,false,undefined]){const r=await simulate(enabled);assert.equal(r.generated,1);assert.equal(r.reached,true);assert.equal(r.paused.length,0);assert.equal(r.skips.length,0)}
});
test('T2 full JD mismatch still skips and unavailable greeting AI still pauses',async()=>{
 const mismatch=await simulate(true,Object.assign(new Error('明确必要条件不符'),{code:'JOB_NOT_SUITABLE'}));assert.deepEqual(mismatch.skips,['job_not_suitable']);assert.equal(mismatch.reached,false);
 assert.ok(mismatch.logs.some(s=>s.includes('虚构岗位：明确条件冲突（明确必要条件不符），继续下一岗位')));
 const unavailable=await simulate(true,Object.assign(new Error('不可用'),{code:'AI_CHANNEL_UNAVAILABLE'}));assert.equal(unavailable.paused.length,1);assert.equal(unavailable.reached,false);assert.equal(unavailable.outcomes[0].reasonCode,'greeting_failed');
});
test('T2 removes scoring configuration and execution but keeps historical reason labels',()=>{
 for(const f of ['background.js','sidepanel.js','sidepanel.html','selectors.js'])assert.doesNotMatch(read(f),/enableCompanyCheck|enableCompanyResearch|evaluateCompany|COMPANY_CHECK/);
 assert.match(read('run-funnel.js'),/company_score_low/);
 assert.match(bg,/cfg\.blacklist/);assert.match(bg,/cfg\.dealBreakers/);
});
