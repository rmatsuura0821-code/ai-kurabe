const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||process.argv[2]||'app.js','utf8');
function sec(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return s.slice(i,j);}
const code=sec(app,'// ---------- MD保存','// ---------- エラーをコピー');
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
function mk(run){
  const docH={},dl=[],blobs=[],st={textContent:''},timers=[];
  const document={addEventListener:(t,f)=>{docH[t]=f;},createElement:()=>{const a={style:{},click(){dl.push({href:a.href,download:a.download});},remove(){a.removed=true;}};return a;},body:{appendChild:()=>{}}};
  class Blob{constructor(p,o){this.parts=p;this.type=o.type;blobs.push(this);}}
  const URL={createObjectURL:b=>'blob:'+blobs.indexOf(b),revokeObjectURL:u=>timers.push('revoked '+u)};
  const LABEL={openai:'OpenAI',anthropic:'Claude'},turnsOf=it=>[it,...(it.follow||[])];
  const metaParts=(u,item)=>u.seconds!=null?`${u.seconds}秒`:'';
  const f=new Function('document','Blob','URL','LABEL','turnsOf','metaParts','$','getRun','setTimeout',code.replace(/currentRun/g,'getRun()')+';return {mdxStamp,mdxName,mdxBuild,mdxDownload,mdxQuote};')(document,Blob,URL,LABEL,turnsOf,metaParts,s=>s==='#status'?st:null,()=>run,fn=>timers.push('timer'));
  return {f,docH,dl,blobs,st,timers};
}
const RUN=()=>({at:new Date(2026,11,12,9,5).getTime(),prompt:'行1\r\n行2',items:[
  {provider:'openai',model:'gpt-x',rep:2,text:'## 見出し\n本文\n\n- a',seconds:12,notes:['注記'],sources:[{url:'https://e.invalid/a',title:'A [x]'},{url:'javascript:alert(1)',title:'bad'},{url:'https://e.invalid/b'}],
    follow:[{kind:'follow',prompt:'追加の質問',text:'追加の回答'},{kind:'debate',label:'反論',prompt:'論点',text:'',error:'失敗\n2行目'}]},
  {provider:'anthropic',model:'claude/y z',text:''},
  {provider:'anthropic',model:'claude-e',error:'エラー'}]});
(async()=>{
await test('The file holds the question as a quote, the answer as written, the sources as links and every follow-up turn',()=>{const run=RUN(),m=mk(run);const md=m.f.mdxBuild(run.items[0],run);
  for(const s of ['# OpenAI gpt-x #2','- 日時: 2026/12/12 9:05:00','## 質問\n\n> 行1\n> 行2','## 回答\n\n_12秒_\n\n## 見出し\n本文\n\n- a','> 注記','### 参考にしたページ','- [A  x ](https://e.invalid/a)','- [https://e.invalid/b](https://e.invalid/b)','## 続けての質問\n\n> 追加の質問\n\n### 回答\n\n追加の回答','## 討論: 反論\n\n> 論点','> **エラー**: 失敗 2行目'])assert.ok(md.includes(s),'missing: '+s+'\n'+md);
  assert.ok(!md.includes('javascript:'));assert.ok(md.endsWith('\n')&&!md.endsWith('\n\n'));});
await test('The file name is safe, unique per answer and carries the run time',()=>{const run=RUN(),m=mk(run);assert.equal(m.f.mdxName(run.items[0],run),'openai_gpt-x_2_20261212-0905.md');assert.equal(m.f.mdxName(run.items[1],run),'anthropic_claude_y_z_20261212-0905.md');
  assert.match(m.f.mdxName({provider:'x',model:'/../'},null),/^x_\.\._\d{8}-\d{4}\.md$|^x_[._-]*_\d{8}-\d{4}\.md$/);assert.ok(!/[\/\\ ]/.test(m.f.mdxName({provider:'openai',model:'a/b c'},run)));});
await test('Clicking the button downloads that card as a Markdown file and says so',()=>{const run=RUN(),m=mk(run);run.items[0].card={id:1};const btn={closest:s=>s==='.mddl'?btn:s==='article.card'?run.items[0].card:null};
  m.docH.click({target:btn});assert.equal(m.dl.length,1);assert.equal(m.dl[0].download,'openai_gpt-x_2_20261212-0905.md');assert.match(m.dl[0].href,/^blob:/);assert.equal(m.blobs[0].type,'text/markdown;charset=utf-8');assert.ok(m.blobs[0].parts[0].includes('## 見出し'));assert.match(m.st.textContent,/Markdownで保存しました: openai_gpt-x_2_/);assert.ok(m.timers.includes('timer'));});
await test('A card with nothing to save, an unknown card and other clicks do not download',()=>{const run=RUN(),m=mk(run);run.items[1].card={id:2};const b2={closest:s=>s==='.mddl'?b2:s==='article.card'?run.items[1].card:null};m.docH.click({target:b2});assert.equal(m.dl.length,0);assert.equal(m.st.textContent,'保存できる回答がまだありません');
  const b3={closest:s=>s==='.mddl'?b3:{}};m.docH.click({target:b3});m.docH.click({target:{closest:()=>null}});m.docH.click({});assert.equal(m.dl.length,0);
  run.items[2].card={id:3};const b4={closest:s=>s==='.mddl'?b4:s==='article.card'?run.items[2].card:null};m.docH.click({target:b4});assert.equal(m.dl.length,1);assert.ok(m.blobs[0].parts[0].includes('> **エラー**: エラー'));});
await test('Every answer card gets the button in its footer, handled by one delegated listener',()=>{
  assert.match(app,/<button class="link mddl" data-testid="button-md-\$\{idx\}">MD保存<\/button>\s*<button class="link retry" data-testid="button-retry-\$\{idx\}">再実行<\/button>/);
  assert.equal((app.match(/function mdxBuild\(/g)||[]).length,1);assert.ok(!/onclick=/.test(code));});
console.log(JSON.stringify({suite:'md-download',source:process.argv[3]||process.argv[2]||'app.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
