(() => {
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
const raw = window.__API_BASE__ || '';
const unresolved = raw.startsWith('__PORT_');
if (unresolved && !LOCAL.has(location.hostname)) {
  document.body.innerHTML = '<p style="padding:24px">読み込みに失敗しました（設定エラー）。</p>';
  throw new Error('Backend proxy placeholder was not rewritten');
}
const API = unresolved ? 'http://localhost:8000' : raw.replace(/\/$/, '');

const $ = s => document.querySelector(s);
const LABEL = {openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', xai: 'Grok', deepseek: 'DeepSeek', mistral: 'Mistral'};
const PCOLOR = {openai: '#10a37f', anthropic: '#c96442', gemini: '#4285f4', xai: '#7a7a7a', deepseek: '#4d6bfe', mistral: '#e8590c'};
const PROVIDERS = Object.keys(LABEL);
const CONCURRENCY = 4;

let state = {keys: {}, models: Object.fromEntries(PROVIDERS.map(p => [p, []])), notes: {}};
function blankOpts() { return Object.fromEntries(['common', ...PROVIDERS].map(k => [k, {}])); }
let selected = new Set();
let controller=null;
let operationBusy=false,storageDirty=false;
async function exclusiveOperation(fn,args){
 if(operationBusy){$('#status').textContent='別の処理を実行中です。終了または停止を待ってください。';return;}operationBusy=true;
 try{return await fn(...args);}catch(e){$('#status').textContent='処理を完了できませんでした: '+e.message;}
 finally{operationBusy=false;if(storageDirty){storageDirty=false;reloadSettings().catch(()=>{});}if(currentRun)currentRun.busy=null;for(const[s,disabled]of [['#runBtn',false],['#stopBtn',true],['#jRun',false],['#jStop',true],['#fuSend',false],['#debBtn',false],['#fuStop',true]]){const e=$(s);if(e)e.disabled=disabled;}}
}


async function api(path, opts = {}) {
  const r = await fetch(API + path, {credentials: 'same-origin', ...opts,
    headers: {'Content-Type': 'application/json', ...(opts.headers || {})}});
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try { const j = await r.json(); msg = j.detail || msg; } catch {}
    throw new Error(msg);
  }
  return r.json();
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeSourceUrl(url){try{const u=new URL(url);return ['http:','https:'].includes(u.protocol)?u.href:'#';}catch{return '#';}}
function md(text) {
  if (window.marked && window.DOMPurify) {
    try {
      // 回答に入っている画像は自動では読み込まない（読み込むと、画像の置き場所に利用者の接続元が伝わるため）。押せば開けるリンクに置き換える
      const t = document.createElement('template');
      t.innerHTML = DOMPurify.sanitize(marked.parse(text, {breaks: true}), {FORBID_TAGS: ['picture', 'source', 'video', 'audio', 'track', 'style', 'svg', 'math', 'input'], FORBID_ATTR: ['style', 'srcset', 'background', 'poster']});
      for (const im of [...t.content.querySelectorAll('img')]) {
        const href = safeSourceUrl(im.getAttribute('src') || ''), alt = im.getAttribute('alt') || '';
        const n = document.createElement(href !== '#' && !im.closest('a') ? 'a' : 'span');
        if (n.tagName === 'A') { n.href = href; n.target = '_blank'; n.rel = 'noopener noreferrer'; n.title = '画像は自動では読み込みません。押すと別の画面で開きます'; }
        n.textContent = '［画像' + (alt ? '：' + alt : '') + '］';
        im.replaceWith(n);
      }
      return t.innerHTML;
    } catch {}
  }
  return '<div style="white-space:pre-wrap">' + esc(text) + '</div>';
}

// ---------- 設定 ----------
function renderKeys() {
  for (const p of PROVIDERS) {
    const el = $('#k_' + p);
    el.value = '';
    el.placeholder = state.keys[p] ? `登録済み（${state.keys[p]}）・変更する場合のみ入力` : '未登録';
  }
}
function updateInfo() { renderPresets(); }   // 「設定」ボタンの表示はセット判定と一緒に更新
// ---------- モデルの整理（世代 → 系統 → 版） ----------
// 区分はモデル名に含まれる語からの目安（各社の公式ラインナップ表記に準拠）
const TIER_NAMES = ['最上位', '上位', '中位', '廉価'];
const TIER_WORDS = [
  ['astra', 'fable', 'mythos', 'carbon', 'ultra'],
  ['sol', 'opus', 'argon'],
  ['terra', 'sonnet', 'mini', 'flash', 'hydrogen', 'small'],
  ['luna', 'haiku', 'nano', 'lite', '8b'],
];
const VARIANT_RE = /(-\d{8}|-\d{4}|-\d{4}-\d{2}-\d{2}|-\d{3}|-latest|-preview(-[\d-]+)?|-exp(-[\d-]+)?|-\d{2}-\d{4}|-customtools)$/i;
const EXTRA_NON_CHAT = /(banana|image|tts|lyria|transcribe|realtime|audio|embedding|antigravity|deep-research)/i;
function baseOf(id) { let b = id, prev; do { prev = b; b = b.replace(VARIANT_RE, ''); } while (b !== prev); return b; }
function tokens(id) { return id.toLowerCase().split(/[-_.:/@\s]+/); }
function isChat(m) { return m.chat && !EXTRA_NON_CHAT.test(m.id); }
const CODE_MODEL = /(build|codestral|devstral|coder|codex)/i;
function tierOf(p, id) {
  const w = new Set(tokens(id));
  if (p === 'xai') {
    if (w.has('non')) return 3;
    if (w.has('build') || w.has('reasoning') || w.has('mini') || w.has('fast')) return 2;
    return 1;
  }
  if (p === 'deepseek') return w.has('pro') ? 1 : w.has('flash') ? 3 : 2;
  if (p === 'mistral') {
    if (w.has('large')) return 1;
    if (w.has('medium') || /^(codestral|devstral|magistral)/.test(id)) return 2;
    if (w.has('small') || /^ministral/.test(id)) return 3;
    return null;
  }
  if (w.has('lite')) return 3;
  if (p === 'openai' && w.has('pro')) return 0;
  for (let t = 0; t < TIER_WORDS.length; t++) if (TIER_WORDS[t].some(x => w.has(x))) return t;
  if (w.has('pro')) return 1;
  if (p === 'openai' && /^(gpt-\d|o\d)/.test(id)) return 1;   // 無印のGPT／oシリーズ
  return null;
}
// バージョン番号（並べ替え用）
function verOf(p, id) {
  let r;
  if (p === 'openai') { if ((r = id.match(/gpt-(\d+(?:\.\d+)?)(o)?/))) return parseFloat(r[1]) - (r[2] ? 0.05 : 0); if ((r = id.match(/^o(\d+)/))) return parseInt(r[1]); }
  if (p === 'anthropic') {
    if ((r = id.match(/claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?=-|$)/))) return parseFloat(r[1] + '.' + (r[2] || '0'));
    if ((r = id.match(/claude-(\d+)(?:-(\d))?-/))) return parseFloat(r[1] + '.' + (r[2] || '0'));
  }
  if (p === 'gemini') { if ((r = id.match(/-(\d+(?:\.\d+)?)(?=-|$)/))) return parseFloat(r[1]); }
  if (p === 'xai') { if ((r = id.match(/^grok-(?:build-)?(\d+(?:\.\d+)?)/))) return parseFloat(r[1]); }
  if (p === 'deepseek') { if ((r = id.match(/-v(\d+(?:\.\d+)?)/))) return parseFloat(r[1]); return 0; }
  if (p === 'mistral') {
    if ((r = id.match(/-(\d{2})(\d{2})$/))) return parseFloat(r[1] + '.' + r[2]);
    if ((r = id.match(/-(\d+)-(\d+)$/))) return parseFloat(r[1] + '.' + r[2]);
  }
  return 0;
}
// 世代（シリーズ）
function genOf(p, m) {
  const id = m.id.toLowerCase();
  if (!isChat(m)) return {key: 'zz-other', label: 'その他（音声・画像など）', rank: -9};
  if (/-latest$/.test(id) && !/\d/.test(id.replace(/-latest$/, ''))) return {key: 'zz-alias', label: '最新版への別名（自動で切り替わる）', rank: -8};
  const v = verOf(p, id), major = Math.floor(v + 0.1);
  if (p === 'openai') {
    if (/^o\d/.test(id)) return {key: 'o', label: 'o シリーズ（推論）', rank: 4.5};
    if (/^(chatgpt-)?gpt-\d/.test(id)) return {key: 'gpt-' + major, label: `GPT-${major} 世代`, rank: major};
  }
  if (p === 'anthropic' && v) return {key: 'claude-' + major, label: `Claude ${major} 世代`, rank: major};
  if (p === 'gemini') {
    if (/^gemini-omni/.test(id)) return {key: 'omni', label: 'Gemini Omni', rank: -1};
    if (/^gemma/.test(id)) return {key: 'gemma', label: 'Gemma（オープンモデル）', rank: -2};
    if (/^gemini-\d/.test(id)) return {key: 'gemini-' + major, label: `Gemini ${major} 世代`, rank: major};
  }
  if (p === 'xai' && /^grok/.test(id)) return {key: 'grok-' + major, label: `Grok ${major} 世代`, rank: major};
  if (p === 'deepseek') return {key: 'deepseek', label: 'DeepSeek', rank: 1};
  if (p === 'mistral') {
    if (/^(codestral|devstral)/.test(id)) return {key: 'mistral-code', label: 'Mistral（コード向け）', rank: 0.5};
    if (/^(mistral|ministral|magistral|pixtral)/.test(id)) return {key: 'mistral', label: 'Mistral', rank: 1};
  }
  return {key: 'zz-misc', label: 'その他', rank: -7};
}
// 系統（例: gpt-6.1-sol と gpt-6-sol は同じ「sol」系統）
function lineOf(m) {
  const t = tokens(baseOf(m.id)).filter(x => !/^\d+(\.\d+)?o?$/.test(x) && x !== 'chatgpt');
  return t.join('-') || m.id;
}
function prettyName(p, m) {
  if (p === 'openai') return m.id;
  return m.name && m.name !== m.id ? m.name : m.id;
}
// 一覧を {families:[{label, groups:[{main, variants, tier}]}]} に整理
function organize(p, raw) {
  const f = raw ? '' : $('#filter').value.trim().toLowerCase();
  const list = (state.models[p] || []).filter(m => ((!raw && $('#showAll').checked) || isChat(m)) &&
    (!f || m.id.toLowerCase().includes(f) || (m.name || '').toLowerCase().includes(f)));
  const gens = new Map();
  for (const m of list) {
    const g = genOf(p, m);
    if (!gens.has(g.key)) gens.set(g.key, {...g, lines: new Map()});
    const G = gens.get(g.key), ln = lineOf(m);
    if (!G.lines.has(ln)) G.lines.set(ln, []);
    G.lines.get(ln).push(m);
  }
  const families = [...gens.values()].map(G => {
    const groups = [...G.lines.values()].map(ms => {
      ms.sort((a, b) => (verOf(p, b.id) - verOf(p, a.id)) ||
        (Number(VARIANT_RE.test(a.id)) - Number(VARIANT_RE.test(b.id))) ||
        ((b.created || 0) - (a.created || 0)) || a.id.length - b.id.length);
      return {main: ms[0], variants: ms.slice(1), tier: G.key.startsWith('zz') ? null : tierOf(p, ms[0].id)};
    });
    groups.sort((a, b) => ((a.tier ?? 9) - (b.tier ?? 9)) || (verOf(p, b.main.id) - verOf(p, a.main.id)) || a.main.id.localeCompare(b.main.id));
    return {key: G.key, label: G.label, rank: G.rank, groups};
  });
  families.sort((a, b) => b.rank - a.rank);
  return {families, total: list.length};
}

// ---------- 単価（USD / 100万トークン、[入力, 出力]）2026年11月時点の公式価格表より ----------
// 出典: developers.openai.com/api/docs/pricing ・ docs.anthropic.com/en/docs/about-claude/pricing ・ ai.google.dev/gemini-api/docs/pricing
// promo: キャンペーン価格の終了日（以降は値上がり）
const PRICES = {
  'gpt-6-astra': [10, 50], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10], 'gpt-6.1-terra': [1, 5], 'gpt-6-luna': [0.1, 0.5],
  'gpt-5.6-sol': [4, 20, '11/30まで'], 'gpt-5.6-terra': [2, 12], 'gpt-5.6-luna': [0.2, 1.2],
  'gpt-5.5-pro': [30, 180], 'gpt-5.5': [5, 30], 'gpt-5.4-pro': [30, 180], 'gpt-5.4': [2.5, 15], 'gpt-5.4-mini': [0.75, 4.5], 'gpt-5.4-nano': [0.2, 1.25],
  'gpt-5.2-pro': [21, 168], 'gpt-5.2': [1.75, 14], 'gpt-5.1': [1.25, 10], 'gpt-5-pro': [15, 120], 'gpt-5': [1.25, 10], 'gpt-5-mini': [0.25, 2], 'gpt-5-nano': [0.05, 0.4],
  'gpt-4.1': [2, 8], 'gpt-4.1-mini': [0.4, 1.6], 'gpt-4o': [2.5, 10], 'gpt-4o-mini': [0.15, 0.6], 'o3': [2, 8],
  'claude-fable-5-2': [8, 40], 'claude-mythos-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5],
  'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25], 'claude-opus-4-5': [5, 25], 'claude-opus-4-1': [15, 75], 'claude-opus-4': [15, 75],
  'claude-sonnet-4-6': [3, 15], 'claude-sonnet-4-5': [3, 15], 'claude-sonnet-4': [3, 15], 'claude-haiku-4-5': [1, 5],
  'gemini-4-carbon': [2, 10, '11/30まで（12/1から $4 / $20）'], 'gemini-4-argon': [2, 10, '11/30まで（12/1から $4 / $20）'], 'gemini-4-hydrogen': [1.5, 7.5],
  'gemini-3.8-flash': [0.75, 3.75, '12/31まで（1/1から $1.5 / $7.5）'], 'gemini-3.6-flash': [0.75, 3.75, '12/31まで（1/1から $1.5 / $7.5）'],
  'gemini-3.5-flash-lite': [0.3, 2.5], 'gemini-3.1-pro': [2, 12], 'gemini-3.1-flash-lite': [0.25, 1.5], 'gemini-3-flash': [0.5, 3],
  'gemini-2.5-pro': [1.25, 10], 'gemini-2.5-flash': [0.3, 2.5], 'gemini-2.5-flash-lite': [0.1, 0.4],
  'gemini-omni-1.2-flash': [1.5, 9], 'gemini-omni-1.1-flash': [1.5, 9],
  // xAI（docs.x.ai/developers/pricing）・Mistral（docs.mistral.ai/inference/pricing）
  'grok-4.7': [2, 6], 'grok-4.6': [2, 6], 'grok-4.5': [2, 6], 'grok-4.3': [1.25, 2.5],
  'grok-4.20-0309-reasoning': [1.25, 2.5], 'grok-4.20-0309-non-reasoning': [1.25, 2.5], 'grok-4.20-multi-agent-0309': [1.25, 2.5], 'grok-build-0.1': [1, 2],
  'mistral-large-2610': [0.7, 2.1], 'mistral-large-latest': [0.7, 2.1], 'mistral-large-2512': [0.5, 1.5], 'mistral-medium-3-5': [1.5, 7.5],
  'mistral-small-2603': [0.15, 0.6], 'mistral-small-latest': [0.15, 0.6], 'ministral-14b-2512': [0.2, 0.2], 'ministral-8b-2512': [0.15, 0.15], 'ministral-3b-2512': [0.1, 0.1],
  'codestral-2508': [0.3, 0.9],
};
// DeepSeek は時間帯で単価が変わる（api-docs.deepseek.com/quick_start/pricing。平日 01-04時・06-10時 UTC がピーク）
const DS_PRICES = {'deepseek-flash': {peak: [0.3, 1.2], off: [0.15, 0.6]}, 'deepseek-v4-pro': {peak: [1.32, 3.96], off: [0.66, 1.98]}};
function isPeak(t) { const d = new Date(t || Date.now()), w = d.getUTCDay(), h = d.getUTCHours(); return w >= 1 && w <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10)); }
function priceOf(id, at) {
  const ds = DS_PRICES[id] || DS_PRICES[baseOf(id)];
  if (ds) return [...(isPeak(at) ? ds.peak : ds.off), null, isPeak(at) ? 'ピーク時間帯の単価' : '割引時間帯の単価（ピーク時は約2倍）'];
  return PRICES[id] || PRICES[baseOf(id)] || null;
}
function usd(n) { return '$' + (n >= 10 ? n.toFixed(0) : n >= 1 ? +n.toFixed(2) : +n.toFixed(3)); }
function priceHtml(id) {
  const pr = priceOf(id);
  if (!pr) return '<span class="price muted" title="公式価格表に記載なし">価格不明</span>';
  const t = `入力 ${usd(pr[0])} / 出力 ${usd(pr[1])}（100万トークンあたり）` + (pr[2] ? `・キャンペーン価格 ${pr[2]}` : '') + (pr[3] ? `・${pr[3]}` : '');
  return `<span class="price${pr[2] ? ' promo' : ''}" title="${esc(t)}">${usd(pr[0])} / ${usd(pr[1])}${pr[2] ? '*' : ''}</span>`;
}
function costOf(id, u, at) {
  const pr = priceOf(id, at);
  if (!pr || !u || (u.in == null && u.out == null)) return null;
  return ((u.in || 0) * pr[0] + (u.out || 0) * pr[1]) / 1e6 * (u.disc || 1);   // バッチは割引率を掛ける
}

function chip(p, m, label, tier, extra) {
  const k = p + ':' + m.id;
  const lab = document.createElement('label');
  lab.className = 'chip' + (selected.has(k) ? ' on' : '') + (extra ? ' sub' : '');
  lab.title = m.id;
  lab.dataset.testid = 'chip-model-' + k.replace(/[^a-z0-9]+/gi, '-');
  const badge = tier == null ? '' : `<span class="tier t${tier}">${TIER_NAMES[tier]}</span>`;
  const flag = (/preview|exp/i.test(m.id) ? '<span class="tag">プレビュー</span>' : '') +
    (/-chat(-|$)/i.test(m.id) ? '<span class="tag">ChatGPT版</span>' : '');
  lab.innerHTML = `<input type="checkbox" ${selected.has(k) ? 'checked' : ''}>${badge}<span class="nm">${esc(label)}</span>${flag}${priceHtml(m.id)}`;
  lab.querySelector('input').onchange = e => {
    e.target.checked ? selected.add(k) : selected.delete(k);
    lab.classList.toggle('on', e.target.checked); saveSel(); renderSelected();
  };
  return lab;
}

function renderFamily(p, F) {
  const box = document.createElement('div'); box.className = 'fam';
  box.innerHTML = `<div class="famh">${esc(F.label)}</div><div class="famb"></div>`;
  const body = box.querySelector('.famb');
  for (const g of F.groups) {
    const row = document.createElement('div'); row.className = 'grow';
    row.appendChild(chip(p, g.main, prettyName(p, g.main), g.tier));
    if (g.variants.length) {
      const d = document.createElement('details'); d.className = 'vars';
      const nSel = g.variants.filter(v => selected.has(p + ':' + v.id)).length;
      d.innerHTML = `<summary>他の版 ${g.variants.length}${nSel ? `（${nSel}選択中）` : ''}</summary><div class="varb"></div>`;
      if (nSel) d.open = true;
      g.variants.forEach(v => d.querySelector('.varb').appendChild(chip(p, v, prettyName(p, v) === v.id ? v.id : `${prettyName(p, v)}（${v.id}）`, null, true)));
      row.appendChild(d);
    }
    body.appendChild(row);
  }
  return box;
}

const SHOW_FAMILIES = 2;
function renderModels() {
  const wrap = $('#modelLists'); wrap.innerHTML = '';
  for (const p of PROVIDERS) {
    const note = state.notes[p] || '';
    const {families, total} = organize(p);
    const col = document.createElement('section'); col.className = 'prov';
    const nSel = [...selected].filter(k => k.startsWith(p + ':')).length;
    col.innerHTML = `<h3>${LABEL[p]}<span class="muted">${total ? `${total}件${nSel ? ` ・ ${nSel}選択中` : ''}` : ''}</span></h3>
      ${note ? `<p class="${note.startsWith('取得失敗') ? 'err' : 'muted'} pnote" data-testid="status-models-${p}">${esc(note)}</p>` : ''}`;
    if (!note && !total) col.insertAdjacentHTML('beforeend', '<p class="muted pnote">該当するモデルはありません</p>');
    const main = families.filter(F => !F.key.startsWith('zz'));
    const rest = families.filter(F => F.key.startsWith('zz'));
    const f = $('#filter').value.trim();
    main.slice(0, f ? 99 : SHOW_FAMILIES).forEach(F => col.appendChild(renderFamily(p, F)));
    const older = (f ? [] : main.slice(SHOW_FAMILIES)).concat(rest);
    if (older.length) {
      const d = document.createElement('details'); d.className = 'older';
      const oSel = older.some(F => F.groups.some(g => [g.main, ...g.variants].some(m => selected.has(p + ':' + m.id))));
      d.innerHTML = `<summary>以前のシリーズ・その他（${older.length}）</summary>`;
      if (oSel) d.open = true;
      older.forEach(F => d.appendChild(renderFamily(p, F)));
      col.appendChild(d);
    }
    wrap.appendChild(col);
  }
  renderSelected();
  updateInfo();
}

function renderSelected() {
  renderPresets();
  const box = $('#selectedBar');
  if (!selected.size) { box.innerHTML = '<span class="muted">まだ選ばれていません。下の一覧から選ぶか、上の「まとめて選ぶ」を使ってください。</span>'; return; }
  box.innerHTML = '<span class="muted sl">選択中</span>';
  for (const k of selected) {
    const i = k.indexOf(':'), p = k.slice(0, i), id = k.slice(i + 1);
    const b = document.createElement('button'); b.className = 'pick';
    b.dataset.testid = 'button-unselect-' + k.replace(/[^a-z0-9]+/gi, '-');
    const m = (state.models[p] || []).find(x => x.id === id);
    const nm = m ? prettyName(p, m) : id;
    b.title = id;
    const pre = nm.toLowerCase().startsWith((LABEL[p] || p).toLowerCase()) ? '' : `<span class="muted">${LABEL[p] || p}</span> `;
    b.innerHTML = `${pre}${esc(nm)} <span aria-hidden="true">×</span>`;
    b.setAttribute('aria-label', `${id} を選択から外す`);
    b.onclick = () => { selected.delete(k); saveSel(); renderModels(); };
    box.appendChild(b);
  }
  updateInfo();
}
let selTimer;
function saveSel(keepSet) {
  // 手で選び直したら「セットに自動で追従」は解除する
  if (!keepSet && jcfg.modelSet) { jcfg.modelSet = null; saveJcfg(); }
  updateInfo();
  clearTimeout(selTimer);
  selTimer = setTimeout(() => api('/api/selected', {method: 'POST', body: JSON.stringify({selected: [...selected]})}).catch(() => {}), 300);
}

