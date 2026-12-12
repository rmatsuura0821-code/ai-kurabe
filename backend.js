// AIモデル くらべ — ブラウザだけで動く「サーバー」部分
// 以前はPythonのサーバーが担っていた処理（各社APIへの送信・バッチ・履歴・成績の集計）をブラウザの中で行う。
// 画面（app.js）からの fetch('/api/...') をここで受けて、同じ形の応答を返す。
// データは端末のブラウザ（IndexedDB）に保存し、設定すればGitHubの非公開リポジトリと同期する。
(() => {
'use strict';
const realFetch = window.fetch.bind(window);
const BASE = Object.assign({
  openai: 'https://api.openai.com', anthropic: 'https://api.anthropic.com', gemini: 'https://generativelanguage.googleapis.com',
  xai: 'https://api.x.ai', deepseek: 'https://api.deepseek.com', mistral: 'https://api.mistral.ai', github: 'https://api.github.com',
}, (() => { try { const raw = JSON.parse(localStorage.getItem('kurabe_bases') || '{}'), out = {}; for (const [k, v] of Object.entries(raw && typeof raw === 'object' ? raw : {})) { try { if (typeof v === 'string' && ['127.0.0.1', 'localhost'].includes(new URL(v).hostname)) out[k] = v; } catch {} } return out; } catch { return {}; } })());
const PROVIDERS = ['openai', 'anthropic', 'gemini', 'xai', 'deepseek', 'mistral'];
const PNAME = {openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', xai: 'Grok', deepseek: 'DeepSeek', mistral: 'Mistral'};
const HEARTBEAT = 10000;
const now = () => Date.now() / 1000;
const sleep = (ms, signal) => new Promise((res, rej) => {
  if (signal && signal.aborted) return rej(abortErr());
  const t = setTimeout(res, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(abortErr()); }, {once: true});
});
const abortErr = () => new DOMException('Aborted', 'AbortError');
const newId = () => {let id=Date.now()*1000+Math.floor(Math.random()*1000);while(RUNS.has(id)||BATCHES.has(id))id++;if(!Number.isSafeInteger(id)||id<=0)throw Error('履歴IDを安全に発行できません');return id;};
const clone = x => JSON.parse(JSON.stringify(x));
const isObj = x => x && typeof x === 'object' && !Array.isArray(x);

// ---------- 保存（IndexedDB） ----------
const IDB = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('ai-kurabe', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('runs', {keyPath: 'id'});
      d.createObjectStore('batches', {keyPath: 'id'});
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out; const q = fn(s);
      if (q) q.onsuccess = () => { out = q.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (s, k) => tx(s, 'readonly', st => st.get(k)),
    put: (s, v, k) => tx(s, 'readwrite', st => k === undefined ? st.put(v) : st.put(v, k)),
    del: (s, k) => tx(s, 'readwrite', st => st.delete(k)),
    all: s => tx(s, 'readonly', st => st.getAll()),
    keys: s => tx(s, 'readonly', st => st.getAllKeys()),
  };
})();

// メモリ上にも持っておく（集計を速くするため）
const KV = {}, RUNS = new Map(), BATCHES = new Map();
let readyP = null;
function ready() {
  return readyP || (readyP = (async () => {
    const ks = await IDB.keys('kv');
    for (const k of ks) KV[k] = await IDB.get('kv', k);
    for (const r of await IDB.all('runs')) if (isObj(r)) RUNS.set(r.id, r);
    for (const b of await IDB.all('batches')) if (isObj(b)) BATCHES.set(b.id, b);
  })());
}
function kvGet(k, d) { return KV[k] === undefined ? d : clone(KV[k]); }
async function kvSet(k,v){const next=clone(v);await IDB.put('kv',next,k);KV[k]=next;if(stateBus&&['keys','selected','options','judge','models_at'].includes(k))stateBus.postMessage(k);}

function validateKeys(k){if(!isObj(k)||Object.entries(k).some(([p,v])=>!PROVIDERS.includes(p)||typeof v!=='string'))throw Error('APIキーの形式が不正です');}
function validateSetting(f,v){
 if(f==='selected'&&(!Array.isArray(v)||v.some(k=>typeof k!=='string'||!PROVIDERS.includes(k.split(':')[0]))))throw Error('モデル選択の形式が不正です');
 if(f==='options'&&(!isObj(v)||Object.keys(v).some(k=>!['common',...PROVIDERS].includes(k)||!isObj(v[k])||Object.values(v[k]).some(x=>x!=null&&!['string','number','boolean'].includes(typeof x)))))throw Error('詳細設定の形式が不正です');
 if(f==='judge'&&(!isObj(v)||(v.judges!==undefined&&(!Array.isArray(v.judges)||v.judges.some(k=>typeof k!=='string'||!PROVIDERS.includes(k.split(':')[0]))))))throw Error('審査員設定の形式が不正です');
}
function validateRecord(r,batch=false){
 if(!isObj(r)||!Number.isSafeInteger(r.id)||r.id<=0)throw Error('履歴IDが不正です');if(r.deleted)return;
 if(batch){if(!PROVIDERS.includes(r.provider)||!Array.isArray(r.items))throw Error('バッチ履歴が不正です');}
 else if(typeof r.prompt!=='string'||!Array.isArray(r.results))throw Error('質問履歴が不正です');
 const visit=(x,d=0)=>{if(!x||typeof x!=='object')return;if(d>40)throw Error('保存データの階層が深すぎます');for(const[k,v]of Object.entries(x)){
 if(['__proto__','prototype','constructor'].includes(k))throw Error('許可されない項目です');
 if(k==='provider'&&!PROVIDERS.includes(v))throw Error('未対応の会社名です');
 if(['model','text','prompt','thoughts'].includes(k)&&v!=null&&typeof v!=='string')throw Error('文字列の形式が不正です');
 if(['at','_t','seconds','elapsed','rep','searches','in','out','disc'].includes(k)&&v!=null&&(typeof v!=='number'||!Number.isFinite(v)||v<0))throw Error('数値の形式が不正です');
 if(['follow','notes','sources','items','judges'].includes(k)&&!Array.isArray(v))throw Error('一覧の形式が不正です');visit(v,d+1);
 }};visit(r);
}
async function reloadDiskCache(){
 const ks=await IDB.keys('kv'),entries=await Promise.all(ks.map(async k=>[k,await IDB.get('kv',k)]));
 const runs=await IDB.all('runs'),jobs=await IDB.all('batches');for(const k of Object.keys(KV))delete KV[k];for(const[k,v]of entries)KV[k]=v;
 RUNS.clear();for(const r of runs)if(isObj(r))RUNS.set(r.id,r);BATCHES.clear();for(const job of jobs)if(isObj(job))BATCHES.set(job.id,job);
}
let stateQueue=Promise.resolve();
function stateOperation(fn){const task=async()=>{await ready();await reloadDiskCache();return fn();};if(navigator.locks)return navigator.locks.request('ai-kurabe-state-v1',task);const next=stateQueue.then(task,task);stateQueue=next.catch(()=>{});return next;}

// 同期の対象になる設定は、変更した時刻も残す
const SYNC_FIELDS = ['selected', 'options', 'judge'];
async function kvSetSynced(k, v) {
 validateSetting(k,v);
  if (JSON.stringify(KV[k]) === JSON.stringify(v)) return;   // 変わっていなければ時刻も更新しない
  await kvSet(k, v);
  const st = kvGet('stamps', {}); st[k] = Date.now(); await kvSet('stamps', st);
  Sync.soon();
}
async function putRun(r, local = true) {
 validateRecord(r);
  if (local) r._t = Date.now();
  const next=clone(r);await IDB.put('runs',next);RUNS.set(next.id,next);
  if (local) Sync.soon();
}
async function putBatch(b, local = true) {
 validateRecord(b,true);
  if (local) b._t = Date.now();
  const next=clone(b);await IDB.put('batches',next);BATCHES.set(next.id,next);
  if (local) Sync.soon();
}
const liveRuns = () => [...RUNS.values()].filter(r => !r.deleted);
// 壊れた記録（回答の一覧に空の値が混ざる等）が1件あっても、一覧や集計の全体を止めない
const okRows = r => Array.isArray(r && r.results) ? r.results.filter(isObj) : [];
const okJudge = J => isObj(J) && Array.isArray(J.answers) && J.answers.every(isObj) && Array.isArray(J.judges) && J.judges.every(j => isObj(j) && (j.scores == null || isObj(j.scores))) ? J : null;
const liveBatches=()=>[...BATCHES.values()].filter(b=>!b.deleted).map(clone);
const stateBus=typeof BroadcastChannel==='function'?new BroadcastChannel('ai-kurabe-state'):null;
if(stateBus)stateBus.onmessage=()=>window.dispatchEvent(new CustomEvent('kurabe-storage'));
const keys=()=>kvGet('keys',{});
const mask = k => k ? '…' + k.slice(-4) : '';

// ---------- 小さな道具 ----------
function num(v, int) {
  if (v == null || v === '') return null;
  if (int && typeof v === 'string' && !/^\s*[-+]?\d+\s*$/.test(v)) return null;
  const n = Number(v);
  if (!isFinite(n)) return null;
  return int ? Math.trunc(n) : n;
}
const domains = v => String(v || '').replace(/、/g, ',').split(',').map(d => d.trim().replace(/^https?:\/\//, '').replace(/^\/+|\/+$/g, '')).filter(Boolean);
function userLoc(o) {
  const loc = {type: 'approximate'};
  for (const k of ['country', 'city', 'region', 'timezone']) if (o['loc_' + k]) loc[k] = String(o['loc_' + k]).trim();
  if ((loc.country || '').toUpperCase() === 'JP' && !('timezone' in loc)) loc.timezone = 'Asia/Tokyo';
  return Object.keys(loc).length > 1 ? loc : null;
}
function walk(body, path) {
  const ks = path.split('.'); let cur = body;
  for (const k of ks.slice(0, -1)) { cur = cur == null ? null : cur[k]; if (cur == null) return [null, null]; }
  return [cur, ks[ks.length - 1]];
}
function hasPath(body, path) { try { const [c, k] = walk(body, path); return isObj(c) && k in c; } catch { return false; } }
function delPath(body, path) {
  const [c, k] = walk(body, path); if (c) delete c[k];
  const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : null;
  if (parent && hasPath(body, parent)) { const [pc, pk] = walk(body, parent); if (isObj(pc[pk]) && !Object.keys(pc[pk]).length) delete pc[pk]; }
}
const LADDERS = {
  'reasoning.effort': [['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
  'output_config.effort': [['low', 'medium', 'high', 'xhigh', 'max'], 'high'],
  'generationConfig.thinkingConfig.thinkingLevel': [['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'], 'HIGH'],
  'completion_args.reasoning_effort': [['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
};
const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function stepLadder(path, cur, msg) {
  const [lad, mid] = LADDERS[path];
  const m = (msg || '').toLowerCase();
  if (!lad.includes(cur) || !new RegExp('\\b' + reEsc(String(cur).toLowerCase()) + '\\b').test(m)) return null;
  const i = lad.indexOf(cur), j = lad.indexOf(mid);
  const listed = lad.filter(v => v !== cur && new RegExp('[\'"`]' + reEsc(v.toLowerCase()) + '[\'"`]').test(m));
  if (listed.length) {
    return listed.sort((a, b) => (Math.abs(lad.indexOf(a) - i) - Math.abs(lad.indexOf(b) - i)) || (Math.abs(lad.indexOf(a) - j) - Math.abs(lad.indexOf(b) - j)))[0];
  }
  if (i === j) return null;
  return lad[i + (i < j ? 1 : -1)];
}
function stripUnsupported(body, msg, table) {
  const m = (msg || '').toLowerCase();
  for (const [path, words, label] of table) {
    if (hasPath(body, path) && words.some(w => m.includes(w))) {
      if (path in LADDERS) {
        const [c, k] = walk(body, path);
        const nxt = stepLadder(path, c[k], msg);
        if (nxt) { const old = c[k]; c[k] = nxt; return `「${label}」の ${old} はこのモデルでは使えないため、${nxt} で実行しました`; }
      }
      delPath(body, path);
      return label;
    }
  }
  return null;
}
const skipNote = label => label.startsWith('「') && label.includes('で実行しました') ? label : `「${label}」はこのモデルでは使えないため、外して実行しました`;
function toolUnsupported(msg) {
  const m = (msg || '').toLowerCase();
  return ['tool', 'web_search', 'google_search', 'search', 'connector'].some(w => m.includes(w)) &&
    ['not supported', 'unsupported', 'not available', 'does not support', 'invalid', 'unknown', 'not enabled'].some(w => m.includes(w));
}
const asMsgs = p => Array.isArray(p) ? p.map(m => ({role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '')})) : [{role: 'user', content: p}];
function flatText(p) {
  if (!Array.isArray(p)) return p;
  if (p.length === 1) return String(p[0].content || '');
  const lines = ['これまでの会話:'];
  for (const m of p.slice(0, -1)) lines.push((m.role === 'assistant' ? '【あなたの回答】' : '【質問】') + '\n' + String(m.content || ''));
  lines.push('【今回の質問】\n' + String(p[p.length - 1].content || ''));
  return lines.join('\n\n');
}
function addSource(seen, out, url, title) { if (url && !seen.has(url)) { seen.add(url); out.push({url, title: title || url}); } }

// 応答本文を一度だけ読む（エラー文の解析用）
async function readJson(r) {
  if (r._json !== undefined) return r._json;
  let t = ''; try { t = await r.text(); } catch {}
  try { r._json = JSON.parse(t); } catch { r._json = null; }
  r._text = t;
  return r._json;
}
async function errMessage(r) {
  const j = await readJson(r);
  try {
    const e = isObj(j) ? j.error : null;
    if (isObj(e)) return e.message || e.type || `HTTP ${r.status}`;
    if (Array.isArray(j) && j.length && isObj(j[0])) return ((j[0].error || {}).message) || `HTTP ${r.status}`;
    if (typeof e === 'string' && e) return e;
    if (isObj(j)) {
      if (typeof j.message === 'string' && j.message) return j.message;
      const d = j.detail;
      if (typeof d === 'string' && d) return d;
      if (Array.isArray(d) && d.length) return d.map(x => isObj(x) ? x.msg : String(x)).join('; ').slice(0, 500);
    }
  } catch {}
  return `HTTP ${r.status}`;
}
async function errParam(r) {
  const j = await readJson(r);
  const e = isObj(j) ? j.error : null;
  return isObj(e) ? ' ' + String(e.param || '') : '';
}
async function* sse(r,usageNow){
 if(!r.body)throw Error('応答本文がありません');const rd=r.body.getReader(),dec=new TextDecoder();let buf='',finished=false,bad=false;
 const parse=line=>{if(!line.startsWith('data:'))return null;const data=line.slice(5).trim();if(!data)return null;if(data==='[DONE]'){finished=true;return null;}const ev=JSON.parse(data);
 if(['response.incomplete','response.failed'].includes(ev.type)||(ev.choices||[]).some(x=>['length','content_filter'].includes(x.finish_reason))||(ev.candidates||[]).some(x=>x.finishReason&&!['STOP','TOO_MANY_TOOL_CALLS','MALFORMED_FUNCTION_CALL','UNEXPECTED_TOOL_CALL'].includes(x.finishReason))||(ev.type==='message_delta'&&ev.delta&&ev.delta.stop_reason==='max_tokens')){bad=true;finished=true;return ev;}
 if(['message_stop','error','response.completed','conversation.response.done','conversation.response.error'].includes(ev.type)||(ev.candidates||[]).some(x=>x.finishReason)||(ev.choices||[]).some(x=>x.finish_reason))finished=true;return ev;};
 try{for(;;){const{value,done}=await rd.read();if(done){buf+=dec.decode();break;}buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\n'))>=0){const ev=parse(buf.slice(0,i).replace(/\r$/,''));buf=buf.slice(i+1);if(ev)yield ev;}}if(buf.trim()){const ev=parse(buf.trim());if(ev)yield ev;}if(bad)throw Object.assign(Error('生成が正常終了しませんでした。途中の回答です。'),{partial:true});if(!finished)throw Error('完了通知の前に通信が終了しました。途中の回答です。');}catch(e){if(usageNow&&e&&typeof e==='object'&&e.name!=='AbortError'){try{const u=usageNow();if(u)e.usage=u;}catch{}}throw e;}finally{try{rd.releaseLock();}catch{}}
}

// 通信の窓口（バッチではリクエストを組み立てるだけにするため、差し替えられるようにしておく）
const CAPTURED = Symbol('captured');
function httpClient(signal) {
  const send = (method, url, {headers = {}, json, form} = {}) => realFetch(url, {
    method, signal, cache: 'no-store',
    headers: json !== undefined ? {...headers, 'Content-Type': 'application/json'} : headers,
    body: json !== undefined ? JSON.stringify(json) : form,
  });
  return {stream: (url, o) => send('POST', url, o), post: (url, o) => send('POST', url, o), get: (url, o) => send('GET', url, o)};
}
function captureClient() {
  const c = {req: null};
  c.stream = c.post = async (url, {headers = {}, json} = {}) => { c.req = {url, headers, body: json}; throw CAPTURED; };
  c.get = async () => { throw CAPTURED; };
  return c;
}
const drop = r => { try { r.body && r.body.cancel(); } catch {} };

const LIMIT_NOTE = 'モデルの出力上限に達したため途中で終了しました';
const THINK_NOTE = '。考える段階で上限を使い切り、本文を書き始める前に止まりました';
const NO_SEARCH_NOTE = 'このモデルはWeb検索に対応していないため、検索なしで回答しました';
const CLAUDE_MAX = {};
const CLAUDE_TRY = 128000;

const OPENAI_OPTS = [
  ['temperature', ['temperature'], '温度'], ['top_p', ['top_p'], 'top_p'],
  ['reasoning.summary', ['summary'], '思考の要約'], ['reasoning.effort', ['effort'], '思考の深さ'], ['reasoning', ['reasoning'], '思考の設定'],
  ['text.verbosity', ['verbosity'], '回答の詳しさ'], ['service_tier', ['service_tier', 'service tier', 'flex', 'priority'], '処理の優先度'],
  ['max_tool_calls', ['max_tool_calls'], 'ツール呼び出しの上限'], ['max_output_tokens', ['max_output_tokens'], '最大出力トークン'],
  ['tools.0.search_context_size', ['search_context_size'], '検索の情報量'], ['tools.0.return_token_budget', ['return_token_budget'], '検索結果の量'],
  ['tools.0.user_location', ['user_location', 'location'], '検索の地域'], ['tools.0.filters', ['filters', 'allowed_domains'], '検索するサイトの限定'],
  ['instructions', ['instructions'], '共通の指示'],
];
const CLAUDE_OPTS = [
  ['temperature', ['temperature'], '温度'], ['top_p', ['top_p'], 'top_p'], ['top_k', ['top_k'], 'top_k'],
  ['thinking.display', ['display'], '思考の表示'], ['thinking.budget_tokens', ['budget_tokens'], '思考の予算'], ['thinking', ['thinking'], '思考モード'],
  ['output_config.effort', ['effort'], '努力レベル'], ['service_tier', ['service_tier', 'service tier'], '処理の優先度'],
  ['tools.0.max_uses', ['max_uses'], '検索回数の上限'], ['tools.0.user_location', ['user_location', 'location'], '検索の地域'],
  ['tools.0.allowed_domains', ['allowed_domains'], '検索するサイトの限定'], ['tools.0.blocked_domains', ['blocked_domains'], '検索から除外するサイト'],
  ['system', ['system'], '共通の指示'],
];
const GEMINI_OPTS = [
  ['generationConfig.thinkingConfig.thinkingLevel', ['thinking level', 'thinking_level', 'thinkinglevel'], '思考レベル'],
  ['generationConfig.thinkingConfig.thinkingBudget', ['thinking budget', 'thinking_budget', 'thinkingbudget', 'budget'], '思考の予算'],
  ['generationConfig.thinkingConfig.includeThoughts', ['include_thoughts', 'includethoughts', 'include thoughts'], '思考の表示'],
  ['generationConfig.thinkingConfig', ['thinking'], '思考の設定'],
  ['generationConfig.temperature', ['temperature'], '温度'], ['generationConfig.topP', ['top_p', 'topp'], 'top_p'],
  ['generationConfig.topK', ['top_k', 'topk'], 'top_k'], ['generationConfig.seed', ['seed'], 'シード'],
  ['generationConfig.maxOutputTokens', ['max_output_tokens', 'maxoutputtokens', 'output tokens'], '最大出力トークン'],
  ['systemInstruction', ['system_instruction', 'systeminstruction', 'system instruction'], '共通の指示'],
  ['service_tier', ['service_tier', 'servicetier', 'service tier', 'flex'], '処理の優先度（Flex）'],
];
const MISTRAL_OPTS = [
  ['completion_args.reasoning_effort', ['reasoning_effort', 'reasoning'], '思考の深さ'],
  ['completion_args.temperature', ['temperature'], '温度'], ['completion_args.top_p', ['top_p'], 'top_p'],
  ['completion_args.max_tokens', ['max_tokens'], '最大出力トークン'], ['instructions', ['instructions'], '共通の指示'],
];
const ANTH_H = key => ({'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true'});

// ---------- モデル一覧 ----------
const NON_CHAT = /(embed|tts|whisper|transcribe|audio|realtime|dall-e|image|imagen|veo|moderation|aqa|search|computer-use|davinci|babbage|codex|live|robotics|lyria|deep-research)/i;
function tierOf(mid) {
  const w = new Set(mid.toLowerCase().split(/[-_.:/@\s]+/));
  const any = a => a.some(x => w.has(x));
  if (any(['nano', 'lite', 'haiku', '8b', 'flash-lite'])) return '廉価';
  if (any(['mini', 'flash', 'small'])) return '中・廉価';
  if (any(['opus', 'pro', 'sonnet']) || /^(gpt-\d+(\.\d+)?|o\d+)(-\d{4}-\d{2}-\d{2})?$/i.test(mid)) return '上位';
  return '';
}
function natKey(id) { return id.split(/(\d+)/).map(x => /^\d+$/.test(x) ? Number(x) : x); }
function cmpNat(a, b) {
  const x = natKey(a), y = natKey(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (typeof x[i] === typeof y[i]) return x[i] < y[i] ? -1 : 1;
    return typeof x[i] === 'number' ? -1 : 1;
  }
  return x.length - y.length;
}
async function listModels(p, key) {
  const c = httpClient();
  let out = [];
  const fail = async r => { throw new Error(await errMessage(r)); };
  if (p === 'openai') {
    const r = await c.get(`${BASE.openai}/v1/models`, {headers: {Authorization: `Bearer ${key}`}}); if (r.status >= 400) await fail(r);
    out = ((await r.json()).data || []).filter(m => /^(gpt-|o\d|chatgpt-)/.test(m.id)).map(m => ({id: m.id, name: m.id, created: m.created || 0, chat: !NON_CHAT.test(m.id)}));
  } else if (p === 'anthropic') {
    const r = await c.get(`${BASE.anthropic}/v1/models?limit=1000`, {headers: ANTH_H(key)}); if (r.status >= 400) await fail(r);
    out = ((await r.json()).data || []).map(m => {
      const t = Date.parse((m.created_at || '').slice(0, 10));
      return {id: m.id, name: m.display_name || m.id, created: isNaN(t) ? 0 : t / 1000, chat: true};
    });
  } else if (['xai', 'deepseek', 'mistral'].includes(p)) {
    const url = {xai: `${BASE.xai}/v1/models`, deepseek: `${BASE.deepseek}/models`, mistral: `${BASE.mistral}/v1/models`}[p];
    const r = await c.get(url, {headers: {Authorization: `Bearer ${key}`}}); if (r.status >= 400) await fail(r);
    const seen = new Set();
    for (const m of (await r.json()).data || []) {
      const mid = m.id || '';
      if (!mid || seen.has(mid)) continue;
      seen.add(mid);
      let chat;
      if (p === 'xai') chat = mid.startsWith('grok') && !/(imagine|image|video|vision-only|tts|voice|embed)/i.test(mid);
      else if (p === 'mistral') {
        const cap = m.capabilities || {};
        chat = (cap.completion_chat === undefined ? true : !!cap.completion_chat) && !/(embed|ocr|moderation|voxtral|transcribe|tts|timestral|shieldstral)/i.test(mid) && !m.deprecation;
      } else chat = !NON_CHAT.test(mid);
      out.push({id: mid, name: p === 'mistral' && m.name && m.name !== mid ? m.name : mid, created: m.created || 0, chat});
    }
  } else {
    const r = await c.get(`${BASE.gemini}/v1beta/models?pageSize=1000`, {headers: {'x-goog-api-key': key}}); if (r.status >= 400) await fail(r);
    for (const m of (await r.json()).models || []) {
      if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
      const mid = m.name.replace(/^models\//, '');
      out.push({id: mid, name: m.displayName || mid, created: 0, chat: mid.startsWith('gemini') && !NON_CHAT.test(mid)});
    }
  }
  for (const m of out) m.tier = tierOf(m.id);
  out.sort((a, b) => (b.created - a.created) || cmpNat(b.id, a.id));
  return out;
}
let refreshing = null;
const MODELS_REFRESH_H = 6;
function refreshModels() {
  return refreshing || (refreshing = (async () => {
    // 各社への問い合わせの間は保存用のロックを握らない。記録の読み書きのときだけロックを取る
    const [k, old] = await stateOperation(() => [keys(), kvGet('models', {})]);
    const models = {}, notes = {};
    await Promise.all(PROVIDERS.map(async p => {
      if (!k[p]) { models[p] = []; notes[p] = 'キー未登録'; return; }
      try { models[p] = await listModels(p, k[p]); notes[p] = ''; }
      catch (e) { models[p] = old[p] || []; notes[p] = `取得失敗: ${e.message}` + (models[p].length ? '（前回の一覧を表示中）' : ''); }
    }));
    const at = Math.floor(now());
    await stateOperation(async () => { await kvSet('models', models); await kvSet('notes', notes); await kvSet('models_at', at); });
    window.dispatchEvent(new CustomEvent('kurabe-models'));
    return {models, notes, models_at: at};
  })().finally(() => { refreshing = null; }));
}
function maybeRefreshModels() {
  if (Object.values(keys()).some(Boolean) && now() - kvGet('models_at', 0) > MODELS_REFRESH_H * 3600) refreshModels().catch(() => {});
}

// ---------- 各社への送信（イベントを順に返す） ----------
function openaiText(resp) {
  let s = '';
  for (const item of resp.output || []) if (item.type === 'message') for (const part of item.content || []) if (part.type === 'output_text') s += part.text || '';
  return s;
}
function openaiCancel(key, rid) {
  realFetch(`${BASE.openai}/v1/responses/${rid}/cancel`, {method: 'POST', headers: {Authorization: `Bearer ${key}`}}).catch(() => {});
}
async function* streamOpenAI(c, key, model, prompt, search = true, o = {}, deep = false, signal = null, base = null, flavor = 'openai', bg = false) {
  o = o || {};
  base = base || BASE.openai;
  const rpath = flavor === 'deepseek' ? `${base}/responses` : `${base}/v1/responses`;
  const cpath = flavor === 'deepseek' ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  deep = deep && flavor === 'openai';
  const useBg = deep || (bg && flavor === 'openai');   // バックグラウンド実行（ディープリサーチ、または「閉じても続ける」）
  const headers = {Authorization: `Bearer ${key}`};
  const body = {model, input: Array.isArray(prompt) ? asMsgs(prompt) : prompt, stream: true};
  if (useBg) { body.background = true; body.store = true; }
  if (o.system) body.instructions = o.system;
  if (num(o.maxOut, true)) body.max_output_tokens = num(o.maxOut, true);
  if (num(o.temperature) != null) body.temperature = num(o.temperature);
  if (num(o.top_p) != null) body.top_p = num(o.top_p);
  const reasoning = {};
  if (o.effort) reasoning.effort = o.effort;
  if (o.summary) reasoning.summary = o.summary;
  if (Object.keys(reasoning).length) body.reasoning = reasoning;
  if (o.verbosity) body.text = {verbosity: o.verbosity};
  if (o.tier) body.service_tier = o.tier;
  if (num(o.maxTools, true)) body.max_tool_calls = num(o.maxTools, true);
  if (search) {
    let tool = {type: 'web_search'};
    if (flavor === 'deepseek' && !model.includes('pro')) tool = {type: 'deepseek_web_search'};
    if (o.ctx) tool.search_context_size = o.ctx;
    if (o.retBudget) tool.return_token_budget = o.retBudget;
    if (userLoc(o)) tool.user_location = userLoc(o);
    if (domains(o.domains).length) tool.filters = {allowed_domains: domains(o.domains).slice(0, 100)};
    body.tools = [tool];
    if (flavor === 'xai' && o.xsearch) body.tools.push({type: 'x_search'});
  }
  let searches = 0; const seen = new Set(), sources = [];
  let firstErr = null;
  const st = {rid: null, emitted: '', finished: false};
  const finish = (resp, t) => {
    const out = [];
    for (const item of resp.output || []) for (const part of item.content || []) for (const a of part.annotations || []) if (a.type === 'url_citation') addSource(seen, sources, a.url, a.title);
    for (const ci of resp.citations || []) { if (typeof ci === 'string') addSource(seen, sources, ci, null); else if (isObj(ci)) addSource(seen, sources, ci.url, ci.title); }
    const u = resp.usage || {};
    out.push({usage: {in: u.input_tokens, out: u.output_tokens}});
    const stu = u.server_tool_use || {};
    const ns = stu.tool_search || stu.web_search_calls;
    if (ns && !searches) out.push({searches: ns});
    if (t === 'response.incomplete' || resp.status === 'incomplete') {
      const reason = (resp.incomplete_details || {}).reason;
      out.push({note: reason === 'max_output_tokens' ? LIMIT_NOTE : `途中で終了: ${reason}`});
    }
    st.finished = true;
    return out;
  };
  try {
    for (let attempt = 0; attempt < 12; attempt++) {
      const r = await c.stream(rpath, {headers, json: body});
      if (r.status >= 400) {
        const msg = await errMessage(r);
        const label = stripUnsupported(body, msg + await errParam(r), OPENAI_OPTS);
        if (label) { yield {note: skipNote(label)}; continue; }
        if (body.tools && toolUnsupported(msg)) { delete body.tools; yield {note: NO_SEARCH_NOTE}; continue; }
        if (useBg && msg.toLowerCase().includes('background') && body.background) { delete body.background; yield {note: 'バックグラウンド実行に対応していないため、通常の実行に切り替えました'}; continue; }
        firstErr = msg;
        break;
      }
      try {
        for await (const ev of sse(r)) {
          const t = ev.type || '';
          if (['response.created', 'response.queued', 'response.in_progress'].includes(t)) {
            st.rid = (ev.response || {}).id || st.rid;
            // 画面を閉じても結果を取りに行けるよう、IDを先に画面へ知らせる（履歴に保存される）
            if (bg && !deep && st.rid && body.background && !st.announced) { st.announced = true; yield {bg: st.rid}; }
          }
          else if (t === 'response.output_text.delta') { st.emitted += ev.delta || ''; yield {t: ev.delta || ''}; }
          else if (t === 'response.reasoning_summary_text.delta') yield {th: ev.delta || ''};
          else if (t === 'response.reasoning_summary_part.added') yield {th: '\n\n'};
          else if (t === 'response.reasoning_text.delta' && flavor !== 'openai') yield {th: ev.delta || ''};
          else if (t.startsWith('response.reasoning')) yield {phase: 'thinking'};
          else if (t === 'response.web_search_call.searching' || (t === 'response.output_item.added' && (ev.item || {}).type === 'web_search_call')) {
            if (t === 'response.output_item.added') { searches += 1; yield {searches}; }
            yield {phase: 'searching'};
          } else if (t === 'response.output_text.annotation.added') {
            const a = ev.annotation || {};
            if (a.type === 'url_citation') addSource(seen, sources, a.url, a.title);
          } else if (t === 'response.completed' || t === 'response.incomplete') { for (const x of finish(ev.response || {}, t)) yield x; }
          else if (t === 'error' || t === 'response.failed') {
            st.finished = true;
            const msg = ev.message || (((ev.response || {}).error) || {}).message;
            yield {error: msg || 'エラー'};
          }
        }
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        if (!(useBg && st.rid)) throw e;
      }
      if (useBg && st.rid && !st.finished) {
        yield {note: '接続が途中で切れたため、バックグラウンドの結果を取得しました'};
        let resp = {};
        for (let i = 0; i < 1440; i++) {
          try {
            const pr = await c.get(`${BASE.openai}/v1/responses/${st.rid}`, {headers});
            resp = pr.status < 400 ? await pr.json() : {};
          } catch (e) { if (e && e.name === 'AbortError') throw e; resp = {}; }
          if (!['queued', 'in_progress', undefined, null].includes(resp.status)) break;
          yield {phase: 'thinking'};
          await sleep(5000, signal);
        }
        const full = openaiText(resp);
        const rest = full.startsWith(st.emitted) ? full.slice(st.emitted.length) : (st.emitted ? '\n\n' : '') + full;
        if (rest) { st.emitted += rest; yield {t: rest}; }
        if (['failed', 'cancelled'].includes(resp.status)) { st.finished = true; yield {error: ((resp.error || {}).message) || `${deep ? '調査' : '実行'}が${resp.status}になりました`}; }
        else for (const x of finish(resp, '')) yield x;
      }
      if (sources.length) yield {sources};
      return;
    }
  } catch (e) {
    if (useBg && st.rid && !st.finished) openaiCancel(key, st.rid);
    throw e;
  }
  // 古いモデル向け: Chat Completions（Web検索なし）
  const cbody = {model, messages: (o.system ? [{role: 'system', content: o.system}] : []).concat(asMsgs(prompt)), stream: true, stream_options: {include_usage: true}};
  if (num(o.temperature) != null) cbody.temperature = num(o.temperature);
  if (num(o.maxOut, true)) cbody.max_completion_tokens = num(o.maxOut, true);
  const r = await c.stream(cpath, {headers, json: cbody});
  if (r.status >= 400) { yield {error: firstErr || await errMessage(r)}; return; }
  if (search) yield {note: NO_SEARCH_NOTE};
  for await (const ev of sse(r)) {
    for (const ch of ev.choices || []) {
      const d = (ch.delta || {}).content, rc = (ch.delta || {}).reasoning_content;
      if (rc) yield {th: rc};
      if (d) yield {t: d};
    }
    if (ev.usage) yield {usage: {in: ev.usage.prompt_tokens, out: ev.usage.completion_tokens}};
  }
}

function maxFromError(msg) {
  const m = /max_tokens:\s*\d+\s*>\s*(\d+)/.exec(msg || '') || /maximum[^\d]{0,40}(\d{4,})/.exec(msg || '');
  return m ? parseInt(m[1], 10) : null;
}
async function* streamAnthropic(c, key, model, prompt, search = true, o = {}, deep = false) {
  o = o || {};
  const headers = ANTH_H(key);
  const base = {};
  if (o.system) base.system = o.system;
  if (num(o.temperature) != null) base.temperature = num(o.temperature);
  if (num(o.top_p) != null) base.top_p = num(o.top_p);
  if (num(o.top_k, true) != null) base.top_k = num(o.top_k, true);
  const th = o.thinking;
  if (th === 'adaptive') base.thinking = {type: 'adaptive'};
  else if (th === 'enabled') base.thinking = {type: 'enabled', budget_tokens: Math.max(1024, num(o.budget, true) || 10000)};
  else if (th === 'disabled') base.thinking = {type: 'disabled'};
  if (o.display && (th === 'adaptive' || th === 'enabled')) base.thinking.display = o.display;
  if (o.effort) base.output_config = {effort: o.effort};
  if (o.tier) base.service_tier = o.tier;
  if (search) {
    const tool = {type: 'web_search_20250305', name: 'web_search'};
    if (num(o.maxUses, true)) tool.max_uses = num(o.maxUses, true);
    if (userLoc(o)) tool.user_location = userLoc(o);
    if (domains(o.domains).length) tool.allowed_domains = domains(o.domains);
    else if (domains(o.blocked).length) tool.blocked_domains = domains(o.blocked);
    base.tools = [tool];
    if (deep) base.tools.push({type: 'web_fetch_20250910', name: 'web_fetch', citations: {enabled: true}});
  }
  let userMax = num(o.maxOut, true);
  const orig = asMsgs(prompt);
  let messages = orig, acc = [];
  const usage = {in: 0, out: 0};
  let searches = 0; const seen = new Set(), sources = [];
  let gotText = false, thought = false;
  for (let turn = 0; turn < 30; turn++) {
    const limit = userMax || CLAUDE_MAX[model] || CLAUDE_TRY;
    const body = {model, max_tokens: limit, stream: true, messages, ...base};
    const blocks = {}, partial = {}; let stop = null;
    const r = await c.stream(`${BASE.anthropic}/v1/messages`, {headers, json: body});
    if (r.status >= 400) {
      const msg = await errMessage(r);
      const mx = maxFromError(msg);
      if (msg.includes('max_tokens') && !msg.includes('budget')) {
        if (mx && mx < limit) {
          if (userMax) { userMax = mx; yield {note: `最大出力トークンをこのモデルの上限（${mx}）に合わせました`}; }
          else CLAUDE_MAX[model] = mx;
          continue;
        }
        if (limit > 8192) {
          const nxt = ({128000: 64000, 64000: 32000})[limit] || 8192;
          if (userMax) userMax = nxt; else CLAUDE_MAX[model] = nxt;
          continue;
        }
      }
      const label = stripUnsupported(base, msg + await errParam(r), CLAUDE_OPTS);
      if (label) { yield {note: skipNote(label)}; continue; }
      const tools = base.tools || [];
      if (tools.length > 1 && (msg.toLowerCase().includes('web_fetch') || msg.toLowerCase().includes('fetch'))) {
        base.tools = tools.filter(x => x.name !== 'web_fetch');
        yield {note: 'ページ本文の読み取り（web fetch）はこのモデルでは使えないため、検索だけで調査しました'};
        continue;
      }
      if (base.tools && toolUnsupported(msg)) { delete base.tools; yield {note: NO_SEARCH_NOTE}; continue; }
      yield {error: msg};
      return;
    }
    for await (const ev of sse(r, () => usage)) {
      const t = ev.type;
      if (t === 'message_start') usage.in += (((ev.message || {}).usage || {}).input_tokens) || 0;
      else if (t === 'content_block_start') {
        const i = ev.index, cb = {...(ev.content_block || {})};
        blocks[i] = cb;
        const bt = cb.type;
        if (bt === 'thinking' || bt === 'redacted_thinking') {
          if (!thought) { thought = true; yield {phase: 'thinking'}; }
          else if (bt === 'thinking') yield {th: '\n\n'};
        } else if (bt === 'server_tool_use') {
          yield {phase: 'searching'};
          if (cb.name !== 'web_fetch') { searches += 1; yield {searches}; }
        } else if (bt === 'web_fetch_tool_result') {
          const fc = cb.content || {};
          addSource(seen, sources, fc.url, ((fc.content || {}).title));
        }
      } else if (t === 'content_block_delta') {
        const i = ev.index, d = ev.delta || {};
        const cb = blocks[i] || (blocks[i] = {type: 'text', text: ''});
        const dt = d.type;
        if (dt === 'text_delta') { gotText = true; cb.text = (cb.text || '') + (d.text || ''); yield {t: d.text || ''}; }
        else if (dt === 'thinking_delta') { cb.thinking = (cb.thinking || '') + (d.thinking || ''); if (d.thinking) yield {th: d.thinking}; }
        else if (dt === 'signature_delta') cb.signature = d.signature || '';
        else if (dt === 'input_json_delta') partial[i] = (partial[i] || '') + (d.partial_json || '');
        else if (dt === 'citations_delta') {
          const cit = d.citation || {};
          (cb.citations || (cb.citations = [])).push(cit);
          addSource(seen, sources, cit.url, cit.title);
        }
      } else if (t === 'content_block_stop') {
        const i = ev.index;
        if (i in partial) { try { blocks[i].input = JSON.parse(partial[i] || '{}'); } catch {} }
      } else if (t === 'message_delta') {
        usage.out += ((ev.usage || {}).output_tokens) || 0;
        stop = (ev.delta || {}).stop_reason || stop;
        if (stop === 'max_tokens') yield {note: LIMIT_NOTE + (gotText ? '' : THINK_NOTE)};
      } else if (t === 'error') yield {error: (ev.error || {}).message || 'エラー'};
    }
    if (stop === 'pause_turn') {
      const content = Object.keys(blocks).map(Number).sort((a, b) => a - b).map(k => blocks[k]);
      acc = acc.concat(content);
      messages = [...orig, {role: 'assistant', content: acc}];
      continue;
    }
    break;
  }
  if (sources.length) yield {sources};
  yield {usage};
}

const GEMINI_CONTINUE = '検索の上限に達しました。これ以上は検索せず、ここまでに集めた情報だけを使って、途中から続きを最後まで書き上げてください。前の文章は繰り返さないでください。';
const GEMINI_TOOL_HINT = '【ツールの使い方】Web検索は組み込みの検索ツールとして呼び出してください。「google:search{...}」のような検索の呼び出しを文章として書かないでください。検索が終わったら、日本語の本文で最後まで回答してください。';
const BAD_CALL_RE = /^\s*(google[:_.]?search|call:|default_api|print\(default_api|tool_code)[\s\S]*?(\}|\))\s*/i;
const GEMINI_FEWER = n => `【検索回数】Web検索は合計${n}回程度までにまとめ、1回の検索に複数の観点を含めてください。上限に近づいたら検索をやめ、集めた情報で必ず最後まで回答を書き上げてください。`;

async function* streamGemini(c, key, model, prompt, search = true, o = {}) {
  o = o || {};
  const url = `${BASE.gemini}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const body = {contents: asMsgs(prompt).map(m => ({role: m.role === 'assistant' ? 'model' : 'user', parts: [{text: m.content}]}))};
  if (o.system) body.systemInstruction = {parts: [{text: o.system}]};
  const gc = {};
  if (num(o.maxOut, true)) gc.maxOutputTokens = num(o.maxOut, true);
  if (num(o.temperature) != null) gc.temperature = num(o.temperature);
  if (num(o.top_p) != null) gc.topP = num(o.top_p);
  if (num(o.top_k, true) != null) gc.topK = num(o.top_k, true);
  if (num(o.seed, true) != null) gc.seed = num(o.seed, true);
  const tc = {};
  const oldGen = model.startsWith('gemini-2') || model.startsWith('gemini-1');
  if (o.level && !(oldGen && num(o.budget, true) != null)) { if (!oldGen) tc.thinkingLevel = o.level; }
  if (num(o.budget, true) != null && (oldGen || !o.level)) tc.thinkingBudget = num(o.budget, true);
  if (o.include) tc.includeThoughts = true;
  if (Object.keys(tc).length) gc.thinkingConfig = tc;
  if (Object.keys(gc).length) body.generationConfig = gc;
  const tools = [];
  if (search) tools.push({google_search: {}});
  if (o.urlContext) tools.push({url_context: {}});
  if (o.codeExec) tools.push({code_execution: {}});
  if (tools.length) body.tools = tools;
  if (o.tier) body.service_tier = o.tier;
  let usage = null, gotText = false, thought = false;
  let queries = new Set(), seen = new Set(), sources = [];
  let retries = 0, badCalls = 0, sent = '';
  for (let attempt = 0; attempt < 12; attempt++) {
    let tooMany = false, malformed = false, attText = '';
    const sentBefore = sent;
    let attUsage = null;
    const r = await c.stream(url, {headers: {'x-goog-api-key': key}, json: body});
    if (r.status >= 400) {
      const msg = await errMessage(r);
      const label = stripUnsupported(body, msg + await errParam(r), GEMINI_OPTS);
      if (label) {
        if (isObj(body.generationConfig) && !Object.keys(body.generationConfig).length) delete body.generationConfig;
        yield {note: skipNote(label)}; continue;
      }
      if (body.tools && toolUnsupported(msg)) {
        delete body.tools;
        yield {note: search ? NO_SEARCH_NOTE : 'ツール（URL読み取り・コード実行）はこのモデルでは使えないため、外して実行しました'};
        continue;
      }
      yield {error: msg};
      return;
    }
    for await (const ev of sse(r, () => { const u = attUsage ? {in: ((usage || {}).in || 0) + attUsage.in, out: ((usage || {}).out || 0) + attUsage.out} : usage; return u && body.service_tier === 'flex' ? {...u, disc: 0.5} : u; })) {
      for (const cand of ev.candidates || []) {
        for (const part of ((cand.content || {}).parts) || []) {
          if (part.thought) {
            if (!thought) { thought = true; yield {phase: 'thinking'}; }
            if (part.text) yield {th: part.text};
          } else if (part.executableCode) {
            const ec = part.executableCode;
            yield {t: `\n\n\`\`\`${(ec.language || 'python').toLowerCase()}\n${ec.code || ''}\n\`\`\`\n`};
          } else if (part.codeExecutionResult) {
            yield {t: `\n\`\`\`text\n${part.codeExecutionResult.output || ''}\n\`\`\`\n\n`};
          } else if (part.text) {
            gotText = true; attText += part.text; sent += part.text;
            yield {t: part.text};
          }
        }
        const gm = cand.groundingMetadata || {};
        const newQ = (gm.webSearchQueries || []).filter(q => q && !queries.has(q));
        if (newQ.length) { newQ.forEach(q => queries.add(q)); yield {searches: queries.size}; }
        for (const ch of gm.groundingChunks || []) { const w = ch.web || {}; addSource(seen, sources, w.uri, w.title); }
        const fr = cand.finishReason;
        if (fr === 'TOO_MANY_TOOL_CALLS') tooMany = true;
        else if (fr === 'MALFORMED_FUNCTION_CALL' || fr === 'UNEXPECTED_TOOL_CALL') malformed = true;
        else if (fr === 'MAX_TOKENS') yield {note: LIMIT_NOTE + (gotText ? '' : THINK_NOTE)};
        else if (fr && fr !== 'STOP') yield {note: `終了理由: ${fr}`};
      }
      if (ev.usageMetadata) {
        const um = ev.usageMetadata;
        attUsage = {in: um.promptTokenCount || 0, out: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0)};
      }
    }
    if (attUsage) usage = {in: ((usage || {}).in || 0) + attUsage.in, out: ((usage || {}).out || 0) + attUsage.out};
    if (!malformed && BAD_CALL_RE.test(attText.trim()) && attText.trim().length < 600) malformed = true;
    if (malformed) {
      const real = attText.replace(BAD_CALL_RE, '').trim();
      if (real.length >= 300) {
        sent = sentBefore + real;
        yield {replace: sent};
        body.contents.push({role: 'model', parts: [{text: real}]}, {role: 'user', parts: [{text: GEMINI_CONTINUE}]});
        delete body.tools;
        yield {note: 'Geminiの検索呼び出しが途中で失敗したため、ここまでの情報で続きを書かせました'};
        continue;
      }
      sent = sentBefore;
      yield {replace: sent};
      badCalls += 1;
      if (badCalls === 1) {
        const tcc = (body.generationConfig || {}).thinkingConfig || {};
        if (tcc.thinkingLevel === 'MINIMAL' || tcc.thinkingLevel === 'LOW') {
          tcc.thinkingLevel = 'MEDIUM';
          yield {note: 'Geminiの検索呼び出しが失敗したため、思考レベルを MEDIUM に上げて再実行しました'};
        } else yield {note: 'Geminiの検索呼び出しが失敗したため、再実行しました'};
        const sp = (body.systemInstruction || {}).parts || [];
        body.systemInstruction = {parts: sp.concat([{text: GEMINI_TOOL_HINT}])};
        queries = new Set(); seen = new Set(); sources = [];
        yield {phase: 'searching'};
        continue;
      }
      if (badCalls === 2 && body.tools) {
        delete body.tools;
        yield {note: '検索の呼び出しが繰り返し失敗したため、検索なしで回答させました'};
        continue;
      }
      yield {note: '終了理由: MALFORMED_FUNCTION_CALL（検索の呼び出しの失敗）'};
      break;
    }
    if (tooMany && retries < 3) {
      retries += 1;
      if (attText.trim()) {
        body.contents.push({role: 'model', parts: [{text: attText}]}, {role: 'user', parts: [{text: GEMINI_CONTINUE}]});
        delete body.tools;
        yield {note: 'Geminiが検索の連続回数の上限に達したため、ここまでの情報で続きを書かせました'};
      } else if (retries < 3) {
        const limit = retries === 1 ? 20 : 8;
        const sp = (body.systemInstruction || {}).parts || [];
        body.systemInstruction = {parts: sp.filter(p => p.text && !p.text.startsWith('【検索回数】')).concat([{text: GEMINI_FEWER(limit)}])};
        queries = new Set(); seen = new Set(); sources = [];
        yield {note: `Geminiが検索の連続回数の上限に達して回答を書けなかったため、検索を${limit}回程度に抑えるよう指示して再実行しました`};
        yield {phase: 'searching'};
      } else {
        delete body.tools;
        yield {note: '検索の上限に繰り返し達したため、検索なしで回答させました'};
      }
      continue;
    }
    if (tooMany) yield {note: '終了理由: TOO_MANY_TOOL_CALLS（検索の連続回数の上限）'};
    break;
  }
  if (sources.length) yield {sources};
  if (usage) {
    if (body.service_tier === 'flex') usage = {...usage, disc: 0.5};
    yield {usage};
  }
}

// ---------- ディープリサーチ ----------
const DEEP_SYSTEM = 'これはディープリサーチ（徹底調査）です。答える前に調査の計画を立て、観点を変えながらWeb検索を何度も繰り返して情報を集め、' +
  '必要なら元のページを開いて中身を確かめてください。複数の信頼できる情報源で事実を照合し、食い違いや不確かな点は明記してください。' +
  '最後に、見出しや表を使った詳しいレポートにまとめ、重要な主張には出典（URL）を示してください。';
const GEMINI_AGENTS = ['deep-research-preview-04-2026', 'deep-research-max-preview-04-2026'];
const CLAUDE_DEEP_NOTE = 'ClaudeのAPIにはディープリサーチ機能がないため、最大の努力レベル＋思考＋検索回数無制限＋ページ本文の読み取りで代用しました';
function deepOptions(p, o) {
  o = {...(o || {})};
  o.system = DEEP_SYSTEM + (o.system ? '\n\n' + o.system : '');
  delete o.maxTools; delete o.maxUses;
  if (p === 'openai') {
    if (o.effort !== 'max') o.effort = 'xhigh';
    if (!('summary' in o)) o.summary = 'auto';
    o.ctx = 'high'; o.retBudget = 'unlimited';
    if (o.verbosity === 'low') delete o.verbosity;
  } else if (p === 'anthropic') { o.thinking = 'adaptive'; o.effort = 'max'; delete o.budget; }
  else if (p === 'xai' || p === 'deepseek') o.effort = 'high';
  else if (p === 'mistral') { o.effort = 'max'; o.premium = true; }
  return o;
}
function texts(x) {
  if (typeof x === 'string') return [x];
  let out = [];
  if (isObj(x)) {
    if (typeof x.text === 'string') out.push(x.text);
    for (const k of ['content', 'summary', 'parts']) if (k in x) out = out.concat(texts(x[k]));
  } else if (Array.isArray(x)) for (const y of x) out = out.concat(texts(y));
  return out;
}
function urls(x, seen, sources) {
  if (isObj(x)) {
    if (x.type === 'url_citation' || ('url' in x && 'title' in x)) addSource(seen, sources, x.url, x.title);
    for (const v of Object.values(x)) if (v && typeof v === 'object') urls(v, seen, sources);
  } else if (Array.isArray(x)) for (const y of x) urls(y, seen, sources);
}
async function* streamGeminiDeep(c, key, agent, prompt, o = {}, signal = null) {
  o = o || {};
  agent = GEMINI_AGENTS.includes(agent) ? agent : GEMINI_AGENTS[0];
  const headers = {'x-goog-api-key': key};
  prompt = flatText(prompt);
  const textIn = o.system ? o.system + '\n\n' + prompt : prompt;
  const body = {input: textIn, agent, background: true, store: true, agent_config: {type: 'deep-research', thinking_summaries: 'auto', visualization: 'off'}};
  let iid = null, done = false;
  try {
    for (let a = 0; a < 3; a++) {
      const r = await c.post(`${BASE.gemini}/v1beta/interactions`, {headers, json: body});
      if (r.status >= 400) {
        const msg = await errMessage(r);
        if (msg.toLowerCase().includes('visualization') && 'visualization' in body.agent_config) { delete body.agent_config.visualization; continue; }
        if (msg.toLowerCase().includes('thinking_summaries') && 'thinking_summaries' in body.agent_config) { delete body.agent_config.thinking_summaries; continue; }
        yield {error: msg}; return;
      }
      iid = ((await r.json()) || {}).id;
      break;
    }
    if (!iid) { yield {error: '調査を開始できませんでした'}; return; }
    yield {phase: 'searching'};
    let nTh = 0, nSearch = 0, it = {}, fails = 0;
    for (let i = 0; i < 500; i++) {
      await sleep(10000, signal);
      try {
        const pr = await c.get(`${BASE.gemini}/v1beta/interactions/${iid}`, {headers});
        if (pr.status >= 400) { fails += 1; if (fails >= 6) { yield {error: await errMessage(pr)}; return; } continue; }
        it = (await pr.json()) || {}; fails = 0;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        fails += 1; if (fails >= 6) throw e; continue;
      }
      const steps = it.steps || [];
      const ths = steps.filter(s => s.type === 'thought');
      for (const s of ths.slice(nTh)) { const t = texts(s.summary || s.content || s).join('').trim(); if (t) yield {th: t + '\n\n'}; }
      nTh = ths.length;
      const ns = steps.filter(s => s.type === 'google_search_call' || s.type === 'url_context_call').length;
      if (ns !== nSearch) { nSearch = ns; yield {searches: ns}; yield {phase: 'searching'}; }
      if (!['in_progress', undefined, null].includes(it.status)) break;
    }
    done = true;
    const status = it.status;
    const outs = (it.steps || []).filter(s => s.type === 'model_output');
    let text = outs.map(s => (s.content || []).filter(p => p.type === 'text').map(p => p.text || '').join('')).join('');
    if (!text) text = it.output_text || '';
    if (text) yield {t: text};
    const seen = new Set(), sources = [];
    urls(outs, seen, sources);
    if (sources.length) yield {sources};
    const u = it.usage || {};
    if (Object.keys(u).length) {
      yield {usage: {in: u.total_input_tokens, out: (u.total_output_tokens || 0) + (u.total_thought_tokens || 0)}};
      for (const g of u.grounding_tool_count || []) if (g.type === 'google_search' && g.count) yield {searches: g.count};
    }
    yield {note: `Gemini Deep Research エージェント（${agent}）で調査しました。料金は使った分だけで、1回あたり数ドル程度が目安です`};
    if (status === 'failed' || status === 'cancelled') {
      const errs = it.errors || (it.error ? [it.error] : []);
      const detail = errs.map(e => isObj(e) ? String(e.message || JSON.stringify(e)) : String(e)).join('; ');
      yield {error: detail ? `調査が失敗しました: ${detail}` : `調査が${status}になりました`};
    } else if (status === 'incomplete') yield {note: '調査は途中までの結果です（上限に達しました）'};
    else if (status !== 'completed') yield {error: `調査が時間内に終わりませんでした（状態: ${status}）`};
  } catch (e) {
    if (iid && !done) realFetch(`${BASE.gemini}/v1beta/interactions/${iid}/cancel`, {method: 'POST', headers: {'x-goog-api-key': key}}).catch(() => {});
    throw e;
  }
}

// ---------- 閉じても続ける（各社のバックグラウンド実行） ----------
// OpenAI（background）とGemini（Interactions API の background）は、画面を閉じても各社のサーバーで実行が続く。
// 実行IDを画面の履歴に保存しておき、開き直したときにIDで結果を取りに行く（質問を送り直さないので、二重に課金されない）
async function* pollOpenAIBackground(c, key, rid, signal) {
  const headers = {Authorization: `Bearer ${key}`};
  let resp = {}, fails = 0;
  for (let i = 0; i < 1440; i++) {
    try {
      const pr = await c.get(`${BASE.openai}/v1/responses/${encodeURIComponent(rid)}`, {headers});
      if (pr.status === 404) { yield {error: 'バックグラウンドの結果が見つかりません（保存期間が過ぎたか、削除された可能性があります）'}; return; }
      if (pr.status >= 400) { fails += 1; if (fails >= 6) { yield {error: await errMessage(pr)}; return; } resp = {}; }
      else { resp = (await pr.json()) || {}; fails = 0; }
    } catch (e) { if (e && e.name === 'AbortError') throw e; fails += 1; if (fails >= 6) throw e; resp = {}; }
    if (resp.status && !['queued', 'in_progress'].includes(resp.status)) break;
    yield {phase: 'thinking'};
    await sleep(5000, signal);
  }
  if (!resp.status || ['queued', 'in_progress'].includes(resp.status)) { yield {error: '結果を取得できませんでした（時間内に終わりませんでした）。しばらくしてから履歴を開き直してください'}; return; }
  const full = openaiText(resp);
  if (full) yield {t: full};
  const seen = new Set(), sources = [];
  for (const item of resp.output || []) for (const part of item.content || []) for (const a of part.annotations || []) if (a.type === 'url_citation') addSource(seen, sources, a.url, a.title);
  if (sources.length) yield {sources};
  const u = resp.usage || {};
  yield {usage: {in: u.input_tokens, out: u.output_tokens}};
  const searches = (resp.output || []).filter(x => x.type === 'web_search_call').length;
  if (searches) yield {searches};
  if (resp.status === 'incomplete') { const reason = (resp.incomplete_details || {}).reason; yield {note: reason === 'max_output_tokens' ? LIMIT_NOTE : `途中で終了: ${reason}`}; }
  if (['failed', 'cancelled'].includes(resp.status)) yield {error: ((resp.error || {}).message) || `実行が${resp.status}になりました`};
}
async function* pollGeminiBackground(c, key, iid, signal) {
  const headers = {'x-goog-api-key': key};
  let it = {}, fails = 0;
  for (let i = 0; i < 1440; i++) {
    try {
      const pr = await c.get(`${BASE.gemini}/v1beta/interactions/${encodeURIComponent(iid)}`, {headers});
      if (pr.status === 404) { yield {error: 'バックグラウンドの結果が見つかりません（保存期間が過ぎたか、削除された可能性があります）'}; return; }
      if (pr.status >= 400) { fails += 1; if (fails >= 6) { yield {error: await errMessage(pr)}; return; } it = {}; }
      else { it = (await pr.json()) || {}; fails = 0; }
    } catch (e) { if (e && e.name === 'AbortError') throw e; fails += 1; if (fails >= 6) throw e; it = {}; }
    if (it.status && !['queued', 'in_progress'].includes(it.status)) break;
    yield {phase: 'thinking'};
    await sleep(5000, signal);
  }
  const status = it.status;
  if (!status || ['queued', 'in_progress'].includes(status)) { yield {error: '結果を取得できませんでした（時間内に終わりませんでした）。しばらくしてから履歴を開き直してください'}; return; }
  const outs = (it.steps || []).filter(s => s.type === 'model_output');
  let text = outs.map(s => (s.content || []).filter(p => p.type === 'text').map(p => p.text || '').join('')).join('');
  if (!text) text = it.output_text || '';
  if (text) yield {t: text};
  const seen = new Set(), sources = [];
  urls(outs, seen, sources);
  if (sources.length) yield {sources};
  const u = it.usage || {};
  if (Object.keys(u).length) {
    yield {usage: {in: u.total_input_tokens, out: (u.total_output_tokens || 0) + (u.total_thought_tokens || 0)}};
    for (const g of u.grounding_tool_count || []) if (g.type === 'google_search' && g.count) yield {searches: g.count};
  }
  if (status === 'failed' || status === 'cancelled') {
    const errs = it.errors || (it.error ? [it.error] : []);
    const detail = errs.map(e => isObj(e) ? String(e.message || JSON.stringify(e)) : String(e)).join('; ');
    yield {error: detail ? `実行が失敗しました: ${detail}` : `実行が${status}になりました`};
  } else if (status === 'incomplete') yield {note: LIMIT_NOTE};
}
async function* streamGeminiBg(c, key, model, prompt, search = true, o = {}, signal = null) {
  o = o || {};
  const headers = {'x-goog-api-key': key};
  const text = flatText(prompt);
  const body = {model, input: o.system ? o.system + '\n\n' + text : text, background: true, store: true};
  if (search) body.tools = [{type: 'google_search'}];
  let iid = null, why = '';
  for (let a = 0; a < 3 && !iid; a++) {
    const r = await c.post(`${BASE.gemini}/v1beta/interactions`, {headers, json: body});
    if (r.status >= 400) {
      const msg = await errMessage(r);
      if (body.tools && toolUnsupported(msg)) { delete body.tools; yield {note: NO_SEARCH_NOTE}; continue; }
      why = msg; break;
    }
    iid = ((await r.json()) || {}).id || null;
    if (!iid) why = 'IDが返りませんでした';
    break;
  }
  if (!iid) {
    yield {note: `バックグラウンド実行を始められなかったため、通常の実行に切り替えました（${why}）。このまま閉じると途中で切れます`};
    yield* streamGemini(c, key, model, prompt, search, o);
    return;
  }
  yield {bg: iid};
  yield {note: 'バックグラウンド実行のため、詳細設定（思考の深さ・温度など）は反映されません'};
  try { yield* pollGeminiBackground(c, key, iid, signal); }
  catch (e) {
    if (e && e.name === 'AbortError') realFetch(`${BASE.gemini}/v1beta/interactions/${encodeURIComponent(iid)}/cancel`, {method: 'POST', headers}).catch(() => {});
    throw e;
  }
}
async function* resumeBackground(c, key, provider, id, signal) {
  if (typeof id !== 'string' || !id || id.length > 200) { yield {error: '結果のIDが不正です'}; return; }
  if (provider === 'openai') yield* pollOpenAIBackground(c, key, id, signal);
  else if (provider === 'gemini') yield* pollGeminiBackground(c, key, id, signal);
  else yield {error: 'この会社はバックグラウンド実行に対応していません'};
}
async function* streamMistral(c, key, model, prompt, search = true, o = {}) {
  o = o || {};
  const headers = {Authorization: `Bearer ${key}`, Accept: 'text/event-stream'};
  const body = {model, inputs: Array.isArray(prompt) ? asMsgs(prompt) : prompt, stream: true, store: false};
  if (o.system) body.instructions = o.system;
  const ca = {};
  if (num(o.temperature) != null) ca.temperature = num(o.temperature);
  if (num(o.top_p) != null) ca.top_p = num(o.top_p);
  if (num(o.maxOut, true)) ca.max_tokens = num(o.maxOut, true);
  if (o.effort) ca.reasoning_effort = o.effort;
  if (Object.keys(ca).length) body.completion_args = ca;
  if (search) body.tools = [{type: o.premium ? 'web_search_premium' : 'web_search'}];
  let searches = 0; const seen = new Set(), sources = [];
  let firstErr = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = await c.stream(`${BASE.mistral}/v1/conversations`, {headers, json: body});
    if (r.status >= 400) {
      const msg = await errMessage(r);
      const label = stripUnsupported(body, msg, MISTRAL_OPTS);
      if (label) { yield {note: skipNote(label)}; continue; }
      if (body.tools && (toolUnsupported(msg) || msg.toLowerCase().includes('premium'))) {
        if (body.tools[0].type === 'web_search_premium') { body.tools = [{type: 'web_search'}]; yield {note: 'ニュース付きの検索（premium）が使えないため、通常のWeb検索で実行しました'}; }
        else { delete body.tools; rememberNoSearch('mistral', model); yield {note: NO_SEARCH_NOTE}; }
        continue;
      }
      firstErr = msg;
      break;
    }
    for await (const ev of sse(r)) {
      const t = ev.type || '';
      if (t === 'message.output.delta') {
        const ct = ev.content;
        if (typeof ct === 'string') { if (ct) yield {t: ct}; }
        else if (isObj(ct)) {
          if (ct.type === 'text' && ct.text) yield {t: ct.text};
          else if (ct.type === 'tool_reference') addSource(seen, sources, ct.url, ct.title);
          else if (ct.type === 'thinking') for (const x of ct.thinking || []) if (isObj(x) && x.text) yield {th: x.text};
        }
      } else if (t === 'tool.execution.started') {
        if (String(ev.name || '').includes('search')) { searches += 1; yield {searches}; }
        yield {phase: 'searching'};
      } else if (t === 'conversation.response.started') yield {phase: 'thinking'};
      else if (t === 'conversation.response.done') {
        const u = ev.usage || {};
        yield {usage: {in: (u.prompt_tokens || 0) + (u.connector_tokens || 0), out: u.completion_tokens}};
        const n = (u.connectors || {}).web_search || (u.connectors || {}).web_search_premium;
        if (n && !searches) yield {searches: n};
      } else if (t === 'conversation.response.error') yield {error: ev.message || 'エラー'};
    }
    if (sources.length) yield {sources};
    return;
  }
  const cbody = {model, stream: true, messages: (o.system ? [{role: 'system', content: o.system}] : []).concat(asMsgs(prompt))};
  if (num(o.temperature) != null) cbody.temperature = num(o.temperature);
  if (num(o.maxOut, true)) cbody.max_tokens = num(o.maxOut, true);
  const r = await c.stream(`${BASE.mistral}/v1/chat/completions`, {headers: {Authorization: `Bearer ${key}`}, json: cbody});
  if (r.status >= 400) { yield {error: mistralErr(firstErr || await errMessage(r))}; return; }
  if (search) yield {note: NO_SEARCH_NOTE};
  for await (const ev of sse(r)) {
    for (const ch of ev.choices || []) {
      const d = (ch.delta || {}).content;
      if (typeof d === 'string' && d) yield {t: d};
      else if (Array.isArray(d)) for (const x of d) if (isObj(x) && x.type === 'text' && x.text) yield {t: x.text};
    }
    if (ev.usage) yield {usage: {in: ev.usage.prompt_tokens, out: ev.usage.completion_tokens}};
  }
}

