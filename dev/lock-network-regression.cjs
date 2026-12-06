const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
const base="const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),clone=x=>JSON.parse(JSON.stringify(x)),PROVIDERS=['openai','anthropic','gemini','xai','deepseek','mistral'],SYNC_FIELDS=['selected','options','judge'];";
const clone=x=>JSON.parse(JSON.stringify(x));
const results=[];
async function test(name,fn){try{await Promise.race([fn(),new Promise((_,rej)=>setTimeout(()=>rej(Error('timed out (an operation is waiting for the lock it already holds?)')),4000))]);results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
// 保存用のロックの模擬。順番に1つずつ実行し、実行中かどうかを数える
function lock(){let held=0,queue=Promise.resolve();const op=fn=>{const task=async()=>{held++;try{return await fn();}finally{held--;}};const next=queue.then(task,task);queue=next.catch(()=>{});return next;};op.held=()=>held;return op;}
const httpErr=(s,d)=>Object.assign(Error(d),{status:s});
function mkBatch(o={}){
  const op=lock(),disk=new Map(),BATCHES=new Map(),log=[];let id=100,puts=0;
  const putBatch=async b=>{assert.equal(op.held(),1,'putBatch outside the lock');puts++;log.push('put:'+(b.remote||'none')+':'+b.status);if(o.failPut&&o.failPut(puts))throw Error('disk');disk.set(b.id,clone(b));BATCHES.set(b.id,clone(b));};
  const realFetch=async(url,init)=>{log.push('fetch:'+(op.held()?'LOCKED':'free')+':'+init.method+' '+url);if(o.during)await o.during({disk,BATCHES,op,url});if(/cancel$/.test(url))return {ok:!o.cancelFails,status:o.cancelFails?500:200};
    if(o.failSubmit)return {status:500,json:async()=>({error:{message:'boom'}})};return {status:200,json:async()=>({id:'remote1',name:'batches/remote1'})};};
  const c={post:(url,x)=>realFetch(url,{method:'POST'}),get:async()=>({status:200})};
  const ks=o.keys||{anthropic:'k',openai:'k'};
  const f=new Function('keys','BASE','ANTH_H','realFetch','httpClient','captureRequest','putBatch','newId','now','sleep','errMessage','BATCH_PROVIDERS','BATCH_SKIP','safeId','stateOperation','BATCHES','httpErr','liveBatches','putRun',
    base+section('function batchCancelRequest(','function eventsOpenAI(')+section('async function submitGroup(','function batchCancelRequest(')+section('async function cancelBatch(','// ---------- 質問のジャンル')+section('async function deleteRun(','// ---------- 採点の蓄積')+';return {createBatch,cancelBatch,deleteRun};')(
    ()=>ks,{openai:'https://o.invalid',anthropic:'https://a.invalid',gemini:'https://g.invalid',mistral:'https://m.invalid'},()=>({}),realFetch,()=>c,async()=>{assert.equal(op.held(),1,'request captured outside the lock');return [{headers:{}},{model:'m'},[]];},putBatch,()=>++id,()=>1000,async()=>{},async r=>(await r.json()).error.message,['openai','anthropic','gemini','mistral'],{},k=>String(k),op,BATCHES,httpErr,()=>[...BATCHES.values()].filter(b=>!b.deleted).map(clone),async r=>{assert.equal(op.held(),1,'putRun outside the lock');log.push('run:'+JSON.stringify(r));});
  const seed=b=>{disk.set(b.id,clone(b));BATCHES.set(b.id,clone(b));};
  return {...f,log,disk,BATCHES,op,seed,create:()=>f.createBatch({run_id:1,kind:'answer',items:[{key:'0',provider:'anthropic',model:'m',prompt:'q'}]})};
}
function mkSync(o={}){
  const op=lock(),log=[],RUNS=new Map(),BATCHES=new Map(),KVs={sync:{token:'t',repo:'me/private'},...(o.kv||{})},posts=[];
  const b64=s=>Buffer.from(s,'utf8').toString('base64');
  const blobs=o.blobs||{},tree=o.tree||[];let head='h1';
  const realFetch=async(url,q)=>{const path=url.replace('https://gh.invalid/repos/me/private',''),J=x=>({status:200,json:async()=>x});
    log.push((op.held()?'LOCKED':'free')+':'+q.method+' '+path.replace(/\?.*$/,''));
    if(o.during)await o.during({path,method:q.method,RUNS,KVs,op,putRun});
    if(q.method==='GET'&&path==='')return J({default_branch:'main',private:true});
    if(path==='/git/ref/heads/main')return J({object:{sha:head}});
    if(path.startsWith('/git/commits/'))return J({tree:{sha:'t1'}});
    if(path.startsWith('/git/trees/t1'))return J({tree});
    if(path.startsWith('/git/blobs/'))return J({content:b64(blobs[path.split('/').pop()])});
    if(q.method==='POST'&&path==='/git/trees'){posts.push(JSON.parse(q.body));return J({sha:'t2'});}
    if(q.method==='POST'&&path==='/git/commits')return J({sha:'c2'});
    if(q.method==='PATCH'){if(o.conflict&&o.conflict()){return {status:422,json:async()=>({message:'not a fast forward'})};}return J({});}
    if(path.startsWith('/git/trees/t2'))return J({tree:posts.at(-1).tree.map((e,i)=>({path:e.path,sha:'up'+posts.length+'_'+i}))});
    throw Error('unexpected '+q.method+' '+path);};
  const inLock=what=>assert.equal(op.held(),1,what+' outside the lock');
  const putRun=async(r,local=true)=>{inLock('putRun');if(local)r._t=Date.now();RUNS.set(r.id,clone(r));};
  const Sync=new Function('realFetch','BASE','RUNS','BATCHES','KV','kvGet','kvSet','keys','putRun','putBatch','stateOperation','window','CustomEvent','b64enc','b64dec','bytesB64','encryptKeys','decryptKeys','refreshModels','validateRecord','validateSetting',base+section('const Sync = (() => {','// 画面に戻ったときと')+';return Sync;')(
    realFetch,{github:'https://gh.invalid'},RUNS,BATCHES,KVs,(k,d)=>KVs[k]===undefined?d:clone(KVs[k]),async(k,v)=>{inLock('kvSet '+k);KVs[k]=clone(v);},()=>({}),putRun,async b=>{inLock('putBatch');BATCHES.set(b.id,clone(b));},op,{dispatchEvent(){}},class{constructor(t,x){this.detail=x.detail;}},b64,s=>Buffer.from(s,'base64').toString('utf8'),d=>Buffer.from(d).toString('base64'),async()=>({}),async()=>({}),async()=>{},()=>{},()=>{});
  return {Sync,log,RUNS,BATCHES,KVs,posts,op,putRun};
}
(async()=>{
await test('A batch is sent to the provider without holding the state lock',async()=>{const t=mkBatch();const out=await t.create();assert.deepEqual(t.log,['put:none:pending','fetch:free:POST https://a.invalid/v1/messages/batches','put:remote1:pending']);assert.equal(out.jobs[0].status,'pending');assert.equal([...t.disk.values()][0].remote,'remote1');});
await test('Another operation completes while a batch is being sent',async()=>{let other=null;const t=mkBatch({during:async x=>{other=await Promise.race([x.op(()=>'done'),new Promise(r=>setTimeout(()=>r('blocked'),300))]);}});await t.create();assert.equal(other,'done');});
await test('Nothing is sent when the batch record cannot be saved first',async()=>{const t=mkBatch({failPut:()=>true});const out=await t.create();assert.deepEqual(t.log,['put:none:pending']);assert.deepEqual(out.jobs,[]);assert.equal(out.skipped.length,1);});
await test('A sent batch that cannot be recorded is still cancelled and reported with its ID',async()=>{const t=mkBatch({failPut:n=>n>=2});const out=await t.create();assert.equal(out.jobs[0].status,'error');assert.match(out.jobs[0].note,/remote1/);assert.ok(t.log.some(x=>/remote1\/cancel$/.test(x)));assert.equal([...t.disk.values()][0].remote,null);});
await test('A batch whose history was deleted while it was being sent is cancelled and not restored',async()=>{const t=mkBatch({during:async x=>{if(/batches$/.test(x.url))for(const [k] of x.disk){x.disk.set(k,{id:k,deleted:true});x.BATCHES.set(k,{id:k,deleted:true});}}});const out=await t.create();assert.equal(out.jobs[0].status,'error');assert.match(out.jobs[0].note,/削除/);assert.equal([...t.disk.values()][0].deleted,true);assert.ok(t.log.some(x=>/remote1\/cancel$/.test(x)));assert.equal(t.log.filter(x=>x.startsWith('put:')).length,1);});
await test('A failed submission is still recorded as an error',async()=>{const t=mkBatch({failSubmit:true});const out=await t.create();assert.equal(out.jobs[0].status,'error');assert.match(out.jobs[0].note,/boom/);assert.equal([...t.disk.values()][0].status,'error');});
const row=(extra={})=>({id:9,run_id:1,kind:'answer',provider:'openai',model:'m',remote:'b1',status:'pending',items:[{key:'0',cid:'c0'}],results:{},note:'',created:900,updated:900,...extra});
await test('A cancel request is sent without holding the state lock and then recorded',async()=>{const t=mkBatch();t.seed(row());const out=await t.cancelBatch(9);assert.deepEqual(out,{ok:true,pending:true});assert.deepEqual(t.log,['fetch:free:POST https://o.invalid/v1/batches/b1/cancel','put:b1:pending']);assert.equal(t.disk.get(9).cancelRequested,true);});
await test('A batch finished in another tab during the cancel request is not overwritten',async()=>{const t=mkBatch({during:async x=>{const done={...x.disk.get(9),status:'done',results:{'0':{text:'ok'}}};x.disk.set(9,done);x.BATCHES.set(9,clone(done));}});t.seed(row());const out=await t.cancelBatch(9);assert.deepEqual(out,{ok:true});assert.equal(t.disk.get(9).status,'done');assert.ok(!t.disk.get(9).cancelRequested);assert.ok(!t.log.some(x=>x.startsWith('put:')));});
await test('A failed cancel request is reported and nothing is recorded',async()=>{const t=mkBatch({cancelFails:true});t.seed(row());await assert.rejects(t.cancelBatch(9),e=>e.status===502);assert.ok(!t.disk.get(9).cancelRequested);});
await test('Cancelling without a key or an unknown batch still fails as before',async()=>{const t=mkBatch({keys:{}});t.seed(row());await assert.rejects(t.cancelBatch(9),e=>e.status===409);await assert.rejects(t.cancelBatch(1),e=>e.status===404);assert.deepEqual(t.log,[]);});
await test('Deleting a history asks the provider to cancel without holding the lock and still waits',async()=>{const t=mkBatch();t.seed(row());await assert.rejects(t.deleteRun(1),e=>e.status===409);assert.deepEqual(t.log,['fetch:free:POST https://o.invalid/v1/batches/b1/cancel','put:b1:pending']);});
await test('A history whose batch has no key or was never sent can still be deleted',async()=>{const t=mkBatch({keys:{}});t.seed(row());assert.deepEqual(await t.deleteRun(1),{deleted:1});assert.deepEqual(t.log,['run:{"id":1,"deleted":true}','put:none:undefined']);assert.equal(t.disk.get(9).deleted,true);
  const u=mkBatch();u.seed(row({remote:null}));assert.deepEqual(await u.deleteRun(1),{deleted:1});assert.ok(!u.log.some(x=>x.startsWith('fetch:')));});
await test('A history is not deleted when its batch got a provider ID while the delete was starting',async()=>{const t=mkBatch();t.seed(row({remote:null}));const p=t.op(async()=>{const b={...t.disk.get(9),remote:'late'};t.disk.set(9,b);t.BATCHES.set(9,clone(b));});
  const first=t.deleteRun(1);await p;await assert.rejects(first,e=>e.status===409);assert.ok(!t.log.some(x=>x.startsWith('run:')));});
await test('The model lists are fetched without holding the state lock and saved inside it',async()=>{const op=lock(),log=[],KVs={keys:{openai:'k',xai:'k'},models:{}};
  const refreshModels=new Function('keys','kvGet','kvSet','listModels','stateOperation','now','window','CustomEvent',base+section('let refreshing = null;','function maybeRefreshModels(')+';return refreshModels;')(()=>KVs.keys,(k,d)=>KVs[k]===undefined?d:clone(KVs[k]),async(k,v)=>{assert.equal(op.held(),1,'kvSet outside the lock');log.push('set:'+k);KVs[k]=v;},async p=>{log.push('list:'+(op.held()?'LOCKED':'free')+':'+p);return [{id:p+'-m'}];},op,()=>5000,{dispatchEvent(){}},class{});
  const out=await refreshModels();assert.deepEqual(log.filter(x=>x.startsWith('list:')).sort(),['list:free:openai','list:free:xai']);assert.deepEqual(log.filter(x=>x.startsWith('set:')),['set:models','set:notes','set:models_at']);assert.equal(out.models.openai[0].id,'openai-m');assert.equal(out.notes.gemini,'キー未登録');});
const b64j=x=>JSON.stringify(x);
await test('Every GitHub request of a sync runs without holding the state lock',async()=>{const t=mkSync({tree:[{type:'blob',path:'runs/11.json',sha:'s1'}],blobs:{s1:b64j({id:11,prompt:'remote',results:[],_t:5})}});t.RUNS.set(12,{id:12,prompt:'local',results:[],_t:7});
  const flags=await t.Sync.run();assert.equal(t.Sync.status.state,'ok',t.Sync.status.msg);assert.ok(t.log.length>=8);assert.ok(t.log.every(x=>x.startsWith('free:')),t.log.filter(x=>!x.startsWith('free:')).join(','));
  assert.deepEqual([...t.RUNS.keys()].sort(),[11,12]);assert.deepEqual(flags.runs,[11]);assert.deepEqual(t.posts[0].tree.map(e=>e.path).sort(),['runs/12.json','settings.json']);assert.equal(JSON.parse(t.posts[0].tree.find(e=>e.path==='runs/12.json').content).prompt,'local');
  assert.equal(t.KVs.sync_shas['runs/11.json'].sha,'s1');assert.match(t.KVs.sync_shas['runs/12.json'].sha,/^up1_/);});
await test('Another operation completes while a sync is talking to GitHub',async()=>{const seen=[];const t=mkSync({during:async x=>{seen.push(await Promise.race([x.op(()=>'done'),new Promise(r=>setTimeout(()=>r('blocked'),300))]));}});await t.Sync.run();assert.equal(t.Sync.status.state,'ok',t.Sync.status.msg);assert.ok(seen.length>=5&&seen.every(x=>x==='done'),seen.join(','));});
await test('A newer local save made while a remote file is downloading is kept',async()=>{const t=mkSync({tree:[{type:'blob',path:'runs/11.json',sha:'s1'}],blobs:{s1:b64j({id:11,prompt:'remote old',results:[],_t:5})},
  during:async x=>{if(x.path.startsWith('/git/blobs/'))await x.op(()=>x.putRun({id:11,prompt:'local new',results:[]}));}});
  await t.Sync.run();assert.equal(t.Sync.status.state,'ok',t.Sync.status.msg);assert.equal(t.RUNS.get(11).prompt,'local new');assert.equal(JSON.parse(t.posts[0].tree.find(e=>e.path==='runs/11.json').content).prompt,'local new');});
await test('A local save made while the upload is in flight is uploaded by the next sync',async()=>{let hit=0;const t=mkSync({during:async x=>{if(x.method==='POST'&&x.path==='/git/trees'&&!hit++)await x.op(()=>x.putRun({id:12,prompt:'changed during upload',results:[]}));}});
  t.RUNS.set(12,{id:12,prompt:'first',results:[],_t:7});await t.Sync.run();assert.equal(JSON.parse(t.posts[0].tree.find(e=>e.path==='runs/12.json').content).prompt,'first');assert.equal(t.RUNS.get(12).prompt,'changed during upload');
  await t.Sync.run();assert.equal(t.posts.length,2);assert.equal(JSON.parse(t.posts[1].tree.find(e=>e.path==='runs/12.json').content).prompt,'changed during upload');});
await test('Nothing is uploaded again when nothing changed',async()=>{const t=mkSync();t.RUNS.set(12,{id:12,prompt:'local',results:[],_t:7});await t.Sync.run();const n=t.posts.length;const tree2=t.posts[0].tree.map((e,i)=>({type:'blob',path:e.path,sha:'up1_'+i}));
  const u=mkSync({tree:tree2,kv:{sync_shas:t.KVs.sync_shas,sync:t.KVs.sync}});u.RUNS.set(12,clone(t.RUNS.get(12)));u.KVs.stamps=t.KVs.stamps;await u.Sync.run();assert.equal(n,1);assert.equal(u.posts.length,0);assert.ok(!u.log.some(x=>/blobs/.test(x)));});
await test('A sync is stopped without recording anything when the sync settings change midway',async()=>{const t=mkSync({tree:[{type:'blob',path:'runs/11.json',sha:'s1'}],blobs:{s1:b64j({id:11,prompt:'remote',results:[],_t:5})},during:async x=>{if(x.path.startsWith('/git/blobs/'))x.KVs.sync={token:'t',repo:'me/other'};}});
  await t.Sync.run();assert.equal(t.Sync.status.state,'error');assert.match(t.Sync.status.msg,/設定が変わった/);assert.equal(t.RUNS.size,0);assert.equal(t.posts.length,0);assert.ok(!t.KVs.sync_shas||!t.KVs.sync_shas['runs/11.json']);});
await test('A rejected upload is retried from the start',async()=>{let n=0;const t=mkSync({conflict:()=>n++===0});t.RUNS.set(12,{id:12,prompt:'local',results:[],_t:7});await t.Sync.run();assert.equal(t.Sync.status.state,'ok',t.Sync.status.msg);assert.equal(t.posts.length,2);assert.match(t.KVs.sync_shas['runs/12.json'].sha,/^up2_/);});
await test('Routes that talk to a provider are not wrapped in the state lock, the others still are',async()=>{
  const w=section('window.fetch = async','// 画面から使う道具');const m=/if \((\(M==='POST'.*?)\) \{ const o=await handle\(M,url,init\.body,init\.signal\);/.exec(w);assert.ok(m,'open route rule not found');
  const open=new Function('M','url','return '+m[1]);
  for(const [M,u] of [['POST','/api/batch'],['POST','/api/models/refresh'],['DELETE','/api/batch/12'],['DELETE','/api/runs/12']])assert.equal(open(M,u),true,M+' '+u);
  for(const [M,u] of [['GET','/api/batch?check=1'],['POST','/api/batch/12/applied'],['POST','/api/runs'],['PUT','/api/runs/12/data'],['PUT','/api/runs/12/judge'],['GET','/api/runs/12'],['POST','/api/keys'],['POST','/api/ask'],['GET','/api/settings']])assert.equal(!!open(M,u),false,M+' '+u);
  assert.ok(w.indexOf('const o=await handle(M,url')<w.indexOf('const out=await stateOperation(()=>handle('));assert.ok(!/stateOperation\(once\)/.test(src));});
console.log(JSON.stringify({suite:'lock-network',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
