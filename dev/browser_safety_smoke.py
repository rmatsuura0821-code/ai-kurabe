"""Isolated browser smoke checks; provider traffic is fulfilled with synthetic responses."""
import asyncio, hashlib, importlib.metadata, json, os, re, subprocess, sys, time
from pathlib import Path
from urllib.parse import urlparse, urljoin
from urllib.request import Request, urlopen
from playwright.async_api import async_playwright

ROOT=Path(__file__).resolve().parent.parent
BASE='http://127.0.0.1:9300/'
MODEL='gpt-4.1-mini'
CLAUDE='claude-sonnet-4-6'
HTML='<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body><h1>模擬アプリ</h1><button>保存</button></body></html>'
SEED=r"""async()=>{
 await new Promise((resolve,reject)=>{const r=indexedDB.open('ai-kurabe',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');d.createObjectStore('runs',{keyPath:'id'});d.createObjectStore('batches',{keyPath:'id'});};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('kv','readwrite'),s=t.objectStore('kv');const data={keys:{openai:'FAKE_TEST_ONLY',anthropic:'FAKE_TEST_ONLY'},models:{openai:[{id:'gpt-4.1-mini',chat:true},{id:'gpt-4.1',chat:true}],anthropic:[{id:'claude-sonnet-4-6',chat:true}]},models_at:Date.now()/1000,selected:['openai:gpt-4.1-mini','openai:gpt-4.1'],options:{},judge:{judges:['anthropic:claude-sonnet-4-6'],search:false,excludeSelf:true,modelSet:'',judgeSet:'',analyst:'openai:gpt-4.1-mini'}};for(const[k,v]of Object.entries(data))s.put(v,k);t.oncomplete=()=>{d.close();resolve();};t.onerror=()=>reject(t.error);};});
 localStorage.setItem('kurabe_x_prices',JSON.stringify({'gpt-4.1-mini':{i:0.4,o:1.6},'gpt-4.1':{i:2,o:8},'claude-sonnet-4-6':{i:3,o:15}}));
 localStorage.setItem('kurabe_x_budget',JSON.stringify({d:0,m:0}));
}"""

def fixture_text(body, mode):
    text=json.dumps(body,ensure_ascii=False)
    if 'あなたはアプリの作成者' in text:return HTML
    if 'あなたはアプリの設計者' in text:return '概要：模擬アプリ\n画面：見出しと保存ボタン\n機能：表示\n合格の条件：見出しが表示される'
    if 'あなたはアプリの点検者' in text or 'あなたは仕様書の点検者' in text:
        return '重大な問題があります' if mode=='bad-review' else '必須なし\n[合格] 見出しが表示される'
    if 'あなたは複数のAIの回答を比べる分析者' in text:return json.dumps({'common':['どちらも候補を説明している'],'unique':{},'claims':[]},ensure_ascii=False)
    if 'あなたは公平で厳格な審査員' in text:
        m=re.search(r'回答は (.+?) の(\d+)件',text)
        letters=m.group(1).split('・') if m else ['A','B']
        return json.dumps({'answers':{x:{'accuracy':8,'instruction':8,'coverage':8,'clarity':8,'usefulness':8,'overall':8,'good':'明快','bad':'詳細は未確認'} for x in letters},'ranking':letters,'summary':'模擬採点'},ensure_ascii=False)
    return (body.get('model') or 'モデル')+' の模擬回答です。豊洲とお台場を比較します。'

async def wait_js(page,fn,timeout=30000):
    end=time.monotonic()+timeout/1000
    while True:
        if await page.evaluate(fn):return
        if time.monotonic()>end:raise AssertionError('Timed out waiting for: '+fn[:160])
        await asyncio.sleep(0.05)