// DeepSeekは検索結果に引っぱられて中国語で答えることがあるため、質問の言語で答えるよう指示を足す
const LANG_SYSTEM = '必ずユーザーの質問と同じ言語で回答してください。日本語の質問には日本語で答え、中国語では答えないでください。検索結果が他の言語でも、回答は質問の言語に合わせてください。' +
  ' (Always reply in the same language as the user\'s question; for a Japanese question, reply in Japanese, never in Chinese.)';
function withLang(o) { o = o || {}; return {...o, system: LANG_SYSTEM + (o.system ? '\n\n' + o.system : '')}; }
// Mistralで「APIの契約がない」ときの説明
function mistralErr(msg) {
  if (/subscription|no api plan|upgrade to activate|activate your api/i.test(msg || ''))
    return 'MistralのアカウントでAPIの利用がまだ有効になっていません（' + msg + '）。admin.mistral.ai の「Subscriptions → Billing」で支払い方法を登録して従量課金（Pay-as-you-go）を有効にすると使えます。使わない場合は、比べるモデルからMistralを外してください。';
  return msg;
}

const STREAMERS = {
  openai: (c, k, m, p, s, o, d, sig) => streamOpenAI(c, k, m, p, s, o, d, sig),
  anthropic: (c, k, m, p, s, o, d) => streamAnthropic(c, k, m, p, s, o, d),
  gemini: (c, k, m, p, s, o) => streamGemini(c, k, m, p, s, o),
  xai: (c, k, m, p, s, o, d, sig) => streamOpenAI(c, k, m, p, s, o, false, sig, BASE.xai, 'xai'),
  deepseek: (c, k, m, p, s, o, d, sig) => streamOpenAI(c, k, m, p, s, withLang(o), false, sig, BASE.deepseek, 'deepseek'),
  mistral: (c, k, m, p, s, o) => streamMistral(c, k, m, p, s, o),
};

