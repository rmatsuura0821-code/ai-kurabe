"""Broken record check: one damaged history or evaluation record must not stop the history list, opening, deleting or the trends."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9662
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['runs'],'readwrite');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
CALL = "async(u)=>{const r=await fetch(u);let body=null;try{body=await r.json();}catch(e){}return {status:r.status,body};}"


def runs(now):
    at = now / 1000 - 3600
    items = lambda: [{'provider': 'openai', 'model': 'gpt-a', 'text': '回答A', 'notes': []}, {'provider': 'xai', 'model': 'grok-a', 'text': '回答B', 'notes': []}]
    answers = [{'provider': 'openai', 'model': 'gpt-a'}, {'provider': 'xai', 'model': 'grok-a'}]
    good = {'at': now, 'cfg': {}, 'answers': answers, 'judges': [{'provider': 'openai', 'model': 'gpt-a', 'perm': [0, 1], 'scores': {'0': {'overall': 8}, '1': {'overall': 6}}, 'notes': []}]}
    run = lambda i, **k: dict({'id': i, 'prompt': '質問%d' % i, 'at': at + i, '_t': 1, 'results': items()}, **k)
    return [run(3001, judge=good),
            run(3002, results=[None, items()[0]]),
            run(3003, judge={'at': now, 'answers': [None], 'judges': [None]}),
            run(3004, judge={'at': now, 'answers': answers, 'judges': {}}),
            run(3005, prompt=123, results='x'),
            run(3006, judge={'at': now, 'answers': answers, 'judges': [{'provider': 'openai', 'model': 'gpt-a', 'perm': [0, 1], 'scores': 'bad'}]})]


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); errors = []

                def route(rt, _request=None):
                    u = urlparse(rt.request.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    return rt.continue_() if u.hostname == '127.0.0.1' else rt.abort()
                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append((getattr(e, 'stack', '') or str(e))[:600]))
                page.goto(base + '__blank__.html'); page.evaluate(SEED, runs(int(time.time() * 1000)))
                page.goto(base + 'index.html')
                end = time.monotonic() + 20
                while not page.evaluate("()=>typeof window.Kurabe==='object'"):
                    assert time.monotonic() < end, 'app did not start'
                    time.sleep(0.1)
                r = page.evaluate(CALL, '/api/runs?limit=100')
                assert r['status'] == 200 and sorted(x['id'] for x in r['body']) == [3001, 3002, 3003, 3004, 3005, 3006], engine + ': history list ' + json.dumps(r, ensure_ascii=False)[:300]
                s = page.evaluate(CALL, '/api/stats')
                assert s['status'] == 200 and s['body']['runs'] == 1 and len(s['body']['models']) == 2, engine + ': trends ' + json.dumps(s, ensure_ascii=False)[:300]
                for i, n in [(3002, 1), (3003, 2), (3004, 2), (3005, 0), (3006, 2)]:
                    g = page.evaluate(CALL, '/api/runs/%d' % i)
                    assert g['status'] == 200 and len(g['body']['results']) == n, engine + ': open %d ' % i + json.dumps(g, ensure_ascii=False)[:300]
                    assert g['body']['judge'] is None, engine + ': broken evaluation returned for %d' % i
                page.locator('#historyBtn').click()
                page.locator('[data-testid=button-open-run-3002]').click()
                end = time.monotonic() + 10
                while page.evaluate("()=>document.querySelector('#prompt').value") != '質問3002':
                    assert time.monotonic() < end, engine + ': broken run did not open'
                    time.sleep(0.1)
                for i in [3003, 3006]:
                    page.locator('#historyBtn').click()
                    page.locator('[data-testid=button-open-run-%d]' % i).click()
                    end = time.monotonic() + 10
                    while page.evaluate("()=>document.querySelector('#prompt').value") != '質問%d' % i:
                        assert time.monotonic() < end, engine + ': run %d did not open' % i
                        time.sleep(0.1)
                page.locator('#historyBtn').click()
                page.locator('[data-testid=button-delete-run-3002]').click()
                end = time.monotonic() + 10
                while 3002 in [x['id'] for x in page.evaluate(CALL, '/api/runs?limit=100')['body']]:
                    assert time.monotonic() < end, engine + ': broken run could not be deleted'
                    time.sleep(0.1)
                time.sleep(0.5)
                assert not errors, engine + ': page errors: ' + json.dumps(errors, ensure_ascii=False)
                out[engine] = {'history_list_ok': True, 'trends_ok': True, 'broken_runs_open': True, 'broken_run_deleted': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'broken-record', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
