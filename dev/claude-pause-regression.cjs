const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'backend.js','utf8');
function section(a,b){const i=src.indexOf(a),j=src.indexOf(b,i);assert.ok(i>=0&&j>i,'Missing source section '+a);return src.slice(i,j);}
function line(prefix){const s=src.split('\n').find(x=>x.startsWith(prefix));assert.ok(s,'Missing '+prefix);return s;}
const helpers=["const BASE={anthropic:'https://fixture.invalid'},isObj=x=>x&&typeof x==='object'&&!Array.isArray(x);",
"const ANTH_H=k=>({}),userLoc=()=>null,domains=()=>[],CLAUDE_MAX={},CLAUDE_TRY=64000,CLAUDE_OPTS=[],NO_SEARCH_NOTE='x';",
"const errMessage=async()=>'',errParam=async()=>'',stripUnsupported=()=>null,skipNote=x=>String(x),toolUnsupported=()=>false;",
line('const asMsgs ='),line('const LIMIT_NOTE ='),line('const THINK_NOTE ='),line('function addSource('),
section('function num(','const domains'),section('function maxFromError(','const GEMINI_CONTINUE'),section('async function* sse(','// 通信の窓口')].join('\n');
const {streamAnthropic}=new Function(helpers+';return {streamAnthropic}')();
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e.message).slice(0,600)});}}
const resp=evs=>new Response(evs.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'Content-Type':'text/event-stream'}});
const start={type:'message_start',message:{usage:{input_tokens:5}}};
const blk=(i,b)=>({type:'content_block_start',index:i,content_block:b});
const stop=i=>({type:'content_block_stop',index:i});
const end=r=>[{type:'message_delta',delta:{stop_reason:r},usage:{output_tokens:3}},{type:'message_stop'}];
const T1=[start,blk(0,{type:'server_tool_use',id:'srvtoolu_A',name:'web_search',input:{}}),{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"query":"a"}'}},stop(0),...end('pause_turn')];
const T2=[start,blk(0,{type:'web_search_tool_result',tool_use_id:'srvtoolu_A',content:[]}),stop(0),blk(1,{type:'server_tool_use',id:'srvtoolu_B',name:'web_search',input:{}}),{type:'content_block_delta',index:1,delta:{type:'input_json_delta',partial_json:'{"query":"b"}'}},stop(1),...end('pause_turn')];
const T3=[start,blk(0,{type:'web_search_tool_result',tool_use_id:'srvtoolu_B',content:[]}),stop(0),blk(1,{type:'text',text:''}),{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'done'}},stop(1),...end('end_turn')];
(async()=>{
await test('Claude pause_turn continuation keeps earlier search blocks',async()=>{
const requests=[];const turns=[T1,T2,T3];
const c={stream:async(url,o)=>{requests.push(JSON.parse(JSON.stringify(o.json)));return resp(turns[requests.length-1]);}};
const events=[];for await(const e of streamAnthropic(c,'FAKE_TEST_ONLY','claude-test','質問',true,{}))events.push(e);
assert.equal(requests.length,3);
const shape=r=>r.messages[1].content.map(b=>b.type+':'+(b.id||b.tool_use_id||''));
assert.deepEqual(shape(requests[1]),['server_tool_use:srvtoolu_A']);
assert.deepEqual(shape(requests[2]),['server_tool_use:srvtoolu_A','web_search_tool_result:srvtoolu_A','server_tool_use:srvtoolu_B']);
assert.ok(events.some(x=>x.t==='done'));
assert.ok(!events.some(x=>x.error));
});
console.log(JSON.stringify({suite:'claude-pause',source:process.argv[2]||'backend.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));
if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
