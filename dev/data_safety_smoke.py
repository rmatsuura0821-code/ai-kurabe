"""Synthetic IndexedDB data-safety tests. No provider keys or paid API requests."""
import asyncio, hashlib, json, os, subprocess, sys, tempfile, time
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import urlparse
from playwright.async_api import async_playwright
ROOT=Path(__file__).resolve().parent.parent
BASE='http://127.0.0.1:9400/'
API=r"""async([path,method,body])=>{try{const r=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body==null?undefined:JSON.stringify(body)});return{ok:r.ok,status:r.status,data:await r.json()};}catch(e){return{ok:false,rejected:true,error:String(e)};}}"""
async def api(page,path,method='GET',body=None):return await page.evaluate(API,[path,method,body])
async def snapshot(page):
    return await page.evaluate("async()=>{const b=await Kurabe.exportAll(false);return JSON.stringify({runs:b.runs.sort((a,b)=>a.id-b.id),batches:b.batches.sort((a,b)=>a.id-b.id),settings:b.settings});}")
async def imported(page,body):
    return await page.evaluate("async raw=>{try{return{ok:true,value:await Kurabe.importAll(JSON.parse(raw))};}catch(e){return{ok:false,error:String(e)};}}",json.dumps(body))
def backup(record_id):return {'app':'ai-kurabe','version':1,'runs':[{'id':record_id,'prompt':'restored fixture','at':1700000000,'results':[]}],'batches':[],'settings':{'selected':[]}}
async def variant(ctx,engine,report):
    blocked=[]
    async def route(rt):
        u=urlparse(rt.request.url)
        if u.hostname=='127.0.0.1' and u.port==9400:
            if u.path=='/__data_safety__.html':await rt.fulfill(content_type='text/html',body='<script src="/backend.js"></script>')
            else:await rt.continue_()
        else:blocked.append(u.hostname);await rt.abort()
    await ctx.route('**/*',route)
    pages=[await ctx.new_page(),await ctx.new_page()]
    try:
        for p in pages:
            await p.goto(BASE+'__data_safety__.html');await p.wait_for_function('!!window.Kurabe');await p.evaluate('Kurabe.ready()')
        a,b=pages;shared={}
        report['web_locks'][engine]=await a.evaluate('!!navigator.locks')
        async def creation():
            results=await asyncio.gather(*[api(pages[i%2],'/api/runs','POST',{'prompt':'fixture '+str(i),'results':[]}) for i in range(12)])
            assert all(r['ok'] for r in results),results
            ids=[r['data']['id'] for r in results];assert len(set(ids))==12,ids
            assert len((await a.evaluate('Kurabe.exportAll(false)'))['runs'])==12
            shared['id']=ids[0]
        async def merging():
            path='/api/runs/'+str(shared['id'])+'/data'
            record={'provider':'openai','model':'fixture','text':'saved answer','follow':[],'notes':[],'sources':[]}
            rs=await asyncio.gather(api(a,path,'PUT',{'results':[record]}),api(b,path,'PUT',{'extra':{'tag':'preserved'}}));assert all(x['ok'] for x in rs)
            row=(await api(a,'/api/runs/'+str(shared['id'])))['data'];assert row['results'][0]['text']=='saved answer' and row['extra']['tag']=='preserved'
        async def failed_write():
            before=await snapshot(a)
            await b.evaluate("()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='runs')throw new DOMException('synthetic quota','QuotaExceededError');return window.originalPut.apply(this,args);};}")
            try:r=await api(b,'/api/runs/'+str(shared['id'])+'/data','PUT',{'extra':{'mustNotPersist':True}})
            finally:await b.evaluate('()=>{IDBObjectStore.prototype.put=window.originalPut;}')
            assert not r['ok'] and r.get('status')==500;assert await snapshot(a)==before
        async def aborted_write():
            before=await snapshot(a)
            await b.evaluate("()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const q=window.originalPut.apply(this,args);if(this.name==='runs'){const tx=this.transaction;q.addEventListener('success',()=>tx.abort(),{once:true});}return q;};}")
            try:r=await api(b,'/api/runs/'+str(shared['id'])+'/data','PUT',{'extra':{'mustNotPersist':True}})
            finally:await b.evaluate('()=>{IDBObjectStore.prototype.put=window.originalPut;}')
            assert not r['ok'] and r.get('status')==500;assert await snapshot(a)==before
        async def invalid_backups():
            before=await snapshot(a)
            for prototype in [False,True]:
                data=backup(600001)
                data['runs'].append({'id':600002,'prompt':'invalid','results':[],'extra':{'__proto__':{'polluted':True}}} if prototype else {'id':'not-an-id','prompt':'invalid','results':[]})
                data['settings']['selected']=['openai:must-not-save']
                assert not (await imported(a,data))['ok'];assert await snapshot(a)==before
            assert await a.evaluate('({}).polluted===undefined')
        async def valid_restore():
            assert (await imported(a,backup(600003)))['ok']
            r=await api(b,'/api/runs/600003');assert r['ok'] and r['data']['prompt']=='restored fixture'
        async def atomic_rollback():
            before=await snapshot(a);data=backup(600004)
            data['batches']=[{'id':600005,'provider':'openai','items':[],'run_id':600004,'status':'done'}]
            data['settings']['selected']=['openai:must-not-save']
            await a.evaluate("()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const q=window.originalPut.apply(this,args);if(this.name==='batches'){const tx=this.transaction;q.addEventListener('success',()=>tx.abort(),{once:true});}return q;};}")
            try:r=await imported(a,data)
            finally:await a.evaluate('()=>{IDBObjectStore.prototype.put=window.originalPut;}')
            assert not r['ok'];assert await snapshot(b)==before
        async def collision():
            for p in pages:await p.evaluate('()=>{window.originalNow=Date.now;window.originalRandom=Math.random;Date.now=()=>1700000000000;Math.random=()=>0;}')
            try:
                one=await api(a,'/api/runs','POST',{'prompt':'collision A','results':[]})
                two=await api(b,'/api/runs','POST',{'prompt':'collision B','results':[]})
                assert one['ok'] and two['ok']
                ids=[one['data']['id'],two['data']['id']]
                rows=(await a.evaluate('Kurabe.exportAll(false)'))['runs']
                kept=[r['prompt'] for r in rows if r['id'] in ids]
                assert ids[0]!=ids[1] and sorted(kept)==['collision A','collision B'],{'ids':ids,'retained_prompts':kept}
            finally:
                for p in pages:await p.evaluate('()=>{Date.now=window.originalNow;Math.random=window.originalRandom;}')
        tests=[('concurrent creation retains twelve records',creation),('cross-tab result and metadata updates merge',merging),('quota-style failure preserves existing records',failed_write),('aborted save preserves existing records',aborted_write),('invalid and prototype-polluting backups rejected atomically',invalid_backups),('valid backup restored and visible in other tab',valid_restore),('multi-store backup abort rolls back all stores',atomic_rollback),('forced timestamp and random collision cannot overwrite a record',collision)]
        for name,fn in tests:
            try:await asyncio.wait_for(fn(),timeout=25);report['checks'].append({'engine':engine,'name':name,'passed':True})
            except Exception as exc:
                report['checks'].append({'engine':engine,'name':name,'passed':False,'error':repr(exc)[:2000]})
                if name!=tests[-1][0]:break
        assert not blocked,blocked
    finally:
        report['external_requests'][engine]=blocked;await ctx.close()
