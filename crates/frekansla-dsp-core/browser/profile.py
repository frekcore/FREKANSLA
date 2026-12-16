"""RUST-006: synthetic, sequential, process-isolated browser trials."""
import base64
import hashlib
import http.server
import json
import math
import pathlib
import shutil
import statistics
import sys
import threading
import time
import psutil
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parent
wasm = pathlib.Path(sys.argv[1]).resolve().read_bytes()
engine = sys.argv[2]
repeats = int(sys.argv[3]) if len(sys.argv)>3 else 8
if repeats < 4: raise ValueError("at least four trials")
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        path=self.path.split("?")[0]
        if path in ("/","/strict","/wasm"):
            body=b'<!doctype html><meta charset="utf-8"><title>RUST-006</title><h2>RUST-006 | process-isolated profile</h2><pre id="report"></pre><script type="module" src="/qualification.mjs"></script>'
            mime="text/html"
        elif path=="/manifest.json":
            body,mime=json.dumps({"sha256":hashlib.sha256(wasm).hexdigest(),"bytes":len(wasm)}).encode(),"application/json"
        elif path=="/core.wasm":body,mime=wasm,"application/wasm"
        elif path=="/offline-baseline.mjs":
            # Benchmark-only reconstruction of the preflight-free path; never shipped.
            original=(root/"offline.mjs").read_text()
            anchor="  assertDspModuleExports(module, planar);\n"
            if original.count(anchor)!=1: raise RuntimeError("baseline anchor missing")
            body,mime=original.replace(anchor,"").encode(),"text/javascript"
        elif path=="/profiled-worklet.js":
            original=(root/"worklet.js").read_text()
            body,mime=original.replace('registerProcessor("frek-dsp-v1", FrekDspProcessor);', (root/"profile-wrapper.js").read_text()).encode(),"text/javascript"
        elif path in ("/qualification.mjs","/offline.mjs","/batch.mjs","/worklet.js","/live.mjs","/transport.js","/ticker.js"):
            body,mime=(root/path[1:]).read_bytes(),"text/javascript"
        else:self.send_error(404);return
        self.send_response(200);self.send_header("Content-Type",mime)
        if path in ("/strict","/wasm"):
            extra=" 'wasm-unsafe-eval'" if path=="/wasm" else ""
            self.send_header("Content-Security-Policy","default-src 'self'; script-src 'self'"+extra+" https://www.googletagmanager.com; connect-src 'self'; object-src 'none'; base-uri 'self'")
        self.end_headers();self.wfile.write(body)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f"http://127.0.0.1:{server.server_port}"
parent=psutil.Process()
def snapshot():
    cpu=0;rss=0
    for p in parent.children(recursive=True):
        try:
            t=p.cpu_times();cpu+=t.user+t.system;rss+=p.memory_info().rss
        except (psutil.NoSuchProcess,psutil.AccessDenied):pass
    return cpu,rss
def measured(fn):
    c0,r0=snapshot();peak=[r0];stop=threading.Event()
    def sample():
        while not stop.wait(.02):peak[0]=max(peak[0],snapshot()[1])
    thread=threading.Thread(target=sample,daemon=True);thread.start()
    start=time.monotonic()
    try: result=fn()
    finally:stop.set();thread.join()
    c1,r1=snapshot()
    result.update(wallMs=(time.monotonic()-start)*1000,cpuSec=max(0,c1-c0),peakTreeRssMiB=max(peak[0],r1)/2**20,initialTreeRssMiB=r0/2**20,peakDeltaRssMiB=(max(peak[0],r1)-r0)/2**20)
    return result
def quantiles(xs):
    a=sorted(xs)
    return {"n":len(a),"p50":statistics.median(a),"p95":a[math.ceil(.95*len(a))-1],"p99":a[math.ceil(.99*len(a))-1],"max":a[-1]}