// /api/ask: 1行1イベントの文字列を順に流す（以前のサーバーと同じ形）
function ask(body, signal) {
  const key = keys()[body.provider];
  if (!PROVIDERS.includes(body.provider)) return jsonResp({detail: 'unknown provider'}, 400);
  if (!key) return jsonResp({detail: 'APIキーが登録されていません'}, 400);
  const enc = new TextEncoder();
  const t0 = now();
  let ctrl, last = Date.now(), closed = false, timer = null;
  const push = obj => { if (closed) return; last = Date.now(); ctrl.enqueue(enc.encode(JSON.stringify(obj) + '\n')); };
  const close = () => { if (closed) return; closed = true; clearInterval(timer); try { ctrl.close(); } catch {} };
  const stream = new ReadableStream({
    start(c) {
      ctrl = c;
      timer = setInterval(() => { if (Date.now() - last >= HEARTBEAT) push({ping: Math.round(now() - t0)}); }, 1000);
      if (signal) signal.addEventListener('abort', () => { if (closed) return; closed = true; clearInterval(timer); try { ctrl.error(abortErr()); } catch {} }, {once: true});
      (async () => {
        try {
          const c2 = httpClient(signal);
          const pr = (body.history && body.history.length) ? body.history.concat([{role: 'user', content: body.prompt}]) : body.prompt;
          const o = body.options || {};
          let gen;
          if (body.resume) gen = resumeBackground(c2, key, body.provider, body.resume, signal);
          else if (body.bg && !body.deep && body.provider === 'openai') gen = streamOpenAI(c2, key, body.model, pr, body.search !== false, o, false, signal, null, 'openai', true);
          else if (body.bg && !body.deep && body.provider === 'gemini') gen = streamGeminiBg(c2, key, body.model, pr, body.search !== false, o, signal);
          else if (body.deep && body.provider === 'gemini') gen = streamGeminiDeep(c2, key, body.model, pr, o, signal);
          else if (body.deep) {
            gen = STREAMERS[body.provider](c2, key, body.model, pr, true, deepOptions(body.provider, o), true, signal);
            if (body.provider === 'anthropic') push({note: CLAUDE_DEEP_NOTE});
            else if (body.provider !== 'openai') push({note: `${PNAME[body.provider]}のAPIにはディープリサーチ機能がないため、最大の思考＋Web検索で代用しました`});
          } else gen = STREAMERS[body.provider](c2, key, body.model, pr, body.search !== false, o, false, signal);
          for await (const ev of gen) { if (closed) return; push(ev); }
        } catch (e) {
          if (closed || (signal && signal.aborted)) return;
          if (e && e.usage) push({usage: e.usage});
          if (e && e.usage && !e.partial) push({note: '通信が途中で切れたため、費用は受信できた分だけの概算です（実際の請求はこれより多い場合があります）'});
          push({error: e && e.partial ? e.message : /failed to fetch|load failed|network/i.test(e.message || '') ? `接続エラー: ${e.message}（通信が切れたか、ブラウザから使えない設定の可能性があります）` : `接続エラー: ${e.message || e}`});
        }
        push({done: true, seconds: Math.round((now() - t0) * 10) / 10});
        close();
      })();
    },
    cancel() { closed = true; clearInterval(timer); },
  });
  return new Response(stream, {status: 200, headers: {'Content-Type': 'application/x-ndjson'}});
}

