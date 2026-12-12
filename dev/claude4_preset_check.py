"""Claude set check: the "Claude 4 models" set button selects the newest Claude model of each class, survives a reload and does not touch other companies."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9685
BASE = 'http://127.0.0.1:%d/' % PORT
CLAUDE = ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5']
WANT = ['claude-fable-5-2', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5']
SEED = """async(ids)=>{
 await new Promise((resolve,reject)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('kv','readwrite'),s=t.objectStore('kv');const data={keys:{openai:'FAKE_TEST_ONLY',anthropic:'FAKE_TEST_ONLY'},models:{openai:[{id:'gpt-4.1-mini',chat:true},{id:'gpt-4.1',chat:true}],anthropic:ids.map(id=>({id,chat:true}))},models_at:Date.now()/1000,selected:['openai:gpt-4.1-mini'],options:{},judge:{judges:[],judgeSet:null,modelSet:null,search:false,excludeSelf:true}};for(const[k,v]of Object.entries(data))s.put(v,k);t.oncomplete=()=>{d.close();resolve();};t.onerror=()=>reject(t.error);};});
}"""
PICKED = "()=>[...document.querySelectorAll('#selectedBar .pick')].map(b=>b.title).sort()"


def wait_js(page, fn, pred, what, timeout=30):
    end = time.monotonic() + timeout
    while True:
        value = page.evaluate(fn)
        if pred(value):
            return value
        assert time.monotonic() < end, 'Timed out: ' + what + ' ' + json.dumps(value, ensure_ascii=False)[:400]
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
                blocked = []

                def route(rt, _request=None):
                    u = urlparse(rt.request.url)
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    blocked.append(u.hostname); return rt.abort()
                ctx.route('**/*', route)
                page = ctx.new_page(); errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(BASE + '__claude4_init__'); page.evaluate(SEED, CLAUDE)
                page.goto(BASE); wait_js(page, PICKED, lambda v: v == ['gpt-4.1-mini'], 'initial selection')
                page.locator('#setupBtn').click()
                btn = page.locator('[data-testid="button-preset-claude4"]')
                assert btn.count() == 1 and btn.is_enabled(), engine + ': the set button is missing or disabled'
                btn.click()
                got = wait_js(page, PICKED, lambda v: len(v) == 4, 'four models selected')
                assert got == WANT, engine + ': ' + json.dumps(got)
                assert 'on' in (btn.get_attribute('class') or ''), engine + ': the button is not marked as selected'
                assert 'Claude最新4モデル' in page.locator('#setupInfo').inner_text(), engine + ': ' + page.locator('#setupInfo').inner_text()
                page.locator('[data-testid="button-preset-cheap"]').click()
                wait_js(page, PICKED, lambda v: v != WANT, 'other set replaces it')
                btn.click()
                wait_js(page, PICKED, lambda v: v == WANT, 'set selected again')
                time.sleep(1.5)
                page.goto(BASE); got = wait_js(page, PICKED, lambda v: len(v) >= 1, 'selection after reload')
                assert got == WANT, engine + ': selection after reload ' + json.dumps(got)
                assert 'on' in (page.locator('[data-testid="button-preset-claude4"]').get_attribute('class') or ''), engine + ': not marked after reload'
                assert set(blocked) <= {'cdn.jsdelivr.net'}, engine + ': ' + json.dumps(blocked)
                assert not errors, errors
                out[engine] = {'selected': got, 'kept_after_reload': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'claude4-preset', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
