"""Public synthetic qualification only. No FMS source, secrets, or network media."""
import base64
import hashlib
import functools
import http.server
import json
import os
import pathlib
import sys
import threading
import time
import shutil
import psutil
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent
wasm = pathlib.Path(sys.argv[1]).resolve().read_bytes()
engine = sys.argv[2]
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/strict", "/wasm"):
            body = b'<!doctype html><meta charset="utf-8"><title>RUST-004 synthetic audio qualification</title><h2>RUST-004 | qualification audio</h2><pre id="report"></pre><script type="module" src="/qualification.mjs"></script>'
            mime = "text/html"
        elif path == "/manifest.json":
            body, mime = json.dumps({"sha256":hashlib.sha256(wasm).hexdigest(),"bytes":len(wasm)}).encode(), "application/json"
        elif path == "/core.wasm":
            body, mime = wasm, "application/wasm"
        elif path in ("/qualification.mjs", "/offline.mjs", "/worklet.js", "/batch.mjs", "/live.mjs"):
            body, mime = (root / path[1:]).read_bytes(), "text/javascript"
        else:
            self.send_error(404); return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        if path in ("/strict", "/wasm"):
            extra = " 'wasm-unsafe-eval'" if path == "/wasm" else ""
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'"+extra+" https://www.googletagmanager.com; connect-src 'self'; object-src 'none'; base-uri 'self'")
        self.end_headers(); self.wfile.write(body)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f"http://127.0.0.1:{server.server_port}"
parent=psutil.Process()
def snapshot():
    cpu=0;rss=0
    for p in parent.children(recursive=True):
        try:
            t=p.cpu_times();cpu+=t.user+t.system;rss+=p.memory_info().rss
        except (psutil.NoSuchProcess,psutil.AccessDenied): pass
    return cpu,rss
def measured(fn):
    c0,r0=snapshot();peak=[r0];stop=threading.Event()
    def sample():
        while not stop.wait(.025): peak[0]=max(peak[0],snapshot()[1])
    thread=threading.Thread(target=sample,daemon=True);thread.start()
    start=time.monotonic()
    try: result=fn()
    finally: stop.set();thread.join()
    c1,r1=snapshot()
    result.update(wallMs=round((time.monotonic()-start)*1000,2),observedCpuSec=round(max(0,c1-c0),3),observedPeakTreeRssMiB=round(max(peak[0],r1)/2**20,2),initialTreeRssMiB=round(r0/2**20,2))
    return result
cases=[
 ("mono-source",2,1,1,False,False),
 ("stereo-source",2,1,2,False,False),
 ("silence",2,2,"mixed",True,False),
 ("stem",3,4,"mixed",False,True),
 ("8-track-mix",30,8,"mixed",False,False),
 ("300s-mix",300,2,"mixed",False,False),
]
report={"engine":engine,"cases":[],"status":"PASS","measurement":"child process tree CPU delta; sampled summed RSS includes shared pages and Playwright; candidate modes rendered after baseline; native output retained, compared candidate results released; one run per case"}
try:
 with sync_playwright() as pw:
    if engine=="chromium":
        browser=pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),args=["--no-sandbox","--disable-dev-shm-usage"])
    else: browser=pw.webkit.launch()
    page=browser.new_page(viewport={"width":1000,"height":680})
    page.set_default_timeout(120000)
    def open_page(route):
        page.goto(url+route)
        if route=="/":page.wait_for_function("window.qualification !== undefined")
    open_page("/")
    report["environment"]=page.evaluate("qualification.init()")
    for idx,(name,seconds,count,channels,silence,stem) in enumerate(cases):
        try:
            page.evaluate("o=>qualification.setup(o)",dict(seconds=seconds,count=count,channels=channels,silence=silence,stem=stem))
            row={"name":name,"seconds":seconds,"sourceTracks":count}
            for mode in (("native","rust") if idx%2==0 else ("rust","native")):
                row[mode]=measured(lambda:page.evaluate("m=>qualification.render(m)",mode))
            row["quality"]=page.evaluate("qualification.compare(\"rust\",false)")
            row["batch"]=measured(lambda:page.evaluate("qualification.render(\"batch\")"))
            row["batchQuality"]=page.evaluate("qualification.compare(\"batch\",false)")
            row["planar"]=measured(lambda:page.evaluate("qualification.render(\"planar\")"))
            row["planarQuality"]=page.evaluate("qualification.compare(\"planar\")")
            if silence and row["quality"]["peak"]!=0: raise RuntimeError("nonzero silence")
            if not silence and row["quality"]["peak"]==0: raise RuntimeError("empty output")
            report["cases"].append(row); print("RUST004_CASE "+json.dumps(row),flush=True)
        except Exception as e:
            report["cases"].append({"name":name,"error":str(e)});report["status"]="FAIL";print("RUST004_CASE_ERROR "+name+" "+str(e),flush=True)
            open_page("/");page.evaluate("qualification.init()")
    report["invalidABI"]=page.evaluate("qualification.invalid()")
    for route in ("/strict","/wasm"):
        open_page(route);page.locator("html[data-csp-done=yes]").wait_for(state="attached")
        report[route]=json.loads(page.locator("#report").text_content())
    if report["/strict"]["engine"]!="web-audio" or report["/wasm"]["engine"]!="rust-wasm" or report["invalidABI"]["engine"]!="web-audio" or not all(report[route]["jsDynamicBlocked"] for route in ("/strict","/wasm")):report["status"]="FAIL"
    open_page("/")
    page.locator("#report").evaluate("(el,text)=>el.textContent=text",engine.upper()+" | "+report["status"]+"\n"+report["environment"]["ua"]+"\n"+"\n".join(f"{r['name']}: "+(f"native {r['native']['totalMs']:.1f} ms | Rust {r['rust']['totalMs']:.1f} ms | Batch {r['batch']['totalMs']:.1f} ms | error {r['quality']['max']:.2e}" if "quality" in r else "FAILED") for r in report["cases"])+"\nCSP strict: "+report["/strict"]["engine"]+" | CSP wasm: "+report["/wasm"]["engine"]+"\nInvalid ABI: "+report["invalidABI"]["engine"])
    screenshot=page.screenshot(type="jpeg",quality=65)
    print("RUST004_SCREENSHOT_"+engine.upper()+"="+base64.b64encode(screenshot).decode(),flush=True)
    browser.close()
except Exception as e:
 report["status"]="BLOCKED_OR_FAIL";report["error"]=str(e)
finally:
 server.shutdown()
 print("RUST004_REPORT_"+engine.upper()+"="+json.dumps(report,separators=(",",":")),flush=True)
sys.exit(0 if report["status"]=="PASS" else 1)