// ---------- バッチ（急がない処理を約半額で） ----------
const BATCH_PROVIDERS = ['openai', 'anthropic', 'gemini', 'mistral'];
const BATCH_DISC = {openai: 0.5, anthropic: 0.5, gemini: 0.5, mistral: 0.5};
const BATCH_SKIP = {xai: 'Grokのバッチ割引は2割で、Web検索の扱いも異なるため、通常どおりすぐに実行します',
  deepseek: 'DeepSeekにはバッチがないため、通常どおりすぐに実行します（ピーク時間帯以外は自動で半額です）'};
// Web検索に対応していないと分かったモデルを、この端末で30日間覚えておく（バッチは送信後にやり直せないため、次回から検索なしで送る）
const noSearchModel = (p, model) => { const m = kvGet('no_search', {}), t = isObj(m) ? m[`${p}:${model}`] : null; return typeof t === 'number' && Date.now() - t < 30 * 86400000; };
function rememberNoSearch(p, model) {
  stateOperation(async () => { const m = kvGet('no_search', {}), next = isObj(m) ? m : {}; next[`${p}:${model}`] = Date.now(); await kvSet('no_search', next); }).catch(() => {});
}
async function captureRequest(p, key, model, prompt, search, o) {
  const c = captureClient(), notes = [];
  if (search && noSearchModel(p, model)) { search = false; notes.push(NO_SEARCH_NOTE); }
  try { for await (const ev of STREAMERS[p](c, key, model, prompt, search, o || {}, false, null)) if (ev.note) notes.push(ev.note); }
  catch (e) { if (e !== CAPTURED) throw e; }
  if (!c.req) throw new Error('リクエストを組み立てられませんでした');
  const body = {...c.req.body};
  delete body.stream;
  if (p === 'openai' && body.service_tier === 'flex') delete body.service_tier;
  if ((p === 'anthropic' || p === 'gemini') && body.service_tier) delete body.service_tier;
  return [c.req, body, notes];
}
const safeId = k => String(k).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
async function submitGroup(c, p, key, model, reqs) {
  if (p === 'openai') {
    const lines = reqs.map(r => JSON.stringify({custom_id: r.cid, method: 'POST', url: '/v1/responses', body: r.body})).join('\n');
    const h = {Authorization: `Bearer ${key}`};
    const fd = new FormData();
    fd.append('purpose', 'batch');
    fd.append('file', new Blob([lines], {type: 'application/jsonl'}), 'batch.jsonl');
    const f = await c.post(`${BASE.openai}/v1/files`, {headers: h, form: fd});
    if (f.status >= 400) throw new Error(await errMessage(f));
    const r = await c.post(`${BASE.openai}/v1/batches`, {headers: h, json: {input_file_id: (await f.json()).id, endpoint: '/v1/responses', completion_window: '24h'}});
    if (r.status >= 400) throw new Error(await errMessage(r));
    return (await r.json()).id;
  }
  if (p === 'anthropic') {
    const r = await c.post(`${BASE.anthropic}/v1/messages/batches`, {headers: ANTH_H(key), json: {requests: reqs.map(x => ({custom_id: x.cid, params: x.body}))}});
    if (r.status >= 400) throw new Error(await errMessage(r));
    return (await r.json()).id;
  }
  if (p === 'gemini') {
    const r = await c.post(`${BASE.gemini}/v1beta/models/${encodeURIComponent(model)}:batchGenerateContent`, {headers: {'x-goog-api-key': key},
      json: {batch: {display_name: 'aimodel-kurabe', input_config: {requests: {requests: reqs.map(x => ({request: x.body, metadata: {key: x.cid}}))}}}}});
    if (r.status >= 400) throw new Error(await errMessage(r));
    return (await r.json()).name;
  }
  if (p === 'mistral') {
    for (const x of reqs) delete x.body.model;
    const r = await c.post(`${BASE.mistral}/v1/batch/jobs`, {headers: {Authorization: `Bearer ${key}`},
      json: {model, endpoint: '/v1/conversations', requests: reqs.map(x => ({custom_id: x.cid, body: x.body}))}});
    if (r.status >= 400) throw new Error(await errMessage(r));
    return (await r.json()).id;
  }
  throw new Error('unsupported');
}
function batchCancelRequest(p, key, remote) {
  const url = {openai: `${BASE.openai}/v1/batches/${remote}/cancel`, anthropic: `${BASE.anthropic}/v1/messages/batches/${remote}/cancel`,
    gemini: `${BASE.gemini}/v1beta/${remote}:cancel`, mistral: `${BASE.mistral}/v1/batch/jobs/${remote}/cancel`}[p];
  const headers = {openai: {Authorization: `Bearer ${key}`}, anthropic: ANTH_H(key), gemini: {'x-goog-api-key': key}, mistral: {Authorization: `Bearer ${key}`}}[p];
  return {url, headers};
}
function cancelRemoteBatch(p, key, remote) {
  try { const q = batchCancelRequest(p, key, remote); realFetch(q.url, {method: 'POST', headers: q.headers}).catch(() => {}); } catch {}
}
async function createBatch(body) {
  // 各社への送信の間は保存用のロックを握らない（他のタブや操作を待たせないため）。記録の読み書きのときだけロックを取る
  const groups = new Map(), skipped = [];
  const ks = await stateOperation(async () => {
  const ks = keys();
  for (const it of body.items || []) {
    if (!BATCH_PROVIDERS.includes(it.provider)) { skipped.push({key: it.key, reason: BATCH_SKIP[it.provider] || 'バッチに対応していません'}); continue; }
    if (!ks[it.provider]) { skipped.push({key: it.key, reason: 'APIキーが登録されていません'}); continue; }
    const pr = (it.history && it.history.length) ? it.history.concat([{role: 'user', content: it.prompt || ''}]) : (it.prompt || '');
    const [req, b, notes] = await captureRequest(it.provider, ks[it.provider], it.model, pr, it.search !== false, it.options || {});
    const gk = it.provider + '|' + (['gemini', 'mistral'].includes(it.provider) ? it.model : '');
    if (!groups.has(gk)) groups.set(gk, []);
    const g = groups.get(gk);
    g.push({key: it.key, cid: safeId(`k${g.length}_${it.key}`), headers: req.headers, body: b, notes, model: it.model});
  }
  return ks;
  });
  const jobs = [], c = httpClient();
  for (const [gk, reqs] of groups) {
    const [prov, model] = gk.split('|');
    const items = reqs.map(x => ({key: x.key, cid: x.cid, model: x.model, notes: x.notes}));
    let remote = null, status = 'pending', note = '';
    // 先に記録を残してから送る（送信後に保存できず、課金されるバッチの記録がなくなるのを防ぐ）
    const b = {id: 0, run_id: body.run_id, kind: body.kind || 'answer', provider: prov, model, remote: null, status: 'pending', items, results: {}, note: '送信中', created: now(), updated: now(), applied: 0};
    try { await stateOperation(() => { b.id = newId(); return putBatch(b); }); }
    catch (e) { for (const x of items) skipped.push({key: x.key, reason: 'この端末に記録を保存できないため、バッチでは送信しませんでした'}); continue; }
    try { remote = await submitGroup(c, prov, ks[prov], model, reqs); }
    catch (e) { status = 'error'; note = `バッチの送信に失敗しました: ${e.message}`; }
    Object.assign(b, {remote, status, note, updated: now()});
    let saved = false, gone = false;
    // 送信中に、ほかのタブでこの履歴が削除されていたら記録を戻さない
    for (let i = 0; i < 3 && !saved && !gone; i++) { try { await stateOperation(async () => { const cur = BATCHES.get(b.id); if (cur && cur.deleted) { gone = true; return; } await putBatch(b); }); saved = !gone; } catch (e) { await sleep(300); } }
    if (gone) {
      if (remote) cancelRemoteBatch(prov, ks[prov], remote);
      status = 'error'; note = '送信中に履歴が削除されたため、バッチの取り消しを要求しました';
    } else if (!saved && remote) {
      cancelRemoteBatch(prov, ks[prov], remote);
      status = 'error'; note = `バッチは送信されましたが、この端末に記録を保存できませんでした。API側の取り消しを要求しましたが、結果は確認できていません。各社の管理画面で確認してください（バッチID: ${remote}）`;
    }
    jobs.push({id: b.id, provider: prov, status, note, keys: items.map(x => x.key)});
  }
  return {jobs, skipped};
}
function eventsOpenAI(resp) {
  const ev = [], seen = new Set(), sources = [];
  let th = '', text = '', searches = 0;
  for (const item of resp.output || []) {
    if (item.type === 'reasoning') th += (item.summary || []).map(s => s.text || '').join('');
    if (item.type === 'web_search_call') searches += 1;
    for (const part of item.content || []) {
      if (part.type === 'output_text') text += part.text || '';
      for (const a of part.annotations || []) if (a.type === 'url_citation') addSource(seen, sources, a.url, a.title);
    }
  }
  const u = resp.usage || {};
  if (th) ev.push({th});
  ev.push({t: text});
  if (searches) ev.push({searches});
  if (sources.length) ev.push({sources});
  ev.push({usage: {in: u.input_tokens, out: u.output_tokens}});
  if (resp.status === 'incomplete') { const reason = (resp.incomplete_details || {}).reason; ev.push({note: reason === 'max_output_tokens' ? LIMIT_NOTE : `途中で終了: ${reason}`}); }
  return ev;
}
function eventsAnthropic(msg) {
  const ev = [], seen = new Set(), sources = [];
  let th = '', text = '', searches = 0;
  for (const b of msg.content || []) {
    const t = b.type;
    if (t === 'thinking') th += b.thinking || '';
    else if (t === 'text') { text += b.text || ''; for (const ci of b.citations || []) addSource(seen, sources, ci.url, ci.title); }
    else if (t === 'server_tool_use' && b.name === 'web_search') searches += 1;
    else if (t === 'web_search_tool_result') for (const r of Array.isArray(b.content) ? b.content : []) addSource(seen, sources, r.url, r.title);
  }
  const u = msg.usage || {};
  if (th) ev.push({th});
  ev.push({t: text});
  if (searches) ev.push({searches});
  if (sources.length) ev.push({sources});
  ev.push({usage: {in: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), out: u.output_tokens}});
  if (msg.stop_reason === 'max_tokens') ev.push({note: LIMIT_NOTE});
  else if (msg.stop_reason === 'pause_turn') ev.push({note: '検索の途中で区切られたため、ここまでの内容です（バッチでは続きを自動で送れません）'});
  return ev;
}
function eventsGemini(resp) {
  const ev = [], seen = new Set(), sources = [];
  let th = '', text = '';
  const cand = (resp.candidates || [{}])[0] || {};
  for (const p of ((cand.content || {}).parts) || []) { if (p.thought) th += p.text || ''; else if (p.text) text += p.text; }
  const gm = cand.groundingMetadata || {};
  for (const ch of gm.groundingChunks || []) { const w = ch.web || {}; addSource(seen, sources, w.uri, w.title); }
  const u = resp.usageMetadata || {};
  if (th) ev.push({th});
  ev.push({t: text});
  const q = gm.webSearchQueries || [];
  if (q.length) ev.push({searches: q.length});
  if (sources.length) ev.push({sources});
  ev.push({usage: {in: u.promptTokenCount, out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)}});
  const fr = cand.finishReason;
  if (fr === 'MAX_TOKENS') ev.push({note: LIMIT_NOTE});
  else if (fr && fr !== 'STOP') ev.push({note: `途中で終了: ${fr}`});
  return ev;
}
function eventsMistral(resp) {
  const ev = [], seen = new Set(), sources = [];
  let text = '', searches = 0;
  if (resp.choices) {
    const m = (resp.choices[0] || {}).message || {};
    const c = m.content;
    text = typeof c === 'string' ? c : (c || []).filter(isObj).map(x => x.text || '').join('');
  }
  for (const o of resp.outputs || []) {
    if (o.type === 'tool.execution') searches += 1;
    const c = o.content;
    if (typeof c === 'string') text += c;
    else if (Array.isArray(c)) for (const x of c) {
      if (x.type === 'text') text += x.text || '';
      else if (x.type === 'tool_reference') addSource(seen, sources, x.url, x.title);
    }
  }
  const u = resp.usage || {};
  ev.push({t: text});
  if (searches) ev.push({searches});
  if (sources.length) ev.push({sources});
  ev.push({usage: {in: (u.prompt_tokens || 0) + (u.connector_tokens || 0), out: u.completion_tokens}});
  return ev;
}
function finishEvents(p, ev, notes, created) {
  for (const e of ev) if (e.usage) e.usage.disc = BATCH_DISC[p] || 1;
  const secs = Math.round((now() - created) * 10) / 10;
  return notes.map(n => ({note: n})).concat(ev, [{note: 'バッチで実行しました（約半額）'}, {done: true, seconds: secs}]);
}
async function jsonl(c, url, headers) {
  const r = await c.get(url, {headers});
  if (r.status >= 400) throw new Error(await errMessage(r));
  return (await r.text()).split('\n').filter(x => x.trim()).map(x => JSON.parse(x));
}
async function checkBatch(c, row, persist = r => putBatch(r)) {
  const p = row.provider, remote = row.remote, key = keys()[p];
  if (!key) return;
  const items = row.items || [];
  const byCid = Object.fromEntries(items.map(x => [x.cid, x]));
  const results = {};
  let fail = null;
  const put = (cid, ev, err) => {
    const x = byCid[cid]; if (!x) return;
    results[x.key] = err ? {error: err} : {events: finishEvents(p, ev, x.notes || [], row.created)};
  };
  const save = async kw => { Object.assign(row, kw, {updated: now()}); await persist(row, kw); };
  const gone = async r => { if (r.status === 404 && row.cancelRequested) await save({status: 'error', note: '取り消し後、API側でこのバッチが見つかりませんでした', results: Object.fromEntries(items.map(x => [x.key, {error: '取り消しました'}]))}); };
  if (!remote) {
    if (now() - (row.created || 0) > 600) await save({status: 'error', note: '送信が完了したか確認できませんでした。各社の管理画面でバッチが残っていないか確認してください', results: Object.fromEntries(items.map(x => [x.key, {error: '送信を確認できませんでした'}]))});
    return;
  }
  if (p === 'openai') {
    const h = {Authorization: `Bearer ${key}`};
    const r = await c.get(`${BASE.openai}/v1/batches/${remote}`, {headers: h});
    if (r.status >= 400) return gone(r);
    const b = await r.json(), st = b.status;
    if (['validating', 'in_progress', 'finalizing', 'cancelling'].includes(st)) return save({note: `処理中（${(b.request_counts || {}).completed || 0}/${items.length}）`});
    for (const fid of [b.output_file_id, b.error_file_id]) {
      if (!fid) continue;
      for (const ln of await jsonl(c, `${BASE.openai}/v1/files/${fid}/content`, h)) {
        const resp = ln.response || {};
        if (ln.error || (resp.status_code || 200) >= 400) {
          const e = ln.error || ((resp.body || {}).error) || {};
          put(ln.custom_id, null, isObj(e) ? e.message : String(e));
        } else put(ln.custom_id, eventsOpenAI(resp.body || {}));
      }
    }
    if (['failed', 'expired', 'cancelled'].includes(st) && !Object.keys(results).length) {
      fail = {failed: 'バッチが失敗しました', expired: '24時間以内に終わらず期限切れになりました', cancelled: '取り消しました'}[st];
      const errs = ((b.errors || {}).data) || [];
      if (errs.length) fail += `（${errs[0].message || ''}）`;
    }
  } else if (p === 'anthropic') {
    const h = ANTH_H(key);
    const r = await c.get(`${BASE.anthropic}/v1/messages/batches/${remote}`, {headers: h});
    if (r.status >= 400) return gone(r);
    const b = await r.json();
    if (b.processing_status !== 'ended') { const rc = b.request_counts || {}; return save({note: `処理中（${items.length - (rc.processing || 0)}/${items.length}）`}); }
    for (const ln of await jsonl(c, b.results_url || `${BASE.anthropic}/v1/messages/batches/${remote}/results`, h)) {
      const res = ln.result || {};
      if (res.type === 'succeeded') put(ln.custom_id, eventsAnthropic(res.message || {}));
      else {
        const e = ((res.error || {}).error) || res.error || {};
        put(ln.custom_id, null, ({errored: 'エラー', canceled: '取り消しました', expired: '期限切れ'}[res.type] || 'エラー') + (isObj(e) && e.message ? `: ${e.message}` : ''));
      }
    }
  } else if (p === 'gemini') {
    const h = {'x-goog-api-key': key};
    const r = await c.get(`${BASE.gemini}/v1beta/${remote}`, {headers: h});
    if (r.status >= 400) return gone(r);
    const b = await r.json();
    const st = ((b.metadata || {}).state) || b.state || '';
    if (/(PENDING|RUNNING)$/.test(st) || (!st && !b.done)) return save({note: '処理中'});
    const resp = b.response || {};
    let inl = resp.inlinedResponses;
    if (isObj(inl)) inl = inl.inlinedResponses;
    if (!inl && resp.responsesFile) inl = await jsonl(c, `${BASE.gemini}/download/v1beta/${resp.responsesFile}:download?alt=media`, h);
    (inl || []).forEach((x, i) => {
      const cid = ((x.metadata || {}).key) || x.key || (i < items.length ? items[i].cid : null);
      if (x.error) put(cid, null, (x.error || {}).message || 'エラー');
      else put(cid, eventsGemini(x.response || {}));
    });
    if (!Object.keys(results).length) {
      fail = {JOB_STATE_FAILED: 'バッチが失敗しました', JOB_STATE_EXPIRED: '48時間以内に終わらず期限切れになりました', JOB_STATE_CANCELLED: '取り消しました'}[st] || '結果を取得できませんでした';
      if (b.error) fail += `（${(b.error || {}).message || ''}）`;
    }
  } else if (p === 'mistral') {
    const h = {Authorization: `Bearer ${key}`};
    const r = await c.get(`${BASE.mistral}/v1/batch/jobs/${remote}`, {headers: h});
    if (r.status >= 400) return gone(r);
    const b = await r.json(), st = b.status;
    if (['QUEUED', 'RUNNING', 'CANCELLATION_REQUESTED'].includes(st)) return save({note: `処理中（${b.completed_requests || 0}/${items.length}）`});
    for (const fid of [b.output_file, b.error_file]) {
      if (!fid) continue;
      for (const ln of await jsonl(c, `${BASE.mistral}/v1/files/${fid}/content`, h)) {
        const resp = ln.response || {};
        if (ln.error || (resp.status_code || 200) >= 400) {
          const e = ln.error || resp.body || {};
          const msg = (isObj(e) ? e.message : String(e)) || 'エラー';
          if (toolUnsupported(msg)) { rememberNoSearch('mistral', row.model); put(ln.custom_id, null, 'このモデルはWeb検索に対応していないため、バッチでは実行できませんでした。次回からは検索なしで送ります。もう一度実行してください'); }
          else put(ln.custom_id, null, msg);
        } else put(ln.custom_id, eventsMistral(resp.body || {}));
      }
    }
    if (!Object.keys(results).length) fail = {FAILED: 'バッチが失敗しました', TIMEOUT_EXCEEDED: '時間内に終わりませんでした', CANCELLED: '取り消しました'}[st] || '結果を取得できませんでした';
  }
  for (const x of items) if (!(x.key in results)) results[x.key] = {error: fail || '結果が返ってきませんでした'};
  await save({status: fail ? 'error' : 'done', results, note: fail || ''});
}
let lastPoll = 0, polling = null;
// 最新の記録を読み直してから書く。確認中に他のタブで取り消し・削除・完了になっていたら上書きしない
function patchBatch(row, kw, local = true) {
  return stateOperation(async () => {
    const cur = BATCHES.get(row.id);
    if (!cur || cur.deleted || cur.status !== 'pending') return;
    await putBatch(Object.assign(clone(cur), kw, {updated: now()}), local);
  });
}
function pollBatches(force) {
  if (polling) return polling;
  if (!force && Date.now() - lastPoll < 15000) return Promise.resolve();
  lastPoll = Date.now();
  return polling = (async () => {
    // 通信の間は保存用のロックを握らない（他のタブや操作を待たせないため）。記録の読み書きのときだけロックを取る
    const rows = await stateOperation(() => liveBatches().filter(b => b.status === 'pending'));
    const c = httpClient();
    for (const row of rows) {
      try { await checkBatch(c, row, patchBatch); }
      catch (e) { await patchBatch(row, {note: `確認に失敗（あとで再試行します）: ${e.message}`.slice(0, 300)}, false).catch(() => {}); }
    }
  })().finally(() => { polling = null; });
}
// 画面を開いている間は1分ごとに確かめる
setInterval(() => { if (!document.hidden && liveBatches().some(b => b.status === 'pending')) pollBatches(true).catch(() => {}); }, 60000);
const bout = (b, full = true) => {
  const o = {id: b.id, run_id: b.run_id, kind: b.kind, provider: b.provider, model: b.model, status: b.status, note: b.note, created: b.created, updated: b.updated, applied: b.applied, keys: (b.items || []).map(x => x.key)};
  if (full) o.results = b.results || {};
  return o;
};
async function listBatches(q) {
  const rid = Number(q.get('run_id') || 0);
  const all = liveBatches().sort((a, b) => a.created - b.created);
  if (rid) return {batches: all.filter(b => b.run_id === rid).map(b => bout(b))};
  const out = [];
  for (const b of all.filter(b => !b.applied)) {
    const r = RUNS.get(b.run_id);
    if (!r || r.deleted) continue;
    out.push({...bout(b, false), prompt: (r.prompt || '').slice(0, 60)});
  }
  return {batches: out};
}
async function cancelBatch(id) {
  // API側への取り消し要求の間は保存用のロックを握らない
  const {b, key} = await stateOperation(() => { const b = BATCHES.has(id) ? clone(BATCHES.get(id)) : null; return {b, key: b ? keys()[b.provider] : null}; });
  if (!b) throw httpErr(404, 'not found');
  if(b.status==='pending'&&(!key||!b.remote))throw httpErr(409,'取り消しに必要なキーまたは実行IDがありません');
  if (b.status === 'pending' && key && b.remote) {
    const url = {openai: `${BASE.openai}/v1/batches/${b.remote}/cancel`, anthropic: `${BASE.anthropic}/v1/messages/batches/${b.remote}/cancel`,
      gemini: `${BASE.gemini}/v1beta/${b.remote}:cancel`, mistral: `${BASE.mistral}/v1/batch/jobs/${b.remote}/cancel`}[b.provider];
    const h = {openai: {Authorization: `Bearer ${key}`}, anthropic: ANTH_H(key), gemini: {'x-goog-api-key': key}, mistral: {Authorization: `Bearer ${key}`}}[b.provider];
    let response;try{response=await realFetch(url,{method:'POST',headers:h});}catch{throw httpErr(502,'取り消しを確認できません。処理と課金が続いている可能性があります。');}if(!response.ok)throw httpErr(502,'API側の取り消しに失敗しました。管理画面でも確認してください。');
  }
  if(b.status!=='pending')return {ok:true};
  // 最新の記録を読み直してから書く（要求の間に他のタブで完了・削除になっていたら上書きしない）
  return stateOperation(async()=>{const cur=BATCHES.has(id)?clone(BATCHES.get(id)):null;if(!cur||cur.deleted||cur.status!=='pending')return {ok:true};
    cur.cancelRequested=true;cur.note='取り消し要求を受け付けました。API側の終了確認までは処理中です。既に使った分は課金される場合があります。';cur.updated=now();await putBatch(cur);return {ok:true,pending:true};});
}

