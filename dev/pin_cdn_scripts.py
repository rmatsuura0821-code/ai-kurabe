"""Pin the two CDN scripts in index.html to exact versions with SRI, add a script CSP, and check both in real browsers."""
import base64, hashlib, io, json, re, subprocess, sys, tarfile, time
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / 'index.html'
PORT = 9500
LIBS = [('marked', 12, 'marked.min.js', '<script src="https://cdn.jsdelivr.net/npm/marked@12/marked.min.js"></script>'),
        ('dompurify', 3, 'dist/purify.min.js', '<script src="https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.min.js"></script>')]
INLINE = "window.__API_BASE__ = '';"
CHARSET = '<meta charset="utf-8">\n'
STUBS = {}


def fetch(url):
    with urlopen(Request(url, headers={'User-Agent': 'ai-kurabe-pin-cdn'}), timeout=60) as r:
        return r.read()


def b64(digest):
    return base64.b64encode(digest).decode()


def resolve(name, major, path):
    meta = json.loads(fetch('https://registry.npmjs.org/' + name))
    stable = [v for v in meta['versions'] if re.fullmatch(r'%d\.\d+\.\d+' % major, v)]
    assert stable, 'No stable version found for ' + name
    version = max(stable, key=lambda v: tuple(int(x) for x in v.split('.')))
    dist = meta['versions'][version]['dist']
    tarball = fetch(dist['tarball'])
    assert dist['integrity'] == 'sha512-' + b64(hashlib.sha512(tarball).digest()), 'npm tarball integrity mismatch: ' + name
    with tarfile.open(fileobj=io.BytesIO(tarball), mode='r:gz') as tf:
        from_npm = tf.extractfile('package/' + path).read()
    url = 'https://cdn.jsdelivr.net/npm/%s@%s/%s' % (name, version, path)
    assert fetch(url) == from_npm, 'CDN file differs from the npm package: ' + url
    return {'name': name, 'version': version, 'url': url, 'integrity': 'sha384-' + b64(hashlib.sha384(from_npm).digest()), 'bytes': len(from_npm)}


def patch(libs):
    text = INDEX.read_text(encoding='utf-8')
    assert 'Content-Security-Policy' not in text and 'integrity=' not in text, 'index.html is already pinned'
    for (name, major, path, old), lib in zip(LIBS, libs):
        assert text.count(old) == 1, 'Unexpected script tag for ' + name
        text = text.replace(old, '<script src="%s" integrity="%s" crossorigin="anonymous"></script>' % (lib['url'], lib['integrity']))
    assert text.count('<script>' + INLINE + '</script>') == 1 and text.count('<script>') == 1, 'Unexpected inline script'
    assert text.count(CHARSET) == 1
    csp = "script-src 'self' 'sha256-%s' %s; object-src 'none'; base-uri 'none'; form-action 'none'" % (b64(hashlib.sha256(INLINE.encode()).digest()), ' '.join(x['url'] for x in libs))
    text = text.replace(CHARSET, CHARSET + '<meta http-equiv="Content-Security-Policy" content="%s">\n' % csp)
    INDEX.write_text(text, encoding='utf-8')
    return csp


WATCH = "window.__violations=[];document.addEventListener('securitypolicyviolation',e=>window.__violations.push(e.violatedDirective+' '+e.blockedURI));"
STATE = "()=>({marked:typeof window.marked,purify:typeof window.DOMPurify,app:typeof window.Kurabe,button:!!document.querySelector('#setupBtn'),violations:window.__violations,rendered:(window.marked&&window.DOMPurify)?DOMPurify.sanitize(marked.parse('**a**')):''})"
ATTACK = "()=>{document.body.insertAdjacentHTML('beforeend','<img src=\"data:,\" onerror=\"window.__pwned=1\">');const s=document.createElement('script');s.textContent='window.__pwned=2';document.body.appendChild(s);}"


def browser_check(libs):
    from playwright.sync_api import sync_playwright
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
            for engine in ['chromium', 'webkit']:
                if STUBS.get('engines') and engine not in STUBS['engines']:
                    continue
                browser = getattr(p, engine).launch()
                res = {}
                for mode in ['normal', 'tampered']:
                    ctx = browser.new_context(); page = ctx.new_page(); errors = []
                    page.on('pageerror', lambda e: errors.append(str(e)[:200]))
                    page.add_init_script(WATCH)

                    def route(rt, _request=None, mode=mode):
                        url = rt.request.url
                        if mode == 'tampered' and url == libs[0]['url']:
                            return rt.fulfill(status=200, content_type='application/javascript', headers={'access-control-allow-origin': '*'}, body='window.marked={parse:()=>"tampered"};')
                        if url in STUBS:
                            return rt.fulfill(status=200, content_type='application/javascript', headers={'access-control-allow-origin': '*'}, body=STUBS[url])
                        return rt.continue_()
                    page.route('**/*', route)
                    page.goto(base, wait_until='load'); page.wait_for_function("()=>typeof window.Kurabe==='object'", timeout=15000)
                    s = page.evaluate(STATE)
                    if mode == 'normal':
                        assert s['marked'] != 'undefined' and s['purify'] != 'undefined', engine + ': CDN scripts did not load: ' + json.dumps(s)
                        assert '<strong>a</strong>' in s['rendered'], engine + ': markdown rendering failed'
                        assert s['violations'] == [] and not errors, engine + ': unexpected CSP violation or page error: ' + json.dumps([s['violations'], errors])
                        assert s['app'] == 'object' and s['button'], engine + ': app did not start'
                        page.evaluate(ATTACK); page.wait_for_timeout(500)
                        after = page.evaluate("()=>({pwned:window.__pwned||0,violations:window.__violations})")
                        assert after['pwned'] == 0 and len(after['violations']) >= 2, engine + ': injected script was not blocked: ' + json.dumps(after)
                        res['normal'] = {'marked': s['marked'], 'purify': s['purify'], 'violations_before_attack': 0, 'injected_scripts_blocked': len(after['violations'])}
                    else:
                        assert s['marked'] == 'undefined', engine + ': tampered CDN script was executed'
                        assert s['app'] == 'object' and s['button'], engine + ': app did not start without the CDN script'
                        res['tampered'] = {'marked': s['marked'], 'app_still_starts': True}
                    ctx.close()
                browser.close(); out[engine] = res
    finally:
        server.terminate()
    return out


def main():
    libs = [resolve(name, major, path) for name, major, path, old in LIBS]
    csp = patch(libs)
    browsers = browser_check(libs)
    return {'suite': 'cdn-pinning', 'libraries': libs, 'csp': csp, 'browsers': browsers, 'index_sha256': hashlib.sha256(INDEX.read_bytes()).hexdigest()}


if __name__ == '__main__':
    print(json.dumps(main(), ensure_ascii=False, indent=2))
