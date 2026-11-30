const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return src.slice(i,j);}
function line(prefix){const s=src.split('\n').find(x=>x.startsWith(prefix));assert.ok(s,`Missing ${prefix}`);return s;}
const helpers=["const BASE={gemini:'https://fixture.invalid'},isObj=x=>x&&typeof x==='object'&&!Array.isArray(x);",line('const asMsgs ='),line('const LIMIT_NOTE ='),line('const THINK_NOTE ='),line('function addSource('),section('function num(','const domains'),section('const GEMINI_CONTINUE','// ---------- ディープリサーチ ----------'),section('async function* sse(','// 通信の窓口')].join('\n');
const {sse,streamGemini}=new Function(helpers+';return {sse,streamGemini}')();
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}}
function response(event,newline=true){return new Response('data: '+JSON.stringify(event)+(newline?'\n\n':''),{headers:{'Content-Type':'text/event-stream'}});}
(async()=>{
for(const reason of ['TOO_MANY_TOOL_CALLS','MALFORMED_FUNCTION_CALL','UNEXPECTED_TOOL_CALL']){
await test('Gemini retries after '+reason,async()=>{let calls=0;const requests=[];const c={stream:async(url,o)=>{requests.push(JSON.parse(JSON.stringify(o.json)));calls++;return calls===1?response({candidates:[{content:{parts:[]},finishReason:reason}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:2}}):response({candidates:[{content:{parts:[{text:'回復した回答'}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:20,candidatesTokenCount:4}},false);}};const events=[];for await(const e of streamGemini(c,'FAKE_TEST_ONLY','gemini-3.1-pro-preview','テスト',true,{level:'LOW'}))events.push(e);assert.equal(calls,2);assert.ok(events.some(x=>x.t==='回復した回答'));assert.ok(events.some(x=>x.note));const u=events.findLast(x=>x.usage).usage;assert.equal(u.in,30);assert.equal(u.out,6);if(reason!=='TOO_MANY_TOOL_CALLS')assert.equal(requests[1].generationConfig.thinkingConfig.thinkingLevel,'MEDIUM');});}
await test('Gemini output limit still fails',async()=>{await assert.rejects(async()=>{for await(const e of sse(response({candidates:[{finishReason:'MAX_TOKENS'}]}))){}},/生成/);});
await test('Gemini safety refusal still fails',async()=>{await assert.rejects(async()=>{for await(const e of sse(response({candidates:[{finishReason:'SAFETY'}]}))){}},/生成/);});
await test('EOF before terminal event still fails',async()=>{await assert.rejects(async()=>{for await(const e of sse(response({candidates:[{content:{parts:[{text:'partial'}]}}]}))){}},/完了通知/);});
await test('Trailing terminal line without newline works',async()=>{let n=0;for await(const e of sse(response({candidates:[{finishReason:'STOP'}]},false)))n++;assert.equal(n,1);});
await test('OpenAI incomplete response still fails',async()=>{await assert.rejects(async()=>{for await(const e of sse(response({type:'response.incomplete'}))){}},/生成/);});
await test('Normal OpenAI response completes',async()=>{let n=0;for await(const e of sse(response({type:'response.completed'})))n++;assert.equal(n,1);});
console.log(JSON.stringify({suite:'stream-recovery',source:process.argv[2]||'backend.js',backend_sha256:require('node:crypto').createHash('sha256').update(src).digest('hex'),total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