async def run_variant(browser, engine, width, report):
    context=await browser.new_context(viewport={'width':width,'height':900},is_mobile=width<500,has_touch=width<500,device_scale_factor=3 if width<500 else 1)
    state={'mode':'normal','calls':[],'blocked':[]}
    errors=[]
    async def route(rt):
        req=rt.request;url=urlparse(req.url)
        if url.hostname=='127.0.0.1' and url.port==9300:
            await rt.continue_();return
        if url.hostname not in ['api.openai.com','api.anthropic.com']:
            state['blocked'].append(url.hostname);await rt.abort();return
        headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'}
        if req.method=='OPTIONS':await rt.fulfill(status=204,headers=headers);return
        if req.method=='GET' and url.path=='/v1/models':
            data={'data':[{'id':MODEL},{'id':'gpt-4.1'}]} if url.hostname=='api.openai.com' else {'data':[{'id':CLAUDE,'display_name':CLAUDE,'created_at':'2026-01-01T00:00:00Z'}]}
            await rt.fulfill(status=200,headers=headers,json=data);return
        if req.method!='POST' or url.path not in ['/v1/responses','/v1/messages']:
            raise AssertionError('Unexpected provider route: '+req.method+' '+url.path)
        body=req.post_data_json;state['calls'].append({'path':url.path,'model':body.get('model')})
        text=fixture_text(body,state['mode']);maker='あなたはアプリの作成者' in json.dumps(body,ensure_ascii=False)
        truncated=state['mode']=='truncated' and maker
        if url.path=='/v1/messages':
            events=[{'type':'message_start','message':{'usage':{'input_tokens':10}}},{'type':'content_block_start','index':0,'content_block':{'type':'text','text':''}},{'type':'content_block_delta','index':0,'delta':{'type':'text_delta','text':text}},{'type':'content_block_stop','index':0},{'type':'message_delta','delta':{'stop_reason':'max_tokens' if truncated else 'end_turn'},'usage':{'output_tokens':20}},{'type':'message_stop'}]
        else:
            result={'status':'completed','usage':{'input_tokens':10,'output_tokens':20},'output':[{'type':'message','content':[{'type':'output_text','text':text}]}]}
            if not body.get('stream'):
                await rt.fulfill(status=200,headers=headers,json=result);return
            events=[{'type':'response.output_text.delta','delta':text},{'type':'response.completed','response':result}]
        await rt.fulfill(status=200,headers=headers,content_type='text/event-stream',body=''.join('data: '+json.dumps(x,ensure_ascii=False)+'\n\n' for x in events))
    await context.route('**/*',route)
    page=await context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
    async def check(name,fn):
        try:
            await fn();report['checks'].append({'engine':engine,'width':width,'name':name,'passed':True})
        except Exception as exc:
            report['checks'].append({'engine':engine,'width':width,'name':name,'passed':False,'error':str(exc)[:1500]})
            raise
    async def exported():return await page.evaluate('()=>Kurabe.exportAll(false)')
    try:
        await page.goto(BASE+'__smoke_init__');await page.evaluate(SEED)
        await page.goto(BASE);await wait_js(page,"()=>(document.querySelectorAll('#selectedBar .pick').length===2)")
        async def research():
            await page.locator('label.switch',has=page.locator('#searchToggle')).click();assert not await page.locator('#searchToggle').is_checked();await page.locator('#prompt').fill('画面通しテスト')
            before=len(state['calls'])
            await page.evaluate("()=>{document.querySelector('#runBtn').click();document.querySelector('#runBtn').click();}")
            await wait_js(page,"()=>(document.querySelector('#status').textContent.includes('履歴に保存')&&!document.querySelector('#runBtn').disabled)",timeout=30000)
            runs=(await exported())['runs'];assert len(runs)==1 and len(runs[0]['results'])==2
            assert all(x.get('text') and not x.get('error') for x in runs[0]['results'])
            assert len(state['calls'])-before==2
        await check('research and duplicate-submit protection',research)
        async def follow():
            await page.locator('#fuText').fill('追質問のテスト');await page.locator('#fuSend').click()
            await wait_js(page,"()=>(document.querySelector('#fuStop').disabled)",timeout=30000)
            runs=(await exported())['runs'];assert all(len(x.get('follow',[]))==1 and x['follow'][0].get('text') and not x['follow'][0].get('error') for x in runs[0]['results'])
        await check('follow-up persisted',follow)
        async def judge():
            await page.locator('#jRun').click()
            await wait_js(page,"()=>(document.querySelector('#jStatus').textContent.includes('履歴に保存'))",timeout=30000)
            j=(await exported())['runs'][0]['judge'];assert len(j['judges'][0].get('scores',{}))==2 and not j['judges'][0].get('error')
        await check('judge scores persisted',judge)
        async def analysis():
            await page.locator('#aRun').click()
            await wait_js(page,"async()=>{const r=await Kurabe.exportAll(false);return !!r.runs[0].extra?.analysis?.data;}",timeout=30000)
            assert (await exported())['runs'][0]['extra']['analysis']['data']['common']
        await check('analysis persisted',analysis)
        async def history():
            await page.reload();await wait_js(page,"()=>(document.querySelectorAll('#selectedBar .pick').length===2)")
            await page.locator('#historyBtn').click();await page.locator('#runList .open').first.click()
            await wait_js(page,"()=>(document.querySelectorAll('#results .card').length===2)")
            assert len((await exported())['runs'])==1
            assert await page.locator('#aOut').inner_text()
        await check('history reopens after reload',history)
        await page.goto(BASE+'builder.html');await wait_js(page,"()=>(document.querySelector('#bMaker').options.length>0)")
        await page.locator('#bDesign').select_option('openai:'+MODEL)
        await page.locator('#bMaker').select_option('anthropic:'+CLAUDE)
        await page.locator('#bRev1').select_option('openai:'+MODEL)
        await page.locator('#bSpecRev').select_option('');await page.locator('#bRev2').select_option('')
        await page.locator('#bRounds').fill('0')
        async def build(mode):
            state['mode']=mode
            await page.locator('#bPrompt').fill('見出しと保存ボタンのアプリ '+mode)
            await page.locator('#bStart').click();await page.get_by_test_id('button-build-ok').click()
            await wait_js(page,"()=>(document.querySelector('#bStop').disabled&&document.querySelector('#bStatus').textContent.length>0)",timeout=30000)
            return await page.locator('#bStatus').inner_text(),await page.evaluate("()=>JSON.parse(localStorage.getItem('kurabe_x_builds')||'[]')")
        async def normal():
            status,items=await build('normal');assert status=='完成しました',status
            assert len(items)==1 and items[0]['html'] and not items[0].get('unchecked')
            assert await page.frame_locator('#bFrame').locator('h1').inner_text()=='模擬アプリ'
        await check('builder normal completion and preview',normal)
        async def bad_review():
            status,items=await build('bad-review');assert not status.startswith('完成') and '形式' in status,status
            assert items[0].get('unchecked') and len(items)==2
        await check('unstructured builder review cannot approve',bad_review)
        async def truncated():
            status,items=await build('truncated');assert not status.startswith('完成') and '正常終了' in status,status
            assert not items[0]['html'] and len(items)==3 and any(x['status']=='完成しました' for x in items)
        await check('truncated builder generation not published as complete',truncated)
        async def quota():
            before=await page.evaluate("()=>localStorage.getItem('kurabe_x_builds')")
            await page.evaluate("()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='kurabe_x_builds')throw new DOMException('full','QuotaExceededError');return original.call(this,k,v);};}")
            status,items=await build('quota');assert not status.startswith('完成'),status
            assert await page.evaluate("()=>localStorage.getItem('kurabe_x_builds')")==before
            assert '保存できません' in await page.locator('#bStorageWarning').inner_text()
        await check('quota failure preserves existing apps',quota)
        async def clean():assert not errors,errors
        await check('no unhandled page errors',clean)
    finally:
        report['traffic'].append({'engine':engine,'width':width,'mocked_provider_calls':len(state['calls']),'blocked_hosts':sorted(set(state['blocked']))})
        await context.close()