// 新しいモデル一覧を反映する。消えたモデルは選択から外し、セットで選んでいた場合は新しい一覧のセットに入れ替える
function applyModels(models, notes, at) {
  const before = new Set(PROVIDERS.flatMap(p => (state.models[p] || []).map(m => p + ':' + m.id)));
  state.models = Object.assign(Object.fromEntries(PROVIDERS.map(p => [p, []])), models || {});
  state.notes = notes || state.notes; if (at) state.modelsAt = at;
  const exists = new Set(PROVIDERS.flatMap(p => state.models[p].map(m => p + ':' + m.id)));
  if (PROVIDERS.some(p => state.models[p].length)) {
    for (const k of [...selected]) if (!exists.has(k)) selected.delete(k);
    jcfg.judges = jcfg.judges.filter(k => exists.has(k));
    for (const f of ['analyst', 'synth']) if (jcfg[f] && !exists.has(jcfg[f])) jcfg[f] = '';
  }
  followPresets();
  saveSel(true); saveJcfg(); renderModels();
  const jBusy = $('#jStop') && !$('#jStop').disabled;
  if (currentRun && !$('#judge').hidden && !jBusy) renderJudge();
  return [...exists].filter(k => !before.has(k)).length;
}
// 選び方がセットのままか（古い一覧や、キーを追加する前のセットも含めて判定）
function matchPreset(keys) {
  if (!keys.length) return null;
  const provs = new Set(keys.map(k => k.split(':')[0]));
  for (const kind of ['flagship', 'balance', 'cheap']) {
    const pk = presetKeys(kind).filter(k => provs.has(k.split(':')[0]));
    if (pk.length === keys.length && keys.every(k => pk.includes(k))) return kind;
  }
  return null;
}
// 違いの分析・統合回答に使うモデルの既定：Claudeの最上位モデル（Claudeのキーがなければ、他社の最上位）
function defaultTopModel() { const ks = presetKeys('flagship'); return ks.find(k => k.startsWith('anthropic:')) || ks[0] || ''; }
// 既定を切り替えたとき（topDefault: 2）に一度だけ、以前の自動の既定のまま（または未設定）の分析・統合のモデルを新しい既定にする。自分で選び直してあるモデルは変えない
function migrateTopDefault() {
  if (jcfg.topDefault === 2 || !PROVIDERS.some(p => (state.models[p] || []).length)) return;
  const d = defaultTopModel(); if (!d) return;
  if (!jcfg.analyst || jcfg.analyst === (presetKeys('balance')[0] || '')) jcfg.analyst = d;
  if (!jcfg.synth || jcfg.synth === (presetKeys('flagship')[0] || '')) jcfg.synth = d;
  jcfg.topDefault = 2;
}
function followPresets() {
  migrateTopDefault();
  // 初回だけ：今の選び方がセットそのものなら、以後は自動で追従する
  if (jcfg.modelSet === undefined) jcfg.modelSet = matchPreset([...selected]);
  if (jcfg.judgeSet === undefined) jcfg.judgeSet = matchPreset(jcfg.judges);
  if (jcfg.modelSet) {
    const k = presetKeys(jcfg.modelSet);
    if (k.length) { selected.clear(); k.forEach(x => selected.add(x)); }
  }
  if (jcfg.judgeSet) {
    const k = presetKeys(jcfg.judgeSet);
    if (k.length) jcfg.judges = k;
  }
}
async function refreshModels() {
  $('#keyStatus').innerHTML = '<span class="spin"></span> モデル一覧を取得中…';
  try {
    const r = await api('/api/models/refresh', {method: 'POST'});
    const added = applyModels(r.models, r.notes, r.models_at);
    const n = PROVIDERS.reduce((a, p) => a + state.models[p].length, 0);
    $('#keyStatus').textContent = `${n}件のモデルを取得しました` + (added && added < n ? `（新しく${added}件）` : '');
  } catch (e) { $('#keyStatus').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
}
// 一覧は数時間ごとに自動更新される。画面に戻ったときや一定時間ごとに取り込む
async function syncModels() {
  try {
    const s = await api('/api/settings');
    if (!s.models_at || s.models_at === state.modelsAt) return;
    state.keys = s.keys; renderKeys();
    const added = applyModels(s.models, s.notes, s.models_at);
    if (added) $('#keyStatus').textContent = `モデル一覧を自動更新しました（新しく${added}件）`;
  } catch (e) { /* 次回に再試行 */ }
}
setInterval(syncModels, 10 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncModels(); });
window.addEventListener('kurabe-models', () => syncModels());

$('#saveKeys').onclick = async () => {
  const body = {};
  for (const p of PROVIDERS) { const v = $('#k_' + p).value.trim(); if (v) body[p] = v; }
  try {
    if (Object.keys(body).length) {
      const r = await api('/api/keys', {method: 'POST', body: JSON.stringify(body)});
      state.keys = r.keys; renderKeys();
    }
    await refreshModels();
  } catch (e) { $('#keyStatus').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
};
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = async () => {
  const p = b.dataset.clear;
  const r = await api('/api/keys', {method: 'POST', body: JSON.stringify({[p]: ''})});
  state.keys = r.keys; renderKeys();
  await refreshModels();
  $('#keyStatus').textContent = `${LABEL[p]}のキーを削除しました`;
});
$('#refresh').onclick = refreshModels;
$('#filter').oninput = renderModels;
$('#showAll').onchange = renderModels;
$('#pickNone').onclick = () => { selected.clear(); saveSel(); renderModels(); };
// ---------- まとめて選ぶ（各社1モデルずつ） ----------
const PRESETS = {
  flagship: '各社の最新世代で最上位のモデル',
  cheap: '各社で単価がいちばん安いモデル（入力 + 出力×3 で比較）',
  balance: '各社の最新世代で、性能と価格のバランスがよい中位モデル',
  claude4: 'Claudeの最新モデルを4つ（最上位・上位・中位・廉価の各区分で、いちばん新しい版）',
};
const isStable = g => !/preview|exp/i.test(g.main.id);
const HEAVY_MODEL = /multi-agent|deep-research/i;
function presetPick(p, kind) {
  const fams = organize(p, true).families.filter(F => !F.key.startsWith('zz'));
  const latest = fams.find(F => F.rank >= 0) || fams[0];
  if (!latest) return null;
  const pref = gs => { const st = gs.filter(isStable); return st.length ? st : gs; };
  if (kind === 'cheap') {
    const blend = g => { const pr = priceOf(g.main.id); return pr ? pr[0] + pr[1] * 3 : Infinity; };
    // 複数エージェント型は単価が同じでもトークン消費が何倍にもなるため、最安の候補から外す。単価が同じなら下位の区分（より軽いモデル）を選ぶ
    const all = pref(fams.flatMap(F => F.groups)).filter(g => blend(g) < Infinity && !CODE_MODEL.test(g.main.id) && !HEAVY_MODEL.test(g.main.id));
    if (all.length) return all.reduce((a, b) => blend(b) < blend(a) || (blend(b) === blend(a) && (b.tier ?? -1) > (a.tier ?? -1)) ? b : a).main.id;
    const r = pref(latest.groups.filter(g => g.tier != null)); return r.length ? r[r.length - 1].main.id : null;
  }
  const ranked = pref(latest.groups.filter(g => g.tier != null && !CODE_MODEL.test(g.main.id)));
  if (!ranked.length) return latest.groups[0].main.id;
  if (kind === 'flagship') return ranked[0].main.id;
  const mid = ranked.find(g => g.tier === 2) || ranked.find(g => g.tier === 1) || ranked[Math.floor(ranked.length / 2)];
  return mid.main.id;
}
function presetKeys(kind) {
  if (kind === 'claude4') return claudeFourKeys();
  return PROVIDERS.filter(p => (state.models[p] || []).length).map(p => { const id = presetPick(p, kind); return id && p + ':' + id; }).filter(Boolean);
}
// Claudeの最新モデルを4つ：最上位・上位・中位・廉価の各区分で、いちばん新しい版を1つずつ（Claudeのモデルがなければ空。プレビュー版とコード向けは除く）
function claudeFourKeys() {
  if (!(state.models.anthropic || []).length) return [];
  const cs = [];
  for (const F of organize('anthropic', true).families.filter(F => !F.key.startsWith('zz')))
    for (const g of F.groups) {
      if (g.tier == null) continue;
      for (const m of [g.main, ...g.variants]) if (!CODE_MODEL.test(m.id) && !/preview|exp/i.test(m.id)) cs.push({id: m.id, tier: g.tier, v: verOf('anthropic', m.id)});
    }
  const top = presetPick('anthropic', 'flagship'), out = [];
  for (let t = 0; t < 4; t++) {
    const c = cs.filter(x => x.tier === t);
    if (!c.length) continue;
    out.push('anthropic:' + c.reduce((a, b) => b.v > a.v || (b.v === a.v && b.id === top && a.id !== top) ? b : a).id);
  }
  return out;
}
function renderPresets() {
  let active = null;
  for (const b of document.querySelectorAll('[data-preset]')) {
    const keys = presetKeys(b.dataset.preset);
    const on = keys.length > 0 && keys.length === selected.size && keys.every(k => selected.has(k));
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    b.disabled = !keys.length;
    b.title = PRESETS[b.dataset.preset] + '\n' + keys.map(k => k.split(':')[1]).join(' / ');
    if (on) active = b.dataset.preset;
  }
  $('#setupInfo').textContent = selected.size ? (active ? `${MODEL_SET_NAMES[active]}・${selected.size}モデル` : `${selected.size}モデル`) : '';
}
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
  const keys = presetKeys(b.dataset.preset); if (!keys.length) return;
  selected.clear(); keys.forEach(k => selected.add(k)); saveSel(true); renderModels();
  jcfg.modelSet = b.dataset.preset; saveJcfg();
  // モデルのセットに合わせて詳細設定も切り替える（あとから個別に変更可）
  const adv = MODEL_TO_ADV[b.dataset.preset];
  if (adv) {
    opts = JSON.parse(JSON.stringify(ADV_PRESETS[adv].v));
    renderAdv(); saveOpts();
    linkedAdv = adv;
    $('#presetLink').textContent = `詳細設定も「${ADV_NAMES[adv]}」に合わせました。変えたい場合は下の詳細設定から変更できます。`;
  }
});
const MODEL_TO_ADV = {flagship: 'best', balance: 'default', cheap: 'cheap'};
const MODEL_SET_NAMES = {flagship: 'フラッグシップセット', balance: 'バランスセット', cheap: '最安セット', claude4: 'Claude最新4モデル'};
const PRESET_LINK_DEFAULT = 'セットを選ぶと詳細設定も連動します（最新フラッグシップ→最高品質、バランス→既定、最安値→最安値）。あとから個別に変更できます。セットで選んだままなら、新しいモデルの公開やキーの追加にも自動で追従します。';
let linkedAdv = null;
const ADV_NAMES = {best: '最高品質', default: '既定', cheap: '最安値'};

