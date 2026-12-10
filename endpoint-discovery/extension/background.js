const SENSITIVE=/(authorization|cookie|token|auth|session|password|secret|api.?key|signature|credential)/i;
async function cfg(){return chrome.storage.local.get(["enabled","targetHost","serverUrl","bridgeToken"])}
function sanitize(raw){try{const u=new URL(raw);for(const k of [...u.searchParams.keys()])if(SENSITIVE.test(k))u.searchParams.set(k,"[REDACTED]");return u.toString()}catch{return null}}
async function stopCapture(){const c=await cfg();if(c.serverUrl&&c.bridgeToken){try{await fetch(c.serverUrl.replace(/\/$/,"")+"/api/bridge/stop",{method:"POST",headers:{"X-Bridge-Token":c.bridgeToken}})}catch{}}await chrome.storage.local.set({enabled:false,targetHost:"",serverUrl:"",bridgeToken:""});return {ok:true,enabled:false}}
chrome.runtime.onMessage.addListener((msg,_sender,sendResponse)=>{
 if(msg?.type==="ED_STOP"){stopCapture().then(sendResponse);return true}
 if(msg?.type==="ED_START_CONFIG"){(async()=>{const serverUrl=String(msg.serverUrl||"").replace(/\/$/,"");const token=String(msg.token||"");const targetHost=String(msg.targetHost||"").toLowerCase();if(!/^https:\/\//.test(serverUrl)||!token||!targetHost)throw Error("Dashboard returned invalid bridge settings");await chrome.storage.local.set({enabled:true,targetHost,serverUrl,bridgeToken:token});return {ok:true,enabled:true,targetHost}})().then(sendResponse).catch(e=>sendResponse({ok:false,error:e.message}));return true}
});
chrome.webRequest.onCompleted.addListener(async d=>{
 const c=await cfg();if(!c.enabled||!c.targetHost||!c.serverUrl||!c.bridgeToken)return;
 let u;try{u=new URL(d.url)}catch{return}
 const host=c.targetHost.toLowerCase();if(u.hostname!==host&&!u.hostname.endsWith("."+host))return;
 const url=sanitize(d.url);if(!url)return;
 try{await fetch(c.serverUrl+"/api/capture",{method:"POST",headers:{"Content-Type":"application/json","X-Bridge-Token":c.bridgeToken},body:JSON.stringify({url,method:d.method,status:d.statusCode,resourceType:d.type,bodyKeys:[]})})}catch{}
},{urls:["http://*/*","https://*/*"]});