async def browser_suite(report):
    async with async_playwright() as p:
        for engine in ['chromium','webkit']:
            try:browser=await getattr(p,engine).launch()
            except Exception as exc:
                report['checks'].append({'engine':engine,'name':'browser launch','passed':False,'error':str(exc)[:1000]});continue
            try:
                for width in [1280,390]:
                    try:await run_variant(browser,engine,width,report)
                    except Exception as exc:
                        if not report['checks'] or report['checks'][-1].get('engine')!=engine or report['checks'][-1].get('width')!=width or report['checks'][-1]['passed']:
                            report['checks'].append({'engine':engine,'width':width,'name':'variant setup or teardown','passed':False,'error':str(exc)[:1000]})
            finally:await browser.close()

def public_probe():
    token=os.getenv('GH_TOKEN','');repo=os.getenv('GITHUB_REPOSITORY','')
    if not token or not repo:return {'status':'not_checked','reason':'GitHub Pages metadata credentials unavailable'}
    try:
        req=Request('https://api.github.com/repos/'+repo+'/pages',headers={'Authorization':'Bearer '+token,'Accept':'application/vnd.github+json','User-Agent':'ai-kurabe-smoke'})
        with urlopen(req,timeout=20) as r:pages=json.load(r)
        base=pages.get('html_url');assert base and base.startswith('https://')
        files=[]
        for name in ['index.html','app.js','backend.js','builder.html']:
            url=urljoin(base.rstrip('/')+'/',name)+'?smoke='+os.getenv('GITHUB_SHA','check')
            try:
                with urlopen(url,timeout=20) as r:data=r.read()
                remote=hashlib.sha256(data).hexdigest();local=hashlib.sha256((ROOT/name).read_bytes()).hexdigest()
                files.append({'path':name,'matches_checkout':remote==local,'remote_sha256':remote,'checkout_sha256':local})
            except Exception as exc:files.append({'path':name,'matches_checkout':False,'error':str(exc)[:300]})
        return {'status':'matches_checkout' if all(x['matches_checkout'] for x in files) else 'not_current_or_unavailable','url':base,'files':files}
    except Exception as exc:return {'status':'not_checked','reason':str(exc)[:300]}

