const SENSITIVE=/(authorization|cookie|token|auth|session|password|secret|api.?key|signature|credential)/i;
async function cfg(){return chrome.storage.local.get(["enabled","targetHost","serverUrl","bridgeToken"])}
function sanitize(raw){try{const u=new URL(raw);for(const k of [...u.searchParams.keys()])if(SENSITIVE.test(k))u.searchParams.set(k,"[REDACTED]");return u.toString()}catch{return null}}
chrome.webRequest.onCompleted.addListener(async d=>{
 const c=await cfg();if(!c.enabled||!c.targetHost||!c.serverUrl||!c.bridgeToken)return;
 let u;try{u=new URL(d.url)}catch{return}
 const host=c.targetHost.toLowerCase();if(u.hostname!==host&&!u.hostname.endsWith("."+host))return;
 const url=sanitize(d.url);if(!url)return;
 try{await fetch(c.serverUrl.replace(/\/$/,"")+"/api/capture",{method:"POST",headers:{"Content-Type":"application/json","X-Bridge-Token":c.bridgeToken},body:JSON.stringify({url,method:d.method,status:d.statusCode,resourceType:d.type,bodyKeys:[]})})}catch{}
},{urls:["http://*/*","https://*/*"]});
