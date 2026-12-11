"""Background check: with the "keep going after closing" switch on, closing the page right after the request is sent must not lose the answer.
The OpenAI answer is created in the background; the page is closed; a new page opens the run from the history and fetches the finished result by its id,
without sending the question again and without cancelling the response."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9681
BASE = 'http://127.0.0.1:%d/' % PORT
ANSWER = '閉じたあとに取得した回答です'
SEED = r"""async()=>{
 await new Promise((resolve,reject)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('kv','readwrite'),s=t.objectStore('kv');const data={keys:{openai:'FAKE_TEST_ONLY',anthropic:'FAKE_TEST_ONLY'},models:{openai:[{id:'gpt-4.1-mini',chat:true},{id:'gpt-4.1',chat:true}],anthropic:[{id:'claude-sonnet-4-6',chat:true}]},models_at:Date.now()/1000,selected:['openai:gpt-4.1-mini'],options:{},judge:{judges:['anthropic:claude-sonnet-4-6'],search:false,excludeSelf:true,modelSet:'',judgeSet:'',analyst:'openai:gpt-4.1-mini'}};for(const[k,v]of Object.entries(data))s.put(v,k);t.oncomplete=()=>{d.close();resolve();};t.onerror=()=>reject(t.error);};});
 localStorage.setItem('kurabe_x_prices',JSON.stringify({'gpt-4.1-mini':{i:0.4,o:1.6},'gpt-4.1':{i:2,o:8},'claude-sonnet-4-6':{i:3,o:15}}));
 localStorage.setItem('kurabe_x_budget',JSON.stringify({d:0,m:0}));
}"""
EXPORT = "async()=>{const d=await window.Kurabe.exportAll(false);return d.runs.map(r=>({id:r.id,items:r.results.map(x=>({text:x.text,error:x.error,bgId:x.bgId,bgDone:x.bgDone,bg:x.bg,notes:x.notes,usage:x.usage}))}));}"


def wait_js(page, fn, timeout=30):
    end = time.monotonic() + timeout
    while True:
        if page.evaluate(fn):
            return
        assert time.monotonic() < end, 'Timed out waiting for: ' + fn[:120]
        time.sleep(0.1)


def main():
    engines = sys.argv[1:] or ['chromium', 'webkit']
    server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    out = {}
    try:
        for _ in range(50):
            try:
                with urlopen(BASE + 'backend.js', timeout=1) as r:
                    assert r.status == 200
                break
            except Exception:
                time.sleep(0.2)
        with sync_playwright() as p:
            for engine in engines:
                browser = getattr(p, engine).launch(); ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
                st = {'creates': [], 'cancels': 0, 'gets': 0, 'release': False, 'blocked': []}
                cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}

                def route(rt, _request=None):
                    rq = rt.request; u = urlparse(rq.url)
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if u.hostname != 'api.openai.com':
                        st['blocked'].append(u.hostname); return rt.abort()
                    if rq.method == 'OPTIONS':
                        return rt.fulfill(status=204, headers=cors)
                    if rq.method == 'GET' and u.path == '/v1/models':
                        return rt.fulfill(status=200, headers=cors, json={'data': [{'id': 'gpt-4.1-mini'}]})
                    if rq.method == 'POST' and u.path == '/v1/responses':
                        st['creates'].append(rq.post_data_json)
                        ev = {'type': 'response.created', 'response': {'id': 'resp_bg1', 'status': 'queued'}}
                        return rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body='data: ' + json.dumps(ev) + '\n\n')
                    if rq.method == 'POST' and u.path.endswith('/cancel'):
                        st['cancels'] += 1
                        return rt.fulfill(status=200, headers=cors, json={})
                    if rq.method == 'GET' and u.path == '/v1/responses/resp_bg1':
                        st['gets'] += 1
                        if not st['release']:
                            return rt.fulfill(status=200, headers=cors, json={'id': 'resp_bg1', 'status': 'in_progress'})
                        return rt.fulfill(status=200, headers=cors, json={'id': 'resp_bg1', 'status': 'completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}, 'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': ANSWER}]}]})
                    return rt.fulfill(status=500, headers=cors, json={'error': {'message': 'unexpected ' + rq.method + ' ' + u.path}})
                ctx.route('**/*', route)
                page = ctx.new_page(); errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(BASE + '__bg_init__'); page.evaluate(SEED)
                page.goto(BASE); wait_js(page, "()=>document.querySelectorAll('#selectedBar .pick').length===1")
                page.locator('label.switch', has=page.locator('#searchToggle')).click()
                assert not page.locator('#searchToggle').is_checked()
                page.locator('#moreOpts summary').click()
                page.locator('label.switch', has=page.locator('#bgToggle')).click()
                assert page.locator('#bgToggle').is_checked(), engine + ': the switch did not turn on'
                assert not page.locator('#bgNote').is_hidden(), engine + ': the note is hidden'
                page.locator('#prompt').fill('閉じても続けるテスト')
                page.locator('#runBtn').click()
                end = time.monotonic() + 30
                while True:
                    cur = page.evaluate(EXPORT)
                    if cur and cur[0]['items'] and cur[0]['items'][0].get('bgId'):
                        break
                    assert time.monotonic() < end, engine + ': the background id was not saved'
                    time.sleep(0.1)
                assert len(st['creates']) == 1 and st['creates'][0].get('background') is True and st['creates'][0].get('store') is True, engine + ': request ' + json.dumps(st['creates'])[:300]
                saved = page.evaluate(EXPORT)
                assert saved[0]['items'][0]['bgId'] == 'resp_bg1' and saved[0]['items'][0]['bg'] is True and not saved[0]['items'][0]['text'], engine + ': saved ' + json.dumps(saved, ensure_ascii=False)[:300]
                page.close()
                time.sleep(1.0)
                gets_before = st['gets']; st['release'] = True
                page2 = ctx.new_page(); page2.on('pageerror', lambda e: errors.append(str(e)))
                page2.goto(BASE); wait_js(page2, "()=>document.querySelectorAll('#selectedBar .pick').length===1")
                page2.locator('#historyBtn').click(); page2.locator('#runList .open').first.click()
                wait_js(page2, "()=>document.querySelector('#results').textContent.includes('%s')" % ANSWER)
                wait_js(page2, "()=>document.querySelector('#status').textContent.includes('履歴に保存しました')")
                final = page2.evaluate(EXPORT)
                it = final[0]['items'][0]
                assert it['text'] == ANSWER and it['bgDone'] is True and not it['error'], engine + ': final ' + json.dumps(final, ensure_ascii=False)[:400]
                assert it['usage'] == {'in': 10, 'out': 20}, engine + ': usage ' + json.dumps(it['usage'])
                assert len(st['creates']) == 1, engine + ': the question was sent again'
                assert st['cancels'] == 0, engine + ': the response was cancelled'
                assert st['gets'] > gets_before, engine + ': the result was not fetched by its id'
                assert set(st['blocked']) <= {'cdn.jsdelivr.net'}, engine + ': ' + json.dumps(st['blocked'])
                assert not errors, errors
                page2.reload(); wait_js(page2, "()=>document.querySelectorAll('#selectedBar .pick').length===1")
                page2.locator('#historyBtn').click(); page2.locator('#runList .open').first.click()
                wait_js(page2, "()=>document.querySelector('#results').textContent.includes('%s')" % ANSWER)
                n = st['gets']; time.sleep(1.0)
                assert st['gets'] == n and len(st['creates']) == 1, engine + ': a finished answer was fetched or sent again'
                out[engine] = {'question_sent': len(st['creates']), 'cancelled': st['cancels'], 'fetched_by_id': True, 'saved_before_close': True, 'not_fetched_twice': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'background-close', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