async def run(report):
    async with async_playwright() as p:
        for engine in ['chromium','webkit']:
            try:
                if engine=='webkit':await variant(await p.webkit.launch_persistent_context(tempfile.mkdtemp()),engine,report)
                else:
                    browser=await p.chromium.launch()
                    try:await variant(await browser.new_context(),engine,report)
                    finally:await browser.close()
            except Exception as exc:report['checks'].append({'engine':engine,'name':'setup or teardown','passed':False,'error':repr(exc)[:1000]})
def main():
    os.chdir(ROOT)
    report={'suite':'data-safety','source_commit':os.getenv('GITHUB_SHA','local'),'backend_sha256':hashlib.sha256((ROOT/'backend.js').read_bytes()).hexdigest(),'checks':[],'web_locks':{},'external_requests':{},'limitations':['Isolated synthetic IndexedDB data only','Timestamp/random collision is deliberately forced, not an observed loss of real history','Linux WebKit is not iPhone Safari','WebKit runs in a persistent context: Playwright 1.51.0 ephemeral WebKit keeps added records after an aborted transaction (dev/idb_abort_repro.py on branch diag/idb-abort-repro)']}
    server=subprocess.Popen([sys.executable,'-m','http.server','9400','--bind','127.0.0.1'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                with urlopen(BASE,timeout=1) as r:assert r.status==200
                break
            except Exception:time.sleep(.1)
        else:raise RuntimeError('Local server failed')
        asyncio.run(run(report))
    except Exception as exc:report['checks'].append({'name':'runner','passed':False,'error':repr(exc)[:1000]})
    finally:
        server.terminate();server.wait(timeout=10)
        report['passed']=sum(x['passed'] for x in report['checks']);report['failed']=sum(not x['passed'] for x in report['checks'])
        (ROOT/'dev/data-safety-results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(json.dumps({'passed':report['passed'],'failed':report['failed']}))
    return 0 if report['passed']==16 and report['failed']==0 else 1
if __name__=='__main__':sys.exit(main())