// ---------- 詳細設定 ----------
// type: sel=選択 / num=数値 / txt=文字 / area=複数行 / chk=チェック。値が空なら送らない
const ADV = {
  common: {title: '共通（全社）', fields: [
    {k: 'system', type: 'area', label: '共通の指示（システムプロンプト）', hint: '例: 日本語で、結論から簡潔に答えてください。'},
    {k: 'maxOut', type: 'num', label: '最大出力トークン', hint: '空欄＝無制限（モデルの最大値）', min: 1},
    {k: 'temperature', type: 'num', label: '温度（ランダムさ）', hint: '0〜2。空欄＝既定。思考型モデルの多くは非対応（自動で外します）', min: 0, max: 2, step: 0.1},
    {k: 'top_p', type: 'num', label: 'top_p', hint: '0〜1。通常は温度とどちらか一方だけ', min: 0, max: 1, step: 0.05},
    {k: 'loc_country', type: 'txt', label: '検索の地域：国コード', hint: '例: JP（OpenAI・Claudeの検索に反映）', ph: 'JP'},
    {k: 'loc_city', type: 'txt', label: '検索の地域：都市', hint: '例: Tokyo / Minato', ph: 'Tokyo'},
    {k: 'domains', type: 'txt', label: '検索するサイトを限定', hint: 'カンマ区切り（OpenAI・Claude）。例: city.minato.tokyo.jp, jalan.net'},
    {k: 'blocked', type: 'txt', label: '検索から除外するサイト', hint: 'カンマ区切り（Claudeのみ。限定と同時には使えません）'},
  ]},
  openai: {title: 'OpenAI', fields: [
    {k: 'effort', type: 'sel', label: '思考の深さ（reasoning effort）', hint: '深いほど賢く遅く高い。「なし」は思考しない', opts: [['', '既定（多くは medium）'], ['none', 'なし（思考しない）'], ['minimal', '最小'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '特高'], ['max', '最大']]},
    {k: 'summary', type: 'sel', label: '思考の要約を表示', hint: '思考の過程の要約を回答と別に表示', opts: [['', '表示しない'], ['auto', '自動'], ['concise', '簡潔'], ['detailed', '詳細']]},
    {k: 'verbosity', type: 'sel', label: '回答の詳しさ（verbosity）', opts: [['', '既定'], ['low', '短め'], ['medium', '普通'], ['high', '詳しく']]},
    {k: 'ctx', type: 'sel', label: '検索で読む情報量', hint: 'search_context_size', opts: [['', '既定（中）'], ['low', '少なめ（安い・速い）'], ['medium', '中'], ['high', '多め']]},
    {k: 'retBudget', type: 'sel', label: '検索結果の受け取り量', hint: 'return_token_budget（GPT-5以降の思考型）', opts: [['', '既定'], ['unlimited', '無制限']]},
    {k: 'maxTools', type: 'num', label: 'ツール呼び出しの上限回数', hint: '検索回数の上限として使えます。空欄＝制限なし', min: 1},
    {k: 'tier', type: 'sel', label: '処理の優先度（service tier）', hint: 'flex は安いが遅い（新しいモデルでは使えず、自動で外します）、priority は速いが高い', opts: [['', '既定'], ['flex', 'flex（安い・遅い）'], ['priority', 'priority（速い・高い）']]},
  ]},
  anthropic: {title: 'Claude', fields: [
    {k: 'thinking', type: 'sel', label: '思考モード', hint: '4.7以降は「自動」か「オフ」。予算指定は4.6以前向け', opts: [['', '既定（モデル任せ）'], ['adaptive', '自動（必要なだけ考える）'], ['enabled', '予算を指定して考える'], ['disabled', 'オフ（考えない）']]},
    {k: 'budget', type: 'num', label: '思考の予算トークン', hint: '「予算を指定」のときだけ。1024以上', min: 1024, step: 1024, ph: '10000'},
    {k: 'display', type: 'sel', label: '思考の表示', hint: '思考モードを指定したときに有効', opts: [['', '既定'], ['summarized', '要約を表示'], ['omitted', '表示しない']]},
    {k: 'effort', type: 'sel', label: '努力レベル（effort）', hint: '高いほど丁寧で遅い。既定は high', opts: [['', '既定（high）'], ['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '特高'], ['max', '最大']]},
    {k: 'maxUses', type: 'num', label: 'Web検索の回数上限', hint: '1回の回答での検索回数。空欄＝制限なし', min: 1},
    {k: 'top_k', type: 'num', label: 'top_k', hint: '上位k個の候補からだけ選ぶ', min: 1},
    {k: 'tier', type: 'sel', label: '処理の優先度（service tier）', opts: [['', '既定'], ['auto', 'auto'], ['standard_only', 'standard_only']]},
  ]},
  gemini: {title: 'Gemini', fields: [
    {k: 'level', type: 'sel', label: '思考レベル（Gemini 3以降）', hint: '2.5系では使えません（自動で外します）', opts: [['', '既定'], ['MINIMAL', '最小'], ['LOW', '低'], ['MEDIUM', '中'], ['HIGH', '高'], ['XHIGH', '特高（4 Hydrogenなど）']]},
    {k: 'budget', type: 'num', label: '思考の予算トークン（2.5系）', hint: '-1＝自動、0＝思考オフ（Flash系）。空欄＝既定', min: -1},
    {k: 'include', type: 'chk', label: '思考の要約を表示'},
    {k: 'urlContext', type: 'chk', label: 'URLの中身を読む（URL context）', hint: 'プロンプト内のURLを開いて読む'},
    {k: 'codeExec', type: 'chk', label: 'コード実行を許可', hint: '計算や表の集計などでPythonを実行'},
    {k: 'top_k', type: 'num', label: 'top_k', hint: '3.6以降は無視されます', min: 1},
    {k: 'seed', type: 'num', label: 'シード（再現性）', hint: '同じ値なら近い回答になりやすい'},
    {k: 'tier', type: 'sel', label: '処理の優先度（Flex）', hint: 'flex は料金が約半額。そのかわり混雑時は1〜15分ほど待つことがあります', opts: [['', '既定'], ['flex', 'flex（約半額・遅い）']]},
    {k: 'drAgent', type: 'sel', label: 'ディープリサーチのエージェント', hint: 'ディープリサーチをオンにしたときだけ使います', opts: [['', '標準（目安 $1〜3/回）'], ['max', 'Max（より網羅的・目安 $3〜7/回）']]},
  ]},
  xai: {title: 'Grok（xAI）', fields: [
    {k: 'effort', type: 'sel', label: '思考の深さ（reasoning effort）', hint: '対応モデルのみ。非対応なら自動で外します', opts: [['', '既定'], ['low', '低'], ['medium', '中'], ['high', '高']]},
    {k: 'xsearch', type: 'chk', label: 'X（旧Twitter）の投稿も検索', hint: 'Web検索がオンのときだけ。検索料金が増えます'},
  ]},
  deepseek: {title: 'DeepSeek', fields: [
    {k: 'effort', type: 'sel', label: '思考の深さ', hint: '「なし」で思考しない（flash は思考オンで深い検索になります）', opts: [['', '既定'], ['none', 'なし（思考しない）'], ['low', '低'], ['medium', '中'], ['high', '高']]},
  ]},
  mistral: {title: 'Mistral', fields: [
    {k: 'effort', type: 'sel', label: '思考の深さ（reasoning effort）', hint: '対応モデルのみ。使えない値は近い値にずらします', opts: [['', '既定'], ['none', 'なし'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '最大']]},
    {k: 'premium', type: 'chk', label: 'ニュースも含めて検索（premium）', hint: '通信社の記事も検索。対応していなければ通常の検索にします'},
  ]},
};
let opts = blankOpts();
let optTimer;
function optCount() { return Object.values(opts).reduce((n, o) => n + Object.values(o || {}).filter(v => v !== '' && v != null && v !== false).length, 0); }
function saveOpts() {
  markAdvPreset();
  $('#advStatus').textContent = '';
  clearTimeout(optTimer);
  optTimer = setTimeout(() => api('/api/options', {method: 'POST', body: JSON.stringify({options: opts})})
    .then(() => $('#advStatus').textContent = '保存しました').catch(e => $('#advStatus').textContent = '保存に失敗: ' + e.message), 400);
}
function renderAdv() {
  const wrap = $('#advForm'); wrap.innerHTML = '';
  const grid = document.createElement('div'); grid.className = 'advgrid';
  for (const [sec, def] of Object.entries(ADV)) {
    const box = document.createElement('fieldset'); box.className = 'advsec' + (sec === 'common' ? ' wide' : '');
    box.innerHTML = `<legend>${def.title}</legend>`;
    const o = opts[sec] || (opts[sec] = {});
    for (const f of def.fields) {
      const id = `opt_${sec}_${f.k}`;
      const row = document.createElement('div'); row.className = 'advf' + (f.type === 'area' ? ' area' : '') + (f.type === 'chk' ? ' chk' : '');
      const v = o[f.k] ?? '';
      let input;
      if (f.type === 'sel') input = `<select id="${id}">${f.opts.map(([val, lab]) => `<option value="${val}" ${String(v) === val ? 'selected' : ''}>${lab}</option>`).join('')}</select>`;
      else if (f.type === 'area') input = `<textarea id="${id}" rows="2" placeholder="${esc(f.hint || '')}">${esc(v)}</textarea>`;
      else if (f.type === 'chk') input = `<input type="checkbox" id="${id}" ${v ? 'checked' : ''}>`;
      else input = `<input id="${id}" type="${f.type === 'num' ? 'number' : 'text'}" value="${esc(v)}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} ${f.step ? `step="${f.step}"` : ''} placeholder="${esc(f.ph || (f.type === 'num' ? '空欄＝既定' : ''))}">`;
      const hint = f.hint && f.type !== 'area' ? `<small class="muted">${esc(f.hint)}</small>` : '';
      row.innerHTML = f.type === 'chk' ? `<label for="${id}">${input} ${esc(f.label)}</label>${hint}` : `<label for="${id}">${esc(f.label)}</label>${input}${hint}`;
      row.dataset.testid = `field-${sec}-${f.k}`;
      const el = row.querySelector('#' + CSS.escape(id));
      el.addEventListener(f.type === 'sel' || f.type === 'chk' ? 'change' : 'input', () => {
        const val = f.type === 'chk' ? el.checked : el.value.trim();
        if (val === '' || val === false) delete o[f.k]; else o[f.k] = val;
        row.classList.toggle('set', !(val === '' || val === false));
        saveOpts();
      });
      row.classList.toggle('set', !(v === '' || v === false));
      box.appendChild(row);
    }
    (sec === 'common' ? wrap : grid).appendChild(box);
  }
  wrap.appendChild(grid);
}
// まとめて設定。使えない値はサーバーが近い値へずらす/外すので、強めの値を入れておく
const ADV_PRESETS = {
  cheap: {
    note: '思考・検索・出力を最小限にします。回答は簡潔にするよう指示します（出力の上限は設けません）。対応していない値は近い値に自動でずらします。flex は対応モデルのみ半額程度（遅くなることがあります）。',
    v: {common: {system: '要点だけを簡潔に答えてください。前置きや繰り返しは不要です。'},
      openai: {effort: 'none', verbosity: 'low', ctx: 'low', maxTools: '2', tier: 'flex'},
      anthropic: {thinking: 'disabled', effort: 'low', maxUses: '2'},
      gemini: {level: 'MINIMAL', budget: '0'},
      xai: {effort: 'low'}, deepseek: {effort: 'none'}, mistral: {effort: 'none'}}},
  default: {note: '共通設定も含めて何も指定せず、各モデルの標準の動きにします。', v: blankOpts()},
  best: {
    note: '思考・検索を最大にし、思考の要約も表示します。出力は無制限、検索は日本（東京）向けにし、根拠と出典を確かめて答えるよう指示します。温度などは思考型モデルでは使えないため標準のままです。対応していない値は一段下げて自動で再試行します。時間と料金がかなり増えます。',
    v: {common: {system: '複数の信頼できる情報源で事実を確認し、正確で網羅的に答えてください。重要な点には出典を示し、不確かなことは不確かだと明記してください。', loc_country: 'JP', loc_city: 'Tokyo'},
      openai: {effort: 'max', summary: 'detailed', verbosity: 'high', ctx: 'high', retBudget: 'unlimited'},
      anthropic: {thinking: 'adaptive', display: 'summarized', effort: 'max'},
      gemini: {level: 'XHIGH', budget: '24576', include: true, urlContext: true, codeExec: true, drAgent: 'max'},
      xai: {effort: 'high', xsearch: true}, deepseek: {effort: 'high'}, mistral: {effort: 'max', premium: true}}},
};
const same = (x, y) => JSON.stringify(Object.entries(x || {}).sort()) === JSON.stringify(Object.entries(y || {}).sort());
function markAdvPreset() {
  let cur = null;
  for (const [k, p] of Object.entries(ADV_PRESETS)) if (['common', ...PROVIDERS].every(s => same(opts[s], p.v[s]))) cur = k;
  document.querySelectorAll('[data-advpreset]').forEach(b => { const on = b.dataset.advpreset === cur; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('#advPresetNote').textContent = cur ? ADV_PRESETS[cur].note : (optCount() ? '個別に設定しています。' : '');
  // 上部の「設定」ボタンにセット名を出す（個別に変えたら項目数）
  const n = optCount();
  $('#advInfo').textContent = cur && cur !== 'default' ? `・詳細 ${ADV_NAMES[cur]}` : (n ? `・詳細${n}項目` : '');
  const link = $('#presetLink');
  if (link && linkedAdv && cur !== linkedAdv) { link.textContent = PRESET_LINK_DEFAULT + '（いまの詳細設定は個別に変更済み）'; linkedAdv = null; }
}
document.querySelectorAll('[data-advpreset]').forEach(b => b.onclick = () => {
  opts = JSON.parse(JSON.stringify(ADV_PRESETS[b.dataset.advpreset].v));
  renderAdv(); saveOpts();
});
$('#advReset').onclick = () => { opts = blankOpts(); renderAdv(); saveOpts(); };
function optionsFor(p) { return {...(opts.common || {}), ...(opts[p] || {})}; }
function optLabel(p) {
  const out = [];
  for (const sec of ['common', p]) for (const f of ADV[sec].fields) {
    const v = (opts[sec] || {})[f.k];
    if (v === undefined || v === '' || v === false || f.k === 'system' || f.k === 'drAgent') continue;
    const short = f.label.replace(/（.*?）/g, '').replace(/^検索の地域：/, '地域:');
    out.push(f.type === 'sel' ? `${short}: ${(f.opts.find(x => x[0] === v) || [, v])[1]}` : f.type === 'chk' ? short : `${short}: ${v}`);
  }
  if ((opts.common || {}).system) out.unshift('共通の指示あり');
  return out.join(' / ');
}

function toggle(id) {
  const el = $(id);
  el.hidden = !el.hidden;
  if (!el.hidden) ['#setup', '#history', '#trends', '#help'].filter(x => x !== id).forEach(x => $(x).hidden = true);
  if (id === '#history' && !el.hidden) loadRuns();
  if (id === '#trends' && !el.hidden) loadTrends();
}
$('#trendsBtn').onclick = () => toggle('#trends');
$('#deepToggle').onchange = e => {
  $('#deepNote').hidden = !e.target.checked;
  if (e.target.checked) { $('#bgToggle').checked = false; $('#bgNote').hidden = true; }
  if (e.target.checked) $('#searchToggle').checked = true;   // ディープリサーチは検索が前提
};
$('#bgToggle').onchange = e => {
  $('#bgNote').hidden = !e.target.checked;
  if (e.target.checked) { $('#batchToggle').checked = false; $('#batchNote').hidden = true; $('#deepToggle').checked = false; $('#deepNote').hidden = true; }
};
$('#batchToggle').onchange = e => {
  $('#batchNote').hidden = !e.target.checked;
  if (e.target.checked) { $('#bgToggle').checked = false; $('#bgNote').hidden = true; }
  if (e.target.checked && $('#deepToggle').checked) { $('#deepToggle').checked = false; $('#deepNote').hidden = true; }
};
$('#deepToggle').addEventListener('change', e => { if (e.target.checked && $('#batchToggle').checked) { $('#batchToggle').checked = false; $('#batchNote').hidden = true; } });
$('#searchToggle').addEventListener('change', e => { if (!e.target.checked && $('#deepToggle').checked) { $('#deepToggle').checked = false; $('#deepNote').hidden = true; } });
const DR_AGENTS = {'deep-research-preview-04-2026': 'Gemini Deep Research', 'deep-research-max-preview-04-2026': 'Gemini Deep Research Max'};
$('#setupBtn').onclick = () => toggle('#setup');
$('#historyBtn').onclick = () => toggle('#history');

// ---------- 回答カード（1枚＝1モデルの会話スレッド） ----------
// 各ターン（最初の回答・続けての質問・討論）を「ユニット」として扱う。表示先の要素は EL、親のカードは PARENT に持つ
const EL = new WeakMap(), PARENT = new WeakMap();
const turnsOf = it => [it, ...(it.follow || [])];
function lastDone(it) { const t = turnsOf(it).filter(u => u.text && u.text.trim() && !u.error); return t[t.length - 1] || null; }
const REVISED = '## 修正後の回答';
function finalText(it) {
  const u = lastDone(it); if (!u) return '';
  const i = u.text.lastIndexOf(REVISED);
  return i >= 0 && u.text.slice(i + REVISED.length).trim() ? u.text.slice(i + REVISED.length).trim() : u.text;
}
const itemName = it => (DR_AGENTS[it.model] || modelName(it.provider, it.model)) + (it.rep ? ` #${it.rep}` : '');
function addSubEl(item, sub) {
  PARENT.set(sub, item);
  const box = document.createElement('div'); box.className = 'u usub';
  const deb = sub.kind === 'debate';
  box.innerHTML = `<div class="ubub${deb ? ' deb' : ''}"><span class="who">${deb ? '討論' : '続けて質問'}</span>${esc(deb ? (sub.label || '討論') : sub.prompt)}</div><div class="ubody"></div><div class="muted umeta"></div>`;
  item.card.querySelector('.thread').appendChild(box);
  EL.set(sub, {body: box.querySelector('.ubody'), meta: box.querySelector('.umeta')});
}
function makeCard(item) {
  const c = document.createElement('article'); c.className = 'card';
  const idx = document.querySelectorAll('#results .card').length;
  c.dataset.testid = `card-result-${idx}`;
  c.innerHTML = `<header><b>${esc(DR_AGENTS[item.model] || item.model)}${item.rep ? ` <span class="rep">#${esc(item.rep)}</span>` : ''}</b><span class="muted">${esc(LABEL[item.provider] || item.provider)}${item.deep ? '・ディープリサーチ' : ''}</span></header>
    <div class="body thread"><div class="u u0"><span class="spin"></span> <span class="muted">待機中</span></div></div>
    <footer><span class="muted meta"></span><span>
      <button class="link wide" data-testid="button-expand-${idx}">拡大</button>
      <button class="link copy" data-testid="button-copy-${idx}">コピー</button>
      <button class="link mdcp" data-testid="button-mdcopy-${idx}">MDコピー</button>
      <button class="link mddl" data-testid="button-md-${idx}">MD保存</button>
      <button class="link retry" data-testid="button-retry-${idx}">再実行</button></span></footer>`;
  item.card = c;
  EL.set(item, {body: c.querySelector('.u0'), meta: c.querySelector('.meta')});
  (item.follow || []).forEach(sub => addSubEl(item, sub));
  c.querySelector('.copy').onclick = async e => {
    const ts = turnsOf(item);
    const txt = ts.length === 1 ? (item.text || '') : ts.map((u, i) => (i ? `【${u.kind === 'debate' ? u.label : '続けて質問: ' + u.prompt}】\n` : '') + (u.text || '')).join('\n\n');
    try { await navigator.clipboard.writeText(txt); e.target.textContent = 'コピーしました'; }
    catch {
      const range = document.createRange(); range.selectNodeContents(c.querySelector('.thread'));
      const s = getSelection(); s.removeAllRanges(); s.addRange(range); e.target.textContent = '選択しました';
    }
    setTimeout(() => e.target.textContent = 'コピー', 1500);
  };
  c.querySelector('.wide').onclick = e => {
    const on = c.classList.toggle('expanded');
    e.target.textContent = on ? '閉じる' : '拡大';
    document.body.classList.toggle('noscroll', on);
  };
  c.querySelector('.retry').onclick=async()=>exclusiveOperation(async()=>{
    const u = turnsOf(item).at(-1);   // 最後のターンを答え直す
    u.search = null;   // 再実行は今のWeb検索スイッチに従う
    await runOne(u, new AbortController().signal);
    if(currentRun){await saveCurrent();renderAfter();}
  },[]);
  return c;
}
// ---------- MD保存（各AIの回答を、Markdownファイルでダウンロードする） ----------
function mdxStamp(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
function mdxName(item, run) {
  const base = `${item.provider}_${item.model}${item.rep ? `_${item.rep}` : ''}`.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'answer';
  return `${base}_${mdxStamp(new Date((run && run.at) || Date.now()))}.md`;
}
const mdxQuote = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').split('\n').map(l => '> ' + l).join('\n');
function mdxBuild(item, run) {
  const when = new Date((run && run.at) || Date.now());
  const L = [`# ${LABEL[item.provider] || item.provider} ${item.model}${item.rep ? ` #${item.rep}` : ''}`, '', `- 日時: ${when.toLocaleString('ja-JP')}`, '', '## 質問', '', mdxQuote(run && run.prompt), ''];
  turnsOf(item).forEach((u, i) => {
    if (i) L.push(u.kind === 'debate' ? `## 討論: ${u.label || ''}` : '## 続けての質問', '', mdxQuote(u.prompt || u.sent || ''), '');
    L.push(i ? '### 回答' : '## 回答', '');
    const meta = metaParts(u, item);
    if (meta) L.push(`_${meta}_`, '');
    if (u.text && u.text.trim()) L.push(u.text.trim(), '');
    if (u.error) L.push(`> **エラー**: ${String(u.error).replace(/\s+/g, ' ')}`, '');
    if (u.notes && u.notes.length) L.push(...u.notes.map(n => `> ${String(n).replace(/\s+/g, ' ')}`), '');
    const srcs = (u.sources || []).filter(s => s && /^https?:\/\//i.test(s.url || ''));
    if (srcs.length) L.push('### 参考にしたページ', '', ...srcs.map(s => `- [${String(s.title || s.url).replace(/[\[\]\n]/g, ' ')}](${s.url})`), '');
  });
  return L.join('\n').trim() + '\n';
}
function mdxDownload(name, text) {
  const url = URL.createObjectURL(new Blob([text], {type: 'text/markdown;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function mdxCopyText(text) {
  try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (e) {}
  try {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy'); t.remove(); return !!ok;
  } catch (e) { return false; }
}
function mdxShowBox(card, text) {
  if (!card) return;
  let t = card.querySelector('.mdxbox');
  if (!t) { t = document.createElement('textarea'); t.className = 'mdxbox'; t.readOnly = true; t.rows = 8; t.style.cssText = 'width:100%;margin-top:8px'; card.appendChild(t); }
  t.value = text; t.focus(); t.select();
}
document.addEventListener('click', async e => {
  const b = e.target && e.target.closest ? e.target.closest('.mdcp') : null;
  if (!b) return;
  const card = b.closest('article.card'), st = $('#status');
  const item = currentRun && (currentRun.items || []).find(x => x.card === card);
  if (!item || !turnsOf(item).some(u => (u.text && u.text.trim()) || u.error)) { if (st) st.textContent = 'コピーできる回答がまだありません'; return; }
  const text = mdxBuild(item, currentRun), orig = b.textContent;
  const ok = await mdxCopyText(text);
  if (!ok) mdxShowBox(card, text);
  b.textContent = ok ? 'コピーしました' : '下の文章を選んでコピーしてください';
  setTimeout(() => { b.textContent = orig; }, 2500);
  if (st) st.textContent = ok ? 'Markdownをコピーしました（「MD保存」のファイルと同じ内容です）' : 'コピーできませんでした。カードの下に出した文章を選んでコピーするか、「MD保存」を使ってください';
});
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('.mddl') : null;
  if (!b) return;
  const card = b.closest('article.card'), st = $('#status');
  const item = currentRun && (currentRun.items || []).find(x => x.card === card);
  if (!item || !turnsOf(item).some(u => (u.text && u.text.trim()) || u.error)) { if (st) st.textContent = '保存できる回答がまだありません'; return; }
  const name = mdxName(item, currentRun);
  mdxDownload(name, mdxBuild(item, currentRun));
  if (st) st.textContent = `Markdownで保存しました: ${name}`;
});
// ---------- エラーをコピー（このチャットに貼って、直してもらうため） ----------
// APIキーは含めない。キーに見える文字列は *** に置き換える
const KD_ERRORS = [];
function kdNoteError(kind, msg) {
  KD_ERRORS.push({at: Date.now(), kind, msg: String(msg == null ? '' : msg).slice(0, 400)});
  if (KD_ERRORS.length > 20) KD_ERRORS.shift();
}
window.addEventListener('error', e => kdNoteError('画面のエラー', `${e.message || ''}${e.filename ? ` (${String(e.filename).split('/').pop()}:${e.lineno || 0})` : ''}`));
window.addEventListener('unhandledrejection', e => kdNoteError('未処理のエラー', (e.reason && e.reason.message) || e.reason));
const kdMask = s => String(s)
  .replace(/Bearer\s+\S+/gi, 'Bearer ***')
  .replace(/(api[-_ ]?key|authorization|token)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1$2***')
  .replace(/\b(?:sk-|xai-|AIza|key-)[A-Za-z0-9_-]{6,}/g, '***')
  .replace(/\b[A-Za-z0-9]{32,}\b/g, '***');
function kdUnitLines(label, u) {
  const out = [`■ ${label}`, `  エラー: ${u.error}`];
  if (u.notes && u.notes.length) out.push(`  注記: ${u.notes.join(' / ')}`);
  const meta = [];
  if (u.seconds != null) meta.push(`${u.seconds}秒`);
  if (u.usage && (u.usage.in != null || u.usage.out != null)) meta.push(`入力${u.usage.in ?? '?'}・出力${u.usage.out ?? '?'}トークン`);
  if (u.search === false) meta.push('検索なし'); else if (u.searches) meta.push(`検索${u.searches}回`);
  if (u.pending) meta.push('バッチ処理中');
  if (u.bgId) meta.push(`バックグラウンド実行ID: ${u.bgId}（${u.bgDone ? '取得済み' : '未取得'}）`);
  if (u.text && u.text.trim()) meta.push(`途中までの回答${u.text.trim().length}文字`);
  if (u.opt) meta.push(`設定: ${u.opt}`);
  if (meta.length) out.push(`  状況: ${meta.join(' ・ ')}`);
  return out;
}
function kdReport(onlyItem) {
  const L = [], at = new Date();
  L.push('【ai-kurabe 診断情報】');
  L.push(`日時: ${at.toLocaleString('ja-JP')}（${at.toISOString()}）`);
  const vers = [...document.scripts].map(s => /\/(app|backend|extras)\.js\?v=([\w.-]+)/.exec(s.src || '')).filter(Boolean).map(m => `${m[1]}.js ${m[2]}`);
  L.push(`版: ${vers.join(' / ') || '不明'}`);
  L.push(`ブラウザ: ${navigator.userAgent}`);
  L.push(`画面幅: ${window.innerWidth}px ・ 通信: ${navigator.onLine === false ? 'オフライン' : 'オンライン'}`);
  const sw = [['searchToggle', 'Web検索'], ['deepToggle', 'ディープリサーチ'], ['batchToggle', 'あとで安く'], ['bgToggle', '閉じても続ける']];
  L.push('スイッチ: ' + sw.map(([id, name]) => `${name} ${$('#' + id) && $('#' + id).checked ? 'オン' : 'オフ'}`).join(' / '));
  const run = currentRun;
  if (run) {
    const prompt = String(run.prompt || '').replace(/\s+/g, ' ');
    L.push(`質問: ${prompt.slice(0, 120)}${prompt.length > 120 ? '…' : ''}`);
    const all = run.items || [], items = onlyItem ? [onlyItem] : all, bad = [];
    for (const it of items) for (const u of turnsOf(it)) if (u && u.error) bad.push([`${LABEL[it.provider] || it.provider} ${it.model}${it.rep ? ` #${it.rep}` : ''}${u === it ? '' : `（${u.kind === 'debate' ? '討論' : '続けての質問'}）`}`, u]);
    L.push(`回答${onlyItem ? '（このカードだけ）' : `${all.length}件のうち`}、エラー ${bad.length}件`);
    for (const [label, u] of bad) L.push(...kdUnitLines(label, u));
    if (!onlyItem && run.judge && Array.isArray(run.judge.judges)) for (const j of run.judge.judges) if (j && j.error) L.push(`■ 審査員 ${[j.provider, j.model].filter(Boolean).join(' ')}`, `  エラー: ${j.error}`);
  } else L.push('回答: まだありません');
  const st = $('#status') && $('#status').textContent;
  if (st) L.push(`画面の表示: ${st.slice(0, 200)}`);
  if (KD_ERRORS.length) {
    L.push(`画面で起きたエラー ${KD_ERRORS.length}件（新しい順）:`);
    for (const r of KD_ERRORS.slice().reverse()) L.push(`  ${new Date(r.at).toLocaleTimeString('ja-JP')} ${r.kind}: ${r.msg}`);
  }
  return kdMask(L.join('\n'));
}
async function kdCopy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove();
    return !!ok;
  } catch { return false; }
}
function kdShowBox(text) {
  let box = document.getElementById('kdiagBox');
  if (!box) {
    box = document.createElement('textarea'); box.id = 'kdiagBox'; box.readOnly = true; box.rows = 8;
    box.style.cssText = 'width:100%;box-sizing:border-box;margin:6px 0;font-size:12px';
    const st = $('#status'); if (st) st.after(box); else document.body.appendChild(box);
  }
  box.value = text; box.focus(); box.select();
}
async function kdCopyDiag(btn, onlyItem) {
  const text = kdReport(onlyItem), orig = btn.textContent;
  const ok = await kdCopy(text);
  if (ok) { const box = document.getElementById('kdiagBox'); if (box) box.remove(); }
  else kdShowBox(text);
  btn.textContent = ok ? 'コピーしました' : '下の文章を選んでコピーしてください';
  setTimeout(() => { btn.textContent = orig; }, 2500);
  return ok;
}
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('.errcopy') : null;
  if (!b) return;
  const card = b.closest('article.card');
  kdCopyDiag(b, (currentRun && (currentRun.items || []).find(x => x.card === card)) || null);
});
document.addEventListener('click', e => {
  const b = e.target && e.target.closest ? e.target.closest('.lowretry') : null;
  if (!b) return;
  const card = b.closest('article.card');
  const item = currentRun && (currentRun.items || []).find(x => x.card === card);
  const u = item && turnsOf(item).find(t => { const el = EL.get(t); return el && el.body.contains(b); });
  if (!u) return;
  exclusiveOperation(async () => {
    u._lowEffort = true;
    try { await runOne(u, new AbortController().signal); } finally { delete u._lowEffort; }
    if (currentRun) { await saveCurrent(); renderAfter(); }
  }, []);
});
(function kdAddButton() {
  const st = $('#status');
  if (!st || document.getElementById('kdiagCopy')) return;
  const b = document.createElement('button');
  b.type = 'button'; b.id = 'kdiagCopy'; b.className = 'link'; b.textContent = '診断をコピー';
  b.title = 'エラーの内容と状況をコピーします。このチャットに貼ると、原因を調べて直せます（APIキーは含みません）';
  b.dataset.testid = 'button-copy-diagnostic';
  b.addEventListener('click', () => kdCopyDiag(b, null));
  st.after(b);
})();
const BILL_ERR = /credit|クレジット|billing|insufficient|quota|subscription|サブスクリプション|支払|残高|payment|balance/i;
const BILL_KEY = 'kd_billing_err';
function billingLoad() { try { return JSON.parse(localStorage.getItem(BILL_KEY) || 'null') || {}; } catch (e) { return {}; } }
function billingNote(p, err) {
  const m = billingLoad();
  if (err && BILL_ERR.test(err)) m[p] = Date.now(); else delete m[p];
  try { localStorage.setItem(BILL_KEY, JSON.stringify(m)); } catch (e) {}
}
function billingRisk(provs) {
  const m = billingLoad(), now = Date.now();
  return [...provs].filter(p => m[p] && now - m[p] < 86400000).map(p => LABEL[p] || p);
}
const OUT_LIMIT = /出力.{0,6}上限|上限.{0,10}トークン|max[_ ]?tokens|max_output|output (?:token )?limit|incomplete/i;
function lowerEffort(p, o) {
  const r = {...o};
  if (p === 'gemini') { if (!r.level || r.level === 'XHIGH' || r.level === 'HIGH') r.level = 'MEDIUM'; return r; }
  if (r.effort === undefined || r.effort === '' || r.effort === 'high') r.effort = 'medium'; else delete r.effort;
  return r;
}
function lowRetryBtn(u) {
  const hit = u.error && u.error !== '停止しました' && (OUT_LIMIT.test(u.error) || (u.usage && u.usage.out >= 100000));
  return hit ? ' <button type="button" class="link lowretry" data-testid="button-retry-low-effort">努力レベルを下げて再実行</button>' : '';
}
const fmtSec = s => s >= 120 ? `${Math.floor(s / 60)}分${Math.round(s % 60)}秒` : `${s}秒`;
function metaParts(u, item) {
  const parts = [];
  if (u.seconds != null) parts.push(fmtSec(u.seconds));
  if (item.deep) parts.push('ディープリサーチ');
  if (u.opt) parts.push(u.opt);
  if (u.search === false) parts.push('検索なし');
  else if (u.searches) parts.push(`検索${u.searches}回`);
  if (u.usage && (u.usage.in != null || u.usage.out != null)) parts.push(`入力${u.usage.in ?? '?'} / 出力${u.usage.out ?? '?'}トークン`);
  const c = costOf(item.model, u.usage, u.at);
  if (c != null) { const y = c * 150; parts.push(`約 $${c >= 0.01 ? c.toFixed(3) : c >= 1e-5 ? +c.toPrecision(2) : '0.00001未満'}（${y >= 0.01 ? '約' + (+y.toPrecision(2)) + '円' : '0.01円未満'}）`); }
  return parts.join(' ・ ');
}
function paintResult(u) {
  const item = PARENT.get(u) || u, el = EL.get(u);
  if (!el) return;
  const {body, meta} = el;
  let html = u.thoughts && u.thoughts.trim()
    ? `<details class="thoughts"><summary>思考の要約（${u.thoughts.trim().length.toLocaleString()}文字）</summary><div>${md(u.thoughts.trim())}</div></details>` : '';
  html += u.text ? md(u.text) : '';
  if (u.pending) html += `<div class="pendbox"><span class="clock" aria-hidden="true"></span><span>バッチで処理中です（約半額）。結果は数分〜最大24時間後に届き、自動で表示されます。このページを閉じても大丈夫です。</span></div>`;
  if (u.error) html += `<p class="err">${esc(u.error)} <button type="button" class="link errcopy" data-testid="button-copy-error">エラーをコピー</button>${lowRetryBtn(u)}</p>`;
  if (u.notes && u.notes.length) html += `<p class="note">${u.notes.map(esc).join(' / ')}</p>`;
  if (u.sources && u.sources.length) {
    html += `<details class="srcs"><summary>参考にしたページ ${u.sources.length}件</summary><ol>` +
      u.sources.map(s => `<li><a href="${esc(safeSourceUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a></li>`).join('') + '</ol></details>';
  }
  body.innerHTML = html || '<span class="muted">（空の回答）</span>';
  body.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  body.querySelectorAll('table').forEach(t => {
    if (t.parentElement.classList.contains('tw')) return;
    const w = document.createElement('div'); w.className = 'tw'; t.replaceWith(w); w.appendChild(t);
  });
  meta.textContent = metaParts(u, item);
}
// 会話の履歴（このターンより前のやり取り）
function historyFor(item, u) {
  const ts = turnsOf(item), idx = ts.indexOf(u), h = [];
  for (let i = 0; i < idx; i++) {
    h.push({role: 'user', content: i === 0 ? currentRun.prompt : ts[i].sent});
    h.push({role: 'assistant', content: ts[i].text || '（回答なし）'});
  }
  return h;
}

async function runOne(u, signal) {
  const item = PARENT.get(u) || u, {body, meta} = EL.get(u);
  const isSub = u !== item;
  u.pending=false;delete u.batchId;delete u.bgId;delete u.bgDone;
  u.text = ''; u.error = null; u.notes = []; u.usage = null; u.seconds = null; u.thinking = false;
  u.searches = 0; u.sources = []; u.thoughts = ''; u._tp = 0; if (u.search == null) u.search = $('#searchToggle').checked;
  if (item.deep) u.search = true;
  if (u._lowEffort) u.notes.push('努力レベルを下げて再実行しました');
  u.at = Date.now();
  u.opt = item.provider === 'gemini' && item.deep ? '' : optLabel(item.provider);
  body.innerHTML = `<span class="spin"></span> <span class="muted">${item.deep ? 'ディープリサーチ中…（数分〜数十分かかります）' : '回答中…'}</span>`;
  meta.textContent = '';
  let painted=0,streamComplete=false;
  try {
    const r = await fetch(API + '/api/ask', {method: 'POST', signal, credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({provider: item.provider, model: item.model, prompt: isSub ? u.sent : currentRun.prompt,
        history: isSub ? historyFor(item, u) : [], search: u.search, deep: !!item.deep, bg: !!item.bg && !isSub, options: u._lowEffort ? lowerEffort(item.provider, optionsFor(item.provider)) : optionsFor(item.provider)})});
    if (!r.ok) { let m = `HTTP ${r.status}`; try { m = (await r.json()).detail || m; } catch {} throw new Error(m); }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      buf += dec.decode(value, {stream: true});
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!ln) continue;
        let ev; try { ev = JSON.parse(ln); } catch { continue; }
        if (ev.replace != null) { u.text = ev.replace; painted = -100; }   // 失敗した試行の分を取り消す
        if (ev.t) u.text += ev.t;
        if (ev.usage) u.usage = ev.usage;
        if (ev.note) u.notes.push(ev.note);
        if (ev.error) u.error = ev.error;
        if(ev.done){u.seconds=ev.seconds;streamComplete=true;}
        if (ev.bg) { u.bgId = ev.bg; saveCurrent(currentRun).catch(() => {}); }   // 実行IDを先に履歴へ保存する（閉じても、開き直せば結果を取りに行ける）
        if (ev.ping != null && !u.text) {
          const el = body.querySelector('.elapsed') || body.appendChild(Object.assign(document.createElement('span'), {className: 'muted elapsed'}));
          el.textContent = ev.ping >= 120 ? `（${Math.floor(ev.ping / 60)}分${ev.ping % 60}秒経過）` : `（${ev.ping}秒経過）`;
        }
        if (ev.th) u.thoughts += ev.th;
        if (ev.searches) u.searches = ev.searches;
        if (ev.sources) u.sources = ev.sources;
        if ((ev.phase || ev.searches) && !u.text) {
          if (ev.phase === 'thinking') u.thinking = true;
          const what = item.deep ? `ディープリサーチ中…${u.searches ? `（検索${u.searches}回）` : ''}（数分〜数十分かかります）`
            : u.searches ? `Web検索中…（${u.searches}回目）` : ev.phase === 'searching' ? 'Web検索中…' : '考え中…（思考型モデルは本文が出るまで時間がかかります）';
          body.innerHTML = `<span class="spin"></span> <span class="muted">${what}</span>`;
        }
      }
      if (!u.text && u.thoughts && u.thoughts.length - (u._tp || 0) > 40) {
        u._tp = u.thoughts.length;
        const tail = u.thoughts.slice(-400);
        body.innerHTML = `<span class="spin"></span> <span class="muted">${item.deep ? `ディープリサーチ中…${u.searches ? `（検索${u.searches}回）` : ''}` : '考え中…'}</span><div class="thlive">${esc(tail)}</div>`;
      }
      if (!u.text) { if (painted < 0) painted = 0; }
      else if (Math.abs(u.text.length - painted) > 40 || u.error || painted < 0) {
        painted = u.text.length;
        body.innerHTML = md(u.text) + '<span class="spin"></span>';
      }
    }
    if (u.bgId && streamComplete && !(u.error && BG_CUT.test(u.error))) u.bgDone = true;
    if(!streamComplete)throw Error('完了通知の前に通信が終了しました。途中の回答です。');
  } catch (e) {
    u.error = signal.aborted ? '停止しました'
      : /load failed|failed to fetch|network|networkerror/i.test(e.message)
        ? `通信が途中で切れました（${e.message}）。「再実行」で答え直せます。`
        : e.message;
  }
  if (u.bgId && !u.bgDone && !signal.aborted && u.error && BG_CUT.test(u.error)) await resumeBgUnit(u, signal);   // 画面は開いたまま通信だけ切れたとき（iPhoneで画面が消えたときなど）
  delete u._tp;
  if (!signal.aborted) billingNote(item.provider, u.error);
  paintResult(u);
}
async function runPool(units, signal, onDone) {
  const queue = [...units];
  await Promise.all(Array.from({length: Math.min(CONCURRENCY, queue.length)}, async () => {
    while (queue.length && !signal.aborted) { const u = queue.shift(); await runOne(u, signal); onDone && onDone(); }
  }));
  queue.forEach(u => { u.error = '停止しました'; paintResult(u); });
}

// ---------- あとで安く（各社のバッチ処理） ----------
// 急がない質問・評価を各社のバッチに送る（約半額）。結果は画面を開いているときに受け取って反映する
const BATCH_PROVS = ['openai', 'anthropic', 'gemini', 'mistral'];
// 「閉じても続ける」: OpenAI・Geminiは各社のバックグラウンド実行、Claude・Mistralはバッチ。Grok・DeepSeekは対応する仕組みがない
const BG_NATIVE = ['openai', 'gemini'], BG_BATCH = ['anthropic', 'mistral'];
function hasPending(run) {
  return !!run && (run.items.some(it => it.pending) || !!(run.judge && run.judge.judges.some(j => j.pending)));
}
function applyEvents(u, events) {
  u.text = ''; u.thoughts = ''; u.notes = u.notes || []; u.sources = []; u.searches = 0; u.error = null;
  for (const ev of events || []) {
    if (ev.replace != null) u.text = ev.replace;
    if (ev.t) u.text += ev.t;
    if (ev.th) u.thoughts = (u.thoughts || '') + ev.th;
    if (ev.usage) u.usage = ev.usage;
    if (ev.note) u.notes.push(ev.note);
    if (ev.error) u.error = ev.error;
    if (ev.searches) u.searches = ev.searches;
    if (ev.sources) u.sources = ev.sources;
    if (ev.done) u.seconds = ev.seconds;
  }
}
// 回答をバッチで送る。すぐに実行するもの（バッチ非対応の会社・送信失敗）を返す
async function submitAnswerBatch(run, only) {
  const search = $('#searchToggle').checked;
  run.items.forEach(it => { it.search = search; it.at = Date.now(); it.opt = optLabel(it.provider); it.notes = []; it.text = ''; });
  const cand = run.items.filter(it => BATCH_PROVS.includes(it.provider) && (!only || only.includes(it.provider)));
  if (!cand.length) return run.items;
  $('#status').textContent = 'バッチで送信しています…';
  await saveCurrent(run);
  if (!run.id) return run.items;
  let r;
  try {
    r = await api('/api/batch', {method: 'POST', body: JSON.stringify({run_id: run.id, kind: 'answer', items: run.items.map((it, i) => ({
      key: String(i), provider: it.provider, model: it.model, prompt: run.prompt, search, options: optionsFor(it.provider)})).filter(x => !only || only.includes(x.provider))})});
  } catch (e) {
    run.items.forEach(it => it.notes.push('バッチで送れなかったため、すぐに実行しました'));
    return run.items;
  }
  const later = new Set();
  for (const job of r.jobs) for (const k of job.keys) {
    const it = run.items[+k];
    if (job.status === 'pending') { it.pending=true;it.batch=true;it.batchId=job.id; later.add(it); paintResult(it); }
    else it.notes.push((job.note || 'バッチの送信に失敗しました') + '。すぐに実行しました');
  }
  const reason = Object.fromEntries((r.skipped || []).map(x => [x.key, x.reason]));
  run.items.forEach((it, i) => { if (reason[i]) it._skipNote = reason[i]; });
  await saveCurrent(run);
  return run.items.filter(it => !later.has(it));
}
// 結果が届いているか確かめて反映する
async function checkBatches(run){
 if(!run||!run.id)return false;let list;try{list=(await api(`/api/batch?run_id=${run.id}&check=1`)).batches;}catch{return false;}
 let changedA=false,changedJ=false;const ack=[],acceptedUnits=[];
 for(const b of list){if(b.status==='pending'||b.applied)continue;let accepted=false;
 for(const[k,res]of Object.entries(b.results||{})){
 const unit=b.kind==='answer'?run.items[+k]:b.kind==='judge'&&run.judge?run.judge.judges[+k]:null;if(!unit||!unit.pending)continue;
 if(unit.batchId!=null?String(unit.batchId)!==String(b.id):list.filter(x=>!x.applied&&x.kind===b.kind&&x.results&&k in x.results).length!==1)continue;
 unit.pending=false;acceptedUnits.push(unit);accepted=true;
 if(res.error){unit.error='バッチ: '+res.error;unit.notes=unit.notes||[];}else applyEvents(unit,res.events);
 if(b.kind==='answer'){changedA=true;if(run===currentRun)paintResult(unit);}else{delete unit.sources;delete unit.searches;finishJudge(run.judge,unit);changedJ=true;}
 }if(accepted)ack.push(b.id);}
 try{if(changedA)await saveCurrent(run);if(changedJ)await api(`/api/runs/${run.id}/judge`,{method:'PUT',body:JSON.stringify({judge:run.judge})});}
 catch(e){for(const unit of acceptedUnits)unit.pending=true;throw e;}
 for(const id of ack)await api(`/api/batch/${id}/applied`,{method:'POST'});
 if((changedA||changedJ)&&run===currentRun){renderAfter();if(!hasPending(run))$('#status').textContent='バッチの結果が届きました（履歴に保存しました）';}
 refreshBatchInfo();if(hasPending(run))watchBatches(run);return changedA||changedJ;
}
let bTimer = null;
function watchBatches(run) {
  clearTimeout(bTimer);
  bTimer = setTimeout(() => { if (run === currentRun) checkBatches(run); }, 20000);
}
// 画面上部のお知らせ（他の質問のバッチ待ち・結果あり）
async function refreshBatchInfo() {
  let list;
  try { list = (await api('/api/batch')).batches; } catch { return; }
  const box = $('#batchInfo');
  const runs = new Map();
  for (const b of list) {
    const r = runs.get(b.run_id) || {id: b.run_id, prompt: b.prompt || '', pending: 0, ready: 0};
    if (b.status === 'pending') r.pending += b.keys.length; else r.ready += b.keys.length;
    runs.set(b.run_id, r);
  }
  const rs = [...runs.values()].filter(r => !(currentRun && currentRun.id === r.id && !r.ready));
  if (!rs.length) { box.hidden = true; return; }
  const pend = rs.reduce((n, r) => n + r.pending, 0), ready = rs.filter(r => r.ready);
  box.hidden = false;
  box.innerHTML = `<b>あとで安く</b>：${pend ? `処理中 ${pend}件` : ''}${pend && ready.length ? ' ・ ' : ''}${ready.length ? `結果が届いた質問 ${ready.length}件` : ''}` +
    ready.slice(0, 3).map(r => `<button data-bopen="${r.id}" data-testid="button-batch-open-${r.id}">「${esc(r.prompt.slice(0, 18))}${r.prompt.length > 18 ? '…' : ''}」を開く</button>`).join('');
  box.querySelectorAll('[data-bopen]').forEach(b => b.onclick = () => openRun(+b.dataset.bopen));
}
setInterval(refreshBatchInfo, 120000);

// ---------- 確認ダイアログ（ブラウザ標準の confirm は環境によって出ないため画面内に出す） ----------
function askConfirm(msg, okLabel = '実行する') {
  return new Promise(res => {
    const d = document.createElement('div'); d.className = 'modal';
    d.innerHTML = `<div class="mbox" role="dialog" aria-modal="true" aria-label="確認"><p>${esc(msg)}</p><div class="row"><button class="primary" data-ok data-testid="button-confirm-ok">${esc(okLabel)}</button><button data-cancel data-testid="button-confirm-cancel">やめる</button></div></div>`;
    document.body.appendChild(d);
    const done = v => { d.remove(); document.removeEventListener('keydown', onKey); res(v); };
    const onKey = e => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', onKey);
    d.querySelector('[data-ok]').onclick = () => done(true);
    d.querySelector('[data-cancel]').onclick = () => done(false);
    d.onclick = e => { if (e.target === d) done(false); };
    d.querySelector('[data-ok]').focus();
  });
}

// ---------- 実行 ----------
let currentRun = null;
const pickUnit = u => { const {provider, model, text, error, usage, seconds, notes, search, searches, sources, thoughts, opt, rep, at, prompt, sent, kind, label, pending, batch,batchId,autoRetry,bg,bgId,bgDone}=u;
  return {provider, model, text, error, usage, seconds, notes, search, searches, sources, thoughts, opt, rep, at, prompt, sent, kind, label, pending, batch,batchId,autoRetry,bg,bgId,bgDone}; };
const serItem = it => ({...pickUnit(it), deep: !!it.deep, follow: (it.follow || []).map(pickUnit)});
const saveQueues=new WeakMap();
function saveCurrent(run=currentRun){if(!run)return Promise.resolve();const next=(saveQueues.get(run)||Promise.resolve()).catch(()=>{}).then(()=>saveCurrentImpl(run));saveQueues.set(run,next);return next;}
async function saveCurrentImpl(run=currentRun){
  if (!run) return;
  const results = run.items.map(serItem);
  try {
    if (!run.id) {
      const r = await api('/api/runs', {method: 'POST', body: JSON.stringify({prompt: run.prompt, results, extra: {repeat: run.repeat || 1}})});
      run.id = r.id; if (!run.genre) run.genre = r.genre;
      if (run === currentRun) renderRunbar();
    } else await api(`/api/runs/${run.id}/data`, {method: 'PUT', body: JSON.stringify({results})});
  }catch(e){$('#status').textContent='履歴の保存に失敗しました: '+e.message;throw e;}
}
function saveExtra(extra,run=currentRun){
  if (run && run.id) return api(`/api/runs/${run.id}/data`, {method: 'PUT', body: JSON.stringify({extra})});
}

async function runAll(...args){return exclusiveOperation(runAllImpl,args);}
async function runAllImpl() {
  const prompt = $('#prompt').value.trim();
  if (!prompt) return $('#prompt').focus();
  let items = [...selected].map(k => { const i = k.indexOf(':'); return {provider: k.slice(0, i), model: k.slice(i + 1)}; })
    .filter(x => LABEL[x.provider]);
  const deep = $('#deepToggle').checked;
  if (deep && items.length) {
    // Geminiは選んだモデルに関係なく専用エージェントが調査するので1つにまとめる
    const agent = (opts.gemini || {}).drAgent === 'max' ? 'deep-research-max-preview-04-2026' : 'deep-research-preview-04-2026';
    const g = items.findIndex(x => x.provider === 'gemini');
    items = items.filter((x, i) => x.provider !== 'gemini' || i === g).map(x => x.provider === 'gemini' ? {provider: 'gemini', model: agent} : x);
    items.forEach(x => { x.deep = true; x.search = true; });
    if (!await askConfirm(`ディープリサーチで${items.length}件を実行します。1件あたり数分〜数十分かかり、料金も通常よりかなり高くなります（数百円〜千円程度になることがあります）。実行しますか？`)) return;
  }
  if (!items.length) { $('#setup').hidden = false; $('#history').hidden = true; $('#status').textContent = '設定でモデルを選んでください'; return; }
  const missing = [...new Set(items.filter(x => !state.keys[x.provider]).map(x => LABEL[x.provider]))];
  if (missing.length) { $('#setup').hidden = false; $('#status').textContent = `${missing.join('・')}のキーが未登録です`; return; }
  const risky = billingRisk(new Set(items.map(x => x.provider)));
  if (risky.length && !await askConfirm(risky.join('・') + 'は、前回の実行で料金やクレジットに関するエラーが出ました。今回も失敗するかもしれません。このまま実行しますか？')) return;
  // 同じモデルを複数回（ブレを見る）。ディープリサーチは1回だけ
  const repeat = deep ? 1 : Math.max(1, Math.min(5, +$('#repeatSel').value || 1));
  if (repeat > 1) items = items.flatMap(x => Array.from({length: repeat}, (_, i) => ({...x, rep: i + 1})));

  $('#setup').hidden = true; $('#history').hidden = true;
  currentRun = {prompt, items, repeat, at: Date.now()};
  hideAfter();
  const grid = $('#results'); grid.innerHTML = '';
  items.forEach(it => grid.appendChild(makeCard(it)));
  controller = new AbortController();
  $('#runBtn').disabled = true; $('#stopBtn').disabled = false;
  let now = items;
  const bgOn = !deep && !$('#batchToggle').checked && $('#bgToggle').checked;
  if (bgOn) items.forEach(it => {
    if (BG_NATIVE.includes(it.provider)) it.bg = true;
    else if (!BG_BATCH.includes(it.provider)) it._skipNote = `${LABEL[it.provider]}には閉じても続ける仕組みがないため、通常どおり実行します（実行中にブラウザを閉じると途中で切れます）`;
  });
  if (!deep && $('#batchToggle').checked) now = await submitAnswerBatch(currentRun);
  else if (bgOn) now = await submitAnswerBatch(currentRun, BG_BATCH);
  let done = 0; $('#status').textContent = now.length ? `0 / ${now.length}` : '';
  await saveCurrent(currentRun);
  await runPool(now,controller.signal,()=>{$('#status').textContent=`${++done} / ${now.length}`;saveCurrent(currentRun).catch(e=>{$('#status').textContent='途中保存に失敗: '+e.message;});});
  items.forEach(it => { if (it._skipNote) { (it.notes = it.notes || []).push(it._skipNote); delete it._skipNote; paintResult(it); } });
  $('#runBtn').disabled = false; $('#stopBtn').disabled = true;
  await saveCurrent();
  const pend = items.filter(it => it.pending).length;
  $('#status').textContent = pend ? `${pend}件をバッチで送信しました（約半額・結果は最大24時間後）${now.length ? `・${now.length}件はすぐに実行しました` : ''} ・ 履歴に保存しました`
    : $('#status').textContent + ' ・ 履歴に保存しました';
  renderAfter();
  if (pend) watchBatches(currentRun);
}
$('#runBtn').onclick = runAll;
$('#stopBtn').onclick = () => controller && controller.abort();
$('#prompt').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runAll(); });

// ---------- AIによる評価 ----------
// 回答者名を伏せ、審査員ごとに並び順を入れ替えて採点させる。自社モデルの回答は集計から外せる（自己ひいき対策）
const CRIT = [['accuracy', '正確さ'], ['instruction', '指示への従い方'], ['coverage', '網羅性'], ['clarity', '分かりやすさ'], ['usefulness', '実用性']];
let jcfg = {judges: [], search: false, excludeSelf: true, focus: ''};
let jTimer, jController = null;
function saveJcfg() {
  clearTimeout(jTimer);
  jTimer = setTimeout(() => api('/api/judgecfg', {method: 'POST', body: JSON.stringify({judge: jcfg})}).catch(() => {}), 400);
}
const modelName = (p, id) => { const m = (state.models[p] || []).find(x => x.id === id); return m ? prettyName(p, m) : id; };
const aName = a => (DR_AGENTS[a.model] || modelName(a.provider, a.model)) + (a.rep ? ` #${a.rep}` : '');
// 評価・分析・統合に渡す「質問」。続けて質問した場合はその内容も添える
function promptCtx(run) {
  const fu = [...new Set(run.items.flatMap(it => (it.follow || []).filter(s => s.kind === 'followup').map(s => s.prompt)))];
  const deb = run.items.some(it => (it.follow || []).some(s => s.kind === 'debate'));
  let t = run.prompt;
  if (fu.length) t += '\n\n（その後に続けて聞いたこと）\n' + fu.map(x => '- ' + x).join('\n') + '\n※ 各回答は、最後の質問までを踏まえた最新の回答です。';
  if (deb) t += '\n※ 各回答は、他のAIとの討論を経て修正された最終版です。';
  return t;
}
function anonymize(t, a) {
  for (const nm of [a.model, modelName(a.provider, a.model)]) if (nm) t = t.split(nm).join('（モデル名）');
  return t;
}
const letter = i => String.fromCharCode(65 + i);
function shuffle(n) { const a = [...Array(n).keys()]; for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

async function askStream(req,signal,onEv){
 const r=await fetch(API+'/api/ask',{method:'POST',signal,credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(req)});if(!r.ok){let msg=`HTTP ${r.status}`;try{msg=(await r.json()).detail||msg;}catch{}throw Error(msg);}
 const rd=r.body.getReader(),dec=new TextDecoder();let buf='',complete=false;const eat=line=>{if(!line.trim())return;const ev=JSON.parse(line);if(ev.done)complete=true;onEv(ev);};
 try{for(;;){const{value,done}=await rd.read();if(done){buf+=dec.decode();break;}buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\n'))>=0){eat(buf.slice(0,i));buf=buf.slice(i+1);}}if(buf.trim())eat(buf);if(!complete)throw Error('完了通知の前に通信が終了しました。途中の回答です。');}finally{try{rd.releaseLock();}catch{}}
}

function judgePrompt(prompt, answers, cfg) {
  const lines = [
    'あなたは公平で厳格な審査員です。以下の【質問】に対する複数のAIの回答を評価してください。',
    '回答者の名前は伏せてあり、並び順もランダムです。並び順・文章の長さ・書き方の好みに左右されず、内容の質だけで評価してください。長いだけの回答や、根拠のない断定は減点してください。',
    cfg.search ? '必要に応じてWeb検索で重要な事実を確認してから評価してください。'
      : 'Web検索は使えません。あなたの知識で確かめられない事実は「未確認」として扱い、確かめられないことだけを理由に大きく減点しないでください。明らかな誤りや矛盾は減点してください。',
  ];
  if (cfg.focus && cfg.focus.trim()) lines.push('', '【特に重視すること】', cfg.focus.trim());
  lines.push('', '【評価の観点】（各1〜10点、10が最高）',
    '- accuracy 正確さ：事実の誤りや根拠のない断定がないか',
    '- instruction 指示への従い方：質問の条件・形式・制約をどれだけ守っているか',
    '- coverage 網羅性：必要な情報が漏れなく含まれているか',
    '- clarity 分かりやすさ：構成と読みやすさ',
    '- usefulness 実用性：実際に役立ち、次の行動につながるか',
    '- overall 総合：上記を踏まえた総合評価（単純平均でなくてよい）',
    '', 'まず各回答をよく読み比べてから、最後に次の形式のJSONだけを ```json と ``` で囲んで出力してください。',
    '{"answers":{"A":{"accuracy":8,"instruction":7,"coverage":6,"clarity":8,"usefulness":7,"overall":7,"good":"良い点（日本語1〜2文）","bad":"問題点・改善点（日本語1〜2文）"}},"ranking":["A","B"],"summary":"全体の総評（日本語2〜4文）"}',
    `回答は ${answers.map((_, i) => letter(i)).join('・')} の${answers.length}件です。すべての回答に点を付け、ranking には良い順にすべて並べてください。`,
    '', '【質問】', '<<<', prompt, '>>>');
  answers.forEach((a, i) => {
    const t = anonymize(a.text, a);
    lines.push('', `【回答${letter(i)}】`, '<<<', t);
    if (a.sources && a.sources.length) lines.push('', '（この回答が参照したページ）', ...a.sources.slice(0, 40).map(s => `- ${s.title || ''} ${s.url}`));
    lines.push('>>>');
  });
  return lines.join('\n');
}
const SALVAGE_NOTE = '出力の形式が一部崩れていたため、読み取れた点数とコメントから採点を復元しました（崩れた箇所のコメントは欠けている場合があります）';
function parseJudge(text) {
  if (typeof text !== 'string' || text.length > 2000000) return null;
  let parsedAnswers = false;
  const candidates = [];
  const stack = []; let quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"' && stack.length) { quoted = true; continue; }
    if (ch === '{') stack.push(i);
    else if (ch === '}' && stack.length) {
      const start = stack.pop();
      if (candidates.length < 1000) candidates.push(text.slice(start, i + 1));
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(candidates[i]);
      if (!j || !j.answers || typeof j.answers !== 'object' || Array.isArray(j.answers)) continue;
      parsedAnswers = true;
      const entries = Object.entries(j.answers);
      if (!entries.length || !entries.every(([k,v]) => /^[A-Z]$/.test(k) && v && typeof v === 'object' && !Array.isArray(v) &&
          ['accuracy','instruction','coverage','clarity','usefulness','overall'].every(c => v[c] == null ||
            (['number','string'].includes(typeof v[c]) && String(v[c]).trim() !== '' && Number.isFinite(Number(v[c])))) &&
          v.overall != null)) continue;
      if (j.ranking != null && (!Array.isArray(j.ranking) || !j.ranking.every(k => typeof k === 'string' && Object.hasOwn(j.answers, k)))) continue;
      return j;
    } catch {}
  }
  return parsedAnswers ? null : salvageJudge(text);
}
// 小さいモデルの出力は、JSONが1か所だけ壊れていることがある（引用符の抜け・余計な記号など）。
// 形式が正しいJSONが1つも読めなかったときに限り、各回答の点数を1つずつ拾って採点を復元する。
// 点数は数字として読み取れたものだけを使い、総合点（overall）が読めない回答が1つでもあれば復元しない。出力が途中で切れているときも復元しない。
function salvageJudge(text) {
  const body = text.trim().replace(/```\s*$/, '').trim();
  if (!body.endsWith('}')) return null;
  const a0 = body.search(/"answers"\s*:\s*\{/);
  if (a0 < 0) return null;
  const rk = body.lastIndexOf('"ranking"');
  const area = body.slice(a0, rk > a0 ? rk : body.length);
  const heads = [...area.matchAll(/"([A-Z])"\s*:\s*\{/g)];
  if (!heads.length) return null;
  const str = s => { try { return JSON.parse('"' + s.replace(/\r/g, '').replace(/\n/g, '\\n') + '"'); } catch { return s; } };
  const answers = {};
  for (let i = 0; i < heads.length; i++) {
    const key = heads[i][1];
    if (Object.hasOwn(answers, key)) return null;
    const block = area.slice(heads[i].index + heads[i][0].length, i + 1 < heads.length ? heads[i + 1].index : area.length);
    const v = {};
    for (const c of ['accuracy','instruction','coverage','clarity','usefulness','overall']) {
      const m = new RegExp('"' + c + '"\\s*:\\s*"?(-?\\d+(?:\\.\\d+)?)').exec(block);
      if (m) v[c] = Number(m[1]);
    }
    if (v.overall == null) return null;
    for (const c of ['good', 'bad']) {
      const m = new RegExp('"' + c + '"\\s*:\\s*"?((?:[^"\\\\]|\\\\.)*)').exec(block);
      v[c] = m ? str(m[1].trim()) : '';
    }
    answers[key] = v;
  }
  let ranking;
  if (rk > a0) {
    const r = /"ranking"\s*:\s*\[([^\]]*)\]/.exec(body.slice(rk));
    if (r) {
      ranking = [...new Set([...r[1].matchAll(/"([A-Z])"/g)].map(m => m[1]))];
      if (!ranking.every(k => Object.hasOwn(answers, k))) return null;
    }
  }
  let summary = '';
  const sk = body.lastIndexOf('"summary"');
  if (sk > a0) {
    const rest = body.slice(sk + 9).replace(/^\s*:\s*/, '');
    if (rest.startsWith('"')) { const m = /^"((?:[^"\\]|\\.)*)"/.exec(rest); if (m) summary = str(m[1]); }
    else if (rest.startsWith('{')) summary = [...rest.matchAll(/:\s*"((?:[^"\\]|\\.)*)"/g)].map(m => str(m[1])).join('\n');
  }
  return {answers, ranking, summary, salvaged: true};
}
const sc=v=>{if(v==null||v===''||typeof v==='boolean')return null;const n=Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : null; };

function judgeEligible() { return currentRun ? currentRun.items.filter(it => lastDone(it)) : []; }

function judgeOptionsHtml(p, cur) {
  const fams = organize(p, true).families.filter(F => !F.key.startsWith('zz'));
  let h = `<option value="">使わない</option>`;
  for (const F of fams) {
    h += `<optgroup label="${esc(F.label)}">` + F.groups.map(g => {
      const id = g.main.id, t = g.tier != null ? `［${TIER_NAMES[g.tier]}］` : '';
      return `<option value="${esc(id)}" ${cur === id ? 'selected' : ''}>${esc(prettyName(p, g.main))} ${t}</option>`;
    }).join('') + '</optgroup>';
  }
  return h;
}
function renderJudge() {
  const sec = $('#judge');
  const elig = judgeEligible();
  if (!currentRun || !elig.length) { sec.hidden = true; return; }
  sec.hidden = false;
  const provs = PROVIDERS.filter(p => state.keys[p] && (state.models[p] || []).length);
  const cur = p => (jcfg.judges.find(k => k.startsWith(p + ':')) || '').slice(p.length + 1);
  const chars = elig.reduce((n, it) => n + finalText(it).length, 0) + currentRun.prompt.length;
  const multi = elig.some(it => (it.follow || []).some(s => s.text));
  sec.innerHTML = `<h2>AIによる評価</h2>
    <p class="muted">選んだモデルが審査員になり、回答を「正確さ・指示への従い方・網羅性・分かりやすさ・実用性・総合」で10点満点で採点します。回答者の名前は伏せ、並び順も審査員ごとに入れ替えます。${multi ? '続けて質問・討論をした場合は、各モデルの最新の回答（討論後は修正後の回答）を評価します。' : ''}</p>
    <div class="jpick">${provs.map(p => `<label>${LABEL[p]}<select data-jp="${p}" data-testid="select-judge-${p}">${judgeOptionsHtml(p, cur(p))}</select></label>`).join('')}</div>
    <div class="presets" role="group" aria-label="審査員をまとめて選ぶ">
      <span class="muted sl" title="まとめて選んだままなら、新しいモデルやキーを追加した会社にも自動で追従します">まとめて選ぶ（自動追従）</span>
      <button data-jpreset="flagship" data-testid="button-jpreset-flagship">各社の最上位<small>精度重視・高い</small></button>
      <button data-jpreset="balance" data-testid="button-jpreset-balance">各社のバランス型<small>おすすめ</small></button>
      <button data-jpreset="cheap" data-testid="button-jpreset-cheap">各社の最安値<small>お試し</small></button>
    </div>
    <div class="row jopts">
      <label><input type="checkbox" id="jSelf" ${jcfg.excludeSelf ? 'checked' : ''} data-testid="checkbox-judge-exclude-self"> 自社モデルの回答は集計から除く（自己ひいき対策）</label>
      <label><input type="checkbox" id="jSearch" ${jcfg.search ? 'checked' : ''} data-testid="checkbox-judge-search"> 審査員もWeb検索で事実確認する（時間と料金が増えます）</label>
      <label title="OpenAI・Claude・Gemini・Mistralの審査員はバッチ処理に回して約半額にします。Grok・DeepSeekはすぐに実行します"><input type="checkbox" id="jBatch" ${jcfg.batch ? 'checked' : ''} data-testid="checkbox-judge-batch"> あとで安く評価する（約半額・結果は最大24時間後）</label>
    </div>
    <label class="jfocus">特に重視すること（任意）<textarea id="jFocus" rows="2" placeholder="例: 子ども2人が本当に楽しめるか、情報の正確さと出典を最重視" data-testid="input-judge-focus">${esc(jcfg.focus || '')}</textarea></label>
    <div class="row">
      <button class="primary" id="jRun" data-testid="button-judge-run">評価する</button>
      <button id="jStop" disabled data-testid="button-judge-stop">停止</button>
      <button id="jReparse" data-testid="button-judge-reparse">保存済みの採点を再解析（通信なし）</button>
      <button id="jRetryFailed" data-testid="button-judge-retry-failed">エラーの審査員だけやり直す</button>
      <span class="muted" id="jStatus">${elig.length}件の回答（${chars >= 10000 ? '約' + Math.round(chars / 10000).toLocaleString() + '万' : chars.toLocaleString()}文字）を各審査員に読ませます</span>
    </div>
    <div id="jOut"></div>`;
  sec.querySelectorAll('[data-jp]').forEach(s => s.onchange = () => {
    const p = s.dataset.jp;
    jcfg.judges = jcfg.judges.filter(k => !k.startsWith(p + ':'));
    if (s.value) jcfg.judges.push(p + ':' + s.value);
    jcfg.judgeSet = null; saveJcfg(); markJPreset();
  });
  sec.querySelectorAll('[data-jpreset]').forEach(b => b.onclick = () => {
    jcfg.judges = presetKeys(b.dataset.jpreset); jcfg.judgeSet = b.dataset.jpreset;
    saveJcfg(); renderJudge();
  });
  $('#jSelf').onchange = e => { jcfg.excludeSelf = e.target.checked; saveJcfg(); if (currentRun.judge) paintJudge(currentRun.judge); };
  $('#jSearch').onchange = e => { jcfg.search = e.target.checked; saveJcfg(); };
  $('#jBatch').onchange = e => { jcfg.batch = e.target.checked; saveJcfg(); };
  $('#jFocus').oninput = e => { jcfg.focus = e.target.value; saveJcfg(); };
  $('#jReparse').onclick = () => exclusiveOperation(reparseSavedJudge, []);
  $('#jRetryFailed').onclick = () => exclusiveOperation(retryFailedJudges, []);
  $('#jRun').onclick = runJudge;
  $('#jStop').onclick = () => jController && jController.abort();
  markJPreset();
  if (currentRun.judge) paintJudge(currentRun.judge);
}
function markJPreset() {
  document.querySelectorAll('[data-jpreset]').forEach(b => {
    const keys = presetKeys(b.dataset.jpreset);
    const on = keys.length > 0 && keys.length === jcfg.judges.length && keys.every(k => jcfg.judges.includes(k));
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  });
  const btn = $('#jRun'); if (btn) btn.textContent = jcfg.judges.length ? `評価する（審査員${jcfg.judges.length}人）` : '評価する';
}

// 審査員は全員を同時に実行する（1人ずつだと、人数に比例して待ち時間が増えるため）。各審査員の失敗はそれぞれの中で記録され、ほかの審査員を止めない。想定外の失敗があれば、全員が終わってから知らせる
async function runJudgesInOrder(judges, fn) {
  const rs = await Promise.allSettled(judges.map(judge => Promise.resolve().then(() => fn(judge))));
  const bad = rs.find(r => r.status === 'rejected');
  if (bad) throw bad.reason;
}
async function reparseSavedJudge() {
  const run = currentRun;
  if (!run || !run.judge) return;
  const next = JSON.parse(JSON.stringify(run.judge)); let repaired = 0;
  for (const j of next.judges || []) {
    if (!j.error || !j.error.startsWith('採点結果を読み取れませんでした') || !j.text || !Array.isArray(j.perm)) continue;
    const parsed = parseJudge(j.text);
    if (!parsed || Object.keys(parsed.answers).length !== j.perm.length ||
        !j.perm.every((_, i) => Object.hasOwn(parsed.answers, letter(i)))) continue;
    delete j.error;
    finishJudge(next, j);
    if (!j.error && j.scores) repaired++;
  }
  if (!repaired) { $('#jStatus').textContent = '再解析できる採点がありません。「審査員の出力」の内容を確認してください（APIへの再送信はしていません）'; return; }
  if (run.id) await api(`/api/runs/${run.id}/judge`, {method:'PUT',body:JSON.stringify({judge:next})});
  run.judge = next; paintJudge(next);
  $('#jStatus').textContent = `${repaired}人分の保存済み採点を再解析しました（APIへの再送信なし）`;
}

// ---------- 閉じても続ける：各社のバックグラウンド実行の結果を、IDで取りに行く ----------
// 質問は送り直さない（二重に課金されない）。結果が出ていなければ、出るまで待つ（「停止」で待つのをやめても、実行は続く）
const BG_CUT = /load failed|failed to fetch|networkerror|network error|接続エラー|通信が途中で切れました|完了通知の前/i;
const bgResumable = u => !!(u && u.bgId && !u.bgDone && (!u.error || BG_CUT.test(u.error)));
const bgItems = run => run && run.id && Array.isArray(run.items) ? run.items.filter(it => it && !it.deep && bgResumable(it)) : [];
async function resumeBgUnit(u, signal) {
  const item = PARENT.get(u) || u, el = EL.get(u);
  u.error = null; u.text = ''; u.sources = []; u.thoughts = '';
  u.notes = (Array.isArray(u.notes) ? u.notes : []).filter(n => !/バックグラウンド/.test(n));
  if (el) el.body.innerHTML = '<span class="spin"></span> <span class="muted">バックグラウンドの結果を取得しています…</span>';
  let complete = false, failure = '';
  try {
    await askStream({provider: item.provider, model: item.model, resume: u.bgId}, signal, ev => {
      if (ev.t) u.text += ev.t;
      if (ev.usage) u.usage = ev.usage;
      if (ev.note) u.notes.push(ev.note);
      if (ev.error) u.error = ev.error;
      if (ev.searches) u.searches = ev.searches;
      if (ev.sources) u.sources = ev.sources;
      if (ev.done) complete = true;
    });
  } catch (e) { failure = e.message || String(e); }
  if (complete && !(u.error && BG_CUT.test(u.error))) { u.bgDone = true; u.notes.push('閉じても続ける機能で、バックグラウンドの結果を取得しました'); }
  else if (signal && signal.aborted) { u.error = null; u.notes.push('取得を中断しました（バックグラウンドの実行は続いています。履歴を開き直すと取得できます）'); }
  else u.error = `通信が途中で切れました（${failure || u.error || '不明'}）。バックグラウンドの実行は続いています。履歴を開き直すと結果を取得します`;
  paintResult(u);
}
async function resumeBg(...args){return exclusiveOperation(resumeBgImpl,args);}
async function resumeBgImpl(run) {
  if (!run || run !== currentRun) return;
  const items = bgItems(run);
  if (!items.length) return;
  controller = new AbortController();
  $('#runBtn').disabled = true; $('#stopBtn').disabled = false;
  $('#status').textContent = `バックグラウンドで実行していた回答${items.length}件の結果を取得しています…（停止しても実行は続きます）`;
  await Promise.all(items.map(async u => { await resumeBgUnit(u, controller.signal); saveCurrent(run).catch(() => {}); }));
  await saveCurrent(run);
  const left = bgItems(run).length;
  $('#status').textContent = left ? `${items.length - left}件の結果を取得しました（${left}件は、まだ届いていません） ・ 履歴に保存しました` : `バックグラウンドの結果${items.length}件を取得しました ・ 履歴に保存しました`;
  renderAfter();
}
// ---------- あとで安く：すぐに実行する分（Grok・DeepSeekなど）が、画面を閉じて途中で切れたときのやり直し ----------
// 次に履歴を開いたときに、1件につき1回だけ自動でやり直す（切れる前の分と合わせて、二重に課金されることがある）
const CUT_RE = /load failed|failed to fetch|networkerror|通信が途中で切れました|完了通知の前に通信が終了/i;
const RESUME_WAIT = 15 * 60 * 1000;
const RESUME_NOTE = '通信が途中で切れたため、履歴を開いたときに自動でやり直しました（切れる前の分の料金が別にかかっている場合があります）';
function cutUnit(u, done, startedAt) {
  if (!u || u.batch || u.pending || (u.autoRetry || 0) >= 1) return false;
  if (u.error) return CUT_RE.test(u.error);
  return !done && Date.now() - (startedAt || 0) > RESUME_WAIT;
}
function interruptedItems(run) {
  if (!run || !run.id || !Array.isArray(run.items) || !run.items.some(it => it && it.batch)) return [];
  return run.items.filter(it => it && !it.deep && !it.bgId && !(it.follow || []).length && cutUnit(it, !!(it.text && it.text.trim()), it.at || run.at));
}
function interruptedJudges(run) {
  const J = run && run.judge;
  if (!run || !run.id || !J || !Array.isArray(J.judges) || !Array.isArray(J.answers) || !((J.cfg && J.cfg.batch) || J.judges.some(j => j && j.batch))) return [];
  return J.judges.filter(j => j && Array.isArray(j.perm) && !j.scores && cutUnit(j, false, J.at));
}
// ---------- 評価中に通信が切れたときのやり直し ----------
// アプリ側には通信を止める処理がないため、切れる原因は端末・回線側（画面を離れた、回線が切り替わった等）。
// 切れた審査員は、画面に戻って回線がつながってから1回だけ自動でやり直す（切れる前の分と二重に課金されることがある）
const RETRY_NOTE = '通信が途中で切れたため、自動で1回やり直しました（切れる前の分の料金が別にかかっている場合があります）';
// 切れた原因を次に調べられるように、切れたときの画面と回線の様子を審査員の注記に残す
let lastHiddenAt = 0, lastOfflineAt = 0;
document.addEventListener('visibilitychange', () => { if (document.hidden) lastHiddenAt = Date.now(); });
window.addEventListener('offline', () => { lastOfflineAt = Date.now(); });
function cutState(j) {
  const ago = t => t ? `${Math.round((Date.now() - t) / 1000)}秒前` : 'なし';
  return `切断時の記録：画面を離れた＝${ago(lastHiddenAt)}・回線が切れた＝${ago(lastOfflineAt)}・今の画面＝${document.hidden ? '非表示' : '表示中'}・今の回線＝${navigator.onLine === false ? 'オフライン' : 'オンライン'}` + (j && j.elapsed != null ? `・開始から約${j.elapsed}秒` : '');
}
function waitForeground(signal, ms = 2000) {
  return new Promise(res => {
    const ok = () => !document.hidden && navigator.onLine !== false;
    let t = null;
    const done = () => { clearTimeout(t); document.removeEventListener('visibilitychange', check); window.removeEventListener('online', check); signal.removeEventListener('abort', done); res(); };
    function check() { clearTimeout(t); if (signal.aborted) return done(); if (ok()) t = setTimeout(() => (ok() || signal.aborted) ? done() : check(), ms); }
    document.addEventListener('visibilitychange', check); window.addEventListener('online', check); signal.addEventListener('abort', done);
    check();
  });
}
async function judgeStream(run, J, j, order, signal) {
  delete j.error; delete j.usage; delete j.seconds; j.text = ''; j.thoughts = ''; j.notes = [];
  try {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    await askStream({provider: j.provider, model: j.model, prompt: judgePrompt(promptCtx(run), order, J.cfg), search: J.cfg.search, options: {}},
      signal, ev => {
        if (ev.replace != null) j.text = ev.replace;
        if (ev.t) j.text += ev.t;
        if (ev.th) j.thoughts += ev.th;
        if (ev.note) j.notes.push(ev.note);
        if (ev.error) j.error = ev.error;
        if (ev.usage) j.usage = ev.usage;
        if (ev.done) j.seconds = ev.seconds;
      });
  } catch (e) {
    j.error = signal.aborted ? '停止しました' : /load failed|failed to fetch|network/i.test(e.message) ? `通信が途中で切れました（${e.message}）` : e.message;
  }
}
const failedJudges = J => (J && Array.isArray(J.judges) ? J.judges : []).filter(j => j && j.error && !j.scores && !j.pending && Array.isArray(j.perm));
async function retryFailedJudges() {
  const run = currentRun, J = run && run.judge;
  const say = t => { const e = $('#jStatus'); if (e) e.textContent = t; };
  const failed = failedJudges(J);
  if (!failed.length) { say('やり直す審査員はいません（エラーになった審査員がいるときに使えます）'); return; }
  const answers = judgeEligible().map(it => ({provider: it.provider, model: it.model, rep: it.rep, text: finalText(it), sources: lastDone(it).sources || []}));
  const same = Array.isArray(J.answers) && answers.length === J.answers.length && answers.every((a, i) => J.answers[i] && a.provider === J.answers[i].provider && a.model === J.answers[i].model && (a.rep || 0) === (J.answers[i].rep || 0));
  if (!same) { say('評価したときと回答の構成が変わっているため、一部だけのやり直しはできません。「評価する」を押してください'); return; }
  if (!await askConfirm(`エラーになった審査員${failed.length}人だけをやり直します（ほかの審査員の採点はそのまま残ります）。やり直す分の料金がかかります。実行しますか？`, 'やり直す')) return;
  jController = new AbortController();
  $('#jRun').disabled = true; $('#jStop').disabled = false;
  say(`エラーになった審査員${failed.length}人をやり直しています…（1人ずつ実行します）`);
  await runJudgesInOrder(failed, async j => {
    delete j.batch; delete j.batchId;
    const t0 = Date.now();
    const tick = setInterval(() => { j.elapsed = Math.round((Date.now() - t0) / 1000); paintJudge(J); }, 2000);
    paintJudge(J);
    await judgeStream(run, J, j, j.perm.map(i => answers[i]), jController.signal);
    clearInterval(tick);
    finishJudge(J, j);
    paintJudge(J);
  });
  const left = failedJudges(J).length;
  if (run.id) await api(`/api/runs/${run.id}/judge`, {method: 'PUT', body: JSON.stringify({judge: J})});
  say(`${failed.length - left}人の採点をやり直しました${left ? `（${left}人はまたエラーになりました）` : ''}${run.id ? ' ・ 履歴に保存しました' : ''}`);
}

async function resumeInterrupted(...args){return exclusiveOperation(resumeInterruptedImpl,args);}
async function resumeInterruptedImpl(run) {
  if (!run || run !== currentRun) return;
  const items = interruptedItems(run);
  if (items.length) {
    items.forEach(it => { it.autoRetry = (it.autoRetry || 0) + 1; });
    await saveCurrent(run);   // 先に「やり直し済み」を保存する（保存できなければ送らない。繰り返しやり直さないため）
    controller = new AbortController();
    $('#runBtn').disabled = true; $('#stopBtn').disabled = false;
    $('#status').textContent = `途中で切れた回答${items.length}件を自動でやり直しています…`;
    await runPool(items, controller.signal, () => { saveCurrent(run).catch(() => {}); });
    items.forEach(it => { (it.notes = it.notes || []).push(RESUME_NOTE); paintResult(it); });
    await saveCurrent(run);
    $('#status').textContent = `途中で切れた回答${items.length}件を自動でやり直しました ・ 履歴に保存しました`;
    renderAfter();
  }
  const J = run.judge, judges = interruptedJudges(run);
  if (!judges.length) return;
  const answers = judgeEligible().map(it => ({provider: it.provider, model: it.model, rep: it.rep, text: finalText(it), sources: lastDone(it).sources || []}));
  const same = answers.length === J.answers.length && answers.every((a, i) => J.answers[i] && a.provider === J.answers[i].provider && a.model === J.answers[i].model && (a.rep || 0) === (J.answers[i].rep || 0));
  judges.forEach(j => { j.autoRetry = (j.autoRetry || 0) + 1; });
  if (!same) {
    judges.forEach(j => { j.error = '審査が途中で終わりました。回答の構成が変わったため、自動ではやり直せません。「評価する」をもう一度押してください'; });
    await api(`/api/runs/${run.id}/judge`, {method: 'PUT', body: JSON.stringify({judge: J})});
    paintJudge(J); return;
  }
  judges.forEach(j => { delete j.error; delete j.usage; delete j.seconds; j.text = ''; j.thoughts = ''; j.notes = []; });
  await api(`/api/runs/${run.id}/judge`, {method: 'PUT', body: JSON.stringify({judge: J})});
  jController = new AbortController();
  if ($('#jRun')) { $('#jRun').disabled = true; $('#jStop').disabled = false; }
  const say = t => { const e = $('#jStatus'); if (e) e.textContent = t; };
  say(`途中で切れた審査員${judges.length}人を自動でやり直しています…`);
  paintJudge(J);
  await runJudgesInOrder(judges, async j => {
    const t0 = Date.now();
    const tick = setInterval(() => { j.elapsed = Math.round((Date.now() - t0) / 1000); paintJudge(J); }, 2000);
    try {
      if (jController.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await askStream({provider: j.provider, model: j.model, prompt: judgePrompt(promptCtx(run), j.perm.map(i => answers[i]), J.cfg), search: J.cfg.search, options: {}},
        jController.signal, ev => {
          if (ev.replace != null) j.text = ev.replace;
          if (ev.t) j.text += ev.t;
          if (ev.th) j.thoughts += ev.th;
          if (ev.note) j.notes.push(ev.note);
          if (ev.error) j.error = ev.error;
          if (ev.usage) j.usage = ev.usage;
          if (ev.done) j.seconds = ev.seconds;
        });
    } catch (e) {
      j.error = jController.signal.aborted ? '停止しました' : /load failed|failed to fetch|network/i.test(e.message) ? `通信が途中で切れました（${e.message}）` : e.message;
    }
    clearInterval(tick);
    j.notes.push(RESUME_NOTE);
    finishJudge(J, j);
    paintJudge(J);
  });
  await api(`/api/runs/${run.id}/judge`, {method: 'PUT', body: JSON.stringify({judge: J})});
  say(`途中で切れた審査員${judges.length}人を自動でやり直しました ・ 履歴に保存しました`);
}

async function runJudge(...args){return exclusiveOperation(runJudgeImpl,args);}
async function runJudgeImpl() {
  const elig = judgeEligible();
  if (!jcfg.judges.length) { $('#jStatus').textContent = '審査員にするモデルを1つ以上選んでください'; return; }
  const run = currentRun;
  const answers = elig.map(it => ({provider: it.provider, model: it.model, rep: it.rep, text: finalText(it), sources: lastDone(it).sources || []}));
  const J = {at: Date.now(), cfg: {search: jcfg.search, focus: jcfg.focus, batch: !!jcfg.batch}, answers: answers.map(a => ({provider: a.provider, model: a.model, rep: a.rep})),
    judges: jcfg.judges.map(k => { const i = k.indexOf(':'); return {provider: k.slice(0, i), model: k.slice(i + 1), perm: shuffle(answers.length), text: '', thoughts: '', notes: []}; })};
  run.judge = J;
  jController = new AbortController();
  $('#jRun').disabled = true; $('#jStop').disabled = false;
  let done = 0; $('#jStatus').textContent = `審査中… 0 / ${J.judges.length}（全員同時に実行します）`;
  paintJudge(J);
  let nowJ = J.judges;
  if (jcfg.batch && run.id) {
    const reqs = J.judges.map((j, ji) => ({j, ji})).filter(({j}) => BATCH_PROVS.includes(j.provider));
    if (reqs.length) {
      try {
        const r = await api('/api/batch', {method: 'POST', body: JSON.stringify({run_id: run.id, kind: 'judge', items: reqs.map(({j, ji}) => ({
          key: String(ji), provider: j.provider, model: j.model, prompt: judgePrompt(promptCtx(run), j.perm.map(i => answers[i]), J.cfg), search: J.cfg.search, options: {}}))})});
        const sent = new Set();
        for (const job of r.jobs) for (const k of job.keys) { const j = J.judges[+k]; if (job.status === 'pending') { j.pending=true;j.batch=true;j.batchId=job.id; sent.add(j); } else j.notes.push((job.note || 'バッチの送信に失敗しました') + '。すぐに実行しました'); }
        nowJ = J.judges.filter(j => !sent.has(j) && !j.error);
      } catch (e) { nowJ = J.judges; J.judges.forEach(j => j.notes.push('バッチで送れなかったため、すぐに実行しました')); }
      paintJudge(J);
      await api(`/api/runs/${run.id}/judge`, {method: 'PUT', body: JSON.stringify({judge: J})}).catch(() => {});
    }
  }
  await runJudgesInOrder(nowJ, async j => {
    const order = j.perm.map(i => answers[i]);
    const t0 = Date.now();
    const tick = setInterval(() => { j.elapsed = Math.round((Date.now() - t0) / 1000); paintJudge(J); }, 2000);
    try {
      if (jController.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      await askStream({provider: j.provider, model: j.model, prompt: judgePrompt(promptCtx(run), order, J.cfg), search: J.cfg.search, options: {}},
        jController.signal, ev => {
          if (ev.replace != null) j.text = ev.replace;
          if (ev.t) j.text += ev.t;
          if (ev.th) j.thoughts += ev.th;
          if (ev.note) j.notes.push(ev.note);
          if (ev.error) j.error = ev.error;
          if (ev.usage) j.usage = ev.usage;
          if (ev.done) j.seconds = ev.seconds;
        });
    } catch (e) {
      j.error = jController.signal.aborted ? '停止しました' : /load failed|failed to fetch|network/i.test(e.message) ? `通信が途中で切れました（${e.message}）` : e.message;
    }
    if (!jController.signal.aborted && j.error && !j.scores && CUT_RE.test(j.error) && !(j.autoRetry >= 1)) {
      j.autoRetry = (j.autoRetry || 0) + 1;
      (j.notes = Array.isArray(j.notes) ? j.notes : []).push(cutState(j));
      const kept = [...j.notes];   // やり直すと注記が消えるため、切れる前の注記を残しておく
      $('#jStatus').textContent = '通信が切れました。この画面に戻って回線がつながると、自動で1回やり直します…（やめるときは「停止」）';
      paintJudge(J);
      await waitForeground(jController.signal);
      if (!jController.signal.aborted) {
        $('#jStatus').textContent = `通信が切れた審査員をやり直しています… ${done} / ${nowJ.length}`;
        await judgeStream(run, J, j, order, jController.signal);
        j.notes = [...new Set([...kept, ...j.notes]), RETRY_NOTE];
      }
    }
    clearInterval(tick);
    finishJudge(J, j);
    done++; $('#jStatus').textContent = `審査中… ${done} / ${nowJ.length}`;
    paintJudge(J);
  });
  $('#jRun').disabled = false; $('#jStop').disabled = true;
  const cost = J.judges.reduce((n, j) => n + (costOf(j.model, j.usage, J.at) || 0), 0);
  const pendJ = J.judges.filter(j => j.pending).length;
  $('#jStatus').textContent = pendJ ? `${pendJ}人の審査員をバッチで送信しました（約半額・結果は最大24時間後に自動で反映）` : `評価が終わりました（審査の費用 約$${cost.toFixed(3)}・約${Math.round(cost * 150)}円）`;
  if(run.id){await api(`/api/runs/${run.id}/judge`,{method:'PUT',body:JSON.stringify({judge:J})});$('#jStatus').textContent+=' ・ 履歴に保存しました';}
  if (pendJ) watchBatches(run);
}
// 審査員の出力（JSON）を読み取り、伏せ字を元の回答に戻す
function finishJudge(J, j) {
  const answers = J.answers;
  {
    const parsed = j.text ? parseJudge(j.text) : null;
    if(parsed&&Object.keys(parsed.answers).every(L=>L.charCodeAt(0)-65<j.perm.length)){
      // 伏せ字（A,B…）を元の回答番号に戻す
      j.scores = {};
      j.perm.forEach((ai, pos) => { const s = parsed.answers[letter(pos)]; if (s) j.scores[ai] = s; });
      j.ranking = (parsed.ranking || []).map(L => j.perm[L.charCodeAt(0) - 65]).filter(x => x != null);
      const sm = parsed.summary;   // 総評が文字ではなく {見出し: 文章} の形で返ってくるモデルがある
      j.summary = typeof sm === 'string' ? sm : (sm && typeof sm === 'object' && !Array.isArray(sm)) ? Object.values(sm).filter(x => typeof x === 'string').join('\n') : '';
      // コメント中の「回答A」などをモデル名に置き換える
      const nameOf = L => { const ai = j.perm[L.charCodeAt(0) - 65]; const x = answers[ai]; return x ? `「${aName(x)}」` : '回答' + L; };
      const fix = t => String(t || '').replace(/回答\s?([A-Z])(?![A-Za-z])/g, (_, L) => nameOf(L));
      j.summary = fix(j.summary);
      Object.values(j.scores).forEach(s => { s.good = fix(s.good); s.bad = fix(s.bad); });
      j.text = '';  // 解析できたら生の出力は保存しない
      if (parsed.salvaged) j.notes = [...new Set([...(Array.isArray(j.notes) ? j.notes : []), SALVAGE_NOTE])];
    } else if (!j.error) j.error = '採点結果を読み取れませんでした（出力の形式が想定と違います）';
  }
}

function aggregate(J) {
  const rows = J.answers.map((a, ai) => {
    const all = J.judges.filter(j => j.scores && j.scores[ai]);
    const others = all.filter(j => j.provider !== a.provider);
    const use = jcfg.excludeSelf && others.length ? others : all;
    const avg = k => { const v = use.map(j => sc(j.scores[ai][k])).filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    const r = {ai, a, n: use.length, selfOnly: jcfg.excludeSelf && !others.length && all.length > 0, overall: avg('overall')};
    CRIT.forEach(([k]) => r[k] = avg(k));
    return r;
  });
  const ranked = rows.filter(r => r.overall != null).sort((x, y) => y.overall - x.overall);
  ranked.forEach((r, i) => r.rank = i > 0 && Math.abs(r.overall - ranked[i - 1].overall) < 1e-9 ? ranked[i - 1].rank : i + 1);
  return rows.sort((x, y) => (x.rank ?? 99) - (y.rank ?? 99));
}
function paintJudge(J) {
  const out = $('#jOut'); if (!out) return;
  const f1 = v => v == null ? '—' : (+v.toFixed(1)).toString();
  const jname = j => modelName(j.provider, j.model);
  const anyScore = J.judges.some(j => j.scores);
  let h = '';
  if (anyScore) {
    const rows = aggregate(J);
    h += `<div class="tw"><table class="jtable"><thead><tr><th>順位</th><th>回答したモデル</th><th>総合</th>${CRIT.map(([, l]) => `<th>${l}</th>`).join('')}${J.judges.map(j => `<th class="jcol" title="${esc(j.model)}">${esc(jname(j))}<br><small>の総合</small></th>`).join('')}</tr></thead><tbody>` +
      rows.map(r => `<tr><td class="num">${r.rank ?? '—'}</td><td><b>${esc(aName(r.a))}</b><br><small class="muted">${LABEL[r.a.provider]}${r.selfOnly ? '・自社の審査員のみ' : ''}</small></td>
        <td class="num"><b>${f1(r.overall)}</b><span class="bar"><span style="width:${(r.overall || 0) * 10}%"></span></span></td>
        ${CRIT.map(([k]) => `<td class="num">${f1(r[k])}</td>`).join('')}
        ${J.judges.map(j => { const s = j.scores && j.scores[r.ai]; const self = j.provider === r.a.provider; return `<td class="num${self ? ' self' : ''}" title="${self ? '自社モデルの回答' : ''}">${s ? f1(sc(s.overall)) : '—'}${self ? '<small>自社</small>' : ''}</td>`; }).join('')}</tr>`).join('') +
      `</tbody></table></div>
      <p class="muted small">点数は審査員の平均です${jcfg.excludeSelf ? '（自社モデルの回答への採点＝灰色は平均から除外。他社の審査員がいない場合だけ含めます）' : ''}。AIの採点は目安で、同じ回答でも実行ごとに多少ぶれます。</p>`;
  }
  h += J.judges.map((j, ji) => {
    const head = `${esc(jname(j))} <span class="muted">${LABEL[j.provider]}</span>`;
    const meta = [];
    if (j.seconds != null) meta.push(fmtSec(j.seconds));
    if (j.batch && !j.pending) meta.push('バッチ（約半額）');
    const c = costOf(j.model, j.usage); if (c != null) meta.push(`約$${c.toFixed(3)}（約${Math.round(c * 150)}円）`);
    if (j.usage) meta.push(`入力${j.usage.in ?? '?'} / 出力${j.usage.out ?? '?'}トークン`);
    let body;
    if (j.scores) {
      const order = (j.ranking && j.ranking.length ? j.ranking : Object.keys(j.scores).map(Number));
      body = (j.summary ? `<p>${esc(j.summary)}</p>` : '') + '<ol class="jlist">' + order.filter(ai => j.scores[ai]).map(ai => {
        const s = j.scores[ai], a = J.answers[ai];
        return `<li><b>${esc(aName(a))}</b> <span class="muted">総合 ${f1(sc(s.overall))}点</span>${j.provider === a.provider ? ' <span class="selftag">自社</span>' : ''}
          ${s.good ? `<div><span class="gtag">良い点</span>${esc(s.good)}</div>` : ''}${s.bad ? `<div><span class="btag">改善点</span>${esc(s.bad)}</div>` : ''}</li>`;
      }).join('') + '</ol>';
    } else if (j.error) body = `<p class="err">${esc(j.error)}</p>` + (j.text ? `<details><summary>審査員の出力</summary><div>${md(j.text)}</div></details>` : '');
    else if (j.pending) body = `<div class="pendbox"><span class="clock" aria-hidden="true"></span><span>バッチで審査中です（約半額）。結果は最大24時間後に届き、自動で反映されます。</span></div>`;
    else body = `<p class="muted"><span class="spin"></span> 審査中…${j.elapsed ? `（${j.elapsed}秒経過）` : ''}${j.thoughts ? ' 考えています' : j.text ? ' 採点を書いています' : ''}</p>`;
    if (j.notes && j.notes.length) body += `<p class="note">${j.notes.map(esc).join(' / ')}</p>`;
    return `<details class="jcard" ${!j.scores ? 'open' : ''} data-testid="judge-detail-${ji}"><summary>${head} の評価${j.scores ? '' : j.error ? '（エラー）' : j.pending ? '（バッチ待ち）' : '（審査中）'}</summary>${body}${meta.length ? `<p class="muted small">${meta.join(' ・ ')}</p>` : ''}</details>`;
  }).join('');
  // 開閉状態を保つ
  const openState = [...out.querySelectorAll('details.jcard')].map(d => d.open);
  out.innerHTML = h;
  if (openState.length) out.querySelectorAll('details.jcard').forEach((d, i) => { if (openState[i] != null && J.judges[i].scores) d.open = openState[i]; });
}

// ---------- 傾向（採点の蓄積） ----------
$('#tDays').onchange = () => loadTrends();
$('#tMode').onchange = () => loadTrends();
$('#tGenre').onchange = () => loadTrends();
let tAxis = 'cost';
const yen = c => c == null ? '—' : (c * 150 >= 10 ? Math.round(c * 150) + '円' : c * 150 >= 0.1 ? (+(c * 150).toFixed(1)) + '円' : c * 150 > 0 ? '0.1円未満' : '0円');
async function loadTrends() {
  const out = $('#tOut'); out.innerHTML = '<p class="muted"><span class="spin"></span> 集計中…</p>';
  let d;
  const gSel = $('#tGenre');
  try { d = await api(`/api/stats?days=${$('#tDays').value}&mode=${$('#tMode').value}&genre=${encodeURIComponent(gSel.value)}`); }
  catch (e) { out.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  if (gSel.options.length <= 1 && d.genreList) gSel.insertAdjacentHTML('beforeend', d.genreList.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join(''));
  $('#tInfo').textContent = `評価済みの実行 ${d.runs}回`;
  if (!d.models.length) { out.innerHTML = '<p class="muted">まだ評価データがありません。比べたあとに「AIによる評価」を実行すると、ここに蓄積されます。</p>'; return; }
  const f1 = v => v == null ? '—' : (+v.toFixed(1)).toString();
  const name = m => DR_AGENTS[m.model] || modelName(m.provider, m.model);
  const mname = m => name(m) + (m.isDeep && !DR_AGENTS[m.model] ? '（ディープリサーチ）' : '');
  const ms = d.models;
  // 全モデル平均との差で得意・不得意を出す
  const avgOf = k => { const v = ms.map(m => m.scores[k]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const base = Object.fromEntries(CRIT.map(([k]) => [k, avgOf(k)]));
  const med = arr => { const v = arr.filter(x => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const mLen = med(ms.map(m => m.length)), mSec = med(ms.map(m => m.seconds));
  ms.forEach(m => { m.cost = m.usage ? costOf(m.model, m.usage) : null; });
  const mCost = med(ms.map(m => m.cost));
  const traits = m => {
    const t = [];
    const diffs = CRIT.map(([k, l]) => [l, m.scores[k] != null && base[k] != null ? m.scores[k] - base[k] : null]).filter(x => x[1] != null);
    diffs.filter(x => x[1] >= 0.4).sort((a, b) => b[1] - a[1]).slice(0, 2).forEach(([l, v]) => t.push(`<span class="gtag">強み</span>${l} +${v.toFixed(1)}`));
    diffs.filter(x => x[1] <= -0.4).sort((a, b) => a[1] - b[1]).slice(0, 2).forEach(([l, v]) => t.push(`<span class="btag">弱み</span>${l} ${v.toFixed(1)}`));
    if (ms.length >= 2) {
      if (m.length && mLen && m.length > mLen * 1.5) t.push('長文'); else if (m.length && mLen && m.length < mLen * 0.6) t.push('簡潔');
      if (m.seconds && mSec && m.seconds > mSec * 1.8) t.push('遅め'); else if (m.seconds && mSec && m.seconds < mSec * 0.5) t.push('速い');
      if (m.cost != null && mCost && m.cost > mCost * 3) t.push('高コスト'); else if (m.cost != null && mCost && m.cost < mCost / 3) t.push('低コスト');
    }
    return t.map(x => `<span class="trait">${x}</span>`).join('');
  };
  const cell = v => `<td class="num">${f1(v)}<span class="bar"><span style="width:${(v || 0) * 10}%"></span></span></td>`;
  let h = (d.runs < 3 ? '<p class="note">まだデータが少ないため、傾向は目安です。評価を重ねるほど信頼できるようになります。</p>' : '') +
    `<div class="tw"><table class="jtable ttable"><thead><tr><th>順位</th><th>モデル</th><th>総合</th>${CRIT.map(([, l]) => `<th>${l}</th>`).join('')}
      <th>1位率</th><th>平均順位</th><th title="同じモデルを複数回実行したときの総合点の差（小さいほど安定）">ブレ</th><th>平均費用</th><th>平均時間</th><th>平均文字数</th></tr></thead><tbody>` +
    ms.map((m, i) => `<tr><td class="num">${m.scores.overall != null ? i + 1 : '—'}</td>
      <td><b>${esc(mname(m))}</b><br><small class="muted">${LABEL[m.provider]}・${m.runs}回（採点${m.evals}件）${m.selfOnly ? `・自社採点のみ${m.selfOnly}回` : ''}</small><div class="traits">${traits(m)}</div></td>
      ${cell(m.scores.overall)}${CRIT.map(([k]) => cell(m.scores[k])).join('')}
      <td class="num">${m.contests ? Math.round(m.wins / m.contests * 100) + '%' : '—'}<br><small class="muted">${m.wins}/${m.contests}</small></td>
      <td class="num">${m.avgRank != null ? f1(m.avgRank) : '—'}<br><small class="muted">${m.avgField ? `/${f1(m.avgField)}件中` : ''}</small></td>
      <td class="num">${m.spread != null ? '±' + f1(m.spread / 2) : '—'}<br><small class="muted">${m.spreadN ? m.spreadN + '回' : ''}</small></td>
      <td class="num">${yen(m.cost)}</td>
      <td class="num">${m.seconds != null ? Math.round(m.seconds) + '秒' : '—'}</td>
      <td class="num">${m.length != null ? Math.round(m.length).toLocaleString() : '—'}</td></tr>`).join('') +
    '</tbody></table></div><p class="muted small">「強み・弱み」は評価に登場した全モデルの平均との差です。ディープリサーチで答えた回は別の行で集計します。1位率は同じ質問で比べたときに総合1位だった割合、ブレは「実行回数」を2回以上にしたときの総合点の振れ幅（±、小さいほど安定）、費用は1ドル150円の概算（Web検索料金・Deep Researchエージェントの料金は含みません）。</p>';
  h += `<h3 class="th3">費用対効果</h3><div class="row"><span class="muted">横軸</span><div class="seg" role="group" aria-label="横軸">
      <button data-axis="cost" class="${tAxis === 'cost' ? 'on' : ''}" data-testid="button-axis-cost">費用</button><button data-axis="time" class="${tAxis === 'time' ? 'on' : ''}" data-testid="button-axis-time">時間</button></div></div>
    <div id="tChart" class="chart" data-testid="chart-value"></div>
    <p class="muted small">上ほど点が高く、左ほど安い（速い）モデルです。線で結んだ点は「それより安くて点が高いモデルがない」お得なモデル（効率のよい境界線）です。横軸は対数目盛です。</p>`;
  h += genreMatrix(d, mname);
  h += '<h3 class="th3">審査員のくせ</h3>';
  h += d.judges.length ? `<div class="tw"><table class="jtable"><thead><tr><th>審査員</th><th>採点数</th><th>付けた点の平均</th><th>他の審査員とのずれ</th><th>自社びいき</th></tr></thead><tbody>` +
    d.judges.map(j => `<tr><td><b>${esc(name(j))}</b><br><small class="muted">${LABEL[j.provider]}・${j.runs}回</small></td>
      <td class="num">${j.n}</td><td class="num">${f1(j.avgGiven)}</td>
      <td class="num">${j.dev != null ? '±' + j.dev.toFixed(1) : '—'}</td>
      <td class="num">${j.selfDiff != null ? `${j.selfDiff >= 0 ? '+' : ''}${j.selfDiff.toFixed(1)}点<br><small class="muted">${j.selfN}件</small>` : '—'}</td></tr>`).join('') +
    '</tbody></table></div><p class="muted small">「付けた点の平均」が高いほど甘め、低いほど辛め。「ずれ」は同じ回答への他の審査員の平均との差の大きさ。「自社びいき」は自社モデルの回答に、他の審査員より何点高く付けたか（プラスならひいき気味）。</p>' : '<p class="muted">審査員のデータはまだありません。</p>';
  h += '<h3 class="th3">最近のコメント</h3>' + ms.filter(m => m.comments.length).map(m => `<details class="jcard"><summary>${esc(mname(m))} <span class="muted">${LABEL[m.provider]}</span></summary><ul class="jlist">` +
    m.comments.map(c => { const i = c.judge.indexOf(':'); const jn = modelName(c.judge.slice(0, i), c.judge.slice(i + 1)); const dt = new Date(c.at * 1000);
      return `<li><span class="muted">${dt.getMonth() + 1}/${dt.getDate()}・${esc(jn)}・総合${f1(c.score)}点</span>${c.good ? `<div><span class="gtag">良い点</span>${esc(c.good)}</div>` : ''}${c.bad ? `<div><span class="btag">改善点</span>${esc(c.bad)}</div>` : ''}</li>`; }).join('') + '</ul></details>').join('');
  out.innerHTML = h;
  const draw = () => { $('#tChart').innerHTML = valueChart(ms, tAxis, mname); out.querySelectorAll('[data-axis]').forEach(b => b.classList.toggle('on', b.dataset.axis === tAxis)); };
  out.querySelectorAll('[data-axis]').forEach(b => b.onclick = () => { tAxis = b.dataset.axis; draw(); });
  draw();
}

// ---------- 履歴 ----------
async function loadRuns(limit = 100) {
  const ul = $('#runList'); ul.innerHTML = '<li class="muted"><span class="spin"></span> 読み込み中…</li>';
  try {
    const runs = await api('/api/runs?limit=' + limit);
    if (!runs.length) { ul.innerHTML = '<li class="muted">まだ履歴はありません。</li>'; return; }
    ul.innerHTML = '';
    runs.forEach(r => {
      const li = document.createElement('li');
      const d = new Date(r.at * 1000);
      li.innerHTML = `<span class="muted">${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}</span>
        <button class="open" data-testid="button-open-run-${r.id}">${esc(r.prompt)}</button>
        <span class="muted">${esc(r.genre || '')}・${r.count}件${r.turns > 1 ? `・${r.turns}往復` : ''}</span>
        <button class="link del" data-testid="button-delete-run-${r.id}">削除</button>`;
      li.querySelector('.open').onclick = () => openRun(r.id);
      li.querySelector('.del').onclick=async()=>{try{await api('/api/runs/'+r.id,{method:'DELETE'});li.remove();}catch(e){$('#status').textContent=e.message;}};
      ul.appendChild(li);
    });
    if (runs.length >= limit) {
      const li = document.createElement('li');
      li.innerHTML = '<button class="link" data-testid="button-more-runs">さらに古い履歴を表示（100件ずつ）</button>';
      li.querySelector('button').onclick = () => loadRuns(limit + 100);
      ul.appendChild(li);
    }
  } catch (e) { ul.innerHTML = `<li class="err">${esc(e.message)}</li>`; }
}
async function openRun(id){if(operationBusy){$('#status').textContent='処理中のため履歴は切り替えられません。終了か停止を待ってください。';return;}
  const r = await api('/api/runs/' + id);
  $('#prompt').value = r.prompt;
  const ex = r.extra || {};
  currentRun = {id: r.id, prompt: r.prompt, items: r.results, judge: r.judge || null, at: r.at * 1000,
    genre: ex.genre, repeat: ex.repeat || 1, analysis: ex.analysis || null, synth: ex.synthesis || null};
  hideAfter();
  const grid = $('#results'); grid.innerHTML = '';
  r.results.forEach(it => { grid.appendChild(makeCard(it)); turnsOf(it).forEach(paintResult); });
  $('#history').hidden = true;
  $('#status').textContent = `履歴を表示中（${new Date(r.at * 1000).toLocaleString('ja-JP')}）`;
  renderAfter();
  if (hasPending(currentRun)) checkBatches(currentRun);
  const afterBg = () => { if (interruptedItems(currentRun).length || interruptedJudges(currentRun).length) resumeInterrupted(currentRun); };
  if (bgItems(currentRun).length) resumeBg(currentRun).then(afterBg, afterBg); else afterBg();
}

// ---------- 比べたあとのパネル ----------
function hideAfter() { ['#runbar', '#follow', '#analysis', '#judge', '#synth'].forEach(id => $(id).hidden = true); }
function renderAfter() { renderRunbar(); renderFollow(); renderAnalysis(); renderJudge(); renderSynth(); }
// 全社のモデルから1つ選ぶ
function modelSelectHtml(cur) {
  let h = '';
  for (const p of PROVIDERS.filter(p => state.keys[p] && (state.models[p] || []).length)) {
    for (const F of organize(p, true).families.filter(F => !F.key.startsWith('zz'))) {
      h += `<optgroup label="${esc(LABEL[p] + '・' + F.label)}">` + F.groups.map(g => {
        const v = p + ':' + g.main.id, t = g.tier != null ? `［${TIER_NAMES[g.tier]}］` : '';
        return `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(prettyName(p, g.main))} ${t}</option>`;
      }).join('') + '</optgroup>';
    }
  }
  return h || '<option value="">（モデルがありません）</option>';
}
const splitKey = k => { const i = (k || '').indexOf(':'); return i < 0 ? null : {provider: k.slice(0, i), model: k.slice(i + 1)}; };
const answered = () => currentRun ? currentRun.items.filter(it => lastDone(it)) : [];

// ジャンルと書き出し
const GENRES = ['お出かけ・生活', '調べもの・最新情報', '文章作成', '要約・翻訳', 'プログラミング', '計算・論理', 'アイデア出し', '相談・アドバイス', 'その他'];
function renderRunbar() {
  const bar = $('#runbar');
  if (!currentRun || !answered().length) { bar.hidden = true; return; }
  bar.hidden = false;
  const g = currentRun.genre;
  bar.innerHTML = `<label class="muted">ジャンル <select id="genreSel" data-testid="select-genre" ${currentRun.id ? '' : 'disabled'}>
      ${g ? '' : '<option value="">判定中…</option>'}${GENRES.map(x => `<option ${x === g ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
    <span class="muted small">（自動判定。違っていたら直せます。傾向のジャンル別成績に使います）</span>
    <span class="grow1"></span>
    <span class="muted">書き出す</span>
    <button id="exMd" data-testid="button-export-md">Markdown</button>
    <button id="exHtml" data-testid="button-export-html">HTML</button>
    <button id="exCopy" data-testid="button-export-copy">コピー</button>`;
  $('#genreSel').onchange = e => { currentRun.genre = e.target.value; saveExtra({genre: currentRun.genre}); };
  $('#exMd').onclick = () => download(fileBase() + '.md', exportMd(), 'text/markdown');
  $('#exHtml').onclick = () => download(fileBase() + '.html', exportHtml(), 'text/html');
  $('#exCopy').onclick = async e => {
    try { await navigator.clipboard.writeText(exportMd()); e.target.textContent = 'コピーしました'; }
    catch { e.target.textContent = 'コピーできませんでした'; }
    setTimeout(() => e.target.textContent = 'コピー', 1500);
  };
}

// ---------- 続けて質問・討論 ----------
function renderFollow() {
  const sec = $('#follow');
  if (!currentRun || !answered().length || currentRun.busy === 'run') { sec.hidden = true; return; }
  sec.hidden = false;
  if (sec.dataset.ready === String(currentRun.id || 'new') + answered().length) return;   // 入力中の文字を消さない
  sec.dataset.ready = String(currentRun.id || 'new') + answered().length;
  const n = answered().length;
  sec.innerHTML = `<h2>続けて質問・討論</h2>
    <p class="muted">これまでの会話を覚えたまま、全モデルに同じ追加の質問を送ります。「討論する」は、他のモデルの最新の回答を名前を伏せて見せ、誤りの指摘・反論をさせたうえで回答を修正させます。</p>
    <textarea id="fuText" rows="2" placeholder="続けて質問（例: 雨の日ならどう変わる？）" data-testid="input-followup"></textarea>
    <div class="row">
      <button class="primary" id="fuSend" data-testid="button-followup-send">全モデルに送る</button>
      <button id="debBtn" ${n < 2 ? 'disabled title="2つ以上の回答が必要です"' : ''} data-testid="button-debate">討論する</button>
      <button id="fuStop" disabled data-testid="button-followup-stop">停止</button>
      <span class="muted" id="fuStatus" data-testid="status-followup">${n}モデルに送ります</span>
    </div>`;
  $('#fuSend').onclick = () => sendFollow('followup');
  $('#debBtn').onclick = () => sendFollow('debate');
  $('#fuStop').onclick = () => controller && controller.abort();
  $('#fuText').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendFollow('followup'); });
}
function debatePrompt(others) {
  return ['同じ質問に、他のAIも回答しました（名前は伏せてあります）。', '',
    ...others.flatMap((t, i) => [`【他の回答${i + 1}】`, '<<<', t, '>>>', '']),
    'これらの回答と、あなたの直前の回答を比べて、次の順に書いてください。',
    '1. 他の回答の誤り・根拠の弱い点・抜けている点を具体的に指摘する（正しい点は正しいと認める）',
    '2. あなた自身の回答の誤りや弱点を正直に認める',
    '3. 反論されそうな点には、根拠を示して反論・補強する',
    `最後に「${REVISED}」という見出しを付けて、討論を踏まえた最終的な回答を全文で書いてください。`].join('\n');
}
async function sendFollow(...args){return exclusiveOperation(sendFollowImpl,args);}
async function sendFollowImpl(kind) {
  const run = currentRun, base = answered();
  if (!run || !base.length || run.busy) return;
  let text = '';
  if (kind === 'followup') { text = $('#fuText').value.trim(); if (!text) return $('#fuText').focus(); }
  const nDeb = Math.max(0, ...base.map(it => (it.follow || []).filter(s => s.kind === 'debate').length)) + 1;
  const latest = base.map(it => ({it, t: anonymize(finalText(it), it)}));   // 送る前の最新の回答
  const subs = [];
  for (const it of base) {
    let sub;
    if (kind === 'followup') sub = {kind, prompt: text, sent: text};
    else {
      const others = latest.filter(x => x.it !== it).map(x => x.t);
      if (!others.length) continue;
      sub = {kind, label: `討論 ${nDeb}回目`, prompt: `討論 ${nDeb}回目`, sent: debatePrompt(others)};
    }
    (it.follow || (it.follow = [])).push(sub);
    addSubEl(it, sub); subs.push(sub);
    EL.get(sub).body.innerHTML = '<span class="spin"></span> <span class="muted">待機中</span>';
  }
  if (!subs.length) return;
  run.busy = kind;
  controller = new AbortController();
  ['#fuSend', '#debBtn', '#runBtn'].forEach(id => $(id).disabled = true); $('#fuStop').disabled = false;
  let done = 0; const st = $('#fuStatus');
  st.textContent = `${kind === 'debate' ? '討論中' : '回答中'}… 0 / ${subs.length}`;
  await runPool(subs, controller.signal, () => { st.textContent = `${kind === 'debate' ? '討論中' : '回答中'}… ${++done} / ${subs.length}`; });
  run.busy = null;
  $('#fuStop').disabled = true; $('#runBtn').disabled = false;
  if (kind === 'followup') $('#fuText').value = '';
  await saveCurrent();
  $('#follow').dataset.ready = '';
  renderAfter();
  $('#fuStatus').textContent = `${kind === 'debate' ? `討論 ${nDeb}回目` : '続けての質問'}が終わりました（履歴に保存しました）`;
}

// ---------- 違いの分析（差分の強調・主張の突き合わせ） ----------
function analysisPrompt(run, list) {
  const L = list.map((_, i) => letter(i));
  const lines = ['あなたは複数のAIの回答を比べる分析者です。以下の【質問】への回答を読み比べ、共通点・それぞれにしかない指摘・主張の食い違いを整理してください。点数や優劣は付けないでください。',
    '', '次の形式のJSONだけを ```json と ``` で囲んで出力してください。',
    '{"common":["すべて（またはほとんど）の回答に共通する要点（日本語1文）"],"unique":{"A":[{"point":"その回答だけが述べている要点（日本語1文）","quote":"その回答の本文からそのまま抜き出した短い一節（15〜50文字。原文どおり、書き換えない）"}]},"claims":[{"topic":"比べる論点（例: 結論・おすすめ・価格・日付・数値）","values":{"A":{"v":"その回答の主張を短く","src":"根拠や出典があれば短く。なければ空文字"}},"agree":false,"note":"食い違いがあれば何がどう違うか（日本語1文）"}]}',
    'claims には、回答の間で比べる価値のある論点を3〜10個選んでください。各論点で、すべての回答の主張を values に入れ、触れていない回答は "v":"言及なし" にしてください。数値・日付・固有名詞・結論の違いは特に拾ってください。',
    `分析対象は ${L.join('・')} の${list.length}件です。`, '', '【質問】', '<<<', promptCtx(run), '>>>'];
  list.forEach((it, i) => lines.push('', `【回答${letter(i)}】`, '<<<', anonymize(finalText(it), it), '>>>'));
  return lines.join('\n');
}
function parseJson(text, need) {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]).reverse();
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) blocks.push(text.slice(a, b + 1));
  for (const c of blocks) { try { const j = JSON.parse(c.trim()); if (j && need(j)) return j; } catch {} }
  return null;
}
function renderAnalysis() {
  const sec = $('#analysis');
  const list = answered();
  if (!currentRun || list.length < 2 || currentRun.busy === 'run') { sec.hidden = true; return; }
  sec.hidden = false;
  if (!jcfg.analyst || !splitKey(jcfg.analyst)) jcfg.analyst = defaultTopModel();
  sec.innerHTML = `<h2>違いの分析</h2>
    <p class="muted">AIが回答を読み比べて、共通点・それぞれにしかない指摘・主張の食い違いを整理します。食い違う主張は表で色分けし、独自の指摘は回答の中で黄色く強調できます。</p>
    <div class="row"><label class="muted">分析するモデル <select id="aModel" data-testid="select-analyst">${modelSelectHtml(jcfg.analyst)}</select></label>
      <button class="primary" id="aRun" data-testid="button-analyze">違いを分析する</button>
      <label class="muted" ${currentRun.analysis && currentRun.analysis.data ? '' : 'hidden'} id="aHlWrap"><input type="checkbox" id="aHl" data-testid="checkbox-highlight"> 回答の中で独自の指摘を強調</label>
      <span class="muted" id="aStatus"></span></div>
    <div id="aOut" data-testid="analysis-output"></div>`;
  $('#aModel').onchange = e => { jcfg.analyst = e.target.value; saveJcfg(); };
  $('#aRun').onclick = runAnalysis;
  $('#aHl').onchange = e => highlight(e.target.checked);
  if (currentRun.analysis) paintAnalysis(currentRun.analysis);
}
async function runAnalysis(...args){return exclusiveOperation(runAnalysisImpl,args);}
async function runAnalysisImpl() {
  const run = currentRun, list = answered(), who = splitKey($('#aModel').value);
  if (!who) return;
  const A = {provider: who.provider, model: who.model, at: Date.now(), map: list.map(it => run.items.indexOf(it)), text: ''};
  run.analysis = A;
  $('#aRun').disabled = true; $('#aStatus').innerHTML = '<span class="spin"></span> 分析中…';
  $('#aOut').innerHTML = '';
  const t0 = Date.now();
  const tick = setInterval(() => { $('#aStatus').innerHTML = `<span class="spin"></span> 分析中…（${Math.round((Date.now() - t0) / 1000)}秒）`; }, 1000);
  try {
    await askStream({provider: A.provider, model: A.model, prompt: analysisPrompt(run, list), search: false, options: {}}, new AbortController().signal, ev => {
      if (ev.replace != null) A.text = ev.replace;
      if (ev.t) A.text += ev.t;
      if (ev.error) A.error = ev.error;
      if (ev.usage) A.usage = ev.usage;
    });
  } catch (e) { A.error = e.message; }
  clearInterval(tick);
  A.data = A.text ? parseJson(A.text, j => j.claims || j.common || j.unique) : null;
  if (A.data) A.text = ''; else if (!A.error) A.error = '分析結果を読み取れませんでした（出力の形式が想定と違います）';
  $('#aRun').disabled = false;
  const c = costOf(A.model, A.usage, A.at);
  $('#aStatus').textContent = A.data ? `分析しました（${modelName(A.provider, A.model)}${c != null ? `・約${yen(c)}` : ''}）` : '';
  $('#aHlWrap').hidden = !A.data;
  paintAnalysis(A);
  if(A.data)await saveExtra({analysis:A},run);
}
const NONE_RE = /^(言及なし|なし|—|-|n\/a|不明)?$/i;
const normV = v => String(v || '').replace(/[\s、。・,.「」『』（）()]/g, '').toLowerCase();
function paintAnalysis(A) {
  const out = $('#aOut'); if (!out) return;
  if (A.error && !A.data) { out.innerHTML = `<p class="err">${esc(A.error)}</p>` + (A.text ? `<details><summary>出力</summary>${md(A.text)}</details>` : ''); return; }
  if (!A.data) return;
  const run = currentRun, D = A.data;
  const items = A.map.map(i => run.items[i]).filter(Boolean);
  const nm = i => items[i] ? itemName(items[i]) : '回答' + letter(i);
  const fix = t => String(t || '').replace(/回答\s?([A-Z])(?![A-Za-z])/g, (_, L) => `「${nm(L.charCodeAt(0) - 65)}」`);
  let h = '';
  if ((D.common || []).length) h += `<h3 class="th3">共通している点</h3><ul class="alist">${D.common.map(x => `<li>${esc(fix(x))}</li>`).join('')}</ul>`;
  const uq = Object.entries(D.unique || {}).filter(([, v]) => Array.isArray(v) && v.length);
  if (uq.length) h += `<h3 class="th3">それぞれにしかない指摘</h3><div class="uniqs">` + uq.map(([L, v]) =>
    `<div class="ub"><b>${esc(nm(L.charCodeAt(0) - 65))}</b><ul>${v.map(x => `<li>${esc(fix(x.point || x))}${x.quote ? `<br><small class="muted">「${esc(x.quote)}」</small>` : ''}</li>`).join('')}</ul></div>`).join('') + '</div>';
  const claims = (D.claims || []).filter(c => c && c.topic);
  if (claims.length) {
    h += `<h3 class="th3">主張の突き合わせ</h3><div class="tw"><table class="jtable ctable"><thead><tr><th>論点</th>${items.map((_, i) => `<th>${esc(nm(i))}</th>`).join('')}</tr></thead><tbody>` +
      claims.map(c => {
        const vals = items.map((_, i) => { const x = (c.values || {})[letter(i)]; return typeof x === 'string' ? {v: x} : (x || {v: ''}); });
        const keys = vals.map(x => NONE_RE.test(String(x.v || '').trim()) ? null : normV(x.v));
        const cnt = {}; keys.forEach(k => { if (k) cnt[k] = (cnt[k] || 0) + 1; });
        const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
        const split = Object.keys(cnt).length > 1 || c.agree === false;
        return `<tr class="${split ? 'split' : 'agree'}"><td><b>${esc(c.topic)}</b>${c.note ? `<br><small class="muted">${esc(fix(c.note))}</small>` : ''}</td>` +
          vals.map((x, i) => {
            const none = keys[i] == null, diff = !none && split && top && (keys[i] !== top[0] || top[1] === 1) ;
            return `<td class="${none ? 'none' : diff ? 'diff' : ''}">${esc(String(x.v || '言及なし'))}${x.src ? `<br><small class="muted">${esc(x.src)}</small>` : ''}</td>`;
          }).join('') + '</tr>';
      }).join('') + '</tbody></table></div><p class="muted small">色の付いたセルは他の回答と主張が食い違っている箇所、灰色は触れていない回答です。分析もAIによるもので、見落としや誤読がありえます。</p>';
  }
  out.innerHTML = h || '<p class="muted">大きな違いは見つかりませんでした。</p>';
}
// 独自の指摘を回答本文の中で強調する（原文の一節を探して <mark> で囲む）
function markIn(root, q) {
  const tries = [q, q.slice(0, 24), q.slice(0, 14)].map(x => x.trim()).filter(x => x.length >= 6);
  for (const t of tries) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      if (n.parentElement.closest('mark,details')) continue;
      const i = n.nodeValue.indexOf(t);
      if (i < 0) continue;
      const mid = n.splitText(i); mid.splitText(t.length);
      const m = document.createElement('mark'); m.className = 'uniq'; mid.replaceWith(m); m.appendChild(mid);
      return true;
    }
  }
  return false;
}
function highlight(on) {
  const A = currentRun && currentRun.analysis; if (!A || !A.data) return;
  A.map.forEach((ri, i) => {
    const it = currentRun.items[ri]; if (!it) return;
    const u = lastDone(it); if (!u) return;
    paintResult(u);
    if (!on) return;
    const body = EL.get(u).body;
    let hit = 0;
    for (const x of (A.data.unique || {})[letter(i)] || []) if (x && x.quote && markIn(body, String(x.quote))) hit++;
    if (hit && it.card) it.card.classList.add('hl');
  });
  if (!on) document.querySelectorAll('.card.hl').forEach(c => c.classList.remove('hl'));
}