// ---------- 質問のジャンル ----------
const GENRES = ['お出かけ・生活', '調べもの・最新情報', '文章作成', '要約・翻訳', 'プログラミング', '計算・論理', 'アイデア出し', '相談・アドバイス', 'その他'];
const GENRE_WORDS = [
  ['プログラミング', /コード|プログラム|関数|python|javascript|typescript|java\b|sql|html|css|api|バグ|エラー|実装|スクリプト|ライブラリ|正規表現|git|react|rust|golang|c\+\+/i],
  ['要約・翻訳', /要約|まとめて|翻訳|英訳|和訳|訳して|translate|summari[sz]e|言い換え|短くして/i],
  ['文章作成', /書いて|作文|文章|メール|手紙|ブログ|記事|キャッチコピー|コピーを|スピーチ|挨拶文|紹介文|小説|詩|歌詞|台本|レポート|作成して/i],
  ['計算・論理', /計算|何円|何%|確率|証明|方程式|数学|解いて|パズル|論理|何通り|割合|平均|\d+\s*[×x*+\-/÷]\s*\d+/i],
  ['アイデア出し', /アイデア|アイディア|案を|ネーミング|名前を考え|企画|ブレスト|考えて|提案して/i],
  ['お出かけ・生活', /旅行|観光|ホテル|レストラン|ランチ|ディナー|カフェ|行き方|おすすめの店|週末|デート|料理|レシピ|天気|買い物|駅|温泉|子連れ|お出かけ|イベント/i],
  ['相談・アドバイス', /悩み|相談|どうすれば|どうしたら|アドバイス|べきか|迷って|困って|選ぶなら|どっちが|転職|恋愛|健康/i],
  ['調べもの・最新情報', /最新|ニュース|いつ|誰が|とは|について|調べて|現在|今年|価格|株価|比較|違い|歴史|発表|リリース/i],
];
function classify(prompt) {
  const t = (typeof prompt === 'string' ? prompt : '').toLowerCase();
  for (const [g, re] of GENRE_WORDS) if (re.test(t)) return g;
  return 'その他';
}

