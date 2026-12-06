"""Retry check: a judge cut by a network error in a normal evaluation is retried once (after the page is visible again), and failed judges can be retried on their own."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9661
CUT = '接続エラー: Load failed（通信が切れたか、ブラウザから使えない設定の可能性があります）'
REPLY = '```json\n' + json.dumps({'answers': {k: {'accuracy': 8, 'instruction': 8, 'coverage': 8, 'clarity': 8, 'usefulness': 8, 'overall': 8, 'good': 'g', 'bad': 'b'} for k in 'AB'}, 'ranking': ['A', 'B'], 'summary': 's'}) + '\n```'
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs'],'readwrite');t.objectStore('kv').put({openai:'FAKE_TEST_ONLY',xai:'FAKE_TEST_ONLY'},'keys');t.objectStore('kv').put({judges:['xai:grok-a'],judgeSet:null,modelSet:null,batch:false,search:false,excludeSelf:true,focus:''},'judge');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
GET = "async(id)=>{const d=await window.Kurabe.exportAll(false);return d.runs.find(r=>r.id===id)||null;}"
HIDE = "(v)=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>v});document.dispatchEvent(new Event('visibilitychange'));}"


def runs(now):
    old = now - 3600000
    items = lambda: [{'provider': 'openai', 'model': 'gpt-a', 'text': '回答A', 'at': old, 'notes': []}, {'provider': 'xai', 'model': 'grok-a', 'text': '回答B', 'at': old, 'notes': []}]
    ok = {'provider': 'openai', 'model': 'gpt-a', 'perm': [0, 1], 'scores': {'0': {'overall': 8}, '1': {'overall': 7}}, 'ranking': [0, 1], 'summary': 's', 'text': '', 'thoughts': '', 'notes': []}
    bad = {'provider': 'xai', 'model': 'grok-a', 'perm': [1, 0], 'text': '', 'thoughts': '', 'notes': [], 'error': CUT, 'autoRetry': 1}
    run = lambda i, j=None: dict({'id': i, 'prompt': '質問%d' % i, 'at': old / 1000, '_t': 1, 'results': items()}, **({'judge': j} if j else {}))
    answers = [{'provider': 'openai', 'model': 'gpt-a'}, {'provider': 'xai', 'model': 'grok-a'}]
    return [run(2001), run(2002), run(2003), run(2004, {'at': old, 'cfg': {'search': False, 'focus': ''}, 'answers': answers, 'judges': [ok, bad]})]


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); state = {'cut': 0, 'calls': 0}; errors = []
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
                    if state['cut'] > 0:
                        state['cut'] -= 1
                        return rt.abort()
                    done = {'status': 'completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}, 'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': REPLY}]}]}
                    events = [{'type': 'response.output_text.delta', 'delta': REPLY}, {'type': 'response.completed', 'response': done}]
                    return rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body=''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in events))
                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                page.goto(base + '__blank__.html'); page.evaluate(SEED, runs(int(time.time() * 1000)))
                page.goto(base + 'index.html'); wait(page, "()=>typeof window.Kurabe==='object'", None, bool, 'app start')

                def open_run(i):
                    wait(page, "()=>!document.querySelector('#runBtn').disabled&&(!document.querySelector('#jRun')||!document.querySelector('#jRun').disabled)", None, bool, 'idle')
                    if page.evaluate("()=>document.querySelector('#history').hidden"):
                        page.locator('#historyBtn').click()
                    page.locator('[data-testid=button-open-run-%d]' % i).click()
                    wait(page, "(t)=>document.querySelector('#prompt').value===t", '質問%d' % i, bool, 'run %d opened' % i)

                def judged(i, what, pred=lambda j: j.get('scores')):
                    r = wait(page, GET, i, lambda r: r and r.get('judge') and pred(r['judge']['judges'][-1]) and r, what)
                    return r['judge']['judges']

                open_run(2001); state['cut'] = 1
                page.locator('#jRun').click()
                j = judged(2001, 'cut judge retried automatically')[0]
                assert state['calls'] == 2 and j.get('autoRetry') == 1 and not j.get('error') and any('自動で1回やり直しました' in n for n in j['notes']), engine + ': auto retry state ' + json.dumps(j, ensure_ascii=False)[:400]
                assert any('切断時の記録' in n for n in j['notes']), engine + ': the note written before the retry was lost ' + json.dumps(j['notes'], ensure_ascii=False)[:400]

                open_run(2002); state['cut'] = 1; page.evaluate(HIDE, True)
                page.locator('#jRun').click()
                wait(page, "()=>document.querySelector('#jStatus').textContent.includes('この画面に戻って')", None, bool, 'waiting for the page to be visible')
                time.sleep(3)
                assert state['calls'] == 3, engine + ': retried while the page was hidden'
                page.evaluate(HIDE, False)
                j = judged(2002, 'retried after the page became visible')[0]
                assert state['calls'] == 4 and j.get('autoRetry') == 1
                cut = [n for n in j['notes'] if '切断時の記録' in n]
                assert cut and '画面を離れた＝なし' not in cut[0] and any('自動で1回やり直しました' in n for n in j['notes']), engine + ': the cut record does not show that the page was hidden ' + json.dumps(j['notes'], ensure_ascii=False)[:400]

                open_run(2003); state['cut'] = 5
                page.locator('#jRun').click()
                j = judged(2003, 'second failure recorded', lambda j: j.get('error') and j.get('autoRetry') == 1 and any('自動で1回やり直しました' in n for n in j.get('notes') or []))[0]
                time.sleep(2.5)
                assert state['calls'] == 6 and not j.get('scores'), engine + ': a failed retry was repeated'
                state['cut'] = 0

                open_run(2004); time.sleep(1)
                assert state['calls'] == 6, engine + ': opening a normal evaluation resent a judge'
                page.locator('#jRetryFailed').click()
                page.locator('[data-testid=button-confirm-ok]').click()
                js = judged(2004, 'failed judge retried by the button')
                assert state['calls'] == 7 and js[0]['scores'] == {'0': {'overall': 8}, '1': {'overall': 7}} and not js[1].get('error'), engine + ': retry button state'
                page.locator('#jRetryFailed').click(); time.sleep(1)
                assert state['calls'] == 7 and page.locator('[data-testid=button-confirm-ok]').count() == 0, engine + ': retry button sent without a failed judge'
                assert not errors, engine + ': page errors: ' + json.dumps(errors)
                out[engine] = {'provider_calls': state['calls'], 'cut_judge_retried_once': True, 'waits_until_visible': True, 'failed_retry_not_repeated': True, 'retry_failed_only_button': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'judge-retry', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
