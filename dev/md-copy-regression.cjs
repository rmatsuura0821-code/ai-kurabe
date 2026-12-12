const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||process.argv[2]||'app.js','utf8');
function sec(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,'Missing source section '+a);return s.slice(i,j);}
const code=sec(app,'// ---------- MD保存','// ---------- エラーをコピー');
const results=[];
async function test(name,fn){try{await fn();results.push({name:name,passed:true});}catch(e){results.push({name:name,passed:false,error:String(e&&e.message||e)});}}
function tick(){return new Promise(function(r){setImmediate(r);});}
function mk(run,o){
  o=o||{};
  const handlers=[],dl=[],written=[],made=[],st={textContent:''},timers=[];
  function el(){const e={style:{},removed:false};e.setAttribute=function(){};e.select=function(){};e.setSelectionRange=function(){};e.focus=function(){};e.remove=function(){e.removed=true;};e.click=function(){dl.push(e.download);};return e;}
  const document={addEventListener:function(t,f){handlers.push(f);},createElement:function(){const e=el();made.push(e);return e;},body:{appendChild:function(){}},execCommand:function(){return o.exec===true;}};
  function Blob(p,x){this.parts=p;}
  const URL={createObjectURL:function(){return 'blob:x';},revokeObjectURL:function(){}};
  const navigator={clipboard:o.noClipboard?undefined:{writeText:function(t){written.push(t);return o.reject?Promise.reject(new Error('denied')):Promise.resolve();}}};
  const LABEL={openai:'OpenAI',anthropic:'Claude'};
  const turnsOf=function(it){return [it].concat(it.follow||[]);};
  const metaParts=function(u){return u.seconds!=null?u.seconds+'秒':'';};
  const f=new Function('document','navigator','Blob','URL','LABEL','turnsOf','metaParts','$','getRun','setTimeout',code.replace(/currentRun/g,'getRun()')+';return {mdxBuild:mdxBuild,mdxName:mdxName};')(document,navigator,Blob,URL,LABEL,turnsOf,metaParts,function(s){return s==='#status'?st:null;},function(){return run;},function(fn){timers.push(fn);});
  return {f:f,click:function(ev){handlers.forEach(function(h){h(ev);});},dl:dl,written:written,made:made,st:st,timers:timers};
}
function makeCard(){const c={boxes:[]};c.querySelector=function(){return c.boxes[0]||null;};c.appendChild=function(t){c.boxes.push(t);};return c;}
function makeRun(){return {at:new Date(2026,11,12,9,5).getTime(),prompt:'質問',items:[
  {provider:'openai',model:'gpt-x',text:'回答本文',seconds:3,follow:[{kind:'follow',prompt:'続き',text:'続きの回答'}]},
  {provider:'anthropic',model:'claude-y',text:''},
  {provider:'anthropic',model:'claude-e',error:'失敗'}]};}
function btn(cls,card){const b={textContent:cls==='.mdcp'?'MDコピー':'MD保存'};b.closest=function(s){return s===cls?b:(s==='article.card'?card:null);};return b;}
(async function(){
await test('The copy button puts the same Markdown as the saved file onto the clipboard, and says so',async function(){const run=makeRun(),m=mk(run);const card=makeCard();run.items[0].card=card;const b=btn('.mdcp',card);
  m.click({target:b});await tick();
  assert.equal(m.written.length,1);assert.equal(m.written[0],m.f.mdxBuild(run.items[0],run));
  assert.ok(m.written[0].includes('## 質問')&&m.written[0].includes('続きの回答'));
  assert.equal(b.textContent,'コピーしました');assert.ok(m.st.textContent.includes('Markdownをコピーしました'));
  assert.equal(m.dl.length,0);assert.equal(card.boxes.length,0);
  m.timers.forEach(function(f){f();});assert.equal(b.textContent,'MDコピー');});
await test('Without clipboard permission the old copy method is tried before giving up',async function(){const run=makeRun(),m=mk(run,{reject:true,exec:true});const card=makeCard();run.items[0].card=card;const b=btn('.mdcp',card);
  m.click({target:b});await tick();
  assert.equal(b.textContent,'コピーしました');assert.equal(card.boxes.length,0);assert.ok(m.made.some(function(e){return e.removed&&e.value===m.f.mdxBuild(run.items[0],run);}));});
await test('When copying is impossible the text is shown under the card to select by hand',async function(){const run=makeRun(),m=mk(run,{noClipboard:true,exec:false});const card=makeCard();run.items[0].card=card;const b=btn('.mdcp',card);
  m.click({target:b});await tick();
  assert.equal(card.boxes.length,1);assert.equal(card.boxes[0].value,m.f.mdxBuild(run.items[0],run));assert.equal(card.boxes[0].readOnly,true);
  assert.ok(b.textContent.includes('下の文章を選んで'));assert.ok(m.st.textContent.includes('コピーできませんでした'));
  m.click({target:b});await tick();assert.equal(card.boxes.length,1);});
await test('A card with nothing to copy, an unknown card and other clicks do nothing',async function(){const run=makeRun(),m=mk(run);const c1=makeCard(),c2=makeCard();run.items[1].card=c1;
  m.click({target:btn('.mdcp',c1)});await tick();
  assert.equal(m.written.length,0);assert.equal(m.st.textContent,'コピーできる回答がまだありません');
  m.click({target:btn('.mdcp',makeCard())});m.click({target:{closest:function(){return null;}}});m.click({});await tick();
  assert.equal(m.written.length,0);
  run.items[2].card=c2;m.click({target:btn('.mdcp',c2)});await tick();
  assert.equal(m.written.length,1);assert.ok(m.written[0].includes('> **エラー**: 失敗'));});
await test('The save button still downloads and does not copy, and the copy button does not download',async function(){const run=makeRun(),m=mk(run);const card=makeCard();run.items[0].card=card;
  m.click({target:btn('.mddl',card)});await tick();
  assert.equal(m.dl.length,1);assert.equal(m.written.length,0);
  m.click({target:btn('.mdcp',card)});await tick();
  assert.equal(m.dl.length,1);assert.equal(m.written.length,1);});
await test('Every answer card gets the copy button in its footer, next to the save button, handled by one delegated listener',function(){
  const a=app.indexOf('<button class="link mdcp" data-testid="button-mdcopy-${idx}">MDコピー</button>');
  const b=app.indexOf('<button class="link mddl" data-testid="button-md-${idx}">MD保存</button>');
  assert.ok(a>0&&b>a&&b-a<200);
  assert.equal(app.split("closest('.mdcp')").length-1,1);assert.ok(code.indexOf('onclick=')<0);});
await test('The copy listener is registered before the save listener',function(){assert.ok(code.indexOf("closest('.mdcp')")>0&&code.indexOf("closest('.mdcp')")<code.indexOf("closest('.mddl')"));});
console.log(JSON.stringify({suite:'md-copy',source:process.argv[3]||process.argv[2]||'app.js',total:results.length,passed:results.filter(function(x){return x.passed;}).length,failed:results.filter(function(x){return !x.passed;}).length,results:results},null,2));
if(results.some(function(x){return !x.passed;}))process.exitCode=1;
})().catch(function(e){console.error(e);process.exitCode=1;});
