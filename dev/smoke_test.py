"""模擬サーバーを相手に、主な機能を通しで確かめるテスト（実際のAPIは呼ばないので料金はかからない）

準備:  pip install fastapi uvicorn playwright && playwright install chromium
起動:  dev/ で  uvicorn mock_providers:app --port 9100  と  uvicorn mock_github:app --port 9200
       リポジトリ直下で  python3 -m http.server 9300
実行:  python3 dev/smoke_test.py          （PC幅）
       python3 dev/smoke_test.py 390      （iPhone幅）
※ 模擬GitHubは起動中ずっとデータを持つので、繰り返すときは mock_github を再起動する
"""
from playwright.sync_api import sync_playwright
import sys, json, urllib.request

W = int(sys.argv[1]) if len(sys.argv) > 1 else 1280
APP = 'http://localhost:9300/'
M = 'http://localhost:9100'
BASES = {"openai": M, "anthropic": M, "gemini": M, "xai": M + "/xai", "deepseek": M + "/ds", "mistral": M + "/mi", "github": "http://localhost:9200"}
INIT = f"localStorage.setItem('kurabe_bases', {json.dumps(json.dumps(BASES))});"
PROVS = ['openai', 'anthropic', 'gemini', 'xai', 'deepseek', 'mistral']
fails = []


def check(name, ok, info=''):
    print(('OK  ' if ok else 'NG  ') + name + (f'  ({info})' if info else ''))
    if not ok: fails.append(name)


def wait_text(pg, sel, txt, t=60000):
    pg.wait_for_function("([s,t]) => (document.querySelector(s)||{}).textContent?.includes(t)", arg=[sel, txt], timeout=t)


def files():
    return json.load(urllib.request.urlopen("http://localhost:9200/_files"))


with sync_playwright() as p:
    b = p.chromium.launch(); errs = []

    def dev(name):
        c = b.new_context(viewport={'width': W, 'height': 900}); c.add_init_script(INIT)
        pg = c.new_page(); pg.on('pageerror', lambda e: errs.append(f'{name}: {e}'))
        pg.goto(APP); pg.wait_for_timeout(1200); return pg

    def join(pg, pas='aikotoba'):
        if not pg.is_visible('#setup'): pg.click('#setupBtn')
        pg.fill('#syncRepo', 'me/ai-kurabe-data'); pg.fill('#syncToken', 'github_pat_TEST'); pg.fill('#syncPass', pas)
        pg.click('#syncSave'); pg.wait_for_timeout(2500)

    A = dev('A')
    for k in PROVS: A.fill(f'#k_{k}', f'sk-test-{k}-abcd1234')
    A.click('#saveKeys'); wait_text(A, '#keyStatus', '件のモデル')
    check('APIキー保存とモデル一覧', True, A.inner_text('#keyStatus'))
    A.click('[data-testid=button-preset-cheap]'); A.wait_for_timeout(400)
    A.click('#setupBtn')
    A.fill('#prompt', '東京で週末に行く場所'); A.click('#runBtn'); wait_text(A, '#status', '履歴に保存')
    check('6モデルで比べる', A.locator('#results .card').count() == 6)
    A.wait_for_timeout(800)
    check('審査員を6社から選べる', all(A.locator(f'[data-testid=select-judge-{x}]').count() for x in PROVS))
    A.click('[data-testid=button-jpreset-balance]'); A.wait_for_timeout(300); A.click('#jRun')
    A.wait_for_function("() => document.querySelector('#judge table') && !document.querySelector('#judge .spin')", timeout=60000)
    check('AIによる評価', True)
    A.click('#trendsBtn'); A.wait_for_timeout(1200)
    check('傾向', A.locator('#tOut table').count() > 0)
    A.click('#helpBtn'); A.fill('#helpQ', 'テスト: エラーが出る'); A.click('#helpRun')
    A.wait_for_function("() => !document.querySelector('#helpRun').disabled", timeout=30000)
    check('ヘルプ（AIで調べる）', len(A.inner_text('#helpOut')) > 5)
    # 同期
    A.click('#setupBtn'); A.fill('#syncRepo', 'me/public-repo'); A.fill('#syncToken', 'github_pat_TEST'); A.click('#syncSave'); A.wait_for_timeout(1500)
    check('公開リポジトリは拒否', '公開されています' in A.inner_text('#syncStatus'))
    join(A); check('A 同期', '同期済み' in A.inner_text('#syncStatus'), A.inner_text('#syncStatus'))
    check('キーは平文で置かれない', 'sk-test' not in json.dumps(files()))
    B = dev('B'); join(B); B.wait_for_timeout(1000)
    check('B にキーが届く', '…1234' in (B.get_attribute('#k_openai', 'placeholder') or ''))
    B.click('#historyBtn'); B.wait_for_timeout(600)
    check('B に履歴が届く', B.locator('#runList [data-testid^=button-delete-run]').count() == 1)
    B.click('#setupBtn'); B.click('[data-testid=button-preset-flagship]'); B.wait_for_timeout(500)
    B.evaluate('Kurabe.sync()'); A.evaluate('Kurabe.sync()'); A.wait_for_timeout(1500)
    check('B の設定変更が A に届く', A.inner_text('#selectedBar') == B.inner_text('#selectedBar'))
    B.click('#historyBtn'); B.wait_for_timeout(400)
    B.locator('#runList [data-testid^=button-delete-run]').first.click(); B.wait_for_timeout(300)
    if B.locator('[data-testid=button-confirm-ok]').count(): B.click('[data-testid=button-confirm-ok]')
    B.wait_for_timeout(400); B.evaluate('Kurabe.sync()')
    A.click('#historyBtn'); A.evaluate('Kurabe.sync()'); A.wait_for_timeout(1500)
    check('削除が A に届く', A.locator('#runList [data-testid^=button-delete-run]').count() == 0)
    C = dev('C'); join(C, 'wrong')
    check('合言葉違いはキーを同期しない', '合言葉が違う' in C.inner_text('#syncStatus'))
    check('画面のエラーなし', not errs, '; '.join(errs))

print('\n' + ('すべてOK' if not fails else f'{len(fails)}件 NG: ' + ', '.join(fails)))
sys.exit(1 if fails else 0)
