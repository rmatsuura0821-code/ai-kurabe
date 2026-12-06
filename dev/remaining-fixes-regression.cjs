const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
function line(prefix){const s=src.split('\n').find(x=>x.startsWith(prefix));assert.ok(s,`Missing ${prefix}`);return s;}
const isObjSrc="const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),clone=x=>JSON.parse(JSON.stringify(x)),PROVIDERS=['openai','anthropic','gemini','xai','deepseek','mistral'],SYNC_FIELDS=['selected','options','judge'];";
const validators=section('function validateKeys(','async function reloadDiskCache(');
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
function sseResponse(events){return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});}
(async()=>{
await test('A record without a value does not stop loading',async()=>{
  const f=new Function('IDB','KV','RUNS','BATCHES',isObjSrc+section('async function reloadDiskCache(','let stateQueue')+';return reloadDiskCache;');
  const RUNS=new Map(),BATCHES=new Map(),KV={};
  const IDB={keys:async()=>['a'],get:async()=>1,all:async s=>s==='runs'?[undefined,{id:5,prompt:'q',results:[]}]:[null,{id:6}]};
  await f(IDB,KV,RUNS,BATCHES)();assert.deepEqual([...RUNS.keys()],[5]);assert.deepEqual([...BATCHES.keys()],[6]);assert.equal(KV.a,1);});
const mkDelete=(jobs,keyMap,log)=>new Function('liveBatches','keys','cancelBatch','httpErr','putRun','putBatch','const stateOperation=fn=>fn();'+section('async function deleteRun(','// ---------- 採点の蓄積')+';return deleteRun;')(()=>jobs.map(x=>({...x})),()=>keyMap,async id=>{log.push('cancel:'+id);},(s,d)=>Object.assign(Error(d),{status:s}),async r=>{log.push('run:'+JSON.stringify(r));},async b=>{log.push('batch:'+JSON.stringify(b));});
await test('History with a pending batch can be deleted after its API key was removed',async()=>{const log=[];const r=await mkDelete([{id:9,run_id:1,status:'pending',provider:'openai',remote:'b1'}],{},log)(1);assert.deepEqual(r,{deleted:1});assert.deepEqual(log,['run:{"id":1,"deleted":true}','batch:{"id":9,"deleted":true}']);});
await test('History with a pending batch that was never submitted can be deleted',async()=>{const log=[];await mkDelete([{id:9,run_id:1,status:'pending',provider:'openai',remote:null}],{openai:'k'},log)(1);assert.ok(log.includes('run:{"id":1,"deleted":true}'));});
await test('History with a cancellable pending batch still waits for the API',async()=>{const log=[];await assert.rejects(mkDelete([{id:9,run_id:1,status:'pending',provider:'openai',remote:'b1'}],{openai:'k'},log)(1),e=>e.status===409);assert.deepEqual(log,['cancel:9']);});
const mkCheck=(saved)=>new Function('keys','BASE','now','putBatch','finishEvents','jsonl','ANTH_H',isObjSrc+section('async function checkBatch(','let lastPoll')+';return checkBatch;')(()=>({openai:'k',anthropic:'k',gemini:'k',mistral:'k'}),{openai:'https://f.invalid',anthropic:'https://f.invalid',gemini:'https://f.invalid',mistral:'https://f.invalid'},()=>1,async b=>{saved.push(JSON.parse(JSON.stringify(b)));},()=>[],async()=>[],()=>({}));
for(const p of ['openai','anthropic','gemini','mistral']){
await test('Cancelled '+p+' batch that no longer exists is closed',async()=>{const saved=[];const row={id:9,provider:p,remote:'b1',status:'pending',cancelRequested:true,items:[{key:'0',cid:'c0'}]};await mkCheck(saved)({get:async()=>({status:404})},row);assert.equal(saved.length,1);assert.equal(saved[0].status,'error');assert.deepEqual(saved[0].results,{'0':{error:'取り消しました'}});});}
await test('A missing batch that was not cancelled is left pending',async()=>{const saved=[];const row={id:9,provider:'openai',remote:'b1',status:'pending',items:[{key:'0',cid:'c0'}]};await mkCheck(saved)({get:async()=>({status:404})},row);assert.equal(saved.length,0);assert.equal(row.status,'pending');});
await test('A temporary API error does not close a cancelled batch',async()=>{const saved=[];const row={id:9,provider:'openai',remote:'b1',status:'pending',cancelRequested:true,items:[{key:'0',cid:'c0'}]};await mkCheck(saved)({get:async()=>({status:500})},row);assert.equal(saved.length,0);});
await test('Backup import never replaces saved API keys',async()=>{
  const puts=[];const indexedDB={open(){const req={};setTimeout(()=>{const tx={objectStore:s=>({put:(v,k)=>puts.push([s,k,v])})};req.result={transaction:()=>tx,close(){}};req.onsuccess();setTimeout(()=>tx.oncomplete(),0);},0);return req;}};
  const KVs={keys:{openai:'MINE'}};
  const f=new Function('indexedDB','ready','RUNS','BATCHES','kvGet','keys','reloadDiskCache','Sync',isObjSrc+validators+section('async function importAll(','// ---------- 窓口')+';return importAll;')(indexedDB,async()=>{},new Map(),new Map(),(k,d)=>KVs[k]===undefined?d:JSON.parse(JSON.stringify(KVs[k])),()=>KVs.keys,async()=>{},{soon(){}});
  const out=await f({app:'ai-kurabe',version:1,runs:[{id:7,prompt:'q',results:[]}],settings:{},keys:{openai:'ATTACKER'}});
  assert.equal(out.runs,1);assert.equal(out.keysIgnored,true);assert.ok(puts.some(x=>x[0]==='runs'));assert.ok(!puts.some(x=>x[0]==='kv'&&x[1]==='keys'));assert.ok(!JSON.stringify(puts).includes('ATTACKER'));});
await test('Sync skips an invalid remote file and still merges the valid ones',async()=>{
  const b64=s=>Buffer.from(s,'utf8').toString('base64');
  const blobs={s1:b64(JSON.stringify({id:11,prompt:'ok',results:[],_t:5})),s2:b64('{not json'),s3:b64(JSON.stringify({id:'x',prompt:1})),s4:b64('[1]'),s5:b64(JSON.stringify({id:12,prompt:'ok2',results:[],_t:5}))};
  const tree=[{type:'blob',path:'runs/11.json',sha:'s1'},{type:'blob',path:'runs/bad.json',sha:'s2'},{type:'blob',path:'batches/x.json',sha:'s3'},{type:'blob',path:'settings.json',sha:'s4'},{type:'blob',path:'runs/12.json',sha:'s5'}];
  const posts=[];
  const realFetch=async(url,o)=>{const path=url.replace('https://gh.invalid/repos/me/private',''),J=x=>({status:200,json:async()=>x});
    if(o.method==='GET'&&path==='')return J({default_branch:'main',private:true});
    if(path==='/git/ref/heads/main')return J({object:{sha:'h1'}});
    if(path==='/git/commits/h1')return J({tree:{sha:'t1'}});
    if(path.startsWith('/git/trees/t1'))return J({tree});
    if(path.startsWith('/git/blobs/'))return J({content:blobs[path.split('/').pop()]});
    if(o.method==='POST'&&path==='/git/trees'){posts.push(JSON.parse(o.body));return J({sha:'t2'});}
    if(o.method==='POST'&&path==='/git/commits')return J({sha:'c2'});
    if(o.method==='PATCH')return J({});
    if(path.startsWith('/git/trees/t2'))return J({tree:[]});
    throw Error('unexpected '+o.method+' '+path);};
  const KVs={sync:{token:'t',repo:'me/private'}},RUNS=new Map(),BATCHES=new Map(),events=[];
  const win={dispatchEvent:e=>events.push(e.detail)};
  const Sync=new Function('realFetch','BASE','RUNS','BATCHES','KV','kvGet','kvSet','keys','putRun','putBatch','stateOperation','window','CustomEvent','b64enc','b64dec','bytesB64','encryptKeys','decryptKeys','refreshModels',isObjSrc+validators+section('const Sync = (() => {','// 画面に戻ったときと')+';return Sync;')(
    realFetch,{github:'https://gh.invalid'},RUNS,BATCHES,KVs,(k,d)=>KVs[k]===undefined?d:JSON.parse(JSON.stringify(KVs[k])),async(k,v)=>{KVs[k]=JSON.parse(JSON.stringify(v));},()=>({}),async r=>{RUNS.set(r.id,r);},async b=>{BATCHES.set(b.id,b);},fn=>fn(),win,class{constructor(t,o){this.detail=o.detail;}},b64,s=>Buffer.from(s,'base64').toString('utf8'),d=>Buffer.from(d).toString('base64'),async()=>({}),async()=>({}),async()=>{});
  const flags=await Sync.run();
  assert.equal(Sync.status.state,'ok',Sync.status.msg);assert.deepEqual([...RUNS.keys()].sort(),[11,12]);assert.equal(flags.bad,3);assert.match(Sync.status.msg,/3件/);
  assert.ok(!Object.keys(KVs.sync_shas).some(p=>/bad|x\.json|settings/.test(p)&&KVs.sync_shas[p].sha&&['s2','s3','s4'].includes(KVs.sync_shas[p].sha)));});
await test('Claude output limit shows the limit note before the failure',async()=>{
  const helpers=["const BASE={anthropic:'https://fixture.invalid'},isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),ANTH_H=()=>({}),CLAUDE_MAX={},CLAUDE_TRY=128000;",line('const asMsgs ='),line('const LIMIT_NOTE ='),line('const THINK_NOTE ='),line('function addSource('),section('function num(','const domains'),section('async function* streamAnthropic(','const GEMINI_CONTINUE'),section('async function* sse(','// 通信の窓口')].join('\n');
  const {streamAnthropic,LIMIT_NOTE}=new Function(helpers+';return {streamAnthropic,LIMIT_NOTE}')();
  const c={stream:async()=>sseResponse([{type:'message_start',message:{usage:{input_tokens:10}}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'途中'}},{type:'message_delta',delta:{stop_reason:'max_tokens'},usage:{output_tokens:20}},{type:'message_stop'}])};
  const events=[];let error=null;try{for await(const e of streamAnthropic(c,'FAKE_TEST_ONLY','claude-sonnet-4-6','テスト',false,{}))events.push(e);}catch(e){error=e;}
  assert.ok(error&&error.partial);assert.deepEqual(events.filter(x=>x.note).map(x=>x.note),[LIMIT_NOTE]);assert.deepEqual(error.usage,{in:10,out:20});});
console.log(JSON.stringify({suite:'remaining-fixes',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
