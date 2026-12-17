const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Salary = require('../src/salary-policy');
const read = name => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
const bg = read('background.js'), ui = read('sidepanel.js');
const section = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start) + start.length));

test('自定义上下限、单边范围、不限和旧档位读取', () => {
  assert.deepEqual(Salary.normalize({min:'12.5',max:'25'}), {min:12.5,max:25,mode:'overlap'});
  assert.deepEqual(Salary.normalize('405'), {min:10,max:20,mode:'overlap'});
  assert.deepEqual(Salary.normalize('407'), {min:50,max:null,mode:'overlap'});
  assert.deepEqual(Salary.normalize(''), {min:null,max:null,mode:'overlap'});
  assert.equal(Salary.classify('100-200K', {}), 'match');
  assert.equal(Salary.classify('8-12K', {min:15}), 'outside');
  assert.equal(Salary.classify('20-30K', {max:15}), 'outside');
});

test('重叠与完全包含规则不同，边界相等允许通过', () => {
  for (const salary of ['10-15K', '20-30K', '25-35K']) {
    assert.equal(Salary.classify(salary, {min:12,max:25}), 'match');
    assert.equal(Salary.classify(salary, {min:12,max:25,mode:'within'}), 'outside');
  }
  assert.equal(Salary.classify('12-25K', {min:12,max:25,mode:'within'}), 'match');
  assert.equal(Salary.classify('26-30K', {min:12,max:25}), 'outside');
});

test('薪资解析识别月薪单位与多薪，上下开放区间不会误当固定金额', () => {
  for (const text of ['10-20K·14薪', '10K-20K', '1-2万/月', '10～20千', '10–20K']) {
    assert.deepEqual(Salary.parse(text), {min:10,max:20});
  }
  assert.deepEqual(Salary.parse('25K·14薪'), {min:25,max:25});
  assert.deepEqual(Salary.parse('3K以下'), {min:0,max:3});
  assert.deepEqual(Salary.parse('50K以上'), {min:50,max:Infinity});
  for (const text of ['', '面议', '200-400元/天', '30-50万/年', '20-10K', '10K-未知']) {
    assert.equal(Salary.classify(text, {min:12,max:25}), 'unknown');
  }
});

test('拒绝倒置、负数、非数字及未知匹配方式', () => {
  for (const value of [{min:25,max:12},{min:-1},{max:'abc'},{min:Infinity},{mode:'other'},[],'invalid']) {
    assert.throws(()=>Salary.normalize(value));
  }
});

test('实际保存函数保存薪资对象，非法输入不覆盖已保存设置并提示错误', async () => {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id,{value:'',checked:false,validity:{valid:true},setAttribute(){}});
    return nodes.get(id);
  };
  $('salaryMin').value='12'; $('salaryMax').value='25'; $('salaryMode').value='within';
  let saved;
  const api = vm.runInNewContext(section(ui,'function readSalaryForm()', '// ── 配置区状态')
    + section(ui,'function readDaySetting(', '// 日志：') + '\n({saveCfg})', {
      $, selectedAIModel:()=> 'deepseek-v4-flash', SalaryPolicy:Salary, chrome:{storage:{local:{set:async value=>saved=value}}}, selectedActivity:[],
      selectedAutoReplyMode:()=> 'off', AutoReplyPolicy:{MODES:{OFF:'off'}}, conversationStrategy:'balanced',
      renderConfigurationUi(){}, recheckDeliveryScheduleAfterConfigChange(){},
    });
  await api.saveCfg();
  assert.deepEqual(saved.salaryRange, {min:12,max:25,mode:'within'});
  $('salaryMin').value='30';
  await assert.rejects(api.saveCfg, /最低月薪不能/);
  assert.equal(saved.salaryRange.min, 12);
  assert.equal($('salaryError').hidden, false);
  $('salaryMin').value=''; $('salaryMax').value='';
  await api.saveCfg();
  assert.equal(saved.salaryRange.min, null);
  assert.equal(saved.salaryRange.max, null);
  assert.equal($('salaryError').hidden, true);
});

test('搜索不带平台固定薪资档位，本地筛选不把未知薪资当已匹配', () => {
  assert.doesNotMatch(bg, /&salary=/);
  assert.match(bg, /SalaryPolicy.classify\(job.salary, cfg.salaryRange\) === 'outside'/);
  assert.match(ui, /SalaryPolicy.parse\(j.salary\).*薪资待确认/);
  assert.match(ui, /'welfare', 'salaryRange'/);
  assert.match(ui, /SalaryPolicy.normalize\(data.salaryRange\)/);
  assert.doesNotMatch(ui, /chip-salary/);
  assert.doesNotMatch(bg, /isSalaryInRange|parseSalaryRange|SALARY_RANGE_MAP/);
});