// ---------- 履歴 ----------
async function saveRun(body) {
  const extra = {...(body.extra || {})};
  if (!('genre' in extra)) extra.genre = classify(body.prompt);
  const r = {id: newId(), prompt: body.prompt, at: now(), results: body.results || [], judge: null, extra};
  await putRun(r);
  return {id: r.id, genre: extra.genre};
}
function listRuns(q) {
  const n = Math.floor(Number(q && q.get('limit')));
  const limit = Number.isFinite(n) && n >= 1 ? Math.min(n, 100000) : 100;
  return liveRuns().sort((a, b) => b.at - a.at).slice(0, limit).map(r => ({
    id: r.id, prompt: typeof r.prompt === 'string' ? r.prompt : '', at: r.at, count: (Array.isArray(r.results) ? r.results : []).filter(x => x && typeof x === 'object').length,
    genre: (r.extra && typeof r.extra === 'object' ? r.extra : {}).genre || classify(r.prompt),
    turns: Math.max(1, ...(Array.isArray(r.results) ? r.results : []).filter(x => x && typeof x === 'object').map(x => 1 + (Array.isArray(x.follow) ? x.follow.length : 0))),
  }));
}
function getRun(id) {
  const r=RUNS.has(id)?clone(RUNS.get(id)):null;
  if (!r || r.deleted) throw httpErr(404, 'not found');
  const ex = {...(r.extra || {})};
  if (!('genre' in ex)) ex.genre = classify(r.prompt);
  return {id: r.id, prompt: typeof r.prompt === 'string' ? r.prompt : '', at: r.at, results: okRows(r), judge: okJudge(r.judge), extra: ex};
}
async function saveRunData(id, body) {
  const r=RUNS.has(id)?clone(RUNS.get(id)):null;
  if (!r || r.deleted) throw httpErr(404, 'not found');
  if (body.results != null) r.results = body.results;
  if (body.extra != null) {
    const ex = r.extra || {};
    for (const [k, v] of Object.entries(body.extra)) { if (v == null) delete ex[k]; else ex[k] = v; }
    r.extra = ex;
  }
  await putRun(r);
  return {ok: true};
}
async function saveJudge(id, body) {
  const r=RUNS.has(id)?clone(RUNS.get(id)):null;
  if (!r || r.deleted) throw httpErr(404, '履歴が見つからないため、評価を保存できませんでした');
  r.judge = body.judge; await putRun(r);
  return {ok: true};
}
async function deleteRun(id){
 // API側への取り消し要求の間は保存用のロックを握らない。削除するときに、最新の記録で確かめ直す
 const can=(job,ks)=>job.status==='pending'&&!!ks[job.provider]&&!!job.remote;
 const first=await stateOperation(()=>({jobs:liveBatches().filter(b=>b.run_id===id),ks:keys()}));
 for(const job of first.jobs)if(can(job,first.ks)&&!job.cancelRequested)await cancelBatch(job.id);
 return stateOperation(async()=>{
  const jobs=liveBatches().filter(b=>b.run_id===id),ks=keys();
  if(jobs.some(job=>can(job,ks)))throw httpErr(409,'取り消し要求中です。API側の終了確認後に履歴を削除してください。');
  await putRun({id,deleted:true});for(const job of jobs)await putBatch({id:job.id,deleted:true});
  return {deleted: id};
 });
}

