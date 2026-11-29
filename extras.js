// 追加機能。本体の app.js / backend.js には手を入れず、画面の部品と保存データの読み取りだけを使う。
// 保存先はこの端末の localStorage。端末間の同期には含まれない。
(() => {
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
function el(tag, attrs, text) {
  const e = document.createElement(tag);
  for (const k in (attrs || {})) {
    if (k === 'class') e.className = attrs[k];
    else if (k === 'testid') e.dataset.testid = attrs[k];
    else e.setAttribute(k, attrs[k]);
  }
  if (text != null) e.textContent = text;
  return e;
}
function load(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function show(e, on) { e.style.display = on ? '' : 'none'; }
function safe(name, fn) { try { fn(); } catch (e) { console.warn('extras: ' + name, e); } }
const picks = () => $$('#selectedBar .pick').length;
const repeat = () => +(($('#repeatSel') || {}).value) || 1;
safe('more', () => {
  const info = $('#moreInfo'); if (!info) return;
  const upd = () => {
    const on = [];
    if ($('#deepToggle') && $('#deepToggle').checked) on.push('ディープリサーチ');
    if ($('#batchToggle') && $('#batchToggle').checked) on.push('あとで安く');
    if (repeat() > 1) on.push(repeat() + '回実行');
    const t = on.length ? '（オン：' + on.join('・') + '）' : '';
    if (info.textContent !== t) info.textContent = t;
  };
  document.addEventListener('change', upd); setInterval(upd, 2000); upd();
});
safe('count', () => {
  const st = $('#status'); if (!st) return;
  const c = el('span', {id: 'xCount', testid: 'text-run-count'});
  st.parentNode.insertBefore(c, st);
  const upd = () => {
    const n = picks(), r = repeat();
    const t = !n ? 'モデルが選ばれていません' : r > 1 ? `${n}モデル × ${r}回 ＝ ${n * r}件の回答` : `${n}モデルに送信`;
    if (c.textContent !== t) c.textContent = t;
  };
  const bar = $('#selectedBar'); if (bar) new MutationObserver(upd).observe(bar, {childList: true});
  document.addEventListener('change', upd); upd();
});
safe('templates', () => {
  const prompt = $('#prompt'), reco = $('#reco'); if (!prompt || !reco) return;
  const KEY = 'kurabe_x_templates';
  let list = load(KEY, []); if (!Array.isArray(list)) list = [];
  const row = el('div', {class: 'row xtpl'});
  const sel = el('select', {id: 'xTplSel', testid: 'select-template', 'aria-label': 'テンプレート'});
  const bSave = el('button', {id: 'xTplSave', testid: 'button-template-save'}, '今の質問をテンプレートに保存');
  const bDel = el('button', {class: 'link', id: 'xTplDel', testid: 'button-template-delete'}, '削除');
  const msg = el('span', {class: 'muted', testid: 'status-template'});
  row.append(sel, bSave, bDel, msg);
  const sub = el('div', {class: 'row xtpl xvars'});
  reco.parentNode.insertBefore(row, reco); reco.parentNode.insertBefore(sub, reco);
  const RE = /\{([^{}\n]{1,20})\}/g;
  const disarm = () => { bDel.dataset.arm = ''; bDel.textContent = '削除'; };
  const closeSub = () => { sub.textContent = ''; show(sub, false); };
  const render = () => {
    sel.textContent = '';
    sel.append(el('option', {value: ''}, list.length ? `テンプレートを選ぶ（${list.length}件）` : 'テンプレートはまだありません'));
    list.forEach((t, i) => sel.append(el('option', {value: String(i)}, t.n)));
    sel.disabled = !list.length; show(bDel, false); disarm();
  };
  const fill = text => { prompt.value = text; prompt.dispatchEvent(new Event('input', {bubbles: true})); prompt.focus(); };
  const today = () => new Date().toLocaleDateString('ja-JP', {year: 'numeric', month: 'long', day: 'numeric'});
  sel.onchange = () => {
    closeSub(); disarm(); msg.textContent = '';
    const t = sel.value === '' ? null : list[+sel.value];
    show(bDel, !!t); if (!t) return;
    const names = [...new Set([...t.q.matchAll(RE)].map(m => m[1]))].filter(n => n !== '今日');
    const apply = vals => fill(t.q.replace(RE, (m, n) => n === '今日' ? today() : (vals[n] ? vals[n] : m)));
    if (!names.length) { apply({}); return; }
    const inputs = {};
    names.forEach(n => {
      const lab = el('label', null, n), inp = el('input', {type: 'text', 'aria-label': n});
      inputs[n] = inp; lab.append(inp); sub.append(lab);
    });
    const go = el('button', {class: 'primary', testid: 'button-template-apply'}, '質問欄に入れる');
    go.onclick = () => { const v = {}; names.forEach(n => { v[n] = inputs[n].value.trim(); }); apply(v); closeSub(); };
    sub.append(go); show(sub, true); inputs[names[0]].focus();
  };
  bSave.onclick = () => {
    const q = prompt.value.trim(); closeSub(); disarm();
    if (!q) { msg.textContent = '先に質問を入力してください'; return; }
    msg.textContent = '';
    const name = el('input', {type: 'text', 'aria-label': 'テンプレートの名前', placeholder: 'テンプレートの名前', testid: 'input-template-name'});
    name.value = q.replace(/\s+/g, ' ').slice(0, 20);
    const ok = el('button', {testid: 'button-template-name-ok'}, '保存');
    const no = el('button', {class: 'link'}, 'やめる');
    const hint = el('span', {class: 'muted'}, '質問の中に {場所} のように書くと、使うときに入力欄が出ます。{今日} は今日の日付になります。');
    ok.onclick = () => {
      const n = name.value.trim(); if (!n) { name.focus(); return; }
      const i = list.findIndex(t => t.n === n);
      if (i >= 0) list[i] = {n, q}; else list.push({n, q});
      save(KEY, list); render(); closeSub();
      msg.textContent = `「${n}」を保存しました（この端末の中だけ）`;
    };
    no.onclick = closeSub;
    sub.append(name, ok, no, hint); show(sub, true); name.focus(); name.select();
  };
  bDel.onclick = () => {
    if (sel.value === '') return;
    if (bDel.dataset.arm !== '1') { bDel.dataset.arm = '1'; bDel.textContent = 'もう一度押すと削除'; return; }
    const t = list.splice(+sel.value, 1)[0]; save(KEY, list); render(); closeSub();
    msg.textContent = t ? `「${t.n}」を削除しました` : '';
  };
  render(); closeSub();
});
safe('history', () => {
  const ul = $('#runList'); if (!ul) return;
  const KEY = 'kurabe_x_favs';
  let favs = load(KEY, {}); if (!favs || typeof favs !== 'object') favs = {};
  const row = el('div', {class: 'row xhist'});
  const q = el('input', {type: 'text', id: 'xHistQ', placeholder: '履歴を検索', 'aria-label': '履歴を検索', testid: 'input-history-search'});
  const lab = el('label', {class: 'muted'});
  const chk = el('input', {type: 'checkbox', id: 'xHistFav', testid: 'checkbox-history-fav'});
  lab.append(chk, document.createTextNode(' お気に入りだけ'));
  const cnt = el('span', {class: 'muted', testid: 'text-history-count'});
  row.append(q, lab, cnt); ul.parentNode.insertBefore(row, ul);
  const idOf = li => { const d = li.querySelector('[data-testid^="button-delete-run"]'); return d ? d.dataset.testid : ''; };
  const apply = () => {
    const items = [...ul.children].filter(li => li.tagName === 'LI');
    const ids = items.map(idOf);
    const canFav = items.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length;
    show(lab, canFav); if (!canFav) chk.checked = false;
    const word = q.value.trim().toLowerCase(); let shown = 0;
    items.forEach((li, i) => {
      const id = ids[i];
      let star = li.querySelector('.xfav');
      if (canFav && !star) {
        star = el('button', {class: 'link xfav', testid: 'button-fav-' + id.replace(/^button-delete-run-?/, '')});
        star.onclick = () => { const k = idOf(li); if (!k) return; if (favs[k]) delete favs[k]; else favs[k] = 1; save(KEY, favs); apply(); };
        li.insertBefore(star, li.firstChild);
      }
      if (star) {
        const on = !!favs[id];
        star.textContent = on ? '★' : '☆'; star.classList.toggle('on', on);
        star.setAttribute('aria-pressed', String(on));
        star.setAttribute('aria-label', on ? 'お気に入りから外す' : 'お気に入りに入れる');
        show(star, canFav);
      }
      const ok = (!word || li.textContent.toLowerCase().includes(word)) && (!chk.checked || !!favs[id]);
      li.style.display = ok ? '' : 'none'; if (ok) shown++;
    });
    cnt.textContent = (word || chk.checked) && items.length ? `${shown} / ${items.length}件` : '';
  };
  q.oninput = apply; chk.onchange = apply;
  new MutationObserver(apply).observe(ul, {childList: true}); apply();
});
safe('guide', () => {
  const ask = $('.ask'); if (!ask) return;
  const KEY = 'kurabe_x_guide_off';
  if (load(KEY, false)) return;
  const box = el('section', {class: 'panel xguide', id: 'xGuide', testid: 'section-guide'});
  box.append(el('h2', null, 'はじめに'));
  const ol = el('ol');
  const steps = [['APIキーを入れる', '使う会社のキーだけで大丈夫です'], ['比べるモデルを選ぶ', '「まとめて選ぶ」のボタンが手軽です'], ['端末間の同期を設定する', 'MacとiPhoneで履歴を共有するとき']].map(([t, h]) => {
    const li = el('li'); li.append(el('b', null, t), el('span', {class: 'st'}), el('span', {class: 'muted'}, ' ' + h)); ol.append(li); return li;
  });
  const row = el('div', {class: 'row'});
  const open = el('button', {class: 'primary', testid: 'button-guide-open'}, '設定を開く');
  const off = el('button', {class: 'link', testid: 'button-guide-close'}, '今後は表示しない');
  let timer = 0;
  open.onclick = () => { const s = $('#setup'); if (s && s.hidden && $('#setupBtn')) $('#setupBtn').click(); if (s) s.scrollIntoView({block: 'start'}); };
  off.onclick = () => { save(KEY, true); show(box, false); clearInterval(timer); };
  row.append(open, off); box.append(ol, row); show(box, false);
  ask.parentNode.insertBefore(box, ask);
  const upd = () => {
    const ph = ['openai', 'anthropic', 'gemini', 'xai', 'deepseek', 'mistral'].map(p => ($('#k_' + p) || {}).placeholder || '');
    const ready = !!ph[0];
    const done = [ph.some(s => s.indexOf('登録済み') === 0), picks() > 0, /同期済み/.test(($('#syncStatus') || {}).textContent || '')];
    steps.forEach((li, i) => { li.classList.toggle('done', done[i]); li.querySelector('.st').textContent = done[i] ? '済' : i === 2 ? '任意' : 'まだ'; });
    show(box, ready && !(done[0] && done[1]));
  };
  timer = setInterval(upd, 1500); upd();
});

// 4回目・費用集計。履歴の日付を基準に合算する。請求台帳ではない。
safe('cost', () => {
const reco=$('#reco');if(!reco)return;
const PKEY='kurabe_x_prices',BKEY='kurabe_x_budget';
let prices=load(PKEY,{}),budget=load(BKEY,{}),sum=null,bypass=false,loading=null;
const box=el('details',{class:'xcost',id:'xCost',testid:'details-cost'}),sm=el('summary'),line=el('span',{id:'xCostLine',testid:'text-cost-line'},'費用を集計中…'),body=el('div',{class:'xcostb'}),more=el('p',{class:'small',testid:'text-cost-more'}),row=el('div',{class:'row'}),msg=el('p',{role:'status',testid:'status-budget-save'});
sm.append(line);const input=(id,text)=>{const lab=el('label',null,text+' '),x=el('input',{id,type:'number',min:'0',step:'any',inputmode:'decimal',testid:'input-'+id});lab.append(x,document.createTextNode(' 円'));row.append(lab);return x;};
const day=input('xBudDay','1日の目安上限'),mon=input('xBudMon','1か月の目安上限');
const note=el('p',{class:'small'},'4回目・費用集計 v1。リサーチ＋アプリ作成の、保存されている履歴からの概算（1ドル150円）。空欄・0＝上限なし。この端末だけの設定です。上限到達時はリサーチの「くらべる」の前に確認します。アプリ作成の開始・途中、評価・ヘルプ等の個別実行をこの日月上限では止めません。');
const limits=el('p',{class:'small'},'Web検索料金、通信失敗分、削除・自動削除された履歴は含みません。単価不明分も除外します。日付は履歴の作成日基準で、追加改修や後日の評価の費用も元の履歴の日にまとまります。実際に支払った日別の金額ではありません。実行中の料金や他タブの同時実行を予約しないため、上限を超えることがあります。');
body.append(more,row,msg,note,limits);box.append(sm,body);reco.before(box);
const over=el('div',{class:'xover',id:'xOver',testid:'box-budget-over'}),why=el('p'),buttons=el('div',{class:'row'}),no=el('button',{class:'primary',testid:'button-budget-cancel'},'やめる'),go=el('button',{testid:'button-budget-go'},'それでも今回だけ実行');buttons.append(no,go);over.append(why,buttons);show(over,false);reco.before(over);
const valid=v=>typeof v==='number'&&Number.isFinite(v)&&v>0?v:0;
function readBudget(){const b=load(BKEY,{});budget={d:valid(b.d),m:valid(b.m)};}
readBudget();day.value=budget.d||'';mon.value=budget.m||'';
function saveBudget(){if(!day.validity.valid||!mon.validity.valid){msg.textContent='0以上の数値を入力してください。';return;}const b={d:Number(day.value)||0,m:Number(mon.value)||0};try{localStorage.setItem(BKEY,JSON.stringify(b));budget=b;msg.textContent='この端末に保存しました。';render();}catch(e){msg.textContent='保存できませんでした。以前の設定のままです。';}}
day.onchange=mon.onchange=saveBudget;
const yen=n=>(Math.round(n*10)/10).toLocaleString('ja-JP')+'円';
function learnPrices(){let changed=false;for(const chip of $$('#modelLists label.chip')){const id=chip.title,pe=chip.querySelector('.price');if(!id||!pe)continue;const m=/入力 \$([\d.]+) \/ 出力 \$([\d.]+)/.exec(pe.title||'');if(!m)continue;const rec={i:+m[1],o:+m[2]},pm=/キャンペーン価格 (\d{1,2})\/(\d{1,2})まで(?:（\d{1,2}\/\d{1,2}から \$([\d.]+) \/ \$([\d.]+)）)?/.exec(pe.title);if(pm){const old=prices[id];if(old&&old.pt===pm[0]&&old.u)rec.u=old.u;else{const now=new Date(),d=new Date(now.getFullYear(),+pm[1]-1,+pm[2],23,59,59);if(d-now>183*864e5)d.setFullYear(d.getFullYear()-1);rec.u=d.getTime();}rec.pt=pm[0];if(pm[3]){rec.ai=+pm[3];rec.ao=+pm[4];}}if(JSON.stringify(prices[id])!==JSON.stringify(rec)){prices[id]=rec;changed=true;}}if(changed)save(PKEY,prices);}
function readRuns(){return new Promise(resolve=>{let req;try{req=indexedDB.open('ai-kurabe');}catch(e){resolve(null);return;}req.onupgradeneeded=()=>{try{req.transaction.abort();}catch(e){}};req.onerror=e=>{e.preventDefault();resolve(null);};req.onblocked=()=>resolve(null);req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>db.close();if(!db.objectStoreNames.contains('runs')){db.close();resolve([]);return;}try{const tx=db.transaction('runs','readonly'),g=tx.objectStore('runs').getAll();let data;g.onsuccess=()=>{data=g.result;};tx.oncomplete=()=>{db.close();resolve(data||[]);};tx.onerror=tx.onabort=()=>{db.close();resolve(null);};}catch(e){db.close();resolve(null);}};});}
function collect(node,out,seen=new Set(),depth=0){if(!node||typeof node!=='object'||depth>12||seen.has(node))return;seen.add(node);if(Array.isArray(node)){node.forEach(x=>collect(x,out,seen,depth+1));return;}if(typeof node.model==='string'&&node.usage&&typeof node.usage==='object')out.push(node);for(const k of Object.keys(node))if(!['usage','text','sources','thoughts'].includes(k))collect(node[k],out,seen,depth+1);}
function amount(model,u,at,prices){const p=prices[model];if(!p||!u||(u.in==null&&u.out==null))return null;const after=p.u&&at>p.u;const i=after?p.ai:p.i,o=after?p.ao:p.o,di=u.disc==null?1:u.disc;const a=u.in==null?0:u.in,b=u.out==null?0:u.out;if(![i,o,di,a,b].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0))return null;return(a*i+b*o)/1e6*di*150;}
function summarize(runs,builds,prices,now=new Date()){const d0=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime(),m0=new Date(now.getFullYear(),now.getMonth(),1).getTime();const s={day:0,mon:0,research:0,builder:0,unknown:0,searches:0};const add=(v,t,k)=>{if(!Number.isFinite(t)||t<m0||t>now.getTime())return;if(v==null){s.unknown++;return;}s.mon+=v;s[k]+=v;if(t>=d0)s.day+=v;};for(const r of runs){if(!r||r.deleted)continue;const at=r.at*1000;if(!Number.isFinite(at)||at<m0||at>now.getTime())continue;const a=[];const seen=new Set();[r.results,r.judge,r.extra].forEach(n=>collect(n,a,seen));for(const x of a){if(typeof x.searches==='number')s.searches+=x.searches;add(amount(x.model,x.usage,at,prices),at,'research');}}const ids=new Set();for(const b of builds){if(!b||ids.has(b.id))continue;ids.add(b.id);const at=b.at;add(typeof b.cost==='number'&&Number.isFinite(b.cost)&&b.cost>=0?b.cost:null,at,'builder');if(b.unknown&&Number.isFinite(at)&&at>=m0&&at<=now.getTime())s.unknown++;}return s;}
function level(sum,budget){if(!sum)return 0;let lv=0;for(const[lim,v]of[[budget.d,sum.day],[budget.m,sum.mon]])if(typeof lim==='number'&&Number.isFinite(lim)&&lim>0)lv=Math.max(lv,v>=lim?2:v>=lim*.8?1:0);return lv;}
function render(){if(!sum){line.textContent='費用の集計ができません。実行前に再確認します。';more.textContent='保存データを読めないため、0円とは判定していません。';return;}const lv=level(sum,budget);line.textContent='合算の概算：今日 約'+yen(sum.day)+' ・ 今月 約'+yen(sum.mon)+(lv===2?' ・ 目安上限に達しています':lv===1?' ・ 上限の8割です':'');line.className=lv===2?'over':lv===1?'warn':'';more.textContent='今月の内訳：リサーチ 約'+yen(sum.research)+' ／ アプリ作成 約'+yen(sum.builder)+'。計算から除いた不明項目 '+sum.unknown+'件。Web検索 '+sum.searches+'回（料金別）。'+(budget.d?'1日の目安 '+yen(budget.d)+'。':'')+(budget.m?'1か月の目安 '+yen(budget.m)+'。':'');}
async function refresh(){if(loading)return loading;loading=(async()=>{try{readBudget();prices=load(PKEY,{});if(!prices||typeof prices!=='object')prices={};learnPrices();const runs=await readRuns();const builds=JSON.parse(localStorage.getItem('kurabe_x_builds')||'[]');sum=runs&&Array.isArray(builds)?summarize(runs,builds,prices):null;}catch(e){sum=null;}render();})();try{await loading;}finally{loading=null;}}
let waiting=false;function replay(){bypass=true;try{$('#runBtn').click();}finally{bypass=false;}}
async function check(){if(waiting)return;waiting=true;try{await refresh();if(sum&&level(sum,budget)<2){show(over,false);replay();return;}why.textContent=sum?'リサーチとアプリ作成の合算が目安上限に達しています（今日 約'+yen(sum.day)+' ／ 今月 約'+yen(sum.mon)+'）。料金はさらに増えます。今回だけ実行しますか。':'費用を集計できず、上限以内か確認できません。今回だけ実行しますか。';show(over,true);over.scrollIntoView({block:'nearest'});no.focus();}finally{waiting=false;}}
function intercept(e){if(bypass)return;e.preventDefault();e.stopImmediatePropagation();check();}
document.addEventListener('click',e=>{const b=$('#runBtn');if(b&&!b.disabled&&e.target instanceof Node&&b.contains(e.target))intercept(e);},true);
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&e.target===$('#prompt')){const b=$('#runBtn');if(b&&!b.disabled)intercept(e);}},true);
no.onclick=()=>show(over,false);go.onclick=()=>{if(waiting)return;show(over,false);replay();};
let timer;const soon=()=>{clearTimeout(timer);timer=setTimeout(refresh,1000);};for(const s of ['#status','#modelLists']){const e=$(s);if(e)new MutationObserver(soon).observe(e,{childList:true,subtree:true,characterData:true});}
window.addEventListener('storage',e=>{if([BKEY,PKEY,'kurabe_x_builds'].includes(e.key)||e.key===null){readBudget();day.value=budget.d||'';mon.value=budget.m||'';soon();}});window.addEventListener('kurabe-sync',soon);document.addEventListener('visibilitychange',()=>{if(!document.hidden)soon();});setInterval(()=>{if(!document.hidden)refresh();},30000);refresh();
});
})();
