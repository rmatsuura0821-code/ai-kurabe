"""Fallback check: when a judge batch cannot be sent to Claude, the judge is run immediately and the note says so."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9665
REPLY = '```json\n' + json.dumps({'answers': {k: {'accuracy': 8, 'instruction': 8, 'coverage': 8, 'clarity': 8, 'usefulness': 8, 'overall': 8, 'good': 'g', 'bad': 'b'} for k in 'AB'}, 'ranking': ['A', 'B'], 'summary': 's'}) + '\n```'
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['kv','runs'],'readwrite');t.objectStore('kv').put({openai:'FAKE_TEST_ONLY',xai:'FAKE_TEST_ONLY',anthropic:'FAKE_TEST_ONLY'},'keys');t.objectStore('kv').put({judges:['anthropic:claude-sonnet-4-6'],judgeSet:null,modelSet:null,batch:true,search:false,excludeSelf:true,focus:''},'judge');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
GET = "async(id)=>{const d=await window.Kurabe.exportAll(false);return d.runs.find(r=>r.id===id)||null;}"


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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); state = {'batch': 0, 'stream': 0, 'other': []}; errors = []
                cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}

                def route(rt, _request=None):
                    rq = rt.request; u = urlparse(rq.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if u.hostname not in ['api.x.ai', 'api.openai.com', 'api.anthropic.com']:
                        return rt.abort()
                    if rq.method == 'OPTIONS':
                        return rt.fulfill(status=204, headers=cors)
                    if rq.method == 'GET':
                        return rt.fulfill(status=200, headers=cors, json={'data': []})
                    if u.hostname == 'api.anthropic.com' and u.path == '/v1/messages/batches':
                        state['batch'] += 1
                        return rt.fulfill(status=500, headers=cors, json={'type': 'error', 'error': {'type': 'api_error', 'message': 'boom'}})
                    if u.hostname == 'api.anthropic.com' and u.path == '/v1/messages':
                        state['stream'] += 1
                        events = [{'type': 'message_start', 'message': {'usage': {'input_tokens': 10}}}, {'type': 'content_block_start', 'index': 0, 'content_block': {'type': 'text', 'text': ''}},
                                  {'type': 'content_block_delta', 'index': 0, 'delta': {'type': 'text_delta', 'text': REPLY}}, {'type': 'content_block_stop', 'index': 0},
                                  {'type': 'message_delta', 'delta': {'stop_reason': 'end_turn'}, 'usage': {'output_tokens': 20}}, {'type': 'message_stop'}]
                        return rt.fulfill(status=200, headers=cors, content_type='text/event-stream', body=''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in events))
                    state['other'].append(rq.method + ' ' + rq.url)
                    return rt.fulfill(status=500, headers=cors, json={'error': {'message': 'unexpected'}})
                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                old = int(time.time() * 1000) - 3600000
                page.goto(base + '__blank__.html')
                page.evaluate(SEED, [{'id': 5001, 'prompt': '質問5001', 'at': old / 1000, '_t': 1, 'results': [{'provider': 'openai', 'model': 'gpt-a', 'text': '回答A', 'at': old, 'notes': []}, {'provider': 'xai', 'model': 'grok-a', 'text': '回答B', 'at': old, 'notes': []}]}])
                page.goto(base + 'index.html')
                end = time.monotonic() + 20
                while not page.evaluate("()=>typeof window.Kurabe==='object'"):
                    assert time.monotonic() < end, 'app did not start'
                    time.sleep(0.1)
                page.locator('#historyBtn').click()
                page.locator('[data-testid=button-open-run-5001]').click()
                end = time.monotonic() + 10
                while page.evaluate("()=>document.querySelector('#prompt').value") != '質問5001':
                    assert time.monotonic() < end, engine + ': run did not open'
                    time.sleep(0.1)
                page.locator('#jRun').click()
                end = time.monotonic() + 25; judges = None
                while True:
                    if page.locator('[data-testid=button-confirm-ok]').count():
                        page.locator('[data-testid=button-confirm-ok]').click()
                    r = page.evaluate(GET, 5001)
                    judges = ((r or {}).get('judge') or {}).get('judges') or []
                    if judges and (judges[0].get('scores') or judges[0].get('error')):
                        break
                    assert time.monotonic() < end, engine + ': the judge did not finish ' + json.dumps({'state': state, 'judges': judges, 'status': page.evaluate("()=>(document.querySelector('#jStatus')||{}).textContent")}, ensure_ascii=False)[:700]
                    time.sleep(0.2)
                j = judges[0]
                assert state['batch'] == 1 and state['stream'] == 1 and not state['other'], engine + ': provider calls ' + json.dumps(state, ensure_ascii=False)[:400]
                assert j.get('scores') and not j.get('error') and not j.get('pending'), engine + ': judge state ' + json.dumps(j, ensure_ascii=False)[:500]
                assert any('すぐに実行しました' in n for n in j.get('notes') or []), engine + ': the fallback note is missing ' + json.dumps(j.get('notes'), ensure_ascii=False)[:400]
                assert not errors, engine + ': page errors: ' + json.dumps(errors, ensure_ascii=False)
                out[engine] = {'batch_requests': state['batch'], 'immediate_requests': state['stream'], 'scored': True, 'fallback_note': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'judge-batch-fallback', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
