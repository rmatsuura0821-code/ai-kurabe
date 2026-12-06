"""Lock network check: sending or cancelling a batch, refreshing the model lists and syncing must not make other tabs wait for the state lock, and must not wait for themselves."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9667
DELAY = 2
SEED = "async()=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs'],'readwrite');t.objectStore('kv').put({anthropic:'FAKE_TEST_ONLY'},'keys');t.objectStore('runs').put({id:1000,prompt:'q',at:1700000000,_t:1,results:[]});t.objectStore('runs').put({id:1001,prompt:'q2',at:1700000001,_t:1,results:[]});t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
HEALTH = "async()=>{const t=performance.now();await (await fetch('/api/health')).text();return performance.now()-t;}"
START = "([path,method,body])=>{window.__done=null;const t=performance.now();fetch(path,{method,headers:{'Content-Type':'application/json'},body:body==null?undefined:JSON.stringify(body)}).then(async r=>({status:r.status,data:await r.json()})).then(x=>{window.__done={ms:performance.now()-t,...x};},e=>{window.__done={ms:performance.now()-t,error:String(e)};});}"
START_SYNC = "()=>{window.__done=null;const t=performance.now();window.Kurabe.setSync({token:'FAKE_TEST_ONLY',repo:'me/private'}).then(()=>{window.__done={ms:performance.now()-t,status:200,data:window.Kurabe.syncStatus()};},e=>{window.__done={ms:performance.now()-t,error:String(e)};});}"
EXPORT = "async()=>{const d=await window.Kurabe.exportAll(false);return {runs:d.runs.map(r=>r.id).sort(),batches:d.batches};}"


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); calls = []; gh = {'posted': []}
                cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}

                def route(rt, _request=None):
                    rq = rt.request; u = urlparse(rq.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    if u.path == '/__lock_check__.html':
                        return rt.fulfill(content_type='text/html', body='<meta charset="utf-8"><script src="/backend.js"></script>')
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if rq.method == 'OPTIONS':
                        return rt.fulfill(status=204, headers=cors)
                    if u.hostname == 'api.anthropic.com':
                        calls.append(rq.method + ' ' + u.path); time.sleep(DELAY)
                        if u.path == '/v1/models':
                            return rt.fulfill(status=200, headers=cors, json={'data': [{'id': 'claude-x', 'display_name': 'X', 'created_at': '2026-01-01T00:00:00Z'}]})
                        if u.path == '/v1/messages/batches':
                            return rt.fulfill(status=200, headers=cors, json={'id': 'mb1', 'processing_status': 'in_progress'})
                        if u.path == '/v1/messages/batches/mb1/cancel':
                            return rt.fulfill(status=200, headers=cors, json={'id': 'mb1', 'processing_status': 'canceling'})
                        return rt.fulfill(status=500, headers=cors, json={'error': {'message': 'unexpected'}})
                    if u.hostname == 'api.github.com':
                        path = u.path.replace('/repos/me/private', ''); calls.append('GH ' + rq.method + ' ' + path)
                        J = lambda x: rt.fulfill(status=200, headers=cors, json=x)
                        if rq.method == 'GET' and path == '':
                            return J({'default_branch': 'main', 'private': True})
                        if path == '/git/ref/heads/main':
                            return J({'object': {'sha': 'h1'}})
                        if path == '/git/commits/h1':
                            return J({'tree': {'sha': 't1'}})
                        if path == '/git/trees/t1':
                            return J({'tree': []})
                        if rq.method == 'POST' and path == '/git/trees':
                            time.sleep(DELAY); gh['posted'] = [e['path'] for e in json.loads(rq.post_data)['tree']]
                            return J({'sha': 't2'})
                        if rq.method == 'POST' and path == '/git/commits':
                            return J({'sha': 'c2'})
                        if rq.method == 'PATCH':
                            return J({})
                        if path == '/git/trees/t2':
                            return J({'tree': [{'path': x, 'sha': 'u%d' % i} for i, x in enumerate(gh['posted'])]})
                        return rt.fulfill(status=500, headers=cors, json={'message': 'unexpected'})
                    return rt.abort()
                ctx.route('**/*', route)
                a = ctx.new_page(); a.goto(base + '__blank__.html'); a.evaluate(SEED)
                a.goto(base + '__lock_check__.html'); a.evaluate(HEALTH)
                b = ctx.new_page(); b.goto(base + '__lock_check__.html'); b.evaluate(HEALTH)

                def step(name, start, arg, slow=True):
                    n = len(calls)
                    a.evaluate(start, arg) if arg is not None else a.evaluate(start)
                    time.sleep(0.4)
                    other = b.evaluate(HEALTH)
                    end = time.monotonic() + 20
                    while not a.evaluate("()=>window.__done"):
                        assert time.monotonic() < end, engine + ': ' + name + ' did not finish (it may be waiting for the lock it already holds)'
                        time.sleep(0.1)
                    done = a.evaluate("()=>window.__done")
                    assert not done.get('error'), engine + ': ' + name + ' failed: ' + json.dumps(done, ensure_ascii=False)[:400]
                    assert other < 1000, engine + ': another tab waited %d ms for the lock during %s' % (other, name)
                    if slow:
                        assert done['ms'] >= DELAY * 1000 - 500 and len(calls) > n, engine + ': the delay was not applied to ' + name + ' ' + json.dumps([done['ms'], calls[n:]])
                    return done, round(other)

                waits = {}
                done, waits['batch_send'] = step('sending a batch', START, ['/api/batch', 'POST', {'run_id': 1000, 'kind': 'answer', 'items': [{'key': '0', 'provider': 'anthropic', 'model': 'claude-sonnet-4-6', 'prompt': 'q', 'search': False}]}])
                assert done['status'] == 200 and done['data']['jobs'][0]['status'] == 'pending', engine + ': batch result ' + json.dumps(done, ensure_ascii=False)[:400]
                bid = done['data']['jobs'][0]['id']
                saved = [x for x in b.evaluate(EXPORT)['batches'] if x['id'] == bid]
                assert saved and saved[0]['remote'] == 'mb1' and saved[0]['status'] == 'pending', engine + ': batch record ' + json.dumps(saved, ensure_ascii=False)[:400]
                done, waits['batch_cancel'] = step('cancelling a batch', START, ['/api/batch/%d' % bid, 'DELETE', None])
                assert done['status'] == 200 and done['data'].get('pending') is True, engine + ': cancel result ' + json.dumps(done, ensure_ascii=False)[:400]
                assert [x for x in b.evaluate(EXPORT)['batches'] if x['id'] == bid][0].get('cancelRequested') is True, engine + ': cancel was not recorded'
                done, _ = step('deleting a history with a pending batch', START, ['/api/runs/1000', 'DELETE', None], slow=False)
                assert done['status'] == 409, engine + ': delete with a pending batch ' + json.dumps(done, ensure_ascii=False)[:400]
                done, _ = step('deleting a history', START, ['/api/runs/1001', 'DELETE', None], slow=False)
                assert done['status'] == 200 and b.evaluate(EXPORT)['runs'] == [1000], engine + ': delete ' + json.dumps(done, ensure_ascii=False)[:400]
                done, waits['model_refresh'] = step('refreshing the model lists', START, ['/api/models/refresh', 'POST', None])
                assert done['status'] == 200 and [m['id'] for m in done['data']['models']['anthropic']] == ['claude-x'], engine + ': models ' + json.dumps(done, ensure_ascii=False)[:400]
                assert [m['id'] for m in b.evaluate("async()=>(await (await fetch('/api/settings')).json()).models.anthropic")] == ['claude-x'], engine + ': models were not saved'
                done, waits['sync'] = step('syncing', START_SYNC, None)
                assert done['data']['state'] == 'ok', engine + ': sync ' + json.dumps(done, ensure_ascii=False)[:400]
                assert 'runs/1000.json' in gh['posted'] and 'batches/%d.json' % bid in gh['posted'] and 'settings.json' in gh['posted'], engine + ': uploaded files ' + json.dumps(gh['posted'])
                assert [c for c in calls if c.startswith('POST') or c.startswith('GET')] == ['POST /v1/messages/batches', 'POST /v1/messages/batches/mb1/cancel', 'GET /v1/models'], engine + ': provider calls ' + json.dumps(calls)
                out[engine] = {'provider_delay_ms': DELAY * 1000, 'other_tab_wait_ms': waits, 'no_self_wait': True, 'records_saved': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'lock-network', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