modes=["native","rust","batch","planar"]
cases=[("8-track-30s",30,8),("2-track-300s",300,2)]
report={"engine":engine,"repeats":repeats,"status":"PASS","trials":[],"summary":{},"measurement":"new browser process per mode/trial; alternating rotated order; baseline output only generated after measurement for parity; summed RSS includes shared pages/Playwright; p95/p99 descriptive nearest rank, small n not tail guarantee"}
try:
 with sync_playwright() as pw:
    def launch():
        if engine=="chromium":
            return pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),args=["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"])
        return pw.webkit.launch()
    def fresh(browser,route="/"):
        page=browser.new_page(viewport={"width":1120,"height":760});page.set_default_timeout(120000)
        page.goto(url+route)
        if route=="/":page.wait_for_function("window.qualification !== undefined")
        return page
    for name,seconds,count in cases:
        for i in range(repeats):
            order=modes[i%4:]+modes[:i%4]
            if (i//4)%2:order=list(reversed(order))
            for mode in order:
                browser=launch()
                try:
                    page=fresh(browser);env=page.evaluate("qualification.init()");report["environment"]=env
                    page.evaluate("o=>qualification.setup(o)",dict(seconds=seconds,count=count,channels="mixed",silence=False,stem=False))
                    row=measured(lambda:page.evaluate("m=>qualification.render(m)",mode))
                    row.update(case=name,trial=i,mode=mode,order=order)
                    if mode!="native":
                        page.evaluate("qualification.render('native')")
                        row["quality"]=page.evaluate("m=>qualification.compare(m)",mode)
                    report["trials"].append(row)
                    print("RUST006_TRIAL "+json.dumps(row,separators=(",",":")),flush=True)
                finally:browser.close()
        report["summary"][name]={}
        for mode in modes:
            rows=[r for r in report["trials"] if r["case"]==name and r["mode"]==mode]
            report["summary"][name][mode]={k:quantiles([r[k] for r in rows]) for k in ("totalMs","renderMs","encodeMs","wallMs","cpuSec","peakTreeRssMiB","peakDeltaRssMiB")}
    # Transport-only proxy: native source scheduling + worklet copy, no DSP, not a quality comparator.
    report["transport"]=[]
    for i in range(4):
        browser=launch()
        try:
            page=fresh(browser);page.evaluate("qualification.init()")
            page.evaluate("qualification.setup({seconds:30,count:8,channels:'mixed',silence:false,stem:false})")
            report["transport"].append(measured(lambda:page.evaluate("qualification.render('transport')")))
        finally:browser.close()
    report["transportSummary"]={k:quantiles([r[k] for r in report["transport"]]) for k in ("renderMs","totalMs","cpuSec","peakDeltaRssMiB")}
    browser=launch()
    try:
        page=fresh(browser);page.evaluate("qualification.init()")
        report["micro"]=page.evaluate("qualification.micro()")
    finally:browser.close()
    report["fallback"]=[]
    for i in range(4):
        for mode in (("baseline","guarded") if i%2==0 else ("guarded","baseline")):
            browser=launch()
            try:
                page=fresh(browser);page.evaluate("qualification.init()")
                report["fallback"].append(measured(lambda:page.evaluate("m=>qualification.fallbackProbe({mode:m})",mode)))
            finally:browser.close()
    report["fallbackSummary"]={mode:{k:quantiles([r[k] for r in report["fallback"] if r["mode"]==mode]) for k in ("rejectedMs","nativeMs","totalMs","preflightMs","cpuSec","peakDeltaRssMiB")} for mode in ("baseline","guarded")}
    report["live"]=[]
    for mode in ("native","standby","standby","native"):
        browser=launch()
        try:
            page=fresh(browser);page.evaluate("qualification.init()")
            report["live"].append(measured(lambda:page.evaluate("m=>qualification.liveProbe({mode:m,seconds:3,count:8})",mode)))
        except Exception as e:report["live"].append({"mode":mode,"error":str(e)})
        finally:browser.close()
    browser=launch()
    try:
        for route in ("/strict","/wasm"):
            page=fresh(browser,route);page.locator("html[data-csp-done=yes]").wait_for(state="attached")
            report[route]=json.loads(page.locator("#report").text_content());page.close()
        if report["/strict"]["engine"]!="web-audio" or report["/wasm"]["engine"]!="rust-wasm" or not all(report[route]["jsDynamicBlocked"] for route in ("/strict","/wasm")):report["status"]="FAIL_CSP"
        if any("error" in r for r in report["live"]):report["status"]+="_LIVE_INCOMPLETE"
        page=fresh(browser)
        lines=[engine.upper()+" | "+report["status"],report["environment"]["ua"],"Each engine/trial: fresh browser process. p99 small-n descriptive."]
        for name,entries in report["summary"].items():
            lines.append(name)
            for mode,s in entries.items():
                lines.append(f"  {mode:8} p50 {s['totalMs']['p50']:8.1f} ms  p95 {s['totalMs']['p95']:8.1f}  p99 {s['totalMs']['p99']:8.1f}  CPU {s['cpuSec']['p50']:.2f}s")
        lines.extend(["CSP strict: "+report["/strict"]["engine"],"CSP candidate: "+report["/wasm"]["engine"]])
        page.locator("#report").evaluate("(el,text)=>el.textContent=text","\n".join(lines))
        print("RUST006_SCREENSHOT_"+engine.upper()+"="+base64.b64encode(page.screenshot(type="jpeg",quality=65)).decode(),flush=True)
    finally:browser.close()
except Exception as e:
 report["status"]="BLOCKED_OR_FAIL";report["error"]=str(e)
finally:
 server.shutdown()
 print("RUST006_REPORT_"+engine.upper()+"="+json.dumps(report,separators=(",",":")),flush=True)
sys.exit(0 if report["status"]=="PASS" else 1)
