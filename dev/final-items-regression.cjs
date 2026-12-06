const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
const base="const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),clone=x=>JSON.parse(JSON.stringify(x)),stateOperation=fn=>fn(),BATCHES=new Map();";
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
function mkCreate(o){
  const log=[],store=new Map();let id=100,puts=0;
  const putBatch=async b=>{puts++;log.push('put:'+(b.remote||'none')+':'+b.status);if(o.failPut&&o.failPut(puts))throw Error('disk');store.set(b.id,JSON.parse(JSON.stringify(b)));};
  const realFetch=async(url,init)=>{log.push('fetch:'+init.method+' '+url);if(/cancel$/.test(url))return {ok:true,status:200};
    if(o.failSubmit)return {status:500,json:async()=>({error:{message:'boom'}})};return {status:200,json:async()=>({id:'remote1',name:'batches/remote1'})};};
  const c={post:(url,x)=>realFetch(url,{method:'POST'}),get:async()=>({status:200})};
  const f=new Function('keys','BASE','ANTH_H','realFetch','httpClient','captureRequest','putBatch','newId','now','sleep','errMessage','BATCH_PROVIDERS','BATCH_SKIP','safeId',base+section('function batchCancelRequest(','function eventsOpenAI(')+section('async function submitGroup(','function batchCancelRequest(')+';return createBatch;')(
    ()=>({anthropic:'k'}),{openai:'https://o.invalid',anthropic:'https://a.invalid',gemini:'https://g.invalid',mistral:'https://m.invalid'},()=>({}),realFetch,()=>c,async()=>[{headers:{}},{model:'m'},[]],putBatch,()=>++id,()=>1000,async()=>{},async r=>(await r.json()).error.message,['openai','anthropic','gemini','mistral'],{},k=>String(k));
  return {run:()=>f({run_id:1,kind:'answer',items:[{key:'0',provider:'anthropic',model:'m',prompt:'q'}]}),log,store};
}
(async()=>{
await test('Batch record is saved before the request is sent',async()=>{const t=mkCreate({});const out=await t.run();assert.deepEqual(t.log,['put:none:pending','fetch:POST https://a.invalid/v1/messages/batches','put:remote1:pending']);assert.equal(out.jobs[0].status,'pending');assert.equal([...t.store.values()][0].remote,'remote1');assert.deepEqual(out.skipped,[]);});
await test('Nothing is sent when the record cannot be saved first',async()=>{const t=mkCreate({failPut:n=>true});const out=await t.run();assert.deepEqual(t.log,['put:none:pending']);assert.deepEqual(out.jobs,[]);assert.equal(out.skipped.length,1);assert.equal(out.skipped[0].key,'0');});
await test('A temporary save failure after sending is retried',async()=>{const t=mkCreate({failPut:n=>n===2});const out=await t.run();assert.equal(out.jobs[0].status,'pending');assert.equal([...t.store.values()][0].remote,'remote1');assert.ok(!t.log.some(x=>/cancel/.test(x)));});
await test('A sent batch that cannot be recorded is cancelled and reported with its ID',async()=>{const t=mkCreate({failPut:n=>n>=2});const out=await t.run();assert.equal(out.jobs[0].status,'error');assert.match(out.jobs[0].note,/remote1/);assert.ok(t.log.includes('fetch:POST https://a.invalid/v1/messages/batches/remote1/cancel'));assert.equal([...t.store.values()][0].remote,null);});
await test('A failed submission is recorded as an error',async()=>{const t=mkCreate({failSubmit:true});const out=await t.run();assert.equal(out.jobs[0].status,'error');assert.match(out.jobs[0].note,/boom/);assert.equal([...t.store.values()][0].status,'error');assert.ok(!t.log.some(x=>/cancel/.test(x)));});
const mkCheck=(saved,nowValue)=>new Function('keys','BASE','now','putBatch','finishEvents','jsonl','ANTH_H',base+section('async function checkBatch(','let lastPoll')+';return checkBatch;')(()=>({openai:'k'}),{openai:'https://o.invalid'},()=>nowValue,async b=>{saved.push(JSON.parse(JSON.stringify(b)));},()=>[],async()=>[],()=>({}));
await test('An unsent batch record older than ten minutes is closed',async()=>{const saved=[],calls=[];await mkCheck(saved,2000)({get:async u=>{calls.push(u);return {status:404};}},{id:9,provider:'openai',remote:null,status:'pending',created:1000,items:[{key:'0',cid:'c0'}]});assert.equal(saved.length,1);assert.equal(saved[0].status,'error');assert.ok(saved[0].results['0'].error);assert.deepEqual(calls,[]);});
await test('A batch record that is still being sent is left alone',async()=>{const saved=[],calls=[];const row={id:9,provider:'openai',remote:null,status:'pending',created:1900,items:[{key:'0',cid:'c0'}]};await mkCheck(saved,2000)({get:async u=>{calls.push(u);return {status:404};}},row);assert.equal(saved.length,0);assert.equal(row.status,'pending');assert.deepEqual(calls,[]);});
const runs=Array.from({length:250},(_,i)=>({id:i+1,prompt:'p'+i,at:i,results:[]}));
const listRuns=new Function('liveRuns','classify',section('function listRuns(','function getRun(')+';return listRuns;')(()=>runs.slice(),()=>'その他');
const Q=s=>new URLSearchParams(s);
await test('History list returns 100 entries by default',async()=>{assert.equal(listRuns(Q('')).length,100);assert.equal(listRuns().length,100);assert.equal(listRuns(Q('')).at(0).id,250);});
await test('History list returns older entries when a larger limit is requested',async()=>{assert.equal(listRuns(Q('limit=200')).length,200);assert.equal(listRuns(Q('limit=1000')).length,250);assert.equal(listRuns(Q('limit=1000')).at(-1).id,1);});
await test('History list ignores an invalid limit',async()=>{for(const v of ['abc','-5','0','NaN','Infinity'])assert.equal(listRuns(Q('limit='+v)).length,100,v);});
async function askLines(gen){
  const ask=new Function('keys','PROVIDERS','jsonResp','now','HEARTBEAT','abortErr','httpClient','STREAMERS','streamGeminiDeep','deepOptions','CLAUDE_DEEP_NOTE','PNAME',section('function ask(','// ---------- バッチ')+';return ask;')(()=>({openai:'k'}),['openai'],x=>x,()=>Date.now()/1000,60000,()=>Error('abort'),()=>({}),{openai:gen},null,null,'',{});
  const text=await ask({provider:'openai',model:'m',prompt:'q'}).text();return text.trim().split('\n').map(x=>JSON.parse(x));}
await test('An interrupted answer says that the cost is partial',async()=>{const ev=await askLines(async function*(){yield {t:'a'};throw Object.assign(Error('完了通知の前に通信が終了しました。途中の回答です。'),{usage:{in:5,out:0}});});assert.deepEqual(ev[1],{usage:{in:5,out:0}});assert.match(ev[2].note,/受信できた分/);assert.ok(ev[3].error);assert.ok(ev.at(-1).done);});
await test('An answer stopped at the output limit does not get the partial-cost note',async()=>{const ev=await askLines(async function*(){yield {t:'a'};throw Object.assign(Error('生成が正常終了しませんでした。途中の回答です。'),{usage:{in:5,out:9},partial:true});});assert.ok(ev.some(x=>x.usage));assert.ok(!ev.some(x=>x.note));assert.equal(ev.find(x=>x.error).error,'生成が正常終了しませんでした。途中の回答です。');});
await test('A normal answer gets neither note nor error',async()=>{const ev=await askLines(async function*(){yield {t:'a'};yield {usage:{in:1,out:1}};});assert.ok(!ev.some(x=>x.note||x.error));});
console.log(JSON.stringify({suite:'final-items',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
