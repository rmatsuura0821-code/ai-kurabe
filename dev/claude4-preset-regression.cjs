const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||process.argv[2]||'app.js','utf8');
function sec(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,'Missing source section '+a);return s.slice(i,j);}
const PROV=['openai','anthropic','gemini','xai','deepseek','mistral'];
function mk(models){
  const state={models:Object.assign(Object.fromEntries(PROV.map(function(p){return [p,[]];})),Object.fromEntries(Object.entries(models).map(function(e){return [e[0],e[1].map(function(id){return {id:id,name:id,chat:true};})];})))};
  return new Function('state','$','PROVIDERS',sec(app,'const TIER_NAMES','function usd(')+sec(app,'const isStable','function renderPresets(')+';return {presetKeys:presetKeys,claudeFourKeys:claudeFourKeys};')(state,function(){return {value:'',checked:false};},PROV);
}
const CL=['claude-fable-5-2','claude-mythos-5-2','claude-opus-5-5','claude-opus-5','claude-sonnet-5-5','claude-sonnet-5','claude-haiku-5-5','claude-opus-4-8','claude-sonnet-4-6','claude-haiku-4-5'];
const WANT=['anthropic:claude-fable-5-2','anthropic:claude-opus-5-5','anthropic:claude-sonnet-5-5','anthropic:claude-haiku-5-5'];
const results=[];
function test(name,fn){try{fn();results.push({name:name,passed:true});}catch(e){results.push({name:name,passed:false,error:String(e&&e.message||e)});}}
test('The set holds the newest model of each of the four Claude classes',function(){assert.deepEqual(mk({anthropic:CL}).presetKeys('claude4'),WANT);});
test('The order of the model list does not change the choice',function(){assert.deepEqual(mk({anthropic:CL.slice().reverse()}).presetKeys('claude4'),WANT);});
test('Other companies do not enter the set, and it is empty without Claude models',function(){
  assert.deepEqual(mk({openai:['gpt-6-astra','gpt-6.1-sol'],anthropic:CL,gemini:['gemini-4-carbon']}).presetKeys('claude4'),WANT);
  assert.deepEqual(mk({openai:['gpt-6-astra']}).presetKeys('claude4'),[]);});
test('A class without a model is skipped, and older generations fill in only when nothing newer exists',function(){
  assert.deepEqual(mk({anthropic:CL.filter(function(x){return !/haiku/.test(x);})}).presetKeys('claude4'),WANT.slice(0,3));
  assert.deepEqual(mk({anthropic:['claude-opus-4-8','claude-opus-4-1','claude-sonnet-4-6','claude-haiku-4-5']}).presetKeys('claude4'),['anthropic:claude-opus-4-8','anthropic:claude-sonnet-4-6','anthropic:claude-haiku-4-5']);});
test('Preview models are skipped when a stable model exists in the same class',function(){
  assert.deepEqual(mk({anthropic:CL.concat(['claude-opus-5-6-preview'])}).presetKeys('claude4'),WANT);});
test('The three existing sets are unchanged',function(){const f=mk({openai:['gpt-6-astra','gpt-6.1-sol','gpt-6.1-terra','gpt-6-luna'],anthropic:CL});
  assert.deepEqual(f.presetKeys('flagship'),['openai:gpt-6-astra','anthropic:claude-fable-5-2']);
  assert.deepEqual(f.presetKeys('balance').map(function(k){return k.split(':')[0];}),['openai','anthropic']);
  assert.equal(f.presetKeys('cheap').length,2);});
test('The new set has a description and a display name, and the buttons use one generic handler',function(){
  assert.ok(/claude4: 'Claude/.test(app.split('const PRESETS = {')[1].split('};')[0]));
  assert.ok(app.indexOf("claude4: 'Claude最新4モデル'")>0);
  assert.ok(app.indexOf("if (kind === 'claude4') return claudeFourKeys();")>0);
  assert.ok(app.indexOf("const keys = presetKeys(b.dataset.preset); if (!keys.length) return;")>0);});
console.log(JSON.stringify({suite:'claude4-preset',source:process.argv[3]||process.argv[2]||'app.js',total:results.length,passed:results.filter(function(x){return x.passed;}).length,failed:results.filter(function(x){return !x.passed;}).length,results:results},null,2));
if(results.some(function(x){return !x.passed;}))process.exitCode=1;
