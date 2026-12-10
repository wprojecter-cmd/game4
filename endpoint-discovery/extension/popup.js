const $=id=>document.getElementById(id);
async function state(){const c=await chrome.storage.local.get(["enabled","targetHost"]);$("toggle").textContent=c.enabled?"Stop":"Start";$("toggle").classList.toggle("stop",!!c.enabled);$("status").textContent=c.enabled?"Сбор включён для "+c.targetHost:"Открой Endpoint Discovery и нажми Start."}
async function dashboardTab(){const tabs=await chrome.tabs.query({});const candidates=tabs.filter(t=>{try{const u=new URL(t.url);return u.protocol==="https:"&&/endpoint-discovery/i.test(u.pathname+u.hostname)}catch{return false}});return candidates.find(t=>t.active)||candidates[0]}
$("toggle").onclick=async()=>{
 $("toggle").disabled=true;
 try{
  const c=await chrome.storage.local.get(["enabled"]);
  if(c.enabled){const r=await chrome.runtime.sendMessage({type:"ED_STOP"});if(!r?.ok)throw Error("Не удалось остановить сбор");$("status").textContent="Сбор остановлен.";await state();return}
  const tab=await dashboardTab();
  if(!tab?.id)throw Error("Сначала открой Endpoint Discovery и войди в аккаунт владельца.");
  const reply=await chrome.tabs.sendMessage(tab.id,{type:"ED_DASHBOARD_START"});
  if(!reply?.ok)throw Error(reply?.error||"Не удалось получить настройки. Обнови вкладку Endpoint Discovery.");
  const started=await chrome.runtime.sendMessage({type:"ED_START_CONFIG",serverUrl:reply.serverUrl,targetHost:reply.targetHost,token:reply.token});
  if(!started?.ok)throw Error(started?.error||"Не удалось запустить Bridge");
  $("status").textContent="Сбор включён для "+started.targetHost;await state();
 }catch(e){$("status").textContent=e.message}
 finally{$("toggle").disabled=false}
};
state();