// ---------- 採点の蓄積と傾向 ----------
const CRITS = ['accuracy', 'instruction', 'coverage', 'clarity', 'usefulness', 'overall'];
function score(v) { const x = parseFloat(v); if (v == null || v === '' || isNaN(x)) return null; return Math.max(0, Math.min(10, x)); }
function mean(v) { v = v.filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
const sc = (j, ai) => (j.scores || {})[String(ai)];
function statsCore(days = 0, mode = 'all', genre = '') {
  const rows = liveRuns().filter(r => r.judge).sort((a, b) => a.at - b.at);
  const since = days > 0 ? now() - days * 86400 : 0;
  const models = {}, judges = {}, gmat = {};
  let nRuns = 0;
  for (const run of rows) {
    if (run.at < since) continue;
    const gRun = (run.extra || {}).genre || classify(run.prompt);
    if (genre && gRun !== genre) continue;
    const results = okRows(run), J = okJudge(run.judge) || {};
    const answers = J.answers || [];
    const jl = (J.judges || []).filter(j => isObj(j.scores) && Object.keys(j.scores).length);
    if (!answers.length || !jl.length) continue;
    const used = new Set(), info = [];
    for (const a of answers) {
      let hit = null;
      for (let i = 0; i < results.length; i++) if (!used.has(i) && results[i].provider===a.provider&&results[i].model===a.model&&(results[i].rep||0)===(a.rep||0)) { hit = i; break; }
      if (hit != null) used.add(hit);
      info.push(hit != null ? results[hit] : {});
    }
    const keep = r => mode === 'deep' ? !!r.deep : mode === 'search' ? (r.search !== false && !r.deep) : mode === 'nosearch' ? (r.search === false && !r.deep) : true;
    if (!info.some(keep)) continue;
    nRuns += 1;
    const agg = answers.map((a, ai) => {
      const all = jl.map(j => [j, sc(j, ai)]).filter(([, x]) => x && Object.keys(x).length);
      const others = all.filter(([j]) => j.provider !== a.provider);
      const use = others.length ? others : all;
      return {use, others: others.length > 0, all, overall: mean(use.map(([, x]) => score(x.overall)))};
    });
    const ranked = agg.map((g, i) => i).filter(i=>keep(info[i])&&agg[i].overall!=null).sort((x, y) => agg[y].overall - agg[x].overall);
    const rank = {};
    ranked.forEach((i, pos) => {
      const prev = pos ? ranked[pos - 1] : null;
      rank[i] = prev != null && Math.abs(agg[i].overall - agg[prev].overall) < 1e-9 ? rank[prev] : pos + 1;
    });
    const same = {};
    answers.forEach((a, ai) => {
      const r = info[ai];
      if (!keep(r) || !agg[ai].use.length) return;
      const k = `${a.provider}:${a.model}` + (r.deep ? ':deep' : '');
      if (agg[ai].overall != null) {
        (same[k] = same[k] || []).push(agg[ai].overall);
        const gm = gmat[gRun] = gmat[gRun] || {};
        (gm[k] = gm[k] || []).push(agg[ai].overall);
      }
      const m = models[k] = models[k] || {provider: a.provider, model: a.model, isDeep: !!r.deep, runs: 0, evals: 0, selfOnly: 0,
        crit: Object.fromEntries(CRITS.map(c => [c, []])), ranks: [], field: [], wins: 0, in: [], out: [], sec: [], len: [], comments: [], deep: 0, search: 0, spread: []};
      m.runs += 1;
      m.evals += agg[ai].use.length;
      m.selfOnly += agg[ai].others ? 0 : 1;
      for (const c of CRITS) { const v = mean(agg[ai].use.map(([, x]) => score(x[c]))); if (v != null) m.crit[c].push(v); }
      if (ai in rank && ranked.length >= 2) { m.ranks.push(rank[ai]); m.field.push(ranked.length); m.wins += rank[ai] === 1 ? 1 : 0; }
      const u = r.usage || {};
      if (u.in != null || u.out != null) { m.in.push(u.in || 0); m.out.push(u.out || 0); }
      if (r.seconds != null) m.sec.push(r.seconds);
      if (r.text) m.len.push(r.text.length);
      m.deep += r.deep ? 1 : 0;
      m.search += r.search !== false ? 1 : 0;
      for (const [j, x] of agg[ai].use) if (x.good || x.bad) m.comments.push({at: run.at, run: run.id, judge: `${j.provider}:${j.model}`, score: score(x.overall), good: x.good || '', bad: x.bad || ''});
    });
    for (const [k, v] of Object.entries(same)) if (v.length >= 2 && models[k]) models[k].spread.push(Math.max(...v) - Math.min(...v));
    for (const j of jl) {
      const k = `${j.provider}:${j.model}`;
      const g = judges[k] = judges[k] || {provider: j.provider, model: j.model, runs: 0, given: [], selfDiff: [], dev: []};
      g.runs += 1;
      answers.forEach((a, ai) => {
        const v = score((sc(j, ai) || {}).overall);
        if (v == null) return;
        g.given.push(v);
        const rest = mean(jl.filter(o => o !== j).map(o => score((sc(o, ai) || {}).overall)));
        if (rest != null) { g.dev.push(Math.abs(v - rest)); if (a.provider === j.provider) g.selfDiff.push(v - rest); }
      });
    }
  }
  const outModels = Object.values(models).map(m => ({
    provider: m.provider, model: m.model, isDeep: m.isDeep, runs: m.runs, evals: m.evals, selfOnly: m.selfOnly,
    scores: Object.fromEntries(CRITS.map(c => [c, mean(m.crit[c])])),
    wins: m.wins, contests: m.ranks.length, avgRank: mean(m.ranks), avgField: mean(m.field),
    usage: m.in.length ? {in: mean(m.in), out: mean(m.out)} : null,
    seconds: mean(m.sec), length: mean(m.len), deep: m.deep, search: m.search,
    comments: m.comments.sort((a, b) => b.at - a.at).slice(0, 6), spread: mean(m.spread), spreadN: m.spread.length,
  })).sort((a, b) => (b.scores.overall || 0) - (a.scores.overall || 0));
  const outJudges = Object.values(judges).map(g => ({provider: g.provider, model: g.model, runs: g.runs, n: g.given.length,
    avgGiven: mean(g.given), selfDiff: mean(g.selfDiff), selfN: g.selfDiff.length, dev: mean(g.dev)})).sort((a, b) => b.n - a.n);
  const genres = {};
  for (const [g, d] of Object.entries(gmat)) genres[g] = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, {avg: mean(v), n: v.length}]));
  return {runs: nRuns, models: outModels, judges: outJudges, genres, genreList: GENRES};
}
function recommend(q) {
  const g = classify(q);
  let st = statsCore(0, 'all', g);
  let rows = st.models.filter(m => !m.isDeep && m.scores.overall != null), basis = 'genre';
  if (rows.length < 2) { st = statsCore(0, 'all', ''); rows = st.models.filter(m => !m.isDeep && m.scores.overall != null); basis = 'all'; }
  return {genre: g, basis, runs: st.runs, models: rows.slice(0, 12)};
}

