const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('sidebar uses actual free space, returns inline when narrow, and hides with missing geometry', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/content-chat.js'), 'utf8');
  let rect = {right:1375,top:140,width:900,height:700};
  const host = {dataset:{},style:{}};
  const anchor = {getBoundingClientRect:()=>rect,insertBefore(node){node.parentElement=this;}};
  const body = {appendChild(node){node.parentElement=this;}};
  host.parentElement=anchor;
  const ctx = {window:{innerWidth:1775,innerHeight:1000}, document:{body},chatAssistantPanel:{setDocked(v){ctx.docked=v;}}};
  vm.runInNewContext(source.slice(source.indexOf('  function positionAssistantPanel'),source.indexOf('  function refreshAssistantPanel')),ctx);
  const layout=()=>ctx.positionAssistantPanel(host,{parentElement:anchor});
  layout();
  assert.equal(host.parentElement,body);
  assert.equal(ctx.docked,true);
  assert.match(host.style.cssText,/width:360px/);
  ctx.window.innerWidth=1500;layout();
  assert.equal(host.parentElement,anchor);
  assert.equal(ctx.docked,false);
  assert.equal(host.style.cssText,'');
  rect={...rect,width:0,height:0};layout();
  assert.equal(host.hidden,true);
});
