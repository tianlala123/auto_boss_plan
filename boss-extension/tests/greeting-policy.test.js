const test = require('node:test');
const assert = require('node:assert/strict');
const Policy = require('../src/greeting-policy');

test('正文不因关键词或结尾标点被阻断，超过100字时提示压缩到100字以内', () => {
  for (const text of ['熟悉需求分析，期待沟通', '您好，我对该岗位感兴趣，希望交流', '好'.repeat(100)]) {
    assert.equal(Policy.validate(text, {resumeText:'销售',jobText:'售前'}).ok,true);
    assert.equal(Policy.clean(text),text);
  }
  const tooLong = Policy.validate('好'.repeat(101), {resumeText:'销售',jobText:'售前'});
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'too_long');
  assert.match(tooLong.message, /100 字以内/);
});
test('空正文和无法分离的助手说明仍不能发送', () => {
  assert.equal(Policy.validate(' ').code,'empty');
  assert.equal(Policy.validate('这个打招呼我帮你准备好了。').code,'assistant_commentary');
});
test('FDE参考正文逐字保留，不改写表达', () => {
  const text='您好，我做过制造和零售客户的AI项目交付、SaaS实施和POC演示，也主导过订单管理系统从0到1落地。能现场推进问题、接受出差，期待沟通。';
  assert.ok(text.length <= Policy.MAX_LENGTH);
  assert.equal(Policy.clean(text),text);
  assert.equal(Policy.validate(text).ok,true);
});
test('缓存随JD、候选人补充信息和模型变化；旧策略缓存不复用', () => {
  const job={id:'job'};
  const base={jobText:'JD',resumeText:'销售',model:'m1'};
  const keys=[base,{...base,jobText:'JD2'},{...base,resumeText:'销售\n会Visio'},{...base,model:'m2'}].map(c=>Policy.cacheKey(job,c));
  assert.equal(new Set(keys).size,4);
  assert.ok(keys.every(k=>k.startsWith('greet3_')));
});
