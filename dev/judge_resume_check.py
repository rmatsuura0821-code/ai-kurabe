"""Resume check: answers and judges that ran immediately in a batch-mode run and were cut off are retried once when the history is opened."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9660
CUT = '接続エラー: Load failed（通信が切れたか、ブラウザから使えない設定の可能性があります）'
REPLY = '```json\n' + json.dumps({'answers': {k: {'accuracy': 8, 'instruction': 8, 'coverage': 8, 'clarity': 8, 'usefulness': 8, 'overall': 8, 'good': 'g', 'bad': 'b'} for k in 'AB'}, 'ranking': ['A', 'B'], 'summary': 's'}) + '\n```'
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs'],'readwrite');t.objectStore('kv').put({openai:'FAKE_TEST_ONLY',xai:'FAKE_TEST_ONLY'},'keys');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
GET = "async(id)=>{const d=await window.Kurabe.exportAll(false);return d.runs.find(r=>r.id===id)||null;}"


def runs(now):
    old = now - 3600000
    a = lambda **k: dict({'provider': 'openai', 'model': 'gpt-a', 'text': '回答A', 'batch': True, 'at': old, 'notes': []}, **k)
    b = lambda **k: dict({'provider': 'xai', 'model': 'grok-a', 'text': '回答B', 'at': old, 'notes': []}, **k)
    ok = {'provider': 'openai', 'model': 'gpt-a', 'perm': [0, 1], 'batch': True, 'scores': {'0': {'overall': 8}, '1': {'overall': 7}}, 'ranking': [0, 1], 'summary': 's', 'text': '', 'thoughts': '', 'notes': []}
    cut = lambda **k: dict({'provider': 'xai', 'model': 'grok-a', 'perm': [1, 0], 'text': '', 'thoughts': '', 'notes': []}, **k)
    judge = lambda at, j, first=ok: {'at': at, 'cfg': {'search': False, 'focus': ''}, 'answers': [{'provider': 'openai', 'model': 'gpt-a'}, {'provider': 'xai', 'model': 'grok-a'}], 'judges': [first, j]}
    run = lambda i, items, j=None: dict({'id': i, 'prompt': '質問%d' % i, 'at': old / 1000, '_t': 1, 'results': items}, **({'judge': j} if j else {}))
    return [run(1001, [a(), b()], judge(old, cut(error=CUT))),
            run(1002, [a(), b(text='')]),
            run(1003, [a(), b()], judge(now, cut())),
            run(1004, [a(), b()], judge(old, cut(error=CUT))),
            run(1005, [a(batch=False), b()], judge(old, cut(error=CUT), dict(ok, batch=False))),
            run(1006, [a(), b()], judge(old, cut()))]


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); state = {'mode': 'ok', 'calls': 0}; errors = []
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
                    assert u.hostname == 'api.x.ai' and u.path == '/v1/responses', 'Unexpected provider call: ' + rq.url
                    state['calls'] += 1
                    if state['mode'] == 'cut':
                        return rt.abort()
                    done = {'status': 'completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}, 'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': REPLY}]}]}
                    events = [{'type': 'response.output_text.delta', 'delta': REPLY}, {'type': 'response.completed', 'response': done}]
                    return rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body=''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in events))
                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                page.goto(base + '__blank__.html'); page.evaluate(SEED, runs(int(time.time() * 1000)))
                page.goto(base + 'index.html'); wait(page, "()=>typeof window.Kurabe==='object'", None, bool, 'app start')

                def open_run(i):
                    wait(page, "()=>!document.querySelector('#runBtn').disabled", None, bool, 'idle')
                    if page.evaluate("()=>document.querySelector('#history').hidden"):
                        page.locator('#historyBtn').click()
                    page.locator('[data-testid=button-open-run-%d]' % i).click()
                    wait(page, "(t)=>document.querySelector('#prompt').value===t", '質問%d' % i, bool, 'run %d opened' % i)

                def unchanged(i, calls):
                    open_run(i); time.sleep(1.5)
                    assert state['calls'] == calls, engine + ': run %d caused an unexpected provider call' % i

                open_run(1001)
                r = wait(page, GET, 1001, lambda r: r and r['judge']['judges'][1].get('scores'), 'judge retried')
                j = r['judge']['judges'][1]
                assert state['calls'] == 1 and j.get('autoRetry') == 1 and not j.get('error') and any('自動でやり直しました' in n for n in j['notes']), engine + ': judge retry state: ' + json.dumps(j, ensure_ascii=False)[:500]
                assert r['judge']['judges'][0]['scores'] == {'0': {'overall': 8}, '1': {'overall': 7}}, engine + ': finished judge was changed'
                unchanged(1001, 1)
                open_run(1002)
                r = wait(page, GET, 1002, lambda r: r and r['results'][1].get('text') and any('自動でやり直しました' in n for n in r['results'][1].get('notes') or []), 'answer retried')
                assert state['calls'] == 2 and r['results'][1].get('autoRetry') == 1 and r['results'][0]['text'] == '回答A', engine + ': answer retry state'
                unchanged(1002, 2)
                unchanged(1003, 2)
                unchanged(1005, 2)
                state['mode'] = 'cut'
                open_run(1004)
                r = wait(page, GET, 1004, lambda r: r and r['judge']['judges'][1].get('autoRetry') == 1 and r['judge']['judges'][1].get('error') and any('自動でやり直しました' in n for n in r['judge']['judges'][1]['notes']), 'failed retry recorded')
                assert state['calls'] == 3, engine + ': failed retry call count'
                unchanged(1004, 3)
                state['mode'] = 'ok'
                open_run(1006)
                r = wait(page, GET, 1006, lambda r: r and r['judge']['judges'][1].get('scores'), 'judge without a recorded result retried')
                assert state['calls'] == 4
                assert not errors, engine + ': page errors: ' + json.dumps(errors)
                out[engine] = {'provider_calls': state['calls'], 'judge_retried_once': True, 'answer_retried_once': True, 'recent_or_non_batch_not_retried': True, 'failed_retry_not_repeated': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'judge-resume', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
