import json, asyncio
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse, JSONResponse
app=FastAPI()
from fastapi.middleware.cors import CORSMiddleware
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'], expose_headers=['*'])
def sse(evts):
    async def g():
        for e in evts:
            await asyncio.sleep(0.15); yield f"data: {json.dumps(e)}\n\n"
    return StreamingResponse(g(), media_type="text/event-stream")
@app.get("/v1/models")
async def models(req: Request):
    if "x-api-key" in req.headers:
        return {"data":[{"id":i,"display_name":n,"created_at":c} for i,n,c in [
 ("claude-fable-5-2","Claude Fable 5.2","2026-01-20"),("claude-haiku-5-5","Claude Haiku 5.5","2026-01-19"),("claude-sonnet-5-5","Claude Sonnet 5.5","2026-01-18"),("claude-opus-5-5","Claude Opus 5.5","2026-01-17"),("claude-fable-5-1","Claude Fable 5.1","2026-01-16"),("claude-opus-5","Claude Opus 5","2026-01-15"),("claude-sonnet-5","Claude Sonnet 5","2026-01-14"),("claude-fable-5","Claude Fable 5","2026-01-13"),("claude-opus-4-8","Claude Opus 4.8","2026-01-12"),("claude-opus-4-7","Claude Opus 4.7","2026-01-11"),("claude-sonnet-4-6","Claude Sonnet 4.6","2026-01-10"),("claude-opus-4-6","Claude Opus 4.6","2026-01-09"),("claude-opus-4-5-20251101","Claude Opus 4.5","2026-01-08"),("claude-haiku-4-5-20251001","Claude Haiku 4.5","2026-01-07")]]}
    ids=['gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.5-pro', 'gpt-5.5-pro-2026-04-23', 'gpt-5.5', 'gpt-5.5-2026-04-23', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.4-pro', 'gpt-5.4', 'gpt-5.2-pro', 'gpt-5.2', 'gpt-5.1', 'gpt-5-pro', 'gpt-5-nano', 'gpt-5-mini', 'gpt-5', 'gpt-4.1-mini', 'gpt-4.1', 'o3', 'gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-mini', 'gpt-image-2', 'tts-1']
    return {"data":[{"id":i,"created":1000-n} for n,i in enumerate(ids)]}
@app.get("/v1beta/models")
async def gm(req: Request):
    if req.headers.get("x-goog-api-key")=="bad": return JSONResponse({"error":{"message":"API key not valid."}},400)
    ids=['gemini-pro-latest', 'gemini-omni-flash-preview', 'gemini-omni-1.2-flash', 'gemini-omni-1.1-flash', 'gemini-nano-banana-2.1', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-3.1-pro-preview-customtools', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite-preview', 'gemini-3-flash-preview', 'gemini-2.5-pro', 'gemini-2.5-flash-lite', 'gemini-2.5-flash']
    names={"gemini-3-pro-preview":"Gemini 3 Pro Preview","gemini-2.5-pro":"Gemini 2.5 Pro","gemini-2.5-flash":"Gemini 2.5 Flash","gemini-2.5-flash-lite":"Gemini 2.5 Flash-Lite"}
    return {"models":[{"name":"models/"+i,"displayName":names.get(i,i),"supportedGenerationMethods":["generateContent"]} for i in ids]}
LOG=[]
import re, random
def judge_text(p):
    if not isinstance(p,str): p=json.dumps(p,ensure_ascii=False)
    a=re.search(r"分析対象は (.+?) の(\d+)件", p or "")
    if a:
        L=a.group(1).split("・")
        return "```json\n"+json.dumps({"common":["どの回答も週末の候補を挙げている","雨天時の注意に触れている"],
          "unique":{x:[{"point":f"{x}だけが料金に触れている","quote":"の回答です（1回目）。豊洲"}] for x in L[:2]},
          "claims":[{"topic":"おすすめの場所","values":{x:{"v":("豊洲" if i else "お台場"),"src":"あり" if i else ""} for i,x in enumerate(L)},"agree":False,"note":"場所の候補が分かれた"},
                    {"topic":"料金","values":{x:{"v":("無料" if i==0 else "言及なし")} for i,x in enumerate(L)},"agree":False,"note":""}]},ensure_ascii=False)+"\n```"
    m=re.search(r"回答は (.+?) の(\d+)件", p or "")
    if not m: return None
    L=m.group(1).split("・")
    ans={x:{"accuracy":random.randint(5,9),"instruction":7,"coverage":6,"clarity":8,"usefulness":random.randint(5,9),"overall":random.randint(5,9),"good":f"回答{x}は構成が明快。","bad":f"回答{x}は出典が少ない。"} for x in L}
    return "比較しました。\n```json\n"+json.dumps({"answers":ans,"ranking":L,"summary":"全体として大きな差はないが、正確さに差がある。"},ensure_ascii=False)+"\n```"
def _txt(b):
    return json.dumps(b.get("input") or b.get("inputs") or b.get("messages"),ensure_ascii=False)
@app.get("/{pre}/models")
@app.get("/{pre}/v1/models")
async def other_models(pre: str):
    ids={"xai":["grok-4.7","grok-4.3","grok-4.20-0309-reasoning","grok-4.20-0309-non-reasoning","grok-4.20-multi-agent-0309","grok-build-0.1","grok-imagine-image"],
         "ds":["deepseek-v4-pro","deepseek-flash"],
         "mi":["mistral-large-2610","mistral-large-latest","mistral-medium-3-5","mistral-small-2603","ministral-14b-2512","ministral-3b-2512","codestral-2508","mistral-embed","voxtral-mini-latest"]}[pre]
    return {"data":[{"id":i,"created":2000-n,"capabilities":{"completion_chat":"embed" not in i}} for n,i in enumerate(ids)]}
@app.post("/{pre}/responses")
@app.post("/{pre}/v1/responses")
async def other_resp(pre: str, req: Request):
    b=await req.json(); t=_txt(b)
    LOG.append({"p":pre,"body":{k:v for k,v in b.items() if k!="input"},"hist":len(b["input"]) if isinstance(b["input"],list) else 0})
    jt=judge_text(t)
    if jt: return sse([{"type":"response.output_text.delta","delta":jt},{"type":"response.completed","response":{"usage":{"input_tokens":3000,"output_tokens":500},"output":[]}}])
    ev=[{"type":"response.reasoning_text.delta","delta":pre+"の思考。"}]
    turn=(len(b["input"])+1)//2 if isinstance(b["input"],list) else 1
    ev+=[{"type":"response.output_text.delta","delta":f"{b['model']} の回答です（{turn}回目）。豊洲がおすすめ。"},
         {"type":"response.completed","response":{"usage":{"input_tokens":150,"output_tokens":300,"server_tool_use":{"tool_search":2}},"citations":["https://example.com/x1"],"output":[]}}]
    return sse(ev)
@app.post("/mi/v1/conversations")
async def mi_conv(req: Request):
    b=await req.json(); t=_txt(b)
    LOG.append({"p":"mistral","body":{k:v for k,v in b.items() if k!="inputs"},"hist":len(b["inputs"]) if isinstance(b["inputs"],list) else 0})
    if (b.get("completion_args") or {}).get("reasoning_effort") in ("max","xhigh"):
        return JSONResponse({"detail":"Invalid reasoning_effort 'max'. Supported: 'none', 'high'"},422)
    jt=judge_text(t)
    if jt: return sse([{"type":"message.output.delta","content":jt},{"type":"conversation.response.done","usage":{"prompt_tokens":3000,"completion_tokens":400}}])
    return sse([{"type":"conversation.response.started"},{"type":"tool.execution.started","name":"web_search"},
      {"type":"message.output.delta","content":{"type":"thinking","thinking":[{"type":"text","text":"Mistralの思考。"}]}},
      {"type":"message.output.delta","content":"Mistral "+b["model"]+" の回答です。お台場が良い。"},
      {"type":"message.output.delta","content":{"type":"tool_reference","tool":"web_search","title":"Mの出典","url":"https://example.com/m1"}},
      {"type":"conversation.response.done","usage":{"prompt_tokens":200,"completion_tokens":100,"connectors":{"web_search":1}}}])
@app.get("/log")
async def log(): return LOG
@app.post("/v1/responses")
async def resp(req: Request):
    b=await req.json()
    jt=judge_text(b.get("input"))
    if jt: return sse([{"type":"response.output_text.delta","delta":jt},{"type":"response.completed","response":{"usage":{"input_tokens":5000,"output_tokens":800},"output":[]}}])
    LOG.append({"p":"openai","body":{k:v for k,v in b.items() if k!="input"}})
    if b["model"]=="gpt-6-luna" and (b.get("reasoning") or {}).get("effort") in ("none","max"): return JSONResponse({"error":{"message":f"Unsupported value: '{b['reasoning']['effort']}' is not supported with the 'gpt-6-luna' model. Supported values are: 'low', 'medium', and 'high'.","param":"reasoning.effort"}},400)
    if b["model"]=="gpt-6-luna" and "temperature" in b: return JSONResponse({"error":{"message":"Unsupported parameter: 'temperature' is not supported with this model.","param":"temperature"}},400)
    if b["model"]=="gpt-4o-mini" and b.get("tools"): return JSONResponse({"error":{"message":"Tool 'web_search' is not supported with this model."}},400)
    if b.get("background"):
        full="ディープリサーチの結果: **"+b["model"]+"** による詳しいレポートです。"
        ev=[{"type":"response.created","response":{"id":"resp_bg1","status":"queued"}},{"type":"response.output_item.added","item":{"type":"web_search_call"}},{"type":"response.output_text.delta","delta":full[:10]}]
        if "DROP" in str(b.get("input")):
            BG["n"]=0
            return sse(ev)
        return sse(ev+[{"type":"response.output_text.delta","delta":full[10:]},{"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":9000,"output_tokens":4000},"output":[{"type":"message","content":[{"type":"output_text","text":full,"annotations":[{"type":"url_citation","url":"https://example.com/deep","title":"深い調査のページ"}]}]}]}}])
    ev=[]
    if b.get("tools"):
        ev+=[{"type":"response.output_item.added","item":{"type":"web_search_call"}},{"type":"response.web_search_call.searching"},{"type":"response.output_item.added","item":{"type":"web_search_call"}}]
    if (b.get("reasoning") or {}).get("summary"): ev+=[{"type":"response.reasoning_summary_text.delta","delta":"**計画** まず検索して、"},{"type":"response.reasoning_summary_text.delta","delta":"比較表にまとめる。"}]
    ev+=[{"type":"response.output_text.delta","delta":"検索した結果、**"+b["model"]+"** の回答です。"},
         {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://example.com/a","title":"例のページA"}},
         {"type":"response.completed","response":{"usage":{"input_tokens":120,"output_tokens":340},"output":[{"type":"message","content":[{"annotations":[{"type":"url_citation","url":"https://example.com/b","title":"例のページB"}]}]}]}}]
    return sse(ev)
PAUSED={}
BG={"n":0}
@app.get("/v1/responses/{rid}")
async def bg_get(rid: str):
    BG["n"]+=1
    LOG.append({"p":"openai-poll","id":rid,"n":BG["n"]})
    if BG["n"]<2: return {"id":rid,"status":"in_progress","output":[]}
    full="ディープリサーチの結果: **gpt** による詳しいレポートです。"
    return {"id":rid,"status":"completed","usage":{"input_tokens":9000,"output_tokens":4000},"output":[{"type":"message","content":[{"type":"output_text","text":"ディープリサーチ結果（回収）","annotations":[{"type":"url_citation","url":"https://example.com/poll","title":"回収したページ"}]}]}]}
@app.post("/v1/responses/{rid}/cancel")
async def bg_cancel(rid: str):
    LOG.append({"p":"openai-cancel","id":rid}); return {"id":rid,"status":"cancelled"}
GI={"n":0}
@app.post("/v1beta/interactions")
async def inter(req: Request):
    b=await req.json(); GI["n"]=0
    LOG.append({"p":"gemini-interactions","body":{k:v for k,v in b.items() if k!="input"}})
    return {"id":"int_1","status":"in_progress"}
@app.get("/v1beta/interactions/{iid}")
async def inter_get(iid: str):
    GI["n"]+=1
    steps=[{"type":"thought","summary":[{"type":"text","text":"調査計画: 公式情報から確認する。"}]},{"type":"google_search_call","arguments":{"queries":["a"]}},{"type":"google_search_result"}]
    if GI["n"]<2: return {"id":iid,"status":"in_progress","steps":steps}
    return {"id":iid,"status":"completed","steps":steps+[{"type":"model_output","content":[{"type":"text","text":"# Geminiディープリサーチ報告\n詳しい内容です。","annotations":[{"type":"url_citation","url":"https://example.com/g1","title":"Gの出典"}]}]}],
            "usage":{"total_input_tokens":250000,"total_output_tokens":60000,"total_thought_tokens":1000,"grounding_tool_count":[{"type":"google_search","count":42}]}}
@app.post("/v1beta/interactions/{iid}/cancel")
async def inter_cancel(iid: str):
    LOG.append({"p":"gemini-cancel","id":iid}); return {}
@app.post("/v1/messages")
async def msg(req: Request):
    b=await req.json()
    jt=judge_text(b["messages"][0]["content"] if isinstance(b["messages"][0]["content"],str) else "")
    if jt: return sse([{"type":"message_start","message":{"usage":{"input_tokens":5000}}},{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":jt}},{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":700}}])
    LOG.append({"p":"anthropic","body":{k:(v if k!="messages" else len(v)) for k,v in b.items()}})
    if "haiku" in b["model"] and b["max_tokens"]>64000:
        return JSONResponse({"type":"error","error":{"type":"invalid_request_error","message":f"max_tokens: {b['max_tokens']} > 64000, which is the maximum allowed number of output tokens for {b['model']}"}},400)
    if "haiku" in b["model"] and "output_config" in b:
        return JSONResponse({"type":"error","error":{"type":"invalid_request_error","message":"output_config.effort: This model does not support the effort parameter."}},400)
    if "sonnet" in b["model"]:
        async def slow():
            yield 'data: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\n'
            await asyncio.sleep(25)
            yield 'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"遅い回答"}}\n\n'
            yield 'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n'
        return StreamingResponse(slow(), media_type="text/event-stream")
    if not b.get("tools"):
        return sse([{"type":"message_start","message":{"usage":{"input_tokens":10}}},{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"検索なしの回答"}},{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}])
    if len(b["messages"])==1:
        return sse([{"type":"message_start","message":{"usage":{"input_tokens":100}}},
          {"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"srv1","name":"web_search","input":{}}},
          {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"query\":\"東京 イベント\"}"}},
          {"type":"content_block_stop","index":0},
          {"type":"content_block_start","index":1,"content_block":{"type":"web_search_tool_result","tool_use_id":"srv1","content":[]}},
          {"type":"content_block_stop","index":1},
          {"type":"message_delta","delta":{"stop_reason":"pause_turn"},"usage":{"output_tokens":20}}])
    asst=b["messages"][1] if len(b["messages"])>1 else None
    return sse([{"type":"message_start","message":{"usage":{"input_tokens":200}}},
      *([{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Claudeの思考: 条件を整理する。"}}] if b.get("thinking") else []),
      {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}},
      {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Claude（"+b["model"]+"）: 検索結果に基づく回答。"}},
      {"type":"content_block_delta","index":0,"delta":{"type":"citations_delta","citation":{"type":"web_search_result_location","url":"https://example.com/c","title":"例のページC"}}},
      {"type":"content_block_stop","index":0},
      {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":55,"server_tool_use":{"web_search_requests":1}}}])

# ---- batch mock ----
import time as _t
BJ={}
FILES={}
def _ptext(b):
    for k in ("input","inputs","messages","contents"):
        v=b.get(k)
        if isinstance(v,str): return v
        if isinstance(v,list) and v:
            x=v[-1]; c=x.get("content") if isinstance(x,dict) else None
            if isinstance(c,str): return c
            if isinstance(x,dict) and x.get("parts"): return x["parts"][0].get("text","")
    return ""
def _ans(b, who):
    t=_ptext(b); jt=judge_text(t)
    return jt or f"{who} のバッチ回答です。豊洲がおすすめ。"
def _ready(j): return _t.time()-j["t"]>3
@app.post("/v1/files")
async def up(req: Request):
    raw=(await req.body()).decode("utf-8","replace")
    data="\n".join(l for l in raw.splitlines() if l.startswith("{"))
    fid=f"file-{len(FILES)}"; FILES[fid]=data; return {"id":fid}
@app.post("/v1/batches")
async def ob(req: Request):
    b=await req.json(); bid=f"batch_{len(BJ)}"; BJ[bid]={"t":_t.time(),"lines":[json.loads(x) for x in FILES[b["input_file_id"]].splitlines()]}
    LOG.append({"p":"openai-batch","n":len(BJ[bid]["lines"]),"endpoint":b["endpoint"],"tier":[l["body"].get("service_tier") for l in BJ[bid]["lines"]]})
    return {"id":bid,"status":"validating"}
@app.get("/v1/batches/{bid}")
async def obg(bid: str):
    j=BJ[bid]
    if not _ready(j): return {"id":bid,"status":"in_progress","request_counts":{"completed":0}}
    out="\n".join(json.dumps({"custom_id":l["custom_id"],"response":{"status_code":200,"body":{"status":"completed","output":[{"type":"web_search_call"},{"type":"message","content":[{"type":"output_text","text":_ans(l["body"],l["body"]["model"]),"annotations":[{"type":"url_citation","url":"https://example.com/a","title":"例"}]}]}],"usage":{"input_tokens":1000,"output_tokens":400}}}}) for l in j["lines"])
    FILES["out-"+bid]=out
    return {"id":bid,"status":"completed","output_file_id":"out-"+bid}
@app.get("/v1/files/{fid}/content")
async def fc(fid: str):
    from fastapi.responses import PlainTextResponse
    return PlainTextResponse(FILES[fid])
@app.post("/v1/messages/batches")
async def ab(req: Request):
    b=await req.json(); bid=f"msgbatch_{len(BJ)}"; BJ[bid]={"t":_t.time(),"reqs":b["requests"]}
    return {"id":bid,"processing_status":"in_progress"}
@app.get("/v1/messages/batches/{bid}")
async def abg(bid: str):
    j=BJ[bid]
    if not _ready(j): return {"id":bid,"processing_status":"in_progress","request_counts":{"processing":len(j["reqs"])}}
    return {"id":bid,"processing_status":"ended","results_url":f"http://localhost:9100/v1/messages/batches/{bid}/results"}
@app.get("/v1/messages/batches/{bid}/results")
async def abr(bid: str):
    from fastapi.responses import PlainTextResponse
    j=BJ[bid]
    return PlainTextResponse("\n".join(json.dumps({"custom_id":r["custom_id"],"result":{"type":"succeeded","message":{"content":[{"type":"thinking","thinking":"考えた"},{"type":"text","text":_ans(r["params"],r["params"]["model"]),"citations":[{"url":"https://example.com/c","title":"C"}]}],"stop_reason":"end_turn","usage":{"input_tokens":900,"output_tokens":300}}}}) for r in j["reqs"]))
@app.post("/mi/v1/batch/jobs")
async def mb(req: Request):
    b=await req.json(); bid=f"mjob_{len(BJ)}"; BJ[bid]={"t":_t.time(),"reqs":b["requests"],"model":b["model"],"ep":b["endpoint"]}
    return {"id":bid,"status":"QUEUED"}
@app.get("/mi/v1/batch/jobs/{bid}")
async def mbg(bid: str):
    j=BJ[bid]
    if not _ready(j): return {"id":bid,"status":"RUNNING"}
    FILES["mout-"+bid]="\n".join(json.dumps({"custom_id":r["custom_id"],"response":{"status_code":200,"body":{"outputs":[{"type":"tool.execution"},{"type":"message.output","content":[{"type":"text","text":_ans(r["body"],"Mistral "+j["model"])},{"type":"tool_reference","url":"https://example.com/m","title":"M"}]}],"usage":{"prompt_tokens":800,"completion_tokens":200}}},"error":None}) for r in j["reqs"])
    return {"id":bid,"status":"SUCCESS","output_file":"mout-"+bid}
@app.get("/mi/v1/files/{fid}/content")
async def mfc(fid: str):
    from fastapi.responses import PlainTextResponse
    return PlainTextResponse(FILES[fid])
@app.get("/v1beta/batches/{bid}")
async def gbg(bid: str):
    j=BJ["batches/"+bid]
    if not _ready(j): return {"name":"batches/"+bid,"metadata":{"state":"JOB_STATE_RUNNING"}}
    return {"name":"batches/"+bid,"metadata":{"state":"JOB_STATE_SUCCEEDED"},"done":True,"response":{"inlinedResponses":{"inlinedResponses":[
        {"metadata":r["metadata"],"response":{"candidates":[{"content":{"parts":[{"text":_ans(r["request"],"Gemini "+j["model"])}]},"finishReason":"STOP","groundingMetadata":{"webSearchQueries":["q"],"groundingChunks":[{"web":{"uri":"https://example.com/g","title":"G"}}]}}],"usageMetadata":{"promptTokenCount":700,"candidatesTokenCount":250}}} for r in j["reqs"]]}}}
@app.post("/v1beta/models/{m}")
async def gen(m: str, req: Request):
    b=await req.json()
    if m.endswith(":batchGenerateContent"):
        bid=f"batches/g{len(BJ)}"; BJ[bid]={"t":_t.time(),"reqs":b["batch"]["input_config"]["requests"]["requests"],"model":m.split(":")[0]}
        return {"name":bid,"metadata":{"state":"JOB_STATE_PENDING"}}
    ptxt=b["contents"][0]["parts"][0]["text"]
    jt=judge_text(ptxt)
    if jt and "broken" in m: return sse([{"candidates":[{"content":{"parts":[{"text":"採点できません"}]},"finishReason":"STOP"}]}])
    if jt: return sse([{"candidates":[{"content":{"parts":[{"text":jt}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":5000,"candidatesTokenCount":600}}])
    sysi=json.dumps(b.get("systemInstruction") or {},ensure_ascii=False)
    if "TOOMANY" in ptxt and ("検索回数" not in sysi or "20回" in sysi):
        LOG.append({"p":"gemini-toomany","sys":sysi[:200]})
        return sse([{"candidates":[{"content":{"parts":[]},"finishReason":"TOO_MANY_TOOL_CALLS"}],"usageMetadata":{"promptTokenCount":7000,"candidatesTokenCount":0}}])
    if "MALF" in ptxt:
        lvl=((b.get("generationConfig") or {}).get("thinkingConfig") or {}).get("thinkingLevel")
        LOG.append({"p":"gemini-malf","level":lvl,"sys":"ツールの使い方" in sysi,"tools":bool(b.get("tools"))})
        if lvl in ("LOW","MINIMAL") or ("MALF2" in ptxt and b.get("tools")):
            return sse([{"candidates":[{"content":{"parts":[{"text":"google:search{queries:[カルチャーデビュー 豊洲,カルチャーデビュー 豊洲 2026]}"}]},"finishReason":"MALFORMED_FUNCTION_CALL"}],"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":20}}])
    LOG.append({"p":"gemini","body":{k:v for k,v in b.items() if k!="contents"}})
    gm={"webSearchQueries":["東京 11月15日 イベント","港区 親子"],"groundingChunks":[{"web":{"uri":"https://example.com/g1","title":"example.com"}},{"web":{"uri":"https://example.com/g2","title":"city.example.jp"}}]} if b.get("tools") else {}
    return sse([{"candidates":[{"content":{"parts":[{"text":"Geminiの思考: 候補を絞る。","thought":True}]}}]},{"candidates":[{"content":{"parts":[{"text":"Geminiの回答 "+m+"\n\n| 列A | 列B |\n|---|---|\n| 1 | 2 |"}]}}]},{"candidates":[{"content":{"parts":[{"text":"\n\n以上。"}]},"finishReason":"STOP","groundingMetadata":gm}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":20,"thoughtsTokenCount":30}}])