// ---------- 同期（GitHubの非公開リポジトリ） ----------
// runs/<id>.json・batches/<id>.json・settings.json・keys.json（合言葉で暗号化）を置く。
// 新しく変えたほうを残す（同じ履歴を2台で同時に直した場合は、あとから保存したほうが残る）。
const b64enc = s => { const b = new TextEncoder().encode(s); let out = ''; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(out); };
const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
const bytesB64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const b64Bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256'}, base, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
}
async function encryptKeys(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await deriveKey(pass, salt);
  const data = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, k, new TextEncoder().encode(JSON.stringify(obj)));
  return {salt: bytesB64(salt), iv: bytesB64(iv), data: bytesB64(data)};
}
async function decryptKeys(e, pass) {
  const k = await deriveKey(pass, b64Bytes(e.salt));
  const d = await crypto.subtle.decrypt({name: 'AES-GCM', iv: b64Bytes(e.iv)}, k, b64Bytes(e.data));
  return JSON.parse(new TextDecoder().decode(d));
}
const Sync = (() => {
  let timer = null, running = null, again = false;
  const cfg = () => kvGet('sync', null);
  const on = () => { const c = cfg(); return !!(c && c.token && c.repo); };
  const status = {state: 'off', at: 0, msg: ''};
  const emit = (extra = {}) => window.dispatchEvent(new CustomEvent('kurabe-sync', {detail: {...status, on: on(), ...extra}}));
  function soon() { if (!on()) return; clearTimeout(timer); timer = setTimeout(() => run().catch(() => {}), 4000); }
  async function gh(method, path, body) {
    const c = cfg();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(c.repo || '') || /(^|\/)\.+(\/|$)/.test(c.repo)) throw new Error('リポジトリ名は「ユーザー名/リポジトリ名」の形で入力してください');
    const r = await realFetch(`${BASE.github}/repos/${c.repo}${path}`, {method, cache: 'no-store',
      headers: {Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? {'Content-Type': 'application/json'} : {})},
      body: body ? JSON.stringify(body) : undefined});
    if (r.status >= 400) {
      let m = `GitHub ${r.status}`; try { const j = await r.json(); if (j.message) m += `: ${j.message}`; } catch {}
      const e = new Error(m); e.status = r.status; throw e;
    }
    return r.status === 204 ? {} : r.json();
  }
  // ローカルの内容を、リポジトリに置くファイルの形にする
  async function localFiles() {
    const files = {};
    for (const r of RUNS.values()) files[`runs/${r.id}.json`] = r;
    for (const b of BATCHES.values()) files[`batches/${b.id}.json`] = b;
    const st = kvGet('stamps', {});
    const s = {}; for (const f of SYNC_FIELDS) if (KV[f] !== undefined) s[f] = {v: kvGet(f), t: st[f] || 1};
    files['settings.json'] = s;
    const c = cfg();
    if(c.pass&&(Object.keys(keys()).length||st.keys)){
      const prev = kvGet('keys_enc', null);
      const t = st.keys || 1;
      if (prev && prev.t === t && prev.passHash === await passHash(c.pass)) files['keys.json'] = prev.file;
      else {
        const file = {t, ...(await encryptKeys(keys(), c.pass))};
        await kvSet('keys_enc', {t, passHash: await passHash(c.pass), file});
        files['keys.json'] = file;
      }
    }
    return files;
  }
  async function passHash(p) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('kurabe:' + p)); return bytesB64(d); }
  async function mergeRemote(path, data, flags) {
    if (path.startsWith('runs/') || path.startsWith('batches/')) {
      const isRun = path.startsWith('runs/');
      validateRecord(data,!isRun);const map=isRun?RUNS:BATCHES;
      const cur = map.get(data.id);
      if (!cur || (data._t || 0) > (cur._t || 0)) {
        if (isRun) { await putRun(data, false); flags.runs.push(data.id); } else { await putBatch(data, false); flags.batches = true; }
      }
    } else if (path === 'settings.json') {
      const st = kvGet('stamps', {});
      for (const f of SYNC_FIELDS) {
        const x = data[f];
        if (x && (x.t || 0) > (st[f] || 0)) { validateSetting(f,x.v);await kvSet(f, x.v); st[f] = x.t; flags.settings = true; }
      }
      await kvSet('stamps', st);
    } else if (path === 'keys.json') {
      const c = cfg(), st = kvGet('stamps', {});
      if(!c.pass){flags.keyFail=true;return;}
      try {
        const k=await decryptKeys(data,c.pass);validateKeys(k);if((data.t||0)<=(st.keys||0))return;
        await kvSet('keys', k); st.keys = data.t; await kvSet('stamps', st);
        await kvSet('keys_enc', {t: data.t, passHash: await passHash(c.pass), file: data});
        flags.keys = true;
      } catch { status.msg = 'キーの合言葉が違うため、キーは同期できませんでした'; flags.keyFail = true; }
    }
  }
  async function once() {
    const flags = {runs: [], batches: false, settings: false, keys: false, keyFail: false};
    // GitHubとの通信の間は保存用のロックを握らない（同期中も、ほかのタブや保存を待たせないため）。記録の読み書きのときだけロックを取る
    const c = cfg();
    const sameCfg = () => { const n = cfg(); return !!n && n.repo === c.repo && n.token === c.token; };
    let repo = null;
    {
      const info = await gh('GET', '');
      repo = {name: c.repo, branch: info.default_branch || 'main', private: !!info.private};
      await stateOperation(() => kvSet('sync_repo', repo));
    }
    if (!repo.private) throw new Error('このリポジトリは公開されています。履歴やキーが見えてしまうため、非公開（Private）のリポジトリを指定してください');
    let head = null;
    try { head = (await gh('GET', `/git/ref/heads/${repo.branch}`)).object.sha; }
    catch (e) {
      if (e.status !== 409 && e.status !== 404) throw e;
      // 空のリポジトリ: 最初のファイルを置いて始める
      await gh('PUT', '/contents/README.md', {message: '同期を開始', content: b64enc('AIモデル くらべ の同期データです。手で編集しないでください。\n'), branch: repo.branch});
      head = (await gh('GET', `/git/ref/heads/${repo.branch}`)).object.sha;
    }
    const commit = await gh('GET', `/git/commits/${head}`);
    const tree = await gh('GET', `/git/trees/${commit.tree.sha}?recursive=1`);
    const remote = {};
    for (const e of tree.tree || []) if (e.type === 'blob' && /^(runs\/|batches\/|settings\.json$|keys\.json$)/.test(e.path)) remote[e.path] = e.sha;
    const known = await stateOperation(() => kvGet('sync_shas', {}));
    // 取り込み（ダウンロードと形式の確認はロックの外で行う）
    const changed=Object.keys(remote).filter(p=>p==='keys.json'||remote[p] !== (known[p]||{}).sha);
    const got=[];
    for(const p of changed){
        const blob = await gh('GET', `/git/blobs/${remote[p]}`);
        let data;try{data=JSON.parse(b64dec(blob.content));if(p==='settings.json'||p==='keys.json'){if(!isObj(data))throw Error('形式が不正です');if(p==='settings.json')for(const f of SYNC_FIELDS)if(data[f]){if(!isObj(data[f]))throw Error('形式が不正です');validateSetting(f,data[f].v);}}else validateRecord(data,p.startsWith('batches/'));}catch{flags.bad=(flags.bad||0)+1;continue;}
        got.push([p,data]);
    }
    // ロックを取って、最新の記録に取り込み、送り出す内容をその場で文字にして控える（あとから変わっても混ざらないように）
    const up = await stateOperation(async () => {
      if (!sameCfg()) throw new Error('同期の設定が変わったため、今回の同期を中断しました');
      const synced = kvGet('sync_shas', {});
      for (const [p, data] of got) {
        await mergeRemote(p,data,flags);if(p==='keys.json'&&flags.keyFail)continue;
        synced[p] = {sha: remote[p], h: await hashOf(data)};
      }
      await kvSet('sync_shas', synced);
      // 送り出し（内容が前回同期したときと違うものだけ）
      const files = await localFiles();
      if (flags.keyFail) delete files['keys.json'];   // 合言葉が違う端末からは、キーを上書きしない
      const up = [];
      for (const [p, data] of Object.entries(files)) {
        const h = await hashOf(data);
        if (!remote[p] || (synced[p] || {}).h !== h) up.push([p, JSON.stringify(data), h]);
      }
      return up;
    });
    if (up.length) {
      const nt = await gh('POST', '/git/trees', {base_tree: commit.tree.sha, tree: up.map(([p, d]) => ({path: p, mode: '100644', type: 'blob', content: d}))});
      const nc = await gh('POST', '/git/commits', {message: `同期 ${new Date().toISOString()}（${up.length}件）`, tree: nt.sha, parents: [head]});
      try { await gh('PATCH', `/git/refs/heads/${repo.branch}`, {sha: nc.sha, force: false}); }
      catch (e) { if (e.status === 422 || e.status === 409) { again = true; return flags; } throw e; }
      const t2 = await gh('GET', `/git/trees/${nt.sha}?recursive=1`);
      const m = Object.fromEntries((t2.tree || []).map(e => [e.path, e.sha]));
      await stateOperation(async () => {
        if (!sameCfg()) return;
        const synced = kvGet('sync_shas', {});
        for (const [p, , h] of up) if (m[p]) synced[p] = {sha: m[p], h};
        await kvSet('sync_shas', synced);
      });
    }
    flags.pushed = up.length;
    return flags;
  }
  async function hashOf(obj) {
    const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(obj)));
    return bytesB64(d).slice(0, 16);
  }
  function run() {
    if (!on()) return Promise.resolve(null);
    if (running) { again = true; return running; }
    status.state = 'syncing'; emit();
    return running = (async () => {
      let flags = {runs: []};
      try {
        for (let i = 0; i < 4; i++) {
          again = false;
          const f=await once();
          flags = {...flags, ...f, runs: flags.runs.concat(f.runs || [])};
          if (!again) break;
        }
        status.state = 'ok'; status.at = Date.now();
        if (!flags.keyFail) status.msg = flags.bad ? `同期済み（同期先の不正なファイル${flags.bad}件は読み飛ばしました）` : '';
        if (flags.keys) refreshModels().catch(() => {});
      } catch (e) {
        status.state = 'error'; status.msg = e.message;
      }
      emit({changes: flags});
      return flags;
    })().finally(() => { running = null; });
  }
  return {soon,run,on,cfg,status,emit,idle:()=>running};
})();
// 画面に戻ったときと、開いている間は2分ごとに同期する
document.addEventListener('visibilitychange', () => { if (!document.hidden) { Sync.run().catch(() => {}); maybeRefreshModels(); } });
setInterval(() => { if (!document.hidden) Sync.run().catch(() => {}); }, 120000);

// ---------- 書き出し・読み込み（バックアップ） ----------
async function exportAll(withKeys) {
  await ready();
  const out = {app: 'ai-kurabe', version: 1, at: now(), runs: liveRuns(), batches: liveBatches(), settings: {}};
  for (const f of SYNC_FIELDS) out.settings[f] = kvGet(f);
  if (withKeys) out.keys = keys();
  return out;
}
async function importAll(data) {
  await ready();
  if(!data||data.app!=='ai-kurabe'||(data.version!=null&&data.version!==1))throw Error('このアプリの書き出しファイルではありません');
 if((data.runs!=null&&!Array.isArray(data.runs))||(data.batches!=null&&!Array.isArray(data.batches))||(data.settings!=null&&!isObj(data.settings)))throw Error('バックアップの形式が不正です');
 for(const r of data.runs||[])validateRecord(r);for(const job of data.batches||[])validateRecord(job,true);
 for(const f of SYNC_FIELDS)if(data.settings&&data.settings[f]!==undefined)validateSetting(f,data.settings[f]);if(data.keys)validateKeys(data.keys);
 const runs=[],jobs=[],settings={},st=kvGet('stamps',{});
 for(const source of data.runs||[]){const r=clone(source),cur=RUNS.get(r.id);if(!cur||(r._t||0)>=(cur._t||0)){r._t=Math.max(r._t||0,Date.now());runs.push(r);}}
 for(const source of data.batches||[])if(!BATCHES.has(source.id)){const job=clone(source);job._t=Date.now();jobs.push(job);}
 for(const f of SYNC_FIELDS)if(data.settings&&data.settings[f]!==undefined){settings[f]=clone(data.settings[f]);st[f]=Date.now();}
 settings.stamps=st;
 await new Promise((resolve,reject)=>{const req=indexedDB.open('ai-kurabe',1);req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction(['kv','runs','batches'],'readwrite');for(const r of runs)tx.objectStore('runs').put(r);for(const job of jobs)tx.objectStore('batches').put(job);for(const[k,v]of Object.entries(settings))tx.objectStore('kv').put(v,k);tx.oncomplete=()=>{db.close();resolve();};tx.onabort=tx.onerror=()=>{db.close();reject(tx.error||Error('バックアップを保存できませんでした'));};};});
 await reloadDiskCache();const n=runs.length;
  Sync.soon();
  return {runs: n, keysIgnored: !!data.keys};
}

// ---------- 窓口（以前のサーバーのAPIと同じ形） ----------
function jsonResp(obj, status = 200) { return new Response(JSON.stringify(obj), {status, headers: {'Content-Type': 'application/json'}}); }
function httpErr(status, detail) { const e = new Error(detail); e.status = status; return e; }
async function handle(method, url, body, signal) {
  await ready();
  const u = new URL(url, location.origin);
  const path = u.pathname.replace(/^.*?\/api\//, '/api/'), q = u.searchParams;
  let m;
  const B = () => { try { return body ? JSON.parse(body) : {}; } catch { return {}; } };
  if (path === '/api/settings' && method === 'GET') {
    maybeRefreshModels();
    const k = keys();
    return {keys: Object.fromEntries(PROVIDERS.map(p => [p, mask(k[p] || '')])), selected: kvGet('selected', []),
      models: Object.assign(Object.fromEntries(PROVIDERS.map(p => [p, []])), kvGet('models', {})), notes: kvGet('notes', {}),
      options: kvGet('options', {}), judge: kvGet('judge', {}), models_at: kvGet('models_at', 0)};
  }
  if (path === '/api/keys' && method === 'POST') {
    const b = B(), k = keys();
    for (const p of PROVIDERS) {
      const v = b[p];
      if (v == null) continue;
      if (String(v).trim()) k[p] = String(v).trim(); else delete k[p];
    }
    await kvSet('keys', k);
    const st = kvGet('stamps', {}); st.keys = Date.now(); await kvSet('stamps', st);
    Sync.soon();
    return {keys: Object.fromEntries(PROVIDERS.map(p => [p, mask(k[p] || '')]))};
  }
  if (path === '/api/selected' && method === 'POST') { await kvSetSynced('selected', B().selected || []); return {ok: true}; }
  if (path === '/api/options' && method === 'POST') { await kvSetSynced('options', B().options || {}); return {ok: true}; }
  if (path === '/api/judgecfg' && method === 'POST') { await kvSetSynced('judge', B().judge || {}); return {ok: true}; }
  if (path === '/api/models/refresh' && method === 'POST') return refreshModels();
  if (path === '/api/ask' && method === 'POST') return ask(B(), signal);
  if (path === '/api/batch' && method === 'POST') return createBatch(B());
  if (path === '/api/batch' && method === 'GET') return listBatches(q);
  if ((m = /^\/api\/batch\/(\d+)\/applied$/.exec(path)) && method === 'POST') {
    const b = BATCHES.get(Number(m[1])); if (b) { b.applied = 1; await putBatch(b); } return {ok: true};
  }
  if ((m = /^\/api\/batch\/(\d+)$/.exec(path)) && method === 'DELETE') return cancelBatch(Number(m[1]));
  if (path === '/api/genre') return {genre: classify(q.get('q') || ''), genres: GENRES};
  if (path === '/api/runs' && method === 'POST') return saveRun(B());
  if (path === '/api/runs' && method === 'GET') return listRuns(q);
  if ((m = /^\/api\/runs\/(\d+)$/.exec(path)) && method === 'GET') return getRun(Number(m[1]));
  if ((m = /^\/api\/runs\/(\d+)$/.exec(path)) && method === 'DELETE') return deleteRun(Number(m[1]));
  if ((m = /^\/api\/runs\/(\d+)\/data$/.exec(path)) && method === 'PUT') return saveRunData(Number(m[1]), B());
  if ((m = /^\/api\/runs\/(\d+)\/judge$/.exec(path)) && method === 'PUT') return saveJudge(Number(m[1]), B());
  if (path === '/api/stats') return statsCore(Number(q.get('days') || 0), q.get('mode') || 'all', q.get('genre') || '');
  if (path === '/api/recommend') return recommend(q.get('q') || '');
  if (path === '/api/health') return {ok: true};
  throw httpErr(404, 'not found');
}
window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!/^\/api\//.test(url)) return realFetch(input, init);
  try {
    // 各社との通信をはさむ操作は、全体ではロックを取らない（それぞれの中で、記録の読み書きのときだけロックを取る）
    const M=(init.method||'GET').toUpperCase();
    if ((M==='POST'&&/^\/api\/(batch|models\/refresh)(\?|$)/.test(url))||(M==='DELETE'&&/^\/api\/(batch|runs)\/\d+(\?|$)/.test(url))) { const o=await handle(M,url,init.body,init.signal); return o instanceof Response ? o : jsonResp(o); }
    if ((init.method||'GET').toUpperCase()==='GET' && /^\/api\/batch\?(.*&)?check=1(&|$)/.test(url)) await pollBatches(false);
    const out=await stateOperation(()=>handle((init.method||'GET').toUpperCase(),url,init.body,init.signal));
    return out instanceof Response ? out : jsonResp(out);
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    return jsonResp({detail:e?.message||(e==null?'保存処理が中断されました。':String(e))},e?.status||500);
  }
};

// 画面から使う道具
window.Kurabe = {
  ready, refreshModels,
  sync: () => Sync.run(),
  syncStatus: () => ({...Sync.status, on: Sync.on(), repo: (Sync.cfg() || {}).repo || '', hasPass: !!(Sync.cfg() || {}).pass}),
  async setSync(c) {
    await ready();await Sync.idle();
    if (!c) { await kvSet('sync', null); await kvSet('sync_shas', {}); await kvSet('sync_repo', null); Sync.status.state = 'off'; Sync.emit(); return; }
    const cur = kvGet('sync', {}) || {};
    const next = {token: c.token || cur.token || '', repo: (c.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, ''), pass: c.pass != null && c.pass !== '' ? c.pass : (cur.pass || '')};
    if (next.repo !== cur.repo) {
      await kvSet('sync_shas', {}); await kvSet('sync_repo', null);
      // 同期に参加するときは、リポジトリ側の設定とキーを優先する（まだ何もない場合はこの端末の内容を送る）
      const st = kvGet('stamps', {}); for (const f of [...SYNC_FIELDS, 'keys']) st[f] = 0; await kvSet('stamps', st);
    }
    await kvSet('sync', next);
    return Sync.run();
  },
  exportAll:(...args)=>stateOperation(()=>exportAll(...args)),importAll:(...args)=>stateOperation(()=>importAll(...args)),
};
ready().then(() => { if (Sync.on()) Sync.run().catch(() => {}); });
})();
