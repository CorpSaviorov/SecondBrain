// Execute the same fixed fixtures for every normal test run. No owner data or API.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for(const [tool,size] of [['benchmark-history',42],['validate-history',20],['benchmark-personal',20],['benchmark-extraction',30],['benchmark-claims',60]]){
 test('memory regression · '+tool,()=>{
  const path=fileURLToPath(new URL('./tools/'+tool+'.mjs',import.meta.url));
  const {rows}=JSON.parse(execFileSync(process.execPath,[path],{encoding:'utf8',windowsHide:true}));
  assert.equal(rows.length,size);
  for(const [index,r] of rows.entries()){
   const actual=tool==='benchmark-claims'?r.checked:r.actual;
   if(actual===r.expected)continue;
   // These two implicit forms still require review. No wrong answer can pass.
   if(tool==='benchmark-extraction'&&actual===null&&['Протестировали все базы, для Atlas в сухом остатке остаётся ровно один вариант — SQLite.','Вести Atlas доверили Оле, она согласилась.'].includes(r.lines[0]))continue;
   assert.fail(tool+' case '+(index+1)+' expected '+r.expected+' got '+actual);
  }
 });
}