// ---------- 統合回答 ----------
function renderSynth() {
  const sec = $('#synth');
  const list = answered();
  if (!currentRun || list.length < 2 || currentRun.busy === 'run') { sec.hidden = true; return; }
  sec.hidden = false;
  if (!jcfg.synth || !splitKey(jcfg.synth)) jcfg.synth = defaultTopModel();
  sec.innerHTML = `<h2>統合回答</h2>
    <p class="muted">全モデルの回答（と、あればAIによる評価・違いの分析の結果）を1つのモデルに渡し、良いところを取り入れて食い違いを検証した「いいとこ取り」の回答を作ります。</p>
    <div class="row"><label class="muted">まとめるモデル <select id="sModel" data-testid="select-synth">${modelSelectHtml(jcfg.synth)}</select></label>
      <label class="muted"><input type="checkbox" id="sSearch" ${jcfg.synthSearch ? 'checked' : ''} data-testid="checkbox-synth-search"> 食い違う事実をWeb検索で確認</label>
      <button class="primary" id="sRun" data-testid="button-synth">統合回答を作る</button>
      <span class="muted" id="sStatus"></span></div>
    <div id="sOut"></div>`;
  $('#sModel').onchange = e => { jcfg.synth = e.target.value; saveJcfg(); };
  $('#sSearch').onchange = e => { jcfg.synthSearch = e.target.checked; saveJcfg(); };
  $('#sRun').onclick = runSynth;
  if (currentRun.synth) paintSynth(currentRun.synth);
}
function synthPrompt(run, list) {
  const lines = ['あなたは編集者です。以下は同じ【質問】に対する複数のAIの回答です。それぞれの良い点を取り入れ、誤りや食い違いを検証したうえで、最も正確で役に立つ1つの回答にまとめてください。',
    '- 回答の間で食い違う点は、根拠を比べてどちらが正しいか判断し、判断できない場合はその旨をはっきり書いてください',
    '- 評価の点が低い回答や根拠のない主張は慎重に扱ってください',
    '- 重要な情報で出典URLが分かるものは出典を残してください',
    '- 「回答Aによると」のような書き方はせず、質問した人への最終的な回答として書いてください',
    jcfg.synthSearch ? '- 食い違う事実や古くなっていそうな情報は、Web検索で確認してから書いてください' : '- Web検索は使えません。確かめられない点は断定しないでください',
    '', '【質問】', '<<<', promptCtx(run), '>>>'];
  list.forEach((it, i) => {
    lines.push('', `【回答${letter(i)}】`, '<<<', anonymize(finalText(it), it));
    const src = (lastDone(it).sources || []).slice(0, 20);
    if (src.length) lines.push('', '（参照したページ）', ...src.map(s => `- ${s.title || ''} ${s.url}`));
    lines.push('>>>');
  });
  const J = run.judge;
  if (J && J.judges && J.judges.some(j => j.scores)) {
    lines.push('', '【AIによる評価の結果】（10点満点）');
    aggregate(J).forEach(r => {
      const i = list.findIndex(it => it.provider === r.a.provider && it.model === r.a.model && (it.rep || 0) === (r.a.rep || 0));
      if (i < 0 || r.overall == null) return;
      const cm = J.judges.map(j => j.scores && j.scores[r.ai]).filter(Boolean).map(s => [s.good && '良い点: ' + s.good, s.bad && '改善点: ' + s.bad].filter(Boolean).join(' / '));
      lines.push(`- 回答${letter(i)}: 総合 ${r.overall.toFixed(1)}点${cm.length ? '。' + cm.join(' ／ ') : ''}`);
    });
  }
  const A = run.analysis;
  if (A && A.data && (A.data.claims || []).length) {
    lines.push('', '【回答の間で主張が食い違う論点】');
    for (const c of A.data.claims) {
      if (c.agree) continue;
      const vs = A.map.map((ri, k) => { const it = run.items[ri], i = list.indexOf(it); const x = (c.values || {})[letter(k)]; return i >= 0 && x ? `回答${letter(i)}=${typeof x === 'string' ? x : x.v}` : null; }).filter(Boolean);
      lines.push(`- ${c.topic}: ${vs.join(' / ')}${c.note ? `（${c.note}）` : ''}`);
    }
  }
  return lines.join('\n');
}
async function runSynth(...args){return exclusiveOperation(runSynthImpl,args);}
async function runSynthImpl() {
  const run = currentRun, list = answered(), who = splitKey($('#sModel').value);
  if (!who) return;
  const S = {provider: who.provider, model: who.model, at: Date.now(), text: '', thoughts: '', sources: [], notes: [], search: !!jcfg.synthSearch};
  run.synth = S;
  $('#sRun').disabled = true;
  const t0 = Date.now();
  const tick = setInterval(() => { $('#sStatus').innerHTML = `<span class="spin"></span> まとめています…（${Math.round((Date.now() - t0) / 1000)}秒）`; }, 1000);
  paintSynth(S, true);
  let last = 0;
  try {
    await askStream({provider: S.provider, model: S.model, prompt: synthPrompt(run, list), search: S.search, options: optionsFor(S.provider)}, new AbortController().signal, ev => {
      if (ev.replace != null) S.text = ev.replace;
      if (ev.t) S.text += ev.t;
      if (ev.th) S.thoughts += ev.th;
      if (ev.sources) S.sources = ev.sources;
      if (ev.note) S.notes.push(ev.note);
      if (ev.error) S.error = ev.error;
      if (ev.usage) S.usage = ev.usage;
      if (ev.done) S.seconds = ev.seconds;
      if (S.text.length - last > 60) { last = S.text.length; paintSynth(S, true); }
    });
  } catch (e) { S.error = e.message; }
  clearInterval(tick);
  $('#sRun').disabled = false; $('#sStatus').textContent = S.text ? '統合回答を作りました（履歴に保存しました）' : '';
  paintSynth(S);
  if(S.text)await saveExtra({synthesis:S},run);
}
function paintSynth(S, live) {
  const out = $('#sOut'); if (!out) return;
  const meta = [];
  if (S.seconds != null) meta.push(fmtSec(S.seconds));
  if (S.search) meta.push('検索あり');
  const c = costOf(S.model, S.usage, S.at); if (c != null) meta.push(`約$${c.toFixed(3)}（約${yen(c)}）`);
  out.innerHTML = `<article class="card synthcard" data-testid="card-synth"><header><b>統合回答</b><span class="muted">${esc(modelName(S.provider, S.model))}・${LABEL[S.provider] || ''}</span></header>
    <div class="body">${S.text ? md(S.text) : live ? '<span class="spin"></span> <span class="muted">まとめています…</span>' : ''}${live && S.text ? '<span class="spin"></span>' : ''}
    ${S.error ? `<p class="err">${esc(S.error)}</p>` : ''}${S.notes && S.notes.length ? `<p class="note">${S.notes.map(esc).join(' / ')}</p>` : ''}
    ${S.sources && S.sources.length ? `<details class="srcs"><summary>参考にしたページ ${S.sources.length}件</summary><ol>${S.sources.map(s => `<li><a href="${esc(safeSourceUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a></li>`).join('')}</ol></details>` : ''}</div>
    <footer><span class="muted meta">${meta.join(' ・ ')}</span></footer></article>`;
  out.querySelectorAll('.body a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
}

// ---------- 書き出し ----------
const mdCell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
function fileBase() { const d = new Date(currentRun.at || Date.now()); const p = n => String(n).padStart(2, '0'); return `aimodel-kurabe-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }
function exportMd() {
  const run = currentRun, L = [];
  const f1 = v => v == null ? '—' : (+v.toFixed(1)).toString();
  L.push('# AIモデル くらべ', '', `- 日時: ${new Date(run.at || Date.now()).toLocaleString('ja-JP')}`, `- ジャンル: ${run.genre || '—'}`,
    `- 比べたモデル: ${run.items.map(it => `${itemName(it)}（${LABEL[it.provider] || it.provider}）`).join('、')}`);
  if (run.items.some(it => it.deep)) L.push('- ディープリサーチ: あり');
  L.push('', '## 質問', '', run.prompt);
  run.items.forEach(it => {
    L.push('', `## ${itemName(it)}（${LABEL[it.provider] || it.provider}）`);
    turnsOf(it).forEach((u, i) => {
      if (i) L.push('', `### ${u.kind === 'debate' ? u.label : '続けて質問: ' + u.prompt}`);
      L.push('', u.text || (u.error ? `（エラー: ${u.error}）` : '（回答なし）'));
      if (u.sources && u.sources.length) L.push('', '参考にしたページ:', '', ...u.sources.map(s => `- [${mdCell(s.title || s.url)}](${s.url})`));
      const m = metaParts(u, it); if (m) L.push('', `> ${m}`);
    });
  });
  const A = run.analysis;
  if (A && A.data) {
    const items = A.map.map(i => run.items[i]).filter(Boolean), nm = i => items[i] ? itemName(items[i]) : letter(i);
    L.push('', '## 違いの分析', '', `分析したモデル: ${modelName(A.provider, A.model)}`);
    if ((A.data.common || []).length) L.push('', '### 共通している点', '', ...A.data.common.map(x => '- ' + x));
    const uq = Object.entries(A.data.unique || {}).filter(([, v]) => Array.isArray(v) && v.length);
    if (uq.length) { L.push('', '### それぞれにしかない指摘'); uq.forEach(([k, v]) => L.push('', `**${nm(k.charCodeAt(0) - 65)}**`, '', ...v.map(x => `- ${x.point || x}`))); }
    const cl = (A.data.claims || []).filter(c => c && c.topic);
    if (cl.length) {
      L.push('', '### 主張の突き合わせ', '', `| 論点 | ${items.map((_, i) => mdCell(nm(i))).join(' | ')} |`, `|${'---|'.repeat(items.length + 1)}`);
      cl.forEach(c => L.push(`| ${mdCell(c.topic)} | ${items.map((_, i) => { const x = (c.values || {})[letter(i)]; return mdCell(typeof x === 'string' ? x : (x && x.v) || '言及なし'); }).join(' | ')} |`));
    }
  }
  const J = run.judge;
  if (J && J.judges && J.judges.some(j => j.scores)) {
    L.push('', '## AIによる評価', '', `審査員: ${J.judges.map(j => modelName(j.provider, j.model)).join('、')}`, '',
      `| 順位 | モデル | 総合 | ${CRIT.map(c => c[1]).join(' | ')} |`, `|${'---|'.repeat(CRIT.length + 3)}`);
    aggregate(J).forEach(r => L.push(`| ${r.rank ?? '—'} | ${mdCell(aName(r.a))} | ${f1(r.overall)} | ${CRIT.map(([k]) => f1(r[k])).join(' | ')} |`));
    J.judges.filter(j => j.summary).forEach(j => L.push('', `**${modelName(j.provider, j.model)} の総評**: ${j.summary}`));
  }
  const S = run.synth;
  if (S && S.text) L.push('', '## 統合回答', '', `まとめたモデル: ${modelName(S.provider, S.model)}`, '', S.text);
  return L.join('\n') + '\n';
}
function exportHtml() {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AIモデル くらべ ${esc(run0())}</title>
<style>body{max-width:880px;margin:28px auto;padding:0 18px;font:15px/1.8 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;color:#1d1d1b}
h1{font-size:22px}h2{font-size:18px;margin-top:2em;border-bottom:1px solid #ddd;padding-bottom:4px}h3{font-size:15px}
table{border-collapse:collapse;font-size:13px;display:block;overflow-x:auto}th,td{border:1px solid #ccc;padding:4px 8px;vertical-align:top}th{background:#f2f2ef}
pre{background:#f4f4f1;padding:10px;overflow:auto;border-radius:6px}code{background:#f4f4f1;padding:1px 4px;border-radius:4px}blockquote{color:#666;margin:0;padding-left:12px;border-left:3px solid #ddd;font-size:13px}
a{color:#1f6f6b}@media print{body{margin:0;max-width:none}a{color:inherit}}</style></head><body>${md(exportMd())}</body></html>`;
}
const run0 = () => (currentRun.prompt || '').slice(0, 30);
function download(name, text, type) {
  try {
    const url = URL.createObjectURL(new Blob([text], {type: type + ';charset=utf-8'}));
    const a = Object.assign(document.createElement('a'), {href: url, download: name});
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch {
    navigator.clipboard.writeText(text).then(() => alert('ダウンロードできないため、クリップボードにコピーしました。'), () => {});
  }
}

// ---------- おすすめのモデル（ジャンル別の成績から） ----------
let recoTimer, recoSeq = 0;
$('#prompt').addEventListener('input', () => { clearTimeout(recoTimer); recoTimer = setTimeout(loadReco, 600); });
async function loadReco() {
  const q = $('#prompt').value.trim(), el = $('#reco');
  if (q.length < 4) { el.hidden = true; return; }
  const seq = ++recoSeq;
  let d; try { d = await api('/api/recommend?q=' + encodeURIComponent(q)); } catch { return; }
  if (seq !== recoSeq) return;
  const avail = d.models.filter(m => state.keys[m.provider] && (state.models[m.provider] || []).some(x => x.id === m.model));
  el.hidden = false;
  if (!avail.length) { el.innerHTML = `<span class="muted">ジャンル: <b>${esc(d.genre)}</b>（AIによる評価がたまると、このジャンルで成績のよいモデルをおすすめします）</span>`; return; }
  avail.forEach(m => { m.cost = m.usage ? costOf(m.model, m.usage) : null; });
  const top = avail.slice(0, 3);
  const best = top[0].scores.overall;
  const value = avail.filter(m => m.cost != null && m.scores.overall >= best - 1).sort((a, b) => a.cost - b.cost)[0];
  const keyOf = m => m.provider + ':' + m.model;
  const pick = [...new Set([...top, ...(value ? [value] : [])].map(keyOf))];
  const nm = m => modelName(m.provider, m.model);
  el.innerHTML = `<span class="muted">ジャンル <b>${esc(d.genre)}</b>${d.basis === 'all' ? '（このジャンルの記録が少ないため全体の成績）' : ''}で評価が高いのは</span>
    ${top.map(m => `<b>${esc(nm(m))}</b><span class="muted">（${(+m.scores.overall.toFixed(1))}点）</span>`).join('・')}
    ${value ? `<span class="muted">／ 費用対効果なら</span> <b>${esc(nm(value))}</b><span class="muted">（${(+value.scores.overall.toFixed(1))}点・約${yen(value.cost)}）</span>` : ''}
    <button class="link" id="recoPick" data-testid="button-reco-pick">これらを選ぶ</button>`;
  $('#recoPick').onclick = () => {
    selected.clear(); pick.forEach(k => selected.add(k)); saveSel(); renderModels();
    $('#status').textContent = `おすすめの${pick.length}モデルを選びました`;
  };
}

// ---------- 費用対効果のグラフ・ジャンル別の成績 ----------
function valueChart(ms, axis, mname) {
  const pts = ms.map(m => ({m, x: axis === 'time' ? m.seconds : (m.cost != null ? m.cost * 150 : null), y: m.scores.overall}))
    .filter(p => p.x != null && p.x > 0 && p.y != null);
  if (pts.length < 2) return '<p class="muted">点を打てるデータがまだ足りません（費用・時間が分かる評価済みの回答が2つ以上必要です）。</p>';
  const W = 720, H = 340, L = 44, R = 16, T = 14, B = 40;
  const lx = v => Math.log10(v);
  let x0 = Math.min(...pts.map(p => lx(p.x))), x1 = Math.max(...pts.map(p => lx(p.x)));
  if (x1 - x0 < 0.5) { x0 -= 0.25; x1 += 0.25; } else { const pad = (x1 - x0) * 0.06; x0 -= pad; x1 += pad; }
  let y0 = Math.max(0, Math.floor(Math.min(...pts.map(p => p.y)) - 0.5)), y1 = Math.min(10, Math.ceil(Math.max(...pts.map(p => p.y)) + 0.3));
  if (y1 - y0 < 2) y0 = Math.max(0, y1 - 2);
  const X = v => L + (lx(v) - x0) / (x1 - x0) * (W - L - R), Y = v => T + (y1 - v) / (y1 - y0) * (H - T - B);
  // 効率のよい境界線：左から見て、それまでより点が高いもの
  const sorted = [...pts].sort((a, b) => a.x - b.x || b.y - a.y);
  const front = []; let best = -1;
  for (const p of sorted) if (p.y > best + 1e-9) { front.push(p); best = p.y; }
  const fset = new Set(front);
  let g = '';
  for (let v = Math.ceil(y0); v <= y1; v++) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="ax">${v}</text>`;
  for (let e = Math.ceil(x0); e <= Math.floor(x1); e++) {
    const v = 10 ** e;
    const lab = axis === 'time' ? (v >= 60 ? `${+(v / 60).toPrecision(2)}分` : `${+v.toPrecision(2)}秒`) : (v >= 1 ? `${+v.toPrecision(2)}円` : `${+v.toPrecision(1)}円`);
    g += `<line y1="${T}" y2="${H - B}" x1="${X(v)}" x2="${X(v)}" class="gl"/><text x="${X(v)}" y="${H - B + 16}" text-anchor="middle" class="ax">${lab}</text>`;
  }
  g += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" class="ax">${axis === 'time' ? '平均時間（対数）' : '1回あたりの平均費用（円・対数）'}</text>`;
  g += `<text x="12" y="${T + (H - T - B) / 2}" text-anchor="middle" class="ax" transform="rotate(-90 12 ${T + (H - T - B) / 2})">総合点</text>`;
  if (front.length > 1) g += `<polyline class="front" points="${front.map(p => `${X(p.x)},${Y(p.y)}`).join(' ')}"/>`;
  const placed = [];
  for (const p of pts) {
    const cx = X(p.x), cy = Y(p.y), on = fset.has(p);
    const nm = mname(p.m), label = nm.length > 26 ? nm.slice(0, 25) + '…' : nm;
    let ly = cy - 9; while (placed.some(q => Math.abs(q[0] - cx) < 90 && Math.abs(q[1] - ly) < 12)) ly += 13;
    placed.push([cx, ly]);
    const anchor = cx > W - 120 ? 'end' : 'start', lx2 = anchor === 'end' ? cx - 7 : cx + 7;
    const tip = `${mname(p.m)}（${LABEL[p.m.provider]}）総合${p.y.toFixed(1)}点・${axis === 'time' ? Math.round(p.x) + '秒' : '約' + yen(p.x / 150)}`;
    g += `<g><title>${esc(tip)}</title><circle cx="${cx}" cy="${cy}" r="${on ? 6 : 4.5}" fill="${PCOLOR[p.m.provider] || '#888'}" class="${on ? 'pf' : ''}"/>
      <text x="${lx2}" y="${ly}" text-anchor="${anchor}" class="pl${on ? ' on' : ''}">${esc(label)}</text></g>`;
  }
  const leg = [...new Set(pts.map(p => p.m.provider))].map(p => `<span><i style="background:${PCOLOR[p] || '#888'}"></i>${LABEL[p] || p}</span>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="費用対効果の散布図">${g}</svg><div class="legend2">${leg}<span><i class="fl"></i>お得な境界線</span></div>`;
}
function genreMatrix(d, mname) {
  const gs = Object.keys(d.genres || {});
  if (!gs.length) return '';
  const keys = {};
  gs.forEach(g => Object.entries(d.genres[g]).forEach(([k, v]) => { keys[k] = (keys[k] || 0) + v.n; }));
  const cols = Object.keys(keys).sort((a, b) => keys[b] - keys[a]).slice(0, 10);
  const nameK = k => { const [p, ...rest] = k.split(':'); const deep = rest[rest.length - 1] === 'deep'; const id = (deep ? rest.slice(0, -1) : rest).join(':');
    return mname({provider: p, model: id, isDeep: deep}); };
  const order = (d.genreList || gs).filter(g => d.genres[g]);
  return `<h3 class="th3">ジャンル別の総合点</h3><div class="tw"><table class="jtable gtable"><thead><tr><th>ジャンル</th>${cols.map(k => `<th>${esc(nameK(k))}</th>`).join('')}</tr></thead><tbody>` +
    order.map(g => {
      const row = d.genres[g], vals = cols.map(k => row[k] && row[k].avg), mx = Math.max(...vals.filter(v => v != null));
      return `<tr><td><b>${esc(g)}</b></td>${cols.map((k, i) => row[k] ? `<td class="num${vals[i] === mx && cols.filter(c => row[c]).length > 1 ? ' best' : ''}" title="${row[k].n}回">${(+row[k].avg.toFixed(1))}<br><small class="muted">${row[k].n}回</small></td>` : '<td class="num muted">—</td>').join('')}</tr>`;
    }).join('') + '</tbody></table></div><p class="muted small">ジャンルは質問文から自動で判定しています（比べた画面の上で直せます）。太字はそのジャンルでいちばん点の高いモデルです。</p>';
}


// ---------- 端末間の同期（GitHub） ----------
const isBusy = () => $('#runBtn').disabled || !!(currentRun && currentRun.busy) || !!document.querySelector('#judge .spin');
function paintSync(d) {
  const K = window.Kurabe; if (!K) return;
  const s = d || K.syncStatus(), el = $('#syncStatus');
  if (!s.on && s.state !== 'error') { el.className = 'muted syncst'; el.textContent = '同期していません（この端末だけに保存）'; $('#syncOff').hidden = true; return; }
  $('#syncOff').hidden = false;
  const t = s.at ? new Date(s.at).toLocaleString('ja-JP', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : '';
  if (s.state === 'syncing') { el.className = 'muted syncst'; el.innerHTML = '<span class="spin"></span> 同期中…'; }
  else if (s.state === 'error') { el.className = 'syncst err'; el.textContent = '同期できません: ' + (s.msg || ''); }
  else { el.className = 'syncst ok'; el.textContent = (s.msg || '同期済み') + (t ? `（${t}）` : ''); }
}
function fillSync() {
  const s = window.Kurabe.syncStatus();
  if (s.repo) $('#syncRepo').value = s.repo;
  $('#syncToken').placeholder = s.on ? '保存済み（変えるときだけ入力）' : 'github_pat_…';
  $('#syncPass').placeholder = s.hasPass ? '保存済み（変えるときだけ入力）' : '任意。設定するとAPIキーも暗号化して共有';
  paintSync();
}
async function reloadSettings() {
  const s = await api('/api/settings');
  state.keys = s.keys; renderKeys();
  selected = new Set(s.selected);
  opts = Object.assign(blankOpts(), s.options || {});
  jcfg = Object.assign({judges: [], search: false, excludeSelf: true, focus: ''}, s.judge || {});
  if (s.models_at && s.models_at !== state.modelsAt) applyModels(s.models, s.notes, s.models_at);
  renderAdv(); markAdvPreset(); renderModels(); renderHelpModels();
  if (currentRun && !$('#judge').hidden) renderAfter();
}
window.addEventListener('kurabe-storage',()=>{if(operationBusy){storageDirty=true;return;}reloadSettings().catch(()=>{});});
window.addEventListener('kurabe-sync', async e => {
  const d = e.detail || {}; paintSync(d);
  const ch = d.changes; if (!ch) return;
  try {
    if ((ch.settings || ch.keys) && !isBusy()) await reloadSettings();
    if ((ch.runs || []).length) {
      if (!$('#history').hidden) loadRuns();
      if (currentRun && currentRun.id && ch.runs.includes(currentRun.id) && !isBusy()) await openRun(currentRun.id).catch(() => {});
    }
    if ((ch.batches || []).length) refreshBatchInfo();
  } catch (err) { /* 次回に反映 */ }
});
$('#syncSave').onclick = async () => {
  const repo = $('#syncRepo').value.trim(), token = $('#syncToken').value.trim(), pass = $('#syncPass').value;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, ''))) { paintSync({on: true, state: 'error', msg: 'リポジトリは「ユーザー名/名前」の形で入れてください'}); return; }
  if (!token && !window.Kurabe.syncStatus().on) { paintSync({on: true, state: 'error', msg: 'トークンを入れてください'}); return; }
  $('#syncSave').disabled = true;
  try { await window.Kurabe.setSync({repo, token, pass}); $('#syncToken').value = ''; $('#syncPass').value = ''; }
  catch (err) { paintSync({on: true, state: 'error', msg: err.message}); }
  finally { $('#syncSave').disabled = false; fillSync(); }
};
$('#syncNow').onclick = async () => {
  if (!window.Kurabe.syncStatus().on) { paintSync({state: 'error', msg: '先にリポジトリとトークンを保存してください'}); return; }
  try { await window.Kurabe.sync(); } catch (err) { paintSync({on: true, state: 'error', msg: err.message}); }
};
$('#syncOff').onclick = async () => {
  if (!await askConfirm('この端末の同期をやめますか？（この端末とGitHubのデータはどちらも消えません）')) return;
  await window.Kurabe.setSync(null); $('#syncRepo').value = ''; fillSync();
};
$('#bkExport').onclick = async () => {
  const data = await window.Kurabe.exportAll(false);
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
  const a = document.createElement('a'); a.href = url; a.download = `aimodel-kurabe-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  $('#bkStatus').textContent = `${(data.runs || []).length}件の履歴を書き出しました`;
};
$('#bkImport').onclick = () => $('#bkFile').click();
$('#bkFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const n = (await window.Kurabe.importAll(JSON.parse(await f.text()))).runs;
    $('#bkStatus').textContent = `${n}件の履歴を読み込みました`;
    await reloadSettings(); if (!$('#history').hidden) loadRuns();
  } catch (err) { $('#bkStatus').innerHTML = `<span class="err">読み込めません: ${esc(err.message)}</span>`; }
};

// ---------- ヘルプ（AIでエラーを調べる） ----------
const HELP_ORDER = ['gemini', 'openai', 'anthropic', 'xai', 'deepseek', 'mistral'];
const helpErrs = [];
let helpCtl = null;
function helpProviders() { return PROVIDERS.filter(p => state.keys[p] && (state.models[p] || []).length); }
function renderHelpModels() {
  const sel = $('#helpModel'); if (!sel) return;
  const provs = helpProviders();
  if (!provs.length) { sel.innerHTML = '<option value="">（先にAPIキーを登録してください）</option>'; return; }
  const cur = sel.value || localStorage.getItem('kurabe_help_model') || '';
  sel.innerHTML = provs.map(p => `<optgroup label="${esc(LABEL[p])}">` + organize(p, true).families.filter(F => !F.key.startsWith('zz')).flatMap(F => F.groups).map(g => {
    const t = g.tier != null ? `［${TIER_NAMES[g.tier]}］` : '';
    return `<option value="${esc(p + ':' + g.main.id)}">${esc(prettyName(p, g.main))} ${t}</option>`;
  }).join('') + '</optgroup>').join('');
  const has = v => [...sel.options].some(o => o.value === v);
  if (cur && has(cur)) sel.value = cur;
  else {
    const p = HELP_ORDER.find(x => provs.includes(x)), id = p && presetPick(p, 'balance');
    if (id && has(p + ':' + id)) sel.value = p + ':' + id;
  }
}
$('#helpModel').onchange = e => localStorage.setItem('kurabe_help_model', e.target.value);
function whereOf(el) {
  const card = el.closest('.card');
  if (card) { const b = card.querySelector('header b'), m = card.querySelector('header .muted'); return `${m ? m.textContent + ' の ' : ''}${b ? b.textContent : ''} の回答`; }
  const pn = el.closest('[data-testid^=status-models-]');
  if (pn) { const p = pn.dataset.testid.replace('status-models-', ''); return `${LABEL[p] || p} のモデル一覧の取得`; }
  const ids = {judge: 'AIによる評価', analysis: '回答の分析', synth: 'まとめ', keyStatus: 'APIキーの保存・モデル一覧の取得', status: '質問の実行', runList: '履歴', tOut: '傾向', bkStatus: 'バックアップ', advStatus: '詳細設定', syncStatus: '端末間の同期'};
  for (const [id, name] of Object.entries(ids)) if (el.closest('#' + id)) return name;
  return '';
}
function noteError(msg, where) {
  msg = String(msg || '').trim(); if (!msg || msg.length < 3) return;
  const i = helpErrs.findIndex(x => x.msg === msg && x.where === where); if (i >= 0) helpErrs.splice(i, 1);
  helpErrs.unshift({msg, where, at: Date.now()}); helpErrs.length = Math.min(helpErrs.length, 12);
  if (!$('#help').hidden) renderHelpRecent();
}
function renderHelpRecent() {
  const box = $('#helpRecent');
  box.innerHTML = helpErrs.length ? '<span class="muted small">最近のエラー：</span>' + helpErrs.map((x, i) =>
    `<button data-he="${i}" title="${esc(x.msg)}" data-testid="button-help-recent-${i}">${esc((x.where ? x.where + '：' : '') + x.msg).slice(0, 70)}</button>`).join('') : '';
  box.querySelectorAll('[data-he]').forEach(b => b.onclick = () => openHelp(helpErrs[+b.dataset.he]));
}
function openHelp(x) {
  if ($('#help').hidden) toggle('#help');
  renderHelpModels(); renderHelpRecent();
  if (x) $('#helpQ').value = (x.where ? `【エラーが出た場所】${x.where}\n` : '') + `【エラーの文面】${x.msg}`;
  $('#help').scrollIntoView({behavior: 'smooth', block: 'start'});
}
$('#helpBtn').onclick = () => { toggle('#help'); if (!$('#help').hidden) { renderHelpModels(); renderHelpRecent(); } };
// 画面に出たエラーを拾い、横に「AIで調べる」を付ける
function tagErrors(root) {
  const list = root.matches && root.matches('.err') ? [root] : [...(root.querySelectorAll ? root.querySelectorAll('.err') : [])];
  for (const el of list) {
    if (el.dataset.h || el.closest('#help')) continue;
    el.dataset.h = '1';
    const msg = el.textContent.trim(), where = whereOf(el);
    if (!msg) continue;
    noteError(msg, where);
    const b = document.createElement('button'); b.className = 'link helpme'; b.textContent = 'AIで調べる'; b.dataset.testid = 'button-helpme';
    b.onclick = e => { e.stopPropagation(); openHelp({msg, where}); };
    el.after(b);
  }
}
new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) tagErrors(n); }).observe(document.body, {childList: true, subtree: true});
window.addEventListener('kurabe-sync', e => { const d = e.detail || {}; if (d.state === 'error' && d.msg) noteError(d.msg, '端末間の同期'); });
function helpPrompt(q) {
  const ua = navigator.userAgent, dev = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : '不明';
  const br = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '不明';
  const ss = window.Kurabe ? window.Kurabe.syncStatus() : {};
  const sel = [...selected].map(k => { const i = k.indexOf(':'); return `${LABEL[k.slice(0, i)] || k.slice(0, i)} ${k.slice(i + 1)}`; });
  return [
    'あなたは「AIモデル くらべ」というWebアプリのサポート担当です。利用者が困っていることやエラーについて、原因と解決策を調べて日本語で答えてください。',
    '', '【アプリの仕組み】',
    '- ブラウザだけで動くWebアプリ（GitHub Pagesで配信）。サーバーはなく、各社の公式APIをブラウザから直接呼び出す。',
    '- 対応: OpenAI（Responses API）、Anthropic Claude（Messages API）、Google Gemini（Gemini API / Interactions API）、xAI Grok（Responses API）、DeepSeek（Responses/Chat Completions API）、Mistral（Conversations API、Web検索なしの場合は Chat Completions）。',
    '- APIキーは利用者の端末のブラウザ（IndexedDB）に保存。「キーの合言葉」を設定すると暗号化して同期リポジトリにも保存。',
    '- 機能: 同じ質問を複数モデルに送って比べる / Web検索 / ディープリサーチ / あとで安く（各社のバッチAPI、約半額） / AIによる評価（審査員モデルが採点） / 回答の分析・まとめ / 傾向 / 履歴 / 端末間の同期（GitHubの非公開リポジトリにGit Data APIで保存。Fine-grained tokenでContents: Read and writeが必要） / バックアップ。',
    '- 設定画面の項目: 「APIキー」（保存してモデル一覧を取得）、「比べるモデル」（まとめて選ぶ: 最新フラッグシップ / バランス / 最安値、選択中のモデルの×で外す）、「詳細設定」（まとめて設定: 最高品質 / 既定 / 最安値）、「端末間の同期」（リポジトリ「ユーザー名/リポジトリ名」、トークン、キーの合言葉、保存して同期、今すぐ同期、同期をやめる）、「バックアップ」。',
    '- モデルが対応していない設定は自動で外して再実行し、注記を出す仕組みがある。',
    '', '【利用者の今の状態】',
    `- 端末: ${dev} / ブラウザ: ${br} / 画面の版: ${'w3'}`,
    `- 今日: ${new Date().toLocaleDateString('ja-JP')}`,
    `- APIキーを登録済みの会社: ${PROVIDERS.filter(p => state.keys[p]).map(p => LABEL[p]).join('、') || 'なし'}`,
    `- 比べるモデル: ${sel.join('、') || 'なし'}`,
    `- 同期: ${ss.on ? `オン（${ss.repo}）${ss.state === 'error' ? ' / エラー: ' + ss.msg : ''}` : 'オフ'}`,
    `- 質問欄のスイッチ: Web検索 ${$('#searchToggle').checked ? 'オン' : 'オフ'} / ディープリサーチ ${$('#deepToggle').checked ? 'オン' : 'オフ'} / あとで安く ${$('#batchToggle').checked ? 'オン' : 'オフ'}`,
    '', '【答え方】',
    '- 必要に応じてWeb検索で各社の公式ドキュメント・料金・プラン・障害情報など最新の情報を確かめてから答える。確かめた情報には出典URLを付ける。',
    '- 次の順に、短く分かりやすく: 1. 原因（可能性の高い順） 2. このアプリでの直し方（画面のどこを押すか） 3. 各社のサイト側で必要な操作（あれば） 4. それでも直らないとき。',
    '- このアプリ自体の不具合と考えられる場合は、そうはっきり書く。',
    '- APIキーやトークンの値を貼り付けるよう求めない。',
    '', '【利用者の相談】', '<<<', q, '>>>',
  ].join('\n');
}
$('#helpRun').onclick = async () => {
  const q = $('#helpQ').value.trim(), v = $('#helpModel').value;
  if (!q) { $('#helpStatus').textContent = '困っていることやエラーの文面を入れてください'; return; }
  if (!v) { $('#helpStatus').textContent = '先に設定でAPIキーを登録してください'; return; }
  const i = v.indexOf(':'), provider = v.slice(0, i), model = v.slice(i + 1);
  const out = $('#helpOut'), r = {text: '', notes: [], sources: [], error: '', usage: null};
  const paint = () => {
    out.innerHTML = (r.text ? md(r.text) : '<span class="spin"></span> <span class="muted">調べています…</span>') +
      (r.error ? `<p class="err">${esc(r.error)}</p>` : '') +
      (r.notes.length ? `<p class="note">${r.notes.map(esc).join(' / ')}</p>` : '') +
      (r.sources.length ? `<details class="srcs"><summary>参考にしたページ ${r.sources.length}件</summary><ol>${r.sources.map(s => `<li><a href="${esc(safeSourceUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.title || s.url)}</a></li>`).join('')}</ol></details>` : '');
    out.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
    out.querySelectorAll('table').forEach(t => { if (t.parentElement.classList.contains('tw')) return; const w = document.createElement('div'); w.className = 'tw'; t.replaceWith(w); w.appendChild(t); });
  };
  helpCtl = new AbortController(); $('#helpRun').disabled = true; $('#helpStop').disabled = false;
  $('#helpStatus').textContent = `${modelName(provider, model)}（${LABEL[provider]}）に聞いています…`; paint();
  try {
    await askStream({provider, model, prompt: helpPrompt(q), search: $('#helpSearch').checked, options: {}}, helpCtl.signal, ev => {
      if (ev.replace != null) r.text = ev.replace;
      if (ev.t) r.text += ev.t;
      if (ev.note) r.notes.push(ev.note);
      if (ev.error) r.error = ev.error;
      if (ev.sources) r.sources = ev.sources;
      if (ev.usage) r.usage = ev.usage;
      paint();
    });
  } catch (e) { r.error = helpCtl.signal.aborted ? '停止しました' : e.message; }
  paint();
  $('#helpRun').disabled = false; $('#helpStop').disabled = true;
  const c = costOf(model, r.usage, Date.now());
  $('#helpStatus').textContent = r.error && !r.text ? '' : `${modelName(provider, model)}（${LABEL[provider]}）の回答` + (c ? `・約$${c.toFixed(4)}（${c * 150 < 1 ? '1円未満' : '約' + Math.round(c * 150) + '円'}）` : '');
};
$('#helpStop').onclick = () => helpCtl && helpCtl.abort();

// ---------- 起動 ----------
(async () => {
  try {
    const s = await api('/api/settings');
    state.keys = s.keys; state.models = s.models; state.notes = s.notes;
    selected = new Set(s.selected);
    opts = Object.assign(blankOpts(), s.options || {});
    state.models = Object.assign(Object.fromEntries(PROVIDERS.map(p => [p, []])), s.models || {});
    jcfg = Object.assign({judges: [], search: false, excludeSelf: true, focus: ''}, s.judge || {});
    state.modelsAt = s.models_at || 0;
    followPresets(); saveSel(true); saveJcfg();
    renderAdv(); markAdvPreset();
    renderKeys(); renderModels();
    if (!PROVIDERS.some(p => state.keys[p]) || !selected.size) $('#setup').hidden = false;
    refreshBatchInfo();
    fillSync(); renderHelpModels();
  } catch (e) {
    $('#status').innerHTML = `<span class="err">読み込みに失敗しました: ${esc(e.message)}</span>`;
  }
})();
})();
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const c = document.querySelector('.card.expanded'); if (c) c.querySelector('.wide').click();
});
