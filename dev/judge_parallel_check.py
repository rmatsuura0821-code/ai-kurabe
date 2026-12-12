"""Parallel judges check: judges of a normal evaluation are all started at the same time (the old behaviour started the next judge only after the previous one had finished)."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9684
REPLY = '```json\n' + json.dumps({'answers': {k: {'accuracy': 8, 'instruction': 8, 'coverage': 8, 'clarity': 8, 'usefulness': 8, 'overall': 8, 'good': 'g', 'bad': 'b'} for k in 'AB'}, 'ranking': ['A', 'B'], 'summary': 's'}) + '\n```'
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs'],'readwrite');t.objectStore('kv').put({openai:'FAKE_TEST_ONLY',xai:'FAKE_TEST_ONLY'},'keys');t.objectStore('kv').put({judges:['openai:gpt-a','xai:grok-a'],judgeSet:null,modelSet:null,batch:false,search:false,excludeSelf:true,focus:''},'judge');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
GET = "async(id)=>{const d=await window.Kurabe.exportAll(false);return d.runs.find(r=>r.id===id)||null;}"


def wait(page, fn, arg, pred, what, timeout=20):
    end = time.monotonic() + timeout
    while True:
        value = page.evaluate(fn, arg)
        if pred(value):
            return value
        assert time.monotonic() < end, 'Timed out: ' + what + ' ' + json.dumps(value, ensure_ascii=False)[:600]
        time.sleep(0.1)


def main():
    engines = sys.argv[1:] or ['chromium', 'webkit']
    server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = 'http://127.0.0.1:%d/' % PORT
    out = {}
    try:
        for _ in range(50):
            try:
                with urlopen(base + 'app.js', timeout=1) as r:
                    assert r.status == 200
                break
            except Exception:
                time.sleep(0.2)
        with sync_playwright() as p:
            for engine in engines:
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); held = []; errors = []
                cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}

                def route(rt, _request=None):
                    rq = rt.request; u = urlparse(rq.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if u.hostname not in ['api.x.ai', 'api.openai.com']:
                        return rt.abort()
                    if rq.method == 'OPTIONS':
                        return rt.fulfill(status=204, headers=cors)
                    if rq.method == 'GET':
                        return rt.fulfill(status=200, headers=cors, json={'data': []})
                    assert u.path == '/v1/responses', 'Unexpected provider call: ' + rq.url
                    held.append((u.hostname, rt))

                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                old = int(time.time() * 1000) - 3600000
                items = [{'provider': 'openai', 'model': 'gpt-a', 'text': '回答A', 'at': old, 'notes': []}, {'provider': 'xai', 'model': 'grok-a', 'text': '回答B', 'at': old, 'notes': []}]
                page.goto(base + '__blank__.html'); page.evaluate(SEED, [{'id': 3001, 'prompt': '質問3001', 'at': old / 1000, '_t': 1, 'results': items}])
                page.goto(base + 'index.html'); wait(page, "()=>typeof window.Kurabe==='object'", None, bool, 'app start')
                wait(page, "()=>!document.querySelector('#runBtn').disabled", None, bool, 'idle')
                if page.evaluate("()=>document.querySelector('#history').hidden"):
                    page.locator('#historyBtn').click()
                page.locator('[data-testid=button-open-run-3001]').click()
                wait(page, "(t)=>document.querySelector('#prompt').value===t", '質問3001', bool, 'run opened')
                page.locator('#jRun').click()
                seen = wait(page, "()=>document.querySelector('#jStatus').textContent", None, lambda s: len(held) >= 2, 'both judges were asked while neither had answered')
                assert sorted(h for h, _ in held) == ['api.openai.com', 'api.x.ai'], engine + ': ' + json.dumps([h for h, _ in held])
                assert '全員同時' in seen, engine + ': status ' + seen
                for _, rt in reversed(list(held)):
                    done = {'status': 'completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}, 'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': REPLY}]}]}
                    events = [{'type': 'response.output_text.delta', 'delta': REPLY}, {'type': 'response.completed', 'response': done}]
                    rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body=''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in events))
                r = wait(page, GET, 3001, lambda r: r and r.get('judge') and all(j.get('scores') for j in r['judge']['judges']) and r, 'both judges scored')
                js = r['judge']['judges']
                assert len(js) == 2 and len(held) == 2 and not any(j.get('error') for j in js), engine + ': ' + json.dumps(js, ensure_ascii=False)[:500]
                assert not errors, engine + ': page errors: ' + json.dumps(errors)
                out[engine] = {'judges_started_together': True, 'requests_sent': len(held), 'both_scored': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'judge-parallel', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
