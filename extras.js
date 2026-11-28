// 追加機能。本体の app.js / backend.js には手を入れず、画面の部品と保存データの読み取りだけを使う。
// 1) 「その他の設定」の表示 2) 実行件数の表示 3) 質問テンプレート 4) 履歴の検索とお気に入り 5) はじめての案内 6) 費用のまとめと上限
// 保存先はこの端末の localStorage（kurabe_x_ で始まる名前）。端末間の同期には含まれない。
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

// 1) 「その他の設定」をたたんでいても、オンのものが分かるようにする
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

// 2) 何件の回答を実行するかを「くらべる」の横に出す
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

// 3) 質問テンプレート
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

// 4) 履歴の検索とお気に入り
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
    // 履歴ごとの目印が取れないときは、お気に入りを出さない（検索だけ使える）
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

// 5) はじめての案内（キーかモデルがまだのときだけ出す）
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
    const ready = !!ph[0];   // 設定の読み込みが終わると、OpenAIの欄に「未登録」か「登録済み」が入る
    const done = [ph.some(s => s.indexOf('登録済み') === 0), picks() > 0, /同期済み/.test(($('#syncStatus') || {}).textContent || '')];
    steps.forEach((li, i) => { li.classList.toggle('done', done[i]); li.querySelector('.st').textContent = done[i] ? '済' : i === 2 ? '任意' : 'まだ'; });
    show(box, ready && !(done[0] && done[1]));
  };
  timer = setInterval(upd, 1500); upd();
});

