const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||process.argv[2]||'app.js','utf8');
function sec(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return s.slice(i,j);}
const code=sec(app,'// ---------- エラーをコピー','const fmtSec');
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
function mk(o={}){
  const winH={},docH={},els={},state={copied:null,exec:0,removed:0};
  const mkEl=()=>({style:{},dataset:{},attrs:{},children:[],_h:{},setAttribute(k,v){this.attrs[k]=v;},addEventListener(t,f){this._h[t]=f;},select(){this.selected=true;},focus(){this.focused=true;},remove(){state.removed++;if(this.id)delete els[this.id];},after(x){this.next=x;if(x.id)els[x.id]=x;},closest(){return null;}});
  const document={scripts:o.scripts||[{src:'http://h/app.js?v=20261212-bg1'},{src:'http://h/backend.js?v=20261212-bg1'},{src:'http://h/other.js'}],
    getElementById:id=>els[id]||null,createElement:()=>mkEl(),body:{appendChild:e=>{if(e.id)els[e.id]=e;}},addEventListener:(t,f)=>{docH[t]=f;},execCommand:()=>{state.exec++;return o.execOk!==false;}};
  const status=Object.assign(mkEl(),{textContent:o.status||''});
  els.status=status;
  const sw={searchToggle:{checked:true},deepToggle:{checked:false},batchToggle:{checked:false},bgToggle:{checked:true}};
  const $=s=>s==='#status'?status:sw[s.slice(1)]||null;
  const navigator={userAgent:'UA-TEST',onLine:o.onLine!==false,clipboard:o.noClipboard?undefined:{writeText:async t=>{if(o.clipFail)throw new Error('denied');state.copied=t;}}};
  const window={innerWidth:390,addEventListener:(t,f)=>{winH[t]=f;}};
  const LABEL={openai:'OpenAI',anthropic:'Claude'};
  const turnsOf=it=>[it,...(it.follow||[])];
  const run=o.run===undefined?null:o.run;
  const f=new Function('window','document','navigator','$','LABEL','turnsOf','getRun','setTimeout',code.replace(/currentRun/g,'getRun()')+';return {KD_ERRORS,kdNoteError,kdMask,kdReport,kdCopy,kdCopyDiag,kdShowBox};')(window,document,navigator,$,LABEL,turnsOf,()=>run,fn=>0);
  document.getElementById=id=>els[id]||null;
  els.status=status;
  return {f,winH,docH,els,state,status,document,mkEl,run};
}
const RUN=()=>({prompt:'豊洲とお台場を比べて\n詳しく',items:[
  {provider:'openai',model:'gpt-x',error:'接続エラー: Load failed（通信が切れたか）',notes:['注記1','注記2'],seconds:9.1,usage:{in:10,out:null},search:false,bgId:'resp_abcdef0123456789abcdef0123456789abcdef',bgDone:false,text:'途中の本文',opt:'思考 高',follow:[{kind:'follow',error:'追質問の失敗'}]},
  {provider:'anthropic',model:'claude-y',text:'ok'},
  {provider:'openai',model:'gpt-z',rep:2,error:'Incorrect API key provided: sk-proj-ABCDEFGH12345678 and Bearer abc.def.ghi'}],
  judge:{judges:[{provider:'anthropic',model:'claude-y',error:'採点が壊れていました'},{provider:'openai',model:'m'}]}});
