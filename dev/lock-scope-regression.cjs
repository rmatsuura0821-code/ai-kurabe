const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
function mk(o={}){
  const disk=new Map(),BATCHES=new Map(),log=[];let inLock=0,queue=Promise.resolve();
  const clone=x=>JSON.parse(JSON.stringify(x));
  const stateOperation=fn=>{const task=async()=>{inLock++;try{BATCHES.clear();for(const [k,v] of disk)BATCHES.set(k,clone(v));return await fn();}finally{inLock--;}};const next=queue.then(task,task);queue=next.catch(()=>{});return next;};
  const putBatch=async(b,local=true)=>{assert.equal(inLock,1,'putBatch outside the lock');log.push('put:'+b.id+':'+b.status+':'+(local?'local':'remote'));disk.set(b.id,clone(b));BATCHES.set(b.id,clone(b));};
  const c={get:async url=>{log.push('get:'+(inLock?'LOCKED':'free'));if(o.during)await o.during(disk);if(o.fail)throw Error('net down');return {status:200,json:async()=>({status:o.status||'in_progress',request_counts:{completed:1}})};}};
  const f=new Function('BATCHES','stateOperation','putBatch','clone','now','keys','BASE','httpClient','liveBatches','finishEvents','jsonl','ANTH_H',section('async function checkBatch(','// 画面を開いている間')+';return {pollBatches,patchBatch};')(BATCHES,stateOperation,putBatch,clone,()=>5000,()=>({openai:'k'}),{openai:'https://o.invalid'},()=>c,()=>[...BATCHES.values()].filter(b=>!b.deleted).map(clone),()=>[],async()=>[],()=>({}));
  const row=(id,extra={})=>({id,run_id:1,kind:'answer',provider:'openai',model:'m',remote:'b'+id,status:'pending',items:[{key:'0',cid:'c0'}],results:{},note:'',created:4900,updated:4900,...extra});
  return {...f,disk,log,row,stateOperation,locked:()=>inLock};
}
(async()=>{
await test('Provider request runs without holding the state lock',async()=>{const t=mk();t.disk.set(1,t.row(1));await t.pollBatches(true);assert.deepEqual(t.log,['get:free','put:1:pending:local']);assert.match(t.disk.get(1).note,/処理中/);});
await test('Another operation completes while the provider request is in flight',async()=>{let other=null;const t=mk({during:async()=>{other=await Promise.race([t.stateOperation(()=>'done'),new Promise(r=>setTimeout(()=>r('blocked'),300))]);}});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.equal(other,'done');});
await test('A batch cancelled in another tab during the check keeps its cancel flag',async()=>{const t=mk({during:async disk=>{disk.set(1,{...disk.get(1),cancelRequested:true});}});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.equal(t.disk.get(1).cancelRequested,true);assert.match(t.disk.get(1).note,/処理中/);});
await test('A batch deleted in another tab during the check is not restored',async()=>{const t=mk({during:async disk=>{disk.set(1,{...disk.get(1),deleted:true});}});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.equal(t.disk.get(1).deleted,true);assert.ok(!t.log.some(x=>x.startsWith('put:')));});
await test('A batch finished in another tab during the check is not overwritten',async()=>{const t=mk({during:async disk=>{disk.set(1,{...disk.get(1),status:'done',results:{'0':{text:'ok'}}});}});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.equal(t.disk.get(1).status,'done');assert.deepEqual(t.disk.get(1).results,{'0':{text:'ok'}});});
await test('A batch removed from storage during the check is not recreated',async()=>{const t=mk({during:async disk=>{disk.delete(1);}});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.equal(t.disk.has(1),false);});
await test('A failed check records a retry note without marking a local change',async()=>{const t=mk({fail:true});t.disk.set(1,t.row(1));await t.pollBatches(true);assert.deepEqual(t.log,['get:free','put:1:pending:remote']);assert.match(t.disk.get(1).note,/確認に失敗/);assert.equal(t.disk.get(1).status,'pending');});
await test('Only pending batches are checked and concurrent polls share one run',async()=>{const t=mk();t.disk.set(1,t.row(1));t.disk.set(2,t.row(2,{status:'done'}));const a=t.pollBatches(true),b=t.pollBatches(true);assert.equal(a,b);await a;assert.equal(t.log.filter(x=>x.startsWith('get:')).length,1);});
await test('The batch list route no longer polls inside the lock',async()=>{const body=section('async function listBatches(','async function cancelBatch(');assert.ok(!/pollBatches/.test(body));assert.match(src,/check=1\(&\|\$\)\/\.test\(url\)\) await pollBatches\(false\);\n    const out=await stateOperation/);assert.ok(!/stateOperation\(\(\)=>pollBatches/.test(src));});
console.log(JSON.stringify({suite:'lock-scope',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
