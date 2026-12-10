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