(async()=>{
await test('The report names the app version, browser, switches, question and every errored answer with its notes, usage and background state',()=>{const m=mk({run:RUN(),status:'3 / 3 ・ 履歴に保存しました'});const r=m.f.kdReport(null);
  for(const s of ['【ai-kurabe 診断情報】','app.js 20261212-bg1 / backend.js 20261212-bg1','ブラウザ: UA-TEST','画面幅: 390px ・ 通信: オンライン','Web検索 オン / ディープリサーチ オフ / あとで安く オフ / 閉じても続ける オン','質問: 豊洲とお台場を比べて 詳しく','回答3件のうち、エラー 3件','■ OpenAI gpt-x','エラー: 接続エラー: Load failed','注記: 注記1 / 注記2','9.1秒','入力10・出力?トークン','検索なし','バックグラウンド実行ID: resp_abcdef0123456789abcdef0123456789abcdef（未取得）','途中までの回答5文字','設定: 思考 高','■ OpenAI gpt-x（続けての質問）','追質問の失敗','■ OpenAI gpt-z #2','■ 審査員 anthropic claude-y','採点が壊れていました','画面の表示: 3 / 3 ・ 履歴に保存しました'])assert.ok(r.includes(s),'missing: '+s+'\n'+r);
  assert.ok(!r.includes('other.js'));assert.ok(!r.includes('claude-y\n  エラー: undefined'));});
await test('Only the clicked card is reported when a card is given, and a run without errors says so',()=>{const run=RUN(),m=mk({run});const r=m.f.kdReport(run.items[2]);assert.ok(r.includes('回答（このカードだけ）、エラー 1件')&&r.includes('gpt-z')&&!r.includes('gpt-x')&&!r.includes('審査員'));
  const ok=mk({run:{prompt:'q',items:[{provider:'openai',model:'m',text:'x'}]}}).f.kdReport(null);assert.ok(ok.includes('エラー 0件'));assert.ok(mk({}).f.kdReport(null).includes('回答: まだありません'));});
await test('Anything that looks like an API key or token is hidden, but response ids and plain words are kept',()=>{const m=mk({run:RUN()});const r=m.f.kdReport(null);assert.ok(!r.includes('sk-proj-ABCDEFGH12345678'));assert.ok(!/Bearer abc/.test(r));assert.ok(r.includes('Bearer ***'));
  const s=m.f.kdMask;assert.equal(s('key AIzaSyA1234567890abcdefg end'),'key *** end');assert.equal(s('x-api-key: abc123'),'x-api-key: ***');assert.ok(!s('Authorization: Bearer tok').includes('tok'));assert.equal(s('mistral 0123456789abcdef0123456789abcdef!'),'mistral ***!');assert.equal(s('xai-abcdefghij'),'***');assert.equal(s('max_tokens=1000 resp_0123456789abcdef0123456789abcdef0123'),'max_tokens=1000 resp_0123456789abcdef0123456789abcdef0123');assert.equal(s('トークン 100'),'トークン 100');});
await test('Page errors and unhandled rejections are remembered, newest first, at most 20',()=>{const m=mk({run:null});m.winH.error({message:'boom',filename:'http://h/app.js',lineno:12});m.winH.unhandledrejection({reason:new Error('rej')});m.winH.unhandledrejection({reason:'plain'});
  let r=m.f.kdReport(null);assert.ok(r.includes('画面で起きたエラー 3件（新しい順）'));assert.ok(r.indexOf('plain')<r.indexOf('rej')&&r.indexOf('rej')<r.indexOf('boom (app.js:12)'));
  for(let i=0;i<30;i++)m.f.kdNoteError('x','e'+i);assert.equal(m.f.KD_ERRORS.length,20);assert.equal(m.f.KD_ERRORS[19].msg,'e29');assert.equal(m.f.KD_ERRORS[0].msg,'e10');assert.equal(m.f.KD_ERRORS.at(-1).msg.length<=400,true);m.f.kdNoteError('x','y'.repeat(900));assert.equal(m.f.KD_ERRORS.at(-1).msg.length,400);});
await test('Copying uses the clipboard, falls back to the old copy command, and reports failure when both fail',async()=>{let m=mk({});assert.equal(await m.f.kdCopy('abc'),true);assert.equal(m.state.copied,'abc');assert.equal(m.state.exec,0);
  m=mk({clipFail:true});assert.equal(await m.f.kdCopy('abc'),true);assert.equal(m.state.exec,1);assert.equal(m.state.removed,1);m=mk({noClipboard:true,execOk:false});assert.equal(await m.f.kdCopy('abc'),false);});
await test('The copy button says it copied; when copying fails the report is shown in a box to select by hand',async()=>{let m=mk({run:RUN()});const b=m.mkEl();b.textContent='診断をコピー';assert.equal(await m.f.kdCopyDiag(b,null),true);assert.equal(b.textContent,'コピーしました');assert.ok(m.state.copied.includes('【ai-kurabe 診断情報】'));assert.equal(m.els.kdiagBox,undefined);
  m=mk({run:RUN(),clipFail:true,execOk:false});const c=m.mkEl();c.textContent='エラーをコピー';assert.equal(await m.f.kdCopyDiag(c,null),false);assert.match(c.textContent,/下の文章を選んで/);assert.ok(m.els.kdiagBox&&m.els.kdiagBox.value.includes('エラー 3件')&&m.els.kdiagBox.selected&&m.els.kdiagBox.readOnly);assert.equal(m.status.next,m.els.kdiagBox);});
await test('Clicking an error-copy button reports the card it is in; the diagnostic button next to the status line reports the whole run',async()=>{const run=RUN(),m=mk({run});
  run.items[2].card={id:'card3'};const btn=Object.assign(m.mkEl(),{textContent:'エラーをコピー',closest:s=>s==='.errcopy'?btn:s==='article.card'?run.items[2].card:null});m.docH.click({target:btn});await new Promise(r=>setImmediate(r));assert.ok(m.state.copied.includes('このカードだけ')&&m.state.copied.includes('gpt-z'));
  m.docH.click({target:{closest:()=>null}});m.docH.click({});
  assert.ok(m.status.next&&m.status.next.id==='kdiagCopy'&&m.status.next.textContent==='診断をコピー'&&m.status.next.attrs.type==='button'||m.status.next.type==='button');m.status.next._h.click();await new Promise(r=>setImmediate(r));assert.ok(m.state.copied.includes('回答3件のうち'));});
await test('The error line of every answer card carries a copy button, and the clicks are handled without inline scripts',()=>{
  assert.match(app,/if \(u\.error\) html \+= `<p class="err">\$\{esc\(u\.error\)\} <button type="button" class="link errcopy" data-testid="button-copy-error">エラーをコピー<\/button><\/p>`;/);
  assert.ok(!/onclick=/.test(code));assert.equal((app.match(/const KD_ERRORS = \[\];/g)||[]).length,1);});
console.log(JSON.stringify({suite:'error-copy',source:process.argv[3]||process.argv[2]||'app.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
