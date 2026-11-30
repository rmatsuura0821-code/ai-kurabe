const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
function line(prefix){const s=src.split('\n').find(x=>x.startsWith(prefix));assert.ok(s,`Missing ${prefix}`);return s;}
const base="const isObj=x=>x&&typeof x==='object'&&!Array.isArray(x),clone=x=>JSON.parse(JSON.stringify(x)),PROVIDERS=['openai','anthropic','gemini','xai','deepseek','mistral'],SYNC_FIELDS=['selected','options','judge'];";
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
const httpErr=(s,d)=>Object.assign(Error(d),{status:s});
const mkJudge=(RUNS,saved)=>new Function('RUNS','putRun','httpErr',base+section('async function saveJudge(','async function deleteRun(')+';return saveJudge;')(RUNS,async r=>{saved.push(r);},httpErr);
(async()=>{
await test('Saving a judgement for a missing history fails with 404',async()=>{const saved=[];await assert.rejects(mkJudge(new Map(),saved)(1,{judge:{a:1}}),e=>e.status===404);assert.equal(saved.length,0);});
await test('Saving a judgement for a deleted history fails with 404',async()=>{const saved=[];await assert.rejects(mkJudge(new Map([[1,{id:1,deleted:true}]]),saved)(1,{judge:{a:1}}),e=>e.status===404);assert.equal(saved.length,0);});
await test('Saving a judgement for an existing history still works',async()=>{const saved=[];const out=await mkJudge(new Map([[1,{id:1,prompt:'q',results:[]}]]),saved)(1,{judge:{a:1}});assert.deepEqual(out,{ok:true});assert.deepEqual(saved,[{id:1,prompt:'q',results:[],judge:{a:1}}]);});
await test('Gemini model name is encoded in the streaming URL',async()=>{
  const helpers=["const BASE={gemini:'https://fixture.invalid'},isObj=x=>x&&typeof x==='object'&&!Array.isArray(x);",line('const asMsgs ='),line('const LIMIT_NOTE ='),line('const THINK_NOTE ='),line('function addSource('),section('function num(','const domains'),section('const GEMINI_CONTINUE','// ---------- ディープリサーチ ----------'),section('async function* sse(','// 通信の窓口')].join('\n');
  const {streamGemini}=new Function(helpers+';return {streamGemini}')();const urls=[];
  const c={stream:async url=>{urls.push(url);return new Response('data: '+JSON.stringify({candidates:[{content:{parts:[{text:'ok'}]},finishReason:'STOP'}]})+'\n\n');}};
  for await(const e of streamGemini(c,'FAKE_TEST_ONLY','a/../b?x=1#y','テスト',false,{})){}
  assert.deepEqual(urls,['https://fixture.invalid/v1beta/models/a%2F..%2Fb%3Fx%3D1%23y:streamGenerateContent?alt=sse']);
  urls.length=0;for await(const e of streamGemini(c,'FAKE_TEST_ONLY','gemini-3.1-pro-preview','テスト',false,{})){}
  assert.deepEqual(urls,['https://fixture.invalid/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse']);});
await test('Gemini model name is encoded in the batch URL',async()=>{
  const submitGroup=new Function('BASE','errMessage','ANTH_H',section('async function submitGroup(','async function createBatch(')+';return submitGroup;')({gemini:'https://fixture.invalid'},async()=>'err',()=>({}));const urls=[];
  const c={post:async url=>{urls.push(url);return {status:200,json:async()=>({name:'batches/1'})};}};
  assert.equal(await submitGroup(c,'gemini','k','a/b?c',[{cid:'c0',body:{}}]),'batches/1');
  assert.deepEqual(urls,['https://fixture.invalid/v1beta/models/a%2Fb%3Fc:batchGenerateContent']);});
const mkSync=(repo,calls)=>{const KVs={sync:{token:'t',repo}};
  return new Function('realFetch','BASE','RUNS','BATCHES','KV','kvGet','kvSet','keys','putRun','putBatch','stateOperation','window','CustomEvent','b64enc','b64dec','bytesB64','encryptKeys','decryptKeys','refreshModels','validateRecord','validateSetting',base+section('const Sync = (() => {','// 画面に戻ったときと')+';return Sync;')(
    async(url,o)=>{calls.push(o.method+' '+url);const J=x=>({status:200,json:async()=>x});const path=url.replace('https://gh.invalid/repos/me/private','');
      if(path==='')return J({default_branch:'main',private:true});if(path==='/git/ref/heads/main')return J({object:{sha:'h1'}});if(path==='/git/commits/h1')return J({tree:{sha:'t1'}});if(path.startsWith('/git/trees/'))return J({tree:[]});
      if(path==='/git/commits')return J({sha:'c2'});return J({sha:'t2'});},
    {github:'https://gh.invalid'},new Map(),new Map(),KVs,(k,d)=>KVs[k]===undefined?d:JSON.parse(JSON.stringify(KVs[k])),async(k,v)=>{KVs[k]=v;},()=>({}),async()=>{},async()=>{},fn=>fn(),{dispatchEvent(){}},class{constructor(t,o){this.detail=o.detail;}},s=>Buffer.from(s,'utf8').toString('base64'),s=>Buffer.from(s,'base64').toString('utf8'),d=>Buffer.from(d).toString('base64'),async()=>({}),async()=>({}),async()=>{},()=>{},()=>{});};
for(const repo of ['me/private/../../user','../x','me','me/private/extra','me/..','me/pri vate','me/private?x=1']){
await test('Sync refuses the repository name '+JSON.stringify(repo)+' before any request',async()=>{const calls=[];const S=mkSync(repo,calls);await S.run();assert.equal(S.status.state,'error');assert.match(S.status.msg,/リポジトリ名/);assert.deepEqual(calls,[]);});}
await test('Sync still works with a normal repository name',async()=>{const calls=[];const S=mkSync('me/private',calls);await S.run();assert.equal(S.status.state,'ok',S.status.msg);assert.ok(calls.length>0&&calls.every(x=>x.includes('https://gh.invalid/repos/me/private')));});
console.log(JSON.stringify({suite:'url-and-judge',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