// 6) 費用のまとめと上限
// 保存されている履歴（IndexedDB ai-kurabe の runs。読むだけ）から、今日と今月の費用を概算する。
// 履歴の形: {at: 秒, results: [{provider, model, usage: {in, out, disc}, searches}], judge, extra}
// 単価は、app.js が設定画面に描いたモデル一覧の表示から読み取る（単価表を二重に持たないため）。
safe('cost', () => {
  const reco = $('#reco'); if (!reco) return;
  const YEN = 150, PKEY = 'kurabe_x_prices', BKEY = 'kurabe_x_budget';
  const PN = {openai: 'OpenAI', anthropic: 'Claude', gemini: 'Gemini', xai: 'Grok', deepseek: 'DeepSeek', mistral: 'Mistral'};
  let prices = load(PKEY, {}); if (!prices || typeof prices !== 'object') prices = {};
  let budget = load(BKEY, {}); if (!budget || typeof budget !== 'object') budget = {};
  let sum = null, bypass = false;

  const box = el('details', {class: 'xcost', id: 'xCost', testid: 'details-cost'});
  const line = el('span', {id: 'xCostLine', testid: 'text-cost-line'}, '費用の概算を集計中…');
  const sm = el('summary'); sm.append(line);
  const body = el('div', {class: 'xcostb'});
  const more = el('p', {class: 'small', testid: 'text-cost-more'});
  const brow = el('div', {class: 'row'});
  const mk = (id, label) => {
    const lab = el('label', null, label + ' ');
    const inp = el('input', {type: 'number', min: '0', step: '10', id, testid: 'input-' + id, inputmode: 'numeric'});
    lab.append(inp, document.createTextNode(' 円')); brow.append(lab); return inp;
  };
  const iDay = mk('xBudDay', '1日の上限'), iMon = mk('xBudMon', '1か月の上限');
  brow.append(el('span', {class: 'small'}, '空欄＝上限なし。この端末の中だけに保存されます。'));
  const note = el('p', {class: 'small'}, '履歴から計算した概算で、各社の請求額とは一致しません。Web検索の料金と、削除した履歴の分は含みません。評価・分析・まとめの費用は、読み取れた分だけ含みます。');
  body.append(more, brow, note); box.append(sm, body);
  const over = el('div', {class: 'xover', id: 'xOver', testid: 'box-budget-over'});
  const overMsg = el('span');
  const orow = el('div', {class: 'row'});
  const go = el('button', {testid: 'button-budget-go'}, 'それでも実行する');
  const no = el('button', {class: 'primary', testid: 'button-budget-cancel'}, 'やめる');
  orow.append(no, go); over.append(overMsg, orow); show(over, false);
  reco.parentNode.insertBefore(box, reco); reco.parentNode.insertBefore(over, reco);
  if (budget.d > 0) iDay.value = budget.d;
  if (budget.m > 0) iMon.value = budget.m;

  const learnPrices = () => {
    let changed = false;
    for (const chip of $$('#modelLists label.chip')) {
      const id = chip.title, pe = chip.querySelector('.price'); if (!id || !pe) continue;
      const m = /入力 \$([\d.]+) \/ 出力 \$([\d.]+)/.exec(pe.title || ''); if (!m) continue;
      const rec = {i: +m[1], o: +m[2]};
      const pm = /キャンペーン価格 (\d{1,2})\/(\d{1,2})まで(?:（\d{1,2}\/\d{1,2}から \$([\d.]+) \/ \$([\d.]+)）)?/.exec(pe.title);
      if (pm) {
        const old = prices[id];
        if (old && old.pt === pm[0] && old.u) rec.u = old.u;
        else {
          // 終了日には年が書かれていないので、今の年とみなす。半年以上先になるときは去年の日付とみなす
          const now = new Date(), d = new Date(now.getFullYear(), +pm[1] - 1, +pm[2], 23, 59, 59);
          if (d - now > 183 * 864e5) d.setFullYear(d.getFullYear() - 1);
          rec.u = d.getTime();
        }
        rec.pt = pm[0];
        if (pm[3]) { rec.ai = +pm[3]; rec.ao = +pm[4]; }
      }
      if (JSON.stringify(prices[id]) !== JSON.stringify(rec)) { prices[id] = rec; changed = true; }
    }
    if (changed) save(PKEY, prices);
  };
  const usdOf = (model, u, at) => {
    const p = prices[model]; if (!p || !u || (u.in == null && u.out == null)) return null;
    const after = p.u && at > p.u && p.ai != null;
    return ((u.in || 0) * (after ? p.ai : p.i) + (u.out || 0) * (after ? p.ao : p.o)) / 1e6 * (u.disc || 1);
  };
  const readRuns = () => new Promise(res => {
    let req; try { req = indexedDB.open('ai-kurabe'); } catch (e) { res(null); return; }
    req.onupgradeneeded = () => { try { req.transaction.abort(); } catch (e) {} };   // まだ無いときは、こちらでは作らない
    req.onerror = e => { if (e && e.preventDefault) e.preventDefault(); res(null); };
    req.onblocked = () => res(null);
    req.onsuccess = () => {
      const db = req.result; db.onversionchange = () => db.close();
      if (!db.objectStoreNames.contains('runs')) { db.close(); res(null); return; }
      try {
        const g = db.transaction('runs', 'readonly').objectStore('runs').getAll();
        g.onsuccess = () => { db.close(); res(g.result || []); };
        g.onerror = () => { db.close(); res(null); };
      } catch (e) { db.close(); res(null); }
    };
  });
  // 「model と usage を持つもの」を探して集める（評価・分析・まとめなど、形が分からない部分にも使う）
  const collect = (node, out, depth) => {
    if (!node || typeof node !== 'object' || depth > 7) return;
    if (Array.isArray(node)) { node.forEach(x => collect(x, out, depth + 1)); return; }
    if (typeof node.model === 'string' && node.usage && typeof node.usage === 'object') out.push(node);
    for (const k in node) if (k !== 'usage' && k !== 'text' && k !== 'sources' && k !== 'thoughts') collect(node[k], out, depth + 1);
  };
  const summarize = runs => {
    const now = new Date();
    const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const m0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const s = {day: 0, mon: 0, by: {}, unknown: 0, searches: 0, runs: 0, after: new Set()};
    for (const r of runs) {
      if (!r || r.deleted || typeof r.at !== 'number') continue;
      const at = r.at * 1000; if (at < m0) continue;
      s.runs++;
      const items = []; collect(r.results, items, 0); collect(r.judge, items, 0); collect(r.extra, items, 0);
      for (const it of items) {
        if (typeof it.searches === 'number') s.searches += it.searches;
        const usd = usdOf(it.model, it.usage, at);
        if (usd == null) { if (it.usage.in != null || it.usage.out != null) s.unknown++; continue; }
        const yen = usd * YEN, p = prices[it.model];
        if (p && p.u && at > p.u) s.after.add(it.model);
        s.mon += yen; if (at >= d0) s.day += yen;
        const pv = it.provider || 'other'; s.by[pv] = (s.by[pv] || 0) + yen;
      }
    }
    return s;
  };
  const yen = n => n < 10 ? (Math.round(n * 10) / 10) + '円' : Math.round(n).toLocaleString('ja-JP') + '円';
  const level = () => {
    if (!sum) return 0;
    let lv = 0;
    for (const [lim, v] of [[budget.d, sum.day], [budget.m, sum.mon]]) if (lim > 0) lv = Math.max(lv, v >= lim ? 2 : v >= lim * 0.8 ? 1 : 0);
    return lv;
  };
  const render = () => {
    if (!sum) { line.textContent = '費用の概算：まだ履歴がありません'; line.className = ''; more.textContent = ''; return; }
    const lim = [];
    if (budget.d > 0) lim.push('1日 ' + yen(budget.d));
    if (budget.m > 0) lim.push('1か月 ' + yen(budget.m));
    const lv = level();
    line.textContent = `費用の概算：今日 約${yen(sum.day)} ・ 今月 約${yen(sum.mon)}` + (lim.length ? `（上限 ${lim.join(' / ')}）` : '') +
      (lv === 2 ? ' ・ 上限を超えています' : lv === 1 ? ' ・ 上限の8割を超えました' : '');
    line.className = lv === 2 ? 'over' : lv === 1 ? 'warn' : '';
    const by = Object.keys(sum.by).sort((a, b) => sum.by[b] - sum.by[a]).map(k => `${PN[k] || 'その他'} 約${yen(sum.by[k])}`);
    const parts = [`今月の履歴 ${sum.runs}件`];
    if (by.length) parts.push('内訳：' + by.join('、'));
    if (sum.searches) parts.push(`Web検索 ${sum.searches}回（検索料金は含みません）`);
    if (sum.unknown) parts.push(`単価が分からず計算に入っていない回答 ${sum.unknown}件（設定を一度開くと単価を読み取ります）`);
    if (sum.after.size) parts.push('キャンペーン終了後として計算したモデル：' + [...sum.after].join('、'));
    more.textContent = parts.join('。') + '。';
    if (lv < 2) show(over, false);
  };
  let busy = false, again = false;
  const refresh = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try { learnPrices(); const runs = await readRuns(); sum = runs ? summarize(runs) : null; render(); }
    catch (e) { console.warn('extras: cost', e); }
    busy = false;
    if (again) { again = false; refresh(); }
  };
  let tm = 0;
  const soon = () => { clearTimeout(tm); tm = setTimeout(refresh, 2000); };
  const setBudget = () => {
    const v = x => { const n = Number(x.value); return x.value !== '' && isFinite(n) && n > 0 ? n : 0; };
    budget = {d: v(iDay), m: v(iMon)}; save(BKEY, budget); render();
  };
  iDay.oninput = setBudget; iMon.oninput = setBudget;

  // 上限を超えているときは、実行の前に一度たずねる
  const block = e => {
    if (bypass || level() < 2) return;
    e.preventDefault(); e.stopPropagation();
    overMsg.textContent = `費用の上限を超えています（今日 約${yen(sum.day)} ・ 今月 約${yen(sum.mon)}）。このまま実行しますか。`;
    show(over, true); over.scrollIntoView({block: 'nearest'});
  };
  document.addEventListener('click', e => {
    const b = $('#runBtn');
    if (b && !b.disabled && e.target instanceof Node && b.contains(e.target)) block(e);
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target === $('#prompt')) block(e);
  }, true);
  no.onclick = () => show(over, false);
  go.onclick = () => { show(over, false); bypass = true; try { $('#runBtn').click(); } finally { bypass = false; } };

  const st = $('#status'); if (st) new MutationObserver(soon).observe(st, {childList: true, characterData: true, subtree: true});
  const ml = $('#modelLists'); if (ml) new MutationObserver(soon).observe(ml, {childList: true});
  document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(); });
  window.addEventListener('kurabe-sync', soon);
  setTimeout(refresh, 1500);
});
})();
