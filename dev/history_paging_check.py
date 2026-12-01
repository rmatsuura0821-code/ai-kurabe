"""History paging check: the history list shows 100 entries and loads older ones on request, with the page CSP enforced."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9600
SEED = "async()=>{const runs=Array.from({length:250},(_,i)=>({id:1000+i,prompt:'履歴'+i,at:1700000000+i,results:[]}));return (await window.Kurabe.importAll({app:'ai-kurabe',version:1,runs,batches:[],settings:{}})).runs;}"
COUNT = "()=>({rows:document.querySelectorAll('#runList .open').length,more:!!document.querySelector('#runList [data-testid=button-more-runs]'),first:(document.querySelector('#runList .open')||{}).textContent||'',last:([...document.querySelectorAll('#runList .open')].pop()||{}).textContent||''})"


def wait(page, fn, timeout=15):
    end = time.monotonic() + timeout
    while True:
        value = page.evaluate(fn)
        if value:
            return value
        assert time.monotonic() < end, 'Timed out waiting for: ' + fn[:120]
        time.sleep(0.05)


def main():
    engines = sys.argv[1:] or ['chromium', 'webkit']
    server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = 'http://127.0.0.1:%d/index.html' % PORT
    out = {}
    try:
        for _ in range(50):
            try:
                with urlopen(base, timeout=1) as r:
                    assert r.status == 200
                break
            except Exception:
                time.sleep(0.2)
        with sync_playwright() as p:
            for engine in engines:
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); page = ctx.new_page(); errors = []
                page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                page.route('**/*', lambda rt, _request=None: rt.continue_() if urlparse(rt.request.url).hostname == '127.0.0.1' else rt.abort())
                page.goto(base, wait_until='load'); wait(page, "()=>typeof window.Kurabe==='object'")
                assert page.evaluate(SEED) == 250
                page.locator('#historyBtn').click()
                steps = []
                for expected, more in [(100, True), (200, True), (250, False)]:
                    state = wait(page, "()=>{const s=(%s)();return s.rows===%d&&s.more===%s?s:null;}" % (COUNT, expected, 'true' if more else 'false'))
                    steps.append(state)
                    if more:
                        page.locator('[data-testid=button-more-runs]').click()
                assert steps[0]['first'] == '履歴249' and steps[0]['last'] == '履歴150' and steps[2]['last'] == '履歴0', engine + ': unexpected order: ' + json.dumps(steps, ensure_ascii=False)
                assert not errors, engine + ': page errors: ' + json.dumps(errors)
                out[engine] = {'rows': [s['rows'] for s in steps], 'more_button': [s['more'] for s in steps]}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'history-paging', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