def main():
    os.chdir(ROOT)
    report={'suite':'browser-safety','source_commit':os.getenv('GITHUB_SHA','local'),'playwright':importlib.metadata.version('playwright'),'files_sha256':{n:hashlib.sha256((ROOT/n).read_bytes()).hexdigest() for n in ['index.html','app.js','backend.js','builder.html','extras.js']},'checks':[],'traffic':[],'limitations':['Synthetic provider responses only; no paid API requests','Linux WebKit is not iPhone Safari','CDN scripts are blocked; the built-in fallback renderer is tested','Public Pages probe does not deploy or change the live site']}
    server=subprocess.Popen([sys.executable,'-m','http.server','9300','--bind','127.0.0.1'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                with urlopen(BASE,timeout=1) as r:assert r.status==200
                break
            except Exception:time.sleep(0.1)
        else:raise RuntimeError('Local static server did not start')
        asyncio.run(browser_suite(report))
    except Exception as exc:report['checks'].append({'name':'suite setup','passed':False,'error':str(exc)[:1000]})
    finally:
        server.terminate();server.wait(timeout=10)
        report['public_probe']=public_probe()
        report['passed']=sum(x['passed'] for x in report['checks']);report['failed']=sum(not x['passed'] for x in report['checks'])
        report['complete_variants']=sum(x['name']=='no unhandled page errors' and x['passed'] for x in report['checks'])
        (ROOT/'dev/browser-safety-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'passed':report['passed'],'failed':report['failed'],'complete_variants':report['complete_variants'],'public_probe':report['public_probe']['status']},ensure_ascii=False))
    return 0 if report['failed']==0 and report['complete_variants']==4 else 1

if __name__=='__main__':sys.exit(main())
