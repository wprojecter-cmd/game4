import "dotenv/config";
import express from "express";
import session from "express-session";
import helmet from "helmet";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = express();
const port = Number(process.env.PORT || 4180);
const dataDir = path.join(root, "data");
const endpointsFile = path.join(dataDir, "endpoints.json");
const requestsFile = path.join(dataDir, "requests.json");
const vaultFile = path.join(dataDir, "vault.enc");
const settingsFile = path.join(dataDir, "settings.json");
const bridgeSessions = new Map();
for (const key of ["OWNER_PASSWORD","SESSION_SECRET","VAULT_KEY"]) {
  if (!process.env[key]) { console.error("Missing environment variable: " + key); process.exit(1); }
}
if (!/^[a-f0-9]{64}$/i.test(process.env.VAULT_KEY)) { console.error("VAULT_KEY must be 64 hex characters"); process.exit(1); }
fs.mkdirSync(dataDir,{recursive:true,mode:0o700});
app.disable("x-powered-by");
app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:"256kb"}));
app.use(session({name:"endpoint_discovery_owner",secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:"strict",secure:"auto",maxAge:7200000}}));
const readJson=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,"utf8"))}catch{return fallback}};
const writeJson=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2),{mode:0o600});
const key=Buffer.from(process.env.VAULT_KEY,"hex");
function encrypt(value){const iv=crypto.randomBytes(12);const c=crypto.createCipheriv("aes-256-gcm",key,iv);const data=Buffer.concat([c.update(value,"utf8"),c.final()]);return {iv:iv.toString("base64"),tag:c.getAuthTag().toString("base64"),data:data.toString("base64"),updatedAt:new Date().toISOString()}}
function decrypt(v){const d=crypto.createDecipheriv("aes-256-gcm",key,Buffer.from(v.iv,"base64"));d.setAuthTag(Buffer.from(v.tag,"base64"));return Buffer.concat([d.update(Buffer.from(v.data,"base64")),d.final()]).toString("utf8")}
const hash=s=>crypto.createHash("sha256").update(String(s)).digest();
const same=(a,b)=>a.length===b.length&&crypto.timingSafeEqual(a,b);
function owner(req,res,next){if(!req.session.owner)return res.status(401).json({error:"Owner login required"});next()}
function safeUrl(raw){try{const u=new URL(raw);for(const k of [...u.searchParams.keys()])if(/token|auth|session|cookie|secret|password|api.?key|signature|credential/i.test(k))u.searchParams.set(k,"[REDACTED]");return u.toString()}catch{return null}}
app.get("/api/health",(_q,r)=>r.json({ok:true,service:"endpoint-discovery"}));
app.get("/api/session",(q,r)=>r.json({authenticated:!!q.session.owner}));
app.post("/api/login",(q,r)=>{if(!same(hash(q.body?.password||""),hash(process.env.OWNER_PASSWORD)))return r.status(401).json({error:"Invalid password"});q.session.owner=true;r.json({ok:true})});
app.post("/api/logout",owner,(q,r)=>q.session.destroy(()=>r.json({ok:true})));
const SENSITIVE=/authorization|cookie|token|auth|session|password|secret|api.?key|signature|credential/i;
function cleanValue(value,depth=0){
 if(depth>6)return "[DEPTH_LIMIT]";
 if(Array.isArray(value))return value.slice(0,100).map(v=>cleanValue(v,depth+1));
 if(value&&typeof value==="object"){const out={};for(const [k,v] of Object.entries(value).slice(0,150))out[k]=SENSITIVE.test(k)?"[REDACTED]":cleanValue(v,depth+1);return out}
 if(typeof value==="string")return value.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi,"Bearer [REDACTED]").slice(0,65536);
 return value;
}
function cleanHeaders(input){const out={};if(Array.isArray(input)){for(const h of input.slice(0,100)){if(h&&typeof h.name==="string")out[h.name]=SENSITIVE.test(h.name)?"[REDACTED]":String(h.value||"").slice(0,2000)}}else if(input&&typeof input==="object"){for(const [k,v] of Object.entries(input).slice(0,100))out[k]=SENSITIVE.test(k)?"[REDACTED]":String(v??"").slice(0,2000)}return out}
function cleanBody(value){
 if(value==null)return null;
 if(typeof value!=="string")return cleanValue(value);
 const raw=value.slice(0,65536);
 try{return cleanValue(JSON.parse(raw))}catch{return raw.replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,"$1[REDACTED]").replace(/("(?:password|token|secret|api[_-]?key|authorization)"\s*:\s*")[^"]*/gi,"$1[REDACTED]").slice(0,65536)}
}
app.post("/api/capture",(q,r)=>{
 const token=q.get("x-bridge-token")||"";const session=bridgeSessions.get(token);
 if(!session||session.expiresAt<Date.now())return r.status(401).json({error:"Bridge session expired. Start the extension again."});
 const url=safeUrl(String(q.body?.url||""));if(!url)return r.status(400).json({error:"Invalid URL"});
 const parsed=new URL(url);if(!["http:","https:"].includes(parsed.protocol))return r.status(400).json({error:"Unsupported URL"});
 if(parsed.hostname!==session.targetHost&&!parsed.hostname.endsWith("."+session.targetHost))return r.status(403).json({error:"Host is not allowed"});
 const method=String(q.body?.method||"GET").toUpperCase().slice(0,12);
 const item={id:crypto.randomUUID(),origin:parsed.origin,url,method,status:Number.isInteger(q.body?.status)?q.body.status:null,resourceType:String(q.body?.resourceType||"fetch").slice(0,30),bodyKeys:[...new Set((Array.isArray(q.body?.bodyKeys)?q.body.bodyKeys:[]).filter(x=>typeof x==="string").slice(0,60))],observedAt:new Date().toISOString(),durationMs:Number.isFinite(q.body?.durationMs)?Math.max(0,Math.min(q.body.durationMs,600000)):null,request:{headers:cleanHeaders(q.body?.request?.headers),body:cleanBody(q.body?.request?.body)},response:{headers:cleanHeaders(q.body?.response?.headers),body:cleanBody(q.body?.response?.body),mimeType:String(q.body?.response?.mimeType||"").slice(0,120)},error:String(q.body?.error||"").slice(0,1000)};
 const all=readJson(endpointsFile,[]);const old=all.find(x=>x.method===method&&x.url===url);
 if(old){old.status=item.status??old.status;old.observedAt=item.observedAt;old.count=(old.count||1)+1;old.bodyKeys=item.bodyKeys.length?item.bodyKeys:old.bodyKeys}else all.unshift({id:item.id,origin:item.origin,url:item.url,method:item.method,status:item.status,resourceType:item.resourceType,bodyKeys:item.bodyKeys,observedAt:item.observedAt,count:1,source:"network"});
 writeJson(endpointsFile,all.slice(0,5000));
 const requests=readJson(requestsFile,[]);requests.unshift(item);writeJson(requestsFile,requests.slice(0,2000));r.json({ok:true});
});
app.get("/api/settings",owner,(_q,r)=>{const s=readJson(settingsFile,{targetHost:"",captureEnabled:true});r.json(s)});
app.put("/api/settings",owner,(q,r)=>{
 const raw=String(q.body?.targetHost||"").trim().toLowerCase();
 const targetHost=raw.replace(/^https?:\/\//,"").replace(/\/.*$/,"").replace(/:\d+$/,"");
 const labels=targetHost.split(".");
 const valid=targetHost.length<=253&&labels.length>=2&&labels.every(x=>x.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(x));
 if(!valid)return r.status(400).json({error:"Enter a valid domain, e.g. example.com"});
 const settings={targetHost,captureEnabled:true,updatedAt:new Date().toISOString()};writeJson(settingsFile,settings);
 for(const [t,v] of bridgeSessions)if(v.targetHost!==targetHost)bridgeSessions.delete(t);
 r.json({ok:true,...settings});
});
app.get("/api/bridge/config",owner,(q,r)=>{const settings=readJson(settingsFile,{targetHost:""});if(!settings.targetHost)return r.status(400).json({error:"Save an allowed domain in Endpoint Discovery first"});const token=crypto.randomBytes(32).toString("hex");bridgeSessions.set(token,{targetHost:settings.targetHost,expiresAt:Date.now()+8*60*60*1000});r.json({ok:true,targetHost:settings.targetHost,token,expiresAt:new Date(Date.now()+8*60*60*1000).toISOString()})});
app.post("/api/bridge/stop",(q,r)=>{const token=q.get("x-bridge-token")||"";bridgeSessions.delete(token);r.json({ok:true})});

app.post("/api/discover", (q,r) => {
 const token=q.get("x-bridge-token")||"";const session=bridgeSessions.get(token);
 if(!session||session.expiresAt<Date.now())return r.status(401).json({error:"Bridge session expired"});
 const pageUrl=safeUrl(String(q.body?.pageUrl||""));if(!pageUrl)return r.status(400).json({error:"Invalid page URL"});
 const page=new URL(pageUrl);if(page.hostname!==session.targetHost&&!page.hostname.endsWith("."+session.targetHost))return r.status(403).json({error:"Host is not allowed"});
 const sourceUrl=safeUrl(String(q.body?.sourceUrl||""));if(!sourceUrl)return r.status(400).json({error:"Invalid source URL"});
 const source=new URL(sourceUrl);if(source.hostname!==session.targetHost&&!source.hostname.endsWith("."+session.targetHost))return r.status(403).json({error:"Source host is not allowed"});
 const candidates=Array.isArray(q.body?.endpoints)?q.body.endpoints.slice(0,300):[];
 const all=readJson(endpointsFile,[]);let added=0;
 for(const candidate of candidates){
  if(typeof candidate!=="string"||candidate.length>2048)continue;
  let clean,u;try{clean=safeUrl(new URL(candidate,page.origin).toString());if(!clean)continue;u=new URL(clean)}catch{continue}
  if(!["http:","https:"].includes(u.protocol))continue;
  if(u.hostname!==session.targetHost&&!u.hostname.endsWith("."+session.targetHost))continue;
  if(all.some(x=>x.url===clean&&x.source==="code"))continue;
  all.unshift({id:crypto.randomUUID(),origin:u.origin,url:clean,method:"UNKNOWN",status:null,resourceType:"script-analysis",bodyKeys:[],observedAt:new Date().toISOString(),count:0,source:"code",sourceFile:source.pathname});
  added++;
 }
 writeJson(endpointsFile,all.slice(0,5000));r.json({ok:true,added});
});
app.get("/api/export-logs",owner,(_q,r)=>{
 const logs=readJson(requestsFile,[]);
 const content=logs.map(item=>JSON.stringify(item)).join("\\n")+(logs.length?"\\n":"");
 r.setHeader("Content-Type","application/x-ndjson; charset=utf-8");
 r.setHeader("Content-Disposition",'attachment; filename="endpoint-discovery-logs.jsonl"');
 r.setHeader("Cache-Control","no-store");
 r.send(content);
});
app.get("/api/requests",owner,(_q,r)=>r.json(readJson(requestsFile,[])));

app.get("/api/endpoints",owner,(_q,r)=>r.json(readJson(endpointsFile,[])));
app.delete("/api/endpoints",owner,(_q,r)=>{writeJson(endpointsFile,[]);r.json({ok:true})});
app.get("/api/secrets",owner,(_q,r)=>{const v=readJson(vaultFile,{});r.json({secrets:Object.entries(v).map(([name,x])=>({name,updatedAt:x.updatedAt}))})});
app.post("/api/secrets",owner,(q,r)=>{const name=String(q.body?.name||"").trim(),value=String(q.body?.value||"");if(!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)||!value||value.length>8192)return r.status(400).json({error:"Invalid variable name or value"});const v=readJson(vaultFile,{});v[name]=encrypt(value);writeJson(vaultFile,v);r.json({ok:true,name})});
app.post("/api/secrets/:name/reveal",owner,(q,r)=>{if(!same(hash(q.body?.password||""),hash(process.env.OWNER_PASSWORD)))return r.status(401).json({error:"Password confirmation failed"});const v=readJson(vaultFile,{});if(!v[q.params.name])return r.status(404).json({error:"Variable not found"});try{r.json({name:q.params.name,value:decrypt(v[q.params.name])})}catch{r.status(500).json({error:"Vault key mismatch"})}});
app.delete("/api/secrets/:name",owner,(q,r)=>{const v=readJson(vaultFile,{});delete v[q.params.name];writeJson(vaultFile,v);r.json({ok:true})});
app.use(express.static(path.join(root,"public")));
app.listen(port,process.env.HOST||"127.0.0.1",()=>console.log("Endpoint Discovery listening on port "+port));
