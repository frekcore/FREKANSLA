"""RUST-007 reproducible public fixtures, preserve every failure, no private code."""
import base64, hashlib, http.server, json, pathlib, shutil, sys, threading
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parent
wasm=pathlib.Path(sys.argv[1]).read_bytes()
engine=sys.argv[2]
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_GET(self):
        path=self.path.split("?")[0]
        if path in ("/","/strict","/wasm"):
            script="/diagnostic.mjs" if path=="/" else "/csp007.js"
            body,mime=('<!doctype html><meta charset="utf-8"><h2>RUST-007 diagnostic</h2><pre id="report"></pre><script type="module" src="'+script+'"></script>').encode(),"text/html"
        elif path=="/core.wasm":body,mime=wasm,"application/wasm"
        elif path in ("/trace.js","/mixtrace.js"):
            original=(root/"worklet.js").read_text()
            anchor='registerProcessor("frek-dsp-v1", FrekDspProcessor);'
            if original.count(anchor)!=1:raise RuntimeError("trace anchor")
            body,mime=original.replace(anchor,(root/("mixtrace007.js" if path=="/mixtrace.js" else "trace007.js")).read_text()).encode(),"text/javascript"
        elif path in ("/diagnostic.mjs","/offline.mjs","/worklet.js","/csp007.js"):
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
report={"engine":engine,"trials":[],"csp":{},"status":"PASS","sha256":hashlib.sha256(wasm).hexdigest()}
try:
 with sync_playwright() as pw:
    def launch():
        if engine=="chromium":return pw.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),args=["--no-sandbox","--disable-dev-shm-usage"])
        return pw.webkit.launch()
    # Historical signal is deterministic and independent of seed; seeded fixtures are separate.
    # Re-run the historical fixture with and without observation; seeds are fixed.
    cases=[dict(kind="historical",seed=0,planar=False,order="rust-first" if i%2==0 else "native-first",trial=i,instrument=True) for i in range(16 if engine=="webkit" else 2)]
    cases += [dict(kind="historical",seed=0,planar=True,order="rust-first" if i%2==0 else "native-first",trial=16+i,instrument=True) for i in range(8 if engine=="webkit" else 2)]
    cases += [dict(kind="historical",seed=0,planar=bool(i%2),order="rust-first",trial=24+i,instrument=False) for i in range(4)]
    for opts in cases:
        browser=None
        try:
            browser=launch();page=browser.new_page();page.set_default_timeout(120000)
            page.goto(url);page.wait_for_function("window.rust007 !== undefined")
            report["environment"]=page.evaluate("rust007.init()")
            row=page.evaluate("o=>rust007.run(o)",opts)
        except Exception as e:row={**opts,"error":str(e)}
        finally:
            if browser:browser.close()
        report["trials"].append(row)
        if row.get("error") or row.get("traceError") or not row.get("comparison",{}).get("pass"):report["status"]="FAIL"
        print("RUST007_TRIAL "+json.dumps({k:v for k,v in row.items() if k not in ("stages","mixedTrace")},separators=(",",":")),flush=True)
        if "mixedTrace" in row:
            mixed=row["mixedTrace"]
            print("RUST007_MIX "+json.dumps({"options":opts,**{k:v for k,v in mixed.items() if k!="rows"}},separators=(",",":")),flush=True)
            for track in mixed["rows"]:print("RUST007_MIX_TRACK "+json.dumps({"options":opts,"track":track},separators=(",",":")),flush=True)
        if "stages" in row:
            # One line per track, retaining intermediate values and sampled signals.
            for stage in row["stages"]:print("RUST007_STAGE "+json.dumps({"options":opts,"stage":stage},separators=(",",":")),flush=True)
    browser=launch()
    try:
        page=browser.new_page();page.goto(url);page.wait_for_function("window.rust007 !== undefined")
        page.evaluate("rust007.init()")
        report["transportPolicy"]=page.evaluate("rust007.policy()")
        page.close()
        if report["transportPolicy"]["allowed"]!=(engine=="chromium") or not report["transportPolicy"]["comparison"]["pass"]:report["status"]="FAIL"
        for route in ("/strict","/wasm"):
            page=browser.new_page();page.goto(url+route);page.locator("html[data-csp-done=yes]").wait_for(state="attached")
            report["csp"][route]=json.loads(page.locator("#report").text_content());page.close()
        strict,candidate=report["csp"]["/strict"],report["csp"]["/wasm"]
        if not(strict["jsDynamicBlocked"] and candidate["jsDynamicBlocked"] and strict["wasmBlocked"] and not candidate["wasmBlocked"]):report["status"]="FAIL"
        page=browser.new_page(viewport={"width":1200,"height":850});page.goto(url)
        lines=[engine+" | "+report["status"],str(report.get("environment")), "Document-owned CSP: "+json.dumps(report["csp"])]
        for row in report["trials"]:
            q=row.get("comparison",{})
            lines.append(f'{row["kind"]} seed={row["seed"]} trial={row["trial"]} planar={row["planar"]} PCM={q.get("pcmMax")} max={q.get("max")} {row.get("error","")[:80]}')
        page.locator("#report").evaluate("(el,t)=>el.textContent=t","\n".join(lines))
        print("RUST007_SCREENSHOT_"+engine.upper()+"="+base64.b64encode(page.screenshot(type="jpeg",quality=65)).decode(),flush=True)
    finally:browser.close()
except Exception as e:report["status"]="FAIL";report["error"]=str(e)
finally:
    server.shutdown()
    # Stage records are emitted individually to avoid truncating large JSON log lines.
    report["trials"]=[{k:v for k,v in row.items() if k!="stages"} for row in report["trials"]]
    print("RUST007_REPORT_"+engine.upper()+"="+json.dumps(report,separators=(",",":")),flush=True)
sys.exit(0 if report["status"]=="PASS" else 1)
