"""Diagnostic only: does an aborted IndexedDB transaction roll back in each engine and storage mode?
Loads no app code. Uses no provider keys, no paid API requests and no user data."""
import asyncio, importlib.metadata, json, tempfile
from pathlib import Path
from playwright.async_api import async_playwright
ROOT = Path(__file__).resolve().parent.parent
URL = 'http://127.0.0.1:9400/__idb_probe__.html'
LABELS = ['new_key_single_store', 'overwrite_single_store', 'new_key_abort_before_success', 'multi_store_second_connection']
HELPERS = r"""
const STORES = ['kv', 'runs', 'batches'];
const open = name => new Promise((res, rej) => {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('kv'); d.createObjectStore('runs', {keyPath: 'id'}); d.createObjectStore('batches', {keyPath: 'id'}); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const ended = t => new Promise(res => { t.oncomplete = () => res('complete'); t.onabort = () => res('abort'); });
const show = v => v === undefined ? '<undefined>' : v === null ? '<null>' : v;
const read = async db => {
  const t = db.transaction(STORES, 'readonly'), reqs = {};
  for (const s of STORES) reqs[s] = [t.objectStore(s).getAllKeys(), t.objectStore(s).getAll()];
  const how = await ended(t), out = {read_transaction: how};
  for (const s of STORES) out[s] = {keys: reqs[s][0].result, values: (reqs[s][1].result || []).map(show)};
  return out;
};
"""
CASES = "async () => {" + HELPERS + r"""
const seed = db => { const t = db.transaction(STORES, 'readwrite'); t.objectStore('runs').put({id: 1, v: 'kept'}); t.objectStore('kv').put('kept', 'k'); return ended(t); };
const cases = {
  new_key_single_store: db => { const t = db.transaction('runs', 'readwrite'); const q = t.objectStore('runs').put({id: 2, v: 'must roll back'}); q.onsuccess = () => t.abort(); return ended(t); },
  overwrite_single_store: db => { const t = db.transaction('runs', 'readwrite'); const q = t.objectStore('runs').put({id: 1, v: 'changed'}); q.onsuccess = () => t.abort(); return ended(t); },
  new_key_abort_before_success: db => { const t = db.transaction('runs', 'readwrite'); t.objectStore('runs').put({id: 2, v: 'must roll back'}); t.abort(); return ended(t); },
  multi_store_second_connection: async (db, name) => {
    const db2 = await open(name), t = db2.transaction(STORES, 'readwrite');
    t.objectStore('runs').put({id: 3, v: 'must roll back'});
    const q = t.objectStore('batches').put({id: 4, v: 'must roll back'});
    t.objectStore('kv').put('must roll back', 'x');
    q.onsuccess = () => t.abort();
    const how = await ended(t); db2.close(); return how;
  },
};
const out = {};
for (const [label, run] of Object.entries(cases)) {
  const name = 'probe-' + label;
  try { const db = await open(name); const seeded = await seed(db); const outcome = await run(db, name); out[label] = {seeded, outcome, same_tab: await read(db)}; db.close(); }
  catch (e) { out[label] = {error: String((e && e.message) || e)}; }
}
return out;
}"""
REREAD = "async labels => {" + HELPERS + r"""
const out = {};
for (const label of labels) {
  try { const db = await open('probe-' + label); out[label] = await read(db); db.close(); }
  catch (e) { out[label] = {error: String((e && e.message) || e)}; }
}
return out;
}"""
EXPECTED = {'kv': {'keys': ['k'], 'values': ['kept']}, 'runs': {'keys': [1], 'values': [{'id': 1, 'v': 'kept'}]}, 'batches': {'keys': [], 'values': []}}
def rolled_back(state):
    return isinstance(state, dict) and all(state.get(s) == EXPECTED[s] for s in EXPECTED)
async def route(rt):
    await rt.fulfill(status=200, content_type='text/html', body='<!doctype html><title>probe</title>')
async def probe(ctx):
    await ctx.route('**/*', route)
    pages = [await ctx.new_page(), await ctx.new_page()]
    for p in pages: await p.goto(URL)
    out = {'user_agent': await pages[0].evaluate('navigator.userAgent'), 'cases': await asyncio.wait_for(pages[0].evaluate(CASES), 60)}
    other = await asyncio.wait_for(pages[1].evaluate(REREAD, LABELS), 60)
    for label, case in out['cases'].items():
        case['other_tab'] = other.get(label)
        case['rolled_back_same_tab'] = rolled_back(case.get('same_tab'))
        case['rolled_back_other_tab'] = rolled_back(case.get('other_tab'))
    return out
async def run(report):
    async with async_playwright() as p:
        for name, engine, persistent in [('chromium:ephemeral', 'chromium', False), ('webkit:ephemeral', 'webkit', False), ('webkit:persistent', 'webkit', True)]:
            entry = report['environments'][name] = {}
            try:
                if persistent:
                    ctx = await getattr(p, engine).launch_persistent_context(tempfile.mkdtemp())
                    try:
                        entry['browser_version'] = ctx.browser.version if ctx.browser else None
                        entry.update(await probe(ctx))
                    finally: await ctx.close()
                else:
                    browser = await getattr(p, engine).launch()
                    try:
                        entry['browser_version'] = browser.version
                        entry.update(await probe(await browser.new_context()))
                    finally: await browser.close()
            except Exception as exc: entry['error'] = repr(exc)[:1500]
def main():
    report = {'suite': 'idb-abort-repro', 'purpose': 'diagnostic only; not evidence about app code', 'playwright': importlib.metadata.version('playwright'), 'expected_state': EXPECTED, 'environments': {}}
    try: asyncio.run(run(report))
    except Exception as exc: report['runner_error'] = repr(exc)[:1500]
    report['summary'] = {name: {label: [case.get('rolled_back_same_tab'), case.get('rolled_back_other_tab')] for label, case in (env.get('cases') or {}).items()} or env.get('error') for name, env in report['environments'].items()}
    (ROOT / 'dev/idb-abort-repro-results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report['summary'], ensure_ascii=False))
if __name__ == '__main__': main()
