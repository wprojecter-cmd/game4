const SENSITIVE=/(authorization|cookie|token|auth|session|password|secret|api.?key|signature|credential)/i;
async function cfg(){return chrome.storage.local.get(["enabled","targetHost","serverUrl","bridgeToken"])}
function sanitize(raw){try{const u=new URL(raw);for(const k of [...u.searchParams.keys()])if(SENSITIVE.test(k))u.searchParams.set(k,"[REDACTED]");return u.toString()}catch{return null}}
function inScope(url,host){try{const h=new URL(url).hostname.toLowerCase();return h===host||h.endsWith("."+host)}catch{return false}}
function extractEndpoints(source,base){
 const found=new Set(), patterns=[
  /(?:fetch|axios\.(?:get|post|put|patch|delete)|open)\s*\(\s*[`"']([^`"']{1,500})/g,
  /(?:url|endpoint|baseURL)\s*[:=]\s*[`"']([^`"']{1,500})/gi,
  /[`"']((?:https?:\/\/[^\s"'<>]+|\/[^\s"'<>]{1,300}))(?:[`"'])/g
 ];
 for(const re of patterns){let m;while((m=re.exec(source))!==null){try{const u=new URL(m[1],base);if(["http:","https:"].includes(u.protocol)&&inScope(u.href,new URL(base).hostname)){const safe=sanitize(u.href);if(safe)found.add(safe)}}catch{}}}
 return [...found].slice(0,300);
}
async function scanScript(details,c){
 if(!details.url||!inScope(details.url,c.targetHost)||!(/\.js(?:\?|$)/i.test(details.url)))return;
 try{
  const response=await fetch(details.url,{credentials:"omit",redirect:"follow"});
  if(!response.ok)return;
  const type=response.headers.get("content-type")||"";
  if(type&&!/(javascript|ecmascript|text\/plain)/i.test(type))return;
  const text=await response.text();if(text.length>2_000_000)return;
  const endpoints=extractEndpoints(text,details.initiator||details.url);if(!endpoints.length)return;
  await fetch(c.serverUrl+"/api/discover",{method:"POST",headers:{"Content-Type":"application/json","X-Bridge-Token":c.bridgeToken},body:JSON.stringify({pageUrl:details.initiator||details.url,sourceUrl:details.url,endpoints})});
 }catch{}
}
async function sendCapture(data,c){
 const cleanUrl=sanitize(data.url);if(!cleanUrl||!inScope(cleanUrl,c.targetHost))return;
 try{await fetch(c.serverUrl+"/api/capture",{method:"POST",headers:{"Content-Type":"application/json","X-Bridge-Token":c.bridgeToken},body:JSON.stringify({...data,url:cleanUrl})})}catch{}
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
 if(msg?.type!=="ED_CAPTURE")return;
 (async()=>{const c=await cfg();const page=sender.tab?.url||"";if(!c.enabled||!c.bridgeToken||!sender.tab||!inScope(page,c.targetHost)||!inScope(msg.data?.url,c.targetHost))return {ok:false};await sendCapture(msg.data,c);return {ok:true}})().then(reply).catch(()=>reply({ok:false}));return true;
});
async function injectInspector(tabId){
 const c=await cfg();if(!c.enabled||!c.targetHost)return;
 try{const tab=await chrome.tabs.get(tabId);if(!tab.url||!inScope(tab.url,c.targetHost))return;
 await chrome.scripting.executeScript({target:{tabId},world:"MAIN",func:()=>{
 if(window.__ED_INSPECTOR_INSTALLED__)return;window.__ED_INSPECTOR_INSTALLED__=true;
 const sensitive=/authorization|cookie|token|auth|session|password|secret|api.?key|signature|credential/i;
 const headers=h=>{const o={};try{new Headers(h||{}).forEach((v,k)=>o[k]=sensitive.test(k)?"[REDACTED]":v.slice(0,2000))}catch{}return o};
 const body=b=>{if(b==null)return null;if(typeof b==="string")return b.slice(0,65536);if(b instanceof URLSearchParams)return b.toString().slice(0,65536);if(b instanceof FormData){const o={};for(const [k,v] of b.entries())o[k]=sensitive.test(k)?"[REDACTED]":(typeof v==="string"?v.slice(0,1000):"[File]");return o}return "[Non-text body]"}; 
 const emit=x=>window.postMessage({type:"ED_CAPTURE",data:x},"*");
 const originalFetch=window.fetch;window.fetch=async function(input,init={}){const started=performance.now();const req=input instanceof Request?input:null;const url=typeof input==="string"?input:(input?.url||"");const method=String(init.method||req?.method||"GET").toUpperCase();let reqHeaders=headers(init.headers||req?.headers);let reqBody=body(init.body);if(reqBody==null&&req)try{reqBody=await req.clone().text()}catch{};try{const response=await originalFetch.apply(this,arguments);let responseBody=null,mime=response.headers.get("content-type")||"";if(/json|text|javascript|xml|form-urlencoded/i.test(mime))try{responseBody=(await response.clone().text()).slice(0,65536)}catch{};emit({url:new URL(url,location.href).href,method,status:response.status,resourceType:"fetch",durationMs:Math.round(performance.now()-started),request:{headers:reqHeaders,body:reqBody},response:{headers:headers(response.headers),body:responseBody,mimeType:mime}});return response}catch(e){emit({url:new URL(url,location.href).href,method,resourceType:"fetch",durationMs:Math.round(performance.now()-started),request:{headers:reqHeaders,body:reqBody},error:String(e)});throw e}};
 const xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send,xh=XMLHttpRequest.prototype.setRequestHeader;
 XMLHttpRequest.prototype.open=function(method,url){this.__ed={method:String(method||"GET").toUpperCase(),url:new URL(url,location.href).href,headers:{}};return xo.apply(this,arguments)};
 XMLHttpRequest.prototype.setRequestHeader=function(k,v){if(this.__ed)this.__ed.headers[k]=sensitive.test(k)?"[REDACTED]":String(v).slice(0,2000);return xh.apply(this,arguments)};
 XMLHttpRequest.prototype.send=function(data){const started=performance.now();const meta=this.__ed||{method:"GET",url:location.href,headers:{}};this.addEventListener("loadend",()=>{let responseBody=null,mime=this.getResponseHeader("content-type")||"";try{if(this.responseType===""||this.responseType==="text")responseBody=String(this.responseText).slice(0,65536);else if(this.responseType==="json")responseBody=this.response}catch{};const rh={};try{for(const line of this.getAllResponseHeaders().trim().split(/[\r\n]+/)){const i=line.indexOf(":");if(i>0){const k=line.slice(0,i).trim();rh[k]=sensitive.test(k)?"[REDACTED]":line.slice(i+1).trim().slice(0,2000)}}}catch{};emit({url:meta.url,method:meta.method,status:this.status||null,resourceType:"xhr",durationMs:Math.round(performance.now()-started),request:{headers:meta.headers,body:body(data)},response:{headers:rh,body:responseBody,mimeType:mime},error:this.status===0?"Network error":""})},{once:true});return xs.apply(this,arguments)};
 }});
 await chrome.scripting.executeScript({target:{tabId},world:"ISOLATED",func:()=>{
 if(window.__ED_ISOLATED_BRIDGE__)return;window.__ED_ISOLATED_BRIDGE__=true;
 window.addEventListener("message",ev=>{
  if(ev.source!==window||ev.data?.type!=="ED_CAPTURE"||!ev.data.data)return;
  chrome.runtime.sendMessage({type:"ED_CAPTURE",data:ev.data.data});
 });
 }});
 }catch{}
}
chrome.webNavigation.onCompleted.addListener(d=>{injectInspector(d.tabId)}, {url:[{schemes:["http","https"]}]});
async function stopCapture(){const c=await cfg();if(c.serverUrl&&c.bridgeToken){try{await fetch(c.serverUrl.replace(/\/$/,"")+"/api/bridge/stop",{method:"POST",headers:{"X-Bridge-Token":c.bridgeToken}})}catch{}}await chrome.storage.local.set({enabled:false,targetHost:"",serverUrl:"",bridgeToken:""});return {ok:true,enabled:false}}
chrome.runtime.onMessage.addListener((msg,_sender,sendResponse)=>{
 if(msg?.type==="ED_STOP"){stopCapture().then(sendResponse);return true}
 if(msg?.type==="ED_START_CONFIG"){(async()=>{const serverUrl=String(msg.serverUrl||"").replace(/\/$/,"");const token=String(msg.token||"");const targetHost=String(msg.targetHost||"").toLowerCase();if(!/^https:\/\//.test(serverUrl)||!token||!targetHost)throw Error("Dashboard returned invalid bridge settings");await chrome.storage.local.set({enabled:true,targetHost,serverUrl,bridgeToken:token});return {ok:true,enabled:true,targetHost}})().then(sendResponse).catch(e=>sendResponse({ok:false,error:e.message}));return true}
});
chrome.webRequest.onCompleted.addListener(async d=>{
 const c=await cfg();if(!c.enabled||!c.targetHost||!c.serverUrl||!c.bridgeToken)return;
 if(d.type==="script"){scanScript(d,c);return}
 if(!inScope(d.url,c.targetHost))return;
 const url=sanitize(d.url);if(!url)return;
 try{await fetch(c.serverUrl+"/api/capture",{method:"POST",headers:{"Content-Type":"application/json","X-Bridge-Token":c.bridgeToken},body:JSON.stringify({url,method:d.method,status:d.statusCode,resourceType:d.type,bodyKeys:[]})})}catch{}
},{urls:["http://*/*","https://*/*"]});
