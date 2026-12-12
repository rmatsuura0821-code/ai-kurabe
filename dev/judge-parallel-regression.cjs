const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||process.argv[2]||'app.js','utf8');
function sec(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,'Missing source section '+a);return s.slice(i,j);}
const run=new Function(sec(app,'async function runJudgesInOrder(','async function reparseSavedJudge(')+';return runJudgesInOrder;')();
const results=[];
async function test(name,fn){try{await fn();results.push({name:name,passed:true});}catch(e){results.push({name:name,passed:false,error:String(e&&e.message||e)});}}
function tick(){return new Promise(function(r){setTimeout(r,5);});}
(async function(){
await test('Every judge starts before any judge has finished',async function(){
  const log=[],gates={};
  const p=run(['a','b','c'],function(j){log.push('start:'+j);return new Promise(function(r){gates[j]=function(){log.push('end:'+j);r();};});});
  await tick();
  assert.deepEqual(log,['start:a','start:b','start:c']);
  gates.c();gates.a();gates.b();await p;
  assert.deepEqual(log.slice(3),['end:c','end:a','end:b']);});
await test('The call returns only after the slowest judge is done, and each judge result is kept',async function(){
  const done=[];let finished=false;
  const p=run([1,2,3],async function(j){await new Promise(function(r){setTimeout(r,j===2?60:5);});done.push(j);}).then(function(){finished=true;});
  await tick();await tick();assert.equal(finished,false);
  await p;assert.deepEqual(done.slice().sort(),[1,2,3]);assert.deepEqual(done[2],2);});
await test('A judge that fails unexpectedly does not stop the others, and the failure is reported at the end',async function(){
  const done=[];
  await assert.rejects(run(['x','bad','y'],async function(j){await new Promise(function(r){setTimeout(r,10);});if(j==='bad')throw new Error('boom');done.push(j);}),function(e){return e.message==='boom';});
  assert.deepEqual(done.sort(),['x','y']);});
await test('A judge that throws before its first await is handled the same way',async function(){
  const done=[];
  await assert.rejects(run(['a','b'],function(j){if(j==='a')throw new Error('sync');done.push(j);return Promise.resolve();}),function(e){return e.message==='sync';});
  assert.deepEqual(done,['b']);});
await test('An empty list finishes at once, and the screen says that all judges run at the same time',async function(){
  await run([],function(){throw new Error('never');});
  assert.ok(app.indexOf('（全員同時に実行します）')>0);assert.ok(app.indexOf('（通常の評価は1人ずつ実行します）')<0);});
console.log(JSON.stringify({suite:'judge-parallel',source:process.argv[3]||process.argv[2]||'app.js',total:results.length,passed:results.filter(function(x){return x.passed;}).length,failed:results.filter(function(x){return !x.passed;}).length,results:results},null,2));
if(results.some(function(x){return !x.passed;}))process.exitCode=1;
})().catch(function(e){console.error(e);process.exitCode=1;});
