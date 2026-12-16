// Executed by the document's own external script, not by Playwright evaluation.
(async()=>{
 const violations=[];
 addEventListener("securitypolicyviolation",e=>violations.push({directive:e.effectiveDirective,blockedURI:e.blockedURI,disposition:e.disposition}));
 let jsDynamicBlocked=false,wasmBlocked=false,error=null;
 try {new Function("return 2")();}catch(e){jsDynamicBlocked=true;}
 try {const b=await(await fetch("/core.wasm")).arrayBuffer();await WebAssembly.compile(b);}catch(e){wasmBlocked=true;error=String(e);}
 await new Promise(r=>setTimeout(r,100));
 window.csp007={jsDynamicBlocked,wasmBlocked,error,violations};
 document.querySelector("#report").textContent=JSON.stringify(window.csp007);
 document.documentElement.dataset.cspDone="yes";
})();
