"""Download check: the "MD保存" button of an answer card saves that answer as a Markdown file in the real browser (page policy included)."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9682
BASE = 'http://127.0.0.1:%d/' % PORT
ANSWER = 'ダウンロードする回答の本文です'
PROMPT = 'MD保存のテスト質問'
SEED = r"""async()=>{
 await new Promise((resolve,reject)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('kv','readwrite'),s=t.objectStore('kv');const data={keys:{openai:'FAKE_TEST_ONLY',anthropic:'FAKE_TEST_ONLY'},models:{openai:[{id:'gpt-4.1-mini',chat:true},{id:'gpt-4.1',chat:true}],anthropic:[{id:'claude-sonnet-4-6',chat:true}]},models_at:Date.now()/1000,selected:['openai:gpt-4.1-mini'],options:{},judge:{judges:['anthropic:claude-sonnet-4-6'],search:false,excludeSelf:true,modelSet:'',judgeSet:'',analyst:'openai:gpt-4.1-mini'}};for(const[k,v]of Object.entries(data))s.put(v,k);t.oncomplete=()=>{d.close();resolve();};t.onerror=()=>reject(t.error);};});
 localStorage.setItem('kurabe_x_prices',JSON.stringify({'gpt-4.1-mini':{i:0.4,o:1.6},'gpt-4.1':{i:2,o:8},'claude-sonnet-4-6':{i:3,o:15}}));
 localStorage.setItem('kurabe_x_budget',JSON.stringify({d:0,m:0}));
}"""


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
                st = {'calls': 0, 'blocked': []}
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
                        st['calls'] += 1
                        result = {'status': 'completed', 'usage': {'input_tokens': 10, 'output_tokens': 20}, 'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': ANSWER}]}]}
                        events = [{'type': 'response.output_text.delta', 'delta': ANSWER}, {'type': 'response.completed', 'response': result}]
                        return rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body=''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in events))
                    return rt.fulfill(status=500, headers=cors, json={'error': {'message': 'unexpected ' + rq.method + ' ' + u.path}})
                ctx.route('**/*', route)
                page = ctx.new_page(); errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(BASE + '__md_init__'); page.evaluate(SEED)
                page.goto(BASE); wait_js(page, "()=>document.querySelectorAll('#selectedBar .pick').length===1")
                page.locator('label.switch', has=page.locator('#searchToggle')).click()
                assert not page.locator('#searchToggle').is_checked()
                page.locator('#prompt').fill(PROMPT)
                page.locator('#runBtn').click()
                wait_js(page, "()=>document.querySelector('#status').textContent.includes('履歴に保存しました')")
                btn = page.locator('[data-testid="button-md-0"]')
                assert btn.count() == 1, engine + ': the button is missing'
                with page.expect_download(timeout=15000) as info:
                    btn.click()
                dl = info.value
                name = dl.suggested_filename
                path = dl.path()
                text = Path(path).read_text(encoding='utf-8')
                assert name.startswith('openai_gpt-4.1-mini_') and name.endswith('.md'), engine + ': name ' + name
                assert '# OpenAI gpt-4.1-mini' in text and '> ' + PROMPT in text and ANSWER in text and '## 回答' in text, engine + ': content ' + text[:400]
                assert 'FAKE_TEST_ONLY' not in text, engine + ': a key leaked'
                assert 'Markdownで保存しました' in page.locator('#status').inner_text(), engine + ': status'
                assert st['calls'] == 1, engine + ': the question was sent again'
                assert set(st['blocked']) <= {'cdn.jsdelivr.net'}, engine + ': ' + json.dumps(st['blocked'])
                assert not errors, errors
                out[engine] = {'file_name_ok': True, 'question_in_file': True, 'answer_in_file': True, 'no_key': True, 'question_sent': st['calls']}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'md-download', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
