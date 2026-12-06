"""Image check: images inside an answer are never loaded from other sites; they are shown as links instead."""
import json, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PORT = 9664
SEED = "async(runs)=>{await new Promise((res,rej)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onsuccess=()=>{const d=r.result,t=d.transaction(['runs'],'readwrite');for(const x of runs)t.objectStore('runs').put(x);t.oncomplete=()=>{d.close();res();};t.onerror=()=>rej(t.error);};r.onerror=()=>rej(r.error);});}"
TEXT = '\n\n'.join(['本文です。', '![図1](https://img.invalid/a.png)', '<img src="https://img.invalid/b.png" alt="図2">', '[![図3](https://img.invalid/c.png)](https://example.invalid/page)',
                    '<span style="background-image:url(https://img.invalid/d.png)">色つき</span>', '<video src="https://img.invalid/e.mp4" poster="https://img.invalid/f.png"></video>', '終わりです。'])
DIRECT = "()=>{const i=new Image();i.src='https://img.invalid/direct.png';document.body.appendChild(i);const d=document.createElement('div');d.style.cssText='width:10px;height:10px;background-image:url(https://img.invalid/bg.png)';document.body.appendChild(d);}"
SHOWN = "()=>{const r=document.querySelector('#results');return {imgs:r.querySelectorAll('img,video,picture,source').length,styled:r.querySelectorAll('.md [style*=url], .body [style*=url]').length,links:[...r.querySelectorAll('a')].filter(a=>a.textContent.includes('画像')).map(a=>[a.textContent,a.getAttribute('href'),a.getAttribute('rel')]),text:r.textContent};}"


def main(stub=None):
    engines = [a for a in sys.argv[1:] if a != '--stub'] or ['chromium', 'webkit']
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
                browser = getattr(p, engine).launch(); ctx = browser.new_context(); seen = []; errors = []

                def route(rt, _request=None):
                    u = urlparse(rt.request.url)
                    if u.path == '/__blank__.html':
                        return rt.fulfill(content_type='text/html', body='<p>x</p>')
                    if u.hostname == '127.0.0.1':
                        return rt.continue_()
                    if u.hostname == 'cdn.jsdelivr.net':
                        return rt.fulfill(content_type='text/javascript', headers={'Access-Control-Allow-Origin': '*'}, body=stub) if stub else rt.continue_()
                    seen.append(rt.request.url)
                    return rt.abort()
                ctx.route('**/*', route)
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)[:300]))
                page.goto(base + '__blank__.html')
                page.evaluate(SEED, [{'id': 4001, 'prompt': '質問4001', 'at': time.time() - 3600, '_t': 1, 'results': [{'provider': 'openai', 'model': 'gpt-a', 'text': TEXT, 'notes': []}]}])
                page.goto(base + 'index.html')
                end = time.monotonic() + 20
                while not page.evaluate("()=>typeof window.Kurabe==='object'"):
                    assert time.monotonic() < end, 'app did not start'
                    time.sleep(0.1)
                libs = page.evaluate("()=>!!(window.marked&&window.DOMPurify)")
                page.locator('#historyBtn').click()
                page.locator('[data-testid=button-open-run-4001]').click()
                end = time.monotonic() + 10
                while not page.evaluate("()=>document.querySelector('#prompt').value==='質問4001'&&document.querySelector('#results').textContent.includes('終わりです')"):
                    assert time.monotonic() < end, engine + ': run did not open'
                    time.sleep(0.1)
                time.sleep(1.5)
                shown = page.evaluate(SHOWN)
                assert not [u for u in seen if 'img.invalid' in u], engine + ': an image in the answer was requested: ' + json.dumps(seen)
                if libs:
                    assert shown['imgs'] == 0 and shown['styled'] == 0, engine + ': image tags were left in the answer ' + json.dumps(shown, ensure_ascii=False)[:500]
                    hrefs = [x[1] for x in shown['links']]
                    assert 'https://img.invalid/a.png' in hrefs and 'https://img.invalid/b.png' in hrefs and all('noopener' in (x[2] or '') for x in shown['links']), engine + ': images were not turned into links ' + json.dumps(shown, ensure_ascii=False)[:500]
                    assert '図3' in shown['text'] and '本文です' in shown['text'] and '色つき' in shown['text'], engine + ': answer text was lost ' + json.dumps(shown, ensure_ascii=False)[:500]
                page.evaluate(DIRECT)
                time.sleep(1.5)
                assert not [u for u in seen if 'img.invalid' in u], engine + ': the page policy did not block an image from another site: ' + json.dumps(seen)
                assert not errors, engine + ': page errors: ' + json.dumps(errors, ensure_ascii=False)
                out[engine] = {'markdown_libraries_loaded': libs, 'answer_images_requested': 0, 'images_shown_as_links': len(shown['links']) if libs else None, 'policy_blocks_other_sites': True}
                ctx.close(); browser.close()
    finally:
        server.terminate()
    return {'suite': 'image-block', 'engines': out}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
