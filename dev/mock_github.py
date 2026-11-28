import hashlib, base64, json, time
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'])
OBJ = {}; REF = {}; STATS = {"commits": 0, "blobs_get": 0}
PRIVATE = {"me/ai-kurabe-data": True, "me/public-repo": False}
TOKEN = "github_pat_TEST"
def put(kind, data):
    sha = hashlib.sha1((kind + json.dumps(data, sort_keys=True)).encode()).hexdigest()
    OBJ[sha] = (kind, data); return sha
def auth(req):
    if req.headers.get("authorization") != f"Bearer {TOKEN}": raise HTTPException(401, "Bad credentials")
def err(code, msg): return JSONResponse({"message": msg}, code)
@app.get("/repos/{o}/{r}")
async def repo(o, r, req: Request):
    auth(req); k = f"{o}/{r}"
    if k not in PRIVATE: return err(404, "Not Found")
    return {"full_name": k, "default_branch": "main", "private": PRIVATE[k]}
@app.get("/repos/{o}/{r}/git/ref/heads/{b}")
async def getref(o, r, b, req: Request):
    auth(req); k = f"{o}/{r}"
    if k not in REF: return err(409, "Git Repository is empty.")
    return {"object": {"sha": REF[k]}}
@app.put("/repos/{o}/{r}/contents/{path:path}")
async def contents(o, r, path, req: Request):
    auth(req); k = f"{o}/{r}"; b = await req.json()
    blob = put("blob", base64.b64decode(b["content"]).decode())
    tree = put("tree", {path: blob})
    c = put("commit", {"tree": tree, "parents": [], "t": time.time()}); REF[k] = c
    return JSONResponse({"commit": {"sha": c}}, 201)
@app.get("/repos/{o}/{r}/git/commits/{sha}")
async def gcommit(o, r, sha, req: Request):
    auth(req); kind, d = OBJ[sha]; return {"sha": sha, "tree": {"sha": d["tree"]}}
@app.get("/repos/{o}/{r}/git/trees/{sha}")
async def gtree(o, r, sha, req: Request):
    auth(req); kind, d = OBJ[sha]
    return {"sha": sha, "truncated": False, "tree": [{"path": p, "type": "blob", "sha": s, "mode": "100644"} for p, s in d.items()]}
@app.get("/repos/{o}/{r}/git/blobs/{sha}")
async def gblob(o, r, sha, req: Request):
    auth(req); STATS["blobs_get"] += 1; kind, d = OBJ[sha]
    return {"sha": sha, "encoding": "base64", "content": base64.b64encode(d.encode()).decode()}
@app.post("/repos/{o}/{r}/git/trees")
async def ptree(o, r, req: Request):
    auth(req); b = await req.json()
    base = dict(OBJ[b["base_tree"]][1]) if b.get("base_tree") else {}
    for e in b["tree"]:
        if e.get("sha", "x") is None: base.pop(e["path"], None)
        elif "content" in e: base[e["path"]] = put("blob", e["content"])
        else: base[e["path"]] = e["sha"]
    return JSONResponse({"sha": put("tree", base)}, 201)
@app.post("/repos/{o}/{r}/git/commits")
async def pcommit(o, r, req: Request):
    auth(req); b = await req.json(); STATS["commits"] += 1
    return JSONResponse({"sha": put("commit", {"tree": b["tree"], "parents": b.get("parents", []), "t": time.time()})}, 201)
@app.patch("/repos/{o}/{r}/git/refs/heads/{br}")
async def pref(o, r, br, req: Request):
    auth(req); k = f"{o}/{r}"; b = await req.json()
    cur = REF.get(k)
    if cur and cur not in OBJ[b["sha"]][1]["parents"] and not b.get("force"): return err(422, "Update is not a fast forward")
    REF[k] = b["sha"]; return {"object": {"sha": b["sha"]}}
@app.get("/_files")
async def files():
    k = "me/ai-kurabe-data"
    if k not in REF: return {}
    t = OBJ[OBJ[REF[k]][1]["tree"]][1]
    return {p: OBJ[s][1] for p, s in t.items()} | {"_stats": STATS}
