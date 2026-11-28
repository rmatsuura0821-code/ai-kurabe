// 追加機能。本体の app.js / backend.js には手を入れず、画面の部品だけを使う。
// 1) 「その他の設定」の表示 2) 実行件数の表示 3) 質問テンプレート 4) 履歴の検索とお気に入り 5) はじめての案内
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
})();
