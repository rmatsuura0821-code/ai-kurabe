import hashlib, json, pathlib, subprocess
P = pathlib.Path
raw = P('app.js').read_bytes()
assert hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest() == 'c39d9df7f2b39432f3ace0ed80bf70efc0f8e072', 'Unexpected app.js'
text = raw.decode('utf-8')
PARSER = r'''function parseJudge(text) {
  if (typeof text !== 'string' || text.length > 2000000) return null;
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
      const entries = Object.entries(j.answers);
      if (!entries.length || !entries.every(([k,v]) => /^[A-Z]$/.test(k) && v && typeof v === 'object' && !Array.isArray(v) &&
          ['accuracy','instruction','coverage','clarity','usefulness','overall'].every(c => v[c] == null ||
            (['number','string'].includes(typeof v[c]) && String(v[c]).trim() !== '' && Number.isFinite(Number(v[c])))) &&
          v.overall != null)) continue;
      if (j.ranking != null && (!Array.isArray(j.ranking) || !j.ranking.every(k => typeof k === 'string' && Object.hasOwn(j.answers, k)))) continue;
      return j;
    } catch {}
  }
  return null;
}
'''
HELPER = '''async function runJudgesInOrder(judges, fn) {
  for (const judge of judges) await fn(judge);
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
'''
start = text.index('function parseJudge(text) {')
end = text.index('const sc=v=>', start)
text = text[:start] + PARSER + text[end:]
text = text.replace('async function runJudge(...args)', HELPER+'\nasync function runJudge(...args)',1)
CHANGES = [('  await Promise.all(nowJ.map(async j => {', '  await runJudgesInOrder(nowJ, async j => {', 1), ("    paintJudge(J);\n  }));\n  $('#jRun').disabled", "    paintJudge(J);\n  });\n  $('#jRun').disabled", 1), ('    try {\n      await askStream({provider: j.provider', "    try {\n      if (jController.signal.aborted) throw new DOMException('Aborted', 'AbortError');\n      await askStream({provider: j.provider", 1), ('      <button id="jStop" disabled data-testid="button-judge-stop">停止</button>', '      <button id="jStop" disabled data-testid="button-judge-stop">停止</button>\n      <button id="jReparse" data-testid="button-judge-reparse">保存済みの採点を再解析（通信なし）</button>', 1), ("  $('#jRun').onclick = runJudge;", "  $('#jReparse').onclick = () => exclusiveOperation(reparseSavedJudge, []);\n  $('#jRun').onclick = runJudge;", 1), ("  let done = 0; $('#jStatus').textContent = `審査中… 0 / ${J.judges.length}`;", "  let done = 0; $('#jStatus').textContent = `審査中… 0 / ${J.judges.length}（通常の評価は1人ずつ実行します）`;", 1)]
for old, new, count in CHANGES:
    assert text.count(old) == count, 'Unexpected replacement count'
    text = text.replace(old, new)
P('app.js').write_text(text, encoding='utf-8')
subprocess.run(['node','--check','app.js'],check=True)
print(json.dumps({'app_sha256': hashlib.sha256(P('app.js').read_bytes()).hexdigest()}))
