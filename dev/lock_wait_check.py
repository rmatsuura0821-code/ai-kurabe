"""Lock wait check: a slow batch status request must not make other tabs wait for the state lock."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9650
DELAY = 3
SEED = "async()=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs','batches'],'readwrite');t.objectStore('kv').put({openai:'FAKE_TEST_ONLY'},'keys');t.objectStore('runs').put({id:1000,prompt:'q',at:1700000000,_t:1,results:[]});t.objectStore('batches').put({id:5,run_id:1000,kind:'answer',provider:'openai',model:'m',remote:'b1',status:'pending',items:[{key:'0',cid:'c0'}],results:{},note:'',created:1700000000,updated:1700000000,applied:0,_t:1});t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
HEALTH = "async()=>{const t=performance.now();await (await fetch('/api/health')).text();return performance.now()-t;}"
START = "()=>{window.__done=null;const t=performance.now();fetch('/api/batch?run_id=1000&check=1').then(r=>r.json()).then(j=>{window.__done={ms:performance.now()-t,note:(j.batches[0]||{}).note||''};});}"


def main():
    engines = sys.argv[1:] or ['chromium', 'webkit']
    server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = 'http://127.0.0.1:%d/' % PORT
    out = {}
    try:
        for _ in range(50):
            try:
                with urlopen(base + 'backend.js', timeout=1) as r:
                    assert r.status == 200
                break
            except Exception:
                time.sleep(0.2)
        with sync_playwright() as p:
            for engine in engines:
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); calls = []

                def route(rt, _request=None):
                    u = urlparse(rt.request.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    if u.path == '/__lock_check__.html':
                        return rt.fulfill(content_type='text/html', body='<meta charset="utf-8"><script src="/backend.js"></script>')
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if u.hostname == 'api.openai.com':
                        calls.append(u.path); time.sleep(DELAY)
                        return rt.fulfill(status=200, headers={'Access-Control-Allow-Origin': '*'}, json={'id': 'b1', 'status': 'in_progress', 'request_counts': {'completed': 0}})
                    return rt.abort()
                ctx.route('**/*', route)
                a = ctx.new_page(); a.goto(base + '__blank__.html'); a.evaluate(SEED)
                a.goto(base + '__lock_check__.html'); a.evaluate(HEALTH)
                b = ctx.new_page(); b.goto(base + '__lock_check__.html'); b.evaluate(HEALTH)
                a.evaluate(START); time.sleep(0.4)
                other = b.evaluate(HEALTH)
                end = time.monotonic() + 20
                while not a.evaluate("()=>window.__done"):
                    assert time.monotonic() < end, engine + ': batch check did not finish'
                    time.sleep(0.1)
                done = a.evaluate("()=>window.__done")
                assert other < 1000, engine + ': another tab waited %d ms for the lock' % other
                assert calls == ['/v1/batches/b1'], engine + ': unexpected provider calls: ' + json.dumps(calls)
                assert done['ms'] >= DELAY * 1000 - 500, engine + ': the provider delay was not applied'
                assert '処理中' in done['note'], engine + ': batch status was not saved: ' + json.dumps(done, ensure_ascii=False)
                out[engine] = {'provider_delay_ms': DELAY * 1000, 'other_tab_wait_ms': round(other), 'batch_check_ms': round(done['ms']), 'status_saved': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'lock-wait', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
