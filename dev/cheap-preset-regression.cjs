const fs=require('node:fs'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.argv[3]||'app.js','utf8');
function section(a,b){const i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i,`Missing source section ${a}`);return app.slice(i,j);}
const PROV=['openai','anthropic','gemini','xai','deepseek','mistral'];
function mk(models){const state={models:Object.assign(Object.fromEntries(PROV.map(p=>[p,[]])),Object.fromEntries(Object.entries(models).map(([p,ids])=>[p,ids.map(id=>({id,name:id,chat:true}))])))};
  return new Function('state','$',section('const TIER_NAMES','function usd(')+section('const isStable','function presetKeys(')+';return presetPick;')(state,()=>({value:'',checked:false}));}
const XAI=['grok-4.7','grok-4.3','grok-4.20-multi-agent-0309','grok-4.20-0309-reasoning','grok-4.20-0309-non-reasoning','grok-build-0.1'];
const results=[];function test(name,fn){try{fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:String(e&&e.message||e)});}}
test('The cheapest set does not pick the multi-agent Grok model',()=>{assert.equal(mk({xai:XAI})('xai','cheap'),'grok-4.20-0309-non-reasoning');});
test('The order of the model list does not change the choice',()=>{assert.equal(mk({xai:[...XAI].reverse()})('xai','cheap'),'grok-4.20-0309-non-reasoning');});
test('Without the non-reasoning model the reasoning model is chosen, not multi-agent',()=>{assert.equal(mk({xai:XAI.filter(x=>!x.includes('non-reasoning'))})('xai','cheap'),'grok-4.20-0309-reasoning');});
test('A more expensive single model is preferred over multi-agent',()=>{assert.equal(mk({xai:['grok-4.7','grok-4.20-multi-agent-0309']})('xai','cheap'),'grok-4.7');});
test('Flagship and balance sets for Grok are unchanged',()=>{const f=mk({xai:XAI});assert.equal(f('xai','flagship'),'grok-4.7');assert.equal(f('xai','balance'),'grok-4.20-0309-reasoning');});
test('The cheapest choice for the other providers is unchanged',()=>{const f=mk({openai:['gpt-6-astra','gpt-6.1-sol','gpt-6.1-terra','gpt-6-luna','gpt-5-nano'],anthropic:['claude-fable-5-2','claude-opus-5-5','claude-sonnet-5-5','claude-haiku-5-5'],gemini:['gemini-4-carbon','gemini-4-hydrogen','gemini-3.5-flash-lite','gemini-2.5-flash-lite'],deepseek:['deepseek-flash','deepseek-v4-pro'],mistral:['mistral-large-2610','mistral-small-2603','ministral-3b-2512','codestral-2508']});
  assert.deepEqual(['openai','anthropic','gemini','deepseek','mistral'].map(p=>f(p,'cheap')),['gpt-5-nano','claude-haiku-5-5','gemini-2.5-flash-lite','deepseek-flash','ministral-3b-2512']);});
console.log(JSON.stringify({suite:'cheap-preset',total:results.length,passed:results.filter(x=>x.passed).length,failed:results.filter(x=>!x.passed).length,results},null,2));if(results.some(x=>!x.passed))process.exitCode=1;
