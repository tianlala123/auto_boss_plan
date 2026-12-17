const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/background.js'), 'utf8');
const panel = fs.readFileSync(path.join(__dirname, '../src/sidepanel.js'), 'utf8');

test('默认自动模式，显式挑选保持挑选，不新增存储字段', () => {
  const code = panel.slice(panel.indexOf('function selectedInstantFlowMode'), panel.indexOf('function updateInstantFlowUi'));
  for (const value of [undefined, 'review', 'deliver']) {
    const actual = vm.runInNewContext(code+'\nselectedInstantFlowMode()', { document: { querySelector: () => value ? {value} : null } });
    assert.equal(actual, value || 'deliver');
  }
});
test('自动收集零候选直接完成，不进入空审核；挑选模式不被改写', async () => {
  const start = source.indexOf('  if ((controlContext?.autoDeliver || controlContext?.scheduleSlotKey)');
  const end = source.indexOf("  state.phase = 'review'; pushPhase();", start);
  assert.ok(start > 0 && end > start);
  for (const controlContext of [{autoDeliver:true}, {autoDeliver:false}, {scheduleSlotKey:'slot'}]) {
    const messages=[], schedules=[];
    const state={queue:[],phase:'collecting'};
    await vm.runInNewContext('(async()=>{'+source.slice(start,end)+'})()', {
      state,controlContext,pushPhase(){},publicJobOutcomes:()=>[],
      completeScheduledRun:async value=>schedules.push(value),
      chrome:{runtime:{sendMessage:async value=>messages.push(value)}}
    });
    assert.equal(messages.length,controlContext.autoDeliver||controlContext.scheduleSlotKey?1:0);
    assert.equal(state.phase,messages.length?'done':'collecting');
    assert.equal(schedules.length,controlContext.scheduleSlotKey?1:0);
  }
});
