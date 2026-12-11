const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||'app.js','utf8');
function section(a,b){const i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return app.slice(i,j);}
const results=[];async function test(name,fn){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
const PROVIDERS=['openai','anthropic','gemini','xai','deepseek','mistral'];
const code=section('function defaultTopModel(','async function refreshModels(');
const mk=(flagship,balance,J,models)=>{const state={models:models||{openai:[{id:'x'}],anthropic:[{id:'y'}]}},selected=new Set();
  const f=new Function('state','PROVIDERS','presetKeys','matchPreset','selected','J','let jcfg=J;'+code+';return {followPresets,defaultTopModel,migrateTopDefault,get:()=>jcfg};')(state,PROVIDERS,k=>k==='flagship'?flagship:balance,()=>'',selected,J);return f;};
const FL=['openai:gpt-6-astra','anthropic:claude-fable-5-2','gemini:gemini-4-carbon'],BA=['openai:gpt-6.1-terra','anthropic:claude-sonnet-5-5'];
(async()=>{
await test('The default is the Anthropic flagship, and falls back to the first flagship when there is no Claude key',()=>{assert.equal(mk(FL,BA,{}).defaultTopModel(),'anthropic:claude-fable-5-2');assert.equal(mk(['openai:gpt-6-astra','gemini:g'],BA,{}).defaultTopModel(),'openai:gpt-6-astra');assert.equal(mk([],[],{}).defaultTopModel(),'');});
await test('Settings that still hold the old automatic defaults (or nothing) move to the new default once',()=>{const J={judges:[],analyst:'openai:gpt-6.1-terra',synth:'openai:gpt-6-astra'};const t=mk(FL,BA,J);t.followPresets();assert.equal(t.get().analyst,'anthropic:claude-fable-5-2');assert.equal(t.get().synth,'anthropic:claude-fable-5-2');assert.equal(t.get().topDefault,2);
  const K={judges:[]};const u=mk(FL,BA,K);u.followPresets();assert.equal(u.get().analyst,'anthropic:claude-fable-5-2');assert.equal(u.get().synth,'anthropic:claude-fable-5-2');});
await test('A model the user chose themselves is kept',()=>{const J={judges:[],analyst:'gemini:gemini-4-carbon',synth:'openai:gpt-6.1-sol'};const t=mk(FL,BA,J);t.followPresets();assert.equal(t.get().analyst,'gemini:gemini-4-carbon');assert.equal(t.get().synth,'openai:gpt-6.1-sol');assert.equal(t.get().topDefault,2);});
await test('After the one-time switch a later choice is not overwritten, and nothing happens before the model list is loaded',()=>{const J={judges:[],analyst:'openai:gpt-6.1-terra',synth:'',topDefault:2};const t=mk(FL,BA,J);t.followPresets();assert.equal(t.get().analyst,'openai:gpt-6.1-terra');assert.equal(t.get().synth,'');
  const K={judges:[],analyst:'',synth:''};const u=mk(FL,BA,K,{openai:[],anthropic:[]});u.followPresets();assert.equal(u.get().topDefault,undefined);assert.equal(u.get().analyst,'');});
await test('The analysis and synthesis panels use the new default when nothing valid is chosen',()=>{assert.match(app,/if \(!jcfg\.analyst \|\| !splitKey\(jcfg\.analyst\)\) jcfg\.analyst = defaultTopModel\(\);/);assert.match(app,/if \(!jcfg\.synth \|\| !splitKey\(jcfg\.synth\)\) jcfg\.synth = defaultTopModel\(\);/);assert.ok(!/jcfg\.analyst = presetKeys\('balance'\)/.test(app));});
console.log(JSON.stringify({suite:'top-default',source:process.argv[3]||'app.js',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
